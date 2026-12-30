import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, lstat, realpath, readFile } from 'node:fs/promises';
import { resolve, sep, posix } from 'node:path';
import { Writable } from 'node:stream';
import { isIP } from 'node:net';
import { LocalError } from './local-runtime.mjs';
import { removalFailure } from './sftp-removal.mjs';

const fail = (text) => {
  throw new LocalError(text);
};
const privateName = (name) =>
  /^(?:\..*|private(?:\..*)?|secrets?(?:[._-].*)?|data|files|tmp|node_modules)$/i.test(name) ||
  /\.(?:env|pem|key|p12|pfx|log|ffs_db|ffs_lock)$/i.test(name);
const privateDirectoryName = (name) =>
  privateName(name) || /^(?:uploads?|photos?|fotos?|images?|media|storage)$/i.test(name);
export function validateTarget(body, { allowHttp = false } = {}) {
  const required = [
    'id',
    'name',
    'branch',
    'environment',
    'host',
    'port',
    'remoteDir',
    'url',
    'fingerprint',
  ];
  if (
    !body ||
    required.some((k) => typeof body[k] !== 'string') ||
    Object.keys(body).some((k) => ![...required, 'username', 'password', 'secretFile'].includes(k))
  )
    fail('Configuración de instalación inválida.');
  const t = Object.fromEntries(required.map((k) => [k, body[k].trim()]));
  if (
    !/^[a-zA-Z0-9_-]{1,64}$/.test(t.id) ||
    !t.name ||
    t.name.length > 100 ||
    /[\x00-\x1f\x7f]/.test(t.name + t.branch) ||
    !t.branch ||
    t.branch.length > 128 ||
    t.branch === '(HEAD separado)'
  )
    fail('Nombre, identificador o rama inválidos.');
  if (
    !['dev', 'main'].includes(t.environment) ||
    (['dev', 'main'].includes(t.branch) && t.branch !== t.environment) ||
    (t.environment === 'main' && t.branch !== 'main')
  )
    fail('main exige la rama main; una rama auxiliar debe utilizar el perfil dev.');
  if (
    !(isIP(t.host) || /^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(t.host)) ||
    !/^\d{1,5}$/.test(t.port) ||
    +t.port < 1 ||
    +t.port > 65535
  )
    fail('Host o puerto SFTP inválidos.');
  if (
    !t.remoteDir.startsWith('/') ||
    t.remoteDir === '/' ||
    t.remoteDir.length > 512 ||
    /[\\\x00-\x1f\x7f]/.test(t.remoteDir) ||
    t.remoteDir.split('/').some((p) => p === '.' || p === '..') ||
    posix.normalize(t.remoteDir).replace(/\/$/, '') !== t.remoteDir
  )
    fail('Usa una carpeta SFTP absoluta y específica para la aplicación, sin segmentos relativos.');
  let url;
  try {
    url = new URL(t.url);
  } catch {
    fail('URL de publicación inválida.');
  }
  if (
    (!allowHttp && url.protocol !== 'https:') ||
    (allowHttp && !['http:', 'https:'].includes(url.protocol)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /%2f|%5c|%2e/i.test(url.pathname)
  )
    fail('La URL debe ser HTTPS, sin credenciales, consulta ni fragmento.');
  t.url = url.href.replace(/\/$/, '');
  if (t.fingerprint && !/^SHA256:[A-Za-z0-9+/]{43}=?$/.test(t.fingerprint))
    fail('La huella SSH debe tener formato SHA256:base64.');
  t.fingerprint = t.fingerprint.replace(/=$/, '');
  if (body.secretFile !== undefined && typeof body.secretFile !== 'string')
    fail('Ruta del fichero de secretos inválida.');
  t.secretFile = body.secretFile?.trim() || posix.join(t.remoteDir, '.local', 'secrets.enc.json');
  if (
    !t.secretFile.startsWith('/') ||
    t.secretFile.length > 512 ||
    /[\\\x00-\x1f\x7f]/.test(t.secretFile) ||
    t.secretFile.split('/').some((p) => p === '.' || p === '..') ||
    posix.normalize(t.secretFile) !== t.secretFile ||
    !t.secretFile.endsWith('.enc.json')
  )
    fail('Usa una ruta SFTP absoluta a un fichero .enc.json, sin segmentos relativos.');
  if (
    t.secretFile.startsWith(t.remoteDir + '/') &&
    !t.secretFile.startsWith(t.remoteDir + '/.local/')
  )
    fail(
      'Dentro de la aplicación, el sobre debe estar en .local/. Para otras rutas usa un directorio privado externo al paquete.',
    );
  return t;
}

// Traverse only the public package. Reject rather than silently omit unexpected data.
export async function packageManifest(root, expected) {
  const base = resolve(root, 'release/node');
  if ((await lstat(base)).isSymbolicLink() || (await realpath(base)) !== base)
    fail('El paquete no puede estar enlazado a otra carpeta.');
  let application;
  try {
    application = JSON.parse(await readFile(resolve(base, 'APPLICATION'), 'utf8'));
  } catch {
    fail('API de producto no compatible.');
  }
  if (application.templateApi !== 2 || !['demo', 'product'].includes(application.mode))
    fail('API de producto no compatible.');
  let productDestinations = [];
  if (application.mode === 'product') {
    productDestinations = application.destinations ?? ['local', 'dinahosting', 'aws'];
    if (
      !Array.isArray(productDestinations) ||
      !productDestinations.length ||
      new Set(productDestinations).size !== productDestinations.length ||
      productDestinations.some((destination) => !['local', 'dinahosting', 'aws'].includes(destination))
    )
      fail('API de producto no compatible.');
  }
  const files = [];
  const topFiles = new Set(['start.cjs', 'package.json', 'REVISION', 'ENVIRONMENT', 'APPLICATION']);
  const roots = ['config', 'swagger-ui', 'apps/backend/dist', 'apps/frontend/dist'];
  const productFiles = new Set([
    '_product/backend.cjs',
    '_product/definition.cjs',
    ...[
      'base.yaml',
      ...['dev', 'main'].map((env) => `environments/${env}.yaml`),
      ...productDestinations.map((dest) => `destinations/${dest}.yaml`),
    ].map((path) => 'product/config/' + path),
  ]);
  const walk = async (dir, prefix = '') => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (privateName(entry.name) || /[\\\x00-\x1f\x7f]/.test(entry.name) || entry.isSymbolicLink())
        fail(
          'El paquete contiene una ruta privada, oculta o enlazada. Regenera el artefacto público.',
        );
      const path = resolve(dir, entry.name);
      if (!path.startsWith(base + sep) || !(await realpath(path)).startsWith(base + sep))
        fail('Ruta de paquete fuera del artefacto.');
      const permitted =
        topFiles.has(rel) ||
        productFiles.has(rel) ||
        roots.some((r) => rel === r || rel.startsWith(r + '/'));
      const ancestor = [...roots, ...productFiles].some((r) => r.startsWith(rel + '/'));
      if (entry.isDirectory() && (permitted || ancestor)) await walk(path, rel);
      else if (entry.isFile() && permitted) {
        const stat = await lstat(path);
        if (stat.size > 64 * 1024 * 1024 || files.length >= 10000)
          fail('El paquete supera los límites de tamaño o número de ficheros.');
        files.push({ path: rel, size: stat.size, hash: await localHash(path), local: path });
      } else fail('El paquete contiene una ruta que no pertenece al bundle Node.');
    }
  };
  await walk(base);
  if (
    [
      ...topFiles,
      'apps/backend/dist/server.js',
      'apps/frontend/dist/index.html',
      'config/base.yaml',
    ].some((p) => !files.some((f) => f.path === p))
  )
    fail('El paquete Node está incompleto.');
  if (
    application.mode === 'product' &&
    [...productFiles].some((path) => !files.some((file) => file.path === path))
  )
    fail('El paquete del producto está incompleto.');
  if (application.mode === 'demo' && files.some((file) => productFiles.has(file.path)))
    fail('El paquete mezcla dos modos de aplicación.');
  const environment = (await readFile(resolve(base, 'ENVIRONMENT'), 'utf8')).trim();
  const revision = (await readFile(resolve(base, 'REVISION'), 'utf8')).trim();
  const { name: project } = JSON.parse(await readFile(resolve(base, 'package.json'), 'utf8'));
  if (
    environment !== expected.environment ||
    revision !== expected.revision ||
    !/^[a-z][a-z0-9-]{0,31}$/.test(project)
  )
    fail('El paquete no corresponde al entorno y revisión seleccionados. Vuelve a construir.');
  files.sort((a, b) => a.path.localeCompare(b.path));
  return {
    files,
    project,
    environment,
    revision,
    digest: createHash('sha256')
      .update(JSON.stringify(files.map(({ path, size, hash }) => ({ path, size, hash }))))
      .digest('hex'),
  };
}
async function localHash(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
async function remoteHash(sftp, path, size) {
  const hash = createHash('sha256');
  let bytes = 0;
  const sink = new Writable({
    write(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > size) callback(new Error('size'));
      else {
        hash.update(chunk);
        callback();
      }
    },
  });
  await sftp.get(path, sink);
  if (bytes !== size)
    fail('Un fichero remoto cambió durante la comparación. Repite la comparación.');
  return hash.digest('hex');
}
export async function safeRemote(sftp, path, expectedType) {
  let current = '';
  const parts = path.split('/').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    current += '/' + parts[i];
    const type = await sftp.exists(current); // uses lstat, so symlinks are not followed
    const wanted = i === parts.length - 1 ? expectedType : 'd';
    if (type && type !== wanted)
      fail('La ruta remota contiene un enlace o un tipo de archivo incompatible.');
  }
  return await sftp.exists(path);
}
const targetProtectedDirectories = (target) =>
  Array.isArray(target.protectedDirectories) ? target.protectedDirectories : [];
const isProtectedPath = (path, protectedDirectories) =>
  protectedDirectories.some((directory) => path === directory || path.startsWith(directory + '/'));
async function extraRemoteFiles(sftp, target, expectedPaths) {
  const root = target.remoteDir;
  const extras = [];
  const protectedDirectories = targetProtectedDirectories(target);
  let visited = 0;
  async function walk(directory, relative, depth) {
    if (depth > 64) fail('El inventario SFTP supera 64 niveles de carpetas. Revisa el destino.');
    if (!(await safeRemote(sftp, directory, 'd')))
      fail('La carpeta remota cambió durante la comparación. Repite el chequeo SFTP.');
    const listed = await sftp.list(directory);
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
        fail('El servidor devolvió un nombre SFTP no válido. No se puede comparar el destino.');
      names.add(name);
    }
    for (const name of [...names].sort()) {
      // Private and hidden areas are managed separately and may contain user data or secrets.
      if (privateName(name)) continue;
      if (++visited > 20000)
        fail('El inventario SFTP supera 20000 entradas. Revisa el destino.');
      const path = posix.join(directory, name);
      const relativePath = relative ? `${relative}/${name}` : name;
      if (path.length > 4096 || !path.startsWith(root + '/'))
        fail('Una ruta extra sale de la carpeta de aplicación o es demasiado larga.');
      if (isProtectedPath(path, protectedDirectories)) continue;
      let stat;
      try {
        stat = await sftp.lstat(path);
      } catch {
        fail('El destino cambió mientras se comparaba. Repite el chequeo SFTP.');
      }
      if (stat.isSymbolicLink) {
        if (!privateDirectoryName(name) && !expectedPaths.has(relativePath))
          extras.push({
            path: relativePath,
            size: stat.size,
            type: 'link',
            modified: stat.modifyTime,
            mode: stat.mode,
            uid: stat.uid,
            gid: stat.gid,
            action: 'extra',
            previous: null,
          });
      } else if (stat.isDirectory) {
        if (privateDirectoryName(name)) continue;
        await walk(path, relativePath, depth + 1);
      } else if (stat.isFile) {
        if (!expectedPaths.has(relativePath))
          extras.push({
            path: relativePath,
            size: stat.size,
            type: 'file',
            modified: stat.modifyTime,
            mode: stat.mode,
            uid: stat.uid,
            gid: stat.gid,
            action: 'extra',
            previous: null,
          });
      } else {
        fail('El destino contiene un tipo de fichero SFTP no compatible. Revisa la carpeta.');
      }
    }
  }
  await walk(root, '', 0);
  return extras;
}
export async function comparePackage(sftp, target, manifest, progress = () => {}) {
  const rootType = await safeRemote(sftp, target.remoteDir, 'd');
  const entries = [];
  const expectedPaths = new Set(manifest.files.map((file) => file.path));
  for (const file of manifest.files) {
    const path = posix.join(target.remoteDir, file.path);
    const type = await safeRemote(sftp, path, '-');
    let action = 'create';
    let previous = null;
    if (type) {
      const stat = await sftp.stat(path);
      if (stat.size > 64 * 1024 * 1024)
        fail('Un fichero remoto supera el límite de comparación de 64 MiB. Revisa el destino.');
      previous = await remoteHash(sftp, path, stat.size);
      action = previous === file.hash ? 'same' : 'replace';
    }
    entries.push({ path: file.path, size: file.size, action, previous });
    progress(entries.length, manifest.files.length);
  }
  const currentRootType = await safeRemote(sftp, target.remoteDir, 'd');
  if (currentRootType !== rootType)
    fail('La carpeta remota cambió durante la comparación. Repite el chequeo SFTP.');
  if (currentRootType) entries.push(...(await extraRemoteFiles(sftp, target, expectedPaths)));
  return entries;
}
export async function removeExtraFiles(sftp, target, manifest, reviewed, progress = () => {}) {
  const current = await comparePackage(sftp, target, manifest);
  const reviewedExtras = reviewed.filter((entry) => entry.action === 'extra');
  const currentExtras = current.filter((entry) => entry.action === 'extra');
  if (JSON.stringify(currentExtras) !== JSON.stringify(reviewedExtras))
    fail('La lista de extras cambió desde la revisión. Mantén el sitio en mantenimiento y compara de nuevo.');
  const extras = reviewedExtras;
  const deleted = [],
    failures = [];
  for (const [index, entry] of extras.entries()) {
    let failure = '';
    try {
      const path = posix.join(target.remoteDir, entry.path),
        parent = posix.dirname(path),
        relativeParts = entry.path.split('/');
      if (
        !path.startsWith(target.remoteDir + '/') ||
        isProtectedPath(path, targetProtectedDirectories(target))
      )
        fail('El fichero está fuera de la zona de código pública permitida para limpiar.');
      if (
        relativeParts.some(
          (part, position) =>
            privateName(part) || (position < relativeParts.length - 1 && privateDirectoryName(part)),
        )
      )
        fail('El fichero está dentro de una ruta privada o de datos protegida.');
      if (!(await safeRemote(sftp, parent, 'd')))
        fail('La carpeta padre cambió desde la comparación. Repite la revisión SFTP.');
      const stat = await sftp.lstat(path),
        sameType = entry.type === 'link' ? stat.isSymbolicLink : stat.isFile;
      if (
        !sameType ||
        stat.size !== entry.size ||
        stat.modifyTime !== entry.modified ||
        stat.mode !== entry.mode ||
        stat.uid !== entry.uid ||
        stat.gid !== entry.gid
      )
        fail('El fichero cambió desde la comparación. Vuelve a revisar la lista antes de borrar.');
      await sftp.delete(path);
      if (await sftp.exists(path))
        fail('El servidor no confirmó el borrado. Vuelve a consultar el destino.');
      deleted.push(entry.path);
    } catch (cause) {
      failure = removalFailure(cause, entry.path).message;
      failures.push({ path: entry.path, error: failure });
    }
    progress(index + 1, extras.length, entry, failure);
  }
  return {
    deleted,
    failures,
    entries: await comparePackage(sftp, target, manifest),
  };
}
export async function uploadPackage(sftp, target, manifest, reviewed, progress = () => {}) {
  const current = await comparePackage(sftp, target, manifest);
  if (JSON.stringify(current) !== JSON.stringify(reviewed))
    fail('El destino ha cambiado desde la comparación. Revisa un nuevo plan antes de subir.');
  // REVISION is last. A failed/partial transfer must never be reported as a complete deployment.
  const pending = current
    .filter((e) => e.action === 'create' || e.action === 'replace')
    .sort((a, b) => (a.path === 'REVISION' ? 1 : b.path === 'REVISION' ? -1 : 0));
  for (let i = 0; i < pending.length; i++) {
    const entry = pending[i],
      file = manifest.files.find((f) => f.path === entry.path);
    if ((await localHash(file.local)) !== file.hash)
      fail('El paquete local cambió durante la subida. Regenera y compara.');
    const path = posix.join(target.remoteDir, entry.path),
      dir = posix.dirname(path);
    await safeRemote(sftp, path, '-');
    if (!(await sftp.exists(dir))) await sftp.mkdir(dir, true);
    await safeRemote(sftp, dir, 'd');
    await sftp.put(file.local, path); // standard put: supported by more servers than fastPut/rename extensions
    if ((await remoteHash(sftp, path, file.size)) !== file.hash)
      fail(
        'La verificación de la copia remota ha fallado. Mantén el sitio detenido y repite la comparación.',
      );
    progress(i + 1, pending.length, entry.path);
  }
  return pending.length;
}
export async function defaultSftp() {
  const { default: Client } = await import('ssh2-sftp-client');
  return new Client('deploy-assistant', { error: () => {}, end: () => {}, close: () => {} });
}
export function connectOptions(target, credentials, onFingerprintMismatch = () => {}) {
  if (!target.fingerprint)
    fail('Introduce y verifica la huella SSH del hosting antes de conectar.');
  return {
    host: target.host,
    port: +target.port,
    username: credentials.username,
    password: credentials.password,
    readyTimeout: 15000,
    retries: 0,
    keepaliveInterval: 10000,
    keepaliveCountMax: 3,
    hostVerifier: (key) => {
      const received =
        'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=$/, '');
      if (received === target.fingerprint) return true;
      onFingerprintMismatch(
        new LocalError(
          `La huella SSH del servidor no coincide. Esperada: ${target.fingerprint}. Recibida: ${received}. Se ha rechazado la conexión antes de autenticar. Verifica la nueva huella con Dinahosting antes de actualizar la configuración. Mantén el sitio detenido si la operación no terminó.`,
        ),
      );
      return false;
    },
  };
}
export async function probeFingerprint(target, factory = defaultSftp) {
  const sftp = await factory();
  let fingerprint = '';
  try {
    await sftp.connect({
      host: target.host,
      port: +target.port,
      username: 'fingerprint-probe',
      readyTimeout: 15000,
      retries: 0,
      hostVerifier: (key) => {
        fingerprint =
          'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=$/, '');
        return false;
      },
    });
  } catch {
    /* rejection is intentional: no authentication credentials are sent */
  } finally {
    await sftp.end().catch(() => {});
  }
  if (!fingerprint) fail('No se pudo consultar la huella SSH. Comprueba host, puerto y conexión.');
  return fingerprint;
}
