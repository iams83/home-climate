import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadConfig,
  mergeLayers,
  publicConfig,
  secretNames,
} from '../packages/config/dist/index.js';
import { mkdtemp, cp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
const root = resolve(import.meta.dirname, '..');

test('referencias secret: configuración sin descifrar, proyección pública y nombres lógicos', () => {
  const privateFile = resolve(root, 'fixture-reference.yaml');
  const options = {
    rootDir: root,
    privateFile,
    environment: 'dev',
    env: {},
    layerContents: {
      [privateFile]:
        'services:\n  auth:\n    clientSecret: ${secret.google.clientSecret}\n  database:\n    provider: mysql\n    connectionSecret: mysql://${secret.mysql.user}:${secret.mysql.password}@localhost/fixture\n    database: fixture\n',
    },
  };
  const c = loadConfig(options);
  assert.equal(c.services.auth.clientSecret, '${secret.google.clientSecret}');
  assert.equal(
    c.services.database.connectionSecret,
    'mysql://${secret.mysql.user}:${secret.mysql.password}@localhost/fixture',
  );
  assert.deepEqual(secretNames(c.services.auth.clientSecret), ['google.clientSecret']);
  assert.deepEqual(secretNames(c.services.database.connectionSecret), [
    'mysql.user',
    'mysql.password',
  ]);
  assert.deepEqual(secretNames('mysql.connection'), ['mysql.connection']);
  assert.doesNotMatch(JSON.stringify(publicConfig(c)), /secret|mysql.user|mysql.password/);
  assert.throws(
    () =>
      loadConfig({
        ...options,
        layerContents: {
          [privateFile]: 'services:\n  auth:\n    clientSecret: ${unsupported.value}\n',
        },
      }),
    /Referencia no permitida/,
  );
  assert.equal(
    loadConfig({
      ...options,
      layerContents: {
        [privateFile]: 'services:\n  auth:\n    clientId: ${secret.google.clientId}\n',
      },
    }).services.auth.clientId,
    '${secret.google.clientId}',
  );
});

test('capas: entorno conserva su política, cada destino define proveedores y cada montaje su URL', () => {
  for (const environment of ['dev', 'main']) {
    const catalog = {
      project: 'web-template-project',
      environment,
      destination: 'aws',
      resources: {
        database: { table: 'fixture-table' },
        files: { bucket: 'fixture-bucket' },
        secrets: { application: 'fixture-secret' },
        auth: { issuer: 'https://identity.example.invalid/pool', clientId: 'fixture-client' },
      },
    };
    const configurations = ['local', 'dinahosting', 'aws'].map((destination) =>
      loadConfig({
        rootDir: root,
        environment,
        destination,
        env: {},
        ...(destination === 'aws' ? { catalog } : {}),
      }),
    );
    assert.deepEqual(
      configurations.map((c) => c.services.database.provider),
      ['nedb', 'mysql', 'dynamodb'],
    );
    assert.deepEqual(
      configurations.map((c) => c.services.auth.provider),
      ['google', 'google', 'cognito'],
    );
    assert.deepEqual(
      configurations.map((c) => c.services.secrets.provider),
      ['file', 'file', 'aws-secrets-manager'],
    );
    assert.ok(configurations.every((c) => c.app.sessionSeconds === 28800));
    assert.ok(configurations.every((c) => c.apiBase === '/api'));
    assert.equal(configurations[0].app.publicUrl, 'http://localhost:3000');
    assert.equal(
      configurations[1].app.publicUrl,
      `https://web-template-project${environment === 'dev' ? '-dev' : ''}.example.com`,
    );
    assert.equal(
      configurations[2].app.publicUrl,
      `https://web-template-project${environment === 'dev' ? '-dev' : ''}.lavandadev.net`,
    );
    assert.equal(
      configurations[1].services.database.database,
      `web-template-project-${environment}`,
    );
    assert.equal(configurations[2].services.database.table, 'fixture-table');
  }
});
test('perfil local no necesita identificadores ni SDK AWS', () => {
  const c = loadConfig({ rootDir: root, env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' } });
  assert.equal(c.services.database.provider, 'nedb');
  assert.equal(
    resolve(c.services.database.file),
    resolve(root, '.local/local/web-template-project-dev.db'),
  );
  const main = loadConfig({
    rootDir: root,
    environment: 'main',
    env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' },
  });
  assert.notEqual(c.services.database.file, main.services.database.file);
  assert.equal(c.privateDir, main.privateDir);
  assert.equal(c.services.secrets.file, main.services.secrets.file);
  assert.equal(c.services.files.directory, main.services.files.directory);
  assert.equal(resolve(c.services.secrets.file), resolve(root, '.local/local/secrets.enc.json'));
  assert.ok(main.services.database.file.endsWith('/web-template-project-main.db'));
  const dina = loadConfig({
    rootDir: root,
    destination: 'dinahosting',
    env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' },
  });
  assert.equal(dina.services.database.provider, 'mysql');
  assert.equal(dina.privateDir, resolve(root, '.local/dev/dinahosting'));
  assert.equal(dina.services.database.connectionSecret, 'mysql.connection');
  const dinaMain = loadConfig({
    rootDir: root,
    destination: 'dinahosting',
    environment: 'main',
    env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' },
  });
  assert.notEqual(dina.services.database.database, dinaMain.services.database.database);
  assert.notEqual(dina.privateDir, dinaMain.privateDir);
  assert.equal(c.apiBase, '/api');
  const p = JSON.stringify(publicConfig(c));
  assert.ok(!p.includes('connectionSecret'));
  assert.ok(!p.includes('privateDir'));
  assert.ok(!p.includes('keyEnv'));
});
test('cambio de proveedor reemplaza parámetros; listas se reemplazan', () => {
  assert.deepEqual(
    mergeLayers(
      { x: { provider: 'mysql', database: 'db', secret: 's' }, items: [1, 2] },
      { x: { provider: 'dynamodb', table: 't' }, items: [3] },
    ),
    { x: { provider: 'dynamodb', table: 't' }, items: [3] },
  );
  assert.throws(() => mergeLayers({}, JSON.parse('{"__proto__":{"polluted":true}}')));
  assert.equal({}.polluted, undefined);
});
test('catálogo ligado al proyecto; referencias AWS y bloques limpios', () => {
  const catalog = {
    project: 'web-template-project',
    environment: 'dev',
    destination: 'aws',
    resources: {
      database: { table: 'demo-table' },
      files: { bucket: 'demo-bucket' },
      secrets: { application: 'demo-secret' },
      auth: { issuer: 'https://cognito-idp.eu-west-1.amazonaws.com/pool', clientId: 'client' },
    },
  };
  const c = loadConfig({
    rootDir: root,
    destination: 'aws',
    env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' },
    catalog,
  });
  assert.equal(c.services.database.table, 'demo-table');
  assert.equal('connectionSecret' in c.services.database, false);
  assert.throws(
    () =>
      loadConfig({
        rootDir: root,
        destination: 'aws',
        env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' },
        catalog: { ...catalog, environment: 'main' },
      }),
    /otro proyecto/,
  );
  assert.throws(
    () =>
      loadConfig({ rootDir: root, destination: 'aws', env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' } }),
    /sin resolver/,
  );
});
test('subcarpeta, capas privadas explícitas y errores sin revelar valores', async () => {
  const dir = await mkdtemp(resolve(tmpdir(), 'template-config-'));
  await cp(resolve(root, 'config'), resolve(dir, 'config'), { recursive: true });
  const privateFile = resolve(dir, 'private.yaml');
  await writeFile(
    privateFile,
    'app:\n  publicUrl: http://localhost:3000/demo\n  basePath: /demo/\n',
  );
  const c = loadConfig({ rootDir: dir, privateFile, env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' } });
  assert.equal(c.apiBase, '/demo/api');
  await writeFile(privateFile, 'project:\n  name: another-project\n');
  const another = loadConfig({
    rootDir: dir,
    privateFile,
    env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' },
  });
  assert.ok(another.services.database.file.endsWith('/another-project-dev.db'));
  assert.notEqual(another.services.database.file, c.services.database.file);
  await writeFile(
    privateFile,
    'services:\n  database:\n    provider: mysql\n    connectionSecret: mysql.connection\n    database: local-test\n',
  );
  const mysql = loadConfig({ rootDir: dir, privateFile, env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' } });
  assert.equal('file' in mysql.services.database, false);
  assert.deepEqual(mysql.services.database, {
    provider: 'mysql',
    connectionSecret: 'mysql.connection',
    database: 'local-test',
    connectionLimit: 5,
  });
  assert.ok(!JSON.stringify(publicConfig(mysql)).includes('mysql.connection'));
  await writeFile(privateFile, 'runtime:\n  mode: lambda\n');
  assert.throws(
    () => loadConfig({ rootDir: dir, privateFile, env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' } }),
    /NeDB.*Lambda/,
  );
  await writeFile(
    privateFile,
    'services:\n  auth:\n    clientSecret: top-secret\n    unknown: top-secret\n',
  );
  assert.throws(
    () => loadConfig({ rootDir: dir, privateFile, env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' } }),
    (e) => !e.message.includes('top-secret'),
  );
});
