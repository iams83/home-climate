import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  DocumentConflictError,
  DocumentRequestMismatchError,
} from '../packages/extension-api/dist/backend.js';
export function repositoryContract(name, factory) {
  const key = (sort, partition = 'contract') => ({ partition, sort });
  test(name + ': transacciones atómicas, revisión, condiciones e idempotencia', async (t) => {
    const repository = await factory(t),
      requestId = randomUUID();
    const transaction = {
      requestId,
      operations: [
        { type: 'put', key: key('counter'), value: 1, expectedRevision: 0 },
        { type: 'put', key: key('event:001'), value: { seq: 1 }, expectedRevision: 0 },
      ],
    };
    await Promise.all([
      repository.transact(transaction),
      repository.transact(structuredClone(transaction)),
    ]);
    assert.equal((await repository.get(key('counter'))).revision, 1);
    await assert.rejects(
      repository.transact({
        ...transaction,
        operations: [{ ...transaction.operations[0], value: 2 }],
      }),
      DocumentRequestMismatchError,
    );
    await assert.rejects(
      repository.transact({
        requestId: randomUUID(),
        operations: [
          { type: 'put', key: key('event:002'), value: { seq: 2 }, expectedRevision: 0 },
          { type: 'put', key: key('counter'), value: 2, expectedRevision: 0 },
        ],
      }),
      DocumentConflictError,
    );
    assert.equal(await repository.get(key('event:002')), undefined);
    assert.equal((await repository.get(key('counter'))).value, 1);
    await repository.transact({
      requestId: randomUUID(),
      operations: [
        { type: 'check', key: key('counter'), expectedRevision: 1 },
        { type: 'delete', key: key('event:001'), expectedRevision: 1 },
      ],
    });
    assert.equal(await repository.get(key('event:001')), undefined);
    await repository.put(key('counter'), 2, { expectedRevision: 1 });
    await repository.transact(transaction);
    assert.equal(
      (await repository.get(key('counter'))).value,
      2,
      'Replaying a committed request cannot restore old state',
    );
    assert.equal(await repository.get(key('event:001')), undefined);
    await assert.rejects(
      repository.transact({
        requestId: randomUUID(),
        operations: [
          { type: 'put', key: key('same'), value: 1, expectedRevision: 0 },
          { type: 'delete', key: key('same'), expectedRevision: 0 },
        ],
      }),
      TypeError,
    );
    await assert.rejects(repository.put({ partition: 'test', sort: 123 }, {}), TypeError);
    await assert.rejects(
      repository.transact({
        requestId: randomUUID(),
        operations: Array.from({ length: 100 }, (_, i) => ({
          type: 'put',
          key: key('limit:' + i),
          value: 1,
          expectedRevision: 0,
        })),
      }),
      TypeError,
    );
    await assert.rejects(repository.put(key('oversized'), 'x'.repeat(384 * 1024)), TypeError);
    await assert.rejects(repository.put(key('sparse-array'), Array(1)), TypeError);
  });
  test(
    name + ': consultas ordenadas, rangos, aislamiento y cursor ligado a consulta',
    async (t) => {
      const repository = await factory(t);
      for (const sort of ['event:001', 'event:002', 'event:003', 'other:001'])
        await repository.put(key(sort), { sort }, { expectedRevision: 0 });
      await repository.put(key('event:000', 'other'), { private: true });
      await repository.put(key('event:000'), { expired: true }, { expiresAt: 1 });
      const first = await repository.query({ partition: 'contract', prefix: 'event:', limit: 2 });
      const collected = [...first.items];
      let cursor = first.cursor;
      while (cursor) {
        const page = await repository.query({
          partition: 'contract',
          prefix: 'event:',
          limit: 2,
          cursor,
        });
        collected.push(...page.items);
        cursor = page.cursor;
      }
      assert.deepEqual(
        collected.map((row) => row.key.sort),
        ['event:001', 'event:002', 'event:003'],
      );
      const descending = await repository.query({
        partition: 'contract',
        after: 'event:001',
        before: 'event:004',
        order: 'desc',
      });
      assert.deepEqual(
        descending.items.map((row) => row.key.sort),
        ['event:003', 'event:002'],
      );
      if (first.cursor) {
        await assert.rejects(
          repository.query({ partition: 'other', prefix: 'event:', cursor: first.cursor }),
          TypeError,
        );
        await assert.rejects(
          repository.query({ partition: 'contract', prefix: 'other:', cursor: first.cursor }),
          TypeError,
        );
      }
      await assert.rejects(
        repository.query({ partition: 'contract', cursor: 'tampered' }),
        TypeError,
      );
      assert.deepEqual(
        (await repository.query({ partition: 'contract', after: 'z', before: 'a' })).items,
        [],
      );
      assert.deepEqual((await repository.query({ partition: 'contract', before: '' })).items, []);
      assert.equal(
        (await repository.query({ partition: 'contract', after: '', prefix: 'other:' })).items[0]
          .key.sort,
        'other:001',
      );
    },
  );
  test(name + ': caducidad lógica, CAS y consumo único concurrente', async (t) => {
    const repository = await factory(t);
    const creations = await Promise.allSettled(
      Array.from({ length: 6 }, () => repository.put(key('cas'), {}, { expectedRevision: 0 })),
    );
    assert.equal(creations.filter((r) => r.status === 'fulfilled').length, 1);
    assert.ok(
      creations
        .filter((r) => r.status === 'rejected')
        .every((r) => r.reason instanceof DocumentConflictError),
    );
    const revisions = await Promise.all(
      Array.from({ length: 6 }, () => repository.put(key('count'), {})),
    );
    assert.deepEqual(
      revisions.sort((a, b) => a - b),
      [1, 2, 3, 4, 5, 6],
    );
    await repository.put(
      key('oauth'),
      { nonce: 'synthetic' },
      { expiresAt: Date.now() / 1000 + 60 },
    );
    assert.equal(
      (await Promise.all(Array.from({ length: 6 }, () => repository.consume(key('oauth'))))).filter(
        Boolean,
      ).length,
      1,
    );
    await repository.put(key('expired'), { old: true }, { expiresAt: 1 });
    assert.equal(await repository.get(key('expired')), undefined);
    assert.equal(
      await repository.put(key('expired'), { current: true }, { expectedRevision: 0 }),
      1,
    );
    await assert.rejects(repository.put(key('expired'), {}, { expiresAt: NaN }), TypeError);
    assert.equal((await repository.get(key('expired'))).value.current, true);
  });
}
