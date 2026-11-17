import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { encryptSecrets } from '../../apps/backend/dist/secrets.js';
import { loadEnabledDestinations } from '../../packages/config/dist/index.js';

const release = resolve(import.meta.dirname, '../../release/node');
const root = resolve(import.meta.dirname, '../..');
const enabled = loadEnabledDestinations({ rootDir: root, env: {} });
const entry = enabled.some((destination) => destination !== 'aws')
  ? join(release, 'start.cjs')
  : join(root, 'start.cjs');
function run(cwd, variables = {}, passenger = false, startup = entry) {
  return spawnSync(
    process.execPath,
    [
      '-e',
      `${passenger ? 'globalThis.PhusionPassenger = {}; setInterval(() => {}, 1000);' : ''}require(${JSON.stringify(startup)});`,
    ],
    {
      cwd,
      env: { SystemRoot: process.env.SystemRoot, ...variables },
      encoding: 'utf8',
      timeout: 10000,
    },
  );
}

test('arranque Passenger: faltan variables; termina inmediatamente sin esperar al timeout', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'template-startup-'));
  const result = run(dir, {}, true);
  assert.equal(result.status, 1);
  assert.equal(result.error, undefined);
  assert.match(result.stderr, /Faltan WEB_TEMPLATE_DESTINATION/);
});

test('entrada: clave privada por fichero, entorno intacto y errores sin valores secretos', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'template-startup-key-'));
  await mkdir(join(dir, 'apps/backend/dist'), { recursive: true });
  await copyFile(entry, join(dir, 'start.cjs'));
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  await writeFile(
    join(dir, 'apps/backend/dist/server.js'),
    `export async function startServer(options) { const key = await options.loadRuntimeKey(); if (key.password !== 'fictional-private-value-16' || key.keyEnv !== 'FIXTURE_KEY' || process.env.FIXTURE_KEY !== 'fictional-old-key') throw new Error('fictional-sensitive-error'); console.log('clave cargada sin modificar entorno'); }`,
  );
  const keyFile = join(dir, 'passenger-key.json');
  const variables = { WEB_TEMPLATE_SECRETS_KEY_FILE: keyFile, FIXTURE_KEY: 'fictional-old-key' };
  await writeFile(
    keyFile,
    JSON.stringify({ keyEnv: 'FIXTURE_KEY', password: 'fictional-private-value-16' }),
    { mode: 0o600 },
  );
  const good = run(dir, variables, false, join(dir, 'start.cjs'));
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /clave cargada/);
  for (const value of [
    'fictional-invalid-json',
    JSON.stringify({ keyEnv: 'WEB_TEMPLATE_ROOT', password: 'fictional-private-value-16' }),
    'x'.repeat(4097),
  ]) {
    await writeFile(keyFile, value);
    const bad = run(dir, variables, false, join(dir, 'start.cjs'));
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /clave privada del runtime/);
    assert.doesNotMatch(bad.stderr, /fictional-/);
  }
  const missing = run(
    dir,
    { WEB_TEMPLATE_SECRETS_KEY_FILE: join(dir, 'missing') },
    false,
    join(dir, 'start.cjs'),
  );
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /clave privada del runtime/);
});

test('arranque bundle: distingue configuración, clave ausente y sobre incorrecto', async (t) => {
  if (!enabled.includes('dinahosting')) return t.skip('Dinahosting deshabilitado');
  const dir = await mkdtemp(join(tmpdir(), 'template-startup-'));
  const privateFile = join(dir, 'private.yaml');
  const variables = {
    WEB_TEMPLATE_DESTINATION: 'dinahosting',
    WEB_TEMPLATE_PRIVATE_CONFIG: privateFile,
  };
  await writeFile(
    privateFile,
    `app:\n  homeDir: ${JSON.stringify(dir)}\n  publicUrl: https://example.invalid\nservices:\n  database:\n    provider: mysql\n    connectionSecret: \u0024{secret.mysql.connection}\n    database: \u0024{secret.mysql.database}\n`,
  );
  const invalid = run(dir, { ...variables, WEB_TEMPLATE_DESTINATION: 'not-a-destination' });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Configuración inválida/);
  const missing = run(dir, variables);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Falta la variable keyEnv/);
  await mkdir(join(dir, '.local'));
  await writeFile(
    join(dir, '.local/secrets.enc.json'),
    encryptSecrets({ 'mysql.database': 'fictional-db' }, 'fictional-password'),
  );
  const incorrect = run(dir, {
    ...variables,
    WEB_TEMPLATE_SECRETS_KEY: 'fictional-wrong-password',
  });
  assert.equal(incorrect.status, 1);
  assert.match(incorrect.stderr, /No se pudieron resolver los secretos/);
  assert.doesNotMatch(incorrect.stderr, /fictional-|private.yaml/);
  // El launcher utiliza EADDRINUSE para distinguir un puerto ocupado de otros fallos.
  // Argos inicializa sus documentos antes de escuchar; esta prueba de puerto
  // utiliza SQLite temporal y no depende de una conexión MySQL ficticia.
  await writeFile(
    privateFile,
    `app:\n  homeDir: ${JSON.stringify(dir)}\n  publicUrl: https://example.invalid\nservices:\n  database:\n    provider: sqlite\n    file: ${JSON.stringify(join(dir, 'occupied.sqlite'))}\n`,
  );
  const occupied = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
  import { Server } from 'node:net';
  import { pathToFileURL } from 'node:url';
  Server.prototype.listen = function() {
    queueMicrotask(() => this.emit('error', Object.assign(new Error('fictional-sensitive-value'), { code: 'EADDRINUSE' })));
    return this;
  };
  const { startServer } = await import(pathToFileURL(${JSON.stringify(join(release, 'apps/backend/dist/server.js'))}).href);
  try { await startServer(); process.exit(2); }
  catch(error) { process.exit(error.code === 'EADDRINUSE' ? 0 : 3); }
`,
    ],
    {
      cwd: dir,
      env: { SystemRoot: process.env.SystemRoot, WEB_TEMPLATE_ROOT: release, ...variables },
      encoding: 'utf8',
      timeout: 10000,
    },
  );
  assert.equal(occupied.status, 0, occupied.stderr);
});

test('entrada: errores de dependencias no revelan mensajes, causas ni valores secretos', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'template-startup-'));
  await mkdir(join(dir, 'apps/backend/dist'), { recursive: true });
  await copyFile(entry, join(dir, 'start.cjs'));
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  for (const code of ['APPLICATION_INITIALIZATION_FAILED', 'LISTEN_FAILED', 'unknown']) {
    await writeFile(
      join(dir, 'apps/backend/dist/server.js'),
      `export function startServer() { throw Object.assign(new Error('fictional-sensitive-value'), { code: ${JSON.stringify(code)}, cause: new Error('fictional-sensitive-cause') }); }`,
    );
    const result = run(dir, {}, false, join(dir, 'start.cjs'));
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr, /fictional-sensitive/);
    assert.match(
      result.stderr,
      code === 'LISTEN_FAILED'
        ? /socket o puerto/
        : code === 'unknown'
          ? /cargar el servidor/
          : /inicializar los proveedores/,
    );
  }
});
