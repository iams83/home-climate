import test from 'node:test';
import assert from 'node:assert/strict';
import { smoke, assertFrontendIdentity } from '../scripts/smoke.mjs';

const identity = { project: 'web-template-project', environment: 'dev', revision: 'a'.repeat(40) };
function fixture({
  backend = {},
  frontend = {},
  health = {},
  resources = {},
  healthStatus = 200,
  missing = false,
  htmlAsset = false,
} = {}) {
  const calls = [];
  const info = { ...identity, ...frontend };
  const fetcher = async (url) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === '/demo/api/hello') return Response.json({ ...identity, ...backend });
    if (path === '/demo/api/health')
      return Response.json(
        {
          ok: true,
          revision: identity.revision,
          resources: { secrets: 'OK', files: 'OK', database: 'OK', auth: 'OK', ...resources },
          ...health,
        },
        { status: healthStatus },
      );
    if (path === '/demo/api/auth/session') return Response.json({ authenticated: false });
    if (path.startsWith('/demo/api/'))
      return Response.json({ error: {} }, { status: path.endsWith('unknown') ? 404 : 401 });
    if (path === '/demo/')
      return new Response(
        `<head><base href="/demo/">${Object.entries(info)
          .map(([key, value]) => `<meta name="app-${key}" content="${value}">`)
          .join('')}<script src="./assets/app.js"></script>` +
          '<link rel="stylesheet" href="./assets/app.css"></head>',
        { headers: { 'content-type': 'text/html' } },
      );
    return new Response('asset', {
      status: missing ? 404 : 200,
      headers: {
        'content-type': htmlAsset
          ? 'text/html'
          : path.endsWith('.css')
            ? 'text/css'
            : 'text/javascript',
      },
    });
  };
  return { fetcher, calls };
}

test('smoke verifica revisión de backend/health/frontend y assets bajo el montaje', async () => {
  const { fetcher, calls } = fixture();
  await smoke('https://example.test/demo', identity, fetcher);
  assert.ok(calls.includes('/demo/assets/app.js'));
  assert.ok(calls.includes('/demo/assets/app.css'));
  assert.ok(calls.includes('/demo/api/health'));
  assert.ok(!calls.includes('/demo/api/health/database'));
  assert.ok(!calls.includes('/demo/api/auth/login'));
});

test('smoke rechaza otra identidad/revisión, assets ausentes y HTML en lugar de JS', async () => {
  for (const options of [
    { backend: { revision: 'b'.repeat(40) } },
    { backend: { project: 'other-project' } },
    { backend: { environment: 'main' } },
    { health: { revision: 'old' } },
    { healthStatus: 503 },
    ...['secrets', 'files', 'database', 'auth'].map((key) => ({ resources: { [key]: 'ERROR' } })),
    { frontend: { revision: 'old' } },
    { missing: true },
    { htmlAsset: true },
  ])
    await assert.rejects(smoke('https://example.test/demo', identity, fixture(options).fetcher));
  assert.throws(() => assertFrontendIdentity('<head></head>', identity));
});

test('smoke acepta servicios opcionales desactivados y rechaza estados desconocidos', async () => {
  await smoke(
    'https://example.test/demo',
    identity,
    fixture({ resources: { files: 'DISABLED', database: 'DISABLED', auth: 'DISABLED' } }).fetcher,
  );
  for (const resources of [{ files: 'UNKNOWN' }, { database: null }, { secrets: 'DISABLED' }])
    await assert.rejects(
      smoke('https://example.test/demo', identity, fixture({ resources }).fetcher),
    );
});
