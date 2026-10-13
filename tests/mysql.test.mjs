import test from 'node:test';
import assert from 'node:assert/strict';
import { MysqlRepository } from '../apps/backend/dist/mysql-repository.js';
import { ConflictError } from '../apps/backend/dist/ports.js';
import { checkExpiration } from './repository-expiration.mjs';

// Simula el transporte y los registros, no acredita bloqueos ni SQL en un servidor real.
function fixture(
  uri = 'mysql://fake-user:fake%3Dpassword@localhost/test',
  expression = 'mysql.connection',
) {
  let rows = new Map();
  let connectionRows;
  let options;
  let engine = 'InnoDB';
  let fail;
  let failCommit = false;
  const calls = [];
  const execute = async (sql, values = [], transaction = false) => {
    calls.push({ sql, values, transaction });
    if (fail?.when(sql) && fail.remaining-- > 0) throw fail.error;
    const records = transaction ? connectionRows : rows;
    if (sql.startsWith('CREATE TABLE')) return {};
    if (sql.includes('information_schema')) return [{ ENGINE: engine }];
    if (sql.startsWith('SET SESSION')) return {};
    const key = (bytes) => bytes.toString('hex');
    if (sql.startsWith('INSERT')) {
      const [bytes, json, expiry] = values;
      const id = key(bytes),
        previous = records.get(id);
      if (previous && !sql.includes('ON DUPLICATE')) throw { errno: 1062 };
      records.set(id, {
        value_json: json,
        revision: (previous?.revision ?? 0n) + 1n,
        expires_at: expiry,
      });
      return { affectedRows: 1 };
    }
    if (sql.startsWith('UPDATE')) {
      const [json, expiry, bytes, revision] = values;
      const id = key(bytes),
        previous = records.get(id);
      if (!previous || previous.revision !== BigInt(revision)) return { affectedRows: 0 };
      records.set(id, { value_json: json, revision: previous.revision + 1n, expires_at: expiry });
      return { affectedRows: 1 };
    }
    if (sql.startsWith('SELECT')) {
      const row = records.get(key(values[0]));
      return row ? [structuredClone(row)] : [];
    }
    if (sql.startsWith('DELETE')) return { affectedRows: Number(records.delete(key(values[0]))) };
    throw new Error('SQL inesperado en simulación');
  };
  const pool = {
    query: (sql, values) => execute(sql, values),
    async getConnection() {
      calls.push({ sql: 'acquire' });
      return {
        query: (sql, values) => execute(sql, values, true),
        async beginTransaction() {
          calls.push({ sql: 'begin' });
          connectionRows = structuredClone(rows);
        },
        async commit() {
          calls.push({ sql: 'commit' });
          rows = connectionRows;
          if (failCommit) throw { errno: 1213, message: 'fake-password SQL parameters' };
        },
        async rollback() {
          calls.push({ sql: 'rollback' });
          connectionRows = undefined;
        },
        async release() {
          calls.push({ sql: 'release' });
        },
      };
    },
    async end() {
      calls.push({ sql: 'end' });
    },
  };
  const repo = new MysqlRepository(
    {
      async get(name) {
        assert.equal(name, 'mysql.connection');
        return uri;
      },
    },
    expression,
    'test',
    3,
    (config) => {
      options = config;
      return pool;
    },
  );
  return {
    repo,
    calls,
    get options() {
      return options;
    },
    fail(when, error, remaining = 1) {
      fail = { when, error, remaining };
    },
    setEngine(value) {
      engine = value;
    },
    failCommit() {
      failCommit = true;
    },
  };
}

test('MySQL: connectionSecret admite una referencia sin pasar la expresión al proveedor', async (t) => {
  const f = fixture('mysql://fake-user:fake-password@localhost/test', '${secret.mysql.connection}');
  t.after(() => f.repo.close());
  assert.equal(await f.repo.get('absent'), undefined);
  assert.equal(f.options.user, 'fake-user');
  assert.equal(f.options.password, 'fake-password');
});

test('MySQL: caducidad común, revisión, CAS y claves exactas (transporte simulado)', async (t) => {
  const f = fixture();
  t.after(() => f.repo.close());
  await checkExpiration(f.repo);
  for (const key of ['Key', 'key', 'key ', "quote' OR 1=1", 'ñ🔑']) {
    assert.equal(await f.repo.put(key, { key }, { expectedRevision: 0 }), 1);
    assert.deepEqual((await f.repo.get(key)).value, { key });
  }
  await assert.rejects(f.repo.put('key', {}, { expectedRevision: 0 }), ConflictError);
  await assert.rejects(f.repo.put('key', {}, { expectedRevision: 2 }), ConflictError);
  assert.equal(await f.repo.put('key', { version: 2 }, { expectedRevision: 1 }), 2);
  assert.equal(await f.repo.put('key', { version: 3 }), 3);
  assert.equal((await f.repo.consume('key')).revision, 3);
  assert.equal(await f.repo.consume('key'), undefined);
  await f.repo.delete('absent');
  assert.ok(f.calls.some(({ sql }) => sql.endsWith('FOR UPDATE')));
  assert.ok(f.calls.some(({ sql }) => sql.endsWith('AND revision = ?')));
  assert.ok(
    f.calls.some(({ values = [] }) =>
      values.some((v) => Buffer.isBuffer(v) && v.toString() === "quote' OR 1=1"),
    ),
  );
  assert.ok(f.calls.every(({ sql }) => !sql.includes("quote' OR 1=1")));
  for (const bad of [-1, 0.5, Infinity, Number.MAX_SAFE_INTEGER])
    await assert.rejects(f.repo.put('key', {}, { expectedRevision: bad }), TypeError);
  await assert.rejects(f.repo.put('x'.repeat(2049), {}), TypeError);
});

test('MySQL: URI, TLS, base propia, pool acotado y rechazo de motor sin transacciones', async () => {
  const f = fixture('mariadb://fake-user:fake%3Dpassword@localhost/test?ssl=true');
  await f.repo.get('a');
  assert.equal(f.options.password, 'fake=password');
  assert.equal(f.options.database, 'test');
  assert.equal(f.options.ssl, true);
  assert.equal(f.options.connectionLimit, 3);
  assert.equal(f.options.multipleStatements, false);
  await f.repo.close();
  await f.repo.close();
  assert.equal(f.calls.filter(({ sql }) => sql === 'end').length, 1);
  await assert.rejects(f.repo.get('a'));
  for (const uri of [
    'postgresql://localhost/test',
    'mysql://fake-user:fake@localhost/other',
    'mysql://fake-user:fake@localhost/test?debug=true',
    'mysql://fake-user:fake@localhost/test?ssl=false&ssl=true',
    'mysql://fake-user:fake@localhost/test?ssl=invalid',
  ]) {
    const invalid = fixture(uri);
    await assert.rejects(invalid.repo.get('a'), (error) => !error.message.includes(uri));
    assert.equal(invalid.calls.length, 0);
    await invalid.repo.close();
  }
  const engine = fixture();
  engine.setEngine('MyISAM');
  await assert.rejects(engine.repo.get('a'));
  assert.ok(engine.calls.some(({ sql }) => sql === 'end'));
  engine.setEngine('InnoDB');
  assert.equal(await engine.repo.put('a', {}), 1); // Inicialización fallida permite reintentar.
  await engine.repo.close();
});

test('MySQL: rollback/release, reintentos de bloqueos limitados y COMMIT ambiguo sin repetir', async (t) => {
  const f = fixture();
  t.after(() => f.repo.close());
  await f.repo.put('a', { original: true });
  f.fail((sql) => sql.startsWith('UPDATE'), { errno: 1213 }, 2);
  assert.equal(await f.repo.put('a', { updated: true }, { expectedRevision: 1 }), 2);
  assert.equal(f.calls.filter(({ sql }) => sql === 'rollback').length, 2);
  f.fail((sql) => sql.startsWith('DELETE'), { errno: 1205, message: 'private-parameter' }, 4);
  const before = f.calls.filter(({ sql }) => sql === 'acquire').length;
  await assert.rejects(f.repo.consume('a'), (e) => e.message === 'Operación MySQL no disponible');
  assert.equal(f.calls.filter(({ sql }) => sql === 'acquire').length - before, 3);
  assert.deepEqual((await f.repo.get('a')).value, { updated: true });
  f.fail(() => false, {});
  f.failCommit();
  const commits = f.calls.filter(({ sql }) => sql === 'commit').length;
  await assert.rejects(f.repo.consume('a'), (e) => e.message === 'Operación MySQL no disponible');
  assert.equal(f.calls.filter(({ sql }) => sql === 'commit').length - commits, 1);
  assert.equal(await f.repo.get('a'), undefined);
  assert.equal(
    f.calls.filter(({ sql }) => sql === 'acquire').length,
    f.calls.filter(({ sql }) => sql === 'release').length,
  );
});
