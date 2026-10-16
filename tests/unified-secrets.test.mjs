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
import {
  parseSftpUri,
  migrateSftpProfile,
  legacySftpFields,
} from '../utils/deploy-assistant/sftp-uri.mjs';
import { configurationFixture } from './config-fixture.mjs';
const root = await configurationFixture({ after });
const scrypt = createRequire(new URL('../utils/deploy-assistant/vault-model.mjs', import.meta.url))(
  'scrypt-js',
).scrypt;

test('acceso: resuelve SFTP desde el unificado sin entregar la contraseña central al servidor', async () => {
  const previewExports = {};
  const previewCode = await readFile(
    new URL('../utils/deploy-assistant/configuration-preview.ts', import.meta.url),
    'utf8',
  );
  runInNewContext(
    ts.transpileModule(previewCode, { compilerOptions: { module: ts.ModuleKind.CommonJS } })
      .outputText,
    { exports: previewExports, require: () => ({}) },
  );
  const code = await readFile(
    new URL('../utils/deploy-assistant/deployment.ts', import.meta.url),
    'utf8',
  );
  const values = { user: 'fixture-user', password: 'fixture:p@ss/% word' };
  const writes = [],
    calls = [];
  const source = {
    unlocked: () => true,
    names: () => Object.keys(values),
    value: (name) => values[name],
    password: () => 'fixture-central-master-16',
    save: async () => {},
    put: (...args) => writes.push(args),
    remove() {},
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
        ...previewExports,
        migrateSftpProfile,
        legacySftpFields,
        unifiedSource: () => source,
        unifiedSecret: source.value,
      }),
      document: { querySelector: () => null },
      fetch: async (url, options = {}) => {
        const body = options.body && JSON.parse(options.body);
        calls.push({ url, body });
        return {
          ok: true,
          json: async () =>
            url.endsWith('/state')
              ? { environment: 'dev', context: 'fixture-context', csrf: 'fixture', branch: 'dev' }
              : url.endsWith('/connection')
                ? {
                    connection: {
                      provider: 'sftp_copy',
                      sftp: {
                        url: 'sftp://${secret.user}@example.invalid/app',
                        password: '${secret.password}',
                      },
                    },
                  }
                : {},
        };
      },
    },
  );
  await exports.refreshDeployment();
  await exports.updateDeploymentProfile('dinahosting', {});
  const remote = calls.find(({ body }) => body?.destination === 'dinahosting' && body['sftp.uri']);
  assert.equal(parseSftpUri(remote.body['sftp.uri']).password, values.password);
  assert.equal(remote.body['secrets.password'], undefined);
  await exports.updateDeploymentProfile('local', {});
  const local = calls.find(({ body }) => body?.destination === 'local');
  assert.equal(local.body['secrets.password'], undefined);
  await exports.rememberRuntimePassword(
    'local',
    'dev',
    '/fixture/central.enc.json',
    'fixture-central-master-16',
  );
  assert.equal(
    calls.some(({ url }) => url === '/api/deployment/runtime-key'),
    false,
  );
  assert.equal(
    writes.length,
    0,
    'La contraseña de apertura central nunca se guarda dentro del almacén',
  );
  assert.equal(await exports.savedRuntimePassword('local'), '');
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
  test(`exportación ${destination}: subconjunto cifrado y contraseña distinta cada vez`, async () => {
    const code = await readFile(
      new URL('../utils/deploy-assistant/runtime-export.ts', import.meta.url),
      'utf8',
    );
    const values = { needed: 'fixture-runtime-private', unused: 'fixture-do-not-publish' };
    const requests = [];
    let generation = 0;
    let unlocked = true;
    let requestedNames = ['needed'];
    let failedOperation = '';
    let accessMissing = false,
      keepMissing = false,
      reapplies = 0,
      applyError = '';
    let saved = 0;
    const source = {
      unlocked: () => unlocked,
      dirty: () => false,
      value: (name) => {
        if (!(name in values)) throw Error('missing');
        return values[name];
      },
      put: (name, value) => {
        values[name] = value;
      },
      save: async () => {
        saved++;
      },
    };
    const exports = {};
    runInNewContext(
      ts.transpileModule(code, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText,
      {
        exports,
        crypto,
        Uint8Array,
        window: { scrypt: { scrypt } },
        require: () => ({
          SecretVault,
          unifiedSource: () => source,
          unifiedSecret: source.value,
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
            configurationVersion: 7,
          }),
        }),
        fetch: async (url, options) => {
          const body = JSON.parse(options.body);
          requests.push({ url, body });
          if (accessMissing && url.endsWith('runtime-template'))
            return {
              ok: false,
              status: 409,
              json: async () => ({
                error: 'Acceso SFTP sin aplicar.',
                code: 'SFTP_ACCESS_NOT_APPLIED',
              }),
            };
          if (failedOperation && url.endsWith(failedOperation))
            return {
              ok: false,
              status: 500,
              json: async () => ({ error: 'No se pudo completar la solicitud.' }),
            };
          return {
            ok: true,
            json: async () =>
              url.endsWith('runtime-template')
                ? {
                    generation: 'fixture-' + ++generation,
                    environment: 'dev',
                    names: requestedNames,
                  }
                : { runtimeFile: '/fixture/runtime.yaml', keyEnv: 'FIXTURE_KEY', count: 1 },
          };
        },
      },
    );
    const first = await exports.prepareRuntime(destination);
    const second = await exports.prepareRuntime(destination);
    const uploads = requests.filter((request) => request.url.endsWith('runtime-stage'));
    assert.deepEqual(decryptSecrets(uploads[0].body.encoded, values[first.passwordName]), {
      needed: values.needed,
    });
    assert.deepEqual(decryptSecrets(uploads[1].body.encoded, values[second.passwordName]), {
      needed: values.needed,
    });
    assert.notEqual(values[first.passwordName], values[second.passwordName]);
    assert.doesNotMatch(JSON.stringify(requests), /fixture-runtime-private|fixture-do-not-publish/);
    if (destination === 'dinahosting') {
      assert.ok(!JSON.stringify(requests).includes(values[first.passwordName]));
    } else {
      assert.equal(uploads[0].body.password, values[first.passwordName]);
      await exports.activateLocalRuntime({
        generation: 'fixture-1',
        keyReady: false,
        passwordName: first.passwordName,
      });
      assert.equal(requests.at(-1).url, '/api/configuration/runtime-key');
      assert.equal(requests.at(-1).body.password, values[first.passwordName]);
      const length = requests.length;
      await exports.activateLocalRuntime({
        generation: 'fixture-1',
        keyReady: true,
        passwordName: first.passwordName,
      });
      assert.equal(requests.length, length + 1);
      unlocked = false;
      await assert.rejects(
        exports.activateLocalRuntime({
          generation: 'fixture-1',
          keyReady: true,
          passwordName: first.passwordName,
        }),
        /Desbloquea/,
      );
      assert.equal(requests.length, length + 1);
      await assert.rejects(exports.prepareRuntime(destination), /Desbloquea/);
      unlocked = true;
    }
    delete values.needed;
    values.empty = '';
    requestedNames = ['needed', 'missing.extra', 'empty'];
    const previousNames = Object.keys(values);
    await assert.rejects(
      exports.prepareRuntime(destination),
      /Faltan secretos o no tienen valor: needed, missing.extra, empty/,
    );
    assert.deepEqual(Object.keys(values), previousNames);
    assert.equal(saved, 2);
    assert.equal(requests.filter((request) => request.url.endsWith('runtime-stage')).length, 2);
    values.needed = 'fixture-runtime-private';
    requestedNames = ['needed'];
    failedOperation = 'runtime-template';
    await assert.rejects(
      exports.prepareRuntime(destination),
      /Preparar la configuración del runtime \(HTTP 500\)/,
    );
    failedOperation = 'runtime-stage';
    await assert.rejects(
      exports.prepareRuntime(destination),
      /Preparar el sobre cifrado del runtime \(HTTP 500\)/,
    );
    assert.equal(reapplies, 0, 'Otros errores no reaplican ni reintentan el acceso');
    failedOperation = '';
    accessMissing = true;
    if (destination === 'dinahosting') {
      const start = requests.length;
      await exports.prepareRuntime(destination);
      assert.equal(reapplies, 1);
      assert.deepEqual(
        requests.slice(start).map((request) => request.url),
        [
          '/api/configuration/runtime-template',
          '/api/configuration/runtime-template',
          '/api/configuration/runtime-stage',
        ],
      );
      accessMissing = true;
      keepMissing = true;
      const beforeFailure = requests.length,
        savesBeforeFailure = saved;
      await assert.rejects(exports.prepareRuntime(destination), /Acceso SFTP sin aplicar/);
      assert.equal(reapplies, 2, 'Solo un intento de recuperación por generación');
      assert.equal(requests.length, beforeFailure + 2);
      assert.equal(
        saved,
        savesBeforeFailure,
        'No crea ni guarda una contraseña si no consigue preparar la configuración',
      );
      applyError = 'fixture-secret-missing';
      await assert.rejects(exports.prepareRuntime(destination), /fixture-secret-missing/);
      assert.equal(saved, savesBeforeFailure);
    } else {
      await assert.rejects(exports.prepareRuntime(destination), /Acceso SFTP sin aplicar/);
      assert.equal(reapplies, 0, 'Local nunca aplica un acceso SFTP');
    }
  });
