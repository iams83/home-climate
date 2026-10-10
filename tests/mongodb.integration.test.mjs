import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../packages/config/dist/index.js';
import { createServices } from '../apps/backend/dist/runtime.js';
import { resolve } from 'node:path';
import { checkExpiration } from './repository-expiration.mjs';
test(
  'MongoDB real de Dinahosting: persistencia, CAS y consumo',
  { skip: process.env.WEB_TEMPLATE_RUN_MONGODB_TESTS !== '1' },
  async () => {
    const c = loadConfig({
      rootDir: resolve(import.meta.dirname, '..'),
      destination: 'dinahosting',
    });
    assert.equal(c.services.database.provider, 'mongodb');
    const a = createServices(c),
      b = createServices(c),
      key = `integration:${randomUUID()}`;
    try {
      await checkExpiration(a.repository);
      await a.repository.put(key, { text: 'one' }, { expectedRevision: 0 });
      assert.equal((await b.repository.get(key)).value.text, 'one');
      await assert.rejects(a.repository.put(key, { text: 'conflict' }, { expectedRevision: 0 }));
      assert.equal(await b.repository.put(key, { text: 'two' }, { expectedRevision: 1 }), 2);
      const results = await Promise.all([a.repository.consume(key), b.repository.consume(key)]);
      assert.equal(results.filter(Boolean).length, 1);
    } finally {
      await a.repository.delete(key);
      await a.repository.close();
      await b.repository.close();
    }
  },
);
