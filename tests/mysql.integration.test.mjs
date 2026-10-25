import { documentKey } from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { loadConfig } from '../packages/config/dist/index.js';
import { createServices } from '../apps/backend/dist/runtime.js';
import { ConflictError } from '../apps/backend/dist/ports.js';
import { checkExpiration } from './repository-expiration.mjs';
test(
  'MySQL/MariaDB real: caducidad, persistencia, carreras CAS y consumo entre pools',
  {
    skip: process.env.WEB_TEMPLATE_RUN_MYSQL_TESTS !== '1',
    timeout: 120000,
  },
  async () => {
    const config = loadConfig({ rootDir: resolve(import.meta.dirname, '..') });
    assert.equal(config.services.database.provider, 'mysql');
    const a = createServices(config).repository;
    const b = createServices(config).repository;
    let reopened;
    const prefix = `integration:${randomUUID()}`;
    const keys = [];
    const key = (suffix) => {
      const value = { partition: prefix, sort: suffix };
      keys.push(value);
      return value;
    };
    let failed = false;
    try {
      await checkExpiration(a);
      const cas = key('cas');
      const creations = await Promise.allSettled([
        a.put(documentKey(cas), { text: 'a' }, { expectedRevision: 0 }),
        b.put(documentKey(cas), { text: 'b' }, { expectedRevision: 0 }),
      ]);
      assert.equal(creations.filter((r) => r.status === 'fulfilled').length, 1);
      assert.ok(creations.find((r) => r.status === 'rejected').reason instanceof ConflictError);
      const updates = await Promise.allSettled([
        a.put(documentKey(cas), { text: 'a2' }, { expectedRevision: 1 }),
        b.put(documentKey(cas), { text: 'b2' }, { expectedRevision: 1 }),
      ]);
      assert.equal(updates.filter((r) => r.status === 'fulfilled').length, 1);
      assert.equal(updates.find((r) => r.status === 'fulfilled').value, 2);
      assert.ok(updates.find((r) => r.status === 'rejected').reason instanceof ConflictError);
      const unconditional = key('unconditional');
      const revisions = await Promise.all(
        Array.from({ length: 20 }, async (_, writer) => ({
          writer,
          revision: await (writer % 2 ? a : b).put(unconditional, { writer }),
        })),
      );
      assert.deepEqual(
        revisions.map((r) => r.revision).sort((x, y) => x - y),
        Array.from({ length: 20 }, (_, i) => i + 1),
      );
      assert.equal(
        (await a.get(documentKey(unconditional))).value.writer,
        revisions.find((r) => r.revision === 20).writer,
      );
      const oauth = key('oauth');
      await a.put(
        documentKey(oauth),
        { nonce: 'integration-test' },
        { expiresAt: Date.now() / 1000 + 600 },
      );
      const consumed = await Promise.all(
        Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).consume(oauth)),
      );
      assert.equal(consumed.filter(Boolean).length, 1);
      const exact = [key('Key'), key('key'), key('key ')];
      for (const [i, k] of exact.entries()) await a.put(documentKey(k), { i });
      for (const [i, k] of exact.entries()) assert.equal((await b.get(documentKey(k))).value.i, i);
      await a.close();
      reopened = createServices(config).repository;
      assert.equal((await reopened.get(documentKey(unconditional))).revision, 20);
      const first = key('query:001'),
        second = key('query:002'),
        atomic = key('atomic');
      const transaction = {
        requestId: randomUUID(),
        operations: [
          { type: 'put', key: first, value: { seq: 1 }, expectedRevision: 0 },
          { type: 'put', key: second, value: { seq: 2 }, expectedRevision: 0 },
          { type: 'put', key: atomic, value: { committed: true }, expectedRevision: 0 },
        ],
      };
      await Promise.all([reopened.transact(transaction), b.transact(transaction)]);
      const page = await b.query({ partition: prefix, prefix: 'query:', order: 'desc', limit: 1 });
      assert.equal(page.items[0].value.seq, 2);
      assert.ok(page.cursor);
      assert.equal(
        (
          await b.query({
            partition: prefix,
            prefix: 'query:',
            order: 'desc',
            limit: 1,
            cursor: page.cursor,
          })
        ).items[0].value.seq,
        1,
      );
      await assert.rejects(
        b.transact({
          requestId: randomUUID(),
          operations: [
            { type: 'delete', key: first, expectedRevision: 1 },
            { type: 'put', key: atomic, value: { committed: false }, expectedRevision: 0 },
          ],
        }),
        ConflictError,
      );
      assert.ok(await reopened.get(first));
      assert.equal(await reopened.get(documentKey(oauth)), undefined);
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      const cleanup = await Promise.allSettled(keys.map((k) => b.delete(documentKey(k))));
      const closed = await Promise.allSettled([a.close(), b.close(), reopened?.close()]);
      if (!failed && [...cleanup, ...closed].some((r) => r.status === 'rejected'))
        throw new Error('Falló la limpieza de la integración MySQL');
    }
  },
);
