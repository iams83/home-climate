import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { createLanBridge } from '../apps/backend/dist/lan-bridge.js';

test('LAN relay preserves HTTP and WebSocket and closes active connections and listener', async (t) => {
  const target = createServer((request, response) => response.end(request.url));
  const wsServer = new WebSocketServer({ server: target });
  wsServer.on('connection', (ws) => ws.on('message', (data) => ws.send(data)));
  target.listen(0, '127.0.0.1');
  await once(target, 'listening');
  t.after(() => {
    wsServer.close();
    target.close();
  });
  const bridge = await createLanBridge({
    host: '127.0.0.1',
    port: 0,
    targetHost: '127.0.0.1',
    targetPort: target.address().port,
  });
  t.after(() => bridge.close());
  const port = bridge.server.address().port;
  const response = await fetch(`http://127.0.0.1:${port}/demo?query=1`);
  assert.equal(await response.text(), '/demo?query=1');
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  t.after(() => ws.terminate());
  await once(ws, 'open');
  const reply = once(ws, 'message');
  ws.send('hello');
  assert.equal((await reply)[0].toString(), 'hello');
  const disconnected = once(ws, 'close');
  await bridge.close();
  await disconnected;
  await bridge.close();
  const probe = connect(port, '127.0.0.1');
  const [error] = await once(probe, 'error');
  assert.equal(error.code, 'ECONNREFUSED');
});

test('LAN relay reports occupied ports without disturbing their owner', async (t) => {
  const owner = createServer((request, response) => response.end('owner'));
  owner.listen(0, '127.0.0.1');
  await once(owner, 'listening');
  t.after(() => owner.close());
  const port = owner.address().port;
  await assert.rejects(
    createLanBridge({ host: '127.0.0.1', port, targetHost: '127.0.0.1', targetPort: port }),
    { code: 'EADDRINUSE' },
  );
  assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), 'owner');
});
