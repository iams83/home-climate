import test from 'node:test';
import assert from 'node:assert/strict';
import { MongoRepository } from '../apps/backend/dist/repository.js';
import { checkExpiration } from './repository-expiration.mjs';

test('MongoDB: matriz de caducidad en escrituras, lectura y consumo (colección simulada)', async (t) => {
  const records = new Map();
  const matches = (query) => {
    const record = records.get(query._id);
    return record && (query.revision === undefined || record.revision === query.revision);
  };
  const update = (key, changes) => {
    const record = records.get(key) ?? { _id: key, revision: 0 };
    Object.assign(record, structuredClone(changes.$set));
    for (const field of Object.keys(changes.$unset ?? {})) delete record[field];
    record.revision += changes.$inc.revision;
    if (record.expiresAt !== undefined) assert.ok(record.expiresAt instanceof Date);
    records.set(key, record);
    return structuredClone(record);
  };
  const collection = {
    async findOne(query) {
      return matches(query) ? structuredClone(records.get(query._id)) : null;
    },
    async insertOne(record) {
      if (records.has(record._id)) throw Object.assign(new Error(), { code: 11000 });
      records.set(record._id, structuredClone(record));
    },
    async updateOne(query, changes) {
      if (!matches(query)) return { matchedCount: 0 };
      update(query._id, changes);
      return { matchedCount: 1 };
    },
    async findOneAndUpdate(query, changes, options) {
      assert.equal(options.upsert, true);
      assert.equal(options.returnDocument, 'after');
      return update(query._id, changes);
    },
    async findOneAndDelete(query) {
      const record = records.get(query._id);
      records.delete(query._id);
      return structuredClone(record) ?? null;
    },
    async deleteOne(query) {
      records.delete(query._id);
    },
  };
  const repository = new MongoRepository(
    { get: async () => assert.fail('No se conecta a MongoDB') },
    'test',
    'test',
  );
  t.mock.method(repository, 'collection', async () => collection);
  await checkExpiration(repository);
  assert.equal(records.size, 0);
});
