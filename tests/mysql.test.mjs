import test from 'node:test';
import assert from 'node:assert/strict';
import { MysqlRepository } from '../apps/backend/dist/mysql-repository.js';
import { repositoryContract } from './documents-contract.mjs';
import { mysqlFixture } from './mysql-fixture.mjs';
import { checkExpiration } from './repository-expiration.mjs';
const key = { partition: 'test', sort: 'note' };
const make = (
  fixture,
  uri = 'mariadb://fictional-user:fictional-password@db.invalid/fixture?ssl=true',
) =>
  new MysqlRepository(
    {
      async get() {
        return uri;
      },
    },
    '${secret.mysql.connection}',
    'fixture',
    2,
    fixture.makePool,
  );
repositoryContract('MySQL transporte simulado', async (t) => {
  const repo = make(mysqlFixture());
  t.after(() => repo.close());
  return repo;
});
test('MySQL: TTL, configuración TLS y liberación tras rollback', async (t) => {
  const fixture = mysqlFixture(),
    repo = make(fixture);
  t.after(() => repo.close());
  await checkExpiration(repo);
  assert.equal(fixture.options.ssl, true);
  assert.equal(fixture.options.connectionLimit, 2);
  assert.ok(fixture.calls.includes('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE'));
  fixture.failOnce((sql) => sql.startsWith('INSERT'), new Error('synthetic failed write'));
  await assert.rejects(repo.put(key, { text: 'failed' }));
  assert.equal(await repo.get(key), undefined);
  assert.equal(await repo.put(key, { text: 'ok' }), 1);
});
test('MySQL: un COMMIT confirmado por el recibo no se ejecuta otra vez tras perder la respuesta', async (t) => {
  const fixture = mysqlFixture(),
    repo = make(fixture);
  t.after(() => repo.close());
  fixture.loseNextCommit();
  await repo.transact({
    requestId: 'lost-response',
    operations: [{ type: 'put', key, value: { once: true }, expectedRevision: 0 }],
  });
  assert.equal((await repo.get(key)).revision, 1);
  assert.equal(
    fixture.calls.filter((sql) => sql.startsWith('INSERT') && sql.includes('VALUES')).length,
    2,
  );
});
test('MySQL: rechaza URI o base incoherentes antes de conectar', async () => {
  for (const uri of [
    'postgres://fake@db/fixture',
    'mysql://fake@db/other',
    'mysql://fake@db/fixture?ssl=maybe',
  ]) {
    const fixture = mysqlFixture(),
      repo = make(fixture, uri);
    await assert.rejects(repo.get(key), /inicializar|Conexión MySQL inválida/);
    assert.equal(fixture.options, undefined);
    await repo.close();
  }
});
