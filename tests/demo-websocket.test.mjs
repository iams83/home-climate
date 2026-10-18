import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { WebSocket } from 'ws';
import { getRequestListener } from '@hono/node-server';
import { loadConfig } from '../packages/config/dist/index.js';
import { createApp } from '../apps/backend/dist/app.js';
import { createApplication } from '../apps/backend/dist/application.js';
import { configurationFixture } from './config-fixture.mjs';
import { doubles } from './helpers.mjs';
import { initializeProduct, buildProduct } from '../scripts/product.mjs';
import { execFileSync } from 'node:child_process';
import { copyFile, symlink, writeFile } from 'node:fs/promises';

async function fixture(t, product = false, base = '/mount') {
  const root = await configurationFixture(t);
  if (product) {
    execFileSync('git', ['init'], { cwd: root, stdio: 'pipe' });
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=.git/no-hooks',
        'commit',
        '--allow-empty',
        '-m',
        'baseline',
      ],
      { cwd: root, stdio: 'pipe' },
    );
    await initializeProduct('echo-fixture', root);
    await copyFile(
      new URL('../tsconfig.base.json', import.meta.url),
      resolve(root, 'tsconfig.base.json'),
    );
    await writeFile(resolve(root, 'package.json'), '{"type":"module"}');
    await symlink(
      resolve(import.meta.dirname, '../node_modules'),
      resolve(root, 'node_modules'),
      'junction',
    );
    await buildProduct(root);
  }
  const config = loadConfig({
    rootDir: root,
    environment: 'dev',
    destination: 'local',
    env: {},
    layerContents: {
      [resolve(root, 'config/deployments/dev/local.yaml')]:
        `app:\n  publicUrl: http://localhost:3000${base}\n`,
      ...(product
        ? {
            [resolve(root, 'product/config/deployments/dev/local.yaml')]:
              `app:\n  publicUrl: http://localhost:3000${base}\n`,
          }
        : {}),
    },
  });
  const services = doubles();
  const app = product
    ? await createApplication({ config, services })
    : createApp(config, { services });
  const server = createServer(getRequestListener(app.app.fetch));
  app.attachTransports(server);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    await app.close();
    await new Promise((done) => server.close(done));
  });
  const id = 's'.repeat(43),
    key = 'session:' + createHash('sha256').update(id).digest('hex');
  await services.repository.put(
    key,
    {
      identity: { issuer: 'https://example.test', subject: 'alice' },
      csrfToken: 'fixture',
    },
    { expiresAt: Date.now() / 1000 + 600 },
  );
  const headers = { Origin: config.app.origin, Cookie: `wts_${config.project.name}_dev=${id}` };
  const url = `ws://127.0.0.1:${server.address().port}${base}/api/product/echo/ws`;
  return { app, services, config, key, headers, url };
}
async function connect(t, url, headers) {
  const client = new WebSocket(url, { headers, handshakeTimeout: 3000 });
  client.on('error', () => {});
  t.after(() => client.terminate());
  await once(client, 'open');
  return client;
}
async function rejected(url, headers) {
  const client = new WebSocket(url, { headers, handshakeTimeout: 3000 });
  client.on('error', () => {});
  const result = await new Promise((done, fail) => {
    client.once('unexpected-response', (_request, response) => {
      const status = response.statusCode;
      response.resume();
      client.terminate();
      done(status);
    });
    client.once('open', () => {
      client.terminate();
      fail(new Error('Unexpected connection'));
    });
    client.once('error', (error) => fail(error));
  });
  return result;
}

test(
  'demo WebSocket: raíz/subcarpeta, eco real aislado y cierre al revocar la sesión',
  { timeout: 20000 },
  async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    for (const base of ['', '/mount']) {
      const { services, key, headers, url } = await fixture(t, false, base);
      assert.equal(await rejected(url, {}), 403);
      assert.equal(await rejected(url, { ...headers, Origin: 'https://other.test' }), 403);
      const { Origin, ...noOrigin } = headers;
      assert.equal(await rejected(url, noOrigin), 403);
      assert.equal(await rejected(url, { Authorization: 'Bearer fictional' }), 403);
      const client = await connect(t, url, headers);
      const other = await connect(t, url, headers);
      let broadcasts = 0;
      other.on('message', () => broadcasts++);
      const echo = once(client, 'message');
      client.send('Hola <script> €');
      assert.equal((await echo)[0].toString(), 'Hola <script> €');
      assert.equal(broadcasts, 0);
      await services.repository.delete(key);
      const closed = once(client, 'close');
      client.send('session revoked');
      assert.equal((await closed)[0], 1008);
      const idleClosed = once(other, 'close');
      t.mock.timers.tick(15000);
      await idleClosed;
    }
  },
);
test(
  'fork generado incluye el eco por la API pública; rechaza binario y exceso de tamaño',
  { timeout: 30000 },
  async (t) => {
    const { headers, url } = await fixture(t, true);
    const client = await connect(t, url, headers);
    const echo = once(client, 'message');
    client.send('Desde el fork');
    assert.equal((await echo)[0].toString(), 'Desde el fork');
    const binaryClosed = once(client, 'close');
    client.send(Buffer.from('binary'));
    assert.equal((await binaryClosed)[0], 1008);
    const large = await connect(t, url, headers);
    const largeClosed = once(large, 'close');
    large.send('x'.repeat(4097));
    assert.equal((await largeClosed)[0], 1009);
  },
);
test('demo no registra WebSocket con auth desactivado ni en Lambda', async (t) => {
  const root = await configurationFixture(t);
  for (const destination of ['local', 'aws']) {
    const config = loadConfig({
      rootDir: root,
      environment: 'dev',
      destination,
      env: {},
      ...(destination === 'aws'
        ? {
            catalog: {
              project: 'web-template-project',
              environment: 'dev',
              destination,
              resources: {
                secrets: { application: 'fixture' },
                database: { table: 'fixture' },
                files: { bucket: 'fixture' },
                auth: { issuer: 'https://example.test', clientId: 'fixture' },
              },
            },
          }
        : {}),
    });
    if (destination === 'local') config.services.auth = { provider: 'none' };
    const app = createApp(config, { services: doubles() });
    t.after(() => app.close());
    assert.equal((await app.app.request(config.app.origin + '/api/product/echo/ws')).status, 404);
  }
});
