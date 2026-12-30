import { documentKey } from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  loadConfig,
  publicConfig,
  runtimeSnapshot,
  collectSecretReferences,
} from '../packages/config/dist/index.js';
import { healthSchema } from '../packages/contracts/dist/index.js';
import { createServices } from '../apps/backend/dist/runtime.js';
import { createApplication } from '../apps/backend/dist/application.js';
import { configurationFixture, configurationLayers } from './config-fixture.mjs';
import { doubles } from './helpers.mjs';
function options(root, environment, destination, services) {
  const layers = configurationLayers(root);
  const mount = resolve(root, `config/deployments/${environment}/${destination}.yaml`);
  const current =
    destination === 'aws'
      ? {
          app: {
            publicUrl: `https://web-template-project${environment === 'dev' ? '-dev' : ''}.lavandadev.net`,
          },
        }
      : destination === 'dinahosting'
        ? { app: { publicUrl: 'https://example.invalid/demo', homeDir: '/srv/demo' } }
        : { app: { publicUrl: 'http://localhost:3000/demo' } };
  return {
    rootDir: root,
    environment,
    destination,
    env: {},
    layerContents: { ...layers, [mount]: JSON.stringify({ ...current, services }) },
    ...(destination === 'aws'
      ? {
          catalog: {
            project: 'web-template-project',
            environment,
            destination,
            resources: { secrets: { application: 'fixture-secret' } },
          },
        }
      : {}),
  };
}
const none = { provider: 'none' };
test('recursos opcionales: dev/main y los tres destinos cargan y conservan none sin referencias residuales', async (t) => {
  const root = await configurationFixture(t);
  for (const environment of ['dev', 'main'])
    for (const destination of ['local', 'dinahosting', 'aws']) {
      const c = loadConfig(
        options(root, environment, destination, { database: none, files: none, auth: none }),
      );
      assert.deepEqual(c.services.database, none);
      assert.deepEqual(c.services.files, none);
      assert.deepEqual(c.services.auth, none);
      assert.deepEqual(publicConfig(c).capabilities, {
        database: false,
        files: false,
        auth: false,
      });
      const snapshot = runtimeSnapshot(c);
      assert.equal(snapshot.configuration.demo.enabled, false);
      assert.deepEqual(collectSecretReferences(snapshot), []);
      const reloaded = loadConfig({
        ...options(root, environment, destination, {}),
        env: { WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(snapshot) },
      });
      assert.deepEqual(reloaded.services, c.services);
    }
});
test('recursos opcionales: login exige persistencia y none rechaza parámetros sobrantes', async (t) => {
  const root = await configurationFixture(t);
  assert.throws(
    () => loadConfig(options(root, 'dev', 'local', { database: none })),
    /login necesita base de datos/,
  );
  assert.throws(
    () => loadConfig(options(root, 'dev', 'local', { files: { ...none, directory: 'unused' } })),
    /Configuración inválida/,
  );
});
test('recursos opcionales: arranque, producto público, health y sesión sin usar disco, OAuth ni memoria como fallback', async (t) => {
  const root = await configurationFixture(t);
  const config = loadConfig(
    options(root, 'dev', 'local', { database: none, files: none, auth: none }),
  );
  const services = createServices(config, { secrets: doubles().secrets });
  for (const operation of ['get', 'put', 'consume', 'delete'])
    await assert.rejects(services.repository[operation](documentKey('key'), 'value'), {
      code: 'DATABASE_DISABLED',
    });
  for (const operation of ['check', 'get', 'put', 'delete'])
    await assert.rejects(services.files[operation]('key', Buffer.from('text')), {
      code: 'FILES_DISABLED',
    });
  let checkedNames;
  services.secrets.check = async (names) => {
    checkedNames = names;
  };
  const application = await createApplication({
    config,
    services,
    appOptions: {
      serveFrontend: false,
      revision: 'fixture',
      identityProvider: {
        check: () => assert.fail('No debe comprobar OAuth'),
      },
    },
    product: ({ routes, capabilities, documents }) => {
      assert.deepEqual(capabilities, { database: false, files: false, auth: false });
      routes.register(
        {
          method: 'get',
          path: '/public',
          access: 'public',
          description: 'Saludo',
          output: z.object({ ok: z.boolean() }),
        },
        () => ({ ok: true }),
      );
      routes.register(
        {
          method: 'post',
          path: '/public-write',
          access: 'public',
          description: 'Escritura pública',
          input: z.object({ value: z.string().min(1) }),
          output: z.object({ saved: z.string() }),
        },
        ({ input }) => ({ saved: input.value }),
      );
      routes.register(
        {
          method: 'get',
          path: '/disabled',
          access: 'public',
          description: 'Recurso desactivado',
          output: z.unknown(),
        },
        () => documents.get(documentKey('key')),
      );
    },
  });
  t.after(() => application.close());
  const health = await application.app.request('/demo/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(healthSchema.parse(await health.json()), {
    ok: true,
    revision: 'fixture',
    resources: { secrets: 'OK', files: 'DISABLED', database: 'DISABLED', auth: 'DISABLED' },
  });
  assert.deepEqual(checkedNames, []);
  const cookie = `wts_${config.project.name}_dev=${'s'.repeat(43)}`;
  const session = await application.app.request('/demo/api/auth/session', { headers: { cookie } });
  assert.deepEqual(await session.json(), { authenticated: false });
  assert.equal((await application.app.request('/demo/api/hello')).status, 200);
  assert.equal((await application.app.request('/demo/api/product/public')).status, 200);
  const publicNative = await application.app.request('/demo/api/product/public-write', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value: 'guition' }),
  });
  assert.equal(publicNative.status, 200);
  assert.deepEqual(await publicNative.json(), { saved: 'guition' });
  const publicSameOrigin = await application.app.request('/demo/api/product/public-write', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: config.app.origin },
    body: JSON.stringify({ value: 'browser' }),
  });
  assert.equal(publicSameOrigin.status, 200);
  assert.deepEqual(await publicSameOrigin.json(), { saved: 'browser' });
  const publicForeignOrigin = await application.app.request('/demo/api/product/public-write', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.invalid' },
    body: JSON.stringify({ value: 'blocked' }),
  });
  assert.equal(publicForeignOrigin.status, 403);
  assert.deepEqual(await publicForeignOrigin.json(), { error: { code: 'ORIGIN_REJECTED' } });
  const publicBadInput = await application.app.request('/demo/api/product/public-write', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value: '' }),
  });
  assert.equal(publicBadInput.status, 400);
  const disabled = await application.app.request('/demo/api/product/disabled');
  assert.equal(disabled.status, 503);
  assert.deepEqual(await disabled.json(), { error: { code: 'DATABASE_DISABLED' } });
  const spec = await (await application.app.request('/demo/api/openapi.json')).json();
  for (const path of [
    '/auth/login',
    '/auth/callback',
    '/auth/logout',
    '/product/note',
    '/product/file',
    '/product/secret',
  ])
    assert.equal(spec.paths['/demo/api' + path], undefined);
  assert.equal((await application.app.request('/demo/api/auth/login')).status, 404);
});
test('recursos opcionales: desactivar ficheros conserva login, base de datos y demo de notas', async (t) => {
  const root = await configurationFixture(t);
  const config = loadConfig(options(root, 'dev', 'local', { files: none }));
  const services = doubles();
  services.files.check = () => assert.fail('No comprobar ficheros desactivados');
  const app = await createApplication({
    config,
    services,
    appOptions: {
      serveFrontend: false,
      identityProvider: { async check() {} },
    },
  });
  t.after(() => app.close());
  const health = await (await app.app.request('/demo/api/health')).json();
  assert.equal(health.resources.files, 'DISABLED');
  assert.equal(health.resources.database, 'OK');
  assert.equal(health.resources.auth, 'OK');
  const spec = await (await app.app.request('/demo/api/openapi.json')).json();
  assert.ok(spec.paths['/demo/api/product/note']);
  assert.ok(spec.paths['/demo/api/auth/login']);
  assert.equal(spec.paths['/demo/api/product/file'], undefined);
});
