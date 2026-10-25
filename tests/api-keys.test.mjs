import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  loadConfig,
  runtimeSnapshot,
  collectSecretReferences,
  publicConfig,
} from '../packages/config/dist/index.js';
import { resolveRuntimeConfiguration } from '../apps/backend/dist/secrets.js';
import { createApplication } from '../apps/backend/dist/application.js';
import { createApp } from '../apps/backend/dist/app.js';
import { configurationFixture } from './config-fixture.mjs';
import { doubles } from './helpers.mjs';

const secret = 'a'.repeat(43),
  replacement = 'b'.repeat(43);

test('demo exposes a scoped HTTP echo alongside the interactive session', async (t) => {
  const config = loadConfig({
    rootDir: await configurationFixture(t),
    environment: 'dev',
    env: {},
  });
  config.services.apiKeys = {
    provider: 'secrets',
    clients: [
      { id: 'integration', secret: '${secret.fixture.demo}', scopes: ['demo:echo'], enabled: true },
    ],
  };
  const services = doubles();
  services.secrets.get = async () => secret;
  const application = createApp(config, { services });
  t.after(() => application.close());
  const response = await application.app.request('/api/product/application-echo', {
    method: 'POST',
    headers: { 'X-API-Key': 'integration.' + secret, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Hola €' }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: 'Hola €' });
});
async function setup(t, provider = 'google') {
  const rootDir = await configurationFixture(t);
  await writeFile(
    resolve(rootDir, 'config/environments/dev.yaml'),
    `services:
  apiKeys:
    provider: secrets
    clients:
      - id: writer
        secret: \${secret.fixture.writer}
        scopes: [demo:echo]
      - id: reader
        secret: \${secret.fixture.reader}
        scopes: []
      - id: disabled
        enabled: false
        secret: \${secret.fixture.disabled}
        scopes: [demo:echo]
`,
  );
  const config = loadConfig({ rootDir, environment: 'dev', env: {} });
  config.demo.enabled = false;
  if (provider === 'none') {
    config.services.auth = { provider: 'none' };
    config.services.database = { provider: 'none' };
  } else if (provider === 'cognito')
    config.services.auth = {
      provider: 'cognito',
      issuer: 'https://issuer.example',
      clientId: 'fixture',
    };
  const services = doubles();
  let value = secret,
    reads = 0,
    available = true;
  services.secrets.get = async () => {
    reads++;
    if (!available) throw new Error('private-provider-detail');
    return value;
  };
  const application = await createApplication({
    config,
    services,
    product: (context) => {
      for (const [path, access] of [
        ['/either', 'sessionOrApiKey'],
        ['/key', 'apiKey'],
        ['/human', 'session'],
      ])
        context.routes.register(
          {
            path,
            method: 'post',
            access,
            apiKeyScopes: ['demo:echo'],
            description: 'Fixture',
            output: z.object({ client: z.string().optional(), human: z.boolean() }),
          },
          ({ application, principal }) => ({ client: application?.clientId, human: !!principal }),
        );
      return {
        transports: [
          {
            path: '/events',
            apiKeyScopes: ['demo:echo'],
            authorize() {},
            fetch: () =>
              new Response(
                new ReadableStream({
                  start(c) {
                    c.enqueue(new TextEncoder().encode('data: hello\n\n'));
                  },
                }),
                { headers: { 'Content-Type': 'text/event-stream' } },
              ),
          },
        ],
      };
    },
  });
  t.after(() => application.close());
  const request = (key, path = 'either', headers = {}) =>
    application.app.request(config.app.origin + '/api/product/' + path, {
      method: 'POST',
      headers: { ...(key === undefined ? {} : { 'X-API-Key': key }), ...headers },
    });
  return {
    ...application,
    services,
    config,
    request,
    rotate(v) {
      value = v;
    },
    fail() {
      available = false;
    },
    reads: () => reads,
  };
}

for (const provider of ['google', 'cognito', 'none'])
  test(`API keys coexist with ${provider}, without session storage access`, async (t) => {
    const a = await setup(t, provider);
    a.services.repository.get = async () => {
      throw new Error('session storage must not be read');
    };
    const r = await a.request('writer.' + secret, 'either', {
      Cookie: 'wts_web-template-project_dev=' + 's'.repeat(43),
    });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { client: 'writer', human: false });
    assert.equal((await a.request('writer.' + secret, 'key')).status, 200);
    assert.equal((await a.request(undefined, 'key')).status, 401);
    assert.equal((await a.request('writer.' + secret, 'human')).status, 403);
    const projection = JSON.stringify(publicConfig(a.config));
    assert.doesNotMatch(projection, /fixture.writer|clients|apiKeyScopes/);
  });

test('explicit invalid keys cannot fall back to a valid session; scopes and credentials remain separate', async (t) => {
  const a = await setup(t);
  const id = 's'.repeat(43),
    cookie = `wts_${a.config.project.name}_dev=${id}`;
  await a.services.repository.put(
    { partition: 'session', sort: createHash('sha256').update(id).digest('hex') },
    { identity: { issuer: 'https://example.test', subject: 'alice' }, csrfToken: 'csrf' },
    { expiresAt: Date.now() / 1000 + 600 },
  );
  const sessionHeaders = { Cookie: cookie, Origin: a.config.app.origin, 'X-CSRF-Token': 'csrf' };
  assert.equal((await a.request(undefined, 'either', sessionHeaders)).status, 200);
  assert.equal((await a.request(undefined, 'either', { Cookie: cookie })).status, 403);
  for (const key of [
    'writer.' + replacement,
    'unknown.' + secret,
    'disabled.' + secret,
    '',
    'bad',
    'writer.' + secret + ',reader.' + secret,
  ]) {
    const response = await a.request(key, 'either', sessionHeaders);
    assert.equal(response.status, 401, key.slice(0, 10));
    assert.doesNotMatch(await response.text(), new RegExp(secret));
  }
  assert.equal((await a.request('reader.' + secret)).status, 403);
  assert.equal(
    (await a.request('writer.' + secret, 'either', { Authorization: 'Bearer fixture' })).status,
    400,
  );
  a.config.services.apiKeys.clients[0].expiresAt = Math.floor(Date.now() / 1000) - 1;
  assert.equal((await a.request('writer.' + secret)).status, 401);
});

test('API key cache deduplicates, rotates after one second and fails closed', async (t) => {
  const a = await setup(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  assert.deepEqual(
    (await Promise.all([a.request('writer.' + secret), a.request('writer.' + secret)])).map(
      (r) => r.status,
    ),
    [200, 200],
  );
  assert.equal(a.reads(), 1);
  a.rotate(replacement);
  now += 1001;
  assert.equal((await a.request('writer.' + secret)).status, 401);
  assert.equal((await a.request('writer.' + replacement)).status, 200);
  a.fail();
  now += 1001;
  const failed = await a.request('writer.' + replacement);
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /private-provider-detail/);
});

test('API key SSE is cancelled on revocation', async (t) => {
  const a = await setup(t);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const r = await a.app.request('/api/product/events', {
    headers: { 'X-API-Key': 'writer.' + secret },
  });
  assert.equal(r.status, 200);
  const reader = r.body.getReader();
  assert.equal((await reader.read()).done, false);
  a.config.services.apiKeys.clients[0].enabled = false;
  t.mock.timers.tick(15000);
  assert.equal((await reader.read()).done, true);
});

test('snapshots and runtime retain logical references and arrays; disabled clients need no secret', async (t) => {
  const a = await setup(t);
  assert.deepEqual(collectSecretReferences(a.config.services.apiKeys), [
    'fixture.reader',
    'fixture.writer',
  ]);
  const resolved = await resolveRuntimeConfiguration(a.config, a.services.secrets);
  assert.deepEqual(resolved.services.apiKeys, a.config.services.apiKeys);
  assert.deepEqual(
    runtimeSnapshot(a.config).configuration.services.apiKeys,
    a.config.services.apiKeys,
  );
  const spec = await (await a.app.request('/api/openapi.json')).json();
  assert.deepEqual(spec.paths['/api/product/either'].post.security, [
    { session: [] },
    { apiKey: [] },
  ]);
  assert.equal(spec.components.securitySchemes.apiKey.name, 'X-API-Key');
});

test('configuration rejects literal keys, duplicate ids and invalid scopes', async (t) => {
  const rootDir = await configurationFixture(t);
  for (const clients of [
    [{ id: 'app', secret, scopes: [] }],
    [
      { id: 'app', secret: '${secret.app}', scopes: [] },
      { id: 'app', secret: '${secret.app2}', scopes: [] },
    ],
    [{ id: 'app', secret: '${secret.app}', scopes: ['*'] }],
  ]) {
    await writeFile(
      resolve(rootDir, 'config/environments/dev.yaml'),
      JSON.stringify({ services: { apiKeys: { provider: 'secrets', clients } } }),
    );
    assert.throws(() => loadConfig({ rootDir, environment: 'dev', env: {} }));
  }
});
