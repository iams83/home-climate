import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, runtimeSnapshot, publicConfig } from '../packages/config/dist/index.js';
import { resolve } from 'node:path';
import { configurationFixture } from './config-fixture.mjs';
const root = await configurationFixture({ after });

test('LAN listener is optional, local-only and retained in runtime snapshots', () => {
  const load = (runtime = {}, destination = 'local') =>
    loadConfig({
      rootDir: root,
      environment: 'dev',
      destination,
      env: {},
      layerContents: {
        [resolve(root, `config/deployments/dev/${destination}.yaml`)]: JSON.stringify({
          runtime,
          app:
            destination === 'local'
              ? { publicUrl: 'http://localhost:3000' }
              : { publicUrl: 'https://example.invalid', homeDir: '/srv/example' },
        }),
      },
    });
  assert.equal(load().runtime.lanHost, undefined);
  const config = load({ lanHost: '192.168.0.17' });
  assert.equal(runtimeSnapshot(config).configuration.runtime.lanHost, '192.168.0.17');
  assert.doesNotMatch(JSON.stringify(publicConfig(config)), /lanHost|192\.168/);
  for (const lanHost of ['0.0.0.0', '127.0.0.1', '8.8.8.8', '::1', 'example.com'])
    assert.throws(() => load({ lanHost }), /lanHost/, lanHost);
  assert.throws(() => load({ lanHost: '192.168.0.17', host: '0.0.0.0' }), /lanHost/);
  assert.throws(() => load({ lanHost: '192.168.0.17' }, 'dinahosting'), /lanHost/);
});
