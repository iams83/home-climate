import test from 'node:test';
import { createPlanRunner, isPlanRunning } from './plan-runner.mjs';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { mkdtemp, mkdir, writeFile, readFile, symlink } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  validateTarget,
  packageManifest,
  comparePackage,
  removeExtraFiles,
  uploadPackage,
  connectOptions,
  defaultSftp,
  probeFingerprint,
} from '../utils/deploy-assistant/sftp-runtime.mjs';
import { createDinahostingController } from '../utils/deploy-assistant/dinahosting-runtime.mjs';
import { obsoleteRuntimeKeyNames } from '../utils/deploy-assistant/runtime-key-cleanup.mjs';
import {
  inventoryRemoval,
  removeInventory,
  removalRoot,
} from '../utils/deploy-assistant/sftp-removal.mjs';
import {
  configurePassenger,
  verifyProtectedPaths,
  blockDirectoryHttp,
} from '../utils/deploy-assistant/passenger-runtime.mjs';
import { createAssistantServer } from '../utils/deploy-assistant/server.mjs';
import {
  downloadSecrets,
  uploadSecrets,
  remoteSecretReference,
} from '../utils/deploy-assistant/sftp-secrets.mjs';
import { encryptSecrets, decryptSecrets } from '../apps/backend/dist/secrets.js';
import { writeConfiguration } from './config-fixture.mjs';
import {
  validateProfile,
  profileIdentity,
  sftpProfileChanges,
} from '../utils/deploy-assistant/deployment-runtime.mjs';

const revision = 'a'.repeat(40);
const fingerprint = 'SHA256:' + Buffer.alloc(32, 1).toString('base64').replace(/=$/, '');
const settings = {
  id: 'dev',
  name: 'Desarrollo',
  branch: 'dev',
  environment: 'dev',
  host: '127.0.0.1',
  port: '22',
  remoteDir: '/app/dev',
  url: 'https://fixture.example/dev',
  fingerprint,
  username: 'fixture-user',
  password: 'fixture-SFTP-password',
};
test('SFTP: compara perfiles por significado y conserva usuario/contraseña exactos tras una sola decodificación', () => {
  const original = {
    'sftp.uri': 'sftp://fixture:pass%252Fword@HOST.example:22/app/dev',
    'sftp.fingerprint': fingerprint,
    'config.privatefile': '',
  };
  const equivalent = {
    'sftp.fingerprint': fingerprint + '=',
    'sftp.uri': 'sftp://%66ixture:pass%252Fword@host.example:022/app/dev/',
  };
  assert.deepEqual(sftpProfileChanges(original, equivalent), []);
  assert.deepEqual(profileIdentity(original), profileIdentity(equivalent));
  for (const uri of [
    'sftp://Fixture:pass%252Fword@host.example:22/app/dev',
    'sftp://fixture:pass%2Fword@host.example:22/app/dev',
    'sftp://fixture:pass%252Fword@other.example:22/app/dev',
    'sftp://fixture:pass%252Fword@host.example:2222/app/dev',
    'sftp://fixture:pass%252Fword@host.example:22/app/main',
  ])
    assert.deepEqual(sftpProfileChanges(original, { ...original, 'sftp.uri': uri }), ['sftp.uri']);
  assert.deepEqual(
    sftpProfileChanges(original, { ...original, 'config.privatefile': '/private/changed.yaml' }),
    ['config.privatefile'],
  );
  assert.deepEqual(sftpProfileChanges(original, { ...original, 'sftp.fingerprint': '' }), [
    'sftp.fingerprint',
  ]);
  assert.equal(
    Object.hasOwn(
      validateProfile({ destination: 'dinahosting', ...original }),
      'config.privatefile',
    ),
    false,
  );
});
async function bundle(environment = 'dev') {
  const root = await mkdtemp(resolve(tmpdir(), 'dina-fixture-'));
  const values = {
    'start.cjs': 'fixture-entry',
    'package.json': JSON.stringify({ name: 'fixture-project' }),
    REVISION: revision,
    ENVIRONMENT: environment,
    APPLICATION: JSON.stringify({ mode: 'demo', templateApi: 2 }),
    'config/base.yaml': 'schemaVersion: 1',
    'apps/backend/dist/server.js': 'fixture-backend',
    'apps/frontend/dist/index.html': 'fixture-frontend',
    'apps/frontend/dist/assets/main.js': 'fixture-asset',
    'swagger-ui/swagger-ui.css': 'fixture-style',
  };
  for (const [path, value] of Object.entries(values)) {
    const dest = resolve(root, 'release/node', path);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, value);
  }
  await mkdir(resolve(root, 'node_modules/typescript/bin'), { recursive: true });
  await writeFile(resolve(root, 'node_modules/typescript/bin/tsc'), 'fixture');
  return { root, manifest: await packageManifest(root, { environment, revision }) };
}
function memorySftp() {
  const files = new Map(),
    modes = new Map(),
    dirs = new Set(['/', '/app', '/app/dev']),
    links = new Set(),
    writes = [],
    reads = [],
    removals = [],
    modified = new Map();
  const client = {
    async connect() {},
    async end() {},
    async exists(p) {
      return links.has(p) ? 'l' : dirs.has(p) ? 'd' : files.has(p) ? '-' : false;
    },
    async stat(p) {
      return { size: files.get(p).length, mode: modes.get(p) ?? 0o600 };
    },
    async lstat(p) {
      if (!links.has(p) && !dirs.has(p) && !files.has(p)) throw new Error('Missing fixture path');
      return {
        size: files.get(p)?.length || 0,
        modifyTime: modified.get(p) || 1000,
        mode: modes.get(p) ?? 0o600,
        uid: 1000,
        gid: 1000,
        isSymbolicLink: links.has(p),
        isDirectory: !links.has(p) && dirs.has(p),
        isFile: !links.has(p) && files.has(p),
      };
    },
    async list(p) {
      if (!dirs.has(p) || links.has(p)) throw new Error('Not a fixture directory');
      return [...new Set([...files.keys(), ...dirs, ...links])]
        .filter((path) => path.startsWith(p + '/') && !path.slice(p.length + 1).includes('/'))
        .map((path) => ({ name: path.slice(p.length + 1) }));
    },
    async rmdir(p, recursive) {
      assert.equal(recursive, false, 'Nunca se permite rmdir recursivo');
      assert.deepEqual(await client.list(p), [], 'Solo se borran carpetas vacías');
      removals.push({ path: p, type: 'directory' });
      dirs.delete(p);
    },
    async get(p, stream) {
      reads.push(p);
      stream.end(files.get(p));
      await new Promise((ok, bad) => {
        stream.once('finish', ok);
        stream.once('error', bad);
      });
    },
    async mkdir(p) {
      let path = '';
      for (const part of p.split('/').filter(Boolean)) {
        path += '/' + part;
        dirs.add(path);
      }
    },
    async put(source, dest, options) {
      writes.push(dest);
      files.set(dest, Buffer.isBuffer(source) ? Buffer.from(source) : await readFile(source));
      modes.set(dest, options?.writeStreamOptions?.mode ?? 0o644);
    },
    async chmod(path, mode) {
      modes.set(path, mode);
    },
    async rename(source, dest) {
      if (files.has(dest)) throw new Error('Destination exists');
      files.set(dest, files.get(source));
      modes.set(dest, modes.get(source));
      files.delete(source);
    },
    async posixRename(source, dest) {
      files.set(dest, files.get(source));
      modes.set(dest, modes.get(source));
      files.delete(source);
    },
    async delete(path) {
      removals.push({ path, type: links.has(path) ? 'link' : 'file' });
      files.delete(path);
      links.delete(path);
    },
  };
  return { client, files, dirs, links, writes, reads, modes, removals, modified };
}
async function settle(controller) {
  for (let i = 0; i < 500; i++) {
    const s = await controller.snapshot();
    if (s.job?.status !== 'running') return s;
    await delay(10);
  }
  throw new Error('fixture timeout');
}
async function run(controller, step, body = {}) {
  if (step === 'prepare') {
    const gate = (await controller.snapshot()).steps.find((s) => s.id === 'git-clean');
    if (gate && !gate.completed)
      await run(controller, 'git-clean', { confirmation: 'confirmed', review: gate.review });
  }
  controller.launch(step, body);
  const s = await settle(controller);
  assert.equal(s.job.status, 'passed', s.job.error);
  return s;
}
async function controllerFixture(t, extras = {}) {
  const { fixtureEnvironment = 'dev', ...controllerOptions } = extras;
  const { root, manifest } = await bundle(fixtureEnvironment),
    memory = memorySftp(),
    calls = [];
  memory.dirs.add('/app/' + fixtureEnvironment);
  const controller = createDinahostingController({
    root,
    env: {
      PATH: process.env.PATH,
      WEB_TEMPLATE_SECRETS_KEY: 'fixture-private-key',
      WEB_TEMPLATE_PRIVATE_CONFIG: 'fixture-private-path',
    },
    checkout: async () => ({ branch: fixtureEnvironment, revision, sha: revision, dirty: false }),
    runner: async (file, args, options) => {
      calls.push({ file, args, env: options.env });
    },
    sftpFactory: async () => memory.client,
    configReader: async () => ({
      project: 'fixture-project',
      environment: fixtureEnvironment,
      providers: { database: 'mysql' },
      requiredSecrets: ['mysql.connection'],
    }),
    smokeCheck: async () => {},
    ...controllerOptions,
  });
  t.after(() => controller.close());
  controller.configure({
    ...settings,
    id: fixtureEnvironment,
    branch: fixtureEnvironment,
    environment: fixtureEnvironment,
    remoteDir: '/app/' + fixtureEnvironment,
    url: 'https://fixture.example/' + fixtureEnvironment,
  });
  await controller.snapshot();
  return { controller, memory, root, manifest, calls };
}

async function uninstallInventory(controller) {
  controller.select({ process: 'uninstall' });
  await run(controller, 'prepare');
  await run(controller, 'retire', { confirmation: 'confirmed' });
  await run(controller, 'connect');
  await run(controller, 'block-http');
  return run(controller, 'inventory');
}

test('Dinahosting: informa las huellas rechazadas sin aceptar cambios ni revelar errores internos', async (t) => {
  const expectedKey = Buffer.from('fixture-expected-host-key'),
    receivedKey = Buffer.from('fixture-received-host-key'),
    hash = (key) => 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=$/, ''),
    expected = hash(expectedKey),
    received = hash(receivedKey);
  for (const kind of ['mismatch', 'authentication', 'network']) {
    await t.test(kind, async (t) => {
      const { controller, memory } = await controllerFixture(t);
      controller.configure({ ...settings, fingerprint: expected });
      controller.select({ process: 'uninstall' });
      await run(controller, 'prepare');
      await run(controller, 'retire', { confirmation: 'confirmed' });
      let ended = false,
        operations = 0;
      memory.client.connect = async (options) => {
        if (kind !== 'network')
          assert.equal(
            options.hostVerifier(kind === 'mismatch' ? receivedKey : expectedKey),
            kind !== 'mismatch',
          );
        throw new Error(`fixture-private-error ${settings.password}`);
      };
      memory.client.end = async () => {
        ended = true;
      };
      memory.client.exists = async () => {
        operations++;
        return 'd';
      };
      controller.launch('connect');
      const state = await settle(controller);
      assert.equal(state.job.status, 'failed');
      if (kind === 'mismatch') {
        assert.ok(state.job.error.includes(`Esperada: ${expected}`));
        assert.ok(state.job.error.includes(`Recibida: ${received}`));
        assert.match(state.job.error, /rechazado la conexión antes de autenticar/);
        assert.match(state.job.error, /Verifica la nueva huella con Dinahosting/);
      } else {
        assert.match(state.job.error, /^La operación SFTP falló\./);
        assert.doesNotMatch(state.job.error, /Esperada:|Recibida:/);
      }
      assert.match(state.job.error, /Mantén el sitio detenido/);
      assert.equal(state.targets[0].fingerprint, expected);
      assert.equal(state.steps.find((step) => step.id === 'connect').completed, null);
      assert.equal(state.history.at(-1).error, state.job.error);
      assert.ok(state.terminal.entries.some((entry) => entry.text.includes(state.job.error)));
      assert.doesNotMatch(JSON.stringify(state), /fixture-private-error|fixture-SFTP-password/);
      assert.equal(ended, true);
      assert.equal(operations, 0);
      assert.deepEqual(memory.writes, []);
      assert.deepEqual(memory.removals, []);
    });
  }
});

test('Desinstalación: bloquea toda la carpeta antes de enumerar y rechaza borrar si el bloqueo cambia o se omite', async (t) => {
  const { controller, memory } = await controllerFixture(t);
  memory.files.set('/app/dev/.htaccess', Buffer.from('Require all granted\nSetEnv OLD value\n'));
  const inventory = await uninstallInventory(controller);
  const text = memory.files.get('/app/dev/.htaccess').toString();
  assert.match(text, /Require all denied/);
  assert.match(text, /RewriteRule \^ - \[F,END\]/);
  assert.doesNotMatch(text, /OLD|granted/);
  assert.equal(memory.modes.get('/app/dev/.htaccess'), 0o644);
  const ids = inventory.steps.map((entry) => entry.id);
  assert.ok(ids.indexOf('block-http') < ids.indexOf('inventory'));
  memory.files.set('/app/dev/.htaccess', Buffer.from('Require all granted\n'));
  controller.launch('remove', { plan: inventory.removal.id, confirmation: 'confirmed' });
  const failed = await settle(controller);
  assert.equal(failed.job.status, 'failed');
  assert.match(failed.job.error, /bloqueo HTTP/);
  assert.deepEqual(memory.removals, []);
  controller.select({ process: 'uninstall' });
  for (const id of (await controller.snapshot()).steps.map((entry) => entry.id)) {
    if (id === 'remove') break;
    await controller.skip(id);
  }
  controller.launch('remove', { plan: 'missing', confirmation: 'confirmed' });
  assert.equal((await settle(controller)).job.status, 'failed');
  assert.deepEqual(memory.removals, []);
});

test('Bloqueo HTTP: fallo de reemplazo atómico conserva el original y no habilita el borrado', async () => {
  const memory = memorySftp();
  memory.files.set('/app/dev/.htaccess', Buffer.from('original\n'));
  memory.client.posixRename = async () => {
    throw Error('fixture-private-message');
  };
  await assert.rejects(blockDirectoryHttp(memory.client, settings), /atómicamente/);
  assert.equal(memory.files.get('/app/dev/.htaccess').toString(), 'original\n');
  assert.ok(![...memory.files.keys()].some((path) => path.includes('.htaccess.runtime-')));
});

async function publishedUpdate(t) {
  const f = await controllerFixture(t, { branchManaged: true });
  f.controller.select({ process: 'update' });
  const generation = 'New12345',
    directory = '/app/dev/.local/runtime/' + generation;
  f.controller.stageRuntime({
    generation,
    environment: 'dev',
    destination: 'dinahosting',
    runtimeFile: directory + '/runtime.yaml',
    serverRuntimeFile: '/server/dev/.local/runtime/' + generation + '/runtime.yaml',
    secretFile: directory + '/secrets.enc.json',
    keyEnv: 'FIXTURE_KEY',
    yaml: 'configuration:\n  demo:\n    signingSecret: ${secret.demo.signingKey}\n',
    encoded: encryptSecrets({ 'demo.signingKey': 'fixture-value' }, 'fixture-generation-key-16'),
  });
  for (const step of ['prepare', 'build', 'config', 'runtime', 'connect', 'compare', 'maintenance'])
    await run(f.controller, step, { confirmation: 'confirmed' });
  const comparison = (await f.controller.snapshot()).comparison;
  await run(f.controller, 'upload', { confirmation: 'confirmed', plan: comparison.id });
  await run(f.controller, 'passenger', { generation, password: 'fixture-generation-key-16' });
  for (const step of ['restart', 'smoke', 'accept'])
    await run(f.controller, step, { confirmation: 'confirmed' });
  return { ...f, generation, directory };
}

test('Actualizar: limpieza final conserva la generación publicada y elimina carpetas cortas y UUID sin leer secretos', async (t) => {
  const f = await publishedUpdate(t);
  const base = '/app/dev/.local/runtime';
  for (const name of ['Old12345', '6c38a2ee-f0b0-4ea0-b6d9-662aefb77700']) {
    await f.memory.client.mkdir(base + '/' + name);
    f.memory.files.set(base + '/' + name + '/secrets.enc.json', Buffer.from('fixture-never-read'));
  }
  f.memory.files.set('/app/dev/.local/keep.txt', Buffer.from('keep'));
  f.memory.links.add(base + '/outside-link');
  f.memory.reads.length = 0;
  const state = await run(f.controller, 'prune-runtime');
  assert.equal(state.steps.at(-1).id, 'prune-runtime');
  assert.equal(state.runtimeCleanup.removed.length, 2);
  assert.deepEqual(obsoleteRuntimeKeyNames(state).sort(), [
    'launcher.runtime.dinahosting.dev.6c38a2ee-f0b0-4ea0-b6d9-662aefb77700.password',
    'launcher.runtime.dinahosting.dev.Old12345.password',
  ]);
  assert.deepEqual(state.runtimeCleanup.remaining, []);
  assert.ok(f.memory.files.has(f.directory + '/passenger-key.json'));
  assert.ok(f.memory.files.has(f.directory + '/runtime.yaml'));
  assert.ok(f.memory.files.has(f.directory + '/secrets.enc.json'));
  assert.ok(f.memory.files.has('/app/dev/.local/keep.txt'));
  assert.ok(f.memory.links.has(base + '/outside-link'));
  assert.ok(f.memory.reads.every((path) => path === '/app/dev/.htaccess'));
  assert.doesNotMatch(JSON.stringify(state), /fixture-never-read|fixture-generation-key-16/);
});

test('Actualizar: limpieza no actúa con aceptación omitida ni selección Passenger distinta y muestra fallos parciales', async (t) => {
  const f = await publishedUpdate(t);
  const base = '/app/dev/.local/runtime';
  for (const name of ['Fail1234', 'Good1234']) {
    await f.memory.client.mkdir(base + '/' + name);
    f.memory.files.set(base + '/' + name + '/secrets.enc.json', Buffer.from('fixture'));
  }
  await f.controller.skip('accept');
  f.controller.launch('prune-runtime');
  assert.equal((await settle(f.controller)).job.status, 'failed');
  assert.ok(f.memory.files.has(base + '/Good1234/secrets.enc.json'));
  await run(f.controller, 'accept', { confirmation: 'confirmed' });
  const htaccess = f.memory.files.get('/app/dev/.htaccess');
  f.memory.files.set('/app/dev/.htaccess', Buffer.from('Require all denied\n'));
  f.controller.launch('prune-runtime');
  assert.equal((await settle(f.controller)).job.status, 'failed');
  f.memory.files.set('/app/dev/.htaccess', htaccess);
  const remove = f.memory.client.delete;
  f.memory.client.delete = async (path) => {
    if (path.includes('/Fail1234/'))
      throw Object.assign(Error('fixture-private-error'), { code: 3 });
    return remove(path);
  };
  f.controller.launch('prune-runtime');
  const state = await settle(f.controller);
  assert.equal(state.job.status, 'failed');
  assert.deepEqual(
    state.runtimeCleanup.remaining.map((entry) => entry.path),
    ['Fail1234'],
  );
  assert.ok(!f.memory.dirs.has(base + '/Good1234'));
  assert.deepEqual(obsoleteRuntimeKeyNames(state), [
    'launcher.runtime.dinahosting.dev.Good1234.password',
  ]);
  assert.ok(f.memory.files.has(f.directory + '/runtime.yaml'));
  assert.doesNotMatch(JSON.stringify(state), /fixture-private-error/);
  f.memory.client.delete = remove;
  const list = f.memory.client.list;
  f.memory.client.list = async (path) => {
    if (path === base && !f.memory.dirs.has(base + '/Fail1234'))
      throw new Error('fixture-final-list');
    return list(path);
  };
  f.controller.launch('prune-runtime');
  const unverified = await settle(f.controller);
  assert.equal(unverified.job.status, 'failed');
  assert.equal(unverified.runtimeCleanup.verified, false);
  assert.deepEqual(obsoleteRuntimeKeyNames(unverified), []);
  f.memory.client.list = list;
  const retried = await run(f.controller, 'prune-runtime');
  assert.deepEqual(obsoleteRuntimeKeyNames(retried).sort(), [
    'launcher.runtime.dinahosting.dev.Fail1234.password',
    'launcher.runtime.dinahosting.dev.Good1234.password',
  ]);
});

test('Dinahosting: Git limpio abre instalación y actualización sin confirmar; test y retirada no cambian', async (t) => {
  const { controller, calls } = await controllerFixture(t);
  for (const process of ['install', 'update']) {
    controller.select({ process });
    const gate = (await controller.snapshot()).steps[0];
    assert.equal(gate.id, 'git-clean');
    assert.equal(gate.manual, false);
    assert.throws(() => controller.launch('prepare'), /pasos anteriores/);
    await run(controller, 'git-clean');
    await run(controller, 'prepare');
  }
  for (const process of ['test', 'uninstall']) {
    controller.select({ process });
    assert.equal((await controller.snapshot()).steps[0].id, 'prepare');
  }
  assert.equal(calls.length, 0);
});

test('Dinahosting: Git con cambios exige confirmar el estado vigente y no permite eludirlo con Saltar paso', async (t) => {
  let fingerprint = 'first';
  const { controller, calls } = await controllerFixture(t, {
    checkout: async () => ({ branch: 'dev', sha: revision, revision, dirty: true, fingerprint }),
  });
  const gate = (await controller.snapshot()).steps[0];
  controller.launch('git-clean');
  assert.match((await settle(controller)).job.error, /podría no ser trazable/);
  await assert.rejects(controller.skip('git-clean'), /podría no ser trazable/);
  fingerprint = 'changed';
  await assert.rejects(
    controller.skip('git-clean', { confirmation: 'confirmed', review: gate.review }),
    /podría no ser trazable/,
  );
  const next = (await controller.snapshot()).steps[0];
  await run(controller, 'git-clean', { confirmation: 'confirmed', review: next.review });
  assert.equal((await controller.snapshot()).steps[0].completed.confirmation, 'confirmed');
  await controller.skip('git-clean', { confirmation: 'confirmed', review: next.review });
  assert.equal((await controller.snapshot()).steps[0].completed.manual, true);
  assert.equal(calls.length, 0);
});

test('Dinahosting: otra edición dirty retira el paquete y rechaza la huella del build anterior', async (t) => {
  let fingerprint = '1'.repeat(64);
  const { root, controller, memory } = await controllerFixture(t, {
    checkout: async () => ({ branch: 'dev', revision, sha: revision, dirty: true, fingerprint }),
  });
  await mkdir(resolve(root, '.generated'));
  await writeFile(resolve(root, '.generated/SOURCE_FINGERPRINT'), fingerprint);
  for (const step of ['prepare', 'dependencies', 'build', 'config']) await run(controller, step);
  assert.ok((await controller.snapshot()).built);
  fingerprint = '2'.repeat(64);
  const changed = await controller.snapshot();
  assert.equal(changed.built, null);
  assert.equal(changed.comparison, null);
  assert.ok(changed.steps.every((step) => !step.completed));
  assert.throws(() => controller.launch('upload'), /pasos anteriores/);
  for (const step of ['prepare', 'dependencies']) await run(controller, step);
  controller.launch('build');
  const failed = await settle(controller);
  assert.equal(failed.job.status, 'failed');
  assert.match(failed.job.error, /fuentes no corresponden/);
  assert.equal(memory.writes.length, 0);
  await writeFile(resolve(root, '.generated/SOURCE_FINGERPRINT'), fingerprint);
  await run(controller, 'build');
  assert.ok((await controller.snapshot()).built);
});

test('Dinahosting: Saltar paso recorre todos los planes sin build, SFTP ni acreditación de recursos', async (t) => {
  const { controller, memory, calls } = await controllerFixture(t, { branchManaged: true });
  for (const process of ['install', 'update', 'test', 'uninstall']) {
    controller.select({ process });
    for (const id of (await controller.snapshot()).steps.map((step) => step.id)) {
      await controller.skip(id);
      const state = await controller.snapshot();
      assert.equal(state.steps.find((step) => step.id === id).completed.skipped, true);
      assert.equal(state.job.status, 'skipped');
      assert.equal(state.history.at(-1).status, 'skipped');
      assert.equal(state.built, null);
      assert.equal(state.runtimeGeneration, null);
    }
  }
  assert.equal(calls.length, 0);
  assert.ok(
    memory.reads.every((path) => /\/\.htaccess(?:\.runtime-.*)?$/.test(path)),
    'No se leen sobres ni claves',
  );
  assert.deepEqual(memory.writes, []);
  assert.deepEqual(memory.removals, []);
  assert.match(
    (await controller.snapshot()).steps.find((step) => step.id === 'cleanup').description,
    /borrado SFTP se ha omitido/,
  );
  await assert.rejects(controller.skip('probe'), /Paso desconocido/);
  controller.launch('prepare');
  const repeated = await settle(controller);
  assert.equal(repeated.steps[0].completed.skipped, undefined);
  assert.equal(repeated.steps[1].completed, null);
});

test('Dinahosting: omitir el borrado fallido permite pasar a retirada manual sin eliminar los restos', async (t) => {
  const { controller, memory } = await controllerFixture(t);
  memory.files.set('/app/dev/keep.txt', Buffer.from('fixture'));
  const inventory = await uninstallInventory(controller);
  controller.launch('remove', { confirmation: 'confirmed', plan: 'wrong' });
  assert.equal((await settle(controller)).job.status, 'failed');
  await controller.skip('remove');
  const state = await controller.snapshot();
  assert.equal(state.job.status, 'skipped');
  assert.equal(state.removal.usable, false);
  assert.equal(state.steps.find((step) => step.id === 'remove').completed.skipped, true);
  assert.deepEqual(memory.removals, []);
  assert.equal(memory.files.get('/app/dev/keep.txt').toString(), 'fixture');
  await run(controller, 'cleanup', { confirmation: 'confirmed' });
  await run(controller, 'inventory');
  const repeated = await controller.snapshot();
  assert.notEqual(repeated.removal.id, inventory.removal.id);
  assert.equal(repeated.steps.find((step) => step.id === 'remove').completed, null);
});

for (const environment of ['dev', 'main'])
  test(`Desinstalación ${environment}: inventario completo sin leer secretos, confirmación y borrado secuencial dentro de la carpeta`, async (t) => {
    let invalidated = 0;
    const { controller, memory, calls } = await controllerFixture(t, {
      fixtureEnvironment: environment,
      branchManaged: true,
      onRemoval: () => invalidated++,
      manifestReader: () => {
        throw Error('No necesita un paquete');
      },
      configReader: () => {
        throw Error('No necesita validar el runtime');
      },
    });
    const root = `/app/${environment}`;
    await memory.client.mkdir(root + '/.local/runtime/old');
    await memory.client.mkdir(root + '/empty');
    memory.files.set(
      root + '/.local/runtime/old/secrets.enc.json',
      Buffer.from('fictional-private-never-read'),
    );
    memory.files.set(root + '/start.cjs', Buffer.from('fixture-code'));
    memory.files.set(root + '/.htaccess', Buffer.from('Require all denied'));
    memory.files.set('/app/other/untouched.txt', Buffer.from('keep sibling'));
    memory.links.add(root + '/outside-link');
    controller.configurationPending();
    const inventory = await uninstallInventory(controller);
    assert.equal(inventory.built, null);
    assert.equal(calls.length, 0);
    assert.ok(
      inventory.removal.entries.some(
        (entry) => entry.path === '.local/runtime/old/secrets.enc.json',
      ),
    );
    assert.ok(inventory.removal.entries.some((entry) => entry.type === 'link'));
    assert.doesNotMatch(JSON.stringify(inventory), /fictional-private-never-read/);
    assert.ok(
      memory.reads.every((path) => /\/\.htaccess(?:\.runtime-.*)?$/.test(path)),
      'No se leen sobres ni claves',
    );
    assert.deepEqual(memory.removals, []);
    controller.launch('remove', { plan: inventory.removal.id });
    assert.match((await settle(controller)).job.error, /confirma/);
    assert.deepEqual(memory.removals, []);
    controller.launch('remove', { plan: 'old-plan', confirmation: 'confirmed' });
    assert.equal((await settle(controller)).job.status, 'failed');
    const done = await run(controller, 'remove', {
      plan: inventory.removal.id,
      confirmation: 'confirmed',
    });
    assert.deepEqual(
      memory.removals.map((entry) => entry.path),
      inventory.removal.entries.map((entry) => root + '/' + entry.path),
    );
    assert.ok(done.removal.entries.every((entry) => entry.deleted));
    assert.equal(memory.removals.at(-1).path, root + '/.htaccess');
    assert.ok(memory.dirs.has(root), 'La carpeta raíz se conserva');
    assert.equal(memory.files.get('/app/other/untouched.txt').toString(), 'keep sibling');
    assert.ok(
      memory.reads.every((path) => /\/\.htaccess(?:\.runtime-.*)?$/.test(path)),
      'No se leen sobres ni claves',
    );
    assert.equal(invalidated, 1);
    assert.match(
      done.steps.find((step) => step.id === 'cleanup').description,
      /base de datos.*usuario SQL.*OAuth/,
    );
    await run(controller, 'cleanup', { confirmation: 'confirmed' });
  });

test('Desinstalación: los cambios de metadatos invalidan la confirmación sin borrar y exigen enumerar de nuevo', async (t) => {
  const { controller, memory } = await controllerFixture(t);
  memory.files.set('/app/dev/data.txt', Buffer.from('before'));
  const first = await uninstallInventory(controller);
  memory.files.set('/app/dev/data.txt', Buffer.from('after!'));
  memory.modified.set('/app/dev/data.txt', 2000);
  controller.launch('remove', { plan: first.removal.id, confirmation: 'confirmed' });
  let state = await settle(controller);
  assert.match(state.job.error, /cambió desde el inventario/);
  assert.equal(state.removal.usable, false);
  assert.deepEqual(memory.removals, []);
  controller.launch('remove', { plan: first.removal.id, confirmation: 'confirmed' });
  assert.match((await settle(controller)).job.error, /Enumera/);
  state = await run(controller, 'inventory');
  assert.notEqual(state.removal.id, first.removal.id);
  await run(controller, 'remove', { plan: state.removal.id, confirmation: 'confirmed' });
});

test('Desinstalación: fallo de un fichero continúa con los demás y enumera los restos al terminar', async (t) => {
  const { controller, memory } = await controllerFixture(t);
  for (const file of ['a.txt', 'b.txt', 'c.txt'])
    memory.files.set('/app/dev/' + file, Buffer.from(file));
  const first = await uninstallInventory(controller);
  const remove = memory.client.delete;
  memory.client.delete = async (path) => {
    if (path.endsWith('/b.txt')) throw Error('fixture-sensitive-failure');
    return remove(path);
  };
  controller.launch('remove', { plan: first.removal.id, confirmation: 'confirmed' });
  const failed = await settle(controller);
  assert.equal(failed.job.status, 'failed');
  assert.equal(failed.progress.done, 4);
  assert.equal(failed.progress.deleted, 2);
  assert.equal(failed.progress.failed, 2);
  assert.equal(failed.removal.entries[0].deleted, true);
  assert.equal(memory.removals.length, 2);
  assert.ok(!memory.files.has('/app/dev/c.txt'));
  assert.equal(failed.removal.remainingVerified, true);
  assert.deepEqual(
    failed.removal.remaining.map((entry) => entry.path),
    ['b.txt', '.htaccess'],
  );
  assert.match(failed.removal.remaining[0].error, /SFTP_ERROR/);
  assert.match(failed.logs.map((entry) => entry.text).join('\n'), /Pendiente de borrar: b.txt/);
  assert.match(failed.job.error, /Quedan 2 entradas/);
  assert.doesNotMatch(JSON.stringify(failed), /fixture-sensitive-failure/);
  memory.client.delete = remove;
  const second = await run(controller, 'inventory');
  assert.deepEqual(
    second.removal.entries.map((entry) => entry.path),
    ['b.txt', '.htaccess'],
  );
  await run(controller, 'remove', { plan: second.removal.id, confirmation: 'confirmed' });
});

test('Desinstalación: diagnóstico identifica ruta y códigos SFTP permitidos sin publicar mensajes privados', async () => {
  for (const [code, expected] of [
    [3, 'SFTP_PERMISSION_DENIED'],
    ['3', 'SFTP_PERMISSION_DENIED'],
    [4, 'SFTP_FAILURE'],
    ['ECONNRESET', 'ECONNRESET'],
    ['fixture-sensitive-code', 'SFTP_ERROR'],
  ]) {
    const memory = memorySftp();
    await memory.client.mkdir('/app/dev/tmp');
    memory.files.set('/app/dev/tmp/restart.txt', Buffer.alloc(0));
    const reviewed = await inventoryRemoval(memory.client, '/app/dev');
    memory.client.delete = async () => {
      throw Object.assign(Error('fixture-sensitive-message'), { code });
    };
    await assert.rejects(removeInventory(memory.client, '/app/dev', reviewed), (error) => {
      assert.ok(error.message.includes('tmp/restart.txt'));
      assert.ok(error.message.includes(expected));
      assert.doesNotMatch(error.message, /fixture-sensitive/);
      if (expected === 'SFTP_PERMISSION_DENIED') assert.match(error.message, /carpeta padre/);
      return true;
    });
    assert.deepEqual(memory.removals, []);
  }
});

test('Desinstalación: varios fallos no impiden otros borrados y conservan las protecciones de los restos', async (t) => {
  const { controller, memory } = await controllerFixture(t);
  await memory.client.mkdir('/app/dev/.local');
  await memory.client.mkdir('/app/dev/locked-dir');
  for (const path of [
    'a-denied.txt',
    '.local/private.txt',
    '.local/.htaccess',
    '.htaccess',
    'z-good.txt',
  ])
    memory.files.set('/app/dev/' + path, Buffer.from('fixture'));
  const inventory = await uninstallInventory(controller);
  const remove = memory.client.delete;
  memory.client.delete = async (path) => {
    if (path.endsWith('/a-denied.txt') || path.endsWith('/private.txt'))
      throw Object.assign(Error('fixture-sensitive-server-message'), { code: 3 });
    return remove(path);
  };
  memory.client.rmdir = async () => {
    throw Object.assign(Error('fixture-sensitive-rmdir'), { code: 4 });
  };
  controller.launch('remove', { plan: inventory.removal.id, confirmation: 'confirmed' });
  const result = await settle(controller);
  assert.equal(result.job.status, 'failed');
  assert.equal(result.progress.done, inventory.removal.entries.length);
  assert.equal(result.progress.deleted, 1);
  assert.ok(!memory.files.has('/app/dev/z-good.txt'));
  assert.deepEqual(
    result.removal.remaining.map((entry) => entry.path),
    ['.local/private.txt', '.local/.htaccess', '.local', 'a-denied.txt', 'locked-dir', '.htaccess'],
  );
  assert.ok(memory.files.has('/app/dev/.htaccess'));
  assert.ok(memory.files.has('/app/dev/.local/.htaccess'));
  assert.ok(result.removal.remaining.every((entry) => entry.error));
  assert.match(
    result.removal.remaining.find((entry) => entry.path === 'locked-dir').error,
    /SFTP_FAILURE/,
  );
  assert.match(
    result.removal.remaining.find((entry) => entry.path === '.htaccess').error,
    /protección/,
  );
  assert.doesNotMatch(JSON.stringify(result), /fixture-sensitive/);
  assert.ok(
    memory.reads.every((path) => /\/\.htaccess(?:\.runtime-.*)?$/.test(path)),
    'No se leen sobres ni claves',
  );
  assert.equal(result.steps.find((step) => step.id === 'remove').completed, null);
  const { ui } = await dinahostingUI(result);
  const html = ui.renderDinahosting('process');
  assert.match(html, /Pendientes de borrar: 6/);
  assert.match(html, /SFTP_PERMISSION_DENIED/);
  assert.match(html, /locked-dir/);
});

test('Desinstalación: si falla la consulta final muestra pendientes sin confirmar y no acredita carpeta vacía', async (t) => {
  const { controller, memory } = await controllerFixture(t);
  memory.files.set('/app/dev/a.txt', Buffer.from('fixture'));
  const inventory = await uninstallInventory(controller);
  memory.client.delete = async () => {
    memory.client.list = async () => {
      throw Object.assign(Error('fixture-sensitive-connection'), { code: 7 });
    };
    throw Object.assign(Error('fixture-sensitive-delete'), { code: 3 });
  };
  controller.launch('remove', { plan: inventory.removal.id, confirmation: 'confirmed' });
  const result = await settle(controller);
  assert.equal(result.job.status, 'failed');
  assert.equal(result.removal.remainingVerified, false);
  assert.deepEqual(
    result.removal.remaining.map((entry) => entry.path),
    ['a.txt', '.htaccess'],
  );
  assert.match(result.job.error, /No se pudo verificar/);
  assert.doesNotMatch(JSON.stringify(result), /fixture-sensitive/);
  const { ui } = await dinahostingUI(result);
  assert.match(ui.renderDinahosting('process'), /No se pudo verificar el inventario final/);
});

test('Desinstalación: el resumen final incluye archivos nuevos y no los borra sin confirmar', async (t) => {
  const { controller, memory } = await controllerFixture(t);
  memory.files.set('/app/dev/a.txt', Buffer.from('fixture'));
  const inventory = await uninstallInventory(controller);
  const remove = memory.client.delete;
  memory.client.delete = async (path) => {
    await remove(path);
    memory.files.set('/app/dev/new.txt', Buffer.from('fixture-new'));
  };
  controller.launch('remove', { plan: inventory.removal.id, confirmation: 'confirmed' });
  const result = await settle(controller);
  assert.equal(result.job.status, 'failed');
  assert.equal(result.removal.remainingVerified, true);
  assert.deepEqual(
    result.removal.remaining.map((entry) => entry.path),
    ['new.txt', '.htaccess'],
  );
  assert.ok(memory.files.has('/app/dev/new.txt'));
  assert.equal(result.removal.entries[0].deleted, true);
});

test('Desinstalación: una respuesta de borrado ambigua se resuelve con el inventario final', async (t) => {
  const { controller, memory } = await controllerFixture(t);
  memory.files.set('/app/dev/a.txt', Buffer.from('fixture'));
  const inventory = await uninstallInventory(controller);
  const remove = memory.client.delete;
  memory.client.delete = async (path) => {
    await remove(path);
    throw Object.assign(Error('fixture-sensitive-reply'), { code: 4 });
  };
  const result = await run(controller, 'remove', {
    plan: inventory.removal.id,
    confirmation: 'confirmed',
  });
  assert.equal(result.removal.remainingVerified, true);
  assert.deepEqual(result.removal.remaining, []);
  assert.equal(result.removal.entries[0].deleted, true);
  assert.equal(result.progress.deleted, 2);
  assert.equal(result.progress.failed, 0);
  assert.doesNotMatch(JSON.stringify(result), /fixture-sensitive/);
});

test('Desinstalación: rechaza raíces genéricas, solapamiento, enlaces en ancestros y nombres que salen del destino', async (t) => {
  assert.equal(
    removalRoot('/web-template'),
    '/web-template',
    'Admite una carpeta propia bajo un chroot',
  );
  for (const path of [
    '/',
    '/home',
    '/tmp',
    '/home/user',
    '/home/user/www',
    '/var/www',
    '/srv/app',
    '/app/dev/../main',
    '/app/dev/',
  ])
    assert.throws(() => removalRoot(path), /carpeta SFTP específica/);
  const { controller, memory } = await controllerFixture(t);
  controller.configure({ ...settings, id: 'other', remoteDir: '/app/dev/other' });
  controller.select({ id: 'dev', process: 'uninstall' });
  await run(controller, 'prepare');
  await run(controller, 'retire', { confirmation: 'confirmed' });
  controller.launch('connect');
  assert.match((await settle(controller)).job.error, /solapa/);
  assert.deepEqual(memory.removals, []);
  for (const link of ['/app', '/app/dev']) {
    memory.links.add(link);
    await assert.rejects(inventoryRemoval(memory.client, '/app/dev'), /enlace/);
    memory.links.delete(link);
  }
  for (const name of ['../main', '/app/main', '.', '..', 'bad\\name', 'bad\nname']) {
    const list = memory.client.list;
    memory.client.list = async () => [{ name }];
    await assert.rejects(inventoryRemoval(memory.client, '/app/dev'), /nombre remoto/);
    memory.client.list = list;
  }
  assert.ok(
    memory.reads.every((path) => /\/\.htaccess(?:\.runtime-.*)?$/.test(path)),
    'No se leen sobres ni claves',
  );
});

test('Desinstalación: cambios durante el borrado no siguen enlaces ni borran entradas añadidas sin confirmar', async () => {
  for (const change of ['link', 'new-file']) {
    const memory = memorySftp();
    await memory.client.mkdir('/app/dev/data');
    memory.files.set('/app/dev/a.txt', Buffer.from('fixture'));
    memory.files.set('/app/dev/data/b.txt', Buffer.from('fixture'));
    const reviewed = await inventoryRemoval(memory.client, '/app/dev');
    const remove = memory.client.delete;
    memory.client.delete = async (path) => {
      await remove(path);
      if (path.endsWith('/a.txt')) {
        if (change === 'link') memory.links.add('/app/dev/data');
        else memory.files.set('/app/dev/data/new.txt', Buffer.from('keep new file'));
      }
    };
    await assert.rejects(
      removeInventory(memory.client, '/app/dev', reviewed),
      /enlace|contenido nuevo/,
    );
    assert.equal(
      memory.removals.some((entry) => entry.path.endsWith('/new.txt')),
      false,
    );
    if (change === 'link')
      assert.equal(
        memory.removals.some((entry) => entry.path.endsWith('/b.txt')),
        false,
      );
    assert.ok(
      memory.reads.every((path) => /\/\.htaccess(?:\.runtime-.*)?$/.test(path)),
      'No se leen sobres ni claves',
    );
  }
});

test('Desinstalación: inventario antiguo no sirve después de cambiar de proceso y una carpeta vacía no requiere build', async (t) => {
  const { controller, memory } = await controllerFixture(t);
  const first = await uninstallInventory(controller);
  assert.deepEqual(
    first.removal.entries.map((entry) => entry.path),
    ['.htaccess'],
  );
  controller.select({ process: 'update' });
  assert.equal((await controller.snapshot()).removal, null);
  const second = await uninstallInventory(controller);
  controller.launch('remove', { plan: first.removal.id, confirmation: 'confirmed' });
  assert.equal((await settle(controller)).job.status, 'failed');
  await run(controller, 'remove', { plan: second.removal.id, confirmation: 'confirmed' });
  assert.deepEqual(
    memory.removals.map((entry) => entry.path),
    ['/app/dev/.htaccess'],
  );
});

test('Desinstalación HTTP: Origin/CSRF, confirmación del inventario y rechazo de rutas o listas suministradas por el cliente', async (t) => {
  const { controller, memory, root } = await controllerFixture(t);
  memory.files.set('/app/dev/fixture.txt', Buffer.from('fixture'));
  const inventory = await uninstallInventory(controller);
  const assistant = createAssistantServer({
    root,
    remoteController: controller,
    controller: { activity: () => ({}), close: async () => {} },
    gitManager: { state: async () => ({ branch: 'dev', environment: 'dev' }), idle() {} },
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const state = await (await fetch(origin + '/api/dinahosting/state')).json();
  const post = (body, token = state.csrf, requestOrigin = origin) =>
    fetch(origin + '/api/dinahosting/run', {
      method: 'POST',
      headers: { Origin: requestOrigin, 'Content-Type': 'application/json', 'X-CSRF-Token': token },
      body: JSON.stringify({
        step: 'remove',
        plan: inventory.removal.id,
        confirmation: 'confirmed',
        ...body,
      }),
    });
  assert.equal((await post({}, 'wrong')).status, 403);
  assert.equal((await post({}, state.csrf, 'https://other.example')).status, 403);
  for (const extra of [{ root: '/app/other' }, { entries: [] }, { recursive: true }])
    assert.equal((await post(extra)).status, 400);
  assert.deepEqual(memory.removals, []);
  assert.equal((await post({ plan: 'stale' })).status, 202);
  assert.equal((await settle(controller)).job.status, 'failed');
  assert.deepEqual(memory.removals, []);
  assert.equal((await post({})).status, 202);
  assert.equal((await settle(controller)).job.status, 'passed');
  assert.deepEqual(
    memory.removals.map((entry) => entry.path),
    ['/app/dev/fixture.txt', '/app/dev/.htaccess'],
  );
});

for (const environment of ['dev', 'main'])
  test(`Dinahosting ${environment}: publica una generación privada y conserva la anterior; verifica vigencia antes de subir y activar`, async (t) => {
    let valid = true,
      checked = 0;
    const { controller, memory } = await controllerFixture(t, {
      fixtureEnvironment: environment,
      branchManaged: true,
      verifyRuntime: async () => {
        checked++;
        if (!valid) throw Error('fixture configuración cambió');
      },
    });
    const directory = `/app/${environment}/.local/runtime/fixture-new`;
    const previousRuntime = `/app/${environment}/.local/runtime/fixture-old/runtime.yaml`;
    const encoded = encryptSecrets(
      { 'demo.signingKey': 'fixture-private-generation' },
      'fixture-generation-key-16',
    );
    memory.files.set(previousRuntime, Buffer.from('fixture-old-runtime'));
    controller.stageRuntime({
      generation: 'fixture-new',
      environment,
      destination: 'dinahosting',
      runtimeFile: directory + '/runtime.yaml',
      serverRuntimeFile: `/server/${environment}/.local/runtime/fixture-new/runtime.yaml`,
      secretFile: directory + '/secrets.enc.json',
      keyEnv: 'FIXTURE_KEY',
      yaml: 'configuration:\n  demo:\n    signingSecret: ${secret.demo.signingKey}\n',
      encoded,
    });
    for (const step of [
      'prepare',
      'dependencies',
      'build',
      'config',
      'runtime',
      'connect',
      'compare',
      'maintenance',
    ])
      await run(controller, step, { confirmation: 'confirmed' });
    let state = await controller.snapshot();
    const body = { plan: state.comparison.id, confirmation: 'confirmed' };
    valid = false;
    controller.launch('upload', body);
    state = await settle(controller);
    assert.equal(state.job.status, 'failed');
    assert.equal(memory.writes.length, 0);
    valid = true;
    state = await run(controller, 'upload', body);
    assert.equal(state.runtimeGeneration.uploaded, true);
    assert.equal(memory.files.get(directory + '/secrets.enc.json').toString(), encoded);
    assert.match(
      memory.files.get(directory + '/runtime.yaml').toString(),
      /\$\{secret.demo.signingKey\}/,
    );
    assert.equal(memory.files.get(previousRuntime).toString(), 'fixture-old-runtime');
    assert.throws(
      () => controller.launch('restart', { confirmation: 'confirmed' }),
      /pasos anteriores/,
    );
    await run(controller, 'passenger', {
      generation: 'fixture-new',
      password: 'fixture-generation-key-16',
    });
    state = await controller.snapshot();
    assert.equal(state.runtimeGeneration.passengerConfigured, true);
    const trace = state.logs.map((entry) => entry.text).join('\n');
    assert.match(trace, /Archivo del paquete local:/);
    assert.match(trace, /Copiado y verificado .*→.*SHA-256 correcto/);
    assert.ok(trace.includes(directory + '/runtime.yaml'));
    assert.ok(trace.includes(directory + '/secrets.enc.json'));
    assert.ok(trace.includes(directory + '/passenger-key.json'));
    assert.match(trace, /Archivo Passenger escrito y verificado: .*\.htaccess · 0644/);
    assert.match(
      memory.files.get(`/app/${environment}/.htaccess`).toString(),
      new RegExp(`/server/${environment}/\\.local/runtime/fixture-new/runtime.yaml`),
    );
    assert.doesNotMatch(
      JSON.stringify(state),
      /fixture-private-generation|fixture-generation-key-16|ciphertext/,
    );
    state = await run(controller, 'compare');
    await run(controller, 'maintenance', { confirmation: 'confirmed' });
    await run(controller, 'upload', { ...body, plan: state.comparison.id });
    controller.launch('passenger', {
      generation: 'fixture-old',
      password: 'fixture-generation-key-16',
    });
    assert.equal((await settle(controller)).job.status, 'failed');
    await run(controller, 'passenger', {
      generation: 'fixture-new',
      password: 'fixture-generation-key-16',
    });
    valid = false;
    controller.launch('restart', { confirmation: 'confirmed' });
    assert.equal((await settle(controller)).job.status, 'failed');
    assert.ok(checked >= 4);
    controller.invalidateRuntime();
    assert.equal((await controller.snapshot()).runtimeGeneration, null);
  });

test('Dinahosting: instalar y actualizar exigen un runtime vigente; test conserva la publicación existente', async (t) => {
  let valid = true;
  const { controller, memory } = await controllerFixture(t, {
    branchManaged: true,
    verifyRuntime: async () => {
      if (!valid) throw Error('fixture runtime cambió');
    },
  });
  for (const step of ['prepare', 'dependencies', 'build', 'config']) await run(controller, step);
  assert.throws(
    () => controller.launch('maintenance', { confirmation: 'confirmed' }),
    /pasos anteriores/,
  );
  controller.launch('runtime');
  assert.match((await settle(controller)).job.error, /almacén unificado desbloqueado/);
  const directory = '/app/dev/.local/runtime/fixture-ready';
  controller.stageRuntime({
    generation: 'fixture-ready',
    environment: 'dev',
    destination: 'dinahosting',
    runtimeFile: directory + '/runtime.yaml',
    secretFile: directory + '/secrets.enc.json',
    keyEnv: 'FIXTURE_KEY',
    yaml: 'fixture: ${secret.demo.signingKey}\n',
    encoded: encryptSecrets({ 'demo.signingKey': 'fictional-value' }, 'fixture-generation-key-16'),
  });
  valid = false;
  controller.launch('runtime');
  assert.equal((await settle(controller)).job.status, 'failed');
  valid = true;
  const state = await run(controller, 'runtime');
  assert.equal(state.steps.find((step) => step.id === 'runtime').completed.manual, false);
  assert.equal(state.runtimeGeneration.uploaded, false);
  assert.equal(memory.writes.length, 0);
  controller.invalidateRuntime();
  assert.equal(
    (await controller.snapshot()).steps.find((step) => step.id === 'runtime').completed,
    null,
  );
  controller.select({ process: 'update' });
  const updateSteps = (await controller.snapshot()).steps.map((step) => step.id);
  assert.ok(!updateSteps.includes('hosting'));
  assert.ok(updateSteps.includes('maintenance'));
  controller.select({ process: 'test' });
  assert.ok(
    (await controller.snapshot()).steps.every(
      (step) => !['runtime', 'upload', 'restart'].includes(step.id),
    ),
  );
});

test('Dinahosting: reaplicar el mismo acceso conserva generación y pasos tras un fallo SFTP', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { controller, memory } = await controllerFixture(t, {
    branchManaged: true,
    fixtureEnvironment: 'main',
  });
  for (const step of ['prepare', 'dependencies', 'build', 'config']) await run(controller, step);
  controller.stageRuntime({
    generation: 'fixture-ready',
    environment: 'main',
    destination: 'dinahosting',
    runtimeFile: '/app/main/.local/runtime/fixture-ready/runtime.yaml',
    secretFile: '/app/main/.local/runtime/fixture-ready/secrets.enc.json',
    keyEnv: 'FIXTURE_KEY',
    yaml: 'fixture: ${secret.demo.signingKey}\n',
    encoded: encryptSecrets({ 'demo.signingKey': 'fictional-value' }, 'fixture-generation-key-16'),
  });
  await run(controller, 'runtime');
  memory.client.connect = async () => {
    throw new Error('fixture-SFTP-failure');
  };
  controller.launch('connect');
  const failed = await settle(controller);
  assert.equal(failed.job.status, 'failed');
  const connection = {
    ...settings,
    id: 'main',
    branch: 'main',
    environment: 'main',
    remoteDir: '/app/main',
    url: 'https://fixture.example/main',
  };
  controller.configure(connection);
  const reapplied = await controller.snapshot();
  assert.deepEqual(reapplied.steps, failed.steps);
  assert.deepEqual(reapplied.runtimeGeneration, failed.runtimeGeneration);
  assert.equal(reapplied.selected, 'main');
  assert.equal(reapplied.job.status, 'failed');
  memory.client.connect = async () => {};
  t.mock.timers.tick(31 * 60 * 1000);
  const expired = await controller.snapshot();
  assert.equal(expired.targets[0].hasCredentials, false);
  controller.configure(connection);
  const renewed = await controller.snapshot();
  assert.equal(renewed.targets[0].hasCredentials, true);
  assert.deepEqual(renewed.steps, expired.steps);
  assert.deepEqual(renewed.runtimeGeneration, expired.runtimeGeneration);
  assert.deepEqual(renewed.built, expired.built);
  await run(controller, 'connect');
  controller.configure({ ...connection, remoteDir: '/app/main-other' });
  const changed = await controller.snapshot();
  assert.equal(changed.runtimeGeneration, null);
  assert.ok(changed.steps.every((step) => !step.completed));
});

test('Dinahosting: un error temporal de Git conserva contexto y progreso de la construcción', async (t) => {
  let unavailable = false;
  const { controller } = await controllerFixture(t, {
    checkout: async () => {
      if (unavailable) throw new Error('fixture-Git-unavailable');
      return { branch: 'dev', revision, sha: revision, dirty: false };
    },
  });
  for (const step of ['prepare', 'dependencies', 'build']) await run(controller, step);
  const before = await controller.snapshot();
  unavailable = true;
  const failed = await controller.snapshot();
  assert.equal(failed.checkout.branch, 'dev');
  assert.equal(failed.checkout.revision, revision);
  assert.match(failed.checkout.error, /consultar Git/);
  unavailable = false;
  const recovered = await controller.snapshot();
  assert.equal(recovered.checkout.error, null);
  assert.deepEqual(recovered.steps, before.steps);
  assert.deepEqual(recovered.built, before.built);
});

for (const environment of ['dev', 'main'])
  test(`Dinahosting HTTP ${environment}: genera y prepara el runtime con rutas SFTP y Passenger distintas`, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const { controller, root } = await controllerFixture(t, {
      fixtureEnvironment: environment,
      branchManaged: true,
    });
    await writeConfiguration(root, 'fixture-project');
    const context = {
      branch: environment,
      environment,
      context: 'fixture-' + environment,
      revision,
    };
    const mountFile = resolve(root, `config/deployments/${environment}/dinahosting.yaml`);
    const writeSftpMount = async (url, fp = fingerprint) => {
      await writeFile(
        mountFile,
        `app:\n  publicUrl: https://${environment}.example.invalid\n  homeDir: /srv/fixture-project/${environment}\ninfrastructure:\n  provider: sftp_copy\n  sftp:\n    url: '${url}'\n    password: '\${secret.publish.password}'\n    fingerprint: '${fp}'\n`,
      );
    };
    const masterPassword = 'fixture-dinahosting-http-master-16';
    await mkdir(resolve(root, '.local/local'), { recursive: true });
    await writeFile(
      resolve(root, '.local/local/secrets.enc.json'),
      encryptSecrets(
        {
          'publish.password': 'fixture-password',
          'global.demo.signingKey': 'fixture-value',
          'google.clientSecret': 'fixture-value',
          'mysql.connection': 'mysql://u:p@127.0.0.1/db',
        },
        masterPassword,
      ),
    );
    await writeSftpMount(`sftp://fixture-user@127.0.0.1:22/app/${environment}`);
    const assistant = createAssistantServer({
      root,
      controller: { snapshot: async () => ({}), activity: () => ({}), close: async () => {} },
      remoteController: controller,
      gitManager: { state: async () => context, check: async () => context, idle: () => {} },
    });
    await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
    t.after(() => assistant.close());
    const origin = `http://127.0.0.1:${assistant.server.address().port}`;
    const { csrf } = await (await fetch(origin + '/api/deployment/state')).json();
    const post = (path, body = {}) =>
      fetch(origin + path, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ destination: 'dinahosting', context: context.context, ...body }),
      });
    assert.equal(
      (
        await fetch(origin + '/api/vault/unlock', {
          method: 'POST',
          headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ password: masterPassword }),
        })
      ).status,
      200,
    );
    const unavailable = await post('/api/configuration/runtime-prepare');
    assert.equal(unavailable.status, 409);
    const unavailableBody = await unavailable.json();
    assert.match(unavailableBody.error, /Aplicar acceso SFTP/);
    assert.equal(unavailableBody.code, 'SFTP_ACCESS_NOT_APPLIED');
    const profile = await post('/api/deployment/profile/apply');
    assert.equal(profile.status, 200, await profile.text());
    for (const step of ['prepare', 'dependencies', 'build', 'config']) await run(controller, step);
    const before = await controller.snapshot();
    const response = await post('/api/configuration/runtime-prepare');
    assert.equal(response.status, 200, await response.clone().text());
    const prepared = await response.json();
    assert.match(prepared.generation, /^[A-Za-z0-9]{8}$/);
    assert.equal(
      prepared.runtimeFile,
      `/srv/fixture-project/${environment}/.local/runtime/${prepared.generation}/runtime.yaml`,
    );
    assert.equal(prepared.count, 3);
    const after = await run(controller, 'runtime');
    for (const step of ['prepare', 'dependencies', 'build', 'config'])
      assert.deepEqual(
        after.steps.find((item) => item.id === step).completed,
        before.steps.find((item) => item.id === step).completed,
      );
    t.mock.timers.tick(31 * 60 * 1000);
    const expired = await controller.snapshot();
    assert.equal(expired.targets[0].hasCredentials, false);
    await writeSftpMount('sftp://fixture-user@127.0.0.1:22/app/other');
    const changedAccess = await post('/api/deployment/profile/apply', { renew: 'true' });
    assert.equal(changedAccess.status, 409);
    assert.equal((await controller.snapshot()).targets[0].hasCredentials, false);
    await writeSftpMount(`sftp://%66ixture-user@127.0.0.1/app/${environment}/`, fingerprint + '=');
    const renewedAccess = await post('/api/deployment/profile/apply', { renew: 'true' });
    assert.equal(renewedAccess.status, 200, await renewedAccess.text());
    const renewed = await controller.snapshot();
    assert.equal(renewed.targets[0].hasCredentials, true);
    assert.deepEqual(renewed.steps, expired.steps);
    assert.deepEqual(renewed.runtimeGeneration, expired.runtimeGeneration);
    assert.deepEqual(renewed.built, expired.built);
    await run(controller, 'connect');
    const nextResponse = await post('/api/configuration/runtime-prepare');
    assert.equal(nextResponse.status, 200, await nextResponse.clone().text());
  });

test('Dinahosting HTTP: un perfil incompleto retira credenciales sin borrar destino, paquete ni pasos', async (t) => {
  const { controller, root } = await controllerFixture(t);
  for (const step of ['prepare', 'dependencies', 'build', 'config']) await run(controller, step);
  const before = await controller.snapshot();
  const context = { branch: 'dev', environment: 'dev', context: 'fixture-dev' };
  const masterPassword = 'fixture-incomplete-profile-master-16';
  await mkdir(resolve(root, '.local/local'), { recursive: true });
  await writeFile(
    resolve(root, '.local/local/secrets.enc.json'),
    encryptSecrets({ placeholder: 'fixture' }, masterPassword),
  );
  const assistant = createAssistantServer({
    root,
    controller: { snapshot: async () => ({}), activity: () => ({}), close: async () => {} },
    remoteController: controller,
    gitManager: { state: async () => context, check: async () => context, idle: () => {} },
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const { csrf } = await (await fetch(origin + '/api/deployment/state')).json();
  assert.equal(
    (
      await fetch(origin + '/api/vault/unlock', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ password: masterPassword }),
      })
    ).status,
    200,
  );
  const response = await fetch(origin + '/api/deployment/profile/apply', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    body: JSON.stringify({ destination: 'dinahosting', context: 'fixture-dev' }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).configured, false);
  const after = await controller.snapshot();
  assert.equal(after.selected, before.selected);
  assert.equal(after.targets[0].hasCredentials, false);
  assert.deepEqual(after.built, before.built);
  assert.deepEqual(after.steps, before.steps);
  controller.configure(settings);
  const restored = await controller.snapshot();
  assert.equal(restored.targets[0].hasCredentials, true);
  assert.deepEqual(restored.steps, before.steps);
});

test('UI Dinahosting: Saltar paso avanza sin acceso SFTP y muestra el borrado omitido', async (t) => {
  const { controller } = await controllerFixture(t);
  controller.select({ process: 'uninstall' });
  const state = { ...(await controller.snapshot()), csrf: 'fixture' };
  state.targets[0].hasCredentials = false;
  const { ui, environment } = await dinahostingUI(state);
  environment.unlocked = false;
  environment.onPost = ({ url, body }) => {
    assert.equal(url, '/api/dinahosting/skip');
    environment.state.steps.find((step) => step.id === body.step).completed = {
      manual: false,
      skipped: true,
    };
    environment.state.job = { step: body.step, status: 'skipped' };
  };
  for (const step of state.steps) {
    await ui.dinahostingClick({ dataset: { dinahostingStep: step.id } });
    const button = ui
      .renderDinahosting('process')
      .match(/<button[^>]*data-dinahosting-action="skip"[^>]*>/)[0];
    assert.ok(!button.includes('disabled'));
    await ui.dinahostingClick({ dataset: { dinahostingAction: 'skip' } });
  }
  assert.match(ui.renderDinahosting('process'), /Omitido por el usuario/);
  assert.equal(environment.renewals, 0);
  assert.equal(environment.prepared.length, 0);
  assert.equal(environment.calls.length, state.steps.length);
});

async function dinahostingUI(state) {
  const source = await readFile(
    new URL('../utils/deploy-assistant/dinahosting.ts', import.meta.url),
    'utf8',
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  const environment = {
    state,
    calls: [],
    dirty: false,
    preparationError: '',
    prepared: [],
    redraws: 0,
    profileError: '',
    unlocked: true,
    renewalError: '',
    renewals: 0,
    dialog: { innerHTML: '', showModal() {}, close() {} },
  };
  const ui = {};
  const dependency = {
    createPlanRunner,
    isPlanRunning,
    obsoleteRuntimeKeyNames,
    deploymentError: () => environment.profileError,
    reapplyDeployment: async (destination) => {
      environment.reapplied = destination;
    },
    renewDeploymentAccess: async () => {
      environment.reapplied = 'dinahosting';
      environment.renewals++;
      if (environment.renewalError) throw new Error(environment.renewalError);
      environment.onRenew?.();
    },
    unifiedSource: () => ({
      unlocked: () => environment.unlocked,
      names: () => environment.vaultNames ?? [],
      sync: async () => {},
      reveal: async (name) => {
        environment.passwordName = name;
        return 'fixture-generation-key-16';
      },
    }),
    renderRuntimeConfiguration: () => '<form data-runtime-editor>fixture config</form>',
    renderDeploymentConfiguration: () => '',
    renderStepOperations: () => '',
    setupTerminal: () => {},
    hasUnsavedConfiguration: () => environment.dirty,
    prepareRuntime: async (destination) => {
      environment.prepared.push(destination);
      if (environment.preparationError) throw new Error(environment.preparationError);
    },
  };
  runInNewContext(outputText, {
    exports: ui,
    require: () => dependency,
    Error,
    document: { querySelector: (selector) => (selector === '#modal' ? environment.dialog : null) },
    fetch: async (url, options) => {
      if (url === '/api/dinahosting/clean-runtime-keys') {
        if (!environment.unlocked)
          return {
            ok: false,
            status: 409,
            json: async () => ({ error: 'Almacén bloqueado.', code: 'VAULT_LOCKED' }),
          };
        const names = obsoleteRuntimeKeyNames(environment.state);
        const removed = (environment.vaultNames ?? []).filter((name) => names.includes(name));
        environment.cleaned = [...removed];
        environment.vaultNames = (environment.vaultNames ?? []).filter(
          (name) => !names.includes(name),
        );
        return { ok: true, json: async () => ({ removed: removed.length, names: removed }) };
      }
      if (options?.body) {
        const call = { url, body: JSON.parse(options.body) };
        environment.calls.push(call);
        environment.onPost?.(call);
      }
      const snapshot = structuredClone(
        options?.body && environment.postResult ? environment.postResult : environment.state,
      );
      if (!options?.body) await environment.onState?.();
      return { ok: true, json: async () => snapshot };
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  ui.setupDinahosting({
    redraw: () => environment.redraws++,
    active: () => false,
    icon: () => '',
    escape: (value) => String(value),
    changeView: () => {},
  });
  await ui.refreshDinahosting();
  return { ui, environment };
}

test('UI Dinahosting: retira claves al terminar su limpieza y permite retomar una limpieza observada', async (t) => {
  const { controller } = await publishedUpdate(t);
  const state = { ...(await controller.snapshot()), csrf: 'fixture' };
  const { ui, environment } = await dinahostingUI(state);
  const obsolete = 'launcher.runtime.dinahosting.dev.Old12345.password';
  const active = 'launcher.runtime.dinahosting.dev.New12345.password';
  const finish = (id) => {
    environment.state.job = { id, step: 'prune-runtime', status: 'passed' };
    environment.state.runtimeCleanup = {
      job: id,
      verified: true,
      keyGenerations: ['Old12345'],
      removed: ['Old12345'],
      remaining: [],
      kept: 'New12345',
    };
  };
  environment.vaultNames = [obsolete, active];
  finish('other-client');
  await ui.refreshDinahosting();
  assert.equal(environment.cleaned, undefined);
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'cleanup-keys' } });
  assert.deepEqual(environment.vaultNames, [active]);
  assert.match(ui.renderDinahosting('process'), /Se retiró 1 clave obsoleta/);

  environment.vaultNames = [obsolete, active];
  environment.onPost = ({ body }) => {
    assert.equal(body.step, 'prune-runtime');
    finish('web-client');
    environment.postResult = { job: 'web-client' };
  };
  await ui.dinahostingClick({ dataset: { dinahostingStep: 'prune-runtime' } });
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'run' } });
  assert.deepEqual(environment.cleaned, [obsolete]);
  assert.deepEqual(environment.vaultNames, [active]);
});

test('UI Dinahosting: Git con cambios pausa sin operar y Saltar paso exige el mismo aviso', async (t) => {
  const { controller } = await controllerFixture(t, {
    checkout: async () => ({ branch: 'dev', sha: revision, revision, dirty: true }),
  });
  const state = { ...(await controller.snapshot()), csrf: 'fixture' };
  const { ui, environment } = await dinahostingUI(state);
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'run-plan' } });
  assert.deepEqual(environment.calls, []);
  assert.match(environment.dialog.innerHTML, /podría no ser trazable/);
  assert.match(environment.dialog.innerHTML, /Cancelar/);
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'skip' } });
  assert.deepEqual(environment.calls, []);
  const review = state.steps[0].review;
  environment.state.steps[0].review = 'changed-after-dialog';
  await ui.dinahostingClick({
    dataset: { dinahostingAction: 'confirm', dinahostingConfirmStep: 'git-clean' },
  });
  assert.equal(environment.calls[0].url, '/api/dinahosting/skip');
  assert.deepEqual(environment.calls[0].body, {
    step: 'git-clean',
    confirmation: 'confirmed',
    review,
  });
});

test('UI Desinstalación: enumera, pausa antes de borrar y confirma solo el inventario que se mostró', async (t) => {
  const { controller } = await controllerFixture(t);
  const state = await uninstallInventory(controller);
  state.targets[0].hasCredentials = false;
  state.removal.entries = [
    { path: '.local/secrets.enc.json', type: 'file', size: 123, deleted: false },
    { path: '.local', type: 'directory', size: 0, deleted: false },
  ];
  const { ui, environment } = await dinahostingUI(state);
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'run-plan' } });
  assert.equal(environment.calls.length, 0, 'El plan pausa antes del borrado');
  const html = ui.renderDinahosting('process');
  assert.match(html, /Desinstalación/);
  assert.match(html, /Inventario de borrado.*2 entradas/);
  assert.match(html, /\.local\/secrets.enc.json/);
  assert.match(html, /confirma.*Borrar el contenido SFTP/);
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'run' } });
  assert.match(environment.dialog.innerHTML, /Confirmar y borrar todo el contenido SFTP/);
  assert.match(environment.dialog.innerHTML, /\.local\/secrets.enc.json/);
  assert.equal(environment.calls.length, 0, 'Abrir o cancelar el diálogo no borra');
  const originalPlan = environment.state.removal.id;
  environment.onRenew = () => {
    environment.state.removal.id = 'new-inventory';
  };
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'confirm' } });
  assert.equal(environment.calls.length, 0);
  assert.match(ui.renderDinahosting('process'), /Cambió el inventario de borrado/);
  environment.onRenew = () => {};
  environment.state.removal.id = originalPlan;
  await ui.refreshDinahosting();
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'run' } });
  environment.onPost = ({ body }) => {
    assert.equal(body.plan, originalPlan);
    environment.state.removal.usable = false;
    environment.state.steps.find((step) => step.id === 'remove').completed = { manual: false };
    environment.state.job = { step: 'remove', status: 'passed' };
  };
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'confirm' } });
  assert.equal(environment.calls.length, 1);
  assert.equal(environment.calls[0].body.step, 'remove');
  assert.equal(environment.calls[0].body.confirmation, 'confirmed');
  assert.match(ui.renderDinahosting('process'), /confirma.*Retirar los recursos del panel/);
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'stop-plan' } });
});

test('UI Dinahosting: cambiar fuentes o revisión detiene el plan sin enviar operaciones', async (t) => {
  for (const field of ['fingerprint', 'revision']) {
    const { controller } = await controllerFixture(t);
    const state = await controller.snapshot();
    state.checkout.fingerprint = 'first';
    const { ui, environment } = await dinahostingUI(state);
    environment.state.checkout[field] = 'changed';
    await ui.dinahostingClick({ dataset: { dinahostingAction: 'run-plan' } });
    assert.deepEqual(environment.calls, []);
    assert.match(ui.renderDinahosting('process'), /Cambió el destino/);
  }
});

for (const trigger of ['retry-removal', 'run-plan'])
  test(`UI Desinstalación: ${trigger} recupera un borrado parcial con inventario nuevo y otra confirmación`, async (t) => {
    const { controller, memory } = await controllerFixture(t);
    for (const file of ['a.txt', 'b.txt']) memory.files.set('/app/dev/' + file, Buffer.from(file));
    const first = await uninstallInventory(controller);
    const remove = memory.client.delete;
    memory.client.delete = async (path) => {
      if (path.endsWith('/b.txt'))
        throw Object.assign(Error('fixture-private-message'), { code: 3 });
      return remove(path);
    };
    controller.launch('remove', { plan: first.removal.id, confirmation: 'confirmed' });
    const failed = await settle(controller);
    assert.equal(failed.progress.done, 3);
    assert.equal(failed.progress.deleted, 1);
    const { ui, environment } = await dinahostingUI(failed);
    await ui.dinahostingClick({ dataset: { dinahostingStep: 'remove' } });
    const recoveryButtons = ui
      .renderDinahosting('process')
      .match(/<button[^>]*data-dinahosting-action="retry-removal"[^>]*>/g);
    assert.ok(recoveryButtons?.length);
    assert.ok(recoveryButtons.every((button) => !button.includes('disabled')));
    assert.match(ui.renderDinahosting('process'), /Volver a enumerar para reintentar/);
    await ui.dinahostingClick({ dataset: { dinahostingStep: 'inventory' } });
    assert.match(ui.renderDinahosting('process'), /Repetir paso/);
    await ui.dinahostingClick({ dataset: { dinahostingStep: 'remove' } });
    environment.renewalError = 'fixture-runtime-already-removed';
    environment.dirty = true;
    await ui.dinahostingClick({ dataset: { dinahostingAction: trigger } });
    assert.equal(environment.calls.length, 0, 'Los borradores no se ignoran al recuperar');
    environment.dirty = false;
    environment.onPost = ({ body }) => {
      assert.equal(body.step, 'inventory', 'El reintento empieza enumerando, sin borrar');
      environment.state.removal = {
        ...failed.removal,
        id: 'fixture-new-inventory',
        usable: true,
        entries: failed.removal.entries.filter((entry) => !entry.deleted),
      };
      environment.state.job = { step: 'inventory', status: 'passed' };
    };
    await ui.dinahostingClick({ dataset: { dinahostingAction: trigger } });
    assert.equal(environment.calls.length, 1);
    assert.equal(
      environment.renewals,
      0,
      'La sesión vigente permite recuperar aunque falte el runtime',
    );
    assert.equal(environment.calls[0].body.confirmation, undefined);
    await ui.dinahostingClick({ dataset: { dinahostingStep: 'remove' } });
    await ui.dinahostingClick({ dataset: { dinahostingAction: 'run' } });
    assert.equal(environment.calls.length, 1, 'Se exige revisar y confirmar de nuevo');
    assert.match(environment.dialog.innerHTML, /b.txt/);
    assert.doesNotMatch(environment.dialog.innerHTML, /a.txt/);
    environment.onPost = ({ body }) => {
      assert.equal(body.step, 'remove');
      assert.equal(body.plan, 'fixture-new-inventory');
      assert.equal(body.confirmation, 'confirmed');
      environment.state.steps.find((step) => step.id === 'remove').completed = { manual: false };
      environment.state.removal.usable = false;
      environment.state.job = { step: 'remove', status: 'passed' };
    };
    await ui.dinahostingClick({ dataset: { dinahostingAction: 'confirm' } });
    assert.equal(environment.calls.length, 2);
    assert.equal(environment.calls[1].body.step, 'remove');
  });

for (const mode of ['run', 'run-plan', 'confirm'])
  test(`UI Dinahosting: renueva SFTP antes de ${mode} y conserva el progreso; el maestro bloqueado detiene la renovación`, async () => {
    const step = mode === 'confirm' ? 'maintenance' : 'connect';
    const state = {
      csrf: 'fixture',
      selected: 'main',
      process: 'update',
      targets: [{ id: 'main', environment: 'main', hasCredentials: false }],
      checkout: { branch: 'main', revision, error: null },
      comparison: { id: 'fixture-plan', entries: [] },
      steps: [
        { id: 'build', title: 'Construir', completed: { time: 'fixture-built' }, checks: [] },
        { id: step, title: step, completed: null, checks: [] },
      ],
      job: null,
    };
    const { ui, environment } = await dinahostingUI(state);
    await ui.dinahostingClick({ dataset: { dinahostingStep: step } });
    const click = () => ui.dinahostingClick({ dataset: { dinahostingAction: mode } });
    environment.unlocked = false;
    await click();
    assert.equal(environment.calls.length, 0);
    assert.match(ui.renderDinahosting('process'), /Desbloquea el almacén unificado/);
    environment.unlocked = true;
    environment.renewalError = 'fixture-renewal-failure';
    await click();
    assert.equal(environment.calls.length, 0);
    assert.match(ui.renderDinahosting('process'), /fixture-renewal-failure/);
    environment.renewalError = '';
    environment.onRenew = () => {
      environment.state.targets[0].hasCredentials = true;
    };
    environment.onPost = ({ body }) => {
      assert.equal(environment.reapplied, 'dinahosting');
      assert.equal(environment.state.targets[0].hasCredentials, true);
      environment.state.steps[1].completed = { manual: false };
      environment.state.job = { step: body.step, status: 'passed' };
    };
    await click();
    assert.equal(environment.calls.length, 1);
    assert.equal(environment.calls[0].body.step, step);
    assert.deepEqual(environment.state.steps[0].completed, { time: 'fixture-built' });
    if (mode === 'confirm') assert.equal(environment.calls[0].body.plan, 'fixture-plan');
    const renewals = environment.renewals;
    environment.unlocked = false;
    environment.state.steps[1].completed = null;
    environment.state.job = null;
    await ui.refreshDinahosting();
    await click();
    assert.equal(
      environment.calls.length,
      2,
      'La sesión vigente sigue utilizable con el maestro bloqueado',
    );
    assert.equal(environment.renewals, renewals);
    if (mode === 'confirm') {
      environment.unlocked = true;
      environment.onRenew = () => {
        environment.state.comparison.id = 'changed-plan';
      };
      await click();
      assert.equal(
        environment.calls.length,
        2,
        'Renovar no confirma una comparación distinta de la revisada',
      );
      assert.match(ui.renderDinahosting('process'), /Cambió el plan de subida/);
    }
  });

test('UI Dinahosting: sondeos compartidos y respuesta anterior a cambiar de plan no revierten el contexto', async (t) => {
  const { controller } = await controllerFixture(t);
  const { ui, environment } = await dinahostingUI({
    ...(await controller.snapshot()),
    steps: [{ id: 'build', title: 'Construir', checks: [], completed: null }],
  });
  let release, started;
  const waiting = new Promise((resolve) => {
    started = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let reads = 0;
  environment.onState = async () => {
    if (++reads === 1) {
      started();
      await gate;
    }
  };
  const first = ui.refreshDinahosting();
  const second = ui.refreshDinahosting();
  await waiting;
  environment.onPost = ({ body }) => {
    if (body.process) environment.state.process = body.process;
    if (body.step) {
      environment.state.steps[0].completed = { manual: false };
      environment.state.job = { step: body.step, status: 'passed' };
    }
  };
  const selection = ui.dinahostingClick({ dataset: { dinahostingProcess: 'update' } });
  await new Promise((done) => setImmediate(done));
  assert.equal(reads, 1, 'Una sola lectura en vuelo, también durante el cambio de plan');
  release();
  await Promise.all([first, second, selection]);
  assert.match(ui.renderDinahosting('process'), /class="active" data-dinahosting-process="update"/);
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'run-plan' } });
  assert.match(ui.renderDinahosting('process'), /Plan completado/);
});

test('UI Dinahosting: el alta inicial y el reinicio solicitan su confirmación después de configurar', async (t) => {
  const { controller } = await controllerFixture(t);
  for (const process of ['install', 'update']) {
    controller.select({ process });
    const activation = (await controller.snapshot()).steps.find((step) => step.id === 'restart');
    const { ui, environment } = await dinahostingUI({
      process,
      selected: 'dev',
      targets: [{ id: 'dev', environment: 'dev' }],
      checkout: { branch: 'dev' },
      steps: [activation],
      runtimeGeneration: {
        runtimeFile: '/home/fixture/.local/runtime/id/runtime.yaml',
        keyEnv: 'FIXTURE_KEY',
      },
    });
    await ui.dinahostingClick({ dataset: { dinahostingStep: 'restart' } });
    await ui.dinahostingClick({ dataset: { dinahostingAction: 'run' } });
    assert.match(environment.dialog.innerHTML, /actualizado y verificado .htaccess/);
    if (process === 'install') {
      assert.match(environment.dialog.innerHTML, /He dado de alta y arrancado la aplicación/);
      assert.doesNotMatch(environment.dialog.innerHTML, /Reinicia|He reiniciado/);
    } else assert.match(environment.dialog.innerHTML, /He reiniciado la aplicación/);
    assert.doesNotMatch(environment.dialog.innerHTML, /SetEnv|CONTRASEÑA/);
  }
});

test('UI Dinahosting: el plan configura Passenger con la clave correcta y luego espera el reinicio', async () => {
  const { ui, environment } = await dinahostingUI({
    selected: 'main',
    process: 'update',
    csrf: 'fixture',
    targets: [{ id: 'main', environment: 'main' }],
    checkout: { branch: 'main' },
    job: null,
    steps: [
      { id: 'passenger', title: 'Configurar Passenger', completed: null },
      { id: 'restart', title: 'Reiniciar', manual: true, completed: null },
    ],
    runtimeGeneration: { generation: 'fixture-new', uploaded: true },
  });
  environment.onPost = ({ body }) => {
    environment.state.steps.find((step) => step.id === body.step).completed = { manual: false };
    environment.state.job = { step: body.step, status: 'passed' };
  };
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'run-plan' } });
  assert.deepEqual(
    environment.calls.map((call) => call.body),
    [{ step: 'passenger', generation: 'fixture-new' }],
  );
  assert.doesNotMatch(JSON.stringify(environment.calls), /password/);
  assert.doesNotMatch(JSON.stringify(environment.state), /fixture-generation-key-16/);
});

test('Passenger HTTP: verifica que los archivos privados están bloqueados sin descargar sus valores', async () => {
  const paths = [
    '.htaccess',
    '.local/diagnostics/auth.log',
    '.local/diagnostics/database.log',
    '.local/runtime/id/runtime.yaml',
    '.local/runtime/id/secrets.enc.json',
    '.local/runtime/id/passenger-key.json',
  ];
  const seen = [];
  await verifyProtectedPaths(
    async (url) => {
      seen.push(url);
      return { status: seen.length % 2 ? 403 : 404 };
    },
    'https://fixture.example/app',
    paths,
  );
  assert.deepEqual(
    seen,
    paths.map((path) => 'https://fixture.example/app/' + path),
  );
  for (const status of [200, 302, 500]) {
    let cancelled = 0;
    await assert.rejects(
      verifyProtectedPaths(
        async (_url, options) => {
          assert.equal(options.redirect, 'error');
          return {
            status,
            body: {
              async cancel() {
                cancelled++;
              },
            },
            text: () => assert.fail('No debe leer valores'),
            json: () => assert.fail('No debe leer valores'),
          };
        },
        'https://fixture.example/app/',
        ['config/base.yaml'],
      ),
      (error) =>
        error.message.includes('/config/base.yaml') && error.message.includes(`HTTP ${status}`),
    );
    assert.equal(cancelled, 1);
  }
  await assert.rejects(
    verifyProtectedPaths(
      async () => {
        throw new Error('fictional-private-network-message');
      },
      'https://fixture.example/app',
      ['start.cjs'],
    ),
    (error) => error.message.includes('/start.cjs') && !error.message.includes('fictional-private'),
  );
});

test('Passenger SFTP: rechaza generaciones sin ruta de servidor antes de escribir', async () => {
  const memory = memorySftp();
  await assert.rejects(
    configurePassenger(
      memory.client,
      settings,
      { runtimeFile: '/app/dev/.local/runtime/id/runtime.yaml', keyEnv: 'FIXTURE_KEY' },
      'fixture-generation-key-16',
    ),
    /Configuración de Passenger/,
  );
  assert.equal(memory.writes.length, 0);
});

test('Passenger SFTP: conserva directivas, reemplaza SetEnv, rota la generación y protege .local', async () => {
  const memory = memorySftp();
  const rootFile = '/app/dev/.htaccess';
  memory.files.set(
    rootFile,
    Buffer.from(
      'PassengerAppRoot /server/dev\nSetEnv OTHER preserved\nSetEnv WEB_TEMPLATE_DESTINATION local\nSetEnv FIXTURE_KEY old-key\n# BEGIN web-template runtime\nPassengerFriendlyErrorPages off\n# END web-template runtime\n',
    ),
  );
  const runtime = {
    runtimeFile: '/app/dev/.local/runtime/id/runtime.yaml',
    serverRuntimeFile: '/server/dev/.local/runtime/id/runtime.yaml',
    keyEnv: 'FIXTURE_KEY',
  };
  await configurePassenger(memory.client, settings, runtime, 'fixture-generation-key-16');
  let text = memory.files.get(rootFile).toString();
  assert.match(text, /PassengerAppRoot \/server\/dev/);
  assert.match(text, /SetEnv OTHER preserved/);
  assert.match(text, /SetEnv WEB_TEMPLATE_DESTINATION dinahosting/);
  assert.match(text, /SetEnv WEB_TEMPLATE_RUNTIME_CONFIG "\/server\/dev/);
  assert.doesNotMatch(text, /old-key|DESTINATION local/);
  assert.doesNotMatch(text, /PassengerFriendlyErrorPages/);
  assert.ok(text.startsWith('# BEGIN web-template runtime\nRewriteEngine On\n'));
  assert.match(text, /apps\|config\|product\|_product\|swagger-ui/);
  assert.match(text, /ENVIRONMENT\|APPLICATION/);
  assert.match(text, /RewriteRule \^\$ index\.html \[END\]/);
  assert.ok(text.includes('RewriteRule ^[A-Za-z0-9_-]+$ index.html [END]'));
  assert.ok(text.includes('RewriteRule ^(?:api|assets)(?:/|$) - [END,NC]'));
  assert.ok(text.includes('RewriteRule ^[A-Za-z0-9_-]+/.+$ index.html [END]'));
  assert.match(memory.files.get('/app/dev/.local/.htaccess').toString(), /Require all denied/);
  await configurePassenger(memory.client, settings, runtime, 'fixture-new-key-"quote"-\\slash');
  text = memory.files.get(rootFile).toString();
  assert.equal(text.split('SetEnv WEB_TEMPLATE_SECRETS_KEY_FILE').length, 2);
  assert.doesNotMatch(text, /fixture-generation-key-16/);
  assert.doesNotMatch(text, /fixture-new-key/);
  assert.equal(
    JSON.parse(memory.files.get('/app/dev/.local/runtime/id/passenger-key.json').toString())
      .password,
    'fixture-new-key-"quote"-\\slash',
  );
  assert.equal(memory.modes.get('/app/dev/.htaccess'), 0o644);
  assert.equal(memory.modes.get('/app/dev/.local/.htaccess'), 0o644);
  assert.equal(memory.modes.get('/app/dev/.local/runtime/id/passenger-key.json'), 0o600);
  const writes = memory.writes.length;
  memory.modes.set('/app/dev/.htaccess', 0o600);
  memory.modes.set('/app/dev/.local/.htaccess', 0o600);
  await configurePassenger(memory.client, settings, runtime, 'fixture-new-key-"quote"-\\slash');
  assert.equal(memory.writes.length, writes, 'Repetir la misma configuración no reescribe');
  assert.equal(memory.modes.get('/app/dev/.htaccess'), 0o644);
  assert.equal(memory.modes.get('/app/dev/.local/.htaccess'), 0o644);
  assert.ok(![...memory.files.keys()].some((name) => name.includes('.htaccess.runtime-')));
});

test('Passenger SFTP: reinstalar retira solo el bloqueo de desinstalación y conserva la protección privada', async () => {
  for (const newline of ['\n', '\r\n']) {
    const memory = memorySftp();
    const rootFile = '/app/dev/.htaccess';
    await blockDirectoryHttp(memory.client, settings);
    const removalBlock = memory.files.get(rootFile).toString();
    // Existing runtime markers reproduce the failed installation reported on the hosting.
    memory.files.set(
      rootFile,
      Buffer.from(
        [
          'PassengerAppRoot /server/dev',
          'PassengerStartupFile start.cjs',
          '# BEGIN web-template runtime',
          'SetEnv WEB_TEMPLATE_DESTINATION dinahosting',
          '# END web-template runtime',
          removalBlock.trimEnd(),
        ]
          .join('\n')
          .replaceAll('\n', newline),
      ),
    );
    const runtime = {
      runtimeFile: '/app/dev/.local/runtime/id/runtime.yaml',
      serverRuntimeFile: '/server/dev/.local/runtime/id/runtime.yaml',
      keyEnv: 'FIXTURE_KEY',
    };
    await configurePassenger(memory.client, settings, runtime, 'fixture-generation-key-16');
    const text = memory.files.get(rootFile).toString();
    assert.doesNotMatch(
      text,
      /^Require all denied$|^RewriteRule \^ - \[F,END\]$|^ErrorDocument 403 default$/m,
    );
    assert.match(text, /PassengerAppRoot \/server\/dev/);
    assert.match(text, /PassengerStartupFile start\.cjs/);
    assert.match(text, /RewriteRule \^\(\?:apps\|config\|product\|_product\|swagger-ui\)/);
    assert.match(memory.files.get('/app/dev/.local/.htaccess').toString(), /^Require all denied$/m);
    const writes = memory.writes.length;
    await configurePassenger(memory.client, settings, runtime, 'fixture-generation-key-16');
    assert.equal(memory.writes.length, writes, 'Reconfigurar es idempotente');
  }
});

test('Passenger SFTP: no retira bloqueos de acceso propios del usuario', async () => {
  const memory = memorySftp();
  memory.files.set(
    '/app/dev/.htaccess',
    Buffer.from('Require all denied\nRewriteRule ^ - [F,END]\n'),
  );
  await configurePassenger(
    memory.client,
    settings,
    {
      runtimeFile: '/app/dev/.local/runtime/id/runtime.yaml',
      serverRuntimeFile: '/server/dev/.local/runtime/id/runtime.yaml',
      keyEnv: 'FIXTURE_KEY',
    },
    'fixture-generation-key-16',
  );
  const text = memory.files.get('/app/dev/.htaccess').toString();
  assert.match(text, /^Require all denied$/m);
  assert.match(text, /^RewriteRule \^ - \[F,END\]$/m);
});

test('Passenger Apache: bloquea rutas físicas del paquete antes de reglas previas, conservando API, assets y SPA', async () => {
  const memory = memorySftp();
  memory.files.set(
    '/app/dev/.htaccess',
    Buffer.from('PassengerAppRoot /server/dev\nRewriteEngine On\nRewriteRule ^ - [L]\n'),
  );
  await configurePassenger(
    memory.client,
    settings,
    {
      runtimeFile: '/app/dev/.local/runtime/id/runtime.yaml',
      serverRuntimeFile: '/server/dev/.local/runtime/id/runtime.yaml',
      keyEnv: 'FIXTURE_KEY',
    },
    'fixture-generation-key-16',
  );
  const text = memory.files.get('/app/dev/.htaccess').toString();
  assert.ok(text.indexOf('[F,END') < text.indexOf('RewriteRule ^ - [L]'));
  assert.match(text, /PassengerAppRoot \/server\/dev/);
  const rules = [...text.matchAll(/^RewriteRule (\S+) - \[([^\]]+)\]$/gm)]
    .filter(([, , flags]) => flags.split(',').includes('F'))
    .map(([, pattern, flags]) => {
      assert.ok(flags.split(',').includes('END'));
      return new RegExp(pattern, flags.split(',').includes('NC') ? 'i' : '');
    });
  for (const path of [
    'apps/backend/dist/server.js',
    'apps/frontend/dist/index.html',
    'config/base.yaml',
    'config/private.yaml',
    'config',
    'start.cjs',
    'start.cjs/extra',
    'package.json',
    'package-lock.json',
    'REVISION',
    'ENVIRONMENT',
    'swagger-ui/swagger-ui-bundle.js',
    '.htaccess',
    '.local/runtime/id/passenger-key.json',
    '.git/config',
  ])
    assert.ok(
      rules.some((rule) => rule.test(path)),
      path,
    );
  for (const path of [
    '',
    'api/health',
    'api/health/database',
    'api/auth/login',
    'api/auth/callback',
    'api/openapi.json',
    'api/docs',
    'api/docs/swagger-ui-bundle.js',
    'assets/app.js',
    'assets/app.css',
    'docs',
    'nested/route',
  ])
    assert.ok(
      rules.every((rule) => !rule.test(path)),
      path,
    );
});

test('Passenger SFTP: rechaza enlaces, inyección y bloques incompletos sin reemplazar el original', async () => {
  const runtime = {
    runtimeFile: '/app/dev/.local/runtime/id/runtime.yaml',
    serverRuntimeFile: '/server/runtime.yaml',
    keyEnv: 'FIXTURE_KEY',
  };
  for (const mode of ['link', 'injection', 'marker']) {
    const memory = memorySftp();
    const text =
      mode === 'marker'
        ? '# BEGIN web-template runtime\noriginal'
        : 'PassengerAppRoot /server/dev\n';
    memory.files.set('/app/dev/.htaccess', Buffer.from(text));
    if (mode === 'link') memory.links.add('/app/dev/.htaccess');
    await assert.rejects(
      configurePassenger(
        memory.client,
        settings,
        runtime,
        mode === 'injection' ? 'fixture-key-with-\nSetEnv OTHER bad' : 'fixture-generation-key-16',
      ),
    );
    assert.equal(memory.files.get('/app/dev/.htaccess').toString(), text);
  }
});

test('Passenger SFTP: no da por protegida .local cuando hay reglas propias que permiten acceso', async () => {
  const memory = memorySftp();
  memory.dirs.add('/app/dev/.local');
  memory.files.set('/app/dev/.local/.htaccess', Buffer.from('Require all granted\n'));
  await assert.rejects(
    configurePassenger(
      memory.client,
      settings,
      {
        runtimeFile: '/app/dev/.local/runtime/id/runtime.yaml',
        serverRuntimeFile: '/server/runtime.yaml',
        keyEnv: 'FIXTURE_KEY',
      },
      'fixture-generation-key-16',
    ),
    /reglas de acceso propias/,
  );
  assert.equal(memory.files.get('/app/dev/.local/.htaccess').toString(), 'Require all granted\n');
  assert.equal(memory.files.has('/app/dev/.htaccess'), false);
});

test('Passenger SFTP: conflictos y ausencia de reemplazo atómico conservan el cambio externo o el original', async () => {
  const runtime = {
    runtimeFile: '/app/dev/.local/runtime/id/runtime.yaml',
    serverRuntimeFile: '/server/runtime.yaml',
    keyEnv: 'FIXTURE_KEY',
  };
  for (const mode of ['conflict', 'rename']) {
    const memory = memorySftp();
    memory.files.set('/app/dev/.htaccess', Buffer.from('original\n'));
    if (mode === 'conflict') {
      const put = memory.client.put;
      memory.client.put = async (bytes, path) => {
        await put(bytes, path);
        if (path.startsWith('/app/dev/.htaccess.runtime-'))
          memory.files.set('/app/dev/.htaccess', Buffer.from('external\n'));
      };
    } else
      memory.client.posixRename = async () => {
        throw new Error('fictional-sensitive-error');
      };
    await assert.rejects(
      configurePassenger(memory.client, settings, runtime, 'fixture-generation-key-16'),
      /cambió|atómicamente/,
    );
    assert.equal(
      memory.files.get('/app/dev/.htaccess').toString(),
      mode === 'conflict' ? 'external\n' : 'original\n',
    );
    assert.ok(![...memory.files.keys()].some((name) => name.includes('.htaccess.runtime-')));
  }
});

test('UI Dinahosting: Proceso abre el plan sin conexión y genera el runtime antes de acreditar el paso', async (t) => {
  const { controller } = await controllerFixture(t, { branchManaged: true });
  const snapshot = await controller.snapshot();
  const { ui, environment } = await dinahostingUI({
    ...snapshot,
    targets: [],
    selected: '',
    csrf: 'fixture',
  });
  let html = ui.renderDinahosting('process');
  assert.match(html, /Plan de ejecución|Generar runtime Dinahosting/);
  assert.match(html, /ACCESO SFTP PENDIENTE/);
  assert.doesNotMatch(html, /data-runtime-editor|Abrir aplicación/);
  assert.match(html, /data-dinahosting-action="run" disabled/);
  assert.match(html, /data-dinahosting-action="apply-profile"/);
  assert.match(html, /Acceso SFTP de esta sesión/);
  assert.match(html, /No modifica el YAML ni guarda secretos/);
  assert.equal((html.match(/data-dinahosting-action="apply-profile"/g) || []).length, 1);
  assert.match(html, /acceso SFTP.*no está aplicado/);
  assert.match(html, /Aplicar acceso a esta sesión/);
  assert.doesNotMatch(html, /Configura el destino del entorno inferido/);
  environment.profileError = 'Secreto no disponible: dinahosting.main.sftp.user';
  assert.match(ui.renderDinahosting('process'), /dinahosting.main.sftp.user/);
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'apply-profile' } });
  assert.equal(environment.reapplied, 'dinahosting');
  environment.profileError = '';
  assert.match(ui.renderDinahosting('config'), /data-runtime-editor/);
  assert.doesNotMatch(ui.renderDinahosting('config'), /data-dinahosting-action="apply-profile"/);
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'run' } });
  assert.equal(environment.calls.length, 0);
  environment.state = { ...snapshot, csrf: 'fixture' };
  await ui.refreshDinahosting();
  assert.match(ui.renderDinahosting('process'), /data-dinahosting-action="apply-profile"/);
  ui.renderDinahosting('process');
  await ui.dinahostingClick({ dataset: { dinahostingStep: 'runtime' } });
  environment.dirty = true;
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'run' } });
  assert.match(ui.renderDinahosting('process'), /Guarda la configuración/);
  assert.equal(environment.prepared.length, 0);
  environment.dirty = false;
  environment.preparationError = 'Faltan secretos: fixture.absent';
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'run' } });
  assert.match(ui.renderDinahosting('process'), /fixture.absent/);
  assert.equal(environment.calls.length, 0);
  environment.preparationError = '';
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'run' } });
  assert.deepEqual(
    environment.calls.map((call) => call.body),
    [{ step: 'runtime' }],
  );
  assert.ok(environment.prepared.every((destination) => destination === 'dinahosting'));
});

test('UI Dinahosting: Ejecutar plan prepara runtime y se detiene ante la primera intervención manual', async (t) => {
  const { controller } = await controllerFixture(t, { branchManaged: true });
  const snapshot = await controller.snapshot();
  const { ui, environment } = await dinahostingUI({ ...snapshot, csrf: 'fixture' });
  assert.match(
    ui.renderDinahosting('process'),
    /data-dinahosting-action="run-plan".*Ejecutar plan/,
  );
  environment.onPost = ({ body }) => {
    if (!body.step) return;
    environment.state.steps.find((step) => step.id === body.step).completed = { manual: false };
    environment.state.job = { step: body.step, status: 'passed' };
  };
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'run-plan' } });
  assert.deepEqual(
    environment.calls.map((call) => call.body.step),
    ['git-clean', 'prepare', 'dependencies', 'build', 'config', 'runtime', 'connect', 'compare'],
  );
  assert.deepEqual(environment.prepared, ['dinahosting']);
  assert.match(ui.renderDinahosting('process'), /Continuar plan|confirma/);
  assert.ok(
    !environment.calls.some((call) => call.body.confirmation || call.body.step === 'upload'),
  );
  // Al confirmar mantenimiento, el plan continúa directamente a upload y passenger sin volver a preguntar.
  environment.state.comparison = { id: 'reviewed-plan-id', entries: [] };
  environment.state.runtimeGeneration = {
    generation: 'Gen12345',
    runtimeFile: '/app/dev/.local/runtime/Gen12345/runtime.yaml',
    keyEnv: 'WEB_TEMPLATE_SECRETS_KEY',
    uploaded: false,
  };
  await ui.refreshDinahosting();
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'run' } });
  environment.onPost = ({ body }) => {
    if (!body.step) return;
    if (body.step === 'upload') environment.state.runtimeGeneration.uploaded = true;
    environment.state.steps.find((step) => step.id === body.step).completed = { manual: false };
    environment.state.job = { step: body.step, status: 'passed' };
  };
  await ui.dinahostingClick({ dataset: { dinahostingAction: 'confirm' } });
  assert.deepEqual(
    environment.calls.slice(8).map((call) => call.body.step),
    ['maintenance', 'upload', 'passenger'],
  );
  assert.equal(environment.calls[8].body.confirmation, 'confirmed');
  assert.equal(environment.calls[9].body.plan, 'reviewed-plan-id');
  assert.equal(environment.calls[9].body.confirmation, undefined);
});

test('Dinahosting: valida destinos separados, producción y rutas sin traversal', () => {
  assert.equal(validateTarget(settings).remoteDir, '/app/dev');
  assert.equal(validateTarget({ ...settings, branch: 'feature/preview' }).environment, 'dev');
  for (const change of [
    { remoteDir: '/' },
    { remoteDir: '/app/../data' },
    { remoteDir: '/app//dev' },
    { remoteDir: 'app/dev' },
    { host: 'sftp://fixture' },
    { port: '0' },
    { environment: 'main' },
    { url: 'http://fixture.example' },
    { url: 'https://user:password@fixture.example' },
    { fingerprint: 'unknown' },
    { secretFile: '/app/dev/start.cjs' },
    { secretFile: '/app/dev/config/secrets.enc.json' },
    { secretFile: '/private/../secrets.enc.json' },
    { secretFile: '/private//secrets.enc.json' },
  ])
    assert.throws(() => validateTarget({ ...settings, ...change }));
  assert.equal(validateTarget(settings).secretFile, '/app/dev/.local/secrets.enc.json');
  assert.equal(
    validateTarget({ ...settings, secretFile: '/private/dev/custom.enc.json' }).secretFile,
    '/private/dev/custom.enc.json',
  );
});
test('Dinahosting: manifest del bundle, identidad, contenido privado y enlaces rechazados', async () => {
  const { root, manifest } = await bundle();
  assert.equal(manifest.files.length, 10);
  await assert.rejects(packageManifest(root, { environment: 'main', revision }), /no corresponde/);
  await writeFile(resolve(root, 'release/node/config/private.yaml'), 'fixture-private-value');
  await assert.rejects(packageManifest(root, { environment: 'dev', revision }), /privada/);
  const second = await bundle();
  try {
    await symlink(
      resolve(second.root, 'release/node/config'),
      resolve(second.root, 'release/node/config/linked'),
      'junction',
    );
  } catch (error) {
    if (error.code === 'EPERM') return;
    throw error;
  }
  await assert.rejects(packageManifest(second.root, { environment: 'dev', revision }), /enlazada/);
});
test('Dinahosting: el manifiesto transporta el producto completo y rechaza entradas adicionales', async () => {
  const { root } = await bundle();
  const output = resolve(root, 'release/node');
  await writeFile(
    resolve(output, 'APPLICATION'),
    JSON.stringify({ mode: 'product', templateApi: 2 }),
  );
  await assert.rejects(
    packageManifest(root, { environment: 'dev', revision }),
    /producto está incompleto/,
  );
  const entries = [
    '_product/backend.cjs',
    '_product/definition.cjs',
    'product/config/base.yaml',
    ...['dev', 'main'].map((env) => `product/config/environments/${env}.yaml`),
    ...['local', 'dinahosting', 'aws'].map((dest) => `product/config/destinations/${dest}.yaml`),
  ];
  for (const file of entries) {
    await mkdir(dirname(resolve(output, file)), { recursive: true });
    await writeFile(resolve(output, file), 'public-fixture');
  }
  const manifest = await packageManifest(root, { environment: 'dev', revision });
  for (const file of entries) assert.ok(manifest.files.some((entry) => entry.path === file));
  await writeFile(resolve(output, 'product/config/extra.yaml'), 'excluded-fixture');
  await assert.rejects(packageManifest(root, { environment: 'dev', revision }), /no pertenece/);
});

test('Dinahosting: el manifiesto de producto incluye solo sus destinos declarados', async () => {
  const { root } = await bundle();
  const output = resolve(root, 'release/node');
  await writeFile(
    resolve(output, 'APPLICATION'),
    JSON.stringify({ mode: 'product', templateApi: 2, destinations: ['dinahosting'] }),
  );
  const entries = [
    '_product/backend.cjs',
    '_product/definition.cjs',
    'product/config/base.yaml',
    ...['dev', 'main'].map((env) => `product/config/environments/${env}.yaml`),
    'product/config/destinations/dinahosting.yaml',
  ];
  for (const file of entries) {
    await mkdir(dirname(resolve(output, file)), { recursive: true });
    await writeFile(resolve(output, file), 'public-fixture');
  }
  const manifest = await packageManifest(root, { environment: 'dev', revision });
  assert.deepEqual(
    manifest.files
      .filter((entry) => entry.path.includes('product/config/destinations/'))
      .map((entry) => entry.path),
    ['product/config/destinations/dinahosting.yaml'],
  );
  await writeFile(
    resolve(output, 'APPLICATION'),
    JSON.stringify({
      mode: 'product',
      templateApi: 2,
      destinations: ['dinahosting', 'dinahosting'],
    }),
  );
  await assert.rejects(packageManifest(root, { environment: 'dev', revision }), /API de producto/);
});

test('Dinahosting: comparación por hash, copia verificada, sin borrar extras ni leer privados remotos', async () => {
  const { manifest } = await bundle(),
    memory = memorySftp();
  memory.dirs.add('/app/dev/apps');
  memory.dirs.add('/app/dev/apps/backend');
  memory.dirs.add('/app/dev/apps/backend/dist');
  memory.files.set('/app/dev/start.cjs', Buffer.from('fixture-entry'));
  memory.files.set('/app/dev/apps/backend/dist/server.js', Buffer.from('fixture-changed'));
  memory.files.set('/app/dev/index.php', Buffer.from('fixture-legacy-php'));
  memory.files.set('/app/dev/.htaccess', Buffer.from('fixture-directives'));
  memory.files.set('/app/dev/tmp/restart.txt', Buffer.from('fixture-restart'));
  memory.files.set('/app/dev/secret-fixture.json', Buffer.from('fixture-private'));
  const plan = await comparePackage(memory.client, settings, manifest);
  assert.equal(plan.find((f) => f.path === 'start.cjs').action, 'same');
  assert.equal(plan.find((f) => f.path === 'apps/backend/dist/server.js').action, 'replace');
  assert.equal(plan.find((f) => f.path === 'index.php').action, 'extra');
  assert.equal(await uploadPackage(memory.client, settings, manifest, plan), 9);
  assert.equal(memory.writes.at(-1), '/app/dev/REVISION');
  for (const file of manifest.files)
    assert.equal(
      createHash('sha256')
        .update(memory.files.get('/app/dev/' + file.path))
        .digest('hex'),
      file.hash,
    );
  assert.equal(memory.files.get('/app/dev/.htaccess').toString(), 'fixture-directives');
  assert.equal(memory.files.get('/app/dev/index.php').toString(), 'fixture-legacy-php');
  assert.ok(
    !memory.reads.some(
      (p) => p.includes('secret-fixture') || p.includes('.htaccess') || p.includes('/tmp/'),
    ),
  );
});
test('Dinahosting: invalida plan con cambios remotos del mismo tamaño y bloquea enlaces sin escribir', async () => {
  const { manifest } = await bundle(),
    memory = memorySftp();
  memory.files.set('/app/dev/start.cjs', Buffer.from('fixture-aaaaa'));
  const plan = await comparePackage(memory.client, settings, manifest);
  memory.files.set('/app/dev/start.cjs', Buffer.from('fixture-bbbbb'));
  await assert.rejects(uploadPackage(memory.client, settings, manifest, plan), /ha cambiado/);
  assert.equal(memory.writes.length, 0);
  memory.links.add('/app/dev/config');
  await assert.rejects(comparePackage(memory.client, settings, manifest), /enlace/);
});
test('Dinahosting: primera instalación permite comparar, subir y cerrar limpieza cuando remoteDir todavía no existe', async () => {
  const { manifest } = await bundle(),
    memory = memorySftp();
  memory.dirs.delete('/app/dev');
  const plan = await comparePackage(memory.client, settings, manifest);
  assert.equal(plan.length, manifest.files.length);
  assert.ok(plan.every((entry) => entry.action === 'create'));
  assert.equal(await uploadPackage(memory.client, settings, manifest, plan), manifest.files.length);
  const cleanup = await removeExtraFiles(memory.client, settings, manifest, plan);
  assert.deepEqual(cleanup.deleted, []);
  assert.deepEqual(cleanup.failures, []);
  assert.ok(cleanup.entries.every((entry) => entry.action === 'same'));

  const racing = memorySftp();
  racing.dirs.delete('/app/dev');
  await assert.rejects(
    comparePackage(racing.client, settings, manifest, () => {
      racing.dirs.add('/app/dev');
    }),
    /carpeta remota cambió/,
  );
});
test('Dinahosting: pasos reales, orden, confirmaciones, exclusión mutua y credenciales fuera de snapshots/comandos', async (t) => {
  const { controller, memory, calls } = await controllerFixture(t);
  assert.throws(() => controller.launch('upload'), /anteriores/);
  await run(controller, 'prepare');
  await run(controller, 'dependencies');
  await run(controller, 'build');
  await run(controller, 'config');
  await run(controller, 'connect');
  memory.files.set('/app/dev/index.php', Buffer.from('fixture-legacy-php'));
  let state = await run(controller, 'compare');
  assert.ok(!state.steps.some((step) => step.id === 'clean-extras'));
  const plan = state.comparison.id;
  controller.launch('maintenance');
  state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  await run(controller, 'maintenance', { confirmation: 'confirmed', plan });
  controller.launch('upload', { plan: 'wrong' });
  state = await settle(controller);
  assert.equal(state.job.status, 'failed');
  assert.equal(memory.writes.length, 0);
  state = await run(controller, 'upload', { plan });
  assert.equal(memory.files.has('/app/dev/index.php'), false);
  assert.ok(
    state.logs.some((entry) => entry.text.includes('Extra eliminado y verificado: index.php')),
  );
  await run(controller, 'restart', { confirmation: 'confirmed' });
  await run(controller, 'smoke');
  await run(controller, 'accept', { confirmation: 'confirmed' });
  assert.equal(JSON.stringify(state).includes(settings.password), false);
  assert.equal(JSON.stringify(calls).includes('fixture-private'), false);
  controller.forget();
  state = await controller.snapshot();
  assert.equal(state.targets[0].hasCredentials, false);
  assert.equal(state.comparison, null);
  assert.equal(calls[1].env.WEB_TEMPLATE_DESTINATION, 'dinahosting');
  assert.equal(calls[1].env.WEB_TEMPLATE_ENVIRONMENT, 'dev');
});
test('Dinahosting: test no contiene subida y bloqueo de trabajo o checkout no acredita pasos', async (t) => {
  let release, started;
  const running = new Promise((resolve) => (started = resolve));
  const { controller } = await controllerFixture(t, {
    runner: async () =>
      new Promise((ok) => {
        release = ok;
        started();
      }),
  });
  controller.select({ process: 'test' });
  const state = await controller.snapshot();
  assert.ok(!state.steps.some((s) => ['maintenance', 'upload', 'restart'].includes(s.id)));
  await run(controller, 'prepare');
  controller.launch('build');
  await running;
  assert.throws(() => controller.configure(settings), /termine/);
  assert.throws(() => controller.renewAccess({}), /termine/);
  assert.throws(() => controller.select({ process: 'install' }), /termine/);
  release();
  await settle(controller);
});
test('Dinahosting HTTP: mismas defensas CSRF, body acotado y credenciales nunca recuperables', async (t) => {
  const { root, controller } = await controllerFixture(t);
  const local = {
    snapshot: async () => ({}),
    activity: () => ({ busy: false, running: false }),
    close: async () => {},
  };
  const assistant = createAssistantServer({
    root,
    controller: local,
    remoteController: controller,
  });
  await new Promise((ok) => assistant.server.listen(0, '127.0.0.1', ok));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const state = await (await fetch(origin + '/api/dinahosting/state')).json();
  assert.ok(!JSON.stringify(state).includes(settings.password));
  const send = (body, token = state.csrf, url = origin) =>
    fetch(origin + '/api/dinahosting/configure', {
      method: 'POST',
      headers: { Origin: url, 'Content-Type': 'application/json', 'X-CSRF-Token': token },
      body: JSON.stringify(body),
    });
  assert.equal((await send(settings, 'invalid')).status, 403);
  assert.equal((await send(settings, state.csrf, 'https://evil.example')).status, 403);
  assert.equal((await send({ ...settings, command: 'arbitrary' })).status, 400);
  assert.equal((await send({ ...settings, password: 'x'.repeat(5000) })).status, 413);
  assert.equal((await send(settings)).status, 400);
  const runRequest = (body, token = state.csrf) =>
    fetch(origin + '/api/dinahosting/run', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': token },
      body: JSON.stringify(body),
    });
  assert.equal(
    (
      await runRequest(
        { step: 'passenger', generation: 'fixture', password: 'fixture-generation-key-16' },
        'invalid',
      )
    ).status,
    403,
  );
  const rejected = await runRequest({ step: 'prepare', password: 'fixture-generation-key-16' });
  assert.equal(rejected.status, 400);
  assert.doesNotMatch(await rejected.text(), /fixture-generation-key-16/);
  for (const path of ['/dinahosting.js', '/vault.js'])
    assert.equal((await fetch(origin + path)).status, 200);
  assert.equal((await fetch(origin + '/sftp-runtime.mjs')).status, 404);
});

const vaultPassword = 'fictional-remote-password-16';
const cipher = (value = 'fictional-HMAC-value') =>
  encryptSecrets({ 'demo.signingKey': value }, vaultPassword);
const secretBody = (target, file, encoded) => ({
  target: target.id,
  encoded,
  version: file.version,
  reference: remoteSecretReference(target),
});
test('SFTP secretos: crea, descarga y reemplaza únicamente el sobre seleccionado; sin texto ni ficheros locales', async () => {
  const memory = memorySftp(),
    target = validateTarget(settings);
  const absent = await downloadSecrets(memory.client, target);
  assert.equal(absent.exists, false);
  const saved = await uploadSecrets(memory.client, target, secretBody(target, absent, cipher()));
  let file = await downloadSecrets(memory.client, target);
  assert.equal(file.version, saved.version);
  assert.equal(file.encoded.includes('fictional-HMAC-value'), false);
  await uploadSecrets(
    memory.client,
    target,
    secretBody(target, file, cipher('fictional-updated-value')),
  );
  file = await downloadSecrets(memory.client, target);
  assert.equal(
    decryptSecrets(file.encoded, vaultPassword)['demo.signingKey'],
    'fictional-updated-value',
  );
  assert.deepEqual([...memory.files.keys()], [target.secretFile]);
  assert.ok(memory.writes.every((path) => path.includes('/.local/') && path.endsWith('.enc.json')));
});
test('SFTP secretos: conflictos remotos y cambios de instalación bloquean la subida', async () => {
  const memory = memorySftp(),
    target = validateTarget(settings);
  memory.files.set(target.secretFile, Buffer.from(cipher()));
  const before = await downloadSecrets(memory.client, target);
  memory.files.set(target.secretFile, Buffer.from(cipher('fictional-external-edit')));
  await assert.rejects(
    uploadSecrets(memory.client, target, secretBody(target, before, cipher())),
    /remoto ha cambiado/,
  );
  await assert.rejects(
    uploadSecrets(
      memory.client,
      { ...target, host: 'other.example' },
      secretBody(target, before, cipher()),
    ),
    /instalación o la ruta/,
  );
  assert.equal(memory.writes.length, 0);
});
test('SFTP secretos: rechaza enlaces, texto sin cifrar y tamaños excesivos antes de leer', async () => {
  const memory = memorySftp(),
    target = validateTarget(settings);
  memory.links.add('/app/dev/.local');
  await assert.rejects(downloadSecrets(memory.client, target), /enlace/);
  memory.links.clear();
  memory.files.set(target.secretFile, Buffer.alloc(128 * 1024 + 1));
  await assert.rejects(downloadSecrets(memory.client, target), (e) => e.status === 413);
  assert.equal(memory.reads.length, 0);
  memory.files.set(target.secretFile, Buffer.from('{}'));
  await assert.rejects(downloadSecrets(memory.client, target), /sobre cifrado/);
});
test('SFTP secretos: fallo de transferencia o de reemplazo conserva el original y limpia el temporal', async () => {
  const memory = memorySftp(),
    target = validateTarget(settings),
    original = cipher();
  memory.files.set(target.secretFile, Buffer.from(original));
  const file = await downloadSecrets(memory.client, target);
  memory.client.posixRename = async () => {
    throw new Error('Unsupported extension');
  };
  await assert.rejects(
    uploadSecrets(memory.client, target, secretBody(target, file, cipher())),
    /reemplazo atómico/,
  );
  assert.equal(memory.files.get(target.secretFile).toString(), original);
  assert.deepEqual([...memory.files.keys()], [target.secretFile]);
  memory.client.put = async (_source, path) => {
    memory.files.set(path, Buffer.from('partial'));
    throw new Error('Connection lost');
  };
  await assert.rejects(
    uploadSecrets(memory.client, target, secretBody(target, file, cipher())),
    /Connection lost/,
  );
  assert.equal(memory.files.get(target.secretFile).toString(), original);
  assert.deepEqual([...memory.files.keys()], [target.secretFile]);
});
test('Dinahosting secretos: huella, credenciales, instalación seleccionada y exclusión mutua', async (t) => {
  const { controller, memory } = await controllerFixture(t);
  const profile = validateTarget(settings);
  const file = await controller.secrets({ target: settings.id });
  await controller.secrets(secretBody(profile, file, cipher()), true);
  assert.ok(memory.files.has(profile.secretFile));
  await assert.rejects(controller.secrets({ target: 'other' }), /seleccionada ha cambiado/);
  let release, started;
  const connected = new Promise((resolve) => (started = resolve));
  memory.client.connect = () =>
    new Promise((done) => {
      release = done;
      started();
    });
  const pending = controller.secrets({ target: settings.id });
  await connected;
  assert.equal(controller.activity().busy, true);
  assert.throws(() => controller.select({ process: 'test' }), /termine/);
  assert.throws(() => controller.configure(settings), /termine/);
  await assert.rejects(controller.secrets({ target: settings.id }), /termine/);
  release();
  await pending;
  controller.forget();
  await assert.rejects(
    controller.secrets({ target: settings.id }),
    /Desbloquea el almacén unificado/,
  );
  assert.ok(!JSON.stringify(await controller.snapshot()).includes('fictional-HMAC-value'));
  controller.configure({ ...settings, fingerprint: '' });
  await assert.rejects(controller.secrets({ target: settings.id }), /huella SSH/);
});
test('Dinahosting secretos HTTP: GET protegido, cuerpo limitado, destino fijado y contraseña excluida', async (t) => {
  const { root, controller } = await controllerFixture(t);
  const local = {
    snapshot: async () => ({}),
    close: async () => {},
    activity: () => ({ busy: false }),
  };
  const assistant = createAssistantServer({
    root,
    controller: local,
    remoteController: controller,
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const url = 'http://127.0.0.1:' + assistant.server.address().port;
  const { csrf } = await (await fetch(url + '/api/dinahosting/state')).json();
  const get = (suffix = '', headers = {}) =>
    fetch(url + '/api/dinahosting/secrets?target=dev' + suffix, {
      headers: { 'X-CSRF-Token': csrf, ...headers },
    });
  assert.equal((await get('', { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await get('', { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await get('&path=/private/other.enc.json')).status, 400);
  const file = await (await get()).json();
  const post = (body, headers = {}) =>
    fetch(url + '/api/dinahosting/secrets', {
      method: 'POST',
      headers: {
        Origin: url,
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrf,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  const profile = validateTarget(settings),
    body = secretBody(profile, file, cipher());
  assert.equal((await post({ ...body, password: vaultPassword })).status, 400);
  assert.equal((await post({ ...body, path: '/arbitrary.enc.json' })).status, 400);
  assert.equal((await post(body, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await post(body)).status, 200);
  assert.equal((await post(body)).status, 409);
  assert.equal((await post({ ...body, encoded: 'x'.repeat(151 * 1024) })).status, 413);
});

let ssh2;
try {
  ssh2 = createRequire(new URL('../utils/deploy-assistant/package.json', import.meta.url))('ssh2');
} catch {
  /* tool dependencies optional */
}
test(
  'SFTP real en loopback: huella obligatoria, rechazo de cambio de clave, autenticación y copia por put/get',
  { skip: !ssh2 && 'Instala las dependencias del asistente' },
  async (t) => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const key = ssh2.utils.parseKey(privateKey),
      sshFingerprint =
        'SHA256:' +
        createHash('sha256').update(key.getPublicSSH()).digest('base64').replace(/=$/, '');
    let authentications = 0;
    const memory = memorySftp(),
      connections = new Set();
    const { STATUS_CODE: C, OPEN_MODE: O } = ssh2.utils.sftp;
    const server = new ssh2.Server({ hostKeys: [privateKey] }, (client) => {
      connections.add(client);
      client.on('close', () => connections.delete(client));
      client.on('error', () => {});
      client.on('authentication', (ctx) => {
        authentications++;
        if (
          ctx.method === 'password' &&
          ctx.username === settings.username &&
          ctx.password === settings.password
        )
          ctx.accept();
        else ctx.reject();
      });
      client.on('ready', () =>
        client.on('session', (accept) =>
          accept().on('sftp', (accept) => {
            const sftp = accept(),
              handles = new Map();
            let next = 0;
            const attrs = (path) => ({
              mode: memory.dirs.has(path)
                ? 0o40755
                : memory.links.has(path)
                  ? 0o120777
                  : 0o100000 | (memory.modes.get(path) ?? 0o644),
              size: memory.files.get(path)?.length || 0,
              uid: 1000,
              gid: 1000,
              atime: 1,
              mtime: 1,
            });
            const stat = (id, path) => {
              if (memory.dirs.has(path) || memory.files.has(path) || memory.links.has(path))
                sftp.attrs(id, attrs(path));
              else sftp.status(id, C.NO_SUCH_FILE);
            };
            sftp
              .on('LSTAT', stat)
              .on('STAT', stat)
              .on('FSTAT', (id, h) => stat(id, handles.get(h.readUInt32BE())?.path));
            sftp.on('REALPATH', (id, path) =>
              sftp.name(id, [
                { filename: path === '.' ? '/app' : path, longname: '', attrs: attrs(path) },
              ]),
            );
            sftp.on('MKDIR', (id, path) => {
              memory.dirs.add(path);
              sftp.status(id, C.OK);
            });
            sftp.on('SETSTAT', (id, path, attrs) => {
              memory.modes.set(path, attrs.mode & 0o777);
              sftp.status(id, C.OK);
            });
            sftp.on('OPEN', (id, path, flags, attrs) => {
              if (flags & O.WRITE) {
                memory.files.set(path, Buffer.alloc(0));
                memory.modes.set(path, (attrs.mode ?? 0o644) & 0o777);
                memory.writes.push(path);
              } else if (!memory.files.has(path)) {
                sftp.status(id, C.NO_SUCH_FILE);
                return;
              }
              const h = Buffer.alloc(4);
              h.writeUInt32BE(next);
              handles.set(next++, { path });
              sftp.handle(id, h);
            });
            sftp.on('READ', (id, h, offset, length) => {
              const file = memory.files.get(handles.get(h.readUInt32BE()).path);
              if (offset >= file.length) sftp.status(id, C.EOF);
              else sftp.data(id, file.subarray(offset, offset + length));
            });
            sftp.on('WRITE', (id, h, offset, bytes) => {
              const path = handles.get(h.readUInt32BE()).path,
                old = memory.files.get(path),
                next = Buffer.alloc(Math.max(old.length, offset + bytes.length));
              old.copy(next);
              bytes.copy(next, offset);
              memory.files.set(path, next);
              sftp.status(id, C.OK);
            });
            sftp.on('RENAME', (id, source, dest) => {
              if (memory.files.has(dest)) sftp.status(id, C.FAILURE);
              else {
                memory.files.set(dest, memory.files.get(source));
                memory.modes.set(dest, memory.modes.get(source));
                memory.files.delete(source);
                sftp.status(id, C.OK);
              }
            });
            sftp.on('REMOVE', (id, path) => {
              memory.files.delete(path);
              sftp.status(id, C.OK);
            });
            sftp.on('OPENDIR', (id, path) => {
              if (!memory.dirs.has(path)) {
                sftp.status(id, C.NO_SUCH_FILE);
                return;
              }
              const h = Buffer.alloc(4);
              h.writeUInt32BE(next);
              handles.set(next++, { path, read: false });
              sftp.handle(id, h);
            });
            sftp.on('READDIR', (id, h) => {
              const handle = handles.get(h.readUInt32BE());
              if (!handle || handle.read) {
                sftp.status(id, C.EOF);
                return;
              }
              handle.read = true;
              const prefix = handle.path === '/' ? '/' : handle.path + '/';
              const names = [
                ...new Set([...memory.files.keys(), ...memory.dirs, ...memory.links]),
              ].filter(
                (entry) => entry.startsWith(prefix) && !entry.slice(prefix.length).includes('/'),
              );
              if (!names.length) {
                sftp.status(id, C.EOF);
                return;
              }
              sftp.name(
                id,
                names.map((entry) => ({
                  filename: entry.slice(prefix.length),
                  longname: entry.slice(prefix.length),
                  attrs: attrs(entry),
                })),
              );
            });
            sftp.on('CLOSE', (id, h) => {
              handles.delete(h.readUInt32BE());
              sftp.status(id, C.OK);
            });
          }),
        ),
      );
    });
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    t.after(async () => {
      for (const client of connections) client.end();
      await new Promise((ok) => server.close(ok));
    });
    const target = {
      ...settings,
      port: String(server.address().port),
      fingerprint: sshFingerprint,
    };
    assert.equal(await probeFingerprint(target), sshFingerprint);
    const bad = await defaultSftp();
    await assert.rejects(bad.connect(connectOptions({ ...target, fingerprint }, settings)));
    await bad.end().catch(() => {});
    const { controller } = await controllerFixture(t, { sftpFactory: defaultSftp });
    controller.configure({ ...target, fingerprint });
    controller.select({ process: 'uninstall' });
    await run(controller, 'prepare');
    await run(controller, 'retire', { confirmation: 'confirmed' });
    controller.launch('connect');
    const rejected = await settle(controller);
    assert.equal(rejected.job.status, 'failed');
    assert.ok(rejected.job.error.includes(`Esperada: ${fingerprint}`));
    assert.ok(rejected.job.error.includes(`Recibida: ${sshFingerprint}`));
    assert.equal(rejected.targets[0].fingerprint, fingerprint);
    assert.equal(authentications, 0, 'La consulta y los rechazos preceden a la autenticación');
    assert.deepEqual(memory.writes, []);
    const good = await defaultSftp();
    t.after(() => good.end());
    await good.connect(connectOptions(target, settings));
    assert.ok(authentications > 0);
    const { manifest } = await bundle();
    const plan = await comparePackage(good, target, manifest);
    assert.equal(await uploadPackage(good, target, manifest, plan), manifest.files.length);
    assert.equal(memory.files.get('/app/dev/ENVIRONMENT').toString(), 'dev');
    const secretTarget = validateTarget(target);
    const absent = await downloadSecrets(good, secretTarget);
    await uploadSecrets(good, secretTarget, secretBody(secretTarget, absent, cipher()));
    const remoteFile = await downloadSecrets(good, secretTarget);
    assert.equal(
      decryptSecrets(remoteFile.encoded, vaultPassword)['demo.signingKey'],
      'fictional-HMAC-value',
    );
    // This test server does not advertise OpenSSH's rename extension: replacement must fail safely.
    await assert.rejects(
      uploadSecrets(
        good,
        secretTarget,
        secretBody(secretTarget, remoteFile, cipher('replacement')),
      ),
      /reemplazo atómico/,
    );
    assert.equal(memory.files.get(secretTarget.secretFile).toString(), remoteFile.encoded);
    assert.equal([...memory.files.keys()].filter((path) => path.endsWith('.enc.json')).length, 1);
    const passenger = {
      runtimeFile: '/app/dev/.local/runtime/id/runtime.yaml',
      serverRuntimeFile: '/server/dev/.local/runtime/id/runtime.yaml',
      keyEnv: 'FIXTURE_KEY',
    };
    await configurePassenger(good, target, passenger, 'fixture-generation-key-16');
    assert.match(
      memory.files.get('/app/dev/.htaccess').toString(),
      /SetEnv WEB_TEMPLATE_DESTINATION dinahosting/,
    );
    await assert.rejects(
      configurePassenger(good, target, passenger, 'fixture-next-generation-key-16'),
      /atómicamente/,
    );
    assert.doesNotMatch(
      memory.files.get('/app/dev/.htaccess').toString(),
      /fixture-next-generation-key-16/,
    );
  },
);
