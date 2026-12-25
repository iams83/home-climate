import { createHash, randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { Writable } from 'node:stream';
import { LocalError } from './local-runtime.mjs';
import { safeRemote } from './sftp-runtime.mjs';

const begin = '# BEGIN web-template runtime';
const end = '# END web-template runtime';
const limit = 256 * 1024;
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const quote = (value) => '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
const httpBlock =
  'RewriteEngine On\nRewriteRule ^ - [F,END]\nRequire all denied\nErrorDocument 403 default\n';

function removeDirectoryHttpBlock(text) {
  const lines = text.split(/\r?\n/);
  const block = httpBlock.trimEnd().split('\n');
  const start = lines.findIndex((_, index) =>
    block.every((line, offset) => lines[index + offset] === line),
  );
  if (start >= 0) lines.splice(start, block.length);
  return lines.join('\n');
}

function managed(original, block, variables = [], prepend = false) {
  const lines = original.split(/\r?\n/);
  const starts = lines.flatMap((line, i) => (line === begin ? [i] : []));
  const ends = lines.flatMap((line, i) => (line === end ? [i] : []));
  if (starts.length !== ends.length || starts.length > 1 || (starts.length && starts[0] >= ends[0]))
    throw new LocalError(
      'El bloque gestionado de .htaccess está incompleto. Revisa sus marcadores antes de reintentar.',
    );
  if (starts.length) lines.splice(starts[0], ends[0] - starts[0] + 1);
  const kept = lines.filter((line) => {
    const match = line.match(/^\s*SetEnv\s+([A-Za-z_][A-Za-z0-9_]*)\b/i);
    if (!match || !variables.includes(match[1])) return true;
    if (/\\\s*$/.test(line))
      throw new LocalError(
        'Una variable gestionada de .htaccess utiliza continuación de línea. Simplifícala antes de reintentar.',
      );
    return false;
  });
  const remaining = kept.join('\n').replace(/^\n+|\n+$/g, '');
  const replacement = begin + '\n' + block + '\n' + end;
  return (
    (prepend ? [replacement, remaining] : [remaining, replacement]).filter(Boolean).join('\n') +
    '\n'
  );
}
async function read(client, path) {
  if (!(await safeRemote(client, path, '-'))) return { version: 'missing', text: '' };
  const stat = await client.stat(path);
  if (!Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > limit)
    throw new LocalError('.htaccess supera el límite de 256 KiB. No se ha modificado.');
  const chunks = [];
  let size = 0;
  await client.get(
    path,
    new Writable({
      write(chunk, _encoding, done) {
        size += chunk.length;
        if (size > limit) done(new LocalError('.htaccess supera el límite de 256 KiB.'));
        else {
          chunks.push(Buffer.from(chunk));
          done();
        }
      },
    }),
  );
  const bytes = Buffer.concat(chunks);
  const text = bytes.toString('utf8');
  if (size !== stat.size || !Buffer.from(text).equals(bytes) || text.includes('\0'))
    throw new LocalError(
      '.htaccess cambió durante la lectura o no es texto UTF-8. No se ha modificado.',
    );
  return { version: digest(bytes), text };
}
async function permissions(client, path, mode) {
  if (((await client.stat(path)).mode & 0o777) !== mode) await client.chmod(path, mode);
  if (((await client.stat(path)).mode & 0o777) !== mode)
    throw new LocalError('No se pudieron verificar los permisos de los archivos Passenger.');
}
async function save(client, path, transform, mode = 0o644) {
  const original = await read(client, path);
  const bytes = Buffer.from(transform(original.text));
  if (bytes.length > limit) throw new LocalError('.htaccess supera el límite de 256 KiB.');
  if (digest(bytes) === original.version) {
    await permissions(client, path, mode);
    return;
  }
  const temp = posix.join(posix.dirname(path), `.htaccess.runtime-${randomUUID()}`);
  let staged = false;
  try {
    if (await client.exists(temp)) throw new LocalError('El temporal de Passenger ya existe.');
    staged = true;
    await client.put(bytes, temp, { writeStreamOptions: { flags: 'wx', mode: 0o600 } });
    await permissions(client, temp, mode);
    if ((await read(client, temp)).version !== digest(bytes))
      throw new LocalError('Falló la verificación de .htaccess. Se conserva el original.');
    if ((await read(client, path)).version !== original.version)
      throw new LocalError(
        '.htaccess cambió durante la actualización. Se conserva el cambio externo.',
      );
    if (original.version === 'missing') await client.rename(temp, path);
    else {
      try {
        await client.posixRename(temp, path);
      } catch {
        throw new LocalError(
          'No se pudo reemplazar .htaccess atómicamente. Comprueba posix-rename y permisos.',
        );
      }
    }
    staged = false;
    await permissions(client, path, mode);
    if ((await read(client, path)).version !== digest(bytes))
      throw new LocalError(
        'No se pudo verificar .htaccess final. Mantén la aplicación detenida y reintenta.',
      );
  } finally {
    if (staged) await client.delete(temp).catch(() => {});
  }
}
export async function configurePassenger(client, target, runtime, password) {
  const runtimeFile = runtime.serverRuntimeFile;
  if (
    typeof password !== 'string' ||
    Buffer.byteLength(password) < 16 ||
    Buffer.byteLength(password) > 1024 ||
    /[\x00-\x1f\x7f]/.test(password) ||
    typeof runtimeFile !== 'string' ||
    !runtimeFile.startsWith('/') ||
    /[\\\x00-\x1f\x7f]/.test(runtimeFile) ||
    typeof runtime.runtimeFile !== 'string' ||
    !runtime.runtimeFile.startsWith(target.remoteDir + '/.local/runtime/') ||
    posix.normalize(runtime.runtimeFile) !== runtime.runtimeFile ||
    !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(runtime.keyEnv) ||
    [
      'WEB_TEMPLATE_DESTINATION',
      'WEB_TEMPLATE_RUNTIME_CONFIG',
      'WEB_TEMPLATE_SECRETS_KEY_FILE',
      'WEB_TEMPLATE_ROOT',
      'WEB_TEMPLATE_ENVIRONMENT',
      'APP_REVISION',
      'NODE_OPTIONS',
      'PATH',
      'LD_PRELOAD',
    ].includes(runtime.keyEnv.toUpperCase())
  )
    throw new LocalError('Configuración de Passenger o contraseña de generación inválida.', 400);
  await safeRemote(client, target.remoteDir, 'd');
  const privateDir = posix.join(target.remoteDir, '.local');
  await safeRemote(client, privateDir, 'd');
  if (!(await client.exists(privateDir))) await client.mkdir(privateDir, true);
  await save(client, posix.join(privateDir, '.htaccess'), (text) => {
    if (
      text
        .split(/\r?\n/)
        .some(
          (line) =>
            /^\s*(Require|Allow|Deny|Order|Satisfy|AuthMerging)\b/i.test(line) &&
            !/^\s*Require\s+all\s+denied\s*$/i.test(line),
        )
    )
      throw new LocalError(
        '.local/.htaccess contiene reglas de acceso propias. Revisa esa protección antes de continuar.',
      );
    return managed(text, 'Require all denied');
  });
  const keyFile = posix.join(posix.dirname(runtime.runtimeFile), 'passenger-key.json');
  await safeRemote(client, posix.dirname(keyFile), 'd');
  if (!(await client.exists(posix.dirname(keyFile))))
    await client.mkdir(posix.dirname(keyFile), true);
  await save(client, keyFile, () => JSON.stringify({ keyEnv: runtime.keyEnv, password }), 0o600);
  const serverKeyFile = posix.join(posix.dirname(runtimeFile), 'passenger-key.json');
  const variables = [
    'WEB_TEMPLATE_DESTINATION',
    'WEB_TEMPLATE_RUNTIME_CONFIG',
    'WEB_TEMPLATE_SECRETS_KEY_FILE',
    runtime.keyEnv,
  ];
  const block = [
    // Apache serves existing files before Passenger. Protect the physical bundle;
    // public assets and Swagger remain available through the application's URLs.
    'RewriteEngine On',
    'RewriteRule ^(?:apps|config|product|_product|swagger-ui)(?:/|$) - [F,END,NC]',
    'RewriteRule ^(?:start\\.cjs|package(?:-lock)?\\.json|REVISION|ENVIRONMENT|APPLICATION)(?:/|$) - [F,END,NC]',
    'RewriteRule (?:^|/)\\. - [F,END]',
    'RewriteRule ^$ index.html [END]',
    'RewriteRule ^[A-Za-z0-9_-]+$ index.html [END]',
    'RewriteRule ^(?:api|assets)(?:/|$) - [END,NC]',
    'RewriteRule ^[A-Za-z0-9_-]+/.+$ index.html [END]',
    'SetEnv WEB_TEMPLATE_DESTINATION dinahosting',
    `SetEnv WEB_TEMPLATE_RUNTIME_CONFIG ${quote(runtimeFile)}`,
    `SetEnv WEB_TEMPLATE_SECRETS_KEY_FILE ${quote(serverKeyFile)}`,
  ].join('\n');
  await save(client, posix.join(target.remoteDir, '.htaccess'), (text) =>
    managed(removeDirectoryHttpBlock(text), block, variables, true),
  );
}

export async function blockDirectoryHttp(client, target) {
  await safeRemote(client, target.remoteDir, 'd');
  await save(client, posix.join(target.remoteDir, '.htaccess'), () => httpBlock);
}
export async function verifyDirectoryHttpBlock(client, target) {
  const path = posix.join(target.remoteDir, '.htaccess');
  if ((await read(client, path)).text !== httpBlock)
    throw new LocalError(
      'El bloqueo HTTP de .htaccess falta o cambió. Repite Bloquear acceso HTTP antes de borrar.',
    );
  await permissions(client, path, 0o644);
}
export async function verifyPassengerSelection(client, target, runtime) {
  const text = (await read(client, posix.join(target.remoteDir, '.htaccess'))).text;
  const expected = `SetEnv WEB_TEMPLATE_RUNTIME_CONFIG ${quote(runtime.serverRuntimeFile)}`;
  const selections = text
    .split(/\r?\n/)
    .filter((line) => /^\s*SetEnv\s+WEB_TEMPLATE_RUNTIME_CONFIG\b/i.test(line));
  if (selections.length !== 1 || selections[0] !== expected)
    throw new LocalError(
      'Passenger no selecciona la generación publicada. No se limpian runtimes antiguos.',
    );
}

export async function verifyProtectedPaths(request, baseUrl, paths) {
  for (const path of paths) {
    let response;
    try {
      response = await request(`${baseUrl.replace(/\/$/, '')}/${path}`, {
        signal: AbortSignal.timeout(15000),
        redirect: 'error',
      });
    } catch {
      throw new LocalError(
        `No se pudo comprobar la protección HTTP de «/${path}» sin seguir redirecciones. Revisa la conexión y Apache/Passenger.`,
      );
    }
    // Never consume source/configuration/secret bodies, even when a file is exposed.
    await response.body?.cancel().catch(() => {});
    if (![403, 404].includes(response.status))
      throw new LocalError(
        `No se confirmó la protección HTTP de «/${path}» (HTTP ${response.status}; se esperaba 403 o 404). Repite «Configurar Passenger automáticamente» y revisa Apache/Passenger.`,
      );
  }
}
