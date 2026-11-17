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
    providers: { auth: 'google', database: 'sqlite', files: 'local', secrets: 'file' },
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
        else if(request.url==='/api/product/note') {response.statusCode=401;response.end('{}');}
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
  if (step === 'prepare') {
    const gate = (await controller.snapshot()).steps.find((s) => s.id === 'git-clean');
    if (gate && !gate.completed)
      await run(controller, 'git-clean', { confirmation: 'confirmed', review: gate.review });
  }
  controller.launch(step, body, control);
  const state = await settle(controller);
  assert.equal(state.job.status, 'passed', state.job.error || step);
  return state;
}
async function prepared(controller) {
  controller.select('update');
  for (const step of ['prepare', 'build', 'config']) await run(controller, step);
}

test('local: Git es el primer paso de instalación y actualización; limpio continúa sin confirmación', async (t) => {
  const { controller, commands } = await fixture(t);
  for (const process of ['install', 'update']) {
    controller.select(process);
    const first = (await controller.snapshot()).steps[0];
    assert.equal(first.id, 'git-clean');
    assert.equal(first.manual, false);
    assert.throws(() => controller.launch('prepare'), /pasos anteriores/);
    const state = await run(controller, 'git-clean');
    assert.equal(state.steps[0].completed.manual, false);
    await run(controller, 'prepare');
  }
  controller.select('test');
  assert.equal((await controller.snapshot()).steps[0].id, 'prepare');
  assert.equal(commands.length, 0);
});

test('local: cambios Git exigen consentimiento vigente incluso al saltar; un cambio posterior lo invalida', async (t) => {
  let statusFingerprint = 'staged';
  const { controller, commands } = await fixture(t, {
    checkout: async () => ({
      branch: 'dev',
      sha,
      revision: sha + '-dirty',
      dirty: true,
      statusFingerprint,
    }),
  });
  const first = (await controller.snapshot()).steps[0];
  assert.equal(first.manual, true);
  controller.launch('git-clean');
  assert.match((await settle(controller)).job.error, /podría no ser trazable/);
  await assert.rejects(controller.skip('git-clean'), /podría no ser trazable/);
  await assert.rejects(
    controller.skip('git-clean', { confirmation: 'confirmed', review: 'stale' }),
    /podría no ser trazable/,
  );
  await run(controller, 'git-clean', { confirmation: 'confirmed', review: first.review });
  assert.equal((await controller.snapshot()).steps[0].completed.manual, true);
  statusFingerprint = 'unstaged';
  assert.equal((await controller.snapshot()).steps[0].completed, null);
  await assert.rejects(
    controller.skip('git-clean', { confirmation: 'confirmed', review: first.review }),
    /podría no ser trazable/,
  );
  const next = (await controller.snapshot()).steps[0];
  await controller.skip('git-clean', { confirmation: 'confirmed', review: next.review });
  const state = await controller.snapshot();
  assert.equal(state.steps[0].completed.confirmation, 'confirmed');
  assert.match(state.logs.at(-1).text, /podría no ser trazable/);
  assert.equal(commands.length, 0);
});

test('local: otra edición dirty invalida preparación y exige un build de las fuentes vigentes', async (t) => {
  let fingerprint = '1'.repeat(64);
  const checkout = async () => ({
    branch: 'dev',
    sha,
    dirty: true,
    revision: sha + '-dirty',
    fingerprint,
  });
  const { root, controller } = await fixture(t, { checkout });
  await writeFile(resolve(root, '.generated/REVISION'), sha + '-dirty');
  await writeFile(resolve(root, '.generated/SOURCE_FINGERPRINT'), fingerprint);
  await prepared(controller);
  assert.equal((await controller.snapshot()).preparation.status, 'armed');
  fingerprint = '2'.repeat(64);
  const changed = await controller.snapshot();
  assert.equal(changed.preparation.status, 'pending');
  assert.ok(changed.steps.every((step) => !step.completed));
  await run(controller, 'prepare');
  controller.launch('build');
  const failed = await settle(controller);
  assert.equal(failed.job.status, 'failed', 'No admite una huella anterior con el mismo SHA-dirty');
  await writeFile(resolve(root, '.generated/SOURCE_FINGERPRINT'), fingerprint);
  await run(controller, 'build');
  await run(controller, 'config');
  assert.equal((await controller.snapshot()).preparation.status, 'armed');
});

test('local: Saltar paso registra omisiones en todos los planes sin ejecutar ni armar el servidor', async (t) => {
  const { controller, commands } = await fixture(t, { requireRuntimeGeneration: true });
  for (const process of ['install', 'update', 'test']) {
    controller.select(process);
    const ids = [
      ...new Set([
        ...(await controller.snapshot()).steps.map((step) => step.id),
        'smoke',
        'accept',
      ]),
    ];
    for (const id of ids) {
      await controller.skip(id);
      const state = await controller.snapshot();
      const step = [...state.steps, ...state.verification].find((step) => step.id === id);
      assert.equal(step.completed.skipped, true);
      assert.equal(state.job.status, 'skipped');
      assert.equal(state.history.at(-1).status, 'skipped');
      assert.notEqual(state.preparation.status, 'armed');
      assert.equal(state.application.running, false);
    }
    assert.equal(commands.length, 0);
    assert.equal((await controller.snapshot()).built, null);
  }
  await assert.rejects(controller.skip('stop'), /Paso desconocido/);
  controller.select('install');
  for (const id of (await controller.snapshot()).steps.map((step) => step.id))
    await controller.skip(id);
  controller.launch('config');
  const checked = await settle(controller);
  assert.equal(checked.job.status, 'passed');
  assert.equal(checked.steps.find((step) => step.id === 'build').completed.skipped, true);
  assert.equal(checked.steps.find((step) => step.id === 'config').completed.skipped, undefined);
  assert.notEqual(checked.preparation.status, 'armed', 'Omitir build no acredita preparación');
});

test('local: Saltar paso no interrumpe una operación en curso', async (t) => {
  let release;
  const gate = new Promise((done) => {
    release = done;
  });
  const { controller } = await fixture(t, { runner: async () => gate });
  await controller.skip('git-clean');
  await controller.skip('prepare');
  await controller.skip('dependencies');
  controller.launch('build');
  await assert.rejects(controller.skip('build'), /termine/);
  release();
  const state = await settle(controller);
  assert.equal(state.job.status, 'passed');
});

test('asistente HTTP: Saltar paso exige Origin/CSRF y cuerpos cerrados en Local y Dinahosting', async (t) => {
  const { root, controller, commands } = await fixture(t);
  const skippedRemote = [];
  const assistant = createAssistantServer({
    root,
    controller,
    remoteController: {
      activity: () => ({}),
      close: async () => {},
      skip: async (step) => {
        skippedRemote.push(step);
        return 'fixture-job';
      },
    },
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const { csrf } = await (await fetch(origin + '/api/local/state')).json();
  for (const destination of ['local', 'dinahosting']) {
    const post = (body, token = csrf, requestOrigin = origin) =>
      fetch(origin + `/api/${destination}/skip`, {
        method: 'POST',
        headers: {
          Origin: requestOrigin,
          'Content-Type': 'application/json',
          'X-CSRF-Token': token,
        },
        body: JSON.stringify(body),
      });
    assert.equal((await post({ step: 'prepare' }, 'wrong')).status, 403);
    assert.equal((await post({ step: 'prepare' }, csrf, 'https://other.example')).status, 403);
    assert.equal((await post({ step: 'prepare', command: 'arbitrary' })).status, 400);
    assert.equal((await post({ step: 'prepare' })).status, 200);
  }
  assert.equal(
    (await controller.snapshot()).steps.find((s) => s.id === 'prepare').completed.skipped,
    true,
  );
  assert.deepEqual(skippedRemote, ['prepare']);
  assert.equal(commands.length, 0);
});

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
  controller.launch('git-clean');
  const pending = controller.snapshot();
  const concurrentReads = reads;
  release();
  const snapshot = await pending;
  assert.equal(concurrentReads, 1);
  assert.equal(snapshot.checkout.dependencies, true);
  assert.equal((await settle(controller)).job.status, 'passed');
});

test('local: un fallo temporal de Git conserva identidad, pasos y preparación al recuperarse', async (t) => {
  let failed = false;
  const { controller } = await fixture(t, {
    checkout: async () => {
      if (failed) throw new Error('fixture-git-unavailable');
      return { branch: 'dev', sha, dirty: true, revision: sha };
    },
  });
  await prepared(controller);
  const before = await controller.snapshot();
  failed = true;
  for (let i = 0; i < 2; i++) {
    const state = await controller.snapshot();
    assert.equal(state.checkout.branch, before.checkout.branch);
    assert.equal(state.checkout.sha, before.checkout.sha);
    assert.equal(state.checkout.revision, before.checkout.revision);
    assert.equal(state.checkout.dirty, true);
    assert.ok(state.checkout.error);
    assert.equal(state.preparation.status, 'unknown');
    assert.deepEqual(state.steps, before.steps);
    assert.deepEqual(state.built, before.built);
  }
  failed = false;
  const recovered = await controller.snapshot();
  assert.equal(recovered.checkout.error, null);
  assert.equal(recovered.preparation.status, 'armed');
  assert.deepEqual(recovered.steps, before.steps);
  assert.deepEqual(recovered.built, before.built);
  assert.ok(!recovered.logs.some((entry) => entry.text.includes('El checkout ha cambiado')));
});

test('local: un cambio real de checkout durante un fallo Git invalida los pasos al recuperarse', async (t) => {
  let failed = false,
    branch = 'dev';
  const { controller } = await fixture(t, {
    checkout: async () => {
      if (failed) throw new Error('fixture-git-unavailable');
      return { branch, sha, dirty: false, revision: sha };
    },
  });
  await prepared(controller);
  failed = true;
  assert.ok((await controller.snapshot()).checkout.error);
  branch = 'main';
  failed = false;
  const state = await controller.snapshot();
  assert.equal(state.checkout.branch, 'main');
  assert.equal(state.preparation.status, 'pending');
  assert.ok(state.steps.every((step) => step.completed === null));
  assert.equal(state.built, null);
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
  controller.launch('git-clean');
  let state = await settle(controller);
  assert.equal(state.job.status, 'passed');
  await prepared(controller);
  await writeFile(resolve(root, '.generated/REVISION'), 'b'.repeat(40));
  controller.launch('start', {}, true);
  state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  assert.match(state.job.error, /checkout/);
});

test('local: reports LAN URL, checks both origins and clears the URL on stop', async (t) => {
  const checked = [];
  const { root, controller, config } = await fixture(t, {
    smokeCheck: async (url) => checked.push(url),
  });
  const backend = resolve(root, 'apps/backend/dist/server.js');
  const lanUrl = config.url.replace('127.0.0.1', '192.168.99.99');
  const original = await readFile(backend, 'utf8');
  await writeFile(
    backend,
    original.replace('return server;', `server.lanUrl=${JSON.stringify(lanUrl)};return server;`),
  );
  await prepared(controller);
  let state = await run(controller, 'start', {}, true);
  assert.equal(state.application.lanUrl, lanUrl);
  await run(controller, 'smoke');
  assert.deepEqual(checked, [config.url, lanUrl]);
  state = await run(controller, 'stop', {}, true);
  assert.equal(state.application.lanUrl, null);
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
  assert.equal(state.steps.find((step) => step.id === 'start').completed, null);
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
  const { root, controller } = await fixture(t);
  const assistant = createAssistantServer({ root, controller });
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
  for (const path of [
    '/local.js',
    '/app.js',
    '/vault.js',
    '/vault-model.mjs',
    '/runtime-key-cleanup.mjs',
    '/styles.css',
    '/',
  ])
    assert.equal((await fetch(url + path)).status, 200);
  assert.equal((await fetch(url + '/.local/secrets.enc.json')).status, 404);
  assert.equal((await fetch(url + '/server.mjs')).status, 404);
  assert.equal((await send({ step: 'git-clean' })).status, 202);
  assert.equal((await settle(controller)).job.status, 'passed');
});

test('asistente HTTP: conserva UTF-8 fragmentado y rechaza bytes inválidos sin aplicar el perfil', async (t) => {
  const { root, controller } = await fixture(t);
  const state = { branch: 'dev', environment: 'dev', context: 'fixture-context' };
  let applied;
  const assistant = createAssistantServer({
    root,
    controller: {
      ...controller,
      configure: (_environment, profile) => {
        applied = profile;
      },
    },
    gitManager: { state: async () => state, check: async () => state, idle() {} },
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const url = `http://127.0.0.1:${assistant.server.address().port}`;
  const { csrf } = await (await fetch(url + '/api/deployment/state')).json();
  const send = (chunks) =>
    new Promise((done, reject) => {
      const req = request(
        url + '/api/deployment/profile',
        {
          method: 'POST',
          headers: { Origin: url, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        },
        (response) => {
          response.resume();
          response.on('end', () => done(response.statusCode));
        },
      );
      req.on('error', reject);
      void (async () => {
        for (const chunk of chunks.slice(0, -1)) {
          req.write(chunk);
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
        req.end(chunks.at(-1));
      })().catch(reject);
    });
  for (const character of ['á', '雪', '🙂']) {
    const path = `carpeta-${character}.yaml`;
    const bytes = Buffer.from(
      JSON.stringify({ destination: 'local', context: state.context, 'config.privatefile': path }),
    );
    const start = bytes.indexOf(Buffer.from(character));
    const end = start + Buffer.byteLength(character);
    const chunks = [
      bytes.subarray(0, start),
      ...Array.from(bytes.subarray(start, end), (byte) => Buffer.from([byte])),
      bytes.subarray(end),
    ];
    assert.equal(await send(chunks), 200);
    assert.equal(applied['config.privatefile'], path);
  }
  const before = applied;
  assert.equal(
    await send([
      Buffer.from('{"destination":"local","config.privatefile":"'),
      Buffer.from([0xc3]),
      Buffer.from('"}'),
    ]),
    400,
  );
  assert.equal(applied, before);
  assert.equal(await send([Buffer.from(' '.repeat(24 * 1024) + '雪')]), 413);
  assert.equal(applied, before);
});

test('config worker: proyección explícita sin secretos ni mensajes de parser privados', async (t) => {
  const { root, config } = await fixture(t);
  const worker = fileURLToPath(
    new URL('../utils/deploy-assistant/config-worker.mjs', import.meta.url),
  );
  const file = resolve(root, 'packages/config/dist/index.js');
  await writeFile(
    file,
    `export { secretNames, collectSecretReferences } from ${JSON.stringify(new URL('../packages/config/dist/index.js', import.meta.url).href)}; export function loadConfig() {return ${JSON.stringify(
      {
        rootDir: root,
        privateDir: resolve(root, '.local/local'),
        deployment: { destination: 'local', environment: 'dev' },
        project: { name: config.project },
        app: { publicUrl: config.url, basePath: '/', apiBase: '/api', origin: config.url },
        runtime: { mode: 'node', host: config.host, port: config.port },
        privateValue: fakeSecret,
        demo: { enabled: true, signingSecret: '${secret.demo.signingKey}' },
        services: {
          apiKeys: {
            provider: 'secrets',
            clients: [
              { id: 'application', enabled: true, secret: '${secret.fixture.application}' },
              { id: 'disabled', enabled: false, secret: '${secret.fixture.disabled}' },
            ],
          },
          auth: { provider: 'google', clientId: '', clientSecret: '${secret.google.clientSecret}' },
          database: { provider: 'sqlite', file: 'fixture.db' },
          files: { provider: 'local', directory: 'fixture-files' },
          secrets: { provider: 'file', file: 'fixture.enc.json', secret: fakeSecret },
        },
      },
    )}}`,
  );
  const result = await exec(process.execPath, [worker, root], { env: publicEnvironment() });
  assert.equal(JSON.parse(result.stdout).project, config.project);
  assert.deepEqual(JSON.parse(result.stdout).requiredSecrets, [
    'demo.signingKey',
    'fixture.application',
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

test('local: los planes esperan el switch tras preparar y terminan con publicación y aceptación', async (t) => {
  const { controller } = await fixture(t);
  for (const step of ['prepare', 'dependencies', 'build', 'config']) await run(controller, step);
  let state = await controller.snapshot();
  assert.equal(state.preparation.status, 'armed');
  assert.equal(state.application.running, false);
  assert.deepEqual(
    state.steps.map((s) => s.id),
    ['git-clean', 'prepare', 'dependencies', 'build', 'config', 'start', 'smoke', 'accept'],
  );
  assert.throws(() => controller.launch('start'), /switch/);
  assert.equal(state.steps.find((step) => step.id === 'start').completed, null);
  assert.ok(state.logs.some((entry) => entry.text.includes('Sistema armado')));
  controller.select('update');
  assert.equal((await controller.snapshot()).preparation.status, 'armed');
  await run(controller, 'start', {}, true);
  state = await controller.snapshot();
  assert.equal(state.steps.find((step) => step.id === 'start').completed.manual, true);
  assert.equal(state.steps.find((step) => step.id === 'smoke').title, 'Comprobar la publicación');
  assert.throws(() => controller.launch('prepare'), /pasos anteriores/);
  state = await run(controller, 'stop', {}, true);
  assert.equal(state.preparation.status, 'armed');
  await prepared(controller);
  state = await controller.snapshot();
  assert.equal(state.application.running, false);
  assert.equal(state.preparation.status, 'armed');
  assert.deepEqual(
    state.steps.map((s) => s.id),
    ['git-clean', 'prepare', 'build', 'config', 'start', 'smoke', 'accept'],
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
  const { root, controller } = await fixture(t);
  const assistant = createAssistantServer({ root, controller });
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

test('UI local: Saltar paso está disponible con requisitos pendientes y distingue omisiones en plan y verificación', async (t) => {
  const { controller } = await fixture(t);
  const state = { ...(await controller.snapshot()), csrf: 'fixture' };
  const { ui, environment } = await localUI(state);
  environment.onPost = ({ url, body }) => {
    assert.equal(url, '/api/local/skip');
    const step = [...environment.state.steps, ...environment.state.verification].find(
      (step) => step.id === body.step,
    );
    step.completed = { time: 'fixture', manual: false, skipped: true };
    environment.state.job = { step: body.step, status: 'skipped' };
  };
  for (const step of state.steps) {
    await ui.localClick({ dataset: { localStep: step.id } });
    const skipButton = ui
      .renderLocal('process')
      .match(new RegExp(`<button[^>]*data-local-skip="${step.id}"[^>]*>`))[0];
    assert.ok(!skipButton.includes('disabled'));
    await ui.localClick({ dataset: { localSkip: step.id } });
  }
  assert.match(ui.renderLocal('process'), /Omitido por el usuario/);
  assert.match(ui.renderLocal('process'), /Omitido/);
  assert.equal(environment.prepared, 0);
  assert.equal(environment.activated, 0);
  assert.equal(environment.calls.length, state.steps.length);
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
    dialog: {
      innerHTML: '',
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
      },
    },
  };
  const exports = {};
  const dependency = {
    createPlanRunner,
    isPlanRunning,
    renderRuntimeConfiguration: () => '<form data-runtime-editor>fixture draft</form>',
    renderDeploymentConfiguration: () => '',
    deploymentProfile: () => ({ label: 'fixture' }),
    setupTerminal: () => {},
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
        selector === '#modal'
          ? environment.dialog
          : selector === '[data-local-server-controls]'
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

test('UI: operaciones previstas escapan rutas y no se presentan como comprobaciones completadas', async (t) => {
  const { controller } = await fixture(t);
  const { ui } = await localUI({ ...(await controller.snapshot()), csrf: 'fixture' });
  const html = ui.renderStepOperations(['Copiar <ruta> & verificar'], (value) =>
    value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
  );
  assert.match(html, /Operaciones previstas/);
  assert.match(html, /Copiar &lt;ruta&gt; &amp; verificar/);
  assert.match(html, /Un fallo puede interrumpir/);
  assert.doesNotMatch(html, /badge|correcto|Completado/);
  assert.match(
    ui.renderStepOperations(['AWS'], (s) => s, 'Recorrido simulado'),
    /Recorrido simulado/,
  );
});

test('UI local: Git con cambios pausa el plan antes de operar y conserva la revisión del aviso al confirmar', async (t) => {
  const { controller } = await fixture(t, {
    checkout: async () => ({ branch: 'dev', sha, revision: sha + '-dirty', dirty: true }),
  });
  const state = { ...(await controller.snapshot()), csrf: 'fixture' };
  const { ui, environment } = await localUI(state);
  await ui.localClick({ dataset: { localPlan: 'start' } });
  assert.deepEqual(environment.calls, []);
  assert.match(environment.dialog.innerHTML, /podría no ser trazable/);
  assert.match(environment.dialog.innerHTML, /Cancelar/);
  const review = state.steps[0].review;
  environment.state.steps[0].review = 'changed-after-dialog';
  await ui.localClick({ dataset: { localConfirm: 'confirmed', localConfirmStep: 'git-clean' } });
  assert.deepEqual(environment.calls[0].body, {
    step: 'git-clean',
    confirmation: 'confirmed',
    review,
  });
});

test('UI local: cambiar fuentes o revisión detiene el plan antes de enviar otra operación', async (t) => {
  for (const field of ['fingerprint', 'revision']) {
    const { controller } = await fixture(t);
    const state = { ...(await controller.snapshot()), csrf: 'fixture' };
    state.checkout.fingerprint = 'first';
    const { ui, environment } = await localUI(state);
    environment.state.checkout[field] = 'changed';
    await ui.localClick({ dataset: { localPlan: 'start' } });
    assert.deepEqual(environment.calls, []);
    assert.match(ui.renderLocal('process'), /Cambió el destino/);
  }
});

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

test('UI local: el plan espera el switch, comprueba la publicación y pausa para aceptación manual', async (t) => {
  const { controller } = await fixture(t, { requireRuntimeGeneration: true });
  const state = { ...(await controller.snapshot()), csrf: 'fixture' };
  const { ui, environment } = await localUI(state);
  assert.match(ui.renderLocal('process'), /data-local-plan="start".*Ejecutar plan/);
  environment.onPost = ({ url, body }) => {
    if (url === '/api/local/control') {
      environment.state.application.running = true;
      environment.state.steps.find((step) => step.id === 'start').completed = { manual: true };
      environment.state.job = { step: 'start', status: 'passed' };
      return;
    }
    if (!body.step) return;
    environment.state.steps.find((step) => step.id === body.step).completed = { manual: false };
    environment.state.job = { step: body.step, status: 'passed' };
  };
  await ui.localClick({ dataset: { localPlan: 'start' } });
  assert.deepEqual(
    environment.calls.map((call) => call.body.step),
    state.steps
      .slice(
        0,
        state.steps.findIndex((step) => step.id === 'start'),
      )
      .map((step) => step.id),
  );
  assert.equal(environment.prepared, 1);
  assert.equal(environment.activated, 0);
  assert.match(ui.renderLocal('process'), /El plan continuará cuando el servidor esté listo/);
  assert.match(ui.renderLocal('process'), /<h2>Arrancar el servidor manualmente<\/h2>/);
  assert.doesNotMatch(ui.renderLocal('process'), /data-local-run="start"/);
  assert.equal(ui.localContext().busy, false);
  environment.state.config = { authConfigured: true };
  environment.state.preparation.status = 'armed';
  await ui.refreshLocal();
  assert.doesNotMatch(
    ui.renderLocal('process').match(/<button[^>]*role="switch"[^>]*>/)[0],
    /disabled/,
  );
  await ui.localClick({ dataset: { localControl: 'start' } });
  assert.equal(environment.activated, 1);
  assert.deepEqual(
    environment.calls.slice(-2).map((call) => call.url),
    ['/api/local/control', '/api/local/run'],
  );
  assert.equal(environment.calls.at(-1).body.step, 'smoke');
  assert.match(ui.renderLocal('process'), /Confirma «Aceptar el flujo funcional»/);
  assert.match(ui.renderLocal('process'), /<h2>Aceptar el flujo funcional<\/h2>/);
  await ui.localClick({ dataset: { localRun: 'accept' } });
  assert.match(environment.dialog.innerHTML, /Aceptación funcional/);
  await ui.localClick({ dataset: { localConfirm: 'verified', localConfirmStep: 'accept' } });
  assert.match(ui.renderLocal('process'), /Plan completado/);
});

test('UI local: espera el arranque confirmado, conserva los fallos y avanza al observar el switch', async (t) => {
  const { controller } = await fixture(t);
  await prepared(controller);
  const state = { ...(await controller.snapshot()), csrf: 'fixture' };
  const { ui, environment } = await localUI(state);
  await ui.localClick({ dataset: { localStep: 'start' } });
  environment.state.application.starting = true;
  environment.state.job = { step: 'start', status: 'running' };
  await ui.refreshLocal();
  assert.match(ui.renderLocal('process'), /<h2>Arrancar el servidor manualmente<\/h2>/);
  assert.match(ui.renderLocal('process').match(/<button[^>]*role="switch"[^>]*>/)[0], /disabled/);
  environment.state.application.starting = false;
  environment.state.application.error = 'fixture: puerto ocupado';
  environment.state.job = { step: 'start', status: 'failed', error: 'fixture: puerto ocupado' };
  await ui.refreshLocal();
  assert.match(ui.renderLocal('process'), /<h2>Arrancar el servidor manualmente<\/h2>/);
  assert.match(ui.renderLocal('process'), /fixture: puerto ocupado/);
  environment.state.application.running = true;
  environment.state.application.error = null;
  environment.state.job = { step: 'start', status: 'running' };
  await ui.refreshLocal();
  assert.match(ui.renderLocal('process'), /<h2>Arrancar el servidor manualmente<\/h2>/);
  environment.state.steps.find((step) => step.id === 'start').completed = { manual: true };
  environment.state.job = { step: 'start', status: 'passed' };
  await ui.refreshLocal();
  assert.match(ui.renderLocal('process'), /<h2>Comprobar la publicación<\/h2>/);
  assert.deepEqual(environment.calls, [], 'El sondeo observa el arranque sin solicitarlo');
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
  assert.match(ui.renderLocal('process'), /Comprobar la publicación/);
  assert.doesNotMatch(ui.renderLocal('process'), /Comprobar la aplicación encendida/);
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

test('entorno de procesos: el modo de desarrollo del núcleo es explícito y no arrastra credenciales', () => {
  assert.deepEqual(
    publicEnvironment({
      WEB_TEMPLATE_CORE_DEVELOPMENT: '1',
      FAKE_PRIVATE_SECRET: 'synthetic',
      WEB_TEMPLATE_RUN_MYSQL_TESTS: '1',
    }),
    { WEB_TEMPLATE_CORE_DEVELOPMENT: '1' },
  );
  assert.deepEqual(publicEnvironment({ WEB_TEMPLATE_CORE_DEVELOPMENT: 'true' }), {});
});
