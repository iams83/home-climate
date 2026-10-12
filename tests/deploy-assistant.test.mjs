import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createServer, request } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  createLocalController,
  publicEnvironment,
} from '../utils/deploy-assistant/local-runtime.mjs';
import { createAssistantServer } from '../utils/deploy-assistant/server.mjs';

const exec = promisify(execFile);
const sha = 'a'.repeat(40);
const fakeSecret = 'test-private-value-never-forwarded';
async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'web-template-assistant-'));
  let controller;
  t.after(async () => {
    await controller?.close();
    assert.ok(
      resolve(root).startsWith(resolve(tmpdir()) + '/') ||
        resolve(root).startsWith(resolve(tmpdir()) + '\\'),
    );
    assert.ok(root.includes('web-template-assistant-'));
    await rm(root, { recursive: true, force: true });
  });
  for (const path of [
    '.generated',
    'node_modules/typescript/bin',
    'apps/backend/dist',
    'packages/config/dist',
  ])
    await mkdir(resolve(root, path), { recursive: true });
  await Promise.all([
    writeFile(resolve(root, 'package.json'), '{"type":"module"}'),
    writeFile(resolve(root, 'package-lock.json'), '{}'),
    writeFile(resolve(root, 'node_modules/typescript/bin/tsc'), ''),
    writeFile(resolve(root, '.generated/ENVIRONMENT'), 'dev'),
    writeFile(resolve(root, '.generated/REVISION'), sha),
  ]);
  const reservation = createServer();
  await new Promise((done) => reservation.listen(0, '127.0.0.1', done));
  const port = reservation.address().port;
  await new Promise((done) => reservation.close(done));
  const config = {
    project: 'fixture-project',
    environment: 'dev',
    url: `http://127.0.0.1:${port}`,
    host: '127.0.0.1',
    port,
    basePath: '/',
    apiBase: '/api',
    providers: { auth: 'google', database: 'nedb', files: 'local', secrets: 'file' },
    authConfigured: true,
    requiredSecrets: ['demo.signingKey', 'google.clientSecret'],
  };
  const identity = {
    project: config.project,
    environment: 'dev',
    revision: sha,
    destination: 'local',
  };
  await writeFile(
    resolve(root, 'apps/backend/dist/server.js'),
    `
    import {createServer} from 'node:http';
    export async function startServer() {
      if (${JSON.stringify(options.expectedRuntimePassword || '')} && process.env.FIXTURE_KEY !== ${JSON.stringify(options.expectedRuntimePassword || '')}) throw new Error('missing fixture key');
      if (process.env.TEST_PRIVATE_VALUE) throw new Error('ambient credential inherited');
      console.error(${JSON.stringify(fakeSecret)});
      const identity=${JSON.stringify(identity)};
      const server=createServer((request,response)=> {
        response.setHeader('Content-Type','application/json');
        if(request.url==='/api/hello') response.end(JSON.stringify(identity));
        else if(request.url==='/api/health') response.end(JSON.stringify({ok:true,revision:identity.revision}));
        else if(request.url==='/api/auth/session') response.end('{}');
        else if(request.url==='/api/demo/note') {response.statusCode=401;response.end('{}');}
        else if(request.url==='/api/unknown') {response.statusCode=404;response.end('{}');}
        else if(request.url==='/app.js') {response.setHeader('Content-Type','text/javascript');response.end('console.log("fixture")');}
        else if(request.url==='/') {response.setHeader('Content-Type','text/html');response.end('<html><head><meta name="app-project" content="fixture-project"><meta name="app-environment" content="dev"><meta name="app-revision" content="${sha}"></head><body><script src="/app.js"></script></body></html>');}
        else {response.statusCode=404;response.end('{}');}
      });
      await new Promise(done=>server.listen(${port},'127.0.0.1',done));return server;
    }
  `,
  );
  const commands = [];
  controller = createLocalController({
    root,
    env: { ...publicEnvironment(), TEST_PRIVATE_VALUE: fakeSecret },
    checkout: async () => ({ branch: 'dev', sha, dirty: false, revision: sha }),
    configReader: async () => config,
    runner: async (file, args, opts) => {
      commands.push({ file, args, opts });
      if (args.includes('secret-key')) return '{"keyEnv":"FIXTURE_KEY"}';
      return '';
    },
    ...options,
  });
  return { root, controller, commands, config };
}
async function settle(controller) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const state = await controller.snapshot();
    if (state.job?.status !== 'running' && state.history.length) return state;
    await new Promise((done) => setTimeout(done, 10));
  }
  assert.fail('El trabajo no terminó');
}
async function run(controller, step, body = {}, control = false) {
  controller.launch(step, body, control);
  const state = await settle(controller);
  assert.equal(state.job.status, 'passed', state.job.error || step);
  return state;
}
async function prepared(controller) {
  controller.select('update');
  for (const step of ['prepare', 'stop', 'build', 'config']) await run(controller, step);
  await run(controller, 'private', { confirmation: 'public' });
}

test('local: bloquea saltos y procesos desconocidos; ejecuta solo comandos fijados con entorno aislado', async (t) => {
  const { controller, commands } = await fixture(t);
  assert.throws(() => controller.launch('build'), /anteriores/);
  assert.throws(() => controller.launch('shell'), /anteriores/);
  assert.throws(() => controller.select('constructor'), /desconocido/);
  await prepared(controller);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].file, process.execPath);
  assert.deepEqual(commands[0].args.slice(1), ['run', 'build']);
  assert.equal(commands[0].opts.env.WEB_TEMPLATE_ENVIRONMENT, 'dev');
  assert.equal(commands[0].opts.env.WEB_TEMPLATE_DESTINATION, 'local');
  assert.equal(commands[0].opts.env.APP_REVISION, sha);
  assert.equal(commands[0].opts.env.TEST_PRIVATE_VALUE, undefined);
  assert.equal(commands[0].opts.env.WEB_TEMPLATE_SECRETS_KEY, undefined);
  const state = await controller.snapshot();
  assert.equal(state.config.project, 'fixture-project');
  assert.equal(JSON.stringify(state).includes(fakeSecret), false);
});

test('local: trabajo exclusivo, error de comando sin falso completado y reintento', async (t) => {
  let finish;
  let shouldFail = true;
  const { controller } = await fixture(t, {
    runner: async () => {
      await new Promise((done) => {
        finish = done;
      });
      if (shouldFail) throw new Error(fakeSecret);
      return '';
    },
  });
  controller.select('update');
  await run(controller, 'prepare');
  await run(controller, 'stop');
  controller.launch('build');
  assert.throws(() => controller.launch('prepare'), /en curso/);
  assert.throws(() => controller.select('test'), /termine/);
  while (!finish) await new Promise((done) => setTimeout(done, 5));
  finish();
  let state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  assert.equal(state.steps.find((s) => s.id === 'build').completed, null);
  assert.equal(JSON.stringify(state).includes(fakeSecret), false);
  controller.launch('start', {}, true);
  state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  assert.match(state.job.error, /build correcto/);
  shouldFail = false;
  finish = null;
  controller.launch('build');
  while (!finish) await new Promise((done) => setTimeout(done, 5));
  finish();
  state = await settle(controller);
  assert.equal(state.job.status, 'passed');
});

test('local: build privado no entrega su salida a la pseudoterminal', async (t) => {
  const { controller, commands } = await fixture(t, {
    env: { ...publicEnvironment(), WEB_TEMPLATE_PRIVATE_CONFIG: 'private-profile-fixture.yaml' },
  });
  controller.configure('dev', { 'config.privatefile': 'private-profile-fixture.yaml' });
  await prepared(controller);
  assert.equal(commands[0].opts.output, false);
  const state = await controller.snapshot();
  assert.equal(JSON.stringify(state.terminal).includes(fakeSecret), false);
  assert.equal(JSON.stringify(state.terminal).includes('private-profile-fixture.yaml'), false);
});

test('local: rama auxiliar usa dev, selección heredada ignorada y cambios de build rechazados', async (t) => {
  let branch = 'feature/test';
  const { controller, root } = await fixture(t, {
    env: { ...publicEnvironment(), WEB_TEMPLATE_ENVIRONMENT: 'main', APP_REVISION: 'override' },
    checkout: async () => ({ branch, sha, dirty: false, revision: sha }),
  });
  controller.launch('prepare');
  let state = await settle(controller);
  assert.equal(state.job.status, 'passed');
  await prepared(controller);
  await writeFile(resolve(root, '.generated/REVISION'), 'b'.repeat(40));
  controller.launch('start', {}, true);
  state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  assert.match(state.job.error, /checkout/);
});

test('local: arranque real de fixture, smoke, confirmación manual, reinicio e invalidación de aceptación', async (t) => {
  const { controller, config } = await fixture(t);
  await prepared(controller);
  await run(controller, 'start');
  assert.equal((await fetch(config.url + '/api/health')).status, 200);
  await run(controller, 'smoke');
  controller.launch('accept');
  let state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  assert.equal(state.steps.find((s) => s.id === 'accept').completed, null);
  state = await run(controller, 'accept', { confirmation: 'verified' });
  assert.equal(state.steps.find((s) => s.id === 'accept').completed.manual, true);
  assert.equal(JSON.stringify(state).includes(fakeSecret), false);
  state = await run(controller, 'stop', {}, true);
  assert.equal(state.application.running, false);
  assert.equal(state.steps.find((s) => s.id === 'accept').completed, null);
  await run(controller, 'start', {}, true);
  await run(controller, 'smoke');
  await run(controller, 'accept', { confirmation: 'verified' });
});
test('local: contraseña seleccionada solo llega al runtime, nunca al build ni al estado', async (t) => {
  const password = 'fictional-selected-runtime-key';
  const { controller, commands } = await fixture(t, { expectedRuntimePassword: password });
  controller.configure('dev', { 'secrets.password': password });
  await prepared(controller);
  await run(controller, 'start');
  assert.equal(JSON.stringify(await controller.snapshot()).includes(password), false);
  assert.equal(commands[0].opts.env.FIXTURE_KEY, undefined);
  assert.equal(JSON.stringify(commands.map((c) => c.opts.env)).includes(password), false);
  controller.configure('dev', {});
  assert.equal((await controller.snapshot()).application.running, true);
  await run(controller, 'stop', {}, true);
  assert.equal((await controller.snapshot()).config, null);
});

test('local: puerto ajeno ocupado se conserva y no se adopta como proceso propio', async (t) => {
  const { controller, config } = await fixture(t);
  const other = createServer((_, response) => response.end('otro proceso'));
  await new Promise((done) => other.listen(config.port, '127.0.0.1', done));
  t.after(() => new Promise((done) => other.close(done)));
  await prepared(controller);
  controller.launch('start');
  const state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  assert.match(state.job.error, /ocupado/);
  assert.equal(state.application.running, false);
  await run(controller, 'stop', {}, true);
  assert.equal(await (await fetch(config.url)).text(), 'otro proceso');
});

test('local: el modo público no permite acreditar el flujo autenticado', async (t) => {
  const { controller } = await fixture(t, { publicOnly: true });
  await prepared(controller);
  await run(controller, 'start');
  await run(controller, 'smoke');
  controller.launch('accept', { confirmation: 'verified' });
  const state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  assert.match(state.job.error, /flujo privado sigue pendiente/);
  assert.equal(state.steps.find((s) => s.id === 'accept').completed, null);
});

test('asistente HTTP: Host, Origin y token, acciones cerradas, límite de JSON y assets permitidos', async (t) => {
  const { controller } = await fixture(t);
  const assistant = createAssistantServer({ controller });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const url = `http://127.0.0.1:${assistant.server.address().port}`;
  const state = await (await fetch(url + '/api/local/state')).json();
  assert.ok(state.csrf);
  const send = (body, headers = {}) =>
    fetch(url + '/api/local/run', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: url,
        'X-CSRF-Token': state.csrf,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  assert.equal((await send({ step: 'prepare' }, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await send({ step: 'prepare' }, { 'X-CSRF-Token': 'invalid' })).status, 403);
  assert.equal(
    await new Promise((done, reject) => {
      const req = request(
        url + '/api/local/state',
        { headers: { Host: 'evil.example' } },
        (response) => {
          response.resume();
          done(response.statusCode);
        },
      );
      req.on('error', reject);
      req.end();
    }),
    403,
  );
  assert.equal(
    (await fetch(url + '/api/local/state', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status,
    403,
  );
  assert.equal((await send({ step: 'prepare', command: 'node -e arbitrary' })).status, 400);
  assert.equal((await send({ step: 'prepare', confirmation: 'x'.repeat(5000) })).status, 413);
  assert.equal((await send({ step: '../../scripts/secrets.mjs' })).status, 409);
  const resize = (body, headers = {}) =>
    fetch(url + '/api/local/resize', {
      method: 'POST',
      headers: {
        Origin: url,
        'Content-Type': 'application/json',
        'X-CSRF-Token': state.csrf,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  assert.equal((await resize({ cols: '120', rows: '24' })).status, 200);
  assert.equal(
    (await resize({ cols: '120', rows: '24' }, { 'X-CSRF-Token': 'invalid' })).status,
    403,
  );
  assert.equal((await resize({ cols: '120', rows: '24', command: 'arbitrary' })).status, 400);
  assert.equal((await resize({ cols: '301', rows: '24' })).status, 400);
  assert.equal((await resize({ cols: 120, rows: 24 })).status, 400);
  for (const path of ['/local.js', '/app.js', '/vault.js', '/vault-model.mjs', '/styles.css', '/'])
    assert.equal((await fetch(url + path)).status, 200);
  assert.equal((await fetch(url + '/.local/secrets.enc.json')).status, 404);
  assert.equal((await fetch(url + '/server.mjs')).status, 404);
  assert.equal((await send({ step: 'prepare' })).status, 202);
  assert.equal((await settle(controller)).job.status, 'passed');
});

test('config worker: proyección explícita sin secretos ni mensajes de parser privados', async (t) => {
  const { root, config } = await fixture(t);
  const worker = fileURLToPath(
    new URL('../utils/deploy-assistant/config-worker.mjs', import.meta.url),
  );
  const file = resolve(root, 'packages/config/dist/index.js');
  await writeFile(
    file,
    `export function loadConfig() {return ${JSON.stringify({ rootDir: root, privateDir: resolve(root, '.local/local'), destination: 'local', project: { name: config.project }, environment: 'dev', app: { publicUrl: config.url, basePath: '/' }, runtime: { mode: 'node', host: config.host, port: config.port }, apiBase: '/api', privateValue: fakeSecret, services: { auth: { provider: 'google', clientId: '', clientSecret: 'google.clientSecret' }, database: { provider: 'nedb', file: 'fixture.db' }, files: { provider: 'local', directory: 'fixture-files' }, secrets: { provider: 'file', file: 'fixture.enc.json', secret: fakeSecret } } })}}`,
  );
  const result = await exec(process.execPath, [worker, root], { env: publicEnvironment() });
  assert.equal(JSON.parse(result.stdout).project, config.project);
  assert.equal(result.stdout.includes(fakeSecret), false);
  await writeFile(
    file,
    `export function loadConfig() {throw new Error(${JSON.stringify(fakeSecret)});}`,
  );
  await assert.rejects(
    exec(process.execPath, [worker, root], { env: publicEnvironment() }),
    (error) => {
      assert.equal(error.stdout.includes(fakeSecret), false);
      assert.equal(error.stderr, '');
      return true;
    },
  );
});
