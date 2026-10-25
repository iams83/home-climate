import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveSecret,
  resolveRuntimeConfiguration,
  AwsSecrets,
} from '../apps/backend/dist/secrets.js';
import { loadConfig } from '../packages/config/dist/index.js';
import { resolve } from 'node:path';
import { configurationLayers, configurationFixture } from './config-fixture.mjs';

test('runtime Dinahosting: rutas compuestas con secretos se resuelven desde homeDir', async (t) => {
  const rootDir = await configurationFixture(t);
  const homeDir = resolve(rootDir, 'fixture-passenger-home');
  const config = loadConfig({
    rootDir,
    destination: 'dinahosting',
    environment: 'dev',
    env: {},
    layerContents: {
      ...configurationLayers(rootDir),
      [resolve(rootDir, 'config/deployments/dev/dinahosting.yaml')]:
        `app:\n  publicUrl: https://fixture.example/app\n  homeDir: ${JSON.stringify(homeDir)}\nservices:\n  files:\n    directory: \${secret.storage}/files\n  database:\n    provider: sqlite\n    file: \${secret.storage}/database.db\n`,
    },
  });
  const runtime = await resolveRuntimeConfiguration(config, {
    get: async (name) => (name === 'storage' ? '.local/data' : 'fictional-value'),
  });
  assert.equal(runtime.services.files.directory, resolve(homeDir, '.local/data/files'));
  assert.equal(runtime.services.database.file, resolve(homeDir, '.local/data/database.db'));
  assert.equal(config.services.files.directory, '${secret.storage}/files');
});

test('secret: resuelve referencias explícitas una sola vez y rechaza nombres sin referencia', async () => {
  const values = {
    user: 'fixture-user',
    password: 'fixture-${secret.other}',
  };
  const calls = [];
  const store = {
    async get(name) {
      calls.push(name);
      return values[name];
    },
  };
  assert.equal(
    await resolveSecret(
      'mysql://${secret.user}:${secret.password}@localhost/${secret.user}',
      store,
    ),
    'mysql://fixture-user:fixture-${secret.other}@localhost/fixture-user',
  );
  assert.deepEqual(calls, ['user', 'password']);
  await assert.rejects(resolveSecret('unwrapped.name', store), /Referencia de secreto requerida/);
  assert.deepEqual(calls, ['user', 'password']);
});

test('secret: usa el proveedor AWS y falla cuando falta la entrada (SDK simulado)', async () => {
  const store = new AwsSecrets('fixture-secret-id', {
    async send(command) {
      assert.equal(command.input.SecretId, 'fixture-secret-id');
      return { SecretString: JSON.stringify({ 'google.clientSecret': 'fixture-client-secret' }) };
    },
  });
  assert.equal(
    await resolveSecret('${secret.google.clientSecret}', store),
    'fixture-client-secret',
  );
  await assert.rejects(
    resolveSecret('${secret.missing}', store),
    /Secreto lógico no configurado: missing/,
  );
});
