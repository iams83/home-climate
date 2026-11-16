import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { loadConfig } from '../packages/config/dist/index.js';
import { createApp } from '../apps/backend/dist/app.js';
import { MysqlRepository } from '../apps/backend/dist/mysql-repository.js';
import { createHealthFailureReporter } from '../apps/backend/dist/health-diagnostics.js';
import { configurationLayers, configurationFixture } from './config-fixture.mjs';
import { doubles } from './helpers.mjs';
import { createHealthCheck } from '../apps/backend/dist/health.js';
import { FileSecrets, AwsSecrets, encryptSecrets } from '../apps/backend/dist/secrets.js';
import { DiskFiles, S3Files } from '../apps/backend/dist/files.js';

const root = await configurationFixture({ after });
const revision = 'a'.repeat(40);
function configuration(base = '') {
  return loadConfig({
    rootDir: root,
    environment: 'dev',
    env: {},
    layerContents: {
      ...configurationLayers(root),
      [resolve(root, 'config/deployments/dev/local.yaml')]:
        `app:\n  publicUrl: http://localhost:3000${base}\n`,
    },
  });
}
async function temporaryHome(t) {
  const home = await mkdtemp(join(tmpdir(), 'database-health-'));
  t.after(async () => {
    assert.ok(resolve(home).startsWith(resolve(tmpdir()) + sep));
    await rm(home, { recursive: true, force: true });
  });
  return home;
}
const noGoogle = {
  async check() {},
  authorization() {
    throw new Error('Google must not be called');
  },
  callback() {
    throw new Error('Google must not be called');
  },
};

test('health: recursos públicos bajo raíz/montaje, sin sesión, login ni escrituras de prueba', async (t) => {
  t.mock.method(Date, 'now', () => 5000);
  for (const base of ['', '/demo']) {
    const services = doubles();
    const calls = [];
    services.repository.get = async (key) => {
      calls.push(key);
      return { value: 'fictional-private-record', revision: 1 };
    };
    for (const method of ['put', 'consume', 'delete'])
      services.repository[method] = async () => assert.fail('Must not write probe records');
    services.secrets.get = async () => assert.fail('Must not resolve Google secrets');
    const application = createApp(configuration(base), {
      services,
      revision,
      identityProvider: noGoogle,
      serveFrontend: false,
    });
    t.after(() => application.close());
    for (const headers of [{}, { cookie: 'wts_web-template-project_dev=' + 'a'.repeat(43) }]) {
      const response = await application.app.request(`${base}/api/health`, { headers });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        ok: true,
        revision,
        resources: { secrets: 'OK', files: 'OK', database: 'OK', auth: 'OK' },
      });
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('set-cookie'), null);
      assert.equal(response.headers.get('X-Health-Diagnostics'), null);
    }
    assert.deepEqual(calls, [{ partition: 'health', sort: 'database' }]);
    const spec = await (await application.app.request(`${base}/api/openapi.json`)).json();
    assert.ok(spec.paths[`${base}/api/health`].get.responses['503']);
    assert.equal((await application.app.request(`${base}/api/health/database`)).status, 404);
  }
});

test('health: fallos independientes y simultáneos se publican completos y se diagnostican sin datos privados', async (t) => {
  const home = await temporaryHome(t);
  const services = doubles();
  let expectedNames;
  services.secrets.check = async (names) => {
    expectedNames = names;
    throw new Error('fictional-private-secret-value');
  };
  services.files.check = async () => {
    throw { code: 'EACCES', message: 'fictional-private-path' };
  };
  services.repository.get = async () => {
    throw { code: 'ER_DBACCESS_DENIED_ERROR', message: 'fictional-private-database' };
  };
  const application = createApp(configuration(), {
    services,
    revision,
    serveFrontend: false,
    identityProvider: {
      async check() {
        throw { code: 'ENOTFOUND', message: 'fictional-private-issuer' };
      },
    },
    reportHealthFailure: createHealthFailureReporter(home, () => {}),
  });
  t.after(() => application.close());
  const response = await application.app.request('/api/health');
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('X-Health-Diagnostics'), 'file');
  assert.deepEqual(await response.json(), {
    ok: false,
    revision,
    resources: { secrets: 'ERROR', files: 'ERROR', database: 'ERROR', auth: 'ERROR' },
  });
  assert.ok(expectedNames.includes('global.demo.signingKey'));
  assert.ok(expectedNames.includes('google.clientSecret'));
  const diagnostic = await readFile(join(home, '.local/diagnostics/health.log'), 'utf8');
  for (const resource of ['SECRETS', 'FILES', 'DATABASE', 'AUTH'])
    assert.ok(diagnostic.includes(`HEALTH_${resource}_UNAVAILABLE`));
  assert.doesNotMatch(diagnostic, /fictional-private/);
});

test('health: limita comprobaciones sucesivas y mantiene una sola operación de proveedor tras el timeout', async (t) => {
  const services = doubles();
  let now = 5000;
  t.mock.method(Date, 'now', () => now);
  let resolveFiles,
    calls = 0;
  services.files.check = () => {
    calls++;
    return new Promise((resolve) => {
      resolveFiles = resolve;
    });
  };
  const check = createHealthCheck(configuration(), services, noGoogle, revision, () => {}, 20);
  const one = check(),
    two = check();
  assert.equal(one, two);
  const result = await one;
  assert.equal(result.health.resources.files, 'ERROR');
  assert.equal(result.health.resources.database, 'OK');
  assert.equal(calls, 1);
  assert.equal(await check(), result);
  now += 1000;
  assert.equal((await check()).health.resources.files, 'ERROR');
  assert.equal(calls, 1);
  resolveFiles();
  await new Promise(setImmediate);
  services.files.check = async () => {};
  now += 1000;
  assert.equal((await check()).health.ok, true);
});

test('health adaptadores: comprueba permisos de disco, sobre y nombres necesarios; S3/Secrets Manager sin escrituras', async (t) => {
  const home = await temporaryHome(t);
  const files = new DiskFiles(join(home, 'files'));
  await files.check();
  const blocked = join(home, 'blocked');
  await writeFile(blocked, 'fixture-regular-file');
  await assert.rejects(new DiskFiles(blocked).check());
  const path = join(home, 'fixture-envelope.json');
  const key = 'fictional-health-key-at-least-16';
  await writeFile(path, encryptSecrets({ 'fixture.key': 'fictional-value' }, key));
  const secrets = new FileSecrets(path, 'FIXTURE_KEY', { FIXTURE_KEY: key });
  await secrets.check(['fixture.key']);
  await assert.rejects(secrets.check(['missing']));
  await assert.rejects(
    new FileSecrets(path, 'FIXTURE_KEY', { FIXTURE_KEY: 'incorrect-key-at-least-16' }).check(),
  );
  const calls = [];
  const client = {
    async send(command) {
      calls.push([command.constructor.name, command.input]);
      return { SecretString: JSON.stringify({ 'fixture.key': 'fictional-value' }) };
    },
  };
  await new S3Files('fixture-bucket', client).check();
  const awsSecrets = new AwsSecrets('fixture-vault', client);
  const [, value] = await Promise.all([
    awsSecrets.check(['fixture.key']),
    awsSecrets.get('fixture.key'),
  ]);
  assert.equal(value, 'fictional-value');
  assert.deepEqual(
    calls.map(([name]) => name),
    ['HeadBucketCommand', 'GetSecretValueCommand'],
  );
  assert.deepEqual(calls[0][1], { Bucket: 'fixture-bucket' });
  assert.deepEqual(calls[1][1], { SecretId: 'fixture-vault' });
  await assert.rejects(new AwsSecrets('fixture-vault', client).check(['missing']));
});

test('health: MariaDB denegada conserva los otros estados y permite reintentar', async (t) => {
  let now = 5000;
  t.mock.method(Date, 'now', () => now);
  const home = await temporaryHome(t);
  const lines = [],
    queries = [];
  let denied = true;
  // Transport only; no real server or developer credentials.
  const repository = new MysqlRepository(
    {
      async get() {
        return 'mariadb://fictional-user:fictional-password@db.invalid/fixture';
      },
    },
    '${secret.mysql.connection}',
    'fixture',
    1,
    () => ({
      async query(sql) {
        queries.push(sql);
        if (denied)
          throw Object.assign(new Error('fictional-private-database-details'), {
            code: 'ER_DBACCESS_DENIED_ERROR',
          });
        return sql.includes('information_schema') ? [{ ENGINE: 'InnoDB' }] : [];
      },
      async end() {},
    }),
  );
  const reporter = createHealthFailureReporter(home, (line) => lines.push(line));
  const application = createApp(configuration('/demo'), {
    services: { ...doubles(), repository },
    revision,
    identityProvider: noGoogle,
    reportHealthFailure: reporter,
    serveFrontend: false,
  });
  t.after(() => application.close());
  const response = await application.app.request('/demo/api/health');
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    ok: false,
    revision,
    resources: { secrets: 'OK', files: 'OK', database: 'ERROR', auth: 'OK' },
  });
  assert.equal(response.headers.get('X-Health-Diagnostics'), 'file');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('set-cookie'), null);
  const file = join(home, '.local/diagnostics/health.log');
  const diagnostic = await readFile(file, 'utf8');
  assert.match(
    diagnostic,
    /^\d{4}-\d\d-\d\dT[\d:.]+Z \[health\/check\] HEALTH_DATABASE_UNAVAILABLE ER_DBACCESS_DENIED_ERROR\n$/,
  );
  assert.doesNotMatch(diagnostic, /fictional/);
  assert.deepEqual(lines, ['[health/check] HEALTH_DATABASE_UNAVAILABLE ER_DBACCESS_DENIED_ERROR']);
  denied = false;
  now += 1000;
  assert.equal((await application.app.request('/demo/api/health')).status, 200);
  assert.ok(queries.some((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS')));
  assert.ok(queries.some((sql) => sql.startsWith('SELECT value_json')));
  assert.ok(queries.every((sql) => !/^(INSERT|UPDATE|DELETE)/.test(sql)));
  await reporter('[health/check] HEALTH_DATABASE_UNAVAILABLE fictional-password');
  await reporter(
    '[health/check] HEALTH_DATABASE_UNAVAILABLE ER_DBACCESS_DENIED_ERROR\nfictional-password',
  );
  assert.equal(await readFile(file, 'utf8'), diagnostic);
  assert.equal((await application.app.request('/demo/.local/diagnostics/health.log')).status, 404);
});

test('health: fallos del diagnóstico conservan estados por recurso y cabecera sin valores privados', async (t) => {
  const home = await temporaryHome(t);
  await writeFile(join(home, '.local'), 'fixture-regular-file');
  for (const [reporter, expected] of [
    [createHealthFailureReporter(home, () => {}), 'write-failed'],
    [createHealthFailureReporter(undefined, () => {}), 'stderr'],
    [
      () => {
        throw new Error('fictional-private-reporter-value');
      },
      'reporter-failed',
    ],
    [() => 'fictional-private-result', 'stderr'],
  ]) {
    const services = doubles();
    services.repository.get = async () => {
      throw { code: 'fictional-private-code', message: 'fictional-private-message' };
    };
    const application = createApp(configuration(), {
      services,
      revision,
      identityProvider: noGoogle,
      reportHealthFailure: reporter,
      serveFrontend: false,
    });
    t.after(() => application.close());
    const response = await application.app.request('/api/health');
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('X-Health-Diagnostics'), expected);
    assert.deepEqual(await response.json(), {
      ok: false,
      revision,
      resources: { secrets: 'OK', files: 'OK', database: 'ERROR', auth: 'OK' },
    });
  }
});
