import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { loadConfig } from '../packages/config/dist/index.js';
import { createApp } from '../apps/backend/dist/app.js';
import { createAuthFailureReporter } from '../apps/backend/dist/auth-diagnostics.js';
import { AuthProviderError } from '../apps/backend/dist/auth-errors.js';
import { configurationLayers } from './config-fixture.mjs';
import { doubles } from './helpers.mjs';

test('diagnóstico privado: login espera el registro, solo guarda fase/código y reemplaza el anterior', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'auth-diagnostic-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const logs = [];
  const reporter = createAuthFailureReporter(home, (line) => logs.push(line));
  const config = loadConfig({
    rootDir: resolve(import.meta.dirname, '..'),
    layerContents: configurationLayers(resolve(import.meta.dirname, '..')),
    environment: 'dev',
    env: {},
  });
  const application = createApp(config, {
    services: doubles(),
    identityProvider: {
      authorization: async () => {
        throw new AuthProviderError('AUTH_DISCOVERY_UNAVAILABLE', {
          code: 'ENOTFOUND',
          message: 'fictional-sensitive-network-value',
        });
      },
    },
    reportAuthFailure: reporter,
    serveFrontend: false,
  });
  t.after(() => application.close());
  const response = await application.app.request('/api/auth/login');
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('X-Auth-Diagnostics'), 'file');
  assert.deepEqual(await response.json(), { error: { code: 'PROVIDER_UNAVAILABLE' } });
  assert.equal(response.headers.get('set-cookie'), null);
  const file = join(home, '.local/diagnostics/auth.log');
  const first = await readFile(file, 'utf8');
  assert.match(
    first,
    /^\d{4}-\d\d-\d\dT[\d:.]+Z \[auth\/login\] AUTH_DISCOVERY_UNAVAILABLE ENOTFOUND\n$/,
  );
  assert.doesNotMatch(first, /fictional-sensitive/);
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);

  await reporter('[auth/login] AUTH_STATE_STORAGE_UNAVAILABLE ER_ACCESS_DENIED_ERROR');
  const last = await readFile(file, 'utf8');
  assert.match(last, /AUTH_STATE_STORAGE_UNAVAILABLE ER_ACCESS_DENIED_ERROR\n$/);
  assert.equal(last.trim().split('\n').length, 1);
  for (const line of [
    'fictional-sensitive-raw-message',
    '[auth/login] AUTH_SECRET_UNAVAILABLE fictional-sensitive-code',
    '[auth/login] AUTH_SECRET_UNAVAILABLE\nfictional-sensitive-value',
    '[auth/login] AUTH_SECRET_UNAVAILABLE ENOENT extra',
  ])
    await reporter(line);
  assert.equal(await readFile(file, 'utf8'), last);
  assert.deepEqual(await readdir(join(home, '.local/diagnostics')), ['auth.log']);
  assert.equal(logs.length, 2);
});

test('diagnóstico privado: un fallo inesperado de login también crea el registro sin publicar la causa', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'auth-diagnostic-unexpected-'));
  t.after(async () => {
    assert.ok(resolve(home).startsWith(resolve(tmpdir()) + sep));
    await rm(home, { recursive: true, force: true });
  });
  const config = loadConfig({
    rootDir: resolve(import.meta.dirname, '..'),
    layerContents: configurationLayers(resolve(import.meta.dirname, '..')),
    environment: 'dev',
    env: {},
  });
  const services = doubles();
  const application = createApp(config, {
    services,
    identityProvider: {
      authorization() {
        throw Object.assign(new Error('fictional-private-login-value'), { code: 'ECONNRESET' });
      },
    },
    reportAuthFailure: createAuthFailureReporter(home, () => {}),
    serveFrontend: false,
  });
  t.after(() => application.close());
  const response = await application.app.request('/api/auth/login');
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('X-Auth-Diagnostics'), 'file');
  assert.deepEqual(await response.json(), { error: { code: 'PROVIDER_UNAVAILABLE' } });
  const file = join(home, '.local/diagnostics/auth.log');
  const content = await readFile(file, 'utf8');
  assert.match(content, /\[auth\/login\] AUTH_LOGIN_UNAVAILABLE ECONNRESET\n$/);
  assert.doesNotMatch(content, /fictional-private/);
  services.repository.get = async () => {
    throw new Error('fictional-other-route-failure');
  };
  const session = await application.app.request('/api/auth/session', {
    headers: {
      cookie: `wts_${config.project.name}_${config.deployment.environment}=` + 'a'.repeat(43),
    },
  });
  assert.equal(session.status, 503);
  assert.equal(session.headers.get('X-Auth-Diagnostics'), null);
  assert.equal(await readFile(file, 'utf8'), content);
});

test('diagnóstico privado: errores de escritura y de reporter conservan el 503 genérico', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'auth-diagnostic-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(join(home, '.local'), 'fixture-not-a-directory');
  const logs = [];
  await createAuthFailureReporter(home, (line) => logs.push(line))(
    '[auth/login] AUTH_SECRET_UNAVAILABLE ENOENT',
  );
  assert.deepEqual(logs, [
    '[auth/login] AUTH_SECRET_UNAVAILABLE ENOENT',
    '[auth/login] AUTH_DIAGNOSTIC_WRITE_FAILED',
  ]);
  await createAuthFailureReporter(home, () => {
    throw new Error('fictional-stderr-failure');
  })('[auth/login] AUTH_SECRET_UNAVAILABLE');
  const config = loadConfig({
    rootDir: resolve(import.meta.dirname, '..'),
    layerContents: configurationLayers(resolve(import.meta.dirname, '..')),
    environment: 'dev',
    env: {},
  });
  for (const [reporter, status] of [
    [createAuthFailureReporter(home, () => {}), 'write-failed'],
    [
      () => {
        throw new Error('fictional-private-error');
      },
      'reporter-failed',
    ],
    [
      async () => {
        throw new Error('fictional-private-error');
      },
      'reporter-failed',
    ],
    [() => 'fictional-private-result', 'stderr'],
  ]) {
    const application = createApp(config, {
      services: doubles(),
      identityProvider: {
        authorization: async () => {
          throw new AuthProviderError('AUTH_SECRET_UNAVAILABLE');
        },
      },
      reportAuthFailure: reporter,
      serveFrontend: false,
    });
    try {
      const response = await application.app.request('/api/auth/login');
      assert.equal(response.status, 503);
      assert.equal(response.headers.get('X-Auth-Diagnostics'), status);
      assert.deepEqual(await response.json(), { error: { code: 'PROVIDER_UNAVAILABLE' } });
    } finally {
      await application.close();
    }
  }
});

test('diagnóstico privado: rechaza enlaces sin escribir fuera de la carpeta privada', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'auth-diagnostic-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const outside = join(home, 'outside');
  await mkdir(outside);
  await symlink(outside, join(home, '.local'), process.platform === 'win32' ? 'junction' : 'dir');
  const logs = [];
  await createAuthFailureReporter(home, (line) => logs.push(line))(
    '[auth/login] AUTH_SECRET_UNAVAILABLE ENOENT',
  );
  assert.deepEqual(await readdir(outside), []);
  assert.equal(logs.at(-1), '[auth/login] AUTH_DIAGNOSTIC_WRITE_FAILED');
});
