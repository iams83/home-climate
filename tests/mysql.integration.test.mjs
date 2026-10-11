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
      const value = `${prefix}:${suffix}`;
      keys.push(value);
      return value;
    };
    let failed = false;
    try {
      await checkExpiration(a);
      const cas = key('cas');
      const creations = await Promise.allSettled([
        a.put(cas, { text: 'a' }, { expectedRevision: 0 }),
        b.put(cas, { text: 'b' }, { expectedRevision: 0 }),
      ]);
      assert.equal(creations.filter((r) => r.status === 'fulfilled').length, 1);
      assert.ok(creations.find((r) => r.status === 'rejected').reason instanceof ConflictError);
      const updates = await Promise.allSettled([
        a.put(cas, { text: 'a2' }, { expectedRevision: 1 }),
        b.put(cas, { text: 'b2' }, { expectedRevision: 1 }),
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
        (await a.get(unconditional)).value.writer,
        revisions.find((r) => r.revision === 20).writer,
      );
      const oauth = key('oauth');
      await a.put(oauth, { nonce: 'integration-test' }, { expiresAt: Date.now() / 1000 + 600 });
      const consumed = await Promise.all(
        Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).consume(oauth)),
      );
      assert.equal(consumed.filter(Boolean).length, 1);
      const exact = [key('Key'), key('key'), key('key ')];
      for (const [i, k] of exact.entries()) await a.put(k, { i });
      for (const [i, k] of exact.entries()) assert.equal((await b.get(k)).value.i, i);
      await a.close();
      reopened = createServices(config).repository;
      assert.equal((await reopened.get(unconditional)).revision, 20);
      assert.equal(await reopened.get(oauth), undefined);
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      const cleanup = await Promise.allSettled(keys.map((k) => b.delete(k)));
      const closed = await Promise.allSettled([a.close(), b.close(), reopened?.close()]);
      if (!failed && [...cleanup, ...closed].some((r) => r.status === 'rejected'))
        throw new Error('Falló la limpieza de la integración MySQL');
    }
  },
);
