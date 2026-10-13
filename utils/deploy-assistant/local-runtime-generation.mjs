import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { resolve, dirname, parse } from 'node:path';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { LocalError } from './local-runtime.mjs';
import { digest } from './yaml-files.mjs';
import { validateEnvelope } from './local-secrets.mjs';

export function generationPaths(root, environment, generation) {
  if (
    !['dev', 'main'].includes(environment) ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(generation)
  )
    throw new LocalError('Generación local inválida.', 400);
  const directory = resolve(root, '.local', environment, 'local', 'deployments', generation);
  return {
    directory,
    runtimeFile: resolve(directory, 'runtime.yaml'),
    secretFile: resolve(directory, 'secrets.enc.json'),
  };
}
async function safePath(path) {
  let current = resolve(path);
  const volume = parse(current).root;
  while (current !== volume) {
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) throw new LocalError('No se admiten enlaces en el runtime local.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    current = dirname(current);
  }
}
async function writeNew(path, text) {
  const handle = await open(path, 'wx', 0o600);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function readRegular(path) {
  await safePath(path);
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 128 * 1024)
      throw new LocalError('El runtime local debe contener ficheros regulares de hasta 128 KiB.');
    const bytes = Buffer.alloc(128 * 1024 + 1);
    let size = 0;
    while (size < bytes.length) {
      const part = await handle.read(bytes, size, bytes.length - size, size);
      if (!part.bytesRead) break;
      size += part.bytesRead;
    }
    if (size > 128 * 1024) throw new LocalError('El runtime local supera 128 KiB.');
    return bytes.subarray(0, size).toString('utf8');
  } finally {
    await handle.close();
  }
}
const currentFile = (root, environment) => {
  if (!['dev', 'main'].includes(environment)) throw new LocalError('Entorno local inválido.');
  return resolve(root, '.local', environment, 'local', 'current-runtime.json');
};
export async function saveLocalGeneration(root, template, encoded, signature) {
  if (template.publicOnly)
    throw new LocalError(
      'El modo de saludo público se ha retirado. Genera el runtime de nuevo.',
      400,
    );
  validateEnvelope(encoded);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(template.keyEnv || ''))
    throw new LocalError(
      'La variable de contraseña del runtime debe tener un nombre de variable de entorno válido.',
      400,
    );
  if (Buffer.byteLength(template.yaml) > 128 * 1024)
    throw new LocalError('El runtime supera 128 KiB.', 413);
  const paths = generationPaths(root, template.environment, template.generation);
  await safePath(paths.directory);
  await mkdir(dirname(paths.directory), { recursive: true, mode: 0o700 });
  await safePath(paths.directory);
  await mkdir(paths.directory, { mode: 0o700 });
  await writeNew(paths.runtimeFile, template.yaml);
  await writeNew(paths.secretFile, encoded);
  const metadata = {
    generation: template.generation,
    environment: template.environment,
    ...paths,
    keyEnv: template.keyEnv,
    passwordName: `launcher.runtime.local.${template.environment}.${template.generation}.password`,
    count: template.names.length,
    publicOnly: Boolean(template.publicOnly),
    signature: digest(signature),
    runtimeVersion: digest(template.yaml),
    secretVersion: digest(encoded),
  };
  const pointer = currentFile(root, template.environment);
  await safePath(pointer);
  const temp = resolve(dirname(pointer), `.${randomUUID()}.runtime.tmp`);
  try {
    await writeNew(temp, JSON.stringify(metadata));
    await rename(temp, pointer);
  } finally {
    await unlink(temp).catch(() => {});
  }
  return metadata;
}
export async function loadLocalGeneration(root, environment) {
  let metadata;
  try {
    metadata = JSON.parse(await readRegular(currentFile(root, environment)));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new LocalError('No se pudo cargar la generación local. Genera el runtime de nuevo.');
  }
  const keys = [
    'generation',
    'environment',
    'directory',
    'runtimeFile',
    'secretFile',
    'keyEnv',
    'passwordName',
    'count',
    'publicOnly',
    'signature',
    'runtimeVersion',
    'secretVersion',
  ];
  if (
    !metadata ||
    typeof metadata !== 'object' ||
    Object.keys(metadata).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(metadata, key))
  )
    throw new LocalError(
      'El descriptor del runtime local es inválido. Genera el runtime de nuevo.',
    );
  const paths = generationPaths(root, environment, metadata.generation || '');
  if (
    metadata.environment !== environment ||
    metadata.runtimeFile !== paths.runtimeFile ||
    metadata.secretFile !== paths.secretFile ||
    metadata.directory !== paths.directory ||
    !Number.isSafeInteger(metadata.count) ||
    metadata.count < 0 ||
    typeof metadata.publicOnly !== 'boolean' ||
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(metadata.keyEnv || '') ||
    metadata.passwordName !==
      `launcher.runtime.local.${environment}.${metadata.generation}.password` ||
    ![metadata.signature, metadata.runtimeVersion, metadata.secretVersion].every(
      (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value),
    )
  )
    throw new LocalError(
      'El descriptor del runtime local es inválido. Genera el runtime de nuevo.',
    );
  return metadata;
}
export async function verifyLocalGeneration(metadata) {
  if (metadata.publicOnly)
    throw new LocalError('El modo de saludo público se ha retirado. Genera el runtime de nuevo.');
  const [yaml, encoded] = await Promise.all([
    readRegular(metadata.runtimeFile),
    readRegular(metadata.secretFile),
  ]);
  if (digest(yaml) !== metadata.runtimeVersion || digest(encoded) !== metadata.secretVersion)
    throw new LocalError('Los ficheros de la generación cambiaron. Genera el runtime de nuevo.');
}
