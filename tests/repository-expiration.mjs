import { documentKey } from './helpers.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
// El TTL físico puede limpiar antes o después de leer: el contrato visible es el mismo.
export async function checkExpiration(repository) {
  const prefix = `expiration:${randomUUID()}`;
  const future = Math.floor(Date.now() / 1000) + 600;
  const keys = [];
  try {
    for (const mode of ['unconditional', 'create', 'update']) {
      for (const expiresAt of [undefined, 0, 1, future]) {
        const key = `${prefix}:${mode}:${expiresAt}`;
        keys.push(key);
        if (mode === 'update')
          await repository.put(
            documentKey(key),
            { text: 'previous' },
            { expiresAt: future, expectedRevision: 0 },
          );
        const options = {
          ...(expiresAt !== undefined ? { expiresAt } : {}),
          ...(mode === 'unconditional' ? {} : { expectedRevision: mode === 'create' ? 0 : 1 }),
        };
        const revision = await repository.put(documentKey(key), { text: 'current' }, options);
        assert.equal(revision, mode === 'update' ? 2 : 1);
        const expired = expiresAt !== undefined && expiresAt <= Date.now() / 1000;
        for (const method of ['get', 'consume']) {
          const record = await repository[method](documentKey(key));
          if (expired) assert.equal(record, undefined, `${mode}/${expiresAt}/${method}`);
          else {
            assert.deepEqual(record.value, { text: 'current' });
            assert.equal(record.revision, revision);
            assert.equal(record.expiresAt, expiresAt);
          }
        }
        assert.equal(await repository.consume(documentKey(key)), undefined);
      }
      for (const [index, expiresAt] of [
        NaN,
        Infinity,
        -Infinity,
        1e20,
        -1e20,
        null,
        '0',
      ].entries()) {
        const key = `${prefix}:${mode}:invalid:${index}`;
        keys.push(key);
        if (mode !== 'create')
          await repository.put(
            documentKey(key),
            { text: 'preserved' },
            { expiresAt: future, expectedRevision: 0 },
          );
        const previous = await repository.get(documentKey(key));
        await assert.rejects(
          repository.put(
            documentKey(key),
            { text: 'invalid' },
            {
              expiresAt,
              ...(mode === 'unconditional' ? {} : { expectedRevision: mode === 'create' ? 0 : 1 }),
            },
          ),
          TypeError,
        );
        assert.deepEqual(await repository.get(documentKey(key)), previous);
      }
    }
  } finally {
    for (const key of keys) await repository.delete(documentKey(key));
  }
}
