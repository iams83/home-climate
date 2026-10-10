import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { NedbRepository } from '../apps/backend/dist/nedb-repository.js';
import { ConflictError } from '../apps/backend/dist/ports.js';
import { checkExpiration } from './repository-expiration.mjs';

test('NeDB: matriz de caducidad en escrituras, lectura y consumo', async (t) => {
  const { file } = await fixture(t);
  const repository = new NedbRepository(file);
  try {
    await checkExpiration(repository);
  } finally {
    await repository.close();
  }
});

async function fixture(t) {
  const directory = await mkdtemp(resolve(tmpdir(), 'template-nedb-'));
  const file = resolve(directory, 'web-template-project-dev.db');
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { file, directory };
}

test('NeDB: persistencia, revisión, sustitución de caducidad y borrado tras reabrir', async (t) => {
  const { file } = await fixture(t);
  const a = new NedbRepository(file);
  const value = { text: 'local', nested: { enabled: true } };
  try {
    assert.equal(
      await a.put('note:alice', value, { expectedRevision: 0, expiresAt: Date.now() / 1000 + 60 }),
      1,
    );
    value.nested.enabled = false;
    assert.equal((await a.get('note:alice')).value.nested.enabled, true);
    assert.equal(await a.put('note:alice', { text: 'saved' }, { expectedRevision: 1 }), 2);
  } finally {
    await a.close();
  }
  const b = new NedbRepository(file);
  try {
    assert.deepEqual(await b.get('note:alice'), { value: { text: 'saved' }, revision: 2 });
    await b.delete('note:alice');
    assert.equal(await b.get('note:alice'), undefined);
  } finally {
    await b.close();
  }
  const c = new NedbRepository(file);
  try {
    assert.equal(await c.get('note:alice'), undefined);
  } finally {
    await c.close();
  }
});

test('NeDB: carreras CAS, revisiones consecutivas y consumo único', async (t) => {
  const { file } = await fixture(t);
  const repository = new NedbRepository(file);
  try {
    const writes = await Promise.allSettled(
      Array.from({ length: 12 }, () => repository.put('note', {}, { expectedRevision: 0 })),
    );
    assert.equal(writes.filter((r) => r.status === 'fulfilled').length, 1);
    for (const r of writes.filter((r) => r.status === 'rejected'))
      assert.ok(r.reason instanceof ConflictError);
    const revisions = await Promise.all(
      Array.from({ length: 12 }, () => repository.put('counter', {})),
    );
    assert.deepEqual(
      revisions,
      Array.from({ length: 12 }, (_, i) => i + 1),
    );
    await repository.put('oauth:state', { nonce: 'test' }, { expiresAt: Date.now() / 1000 + 60 });
    const results = await Promise.all(
      Array.from({ length: 12 }, () => repository.consume('oauth:state')),
    );
    assert.equal(results.filter(Boolean).length, 1);
    await repository.put('expired', {}, { expiresAt: 0 });
    assert.equal(await repository.get('expired'), undefined);
    await repository.put('expired-consume', {}, { expiresAt: 1 });
    assert.equal(await repository.consume('expired-consume'), undefined);
    await assert.rejects(repository.put('missing', {}, { expectedRevision: 1 }), ConflictError);
    assert.equal(await repository.put('after-error', {}), 1);
  } finally {
    await repository.close();
  }
});

test('NeDB: bloquea otro propietario, permite otras bases y libera el fichero al cerrar', async (t) => {
  const { file, directory } = await fixture(t);
  const a = new NedbRepository(file),
    b = new NedbRepository(file);
  const main = new NedbRepository(resolve(directory, 'web-template-project-main.db'));
  try {
    await a.put('note', { owner: 'dev' });
    await assert.rejects(b.get('note'), /un solo proceso/);
    await main.put('note', { owner: 'main' });
    assert.equal((await a.get('note')).value.owner, 'dev');
    assert.equal((await main.get('note')).value.owner, 'main');
    const module = new URL('../apps/backend/dist/nedb-repository.js', import.meta.url).href;
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import {NedbRepository} from ${JSON.stringify(module)}; const r = new NedbRepository(${JSON.stringify(file)}); try { await r.get('note'); process.exitCode=1; } catch(e) { if(!e.message.includes('un solo proceso')) process.exitCode=2; } finally {await r.close();}`,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const exit = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    assert.equal(exit, 0, stderr);
    await a.close();
    assert.equal((await b.get('note')).value.owner, 'dev');
    await assert.rejects(a.get('note'), /cerrado/);
  } finally {
    await a.close();
    await b.close();
    await main.close();
  }
});

test('NeDB: una carga corrupta no descarta datos y libera el bloqueo para reintentar', async (t) => {
  const { file } = await fixture(t);
  const bad = 'this is not a database\n';
  await writeFile(file, bad);
  const repository = new NedbRepository(file);
  try {
    await assert.rejects(repository.get('note'));
    assert.equal(await readFile(file, 'utf8'), bad);
    await writeFile(file, '');
    await repository.put('note', { recovered: true });
    const pending = repository.put('pending', {});
    await repository.close();
    assert.equal(await pending, 1);
    await repository.close();
  } finally {
    await repository.close();
  }
});
