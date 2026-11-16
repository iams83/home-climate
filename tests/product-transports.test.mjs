import { documentKey } from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadConfig } from '../packages/config/dist/index.js';
import { createApplication } from '../apps/backend/dist/application.js';
import { configurationFixture } from './config-fixture.mjs';
import { doubles } from './helpers.mjs';
import { PlatformClient } from '../packages/extension-api/dist/frontend.js';
import { ProductHttpError } from '../packages/extension-api/dist/backend.js';
import { z } from 'zod';

test('rechaza transportes que interceptarían rutas fijas o parametrizadas', async (t) => {
  const config = loadConfig({
    rootDir: await configurationFixture(t),
    environment: 'dev',
    env: {},
  });
  config.demo.enabled = false;
  for (const path of ['/events', '/events/status', '/{section}/status']) {
    let disposed = false;
    await assert.rejects(
      createApplication({
        config,
        services: doubles(),
        product: ({ routes, onDispose }) => {
          onDispose(() => {
            disposed = true;
          });
          routes.register(
            {
              method: 'get',
              path,
              access: 'public',
              description: 'Fixture',
              output: z.boolean(),
            },
            () => true,
          );
          return { transports: [{ path: '/events', authorize() {}, fetch: () => new Response() }] };
        },
      }),
      /PRODUCT_TRANSPORT_ROUTE_CONFLICT/,
    );
    assert.equal(disposed, true);
  }
});

test('product-owned application credentials preserve scope checks, explicit rejection and session CSRF', async (t) => {
  const config = loadConfig({
    rootDir: await configurationFixture(t),
    environment: 'dev',
    destination: 'local',
    env: {},
  });
  config.demo.enabled = false;
  const services = doubles();
  const id = 's'.repeat(43),
    authenticatedAt = Date.now();
  await services.repository.put(
    { partition: 'session', sort: createHash('sha256').update(id).digest('hex') },
    {
      identity: { issuer: 'https://example.test', subject: 'alice' },
      csrfToken: 'synthetic-csrf',
      authenticatedAt,
    },
    { expiresAt: Date.now() / 1000 + 600 },
  );
  let valid = true,
    secretReads = 0;
  services.secrets.get = async () => {
    secretReads++;
    throw new Error('must not read fallback secrets');
  };
  const application = await createApplication({
    config,
    services,
    product: () => ({
      transports: [
        {
          path: '/persisted',
          apiKeyScopes: ['fixture:read'],
          async authenticateApiKey(request) {
            const value = request.headers.get('x-api-key');
            if (!value.startsWith('persisted.')) return;
            if (!valid || value === 'persisted.rejected')
              throw new ProductHttpError(401, 'FIXTURE_REJECTED');
            return {
              clientId: 'persisted',
              scopes: value === 'persisted.low' ? [] : ['fixture:read'],
            };
          },
          authorize() {},
          fetch: (_request, identity) => Response.json(identity),
        },
      ],
    }),
  });
  t.after(() => application.close());
  const call = (headers, method = 'GET') =>
    application.app.request('/api/product/persisted', { headers, method });
  const cookie = `wts_${config.project.name}_dev=${id}`;
  assert.equal((await call({ 'X-API-Key': 'persisted.valid' })).status, 200);
  assert.equal((await call({ 'X-API-Key': 'persisted.low', Cookie: cookie })).status, 403);
  assert.equal((await call({ 'X-API-Key': 'persisted.rejected', Cookie: cookie })).status, 401);
  assert.equal(
    (await call({ 'X-API-Key': 'persisted.valid', Authorization: 'Bearer fixture' })).status,
    400,
  );
  assert.equal((await call({ 'X-API-Key': 'unknown.value' })).status, 401);
  valid = false;
  assert.equal((await call({ 'X-API-Key': 'persisted.valid', Cookie: cookie })).status, 401);
  assert.equal((await call({ Cookie: cookie }, 'POST')).status, 403);
  const session = await call(
    { Cookie: cookie, Origin: config.app.origin, 'X-CSRF-Token': 'synthetic-csrf' },
    'POST',
  );
  assert.equal(session.status, 200);
  assert.equal((await session.json()).principal.authenticatedAt, authenticatedAt);
  assert.equal(secretReads, 0);
});
test('streaming SSE revalida la sesión y cancela el productor al cerrar la aplicación', async (t) => {
  const config = loadConfig({
    rootDir: await configurationFixture(t),
    environment: 'dev',
    destination: 'local',
    env: {},
  });
  config.demo.enabled = false;
  const services = doubles();
  const id = 's'.repeat(43),
    key = 'session:' + createHash('sha256').update(id).digest('hex');
  await services.repository.put(
    documentKey(key),
    { identity: { issuer: 'https://example.test', subject: 'alice' }, csrfToken: 'fixture' },
    { expiresAt: Date.now() / 1000 + 600 },
  );
  let cancellations = 0;
  const application = await createApplication({
    config,
    services,
    product: () => ({
      transports: [
        {
          path: '/events',
          authorize() {},
          fetch: () =>
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode('data: hello\n\n'));
                },
                cancel() {
                  cancellations++;
                },
              }),
              { headers: { 'Content-Type': 'text/event-stream' } },
            ),
        },
      ],
    }),
  });
  t.after(() => application.close());
  const request = () =>
    application.app.request(config.app.origin + '/api/product/events', {
      headers: { Cookie: `wts_${config.project.name}_dev=${id}` },
    });
  t.mock.timers.enable({ apis: ['setInterval'] });
  const first = (await request()).body.getReader();
  assert.equal(new TextDecoder().decode((await first.read()).value), 'data: hello\n\n');
  await services.repository.delete(documentKey(key));
  t.mock.timers.tick(15000);
  assert.equal((await first.read()).done, true);
  assert.equal(cancellations, 1);
  await services.repository.put(
    documentKey(key),
    { identity: { issuer: 'https://example.test', subject: 'alice' }, csrfToken: 'fixture' },
    { expiresAt: Date.now() / 1000 + 600 },
  );
  const second = (await request()).body.getReader();
  await second.read();
  await application.close();
  assert.equal((await second.read()).done, true);
  assert.equal(cancellations, 2);
});
test('device credentials deduplicate reads, refresh within one second and fail closed after a provider failure', async (t) => {
  const config = loadConfig({
    rootDir: await configurationFixture(t),
    environment: 'dev',
    destination: 'local',
    env: {},
  });
  config.demo.enabled = false;
  config.product = { public: {}, server: {}, secrets: { protocol: '${secret.fixture.protocol}' } };
  const services = doubles();
  let now = 1000000,
    calls = 0,
    token = 'fictional-one',
    available = true;
  t.mock.method(Date, 'now', () => now);
  services.secrets.get = async () => {
    calls++;
    if (!available) throw new Error('fictional-provider-error');
    return token;
  };
  const application = await createApplication({
    config,
    services,
    product: () => ({
      transports: [
        {
          path: '/device',
          secretAlias: 'protocol',
          authorize() {},
          fetch: () => Response.json({ ok: true }),
        },
      ],
    }),
  });
  t.after(() => application.close());
  const request = (value) =>
    application.app.request(config.app.origin + config.app.apiBase + '/product/device/protocol', {
      headers: { Authorization: 'Bearer ' + value },
    });
  assert.deepEqual(
    (await Promise.all([request(token), request(token), request(token)])).map((r) => r.status),
    [200, 200, 200],
  );
  assert.equal(calls, 1);
  token = 'fictional-two';
  now += 1001;
  assert.deepEqual(
    (await Promise.all([request('fictional-one'), request(token)])).map((r) => r.status),
    [403, 200],
  );
  assert.equal(calls, 2);
  available = false;
  now += 1001;
  const failed = await request(token);
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /fictional/);
  available = true;
  assert.equal((await request(token)).status, 200);
  assert.equal(calls, 4);
});
test('client preserves JSON errors from a mounted protocol and accepts encoded resource IDs without traversal', async () => {
  const client = new PlatformClient('/api', async () =>
    Response.json({ code: 'INVALID_MESSAGE', message: 'Dato inválido' }, { status: 400 }),
  );
  await assert.rejects(() => client.request('product/streaming/device%20one'), {
    status: 400,
    code: 'INVALID_MESSAGE',
    message: 'Dato inválido',
  });
  await assert.rejects(() => client.request('product/%2e%2e/hello'), /API_PATH_INVALID/);
  await assert.rejects(() => client.request('product/a%2fb'), /API_PATH_INVALID/);
});
test('Node transport preserves session expiry, bearer authentication, Origin and CSRF beneath the product prefix', async (t) => {
  const config = loadConfig({
    rootDir: await configurationFixture(t),
    environment: 'dev',
    destination: 'local',
    env: {},
  });
  config.demo.enabled = false;
  config.product = { public: {}, server: {}, secrets: { protocol: '${secret.fixture.protocol}' } };
  const services = doubles();
  let calls = 0;
  const application = await createApplication({
    config,
    services,
    product: () => ({
      transports: [
        {
          path: '/streaming',
          secretAlias: 'protocol',
          authorize() {},
          fetch: (_, identity) => {
            calls++;
            return Response.json({
              machine: identity.machine,
              subject: identity.principal?.subject,
            });
          },
        },
      ],
    }),
  });
  t.after(() => application.close());
  const path = config.app.apiBase + '/product/streaming/protocol';
  const request = (headers = {}, method = 'GET') =>
    application.app.request(config.app.origin + path, { method, headers });
  assert.equal((await request()).status, 401);
  assert.equal((await request({ authorization: 'Bearer wrong' })).status, 403);
  const token = { authorization: 'Bearer test-secret-never-exposed' };
  assert.deepEqual(await (await request(token)).json(), { machine: true });
  assert.equal((await request({ ...token, origin: config.app.origin })).status, 403);
  const id = 's'.repeat(43),
    key = 'session:' + createHash('sha256').update(id).digest('hex');
  const value = {
    identity: { issuer: 'https://example.test', subject: 'alice' },
    csrfToken: 'csrf-fixture',
  };
  await services.repository.put(documentKey(key), value, { expiresAt: Date.now() / 1000 + 600 });
  const cookie = { cookie: `wts_${config.project.name}_dev=${id}` };
  assert.deepEqual(await (await request(cookie)).json(), { machine: false, subject: 'alice' });
  assert.equal((await request(cookie, 'POST')).status, 403);
  assert.equal(
    (
      await request(
        { ...cookie, origin: 'https://other.test', 'x-csrf-token': 'csrf-fixture' },
        'POST',
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await request(
        { ...cookie, origin: config.app.origin, 'x-csrf-token': 'csrf-fixture' },
        'POST',
      )
    ).status,
    200,
  );
  const lanOrigin = 'http://192.168.0.1:3000';
  const lanHeaders = { ...cookie, origin: lanOrigin, 'x-csrf-token': 'csrf-fixture' };
  assert.equal((await request(lanHeaders, 'POST')).status, 403);
  config.app.additionalOrigins = [lanOrigin];
  assert.equal((await request({ ...lanHeaders, 'x-csrf-token': 'wrong' }, 'POST')).status, 403);
  assert.equal(
    (await request({ ...lanHeaders, origin: 'http://192.168.0.1:3001' }, 'POST')).status,
    403,
  );
  assert.equal((await request(lanHeaders, 'POST')).status, 200);
  await services.repository.put(documentKey(key), value, { expiresAt: 1 });
  assert.equal((await request(cookie)).status, 401);
  assert.equal(calls, 4);
  assert.equal(
    (
      await application.app.request(
        config.app.origin + config.app.apiBase + '/product/streaming-other',
      )
    ).status,
    404,
  );
});
