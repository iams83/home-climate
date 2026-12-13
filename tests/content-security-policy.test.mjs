import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { loadConfig, loadProductDefinition } from '../packages/config/dist/index.js';
import { createApp } from '../apps/backend/dist/app.js';
import { doubles } from './helpers.mjs';
import { configurationFixture, configurationLayers } from './config-fixture.mjs';
import { writeProductCspDefinition } from './product-csp-fixture.mjs';

test('CSP de producto acepta solo orígenes HTTPS exactos', async (t) => {
  const root = await configurationFixture(t);
  await writeProductCspDefinition(root, {
    scriptSrc: ['https://cdn.example.test'],
    frameSrc: ['https://player.example.test'],
  });
  assert.deepEqual(loadProductDefinition(root).contentSecurityPolicy, {
    scriptSrc: ['https://cdn.example.test'],
    frameSrc: ['https://player.example.test'],
  });

  for (const invalid of [
    { scriptSrc: ['http://cdn.example.test'] },
    { scriptSrc: ['https://*.example.test'] },
    { scriptSrc: ['https://cdn.example.test/assets'] },
    { scriptSrc: ['https://cdn.example.test?mode=1'] },
    { scriptSrc: ['https://cdn.example.test#section'] },
    { frameSrc: ['https://user:pass@player.example.test'] },
    { frameSrc: ['https://player.example.test', 'https://player.example.test'] },
    { connectSrc: ['https://api.example.test'] },
  ]) {
    await writeProductCspDefinition(root, invalid);
    assert.throws(() => loadProductDefinition(root), /PRODUCT_CSP_INVALID/);
  }
});

test('Node incorpora los orígenes CSP declarados por el producto', async (t) => {
  const root = await configurationFixture(t);
  await writeProductCspDefinition(root, {
    scriptSrc: ['https://cdn.example.test'],
    frameSrc: ['https://player.example.test'],
  });
  const config = loadConfig({
    rootDir: root,
    environment: 'dev',
    destination: 'local',
    env: {},
    layerContents: configurationLayers(root),
  });
  const app = createApp(config, { services: doubles(), serveFrontend: false });
  try {
    const response = await app.app.request('/api/health');
    const csp = response.headers.get('content-security-policy');
    assert.match(csp, /script-src 'self' https:\/\/cdn\.example\.test;/);
    assert.match(csp, /frame-src 'self' https:\/\/player\.example\.test;/);
    assert.match(csp, /default-src 'self';/);
    assert.match(csp, /object-src 'none';/);
  } finally {
    await app.close();
  }
});
