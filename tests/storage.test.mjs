import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, symlink, cp, mkdir, readFile, rm } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { encryptSecrets, decryptSecrets, FileSecrets } from '../apps/backend/dist/secrets.js';
import { DiskFiles } from '../apps/backend/dist/files.js';
import { loadConfig } from '../packages/config/dist/index.js';
import { createServices } from '../apps/backend/dist/runtime.js';

test('ficheros configurados: rutas relativas a la aplicación y absolutas, cwd distinto y dos instalaciones', async (t) => {
  const directory = await mkdtemp(resolve(tmpdir(), 'template-file-paths-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = resolve(import.meta.dirname, '../config');
  for (const destination of ['local', 'dinahosting']) {
    for (const mode of ['relative', 'absolute']) {
      for (const instance of ['first', 'second']) {
        const rootDir = resolve(directory, destination, mode, instance, 'app');
        await mkdir(rootDir, { recursive: true });
        await cp(source, resolve(rootDir, 'config'), { recursive: true });
        const homeDir = destination === 'dinahosting' ? resolve(rootDir, '../runtime') : rootDir;
        const fileDirectory = resolve(homeDir, '../private/files');
        const privateFile = resolve(rootDir, 'test-profile.yaml');
        const configured = mode === 'absolute' ? fileDirectory : '../private/files';
        await writeFile(
          privateFile,
          `${destination === 'dinahosting' ? `app:\n  homeDir: ${JSON.stringify(homeDir)}\n` : ''}services:\n  files:\n    provider: local\n    directory: ${JSON.stringify(configured)}\n`,
        );
        const config = loadConfig({
          rootDir,
          privateFile,
          destination,
          environment: 'dev',
          env: {},
        });
        assert.equal(config.services.files.directory, fileDirectory);
        const services = createServices(config);
        try {
          assert.equal(await services.files.get('user/demo.txt'), undefined);
          await services.files.put('user/demo.txt', Buffer.from(instance));
          assert.equal(
            (await readFile(resolve(fileDirectory, 'user/demo.txt'))).toString(),
            instance,
          );
          assert.equal(
            Buffer.from(
              await new DiskFiles(relative(process.cwd(), fileDirectory)).get('user/demo.txt'),
            ).toString(),
            instance,
          );
          await assert.rejects(services.files.put('../escape', Buffer.from('x')));
          await services.files.delete('user/demo.txt');
          assert.equal(await services.files.get('user/demo.txt'), undefined);
        } finally {
          await services.repository.close();
        }
      }
    }
  }
});
test('AES GCM: aleatoriedad, autenticidad, clave errónea y lectura por nombre', async () => {
  const values = { 'demo.signingKey': 'private-value' },
    key = 'long-private-test-password';
  const a = encryptSecrets(values, key),
    b = encryptSecrets(values, key);
  assert.notEqual(a, b);
  assert.ok(!a.includes('private-value'));
  assert.deepEqual(decryptSecrets(a, key), values);
  assert.throws(() => decryptSecrets(a, 'wrong-password-long-enough'));
  const e = JSON.parse(a);
  e.tag = Buffer.alloc(16).toString('base64');
  assert.throws(() => decryptSecrets(JSON.stringify(e), key));
  const dir = await mkdtemp(resolve(tmpdir(), 'template-secret-')),
    path = resolve(dir, 'secrets.enc.json');
  await writeFile(path, a);
  const store = new FileSecrets(path, 'KEY', { KEY: key });
  assert.equal(await store.get('demo.signingKey'), 'private-value');
  await assert.rejects(store.get('unknown'));
});
test('disco: persistencia entre instancias, borrado y traversal', async () => {
  const dir = await mkdtemp(resolve(tmpdir(), 'template-disk-'));
  const a = new DiskFiles(dir),
    b = new DiskFiles(dir);
  assert.equal(await a.get('user/demo.txt'), undefined);
  await a.put('user/demo.txt', Buffer.from('hola'));
  assert.equal(Buffer.from(await b.get('user/demo.txt')).toString(), 'hola');
  for (const key of ['../escape', '/absolute', 'user/../../escape', 'user\\file', 'user/.'])
    await assert.rejects(a.put(key, Buffer.from('x')));
  await b.delete('user/demo.txt');
  assert.equal(await a.get('user/demo.txt'), undefined);
});
test('disco rechaza symlink en directorio intermedio', async (t) => {
  const dir = await mkdtemp(resolve(tmpdir(), 'template-link-')),
    outside = await mkdtemp(resolve(tmpdir(), 'template-outside-'));
  try {
    await symlink(outside, resolve(dir, 'user'), 'junction');
  } catch (error) {
    if (error.code === 'EPERM') {
      t.skip('Windows no permite crear enlace');
      return;
    }
    throw error;
  }
  await assert.rejects(new DiskFiles(dir).put('user/demo.txt', Buffer.from('x')));
});
