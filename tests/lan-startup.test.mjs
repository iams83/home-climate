import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { configurationFixture } from './config-fixture.mjs';

const exec = promisify(execFile);
for (const occupied of [false, true]) {
  test(`LAN application startup: ${occupied ? 'occupied relay rolls back loopback' : 'stop releases both listeners'}`, async (t) => {
    const root = await configurationFixture(t);
    const profile = resolve(root, 'config/deployments/dev/local.yaml');
    const script = `
      import assert from 'node:assert/strict';
      import {Server} from 'node:net';
      import {createServer} from 'node:http';
      import {once} from 'node:events';
      import {writeFile} from 'node:fs/promises';
      import {startServer} from ${JSON.stringify(pathToFileURL(resolve('apps/backend/dist/server.js')).href)};
      // Bind synthetic LAN addresses to a second loopback address, never to the real network.
      const originalListen = Server.prototype.listen;
      Server.prototype.listen = function(port, host, ...args) {
        return originalListen.call(this, port, host === '192.168.99.99' ? '127.0.0.2' : host, ...args);
      };
      const reservation = createServer((req,res) => res.end('owner'));
      reservation.listen(0, '127.0.0.2');
      await once(reservation, 'listening');
      const port = reservation.address().port;
      if (!${occupied}) await new Promise(done => reservation.close(done));
      await writeFile(${JSON.stringify(profile)}, JSON.stringify({
        runtime:{port, lanHost:'192.168.99.99'}, app:{publicUrl:'http://localhost:'+port},
        services:{database:{provider:'none'}, files:{provider:'none'}, auth:{provider:'none'}},
        demo:{enabled:false}
      }));
      if (${occupied}) {
        await assert.rejects(startServer(), {code:'LAN_BRIDGE_FAILED'});
        const probe = createServer();
        probe.listen(port, '127.0.0.1');
        await once(probe, 'listening');
        assert.equal(await (await fetch('http://127.0.0.2:'+port)).text(), 'owner');
        await new Promise(done => probe.close(done));
        await new Promise(done => reservation.close(done));
      } else {
        const server = await startServer();
        assert.equal(server.lanUrl, 'http://192.168.99.99:'+port);
        assert.equal((await fetch('http://127.0.0.2:'+port+'/api/hello')).status, 200);
        await new Promise(done => server.close(done));
        for (const host of ['127.0.0.1', '127.0.0.2']) {
          const probe = createServer(); probe.listen(port,host); await once(probe,'listening');
          await new Promise(done => probe.close(done));
        }
      }
      console.log('LAN_LIFECYCLE_OK');
    `;
    const { stdout } = await exec(process.execPath, ['--input-type=module', '-e', script], {
      env: {
        SystemRoot: process.env.SystemRoot,
        WEB_TEMPLATE_ROOT: root,
        WEB_TEMPLATE_ENVIRONMENT: 'dev',
        WEB_TEMPLATE_DESTINATION: 'local',
        APP_REVISION: 'a'.repeat(40),
      },
      timeout: 10000,
    });
    assert.match(stdout, /LAN_LIFECYCLE_OK/);
  });
}
