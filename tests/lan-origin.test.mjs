import test from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedBrowserOrigin } from '../apps/backend/dist/browser-origin.js';

test('configured LAN origin is exact and only enabled for Local', () => {
  const config = {
    app: {
      origin: 'http://localhost:3000',
      publicUrl: 'http://localhost:3000/demo',
      additionalOrigins: [],
    },
    runtime: { lanHost: '192.168.0.17' },
    deployment: { destination: 'local' },
  };
  assert.equal(isAllowedBrowserOrigin(config, 'http://192.168.0.17:3000'), true);
  for (const origin of [
    null,
    undefined,
    'http://192.168.0.17:3000/',
    'http://192.168.0.17:3001',
    'https://192.168.0.17:3000',
    'http://192.168.0.17:3000.evil.test',
    'http://192.168.0.18:3000',
  ])
    assert.equal(isAllowedBrowserOrigin(config, origin), false);
  config.deployment.destination = 'dinahosting';
  assert.equal(isAllowedBrowserOrigin(config, 'http://192.168.0.17:3000'), false);
});
