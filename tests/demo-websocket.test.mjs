import { documentKey } from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { WebSocket } from 'ws';
import {
  ApiGatewayManagementApiClient,
  DeleteConnectionCommand,
  PostToConnectionCommand,
} from '@aws-sdk/client-apigatewaymanagementapi';
import { getRequestListener } from '@hono/node-server';
import { loadConfig } from '../packages/config/dist/index.js';
import { createApp } from '../apps/backend/dist/app.js';
import { createApplication } from '../apps/backend/dist/application.js';
import { configurationFixture } from './config-fixture.mjs';
import { doubles } from './helpers.mjs';
import { initializeProduct, buildProduct } from '../scripts/product.mjs';
import { execFileSync } from 'node:child_process';
import { copyFile, symlink, writeFile } from 'node:fs/promises';
async function fixture(t, product = false, base = '/mount', transports = []) {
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
    : createApp(config, { services, transports });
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
    documentKey(key),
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

test(
  'WebSocket espera onConnect y ordena la limpieza si el cliente cierra durante el alta',
  { timeout: 10000 },
  async (t) => {
    const events = [];
    let setup = Promise.withResolvers();
    let disconnected = Promise.withResolvers();
    const { headers, url } = await fixture(t, false, '', [
      {
        path: '/lifecycle',
        authorize() {},
        websocket: {
          async onConnect() {
            events.push('start');
            await setup.promise;
            events.push('ready');
          },
          async onMessage(connection, text, sender) {
            events.push('message');
            await sender.send(connection.connectionId, text);
          },
          onDisconnect() {
            events.push('disconnect');
            disconnected.resolve();
          },
        },
      },
    ]);
    const endpoint = url.replace('/echo/ws', '/lifecycle/ws');
    const client = await connect(t, endpoint, headers);
    const echo = once(client, 'message');
    client.send('waiting');
    await new Promise((done) => setTimeout(done, 30));
    assert.deepEqual(events, ['start']);
    setup.resolve();
    assert.equal((await echo)[0].toString(), 'waiting');
    client.close();
    await disconnected.promise;

    setup = Promise.withResolvers();
    disconnected = Promise.withResolvers();
    const early = await connect(t, endpoint, headers);
    const closed = once(early, 'close');
    early.close();
    await closed;
    assert.deepEqual(events, ['start', 'ready', 'message', 'disconnect', 'start']);
    setup.resolve();
    await disconnected.promise;
    assert.deepEqual(events, [
      'start',
      'ready',
      'message',
      'disconnect',
      'start',
      'ready',
      'disconnect',
    ]);
  },
);

test(
  'WebSocket contiene los fallos de los hooks y conserva las demás conexiones',
  { timeout: 10000 },
  async (t) => {
    const setup = Promise.withResolvers();
    const disconnected = Promise.withResolvers();
    let first;
    const { headers, url } = await fixture(t, false, '', [
      {
        path: '/lifecycle',
        authorize() {},
        websocket: {
          async onConnect(connection) {
            if (first) return;
            first = connection.connectionId;
            await setup.promise;
            throw new Error('fixture: connect');
          },
          async onMessage(connection, text, sender) {
            await sender.send(connection.connectionId, text);
          },
          onDisconnect(connection) {
            if (connection.connectionId !== first) return;
            disconnected.resolve();
            throw new Error('fixture: disconnect');
          },
        },
      },
    ]);
    const endpoint = url.replace('/echo/ws', '/lifecycle/ws');
    const failing = await connect(t, endpoint, headers);
    const other = await connect(t, endpoint, headers);
    const closed = once(failing, 'close');
    setup.resolve();
    assert.equal((await closed)[0], 1011);
    await disconnected.promise;
    const echo = once(other, 'message');
    other.send('still connected');
    assert.equal((await echo)[0].toString(), 'still connected');
  },
);

test(
  'API key WebSocket: echo, scopes, invalid key precedence and per-message/idle revocation',
  { timeout: 15000 },
  async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const { config, services, headers, url } = await fixture(t);
    const secret = 'k'.repeat(43);
    const clientConfig = {
      id: 'demo-client',
      secret: '${secret.fixture.apiKey}',
      scopes: ['demo:echo'],
      enabled: true,
    };
    config.services.apiKeys = { provider: 'secrets', clients: [clientConfig] };
    services.secrets.get = async () => secret;
    const keyHeaders = { 'X-API-Key': 'demo-client.' + secret };
    assert.equal(
      await rejected(url, { ...headers, 'X-API-Key': 'demo-client.' + 'x'.repeat(43) }),
      403,
    );
    clientConfig.scopes = [];
    assert.equal(await rejected(url, keyHeaders), 403);
    clientConfig.scopes = ['demo:echo'];
    const client = await connect(t, url, keyHeaders);
    const idle = await connect(t, url, keyHeaders);
    const echo = once(client, 'message');
    client.send('application echo');
    assert.equal((await echo)[0].toString(), 'application echo');
    clientConfig.enabled = false;
    const close = once(client, 'close');
    client.send('revoked');
    assert.equal((await close)[0], 1008);
    const idleClose = once(idle, 'close');
    t.mock.timers.tick(15000);
    await idleClose;
  },
);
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
      await services.repository.delete(documentKey(key));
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
  'LAN WebSocket origin is opt-in and session revocation still closes the connection',
  { timeout: 10000 },
  async (t) => {
    const { config, services, key, headers, url } = await fixture(t);
    const origin = 'http://192.168.0.1:3000';
    const lanHeaders = { ...headers, Origin: origin };
    assert.equal(await rejected(url, lanHeaders), 403);
    config.app.additionalOrigins = [origin];
    for (const Origin of [
      origin + '.evil.test',
      'http://192.168.0.2:3000',
      'http://192.168.0.1:3001',
      'null',
    ])
      assert.equal(await rejected(url, { ...headers, Origin }), 403);
    assert.equal(await rejected(url, { Origin: origin }), 403);
    const client = await connect(t, url, lanHeaders);
    const echo = once(client, 'message');
    client.send('Desde el móvil');
    assert.equal((await echo)[0].toString(), 'Desde el móvil');
    await services.repository.delete(documentKey(key));
    const closed = once(client, 'close');
    client.send('Sesión revocada');
    assert.equal((await closed)[0], 1008);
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
test('demo no registra WebSocket con auth desactivado', async (t) => {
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
    config.services.auth = { provider: 'none' };
    const app = createApp(config, { services: doubles() });
    t.after(() => app.close());
    assert.equal((await app.app.request(config.app.origin + '/api/product/echo/ws')).status, 404);
  }
});

test('API Gateway WebSocket autentica, devuelve el eco, revoca y limpia la conexión', async (t) => {
  const root = await configurationFixture(t);
  const config = loadConfig({
    rootDir: root,
    environment: 'dev',
    destination: 'aws',
    env: {},
    catalog: {
      project: 'web-template-project',
      environment: 'dev',
      destination: 'aws',
      resources: {
        secrets: { application: 'fixture' },
        database: { table: 'fixture' },
        files: { bucket: 'fixture' },
        auth: { issuer: 'https://example.test', clientId: 'fixture' },
      },
    },
  });
  const services = doubles();
  const app = createApp(config, { services });
  t.after(() => app.close());

  const id = 's'.repeat(43),
    key = 'session:' + createHash('sha256').update(id).digest('hex');
  await services.repository.put(
    documentKey(key),
    {
      identity: { issuer: 'https://example.test', subject: 'alice' },
      csrfToken: 'fixture',
    },
    { expiresAt: Date.now() / 1000 + 600 },
  );

  const connectionId = 'conn-123';
  const headers = {
    origin: config.app.origin,
    cookie: `wts_${config.project.name}_dev=${id}`,
  };
  const connectEvent = {
    requestContext: { routeKey: '$connect', connectionId },
    queryStringParameters: { path: '/api/product/echo/ws' },
    headers,
  };
  assert.equal((await app.dispatchWebSocket({ ...connectEvent, headers: {} })).statusCode, 401);
  assert.equal(
    (
      await app.dispatchWebSocket({
        ...connectEvent,
        headers: { ...headers, origin: 'https://other.test' },
      })
    ).statusCode,
    403,
  );
  const connectRes = await app.dispatchWebSocket(connectEvent);
  assert.equal(connectRes.statusCode, 200);

  const stored = await services.repository.get({ partition: 'ws_connection', sort: connectionId });
  assert.ok(stored);
  assert.equal(stored.value.prefix, '/api/product/echo');
  assert.equal(stored.value.sessionHash, documentKey(key).sort);
  assert.ok(!JSON.stringify(stored).includes(id));

  const calls = [];
  t.mock.method(ApiGatewayManagementApiClient.prototype, 'send', async (command) => {
    calls.push(command);
    return {};
  });
  const message = {
    requestContext: {
      routeKey: '$default',
      connectionId,
      domainName: 'example.execute-api.eu-west-1.amazonaws.com',
      stage: 'dev',
    },
    body: '¡Hola!',
  };
  assert.equal((await app.dispatchWebSocket(message)).statusCode, 200);
  assert.ok(calls[0] instanceof PostToConnectionCommand);
  assert.equal(calls[0].input.ConnectionId, connectionId);
  assert.equal(Buffer.from(calls[0].input.Data).toString(), message.body);
  await services.repository.delete(documentKey(key));
  assert.equal((await app.dispatchWebSocket(message)).statusCode, 401);
  assert.ok(calls[1] instanceof DeleteConnectionCommand);
  assert.equal(calls.length, 2);

  const disconnectRes = await app.dispatchWebSocket({
    requestContext: { routeKey: '$disconnect', connectionId },
  });
  assert.equal(disconnectRes.statusCode, 200);

  const deleted = await services.repository.get({ partition: 'ws_connection', sort: connectionId });
  assert.equal(deleted, undefined);
});
