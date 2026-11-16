import { posix } from 'node:path';
import { LocalError } from './local-runtime.mjs';
import { inventoryRemoval, removeInventory, removalFailure } from './sftp-removal.mjs';
import { safeRemote } from './sftp-runtime.mjs';
import { verifyPassengerSelection } from './passenger-runtime.mjs';

export async function pruneRuntimeDirectories(
  client,
  target,
  runtime,
  log = () => {},
  previous = [],
) {
  const root = posix.join(target.remoteDir, '.local/runtime');
  const current = posix.dirname(runtime.runtimeFile);
  if (posix.dirname(current) !== root || posix.basename(current) !== runtime.generation)
    throw new LocalError('La generación vigente no pertenece a la carpeta runtime del destino.');
  await verifyPassengerSelection(client, target, runtime);
  for (const name of ['runtime.yaml', 'secrets.enc.json', 'passenger-key.json'])
    if (!(await safeRemote(client, posix.join(current, name), '-')))
      throw new LocalError(
        'La generación publicada está incompleta. No se limpian runtimes antiguos.',
      );
  const inventory = await inventoryRemoval(client, root);
  const directories = inventory.filter(
    (entry) =>
      entry.type === 'directory' && !entry.path.includes('/') && entry.path !== runtime.generation,
  );
  const removed = [],
    errors = new Map();
  log(`Conservada generación vigente: ${current}`);
  for (const directory of directories) {
    await verifyPassengerSelection(client, target, runtime);
    const path = posix.join(root, directory.path);
    log(`Limpiando generación obsoleta: ${path}`);
    try {
      // Keep the root's metadata from the original inventory and never follow links.
      const latest = await client.lstat(path);
      if (
        latest.isSymbolicLink ||
        !latest.isDirectory ||
        ['mode', 'uid', 'gid'].some((key) => latest[key] !== directory[key])
      )
        throw new LocalError('La carpeta de generación cambió durante la limpieza.');
      const entries = inventory
        .filter((entry) => entry.path.startsWith(directory.path + '/'))
        .map((entry) => ({ ...entry, path: entry.path.slice(directory.path.length + 1) }));
      await removeInventory(client, path, entries, (_done, _total, entry, failure) => {
        log(
          `${failure ? 'No eliminado' : 'Eliminado'}: ${path}/${entry.path}${failure ? ' · ' + failure : ''}`,
        );
      });
      await safeRemote(client, path, 'd');
      await client.rmdir(path, false);
      if (await client.exists(path))
        throw new LocalError('No se confirmó la eliminación de la carpeta obsoleta.');
      removed.push(directory.path);
      log(`Eliminada generación obsoleta: ${path}`);
    } catch (cause) {
      const message = removalFailure(cause, directory.path).message;
      errors.set(directory.path, message);
      log(message);
    }
  }
  let remaining,
    keyGenerations = [...new Set([...previous, ...removed])].filter(
      (name) =>
        /^(?:[a-z\d]{8}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(name) &&
        name !== runtime.generation,
    ),
    verified = false;
  try {
    const finalInventory = await inventoryRemoval(client, root);
    await verifyPassengerSelection(client, target, runtime);
    remaining = finalInventory.filter(
      (entry) =>
        entry.type === 'directory' &&
        !entry.path.includes('/') &&
        entry.path !== runtime.generation,
    );
    const present = new Set(finalInventory.map(({ path }) => path.split('/')[0]));
    keyGenerations = keyGenerations.filter((name) => !present.has(name));
    verified = true;
  } catch {
    remaining = directories.filter((entry) => !removed.includes(entry.path));
  }
  return {
    kept: current,
    removed,
    keyGenerations,
    verified,
    remaining: remaining.map(({ path }) => ({
      path,
      error: errors.get(path) || 'Sin eliminación confirmada.',
    })),
  };
}
