import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadConfig } from '../packages/config/dist/index.js';
import { createApp } from '../apps/backend/dist/app.js';
import { AuthProviderError } from '../apps/backend/dist/auth-errors.js';
import { doubles } from './helpers.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServices } from '../apps/backend/dist/runtime.js';
import { resolve } from 'node:path';
import { configurationFixture } from './config-fixture.mjs';
const config = loadConfig({
  rootDir: await configurationFixture({ after }),
  environment: 'dev',
  env: {},
});
function setup(services = doubles(), additionalOrigins = []) {
  const provider = {
    async check() {},
    async authorization(t, redirect) {
      return `https://provider.example/authorize?state=${t.state}&redirect_uri=${encodeURIComponent(redirect)}`;
    },
    async callback(url) {
      if (url.searchParams.get('code') === 'invalid') throw new Error();
      if (url.searchParams.get('code') === 'provider-unavailable')
        throw new AuthProviderError('AUTH_SECRET_UNAVAILABLE', new Error('fixture unavailable'));
      return {
        issuer: 'https://provider.example',
        subject: url.searchParams.get('code') ?? 'alice',
        email: 'same@example.com',
      };
    },
  };
  return {
    ...createApp(
      {
        ...config,
        app: { ...config.app, additionalOrigins },
        rootDir: resolve(import.meta.dirname, '..'),
      },
      { services, identityProvider: provider, serveFrontend: false },
    ),
    services,
  };
}
function cookie(response) {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}
async function login(app, user = 'alice') {
  const start = await app.request('/api/auth/login');
  assert.equal(start.status, 302);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const cb = await app.request(`/api/auth/callback?state=${state}&code=${user}`, {
    headers: { cookie: cookie(start) },
  });
  assert.equal(cb.status, 302);
  const sessionCookie = cookie(cb);
  const result = await (
    await app.request('/api/auth/session', { headers: { cookie: sessionCookie } })
  ).json();
  return { cookie: sessionCookie, csrf: result.csrfToken };
}
test('callback OIDC: fallo del proveedor devuelve 503 y consume el estado una sola vez', async (t) => {
  const application = setup();
  t.after(() => application.close());
  const start = await application.app.request('/api/auth/login');
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const callback = () =>
    application.app.request(`/api/auth/callback?state=${state}&code=provider-unavailable`, {
      headers: { cookie: cookie(start) },
    });
  const response = await callback();
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: { code: 'PROVIDER_UNAVAILABLE' } });
  const replay = await callback();
  assert.equal(replay.status, 400);
  assert.deepEqual(await replay.json(), { error: { code: 'EXPIRED_OAUTH_STATE' } });
});
function headers(s) {
  return {
    cookie: s.cookie,
    Origin: config.app.origin,
    'X-CSRF-Token': s.csrf,
    'Content-Type': 'application/json',
  };
}
test('LAN session writes require an explicitly allowed origin and a valid CSRF token', async (t) => {
  const origin = 'http://192.168.0.1:3000';
  const application = setup(doubles(), [origin]);
  t.after(() => application.close());
  const session = await login(application.app);
  const body = JSON.stringify({ text: 'LAN', expectedRevision: 0 });
  for (const extra of [
    { Origin: 'http://192.168.0.2:3000' },
    { Origin: origin + '.evil.test' },
    { Origin: 'null' },
    { Origin: '' },
    { Origin: origin, 'X-CSRF-Token': 'wrong' },
  ]) {
    const response = await application.app.request('/api/product/note', {
      method: 'PUT',
      headers: { ...headers(session), ...extra },
      body,
    });
    assert.equal(response.status, 403);
  }
  assert.equal(
    (
      await application.app.request('/api/product/note', {
        method: 'PUT',
        headers: { ...headers(session), Origin: origin },
        body,
      })
    ).status,
    200,
  );
  const start = await application.app.request('/api/auth/login');
  assert.equal(
    new URL(start.headers.get('location')).searchParams.get('redirect_uri'),
    config.app.origin + '/api/auth/callback',
    'Additional origins do not change OAuth callbacks',
  );
});
test('público, API 404 JSON y recursos protegidos', async () => {
  const services = doubles();
  services.repository.get = async () => assert.fail('La ruta desconocida no consulta la sesión');
  const { app } = setup(services);
  assert.equal((await app.request('/api/hello')).status, 200);
  assert.equal((await app.request('/api/product/note')).status, 401);
  const cookie = `wts_${config.project.name}_dev=${'a'.repeat(43)}`;
  for (const [path, method] of [
    ['/api', 'GET'],
    ['/api/no-such-route', 'GET'],
    ['/api/no-such-route', 'POST'],
    ['/api/hello', 'DELETE'],
    ['/api/auth/session', 'POST'],
    ['/api/auth/logout', 'GET'],
  ]) {
    const r = await app.request(path, { method, headers: { cookie, 'X-API-Key': 'fixture' } });
    assert.equal(r.status, 404, `${method} ${path}`);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await r.json(), { error: { code: 'API_NOT_FOUND' } });
  }
  assert.equal(
    (await app.request('/api/hello', { headers: { 'X-API-Key': 'fixture' } })).status,
    403,
  );
});

test('rutas públicas y Swagger no consultan sesión aunque llegue una cookie', async () => {
  const services = doubles();
  services.repository.get = async () => {
    throw new Error('NoSQL no disponible');
  };
  const { app } = setup(services);
  const cookie = `wts_${config.project.name}_${config.deployment.environment}=` + 'a'.repeat(43);
  for (const path of [
    '/api/hello',
    '/api/config',
    '/api/docs',
    '/api/openapi.json',
    '/api/docs/swagger-ui.css',
    '/api/docs/swagger-ui-bundle.js',
  ]) {
    const response = await app.request(path, { headers: { cookie } });
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.equal((await app.request('/api/auth/session', { headers: { cookie } })).status, 503);
  assert.equal((await app.request('/api/product/note', { headers: { cookie } })).status, 503);
});

test('JSON malformado y tamaño de cuerpo conservan errores de cliente JSON', async () => {
  const { app } = setup(),
    session = await login(app);
  for (const path of ['/api/product/note', '/api/product/file']) {
    const invalid = await app.request(path, {
      method: 'PUT',
      headers: headers(session),
      body: '{',
    });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: { code: 'INVALID_REQUEST' } });
    const large = await app.request(path, {
      method: 'PUT',
      headers: headers(session),
      body: JSON.stringify({ text: 'a'.repeat(65536) }),
    });
    assert.equal(large.status, 413);
    assert.equal(large.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await large.json(), { error: { code: 'BODY_TOO_LARGE' } });
  }
});
test('413 sin caché antes de consultar proveedores o sesión', async () => {
  const services = doubles();
  services.repository.get = async () => {
    throw new Error('No debe consultar la sesión para un cuerpo rechazado');
  };
  const { app } = setup(services);
  const response = await app.request('/api/product/note', {
    method: 'PUT',
    headers: { cookie: 'wts_web-template-project_dev=' + 'a'.repeat(43) },
    body: 'a'.repeat(65537),
  });
  assert.equal(response.status, 413);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { error: { code: 'BODY_TOO_LARGE' } });
});
test('cookie HttpOnly host-only; CSRF; aislamiento de dato, fichero y logout', async () => {
  const { app } = setup(),
    a = await login(app, 'alice'),
    b = await login(app, 'bob');
  const start = await app.request('/api/auth/login');
  assert.match(start.headers.get('set-cookie'), /HttpOnly/);
  assert.match(start.headers.get('set-cookie'), /SameSite=Lax/);
  assert.doesNotMatch(start.headers.get('set-cookie'), /Domain=/i);
  const body = JSON.stringify({ text: 'alice private', expectedRevision: 0 });
  assert.equal(
    (
      await app.request('/api/product/note', {
        method: 'PUT',
        headers: { cookie: a.cookie, 'Content-Type': 'application/json' },
        body,
      })
    ).status,
    403,
  );
  assert.equal(
    (await app.request('/api/product/note', { method: 'PUT', headers: headers(a), body })).status,
    200,
  );
  assert.equal(
    (await app.request('/api/product/note', { method: 'PUT', headers: headers(a), body })).status,
    409,
  );
  assert.equal(
    (await (await app.request('/api/product/note', { headers: { cookie: b.cookie } })).json()).text,
    '',
  );
  assert.equal(
    (
      await app.request('/api/product/file', {
        method: 'PUT',
        headers: headers(a),
        body: JSON.stringify({ text: 'secret file' }),
      })
    ).status,
    200,
  );
  assert.equal(
    (await (await app.request('/api/product/file', { headers: { cookie: b.cookie } })).json()).text,
    '',
  );
  const proof = await app.request('/api/product/secret', { method: 'POST', headers: headers(a) });
  assert.equal(proof.status, 200);
  assert.ok(!(await proof.text()).includes('test-secret-never-exposed'));
  assert.equal(
    (await app.request('/api/auth/logout', { method: 'POST', headers: headers(a) })).status,
    200,
  );
  assert.equal(
    (await app.request('/api/product/note', { headers: { cookie: a.cookie } })).status,
    401,
  );
});
test('state ligado a cookie, consumo único, caducidad y callback inválido', async () => {
  const { app, services } = setup();
  const start = await app.request('/api/auth/login'),
    state = new URL(start.headers.get('location')).searchParams.get('state'),
    url = `/api/auth/callback?state=${state}&code=alice`;
  assert.equal((await app.request(url)).status, 400);
  assert.equal((await app.request(url, { headers: { cookie: cookie(start) } })).status, 302);
  assert.equal((await app.request(url, { headers: { cookie: cookie(start) } })).status, 400);
  const next = await app.request('/api/auth/login'),
    s = new URL(next.headers.get('location')).searchParams.get('state');
  services.repository.records.get(
    JSON.stringify(['oauth', createHash('sha256').update(s).digest('hex')]),
  ).expiresAt = 1;
  assert.equal(
    (
      await app.request(`/api/auth/callback?state=${s}&code=alice`, {
        headers: { cookie: cookie(next) },
      })
    ).status,
    400,
  );
  const invalid = await app.request('/api/auth/login'),
    s2 = new URL(invalid.headers.get('location')).searchParams.get('state');
  assert.equal(
    (
      await app.request(`/api/auth/callback?state=${s2}&code=invalid`, {
        headers: { cookie: cookie(invalid) },
      })
    ).status,
    400,
  );
});
test('caducidad de sesión se valida aun sin borrado TTL', async () => {
  const { app, services } = setup(),
    session = await login(app);
  for (const [key, r] of services.repository.records)
    if (JSON.parse(key)[0] === 'session') r.expiresAt = 1;
  const result = await (
    await app.request('/api/auth/session', { headers: { cookie: session.cookie } })
  ).json();
  assert.equal(result.authenticated, false);
});

test('SQLite real: login de uso único, nota y sesión persisten tras reiniciar, logout invalida', async (t) => {
  const directory = await mkdtemp(resolve(tmpdir(), 'template-login-sqlite-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const local = loadConfig({
    rootDir: config.rootDir,
    environment: 'dev',
    privateDir: directory,
    env: {},
  });
  let instance = setup(createServices(local));
  try {
    const start = await instance.app.request('/api/auth/login');
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const url = `/api/auth/callback?state=${state}&code=alice`;
    const results = await Promise.all(
      [1, 2].map(() => instance.app.request(url, { headers: { cookie: cookie(start) } })),
    );
    assert.deepEqual(results.map((r) => r.status).sort(), [302, 400]);
    const sessionCookie = cookie(results.find((r) => r.status === 302));
    const current = await (
      await instance.app.request('/api/auth/session', { headers: { cookie: sessionCookie } })
    ).json();
    const session = { cookie: sessionCookie, csrf: current.csrfToken };
    assert.equal(
      (
        await instance.app.request('/api/product/note', {
          method: 'PUT',
          headers: headers(session),
          body: JSON.stringify({ text: 'persistent local note', expectedRevision: 0 }),
        })
      ).status,
      200,
    );
    await instance.close();
    instance = setup(createServices(local));
    const saved = await (
      await instance.app.request('/api/product/note', { headers: { cookie: sessionCookie } })
    ).json();
    assert.equal(saved.text, 'persistent local note');
    assert.equal(saved.revision, 1);
    assert.equal(
      (
        await instance.app.request('/api/auth/logout', {
          method: 'POST',
          headers: headers(session),
        })
      ).status,
      200,
    );
    await instance.close();
    instance = setup(createServices(local));
    assert.equal(
      (await instance.app.request('/api/product/note', { headers: { cookie: sessionCookie } }))
        .status,
      401,
    );
  } finally {
    await instance.close();
  }
});
