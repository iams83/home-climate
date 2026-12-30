import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { parse, stringify } from 'yaml';
import { createAssistantServer } from '../utils/deploy-assistant/server.mjs';
import { encryptSecrets } from '../apps/backend/dist/secrets.js';
import { configurationFixture, writeConfiguration } from './config-fixture.mjs';

const fingerprint = 'SHA256:' + Buffer.alloc(32, 3).toString('base64').replace(/=$/, '');

async function fixture(t) {
  const root = await configurationFixture(t);
  await writeConfiguration(root);
  const localPath = resolve(root, 'config/destinations/local.yaml');
  const local = parse(await readFile(localPath, 'utf8'));
  local.services.database = {
    provider: 'mysql',
    connectionSecret: '${secret.mysql.connection}',
    database: '${project.name}-${deployment.environment}',
    connectionLimit: 5,
  };
  await writeFile(localPath, stringify(local));
  const remotePath = resolve(root, 'config/deployments/dev/dinahosting.yaml');
  const remote = parse(await readFile(remotePath, 'utf8'));
  remote.infrastructure = {
    provider: 'sftp_copy',
    sftp: {
      url: 'sftp://${secret.hosting.user}@transfer.example.test:2222/apps/dev',
      password: '${secret.hosting.password}',
      fingerprint: '${secret.hosting.fingerprint}',
    },
  };
  await writeFile(remotePath, stringify(remote));

  const state = {
    branch: 'dev',
    environment: 'dev',
    context: 'fixture-dev-context',
    dirty: false,
    revision: 'a'.repeat(40),
    changes: { staged: 0, unstaged: 0, untracked: 0 },
  };
  const idle = { activity: () => ({ busy: false, running: false }), close: async () => {} };
  const mysqlCalls = [];
  const sftpCalls = [];
  let mysqlFailure = false;
  const masterPassword = 'fixture-probe-master-password-16';
  await mkdir(resolve(root, '.local/local'), { recursive: true });
  await writeFile(
    resolve(root, '.local/local/secrets.enc.json'),
    encryptSecrets(
      {
        'mysql.connection':
          'mysql://fixture-user:fixture-pass@db.example.test:3307/web-template-project-dev?ssl=true',
      },
      masterPassword,
    ),
  );
  const assistant = createAssistantServer({
    root,
    controller: { ...idle, snapshot: async () => ({}) },
    remoteController: { ...idle, snapshot: async () => ({}) },
    gitManager: {
      state: async () => state,
      check: async (context) => {
        assert.equal(context, state.context);
        return state;
      },
      idle() {},
    },
    createMysqlConnection: async (options) => {
      if (mysqlFailure) throw new Error('fixture-private-db-error');
      mysqlCalls.push(options);
      return {
        query: async (sql) => {
          mysqlCalls.push(sql);
          return [{ result: 1 }];
        },
        end: async () => mysqlCalls.push('closed'),
      };
    },
    probeFingerprint: async (target) => {
      sftpCalls.push(target);
      return fingerprint;
    },
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const session = await (await fetch(origin + '/api/deployment/state')).json();
  const post = (path, body, token = session.csrf, requestOrigin = origin) =>
    fetch(origin + path, {
      method: 'POST',
      headers: {
        Origin: requestOrigin,
        'Content-Type': 'application/json',
        'X-CSRF-Token': token,
      },
      body: JSON.stringify({ destination: 'local', context: state.context, ...body }),
    });
  const unlock = () =>
    fetch(origin + '/api/vault/unlock', {
      method: 'POST',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        'X-CSRF-Token': session.csrf,
      },
      body: JSON.stringify({ password: masterPassword }),
    });
  return {
    root,
    origin,
    post,
    unlock,
    masterPassword,
    mysqlCalls,
    sftpCalls,
    failMysql() {
      mysqlFailure = true;
    },
  };
}

test('prueba MySQL resuelve secretos en el servidor, ejecuta SELECT 1 y sanea fallos', async (t) => {
  const { post, unlock, mysqlCalls, failMysql } = await fixture(t);
  // Locked vault blocks probe-mysql with 409 VAULT_LOCKED.
  const locked = await post('/api/configuration/probe-mysql', {});
  assert.equal(locked.status, 409);
  assert.equal((await locked.json()).code, 'VAULT_LOCKED');

  assert.equal((await unlock()).status, 200);
  const response = await post('/api/configuration/probe-mysql', {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(mysqlCalls[0].host, 'db.example.test');
  assert.equal(mysqlCalls[0].port, 3307);
  assert.equal(mysqlCalls[0].user, 'fixture-user');
  assert.equal(mysqlCalls[0].password, 'fixture-pass');
  assert.equal(mysqlCalls[0].database, 'web-template-project-dev');
  assert.equal(mysqlCalls[0].ssl, true);
  assert.equal(mysqlCalls[1], 'SELECT 1');
  assert.equal(mysqlCalls[2], 'closed');

  const unauthorized = await post('/api/configuration/probe-mysql', {}, 'wrong');
  assert.equal(unauthorized.status, 403);
  const crossOrigin = await post(
    '/api/configuration/probe-mysql',
    {},
    undefined,
    'https://other.example.test',
  );
  assert.equal(crossOrigin.status, 403);
  failMysql();
  const failedConnection = await post('/api/configuration/probe-mysql', {});
  assert.equal(failedConnection.status, 502);
  const failureText = await failedConnection.text();
  assert.match(failureText, /No se pudo conectar a MySQL/);
  assert.doesNotMatch(failureText, /fixture-private-db-error|fixture-pass/);
});

test('prueba SFTP recupera el fingerprint sin pasar usuario ni contraseña', async (t) => {
  const { post, sftpCalls } = await fixture(t);
  const response = await post('/api/configuration/probe-sftp', { destination: 'dinahosting' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { fingerprint });
  assert.deepEqual(sftpCalls, [{ host: 'transfer.example.test', port: '2222' }]);
  const wrongDestination = await post('/api/configuration/probe-sftp', {});
  assert.equal(wrongDestination.status, 400);
});

async function configurationUi(t, destination, value) {
  const source = await readFile(
    new URL('../utils/deploy-assistant/configuration.ts', import.meta.url),
    'utf8',
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const context = {
    environment: 'dev',
    branch: 'dev',
    context: 'fixture-dev-context',
    csrf: 'fixture-csrf',
    configurationVersion: 8,
  };
  const calls = [];
  const response = (result, ok = true) => ({ ok, json: async () => result });
  const elements = new Map();
  const region = { dataset: { runtimeEditor: destination } };
  const document = {
    querySelector(selector) {
      if (selector === '[data-runtime-editor]') return region;
      return elements.get(selector) || null;
    },
    addEventListener() {},
  };
  elements.set('[data-runtime-result]', { innerHTML: '', querySelector: () => null });
  elements.set('[data-connection-tools]', { innerHTML: '' });
  elements.set('[data-runtime-dirty]', { textContent: '' });
  elements.set('[data-configuration-action="save"]', null);
  const exports = {};
  const lookup = (name) =>
    ({
      'mysql.connection': 'mysql://fixture-user:fixture-pass@db.example.test/app',
      'mysql.database': 'fixture-db',
    })[name] ?? `fixture-${name}`;
  runInNewContext(outputText, {
    exports,
    URL,
    document,
    window: { addEventListener() {} },
    setTimeout,
    clearTimeout,
    fetch: async (url, options = {}) => {
      calls.push({ url, options });
      if (url.endsWith('/load') || url.endsWith('/preview'))
        return response({
          reference: 'fixture-reference',
          files: [],
          valid: true,
          saveValid: true,
          yaml: '{}',
          origins: {},
          errors: [],
          value,
        });
      if (url.endsWith('/probe-mysql')) return response({ ok: true });
      if (url.endsWith('/probe-sftp')) return response({ fingerprint });
      throw new Error(`Unexpected request ${url}`);
    },
    require(id) {
      if (id === './deployment.js')
        return {
          deploymentContext: () => context,
          deploymentProfile: () => ({}),
          updateDeploymentProfile: async () => {},
          refreshDeployment: async () => {},
        };
      if (id === './secret-source.js') return { unifiedSecret: lookup };
      if (id === './configuration-preview.js')
        return {
          stringify: JSON.stringify,
          resolvePreviewSecrets(input, getSecret) {
            const errors = [];
            const resolved = String(input).replace(/\$\{secret\.([^}]+)\}/g, (_match, name) => {
              try {
                return getSecret(name);
              } catch {
                errors.push(`No se pudo resolver secret.${name}`);
                return _match;
              }
            });
            return { value: resolved, errors, resolved: errors.length ? 0 : 1 };
          },
        };
      throw new Error(`Unexpected import ${id}`);
    },
  });
  exports.setupConfiguration({ redraw() {}, escape: (text) => text });
  exports.renderRuntimeConfiguration(destination);
  exports.mountConfiguration();
  await new Promise((done) => setTimeout(done, 15));
  return { exports, calls };
}

test('Configuración muestra las pruebas pertinentes y envía sus resultados', async (t) => {
  const mysqlUi = await configurationUi(t, 'local', {
    services: {
      database: {
        provider: 'mysql',
        connectionSecret: '${secret.mysql.connection}',
        database: '${secret.mysql.database}',
      },
    },
  });
  assert.match(mysqlUi.exports.renderRuntimeConfiguration('local'), /Probar conexión MySQL/);
  await mysqlUi.exports.configurationClick({ dataset: { configurationProbe: 'mysql' } });
  const request = mysqlUi.calls.find((call) => call.url.endsWith('/probe-mysql'));
  assert.equal(request.options.headers['X-CSRF-Token'], 'fixture-csrf');
  assert.deepEqual(JSON.parse(request.options.body), {
    destination: 'local',
    context: 'fixture-dev-context',
    drafts: '{}',
    includeMount: 'true',
  });

  const sftpUi = await configurationUi(t, 'dinahosting', {
    infrastructure: {
      provider: 'sftp_copy',
      sftp: {
        url: 'sftp://user@transfer.example.test:22/apps/dev',
        fingerprint: '${secret.provider.sftpFingerprint}',
      },
    },
  });
  const html = sftpUi.exports.renderRuntimeConfiguration('dinahosting');
  assert.match(html, /Probar SFTP y obtener huella/);
  assert.match(html, /provider\.sftpFingerprint/);
  assert.match(html, /No se envían credenciales SFTP/);
  assert.doesNotMatch(html, /dinahosting\.sftp\.fingerprint/);
});
