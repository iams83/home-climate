import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';
import {
  loadConfig,
  loadBuildConfig,
  runtimeSnapshot,
  collectSecretReferences,
} from '../packages/config/dist/index.js';
import { resolveRuntimeConfiguration, decryptSecrets } from '../apps/backend/dist/secrets.js';
import { SecretVault } from '../utils/deploy-assistant/vault-model.mjs';
import { parseSftpUri } from '../utils/deploy-assistant/sftp-uri.mjs';
import { configurationFixture } from './config-fixture.mjs';
const root = await configurationFixture({ after });
const scrypt = createRequire(new URL('../utils/deploy-assistant/vault-model.mjs', import.meta.url))(
  'scrypt-js',
).scrypt;

test('acceso: delega perfil y SFTP al servidor sin entregar contraseñas por HTTP', async () => {
  const code = await readFile(
    new URL('../utils/deploy-assistant/deployment.ts', import.meta.url),
    'utf8',
  );
  const calls = [];
  const source = {
    unlocked: () => true,
    names: () => [],
    sync: async () => {},
  };
  const exports = {};
  runInNewContext(
    ts.transpileModule(code, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      exports,
      URL,
      require: () => ({
        unifiedSource: () => source,
        onSourceChanged: () => {},
      }),
      document: { querySelector: () => null },
      fetch: async (url, options = {}) => {
        const body = options.body && JSON.parse(options.body);
        calls.push({ url, body });
        return {
          ok: true,
          json: async () =>
            url.endsWith('/state')
              ? {
                  environment: 'dev',
                  context: 'fixture-context',
                  csrf: 'fixture',
                  branch: 'dev',
                  configurationVersion: 8,
                  profiles: { local: {}, dinahosting: {}, aws: {} },
                }
              : { ok: true, configured: true },
        };
      },
    },
  );
  await exports.refreshDeployment();
  await exports.updateDeploymentProfile('dinahosting', {
    'config.privatefile': '/app/private.yaml',
  });
  const remote = calls.find(({ body }) => body?.destination === 'dinahosting');
  assert.equal(remote.body['sftp.uri'], undefined);
  assert.equal(remote.body['secrets.password'], undefined);
  await exports.updateDeploymentProfile('local', {});
  const local = calls.find(({ body }) => body?.destination === 'local');
  assert.equal(local.body['secrets.password'], undefined);
  assert.equal(
    calls.some(({ url }) => url === '/api/deployment/runtime-key'),
    false,
  );
});

test('build: ignora montaje, YAML privado y snapshots, sin necesitar catálogo ni secretos', () => {
  const options = {
    rootDir: root,
    environment: 'dev',
    destination: 'local',
    env: {
      WEB_TEMPLATE_PRIVATE_CONFIG: '/fixture/never-read.yaml',
      WEB_TEMPLATE_RUNTIME_CONFIGURATION: 'invalid JSON',
      WEB_TEMPLATE_RESOURCES: 'invalid JSON',
      WEB_TEMPLATE_RESOURCES_FILE: '/fixture/never-read-catalog.yaml',
    },
    layerContents: {
      [resolve(root, 'config/deployments/dev/local.yaml')]: 'bad YAML: [',
      [resolve(root, 'config/destinations/local.yaml')]:
        'app:\n  publicUrl: https://build.example.invalid/build\n',
    },
  };
  assert.equal(loadBuildConfig(options).app.basePath, '/build');
  assert.equal(
    loadBuildConfig({ rootDir: root, environment: 'dev', destination: 'aws', env: {} }).environment,
    'dev',
  );
});

test('snapshot: conserva referencias, declara la demo y excluye secretos de publicación', async () => {
  const c = loadConfig({ rootDir: root, environment: 'dev', destination: 'local', env: {} });
  c.infrastructure = {
    provider: 'sftp_copy',
    sftp: {
      url: 'sftp://${secret.publish.user}@example.invalid/app',
      password: '${secret.publish.password}',
    },
  };
  c.services.auth.clientId = '${secret.oauth.clientId}';
  c.services.files.directory = '${secret.storage.directory}';
  c.demo.signingSecret = '${secret.custom.signing}';
  const snapshot = runtimeSnapshot(c);
  assert.deepEqual(collectSecretReferences(snapshot), [
    'custom.signing',
    'google.clientSecret',
    'oauth.clientId',
    'storage.directory',
  ]);
  assert.equal(snapshot.configuration.deployment, undefined);
  assert.equal(snapshot.configuration.infrastructure, undefined);
  const loaded = loadConfig({
    rootDir: root,
    environment: 'dev',
    destination: 'local',
    env: { WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(snapshot) },
  });
  const values = { 'oauth.clientId': 'fixture-client', 'storage.directory': 'fixture-storage' };
  const resolved = await resolveRuntimeConfiguration(loaded, { get: async (name) => values[name] });
  assert.equal(resolved.services.auth.clientId, 'fixture-client');
  assert.equal(resolved.services.auth.clientSecret, '${secret.google.clientSecret}');
  assert.equal(resolved.services.files.directory, resolve(root, 'fixture-storage'));
  assert.equal(c.services.auth.clientId, '${secret.oauth.clientId}');
  assert.throws(
    () =>
      loadConfig({
        rootDir: root,
        environment: 'main',
        destination: 'local',
        env: { WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(snapshot) },
      }),
    /otro entorno/,
  );
});

for (const destination of ['dinahosting', 'local'])
  test(`exportación ${destination}: prepara y activa runtime en servidor sin transmitir contraseñas`, async () => {
    const code = await readFile(
      new URL('../utils/deploy-assistant/runtime-export.ts', import.meta.url),
      'utf8',
    );
    const requests = [];
    let generation = 0;
    let unlocked = true;
    let synced = 0;
    let failedOperation = false;
    let accessMissing = false,
      keepMissing = false,
      reapplies = 0,
      applyError = '';
    const source = {
      unlocked: () => unlocked,
      dirty: () => false,
      sync: async () => {
        synced++;
      },
    };
    const exports = {};
    runInNewContext(
      ts.transpileModule(code, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText,
      {
        exports,
        require: () => ({
          unifiedSource: () => source,
          reapplyDeployment: async (selected) => {
            assert.equal(selected, 'dinahosting');
            reapplies++;
            if (applyError) throw new Error(applyError);
            accessMissing = keepMissing;
          },
          deploymentContext: () => ({
            context: 'fixture',
            csrf: 'fixture',
            environment: 'dev',
            configurationVersion: 8,
          }),
        }),
        fetch: async (url, options) => {
          const body = JSON.parse(options.body);
          requests.push({ url, body });
          if (accessMissing && url.endsWith('runtime-prepare'))
            return {
              ok: false,
              status: 409,
              json: async () => ({
                error: 'Acceso SFTP sin aplicar.',
                code: 'SFTP_ACCESS_NOT_APPLIED',
              }),
            };
          if (failedOperation)
            return {
              ok: false,
              status: 500,
              json: async () => ({ error: 'No se pudo completar la solicitud.' }),
            };
          return {
            ok: true,
            json: async () =>
              url.endsWith('runtime-prepare')
                ? {
                    generation: 'fixture-' + ++generation,
                    runtimeFile: '/fixture/runtime.yaml',
                    keyEnv: 'FIXTURE_KEY',
                    count: 1,
                    passwordName: `launcher.runtime.${destination}.dev.fixture-${generation}.password`,
                  }
                : { ok: true },
          };
        },
      },
    );
    const first = await exports.prepareRuntime(destination);
    const second = await exports.prepareRuntime(destination);
    assert.notEqual(first.passwordName, second.passwordName);
    assert.equal(synced, 2);
    assert.equal(
      requests.some((request) => request.body && 'password' in request.body),
      false,
    );
    if (destination === 'local') {
      await exports.activateLocalRuntime({
        generation: 'fixture-1',
        keyReady: false,
        passwordName: first.passwordName,
      });
      assert.equal(requests.at(-1).url, '/api/configuration/runtime-activate');
      assert.equal(requests.at(-1).body.reference, 'fixture-1');
      unlocked = false;
      await assert.rejects(
        exports.activateLocalRuntime({
          generation: 'fixture-1',
          keyReady: true,
          passwordName: first.passwordName,
        }),
        /Desbloquea/,
      );
      await assert.rejects(exports.prepareRuntime(destination), /Desbloquea/);
      unlocked = true;
    }
    failedOperation = true;
    await assert.rejects(exports.prepareRuntime(destination), /Preparar el runtime \(HTTP 500\)/);
    assert.equal(reapplies, 0, 'Otros errores no reaplican ni reintentan el acceso');
    failedOperation = false;
    accessMissing = true;
    if (destination === 'dinahosting') {
      const start = requests.length;
      await exports.prepareRuntime(destination);
      assert.equal(reapplies, 1);
      assert.deepEqual(
        requests.slice(start).map((request) => request.url),
        ['/api/configuration/runtime-prepare', '/api/configuration/runtime-prepare'],
      );
      accessMissing = true;
      keepMissing = true;
      const beforeFailure = requests.length;
      await assert.rejects(exports.prepareRuntime(destination), /Acceso SFTP sin aplicar/);
      assert.equal(reapplies, 2, 'Solo un intento de recuperación por generación');
      assert.equal(requests.length, beforeFailure + 2);
      applyError = 'fixture-secret-missing';
      await assert.rejects(exports.prepareRuntime(destination), /fixture-secret-missing/);
    } else {
      await assert.rejects(exports.prepareRuntime(destination), /Acceso SFTP sin aplicar/);
      assert.equal(reapplies, 0, 'Local nunca aplica un acceso SFTP');
    }
  });
