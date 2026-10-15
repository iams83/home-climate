import test from 'node:test';
import { createPlanRunner, isPlanRunning } from './plan-runner.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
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
    resolve(root, 'packages/config/dist/index.js'),
    `export function loadConfig() { return ${JSON.stringify({ runtime: { mode: 'node', host: config.host, port }, app: { publicUrl: config.url } })}; }`,
  );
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
        else if(request.url==='/api/health') response.end(JSON.stringify({ok:true,revision:identity.revision,resources:{secrets:'OK',files:'OK',database:'OK',auth:'OK'}}));
        else if(request.url==='/api/auth/session') response.end('{}');
        else if(request.url==='/api/demo/note') {response.statusCode=401;response.end('{}');}
        else if(request.url==='/api/unknown') {response.statusCode=404;response.end('{}');}
        else if(request.url==='/fixture-crash') {response.end('{}');setTimeout(()=>process.exit(1),10);}
        else if(request.url==='/app.js') {response.setHeader('Content-Type','text/javascript');response.end('console.log("fixture")');}
        else if(request.url==='/') {response.setHeader('Content-Type','text/html');response.end('<html><head><meta name="app-project" content="fixture-project"><meta name="app-environment" content="dev"><meta name="app-revision" content="${sha}"></head><body><script src="/app.js"></script></body></html>');}
        else {response.statusCode=404;response.end('{}');}
      });
      await new Promise((done,reject)=>{server.once('error',reject);server.listen(${port},'127.0.0.1',done);});return server;
    }
  `,
  );
  const commands = [];
  controller = createLocalController({
    requireRuntimeGeneration: false,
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
  for (const step of ['prepare', 'build', 'config']) await run(controller, step);
}

test('local: consultas simultáneas comparten un estado completo de dependencias', async (t) => {
  let reads = 0;
  let release;
  const gate = new Promise((done) => {
    release = done;
  });
  const { controller } = await fixture(t, {
    checkout: async () => {
      reads++;
      await gate;
      return { branch: 'dev', sha, dirty: false, revision: sha };
    },
  });
  controller.select('update');
  controller.launch('prepare');
  const pending = controller.snapshot();
  const concurrentReads = reads;
  release();
  const snapshot = await pending;
  assert.equal(concurrentReads, 1);
  assert.equal(snapshot.checkout.dependencies, true);
  assert.equal((await settle(controller)).job.status, 'passed');
});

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
  assert.match(state.job.error, /Preparación sin verificar/);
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
  await run(controller, 'start', {}, true);
  assert.equal((await fetch(config.url + '/api/health')).status, 200);
  await run(controller, 'smoke');
  controller.launch('accept');
  let state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  assert.equal(state.verification.find((s) => s.id === 'accept').completed, null);
  state = await run(controller, 'accept', { confirmation: 'verified' });
  assert.equal(state.verification.find((s) => s.id === 'accept').completed.manual, true);
  assert.equal(JSON.stringify(state).includes(fakeSecret), false);
  state = await run(controller, 'stop', {}, true);
  assert.equal(state.application.running, false);
  assert.equal(state.verification.find((s) => s.id === 'accept').completed, null);
  await run(controller, 'start', {}, true);
  await run(controller, 'smoke');
  await run(controller, 'accept', { confirmation: 'verified' });
});
test('local: contraseña seleccionada solo llega al runtime, nunca al build ni al estado', async (t) => {
  const password = 'fictional-selected-runtime-key';
  const { controller, commands } = await fixture(t, { expectedRuntimePassword: password });
  controller.configure('dev', { 'secrets.password': password });
  await prepared(controller);
  await run(controller, 'start', {}, true);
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
  controller.launch('start', {}, true);
  const state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  assert.match(state.job.error, /ocupado/);
  assert.equal(state.application.running, false);
  await run(controller, 'stop', {}, true);
  assert.equal(await (await fetch(config.url)).text(), 'otro proceso');
});

test('local: sin OAuth no permite acreditar el flujo autenticado', async (t) => {
  const { controller, config } = await fixture(t);
  config.authConfigured = false;
  await prepared(controller);
  await run(controller, 'start', {}, true);
  await run(controller, 'smoke');
  controller.launch('accept', { confirmation: 'verified' });
  const state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  assert.match(state.job.error, /flujo privado sigue pendiente/);
  assert.equal(state.verification.find((s) => s.id === 'accept').completed, null);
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
    `export { secretNames } from ${JSON.stringify(new URL('../packages/config/dist/index.js', import.meta.url).href)}; export function loadConfig() {return ${JSON.stringify({ rootDir: root, privateDir: resolve(root, '.local/local'), deployment: { destination: 'local', environment: 'dev' }, project: { name: config.project }, app: { publicUrl: config.url, basePath: '/', apiBase: '/api', origin: config.url }, runtime: { mode: 'node', host: config.host, port: config.port }, privateValue: fakeSecret, services: { auth: { provider: 'google', clientId: '', clientSecret: '${secret.google.clientSecret}' }, database: { provider: 'nedb', file: 'fixture.db' }, files: { provider: 'local', directory: 'fixture-files' }, secrets: { provider: 'file', file: 'fixture.enc.json', secret: fakeSecret } } })}}`,
  );
  const result = await exec(process.execPath, [worker, root], { env: publicEnvironment() });
  assert.equal(JSON.parse(result.stdout).project, config.project);
  assert.deepEqual(JSON.parse(result.stdout).requiredSecrets, [
    'demo.signingKey',
    'google.clientSecret',
  ]);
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

test('local: instalar y actualizar arman sin arrancar; apagar y cambiar de plan conservan preparación', async (t) => {
  const { controller } = await fixture(t);
  for (const step of ['prepare', 'dependencies', 'build', 'config']) await run(controller, step);
  let state = await controller.snapshot();
  assert.equal(state.preparation.status, 'armed');
  assert.equal(state.application.running, false);
  assert.deepEqual(
    state.steps.map((s) => s.id),
    ['prepare', 'dependencies', 'build', 'config'],
  );
  assert.ok(state.logs.some((entry) => entry.text.includes('Sistema armado')));
  controller.select('update');
  assert.equal((await controller.snapshot()).preparation.status, 'armed');
  await run(controller, 'start', {}, true);
  assert.throws(() => controller.launch('prepare'), /Apaga el servidor/);
  state = await run(controller, 'stop', {}, true);
  assert.equal(state.preparation.status, 'armed');
  await prepared(controller);
  state = await controller.snapshot();
  assert.equal(state.application.running, false);
  assert.equal(state.preparation.status, 'armed');
  assert.deepEqual(
    state.steps.map((s) => s.id),
    ['prepare', 'build', 'config'],
  );
});

test('local: arranque forzado sin preparación ni verificador; proceso real, duplicados y caída', async (t) => {
  const { controller, config, commands } = await fixture(t, {
    checkout: async () => {
      throw new Error('unavailable');
    },
    configReader: async () => {
      throw new Error('unavailable');
    },
  });
  assert.equal((await controller.snapshot()).preparation.status, 'unknown');
  controller.launch('start', {}, true);
  assert.equal((await settle(controller)).job.status, 'failed');
  controller.launch('start', { force: 'true' }, true);
  assert.equal((await controller.snapshot()).application.starting, true);
  assert.throws(() => controller.launch('start', { force: 'true' }, true), /en curso/);
  let state = await settle(controller);
  assert.equal(state.job.status, 'passed', state.job.error);
  assert.equal(state.application.running, true);
  assert.equal(state.application.forced, true);
  assert.equal(state.application.url, config.url);
  assert.equal(state.preparation.status, 'unknown');
  assert.equal(commands.length, 0, 'Forzar no ejecuta instalación, compilación ni validación');
  assert.throws(() => controller.launch('start', { force: 'true' }, true), /ya está arrancada/);
  await fetch(config.url + '/fixture-crash');
  for (let tries = 0; tries < 100 && (await controller.snapshot()).application.running; tries++)
    await new Promise((done) => setTimeout(done, 10));
  state = await controller.snapshot();
  assert.equal(state.application.running, false);
  assert.match(state.application.error, /se ha detenido/);
  assert.equal(state.application.url, null);
  state = await run(controller, 'start', { force: 'true' }, true);
  assert.equal(state.application.running, true);
  state = await run(controller, 'stop', {}, true);
  assert.equal(state.application.running, false);
  assert.equal(state.preparation.status, 'unknown');
});

test('local: forzar usa identidad compilada desactualizada sin armar y conserva puertos ajenos', async (t) => {
  const { controller, root, config } = await fixture(t);
  await writeFile(resolve(root, '.generated/REVISION'), 'fixture-previous-build');
  let state = await run(controller, 'start', { force: 'true' }, true);
  assert.equal(state.preparation.status, 'pending');
  assert.equal(state.built, null);
  await run(controller, 'stop', {}, true);
  const other = createServer((_, response) => response.end('otro proceso'));
  await new Promise((done) => other.listen(config.port, '127.0.0.1', done));
  t.after(() => new Promise((done) => other.close(done)));
  controller.launch('start', { force: 'true' }, true);
  state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  assert.match(state.application.error, /ocupado/);
  assert.equal(state.application.running, false);
  assert.equal(await (await fetch(config.url)).text(), 'otro proceso');
});

test('local: arranque forzado fallido y runtime no local no se presentan como encendidos', async (t) => {
  const { controller, root, config } = await fixture(t, {
    expectedRuntimePassword: 'fictional-missing-key',
  });
  controller.launch('start', { force: 'true' }, true);
  let state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  assert.equal(state.application.running, false);
  assert.equal(state.application.starting, false);
  assert.ok(state.application.error);
  assert.equal(state.preparation.status, 'pending');
  await writeFile(
    resolve(root, 'packages/config/dist/index.js'),
    `export function loadConfig() {return ${JSON.stringify({ runtime: { mode: 'node', host: '0.0.0.0', port: config.port }, app: { publicUrl: config.url } })};}`,
  );
  controller.launch('start', { force: 'true' }, true);
  state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  assert.equal(state.application.running, false);
});

test('local: forzar después de un build fallido no compila ni convierte la preparación en armada', async (t) => {
  const { controller, commands } = await fixture(t, {
    runner: async () => {
      throw new Error('fixture build failed');
    },
  });
  controller.select('update');
  await run(controller, 'prepare');
  controller.launch('build');
  let state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  assert.match(state.preparation.reason, /comprobación falló/);
  state = await run(controller, 'start', { force: 'true' }, true);
  assert.equal(state.application.running, true);
  assert.equal(state.preparation.status, 'pending');
  assert.equal(commands.length, 0);
});

test('asistente HTTP: forzar arranque conserva Origin/CSRF y rechaza opciones arbitrarias', async (t) => {
  const { controller } = await fixture(t);
  const assistant = createAssistantServer({ controller });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const url = `http://127.0.0.1:${assistant.server.address().port}`;
  const { csrf } = await (await fetch(url + '/api/local/state')).json();
  const send = (body, origin = url) =>
    fetch(url + '/api/local/control', {
      method: 'POST',
      headers: { Origin: origin, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  assert.equal((await send({ action: 'start', force: 'true' }, 'http://evil.example')).status, 403);
  assert.equal((await send({ action: 'start', force: true })).status, 400);
  assert.equal((await send({ action: 'stop', force: 'true' })).status, 400);
  assert.equal((await send({ action: 'start', force: 'false' })).status, 400);
  assert.equal((await send({ action: 'start', force: 'true', pid: '123' })).status, 400);
  assert.equal((await send({ action: 'start', force: 'true' })).status, 202);
  assert.equal((await settle(controller)).application.running, true);
  assert.equal((await send({ action: 'stop' })).status, 202);
  assert.equal((await settle(controller)).application.running, false);
});

async function localUI(state) {
  const source = await readFile(
    new URL('../utils/deploy-assistant/local.ts', import.meta.url),
    'utf8',
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  const controls = { innerHTML: '', contains: () => false, querySelector: () => null };
  const footer = { textContent: '' };
  const environment = {
    state,
    disconnected: false,
    editing: false,
    redraws: 0,
    calls: [],
    prepared: 0,
    activated: 0,
    dirty: false,
    locked: false,
  };
  const exports = {};
  const dependency = {
    createPlanRunner,
    isPlanRunning,
    renderRuntimeConfiguration: () => '<form data-runtime-editor>fixture draft</form>',
    renderDeploymentConfiguration: () => '',
    deploymentProfile: () => ({ label: 'fixture' }),
    setupTerminal: () => {},
    renderLocalVault: () => 'fixture vault',
    hasUnsavedConfiguration: () => environment.dirty,
    prepareRuntime: async () => {
      environment.prepared++;
    },
    activateLocalRuntime: async () => {
      if (environment.locked) throw new Error('Desbloquea el almacén unificado.');
      environment.activated++;
    },
  };
  runInNewContext(outputText, {
    exports,
    Error,
    require: () => dependency,
    document: {
      activeElement: null,
      addEventListener: () => {},
      querySelector: (selector) =>
        selector === '[data-local-server-controls]'
          ? controls
          : selector === '[data-local-server-status]'
            ? footer
            : environment.editing && selector === '[data-deployment-form], [data-runtime-editor]'
              ? {}
              : null,
    },
    fetch: async (url, options) => {
      if (options?.body) {
        const call = { url, body: JSON.parse(options.body) };
        environment.calls.push(call);
        environment.onPost?.(call);
      }
      if (environment.disconnected) throw new Error('fixture disconnected');
      return { ok: true, json: async () => structuredClone(environment.state) };
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  exports.setupLocal({
    redraw: () => environment.redraws++,
    escape: (value) => value,
    icon: () => '',
    isLocal: () => true,
  });
  await exports.refreshLocal();
  return { ui: exports, controls, footer, environment };
}

test('UI local: genera el runtime antes de completar el paso y abre la generación seleccionada al arrancar', async (t) => {
  const { controller } = await fixture(t);
  const state = {
    ...(await controller.snapshot()),
    csrf: 'fixture',
    runtimeGeneration: { generation: 'fixture', keyReady: false, passwordName: 'fixture.password' },
  };
  const { ui, environment } = await localUI(state);
  await ui.localClick({ dataset: { localRun: 'runtime' } });
  assert.equal(environment.prepared, 1);
  assert.equal(environment.calls.at(-1).url, '/api/local/run');
  assert.equal(environment.calls.at(-1).body.step, 'runtime');
  await ui.localClick({ dataset: { localControl: 'start' } });
  assert.equal(environment.activated, 1);
  assert.equal(environment.calls.at(-1).url, '/api/local/control');
  environment.locked = true;
  const beforeLocked = environment.calls.length;
  await ui.localClick({ dataset: { localControl: 'start', localForce: 'true' } });
  assert.equal(environment.calls.length, beforeLocked);
  assert.match(ui.renderLocal('process'), /Desbloquea el almacén unificado/);
  environment.dirty = true;
  const length = environment.calls.length;
  await ui.localClick({ dataset: { localRun: 'runtime' } });
  assert.equal(environment.prepared, 1);
  assert.equal(environment.calls.length, length);
});

test('UI local: Ejecutar plan encadena operaciones y preparación del runtime, sin encender el servidor', async (t) => {
  const { controller } = await fixture(t, { requireRuntimeGeneration: true });
  const state = { ...(await controller.snapshot()), csrf: 'fixture' };
  const { ui, environment } = await localUI(state);
  assert.match(ui.renderLocal('process'), /data-local-plan="start".*Ejecutar plan/);
  environment.onPost = ({ body }) => {
    if (!body.step) return;
    environment.state.steps.find((step) => step.id === body.step).completed = { manual: false };
    environment.state.job = { step: body.step, status: 'passed' };
  };
  await ui.localClick({ dataset: { localPlan: 'start' } });
  assert.deepEqual(
    environment.calls.map((call) => call.body.step),
    state.steps.map((step) => step.id),
  );
  assert.equal(environment.prepared, 1);
  assert.equal(environment.activated, 0);
  assert.match(ui.renderLocal('process'), /Plan completado/);
  assert.equal(ui.localContext().busy, false);
});

test('UI local: switch y arranque forzado aparecen en todas las pestañas con preparación separada', async (t) => {
  const { controller } = await fixture(t);
  const state = await controller.snapshot();
  state.csrf = 'fixture';
  const { ui, environment } = await localUI(state);
  for (const view of ['process', 'config', 'secrets', 'history']) {
    const html = ui.renderLocal(view);
    assert.match(html, /role="switch" aria-label="Servidor local" aria-checked="false"/);
    assert.match(html, /Forzar arranque/);
    assert.match(html, /Apagado/);
  }
  assert.match(ui.renderLocal('process'), /Comprobar la aplicación encendida/);
  await prepared(controller);
  environment.state = { ...(await controller.snapshot()), csrf: 'fixture' };
  await ui.refreshLocal();
  assert.match(ui.renderLocal('process'), /ARMADO/);
  assert.doesNotMatch(ui.renderLocal('process'), /Forzar arranque/);
  assert.match(ui.renderLocal('process'), /Sistema armado/);
});

test('UI local: consulta estado durante edición sin reemplazar borradores; pérdida de conexión explícita', async (t) => {
  const { controller } = await fixture(t);
  const state = await controller.snapshot();
  state.csrf = 'fixture';
  const { ui, controls, footer, environment } = await localUI(state);
  environment.editing = true;
  const redraws = environment.redraws;
  environment.state.application.starting = true;
  await ui.refreshLocal();
  assert.match(controls.innerHTML, /Arrancando…/);
  environment.state.application.starting = false;
  environment.state.application.running = true;
  await ui.refreshLocal();
  assert.match(controls.innerHTML, /aria-checked="true"/);
  assert.equal(footer.textContent, 'Encendido');
  environment.state.application.stopping = true;
  await ui.refreshLocal();
  assert.equal(footer.textContent, 'Apagando…');
  environment.disconnected = true;
  await ui.refreshLocal();
  assert.match(controls.innerHTML, /Sin conexión/);
  assert.equal(footer.textContent, 'Sin conexión');
  assert.equal(environment.redraws, redraws);
  environment.disconnected = false;
  environment.state.application.running = false;
  environment.state.application.stopping = false;
  await ui.refreshLocal();
  assert.equal(footer.textContent, 'Apagado');
});
