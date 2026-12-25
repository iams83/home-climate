import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, readdir, mkdir, symlink, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { encryptSecrets, decryptSecrets } from '../apps/backend/dist/secrets.js';
import { writeConfiguration } from './config-fixture.mjs';
import {
  createLocalSecretStore,
  secretFileReference,
} from '../utils/deploy-assistant/local-secrets.mjs';
import { createAssistantServer } from '../utils/deploy-assistant/server.mjs';
import {
  createLocalController,
  publicEnvironment,
} from '../utils/deploy-assistant/local-runtime.mjs';

const password = 'fictional-test-password-16';
const envelope = () => encryptSecrets({ 'demo.signingKey': 'fictional-test-value' }, password);
async function fixture(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'local-secret-store-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = resolve(root, 'local/secrets.enc.json');
  const store = createLocalSecretStore({ resolveFile: async () => path });
  return { root, path, store };
}
const edit = (file, encoded) => ({
  encoded,
  version: file.version,
  reference: secretFileReference(file.path),
});

test('secretos locales: crea y reemplaza sobres en la ruta configurada; no guarda texto ni temporales', async (t) => {
  const { path, store } = await fixture(t);
  const absent = await store.load();
  assert.equal(absent.exists, false);
  const first = envelope();
  const saved = await store.save(edit(absent, first));
  const loaded = await store.load();
  assert.equal(loaded.encoded, first);
  assert.equal(saved.version, loaded.version);
  const next = encryptSecrets({ 'demo.signingKey': 'fictional-replacement' }, password);
  await store.save(edit(loaded, next));
  assert.deepEqual(decryptSecrets(await readFile(path, 'utf8'), password), {
    'demo.signingKey': 'fictional-replacement',
  });
  assert.deepEqual(await readdir(resolve(path, '..')), ['secrets.enc.json']);
});

test('secretos locales: rechaza versiones externas, cambios de perfil y guardados simultáneos', async (t) => {
  const { root, path, store } = await fixture(t);
  const first = await store.load();
  const results = await Promise.allSettled([
    store.save(edit(first, envelope())),
    store.save(edit(first, envelope())),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter((r) => r.status === 'rejected')[0].reason.status, 409);
  const loaded = await store.load();
  await writeFile(path, envelope());
  await assert.rejects(store.save(edit(loaded, envelope())), /cambiado fuera/);
  let configured = path;
  const dynamic = createLocalSecretStore({ resolveFile: async () => configured });
  const prior = await dynamic.load();
  configured = resolve(root, 'other/secrets.enc.json');
  await assert.rejects(dynamic.save(edit(prior, envelope())), /ruta configurada ha cambiado/);
  assert.equal((await dynamic.load()).exists, false);
});

test('secretos locales: límites, formatos inválidos, directorios y proveedor sin fichero', async (t) => {
  const { path, store } = await fixture(t);
  const file = await store.load();
  for (const encoded of [
    '{}',
    JSON.stringify({ 'demo.signingKey': 'plaintext' }),
    envelope().replace('scrypt', 'unknown'),
  ])
    await assert.rejects(store.save(edit(file, encoded)), /sobre cifrado/);
  await assert.rejects(store.save(edit(file, 'x'.repeat(128 * 1024 + 1))), (e) => e.status === 413);
  await mkdir(resolve(path, '..'), { recursive: true });
  await writeFile(path, JSON.stringify({ 'demo.signingKey': 'fictional-plaintext' }));
  await assert.rejects(store.load(), /sobre cifrado/);
  await rm(path);
  await mkdir(path, { recursive: true });
  await assert.rejects(store.load(), /fichero regular/);
  await assert.rejects(
    createLocalSecretStore({ resolveFile: async () => null }).load(),
    /no utiliza secretos/,
  );
});

test('secretos locales HTTP: token también en lectura, origen, ruta fija y sin exposición de valores', async (t) => {
  const { root, store, path } = await fixture(t);
  const controller = { snapshot: async () => ({}), close: async () => {} };
  const remoteController = { activity: () => ({ busy: false }), close: async () => {} };
  const app = createAssistantServer({ root, controller, remoteController, secretStore: store });
  await new Promise((done) => app.server.listen(0, '127.0.0.1', done));
  t.after(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const { csrf } = await (await fetch(url + '/api/local/state')).json();
  const get = (headers = {}) =>
    fetch(url + '/api/vault/state', { headers: { 'X-CSRF-Token': csrf, ...headers } });
  assert.equal((await get({ 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await get({ Origin: 'http://evil.example' })).status, 403);
  const file = await (await get()).json();
  assert.equal(file.path, path);
  assert.equal(file.exists, false);
  const post = (endpoint, body, headers = {}) =>
    fetch(url + endpoint, {
      method: 'POST',
      headers: {
        Origin: url,
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrf,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  assert.equal((await post('/api/vault/create', { password, path: 'another-file' })).status, 400);
  assert.equal(
    (await post('/api/vault/create', { password }, { Origin: 'http://evil.example' })).status,
    403,
  );
  // Retired /api/local/secrets endpoint is removed.
  assert.equal((await post('/api/local/secrets', {})).status, 404);
  const created = await post('/api/vault/create', { password });
  assert.equal(created.status, 200);
  const cookie = created.headers.get('set-cookie').split(';')[0];
  const added = await post(
    '/api/vault/entries',
    { action: 'put', name: 'test.large', value: 'x'.repeat(24000), persist: 'true' },
    { Cookie: cookie },
  );
  assert.equal(added.status, 200);
  const current = await (await get({ Cookie: cookie })).json();
  assert.deepEqual(current.names, ['test.large']);
  assert.equal(JSON.stringify(current).includes('xxxxxxxx'), false);
  assert.equal(
    (
      await post(
        '/api/vault/entries',
        { action: 'put', name: 'too.big', value: 'x'.repeat(151 * 1024) },
        { Cookie: cookie },
      )
    ).status,
    413,
  );
});

test('launcher: calcula el sobre local por entorno, rechaza rutas privadas y bloquea modo público', async (t) => {
  const { root } = await fixture(t);
  const repository = resolve(import.meta.dirname, '..');
  await writeConfiguration(root);
  await cp(resolve(repository, 'packages/config/dist'), resolve(root, 'packages/config/dist'), {
    recursive: true,
  });
  // Runtime imports from the fixture resolve dependencies via an explicit symlink, never private data.
  await symlink(
    resolve(repository, 'node_modules'),
    resolve(root, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  let branch = 'dev';
  const options = {
    root,
    env: publicEnvironment(),
    checkout: async () => ({ branch, sha: 'a'.repeat(40), dirty: false, revision: 'a'.repeat(40) }),
  };
  const controller = createLocalController(options);
  t.after(() => controller.close());
  assert.equal(await controller.secretFile(), resolve(root, '.local/dev/local/secrets.enc.json'));
  branch = 'main';
  assert.equal(await controller.secretFile(), resolve(root, '.local/main/local/secrets.enc.json'));
  const privateFile = resolve(root, 'fixture-private.yaml');
  await writeFile(
    privateFile,
    `services:\n  secrets:\n    provider: file\n    file: '${resolve(root, 'custom/custom.enc.json').replace(/\\/g, '/')}'\n    keyEnv: TEST_KEY\n`,
  );
  const alternate = createLocalController({
    ...options,
    env: {
      ...publicEnvironment(),
      WEB_TEMPLATE_PRIVATE_DIR: resolve(root, 'custom'),
      WEB_TEMPLATE_PRIVATE_CONFIG: privateFile,
    },
  });
  t.after(() => alternate.close());
  alternate.configure('main', {
    'config.privatefile': privateFile,
  });
  await assert.rejects(alternate.secretFile(), /No se pudo resolver el fichero configurado/);
});
