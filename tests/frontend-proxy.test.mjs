import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { resolve } from 'node:path';
import { createServer as createViteServer, loadConfigFromFile } from 'vite';
import {
  loadConfig,
  loadEnabledDestinations,
  runtimeSnapshot,
} from '../packages/config/dist/index.js';
import { configurationFixture } from './config-fixture.mjs';
import { publicEnvironment } from '../utils/deploy-assistant/local-runtime.mjs';

test('Vite: proxy API en raíz/subcarpeta y Origin canónico solo para el frontend local', async (t) => {
  const sourceRoot = resolve(import.meta.dirname, '..');
  if (!loadEnabledDestinations({ rootDir: sourceRoot, env: {} }).includes('local'))
    return t.skip('Local deshabilitado');
  const root = await configurationFixture(t);
  const previousEnv = process.env;
  process.env = {
    ...publicEnvironment(),
    WEB_TEMPLATE_ENVIRONMENT: 'dev',
    WEB_TEMPLATE_DESTINATION: 'local',
    APP_REVISION: 'a'.repeat(40),
  };
  t.after(() => {
    process.env = previousEnv;
  });
  const backend = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(
      JSON.stringify({ path: request.url, method: request.method, origin: request.headers.origin }),
    );
  });
  const sockets = new WebSocketServer({ server: backend });
  sockets.on('connection', (socket, request) =>
    socket.send(
      JSON.stringify({
        path: request.url,
        origin: request.headers.origin,
      }),
    ),
  );
  await new Promise((done) => backend.listen(0, '127.0.0.1', done));
  const port = backend.address().port;
  try {
    for (const base of ['', '/demo']) {
      const config = loadConfig({
        rootDir: root,
        environment: 'dev',
        env: {},
        layerContents: {
          [resolve(root, 'config/deployments/dev/local.yaml')]:
            `app:\n  publicUrl: http://localhost:${port}${base}\nruntime:\n  port: ${port}\n`,
        },
      });
      config.product = loadConfig({
        rootDir: sourceRoot,
        environment: 'dev',
        env: {},
      }).product;
      process.env.WEB_TEMPLATE_RUNTIME_CONFIGURATION = JSON.stringify(runtimeSnapshot(config));
      const loaded = await loadConfigFromFile(
        { command: 'serve', mode: 'development' },
        resolve(import.meta.dirname, '../apps/frontend/vite.config.ts'),
      );
      assert.equal(loaded.config.envDir, false);
      assert.deepEqual(Object.keys(loaded.config.server.proxy), [`${base}/api`]);
      if (base) assert.equal(loaded.config.base, `${base}/`);
      // Use a fresh test root and disable dotenv: the regression must never load a real .env.
      const frontend = await createViteServer({
        ...loaded.config,
        configFile: false,
        root,
        optimizeDeps: { noDiscovery: true },
        server: { ...loaded.config.server, port: 0 },
      });
      try {
        await frontend.listen();
        const url = `http://127.0.0.1:${frontend.httpServer.address().port}${base}/api/hello?fixture=1`;
        for (const origin of [
          'http://localhost:5173',
          'http://127.0.0.1:5173',
          'https://other.example.invalid',
        ]) {
          const response = await fetch(url, { method: 'POST', headers: { Origin: origin } });
          assert.equal(response.status, 200);
          assert.deepEqual(await response.json(), {
            path: `${base}/api/hello?fixture=1`,
            method: 'POST',
            origin: origin.endsWith(':5173') ? config.app.origin : origin,
          });
          const socket = new WebSocket(url.replace('http:', 'ws:'), { origin });
          try {
            const [message] = await once(socket, 'message');
            assert.deepEqual(JSON.parse(message.toString()), {
              path: `${base}/api/hello?fixture=1`,
              origin: origin.endsWith(':5173') ? config.app.origin : origin,
            });
          } finally {
            socket.terminate();
          }
        }
      } finally {
        await frontend.close();
      }
    }
  } finally {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    await new Promise((done) => backend.close(done));
  }
});
