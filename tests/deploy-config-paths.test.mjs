import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig } from '../packages/config/dist/index.js';
import {
  configurationPaths,
  remoteConfigurationPaths,
} from '../utils/deploy-assistant/config-paths.mjs';
import { publicEnvironment } from '../utils/deploy-assistant/local-runtime.mjs';
import { writeConfiguration } from './config-fixture.mjs';

const repository = resolve(import.meta.dirname, '..');
const exec = promisify(execFile);
async function fixture(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'assistant-config-paths-'));
  t.after(() => {
    assert.ok(root.startsWith(resolve(tmpdir(), 'assistant-config-paths-')));
    assert.ok(root.startsWith(resolve(tmpdir()) + sep));
    return rm(root, { recursive: true, force: true });
  });
  for (const directory of [
    'config/environments',
    'config/destinations',
    'config/deployments/dev',
    'config/deployments/main',
    'packages/config/dist',
  ])
    await mkdir(resolve(root, directory), { recursive: true });
  await writeConfiguration(root);
  await writeFile(resolve(root, 'package.json'), '{"type":"module"}');
  await writeFile(
    resolve(root, 'packages/config/dist/index.js'),
    `export { loadConfig, loadLayers, secretNames, collectSecretReferences } from ${JSON.stringify(pathToFileURL(resolve(repository, 'packages/config/dist/index.js')).href)};`,
  );
  return root;
}

test('rutas de configuración: perfil local, ramas, capas aplicadas y proveedores sin fichero', async (t) => {
  const root = await fixture(t);
  for (const environment of ['dev', 'main']) {
    const c = loadConfig({ rootDir: root, environment, destination: 'local', env: {} });
    const paths = configurationPaths(c);
    assert.equal(paths.root, root);
    assert.equal(paths.secretFile, resolve(root, `.local/${environment}/local/secrets.enc.json`));
    assert.equal(
      paths.databaseFile,
      resolve(root, `.local/local/${c.project.name}-${environment}.db`),
    );
    assert.equal(paths.filesDirectory, resolve(root, '.local/local/files'));
    assert.deepEqual(
      paths.configurationFiles.map((f) => f.path),
      [
        'base.yaml',
        `environments/${environment}.yaml`,
        'destinations/local.yaml',
        `deployments/${environment}/local.yaml`,
      ].map((file) => resolve(root, 'config', file)),
    );
  }
  const mysql = loadConfig({
    rootDir: root,
    environment: 'dev',
    destination: 'dinahosting',
    env: {},
  });
  assert.equal(configurationPaths(mysql).databaseFile, null);
  const remoteOnly = {
    ...mysql,
    services: {
      ...mysql.services,
      secrets: { provider: 'aws-secrets-manager', secretId: 'fixture-secret' },
      files: { provider: 's3', bucket: 'fixture-bucket' },
    },
  };
  assert.equal(configurationPaths(remoteOnly).secretFile, null);
  assert.equal(configurationPaths(remoteOnly).filesDirectory, null);
});

test('worker local: recursos desactivados no exigen OAuth ni SQL y no tienen rutas de datos', async (t) => {
  const root = await fixture(t);
  await writeFile(
    resolve(root, 'config/deployments/dev/local.yaml'),
    JSON.stringify({
      app: { publicUrl: 'http://localhost:3000' },
      services: {
        database: { provider: 'none' },
        files: { provider: 'none' },
        auth: { provider: 'none' },
      },
    }),
  );
  const { stdout } = await exec(
    process.execPath,
    [resolve(repository, 'utils/deploy-assistant/config-worker.mjs'), root],
    {
      cwd: root,
      env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' },
    },
  );
  const config = JSON.parse(stdout);
  assert.equal(config.authConfigured, true);
  assert.deepEqual(config.requiredSecrets, []);
  assert.equal(config.paths.databaseFile, null);
  assert.equal(config.paths.filesDirectory, null);
  assert.equal(config.providers.auth, 'none');
});

test('worker local: rutas del perfil privado sin catálogo ni valores privados', async (t) => {
  const root = await fixture(t);
  const privateFile = resolve(root, 'fixture-private.yaml');
  const resourcesFile = resolve(root, 'fixture-catalog.yaml');
  await writeFile(
    privateFile,
    'services:\n  secrets:\n    provider: file\n    keyEnv: TEST_UNUSED_KEY\n  files:\n    provider: local\n    directory: ../fixture-files\n  database:\n    provider: sqlite\n    file: fixture-data/dev.db\n  auth:\n    provider: google\n    clientId: fictional-private-field-not-forwarded\n    clientSecret: ${secret.google.clientSecret}\n',
  );
  await writeFile(
    resolve(root, 'config/deployments/dev/local.yaml'),
    'app:\n  publicUrl: http://localhost:3000\n',
  );
  await writeFile(
    resourcesFile,
    'project: web-template-project\nenvironment: dev\ndestination: local\nresources: {}\n',
  );
  const env = {
    ...publicEnvironment(),
    WEB_TEMPLATE_ENVIRONMENT: 'dev',
    WEB_TEMPLATE_PRIVATE_CONFIG: privateFile,
    WEB_TEMPLATE_SECRETS_KEY: 'fictional-unused-key-not-forwarded',
  };
  const { stdout } = await exec(
    process.execPath,
    [resolve(repository, 'utils/deploy-assistant/config-worker.mjs'), root],
    { cwd: root, env },
  );
  const paths = JSON.parse(stdout).paths;
  assert.deepEqual(JSON.parse(stdout).requiredSecrets, [
    'global.demo.signingKey',
    'google.clientSecret',
  ]);
  assert.equal(paths.secretFile, resolve(root, '.local/dev/local/secrets.enc.json'));
  assert.equal(paths.databaseFile, resolve(root, 'fixture-data/dev.db'));
  assert.equal(paths.filesDirectory, resolve(root, '../fixture-files'));
  assert.equal(paths.configurationFiles.find((f) => f.label === 'YAML privado').path, privateFile);
  assert.equal(
    paths.configurationFiles.find((f) => f.label === 'YAML de montaje').path,
    resolve(root, 'config/deployments/dev/local.yaml'),
  );
  assert.ok(!paths.configurationFiles.some((f) => f.label === 'Catálogo de recursos'));
  assert.ok(!stdout.includes('fictional-private-field-not-forwarded'));
  assert.ok(!stdout.includes(env.WEB_TEMPLATE_SECRETS_KEY));
  const config = loadConfig({ rootDir: root, environment: 'dev', env });
  assert.throws(
    () =>
      loadConfig({
        rootDir: root,
        environment: 'dev',
        env: { ...env, WEB_TEMPLATE_RESOURCES_FILE: resourcesFile },
      }),
    /solo está disponible para AWS/,
  );
  assert.ok(
    !configurationPaths(config, {
      env: { ...env, WEB_TEMPLATE_RESOURCES: '{}' },
    }).configurationFiles.some((f) => f.label === 'Catálogo de recursos'),
  );
});

test('worker Dinahosting: rutas portables del paquete se trasladan al destino SFTP sin rutas del equipo', async (t) => {
  const root = await fixture(t);
  const bundle = resolve(root, 'release/node');
  for (const directory of ['environments', 'destinations', 'deployments/dev'])
    await mkdir(resolve(bundle, 'config', directory), { recursive: true });
  for (const file of [
    'base.yaml',
    'environments/dev.yaml',
    'destinations/dinahosting.yaml',
    'deployments/dev/dinahosting.yaml',
  ])
    await writeFile(resolve(bundle, 'config', file), await readFile(resolve(root, 'config', file)));
  await writeFile(resolve(bundle, 'ENVIRONMENT'), 'dev');
  const { stdout } = await exec(
    process.execPath,
    [resolve(repository, 'utils/deploy-assistant/dinahosting-config-worker.mjs'), root],
    { cwd: root, env: publicEnvironment() },
  );
  const paths = JSON.parse(stdout).paths;
  assert.equal(paths.root, '.');
  assert.equal(paths.secretFile, '.local/secrets.enc.json');
  assert.ok(!stdout.includes(root));
  const remote = remoteConfigurationPaths(paths, '/hosting/app/dev');
  assert.equal(remote.secretFile, '/hosting/app/dev/.local/secrets.enc.json');
  assert.equal(remote.filesDirectory, '/hosting/app/dev/.local/files');
  assert.equal(remote.databaseFile, null);
  assert.equal(remote.configurationFiles[0].path, '/hosting/app/dev/config/base.yaml');
  assert.equal(
    remoteConfigurationPaths({ ...paths, filesDirectory: '../private/files' }, '/hosting/app/dev')
      .filesDirectory,
    '/hosting/app/private/files',
  );
  await writeFile(
    resolve(bundle, 'config/destinations/dinahosting.yaml'),
    'runtime:\n  mode: passenger\napp:\n  publicUrl: https://fixture.example\nservices:\n  files:\n    provider: local\n    directory: /hosting/private/files\n  auth:\n    provider: google\n    clientId: PUBLIC_FIXTURE_CLIENT\n    clientSecret: ${secret.google.clientSecret}\n  database:\n    provider: sqlite\n    file: /hosting/private/database.db\n  secrets:\n    provider: file\n    keyEnv: TEST_UNUSED_KEY\n',
  );
  const absoluteResult = await exec(
    process.execPath,
    [resolve(repository, 'utils/deploy-assistant/dinahosting-config-worker.mjs'), root],
    { cwd: root, env: publicEnvironment() },
  );
  const absolute = remoteConfigurationPaths(
    JSON.parse(absoluteResult.stdout).paths,
    '/another/hosting/application/dev',
  );
  assert.equal(absolute.filesDirectory, '/hosting/private/files');
  assert.equal(absolute.databaseFile, '/hosting/private/database.db');
  assert.equal(absolute.secretFile, '/another/hosting/application/dev/.local/secrets.enc.json');
});
