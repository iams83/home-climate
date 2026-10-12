import { open, lstat, mkdir, rename, unlink, link } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve, dirname, parse as parsePath, posix } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { LocalError } from './local-runtime.mjs';
import { safeRemote } from './sftp-runtime.mjs';

export const yamlLimit = 128 * 1024;
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export function configurationFilename(path, catalog = false) {
  if (
    typeof path !== 'string' ||
    path.length > 1024 ||
    /[\x00-\x1f]/.test(path) ||
    !/\.(ya?ml|json)$/i.test(path) ||
    (!catalog && !/\.ya?ml$/i.test(path)) ||
    /(?:secrets?|credentials?|\.env|\.git|node_modules)(?:[.\\/]|$)/i.test(path)
  )
    throw new LocalError(
      'Selecciona un fichero YAML de configuración, nunca un fichero de secretos.',
      400,
    );
}
async function safeLocal(path) {
  const absolute = resolve(path),
    root = parsePath(absolute).root;
  let current = absolute;
  while (current !== root) {
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink())
        throw new LocalError('No se admiten enlaces en las rutas de configuración.', 409);
    } catch (cause) {
      if (cause.code !== 'ENOENT') throw cause;
    }
    current = dirname(current);
  }
}
export async function readYamlFile(path) {
  configurationFilename(path, true);
  await safeLocal(path);
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > yamlLimit)
      throw new LocalError('Fichero no regular o mayor de 128 KiB.', 413);
    const bytes = Buffer.alloc(yamlLimit + 1);
    let size = 0;
    while (size < bytes.length) {
      const part = await handle.read(bytes, size, bytes.length - size, size);
      if (!part.bytesRead) break;
      size += part.bytesRead;
    }
    if (size > yamlLimit) throw new LocalError('El fichero supera 128 KiB.', 413);
    const data = bytes.subarray(0, size);
    return { exists: true, content: data.toString('utf8'), version: digest(data) };
  } catch (cause) {
    if (cause.code === 'ENOENT') return { exists: false, content: '', version: 'missing' };
    throw cause;
  } finally {
    await handle?.close();
  }
}
export async function saveYamlFile(path, content, version) {
  if (Buffer.byteLength(content) > yamlLimit)
    throw new LocalError('El fichero supera 128 KiB.', 413);
  const original = await readYamlFile(path);
  if (original.version !== version)
    throw new LocalError(
      'El fichero cambió fuera del editor. Conserva el borrador y recarga.',
      409,
    );
  await mkdir(dirname(path), { recursive: true });
  await safeLocal(path);
  const temp = resolve(dirname(path), `.${randomUUID()}.yaml.tmp`);
  try {
    const writer = await open(temp, 'wx', 0o600);
    try {
      await writer.writeFile(content, 'utf8');
      await writer.sync();
    } finally {
      await writer.close();
    }
    if ((await readYamlFile(path)).version !== version)
      throw new LocalError('El fichero cambió durante el guardado.', 409);
    if (original.exists) await rename(temp, path);
    else await link(temp, path);
    return { exists: true, content, version: digest(Buffer.from(content)) };
  } finally {
    await unlink(temp).catch(() => {});
  }
}
export async function readRemoteYaml(client, path) {
  configurationFilename(path, true);
  if (!(await safeRemote(client, path, '-')))
    return { exists: false, content: '', version: 'missing' };
  const stat = await client.stat(path);
  if (stat.size > yamlLimit) throw new LocalError('El fichero remoto supera 128 KiB.', 413);
  let size = 0;
  const chunks = [];
  const sink = new Writable({
    write(chunk, _, done) {
      size += chunk.length;
      if (size > yamlLimit) done(new LocalError('El fichero remoto supera 128 KiB.', 413));
      else {
        chunks.push(Buffer.from(chunk));
        done();
      }
    },
  });
  await client.get(path, sink);
  if (size !== stat.size) throw new LocalError('El fichero remoto cambió durante la lectura.', 409);
  const data = Buffer.concat(chunks);
  return { exists: true, content: data.toString('utf8'), version: digest(data) };
}
export async function saveRemoteYaml(client, path, content, version) {
  if (Buffer.byteLength(content) > yamlLimit)
    throw new LocalError('El fichero supera 128 KiB.', 413);
  const original = await readRemoteYaml(client, path);
  if (original.version !== version)
    throw new LocalError('El YAML remoto cambió. Conserva el borrador y recarga.', 409);
  const dir = posix.dirname(path),
    temp = posix.join(dir, `.${randomUUID()}.yaml`);
  await safeRemote(client, dir, 'd');
  if (!(await client.exists(dir))) await client.mkdir(dir, true);
  await safeRemote(client, dir, 'd');
  if (await client.exists(temp))
    throw new LocalError('El temporal ya existe. Reintenta el guardado.');
  let created = false;
  try {
    created = true;
    await client.put(Buffer.from(content), temp, {
      writeStreamOptions: { flags: 'wx', mode: 0o600 },
    });
    if ((await readRemoteYaml(client, temp)).version !== digest(Buffer.from(content)))
      throw new LocalError('Falló la verificación del temporal remoto.');
    if ((await readRemoteYaml(client, path)).version !== version)
      throw new LocalError('El YAML remoto cambió durante el guardado.', 409);
    if (original.exists) await client.posixRename(temp, path);
    else await client.rename(temp, path);
    const saved = await readRemoteYaml(client, path);
    if (saved.version !== digest(Buffer.from(content)))
      throw new LocalError('No se pudo verificar el YAML remoto guardado. Recarga.');
    return saved;
  } finally {
    if (created) await client.delete(temp).catch(() => {});
  }
}
