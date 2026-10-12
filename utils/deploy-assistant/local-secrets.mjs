import { open, lstat, mkdir, rename, unlink, link } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { LocalError } from './local-runtime.mjs';

const maxSize = 128 * 1024;
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export function validateEnvelope(encoded) {
  if (typeof encoded !== 'string' || Buffer.byteLength(encoded) > maxSize)
    throw new LocalError('El fichero supera el límite de 128 KiB.', 413);
  try {
    const e = JSON.parse(encoded);
    const keys = ['version', 'algorithm', 'kdf', 'salt', 'iv', 'tag', 'ciphertext'];
    if (
      !e ||
      Object.keys(e).length !== keys.length ||
      keys.some((k) => !Object.hasOwn(e, k)) ||
      e.version !== 1 ||
      e.algorithm !== 'aes-256-gcm' ||
      e.kdf !== 'scrypt'
    )
      throw new Error();
    for (const [key, length] of [
      ['salt', 16],
      ['iv', 12],
      ['tag', 16],
      ['ciphertext', null],
    ]) {
      const value = e[key];
      if (
        typeof value !== 'string' ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
      )
        throw new Error();
      const bytes = Buffer.from(value, 'base64');
      if (length ? bytes.length !== length : !bytes.length || bytes.length > 65536)
        throw new Error();
    }
  } catch {
    throw new LocalError(
      'Se requiere un sobre cifrado compatible; no se admite texto sin cifrar.',
      400,
    );
  }
}

// Only the server's configured path is accepted. This module never decrypts an envelope.
export function createLocalSecretStore({ resolveFile }) {
  let pending = Promise.resolve();
  async function target() {
    const file = await resolveFile();
    if (!file) throw new LocalError('El perfil local no utiliza secretos en fichero.', 409);
    return resolve(file);
  }
  async function read(path) {
    let file;
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink())
        throw new LocalError('La ruta debe ser un fichero regular, sin enlaces.', 409);
      if (info.size > maxSize) throw new LocalError('El fichero supera el límite de 128 KiB.', 413);
      file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const bytes = Buffer.alloc(maxSize + 1);
      let size = 0;
      while (size < bytes.length) {
        const { bytesRead } = await file.read(bytes, size, bytes.length - size, size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size > maxSize) throw new LocalError('El fichero supera el límite de 128 KiB.', 413);
      const content = bytes.subarray(0, size);
      validateEnvelope(content.toString('utf8'));
      return { path, exists: true, encoded: content.toString('utf8'), version: digest(content) };
    } catch (error) {
      if (error.code === 'ENOENT') return { path, exists: false, encoded: '', version: 'missing' };
      if (error instanceof LocalError) throw error;
      throw new LocalError(
        'No se pudo acceder al fichero configurado. Revisa los permisos desde tu terminal privada.',
      );
    } finally {
      await file?.close();
    }
  }
  const serial = (fn) => {
    const result = pending.then(fn);
    pending = result.catch(() => {});
    return result;
  };
  return {
    load: () => serial(async () => read(await target())),
    save: ({ encoded, version, reference }) =>
      serial(async () => {
        validateEnvelope(encoded);
        const path = await target();
        // Bind the edit to the configured path that was originally loaded, including profile changes.
        if (reference !== digest(path))
          throw new LocalError(
            'La ruta configurada ha cambiado. Recarga el fichero antes de guardar.',
          );
        const original = await read(path);
        if (original.version !== version)
          throw new LocalError(
            'El fichero ha cambiado fuera del editor. Descarga tus cambios y recarga antes de guardar.',
            409,
          );
        const temp = resolve(dirname(path), `.${randomUUID()}.encrypted.tmp`);
        let created = false;
        try {
          await mkdir(dirname(path), { recursive: true });
          const writer = await open(temp, 'wx', 0o600);
          created = true;
          try {
            await writer.writeFile(encoded, 'utf8');
            await writer.sync();
          } finally {
            await writer.close();
          }
          // Check again after writing the temporary file. External editors should be closed while saving.
          if ((await read(path)).version !== version)
            throw new LocalError(
              'El fichero ha cambiado fuera del editor. Recarga antes de guardar.',
            );
          if ((await target()) !== path)
            throw new LocalError('La ruta configurada ha cambiado. Recarga antes de guardar.');
          if (original.exists) await rename(temp, path);
          else await link(temp, path); // exclusive creation; never replace a file created concurrently
          return { version: digest(Buffer.from(encoded)), reference: digest(path) };
        } catch (error) {
          if (error instanceof LocalError) throw error;
          if (error.code === 'EEXIST')
            throw new LocalError('El fichero ya existe. Recarga antes de guardar.');
          throw new LocalError(
            'No se pudo guardar el fichero. Tus cambios siguen en el navegador.',
          );
        } finally {
          if (created) await unlink(temp).catch(() => {});
        }
      }),
  };
}
export const secretFileReference = (path) => digest(path);
