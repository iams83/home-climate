export function mysqlFixture() {
  let records = new Map(),
    tail = Promise.resolve(),
    loseCommit = false,
    options,
    fail;
  const calls = [];
  const copy = (row) => ({
    ...row,
    partition_key: Buffer.from(row.partition_key),
    sort_key: Buffer.from(row.sort_key),
  });
  const id = (p, s) => JSON.stringify([p.toString(), s.toString()]);
  const execute = async (sql, values = [], view = records) => {
    calls.push(sql);
    if (fail?.when(sql) && fail.remaining-- > 0) throw fail.error;
    if (
      sql.startsWith('CREATE TABLE') ||
      sql.startsWith('SET SESSION') ||
      sql.startsWith('SET TRANSACTION')
    )
      return {};
    if (sql.includes('information_schema')) return [{ ENGINE: 'InnoDB' }];
    if (sql.startsWith('INSERT')) {
      const [p, s, json, revision, expiry] = values;
      view.set(id(p, s), {
        partition_key: p,
        sort_key: s,
        value_json: json,
        revision: BigInt(revision),
        expires_at: expiry,
      });
      return { affectedRows: 1 };
    }
    if (sql.startsWith('DELETE')) {
      return { affectedRows: Number(view.delete(id(values[0], values[1]))) };
    }
    if (sql.startsWith('SELECT')) {
      if (sql.includes('sort_key=?')) {
        const row = view.get(id(values[0], values[1]));
        return row ? [copy(row)] : [];
      }
      let index = 2;
      const conditions = [];
      for (const match of sql.matchAll(/sort_key(>=|<=|>|<)\?/g)) {
        const op = match[1],
          bound = values[index++].toString();
        conditions.push((s) =>
          op === '>=' ? s >= bound : op === '<=' ? s <= bound : op === '>' ? s > bound : s < bound,
        );
      }
      const descending = sql.includes('DESC'),
        limit = values.at(-1);
      return [...view.values()]
        .filter(
          (row) =>
            row.partition_key.toString() === values[0].toString() &&
            (row.expires_at === null || row.expires_at > values[1]) &&
            conditions.every((check) => check(row.sort_key.toString())),
        )
        .sort((a, b) => Buffer.compare(a.sort_key, b.sort_key) * (descending ? -1 : 1))
        .slice(0, limit)
        .map(copy);
    }
    throw new Error('SQL inesperado en transporte simulado: ' + sql);
  };
  const pool = {
    query: (sql, values) => execute(sql, values),
    async getConnection() {
      let local, release;
      return {
        async beginTransaction() {
          const previous = tail;
          tail = new Promise((r) => (release = r));
          await previous;
          local = new Map([...records].map(([key, row]) => [key, copy(row)]));
        },
        query: (sql, values) => execute(sql, values, local ?? records),
        async commit() {
          records = local;
          release?.();
          release = undefined;
          if (loseCommit) {
            loseCommit = false;
            throw new Error('synthetic commit response loss');
          }
        },
        async rollback() {
          release?.();
          release = undefined;
        },
        async release() {
          release?.();
          release = undefined;
        },
      };
    },
    async end() {},
  };
  return {
    makePool(value) {
      options = value;
      return pool;
    },
    calls,
    get options() {
      return options;
    },
    loseNextCommit() {
      loseCommit = true;
    },
    failOnce(when, error) {
      fail = { when, error, remaining: 1 };
    },
  };
}
