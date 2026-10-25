import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { SqliteRepository } from '../apps/backend/dist/sqlite-repository.js';
import { repositoryContract } from './documents-contract.mjs';
import { checkExpiration } from './repository-expiration.mjs';
const key = { partition: 'persist', sort: 'note' };
async function fixture(t) {
  const folder = await mkdtemp(resolve(tmpdir(), 'documents-sqlite-'));

  return resolve(folder, 'documents.sqlite');
}
repositoryContract('SQLite real', async (t) => {
  const path = await fixture(t),
    repo = new SqliteRepository(path);
  t.after(async () => {
    await repo.close();
    await rm(dirname(path), { recursive: true, force: true });
  });
  return repo;
});
test('SQLite: dos conexiones, reapertura y consumo conservan datos y revisiones', async (t) => {
  const path = await fixture(t),
    a = new SqliteRepository(path),
    b = new SqliteRepository(path);
  t.after(async () => {
    await Promise.all([a.close(), b.close()]);
    await rm(dirname(path), { recursive: true, force: true });
  });
  await a.put(key, { text: 'saved' }, { expectedRevision: 0 });
  assert.equal((await b.get(key)).value.text, 'saved');
  await a.close();
  await b.put(key, { text: 'updated' }, { expectedRevision: 1 });
  await b.close();
  const c = new SqliteRepository(path);
  assert.equal((await c.consume(key)).revision, 2);
  assert.equal(await c.get(key), undefined);
  await c.close();
});
test('SQLite: matriz TTL y fichero corrupto conservado sin pérdida silenciosa', async (t) => {
  const path = await fixture(t),
    bad = 'this is not a database\n';
  await writeFile(path, bad);
  const broken = new SqliteRepository(path);
  await assert.rejects(broken.get(key));
  assert.equal(await readFile(path, 'utf8'), bad);
  await broken.close();
  await rm(dirname(path), { recursive: true, force: true });
  const repo = new SqliteRepository(':memory:');
  t.after(() => repo.close());
  await checkExpiration(repo);
});
