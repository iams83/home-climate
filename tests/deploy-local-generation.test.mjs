import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createAssistantServer } from '../utils/deploy-assistant/server.mjs';
import {
  generationPaths,
  saveLocalGeneration,
} from '../utils/deploy-assistant/local-runtime-generation.mjs';
import { loadConfig } from '../packages/config/dist/index.js';
import { encryptSecrets, decryptSecrets } from '../apps/backend/dist/secrets.js';
import { configurationLayers } from './config-fixture.mjs';

const revision = 'a'.repeat(40);
const password = 'fixture-generation-key-only';
const masterPassword = 'fixture-unused-central-key';
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'web-template-local-generation-'));
  const servers = [];
  t.after(async () => {
    for (const server of servers) await server.close();
    assert.ok(
      resolve(root).startsWith(resolve(tmpdir()) + '/') ||
        resolve(root).startsWith(resolve(tmpdir()) + '\\'),
    );
    assert.ok(root.includes('web-template-local-generation-'));
    await rm(root, { recursive: true, force: true });
  });
  for (const path of [
    'config/environments',
    'config/destinations',
    'config/deployments/dev',
    '.generated',
    '.local/local',
    'node_modules/typescript/bin',
    'packages/config/dist',
    'apps/backend/dist',
  ])
    await mkdir(resolve(root, path), { recursive: true });
  const reservation = createServer();
  await new Promise((done) => reservation.listen(0, '127.0.0.1', done));
  const port = reservation.address().port;
  await new Promise((done) => reservation.close(done));
  await writeFile(resolve(root, 'package.json'), '{"type":"module"}');
  await writeFile(resolve(root, 'package-lock.json'), '{}');
  await writeFile(resolve(root, 'node_modules/typescript/bin/tsc'), '');
  await writeFile(resolve(root, '.generated/ENVIRONMENT'), 'dev');
  await writeFile(resolve(root, '.generated/REVISION'), revision);
  await writeFile(
    resolve(root, 'config/base.yaml'),
    configurationLayers(root)[resolve(root, 'config/base.yaml')],
  );
  await writeFile(resolve(root, 'config/environments/dev.yaml'), '{}\n');
  const destination = `runtime:\n  mode: node\n  host: 127.0.0.1\n  port: ${port}\nservices:\n  secrets:\n    provider: file\n    keyEnv: FIXTURE_GENERATION_KEY\n  database:\n    provider: sqlite\n    file: '\${paths.privateDir}/fixture.db'\n  files:\n    provider: local\n    directory: '\${paths.privateDir}/files'\n  auth:\n    provider: google\n    clientId: PUBLIC_FIXTURE_CLIENT\n    clientSecret: '\${secret.local.google.clientSecret}'\ndemo:\n  signingSecret: '\${secret.local.demo.signingKey}'\n`;
  await writeFile(resolve(root, 'config/destinations/local.yaml'), destination);
  await writeFile(
    resolve(root, 'config/deployments/dev/local.yaml'),
    `app:\n  publicUrl: http://localhost:${port}\n`,
  );
  const configModule = new URL('../packages/config/dist/index.js', import.meta.url).href;
  const secretsModule = new URL('../apps/backend/dist/secrets.js', import.meta.url).href;
  await writeFile(
    resolve(root, 'packages/config/dist/index.js'),
    `export {loadConfig,secretNames} from ${JSON.stringify(configModule)};`,
  );
  await writeFile(
    resolve(root, 'apps/backend/dist/server.js'),
    `
    import {createServer} from 'node:http';
    import {loadConfig} from ${JSON.stringify(configModule)};
    import {FileSecrets} from ${JSON.stringify(secretsModule)};
    export async function startServer() {
      const c=loadConfig();
      if (!process.env.WEB_TEMPLATE_RUNTIME_CONFIG || process.env.WEB_TEMPLATE_UNIFIED_SECRETS_FILE) throw Error('runtime snapshot required');
      const store=new FileSecrets(c.services.secrets.file,c.services.secrets.keyEnv);
      const server=createServer(async (req,res)=>{
        res.setHeader('Content-Type','application/json');
        const reply={runtimeFile:process.env.WEB_TEMPLATE_RUNTIME_CONFIG,secretFile:c.services.secrets.file,environment:c.deployment.environment};
        if(req.url==='/fixture-secret') reply.value=await store.get('local.demo.signingKey');
        res.end(JSON.stringify(reply));
      });
      await new Promise(done=>server.listen(c.runtime.port,c.runtime.host,done));
      return server;
    }
  `,
  );
  await writeFile(
    resolve(root, '.local/local/secrets.enc.json'),
    encryptSecrets({ unused: 'fixture-central-only' }, masterPassword),
  );
  const state = {
    branch: 'feature',
    environment: 'dev',
    context: 'fixture-context',
    sha: revision,
    revision,
    dirty: false,
  };
  const commands = [];
  const open = async () => {
    const assistant = createAssistantServer({
      root,
      gitManager: {
        state: async () => state,
        check: async (context) => {
          assert.equal(context, state.context);
          return state;
        },
        idle() {},
      },
      checkout: async () => state,
      smokeCheck: async () => {},
      runner: async (_file, args, options) => {
        commands.push({ args, env: options.env });
        return '';
      },
      configReader: async () => {
        const c = loadConfig({ rootDir: root, environment: 'dev', destination: 'local', env: {} });
        return {
          project: c.project.name,
          environment: c.deployment.environment,
          url: c.app.publicUrl,
          host: c.runtime.host,
          port: c.runtime.port,
          authConfigured: true,
        };
      },
    });
    await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
    let closed = false;
    const close = async () => {
      if (!closed) {
        closed = true;
        await assistant.close();
      }
    };
    servers.push({ close });
    const origin = 'http://127.0.0.1:' + assistant.server.address().port;
    const initial = await (await fetch(origin + '/api/local/state')).json();
    const post = (path, body) =>
      fetch(origin + path, {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          'X-CSRF-Token': initial.csrf,
        },
        body: JSON.stringify(body),
      });
    const configuration = (operation, body = {}) =>
      post('/api/configuration/' + operation, {
        destination: 'local',
        context: state.context,
        ...body,
      });
    const snapshot = async () => (await fetch(origin + '/api/local/state')).json();
    const run = async (step, body = {}, control = false, expected = 'passed') => {
      if (step === 'prepare') {
        const gate = (await snapshot()).steps.find((s) => s.id === 'git-clean');
        if (gate && !gate.completed)
          await run('git-clean', { confirmation: 'confirmed', review: gate.review });
      }
      const response = await post('/api/local/' + (control ? 'control' : 'run'), {
        [control ? 'action' : 'step']: step,
        ...body,
      });
      assert.equal(response.status, 202, await response.text());
      for (let i = 0; i < 200; i++) {
        const result = await snapshot();
        if (result.job.status !== 'running') {
          assert.equal(result.job.status, expected, result.job.error || step);
          return result;
        }
        await new Promise((done) => setTimeout(done, 10));
      }
      assert.fail('runtime job timed out');
    };
    return { close, configuration, snapshot, run, post };
  };
  return { root, state, commands, destination, port, open };
}
async function stage(api, mode) {
  const templateResponse = await api.configuration('runtime-template', mode ? { mode } : {});
  assert.equal(templateResponse.status, 200);
  const template = await templateResponse.json();
  const values = Object.fromEntries(template.names.map((name) => [name, 'fixture:' + name]));
  const encoded = encryptSecrets(values, password);
  const response = await api.configuration('runtime-stage', {
    reference: template.generation,
    encoded,
    password,
  });
  assert.equal(response.status, 200, await response.text());
  return { template, values, encoded };
}

test('Local: instalación genera archivos, arranca con su subconjunto y reutiliza la generación al reiniciar', async (t) => {
  const f = await fixture(t),
    api = await f.open();
  for (const step of ['prepare', 'dependencies', 'build', 'config']) await api.run(step);
  assert.deepEqual(
    (await api.snapshot()).steps.map((step) => step.id),
    [
      'git-clean',
      'prepare',
      'dependencies',
      'build',
      'config',
      'runtime',
      'start',
      'smoke',
      'accept',
    ],
  );
  assert.equal((await api.snapshot()).preparation.status, 'pending');
  const { template, values } = await stage(api);
  assert.deepEqual(template.names, ['local.demo.signingKey', 'local.google.clientSecret']);
  await api.run('runtime');
  assert.equal((await api.snapshot()).preparation.status, 'armed');
  const directStart = await api.post('/api/local/run', { step: 'start' });
  assert.equal(directStart.status, 409);
  assert.match((await directStart.json()).error, /switch/);
  assert.equal((await api.snapshot()).application.running, false);
  assert.equal((await api.snapshot()).steps.find((step) => step.id === 'start').completed, null);
  const yaml = await readFile(template.runtimeFile, 'utf8');
  assert.match(yaml, /\$\{secret.local.google.clientSecret\}/);
  assert.notEqual(template.secretFile, resolve(f.root, '.local/local/secrets.enc.json'));
  const runtimeConfig = loadConfig({
    rootDir: f.root,
    environment: 'dev',
    runtimeFile: template.runtimeFile,
    env: { WEB_TEMPLATE_UNIFIED_SECRETS_FILE: resolve(f.root, '.local/local/secrets.enc.json') },
  });
  assert.equal(runtimeConfig.services.secrets.file, template.secretFile);
  assert.equal(runtimeConfig.deployment.id, template.generation);
  const editor = await (await api.configuration('load')).json();
  const preview = await (
    await api.configuration('preview', {
      reference: editor.reference,
      environment: 'dev',
      drafts: '{}',
    })
  ).json();
  assert.equal(preview.value.deployment.id, template.generation);
  assert.equal(preview.value.services.secrets.file, template.secretFile);
  assert.doesNotMatch(yaml, /fixture:|infrastructure:/);
  assert.deepEqual(decryptSecrets(await readFile(template.secretFile, 'utf8'), password), values);
  assert.match((await api.run('start', {}, true, 'failed')).job.error, /Desbloquea/);
  assert.equal(
    (await api.configuration('runtime-key', { reference: template.generation, password })).status,
    200,
  );
  await api.run('start', {}, true);
  const started = await api.snapshot();
  assert.equal(started.steps.find((step) => step.id === 'start').completed.manual, true);
  assert.equal(started.steps.find((step) => step.id === 'smoke').completed, null);
  assert.equal(started.steps.find((step) => step.id === 'accept').completed, null);
  const server = await (await fetch(`http://localhost:${f.port}/fixture-secret`)).json();
  assert.equal(server.runtimeFile, template.runtimeFile);
  assert.equal(server.secretFile, template.secretFile);
  assert.equal(server.value, values['local.demo.signingKey']);
  assert.equal((await api.configuration('runtime-template')).status, 409);
  await api.run('stop', {}, true);
  assert.match((await api.run('start', {}, true, 'failed')).job.error, /Desbloquea/);
  assert.equal(
    (await api.configuration('runtime-key', { reference: template.generation, password })).status,
    200,
  );
  await api.run('start', {}, true);
  assert.equal((await api.snapshot()).runtimeGeneration.generation, template.generation);
  await api.run('stop', {}, true);
  const snapshot = JSON.stringify(await api.snapshot());
  assert.ok(!snapshot.includes(password) && !snapshot.includes(masterPassword));
  assert.ok(!JSON.stringify(f.commands).includes(password));
  const pointer = await readFile(resolve(f.root, '.local/dev/local/current-runtime.json'), 'utf8');
  assert.ok(!pointer.includes(password) && !pointer.includes(masterPassword));
  const next = await stage(api);
  assert.notEqual(next.template.generation, template.generation);
  assert.equal(await readFile(template.runtimeFile, 'utf8'), yaml);
});

test('Local: recupera la selección después de reiniciar el launcher y exige su clave y configuración vigente', async (t) => {
  const f = await fixture(t),
    api = await f.open();
  const { template } = await stage(api);
  await api.close();
  const pointerPath = resolve(f.root, '.local/dev/local/current-runtime.json');
  const pointer = await readFile(pointerPath, 'utf8');
  await writeFile(pointerPath, 'fixture-invalid-json');
  const damaged = await f.open();
  assert.match((await damaged.snapshot()).runtimeGenerationError, /Genera el runtime de nuevo/);
  await damaged.close();
  await writeFile(pointerPath, JSON.stringify({ ...JSON.parse(pointer), password }));
  const unexpected = await f.open();
  const rejected = await unexpected.snapshot();
  assert.equal(rejected.runtimeGeneration, null);
  assert.ok(!JSON.stringify(rejected).includes(password));
  await unexpected.close();
  await writeFile(pointerPath, pointer);
  const recovered = await f.open();
  const selected = (await recovered.snapshot()).runtimeGeneration;
  assert.equal(selected.generation, template.generation);
  assert.equal(selected.keyReady, false);
  assert.match(
    (await recovered.run('start', { force: 'true' }, true, 'failed')).job.error,
    /almacén unificado/,
  );
  assert.equal(
    (await recovered.configuration('runtime-key', { reference: template.generation, password }))
      .status,
    200,
  );
  await recovered.run('start', { force: 'true' }, true);
  await recovered.run('stop', {}, true);
  await writeFile(
    resolve(f.root, 'config/destinations/local.yaml'),
    f.destination.replace('PUBLIC_FIXTURE_CLIENT', 'OTHER_PUBLIC_CLIENT'),
  );
  await recovered.configuration('runtime-key', { reference: template.generation, password });
  assert.match(
    (await recovered.run('start', { force: 'true' }, true, 'failed')).job.error,
    /configuración o el contexto cambió/,
  );
  await writeFile(resolve(f.root, 'config/destinations/local.yaml'), f.destination);
  await writeFile(template.secretFile, 'fixture-tampered-envelope');
  await recovered.configuration('runtime-key', { reference: template.generation, password });
  assert.match(
    (await recovered.run('start', { force: 'true' }, true, 'failed')).job.error,
    /ficheros de la generación cambiaron/,
  );
});

test('Local: rechaza descriptores desconocidos y exige conservar el almacén unificado para arrancar', async (t) => {
  const f = await fixture(t),
    api = await f.open();
  for (const step of ['prepare', 'dependencies', 'build', 'config']) await api.run(step);
  assert.equal(
    (await api.post('/api/local/run', { step: 'private', confirmation: 'prepared' })).status,
    400,
  );
  assert.equal((await api.configuration('runtime-template', { mode: 'public' })).status, 400);
  const { template } = await stage(api);
  const pointerPath = resolve(f.root, '.local/dev/local/current-runtime.json');
  const metadata = JSON.parse(await readFile(pointerPath, 'utf8'));
  await writeFile(pointerPath, JSON.stringify({ ...metadata, publicOnly: true }));
  const oldPublic = await f.open();
  const rejected = await oldPublic.configuration('runtime-key', {
    reference: template.generation,
    password,
  });
  assert.equal(rejected.status, 409);
  assert.match((await rejected.json()).error, /descriptor del runtime local es inválido/);
  await writeFile(pointerPath, JSON.stringify(metadata));
  await api.configuration('runtime-key', { reference: template.generation, password });
  await rm(resolve(f.root, '.local/local/secrets.enc.json'));
  assert.match(
    (await api.run('start', { force: 'true' }, true, 'failed')).job.error,
    /almacén unificado no está disponible/,
  );
  assert.equal((await api.snapshot()).application.running, false);
});

test('Local: bloquea variables sin resolver y referencias incompletas antes de generar archivos', async (t) => {
  const f = await fixture(t),
    api = await f.open();
  for (const [value, expected] of [
    ['${resources.auth.clientId}', /Referencia sin resolver: resources.auth.clientId/],
    ['${secret.unfinished', /Referencia sin resolver o incompleta en services.auth.clientId/],
  ]) {
    await writeFile(
      resolve(f.root, 'config/destinations/local.yaml'),
      f.destination.replace('PUBLIC_FIXTURE_CLIENT', value),
    );
    const response = await api.configuration('runtime-template');
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, expected);
    await assert.rejects(
      readFile(resolve(f.root, '.local/dev/local/current-runtime.json')),
      (error) => error.code === 'ENOENT',
    );
  }
});

test('Local: rechaza rutas de generaciones manipuladas y enlaces antes de escribir', async (t) => {
  const f = await fixture(t);
  assert.throws(() => generationPaths(f.root, '../outside', randomUUID()), /inválida/);
  assert.throws(() => generationPaths(f.root, 'dev', '../outside'), /inválida/);
  const outside = resolve(f.root, 'fixture-outside');
  await mkdir(outside);
  await mkdir(resolve(f.root, '.local/dev/local'), { recursive: true });
  await symlink(
    outside,
    resolve(f.root, '.local/dev/local/deployments'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(
    saveLocalGeneration(
      f.root,
      {
        environment: 'dev',
        generation: randomUUID(),
        yaml: '{}\n',
        names: [],
        keyEnv: 'FIXTURE_KEY',
      },
      encryptSecrets({}, password),
      'fixture-signature',
    ),
    /enlaces/,
  );
});
