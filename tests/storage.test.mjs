import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, symlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { encryptSecrets, decryptSecrets, FileSecrets } from '../apps/backend/dist/secrets.js';
import { DiskFiles } from '../apps/backend/dist/files.js';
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
