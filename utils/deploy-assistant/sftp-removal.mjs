import { posix } from 'node:path';
import { LocalError } from './local-runtime.mjs';

export function removalRoot(path) {
  if (
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    path.endsWith('/') ||
    path.length > 512 ||
    posix.normalize(path) !== path ||
    /[\\\x00-\x1f\x7f]/.test(path) ||
    path.split('/').some((part) => part === '.' || part === '..') ||
    /^\/(?:tmp|root|etc|usr|opt|bin|sbin|lib(?:64)?|mnt|media|run|sys|proc|dev)$/.test(path) ||
    /^\/home\/[^/]+$/.test(path) ||
    /\/(?:home|var|srv|www|html|htdocs|public_html|apps?)$/.test(path)
  )
    throw new LocalError(
      'La desinstalación requiere una carpeta SFTP específica de la aplicación, no una raíz compartida.',
    );
  return path;
}

async function directory(sftp, path) {
  let current = '';
  for (const part of path.split('/').filter(Boolean)) {
    current += '/' + part;
    if (!(await sftp.lstat(current)).isDirectory)
      throw new LocalError(
        'La ruta de borrado contiene un enlace o ya no es un directorio. Vuelve a enumerar.',
      );
  }
}

async function metadata(sftp, path) {
  const stat = await sftp.lstat(path);
  const type = stat.isSymbolicLink
    ? 'link'
    : stat.isDirectory
      ? 'directory'
      : stat.isFile
        ? 'file'
        : '';
  if (!type || ![stat.size, stat.modifyTime, stat.mode, stat.uid, stat.gid].every(Number.isFinite))
    throw new LocalError(
      'El inventario contiene un tipo o metadatos no compatibles. No se ha autorizado su borrado.',
    );
  return {
    type,
    size: stat.size,
    modified: stat.modifyTime,
    mode: stat.mode,
    uid: stat.uid,
    gid: stat.gid,
  };
}

// Metadata only: never download files, including private data and secret envelopes.
export async function inventoryRemoval(sftp, root) {
  removalRoot(root);
  await directory(sftp, root);
  const entries = [];
  let visited = 0;
  async function walk(path, depth) {
    if (depth > 64)
      throw new LocalError('El inventario supera 64 niveles de carpetas. Revisa el destino.');
    await directory(sftp, path);
    const listed = await sftp.list(path);
    const names = new Set();
    for (const { name } of listed) {
      if (
        typeof name !== 'string' ||
        !name ||
        name === '.' ||
        name === '..' ||
        /[/\\\x00-\x1f\x7f]/.test(name) ||
        names.has(name)
      )
        throw new LocalError(
          'El servidor devolvió un nombre remoto no válido. No se puede preparar el borrado.',
        );
      names.add(name);
    }
    // Keep Apache protection until all the other contents of each directory are gone.
    for (const name of [...names].sort((a, b) =>
      a === '.htaccess' ? 1 : b === '.htaccess' ? -1 : a < b ? -1 : a > b ? 1 : 0,
    )) {
      if (++visited > 20000)
        throw new LocalError('El inventario supera 20000 entradas. Revisa el destino.');
      const full = posix.join(path, name);
      if (full.length > 4096 || !full.startsWith(root + '/'))
        throw new LocalError(
          'Una ruta del inventario sale de la carpeta seleccionada o es demasiado larga.',
        );
      await directory(sftp, path);
      const entry = { path: posix.relative(root, full), ...(await metadata(sftp, full)) };
      if (entry.type === 'directory') await walk(full, depth + 1);
      entries.push(entry);
    }
  }
  await walk(root, 0);
  return entries;
}

function removalFailure(cause, path) {
  if (cause instanceof LocalError)
    return new LocalError(`No se pudo completar «${path}»: ${cause.message}`);
  const statuses = new Map([
    [2, 'SFTP_NO_SUCH_FILE'],
    [3, 'SFTP_PERMISSION_DENIED'],
    [4, 'SFTP_FAILURE'],
    [6, 'SFTP_NO_CONNECTION'],
    [7, 'SFTP_CONNECTION_LOST'],
    [8, 'SFTP_UNSUPPORTED'],
  ]);
  const raw = cause?.code;
  const numeric =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && /^\d$/.test(raw)
        ? Number(raw)
        : undefined;
  const networkCodes = [
    'EACCES',
    'EPERM',
    'ENOENT',
    'ECONNRESET',
    'ETIMEDOUT',
    'ECONNABORTED',
    'EPIPE',
    'ENOTCONN',
  ];
  const code = statuses.get(numeric) || (networkCodes.includes(raw) ? raw : 'SFTP_ERROR');
  const advice = ['SFTP_PERMISSION_DENIED', 'EACCES', 'EPERM'].includes(code)
    ? ' Revisa con Dinahosting el propietario y los permisos de la carpeta padre para el usuario SFTP.'
    : '';
  return new LocalError(
    `No se pudo completar el borrado de «${path}» (${code}).${advice} Mantén Passenger detenido y vuelve a enumerar para reintentar.`,
  );
}

export async function removeInventory(sftp, root, reviewed, progress = () => {}) {
  const current = await inventoryRemoval(sftp, root);
  if (JSON.stringify(current) !== JSON.stringify(reviewed))
    throw new LocalError(
      'El contenido remoto cambió desde el inventario. Vuelve a enumerar y confirmar antes de borrar.',
    );
  for (const [index, entry] of reviewed.entries()) {
    const path = posix.join(root, entry.path);
    try {
      await directory(sftp, posix.dirname(path));
      const latest = await metadata(sftp, path);
      const fields =
        entry.type === 'directory'
          ? ['type', 'mode', 'uid', 'gid']
          : ['type', 'size', 'modified', 'mode', 'uid', 'gid'];
      if (fields.some((field) => latest[field] !== entry[field]))
        throw new LocalError(
          'Una entrada cambió durante el borrado. Mantén Passenger detenido y vuelve a enumerar.',
        );
      if (entry.type === 'directory') {
        if ((await sftp.list(path)).length)
          throw new LocalError('Una carpeta tiene contenido nuevo. Vuelve a enumerar y confirmar.');
        await sftp.rmdir(path, false);
      } else await sftp.delete(path);
      if (await sftp.exists(path))
        throw new LocalError(
          'No se pudo verificar la eliminación de una entrada. Vuelve a enumerar antes de continuar.',
        );
      progress(index + 1, reviewed.length, entry);
    } catch (cause) {
      // Paths come from the validated inventory. Server error messages may carry
      // private input, so expose only the relative path and a closed set of codes.
      throw removalFailure(cause, entry.path);
    }
  }
  if ((await inventoryRemoval(sftp, root)).length)
    throw new LocalError(
      'Apareció contenido nuevo en la carpeta. Vuelve a enumerar y confirmar el contenido restante.',
    );
  return reviewed.length;
}
