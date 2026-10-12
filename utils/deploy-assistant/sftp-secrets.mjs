import { createHash, randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { Writable } from 'node:stream';
import { LocalError } from './local-runtime.mjs';
import { safeRemote } from './sftp-runtime.mjs';
import { validateEnvelope } from './local-secrets.mjs';

const limit = 128 * 1024;
const hash = (value) => createHash('sha256').update(value).digest('hex');
export const remoteSecretReference = (target) =>
  hash(
    JSON.stringify([target.id, target.host, target.port, target.fingerprint, target.secretFile]),
  );
export async function downloadSecrets(client, target, path = target.secretFile) {
  if (!(await safeRemote(client, path, '-')))
    return { path, exists: false, encoded: '', version: 'missing' };
  const stat = await client.stat(path);
  if (!Number.isSafeInteger(stat.size) || stat.size < 1 || stat.size > limit)
    throw new LocalError(
      'El fichero cifrado remoto supera el límite de 128 KiB o está vacío.',
      413,
    );
  let size = 0;
  const chunks = [];
  const sink = new Writable({
    write(chunk, _encoding, callback) {
      size += chunk.length;
      if (size > limit)
        callback(new LocalError('El fichero remoto supera el límite de 128 KiB.', 413));
      else {
        chunks.push(Buffer.from(chunk));
        callback();
      }
    },
  });
  await client.get(path, sink);
  if (size !== stat.size)
    throw new LocalError('El fichero remoto cambió durante la descarga. Recárgalo.');
  const bytes = Buffer.concat(chunks),
    encoded = bytes.toString('utf8');
  validateEnvelope(encoded);
  return { path, exists: true, encoded, version: hash(bytes) };
}
export async function uploadSecrets(client, target, body) {
  validateEnvelope(body.encoded);
  if (body.reference !== remoteSecretReference(target))
    throw new LocalError(
      'La instalación o la ruta del fichero han cambiado. Recarga antes de guardar.',
    );
  const original = await downloadSecrets(client, target);
  if (body.version !== original.version)
    throw new LocalError(
      'El fichero remoto ha cambiado. Descarga tus cambios y recarga antes de subir.',
    );
  const path = target.secretFile,
    dir = posix.dirname(path),
    temp = posix.join(dir, `.${randomUUID()}.enc.json`);
  let created = false;
  try {
    await safeRemote(client, dir, 'd');
    if (!(await client.exists(dir))) await client.mkdir(dir, true);
    await safeRemote(client, dir, 'd');
    // wx prevents replacement; restrict access before any encrypted bytes are written.
    if (await client.exists(temp))
      throw new LocalError('El temporal ya existe. Reintenta la subida.');
    created = true;
    await client.put(Buffer.from(body.encoded), temp, {
      writeStreamOptions: { flags: 'wx', mode: 0o600 },
    });
    const staged = await downloadSecrets(client, target, temp);
    if (staged.version !== hash(Buffer.from(body.encoded)))
      throw new LocalError('La verificación del fichero subido falló. El original se conserva.');
    if ((await downloadSecrets(client, target)).version !== body.version)
      throw new LocalError('El fichero remoto cambió durante la subida. El original se conserva.');
    // OpenSSH extension replaces an existing file atomically. Never fall back to delete + put.
    if (original.exists) {
      try {
        await client.posixRename(temp, path);
      } catch {
        throw new LocalError(
          'No se pudo confirmar el reemplazo atómico. Comprueba soporte de posix-rename y permisos; recarga para comprobar el fichero remoto.',
        );
      }
    } else await client.rename(temp, path); // standard SFTP rename must fail if the destination exists
    created = false;
    const saved = await downloadSecrets(client, target);
    if (saved.version !== staged.version)
      throw new LocalError(
        'No se pudo verificar el fichero final. Recarga y revisa el hosting antes de continuar.',
      );
    return { version: saved.version, reference: remoteSecretReference(target) };
  } finally {
    if (created) await client.delete(temp).catch(() => {});
  }
}
