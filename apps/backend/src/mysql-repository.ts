import { createPool, type Pool, type PoolConnection, type PoolConfig } from 'mariadb';
import { resolveSecret } from './secrets.js';
import {
  DocumentConflictError,
  DocumentCommitUnknownError,
  type DocumentKey,
  type DocumentQuery,
  type DocumentPage,
  type DocumentTransaction,
  type RecordValue,
} from '@web-template-project/extension-api/backend';
import {
  DocumentRepository,
  validateKey,
  validateTransaction,
  prepareQuery,
  live,
  receipt,
  checkReceipt,
} from './document-repository.js';
import type { SecretStore } from './ports.js';
type SqlPool = Pick<Pool, 'query' | 'getConnection' | 'end'>;
type SqlConnection = Pick<
  PoolConnection,
  'query' | 'beginTransaction' | 'commit' | 'rollback' | 'release'
>;
const tableSql = `CREATE TABLE IF NOT EXISTS document_records_v2 (
  partition_key VARBINARY(1024) NOT NULL, sort_key VARBINARY(1024) NOT NULL,
  value_json LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  revision BIGINT UNSIGNED NOT NULL, expires_at DOUBLE NULL,
  PRIMARY KEY(partition_key,sort_key), INDEX document_expiration(expires_at),
  CHECK(JSON_VALID(value_json)), CHECK(revision BETWEEN 1 AND 9007199254740991)
) ENGINE=InnoDB`;
function connectionOptions(uri: string, database: string, connectionLimit: number): PoolConfig {
  try {
    const u = new URL(uri);
    const ssl = u.searchParams.get('ssl');
    if (
      !['mysql:', 'mariadb:'].includes(u.protocol) ||
      !u.hostname ||
      !u.username ||
      u.hash ||
      [...u.searchParams.keys()].some((name) => name !== 'ssl') ||
      u.searchParams.getAll('ssl').length > 1 ||
      (ssl !== null && ssl !== 'true' && ssl !== 'false') ||
      (u.pathname !== '' &&
        u.pathname !== '/' &&
        decodeURIComponent(u.pathname.slice(1)) !== database)
    )
      throw new Error();
    const port = u.port ? Number(u.port) : 3306;
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
    return {
      host: u.hostname.replace(/^\[|\]$/g, ''),
      port,
      user: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database,
      connectionLimit,
      minimumIdle: 0,
      connectTimeout: 5000,
      acquireTimeout: 10000,
      socketTimeout: 10000,
      ssl: ssl === 'true',
      charset: 'utf8mb4',
      initSql: "SET SESSION sql_mode = 'STRICT_ALL_TABLES'",
      bigIntAsNumber: false,
      multipleStatements: false,
      // Las advertencias del driver tampoco deben imprimir parámetros o credenciales.
      logger: { warning: () => {} },
    };
  } catch {
    throw new Error('Conexión MySQL inválida');
  }
}

function record<T>(row: any): RecordValue<T> | undefined {
  return row
    ? {
        value: JSON.parse(row.value_json),
        revision: Number(row.revision),
        ...(row.expires_at === null ? {} : { expiresAt: row.expires_at }),
      }
    : undefined;
}
const keyParameters = (key: DocumentKey) => [Buffer.from(key.partition), Buffer.from(key.sort)];
export class MysqlRepository extends DocumentRepository {
  private ready?: Promise<SqlPool>;
  private closed = false;
  constructor(
    private secrets: SecretStore,
    private connectionSecret: string,
    private database: string,
    private connectionLimit = 5,
    private makePool: (options: PoolConfig) => SqlPool = createPool,
  ) {
    super();
  }
  private pool() {
    if (this.closed) return Promise.reject(new Error('Repositorio MySQL cerrado'));
    return (this.ready ??= (async () => {
      const pool = this.makePool(
        connectionOptions(
          await resolveSecret(this.connectionSecret, this.secrets),
          this.database,
          this.connectionLimit,
        ),
      );
      try {
        await pool.query(tableSql);
        const rows = await pool.query(
          "SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='document_records_v2'",
        );
        if (rows[0]?.ENGINE !== 'InnoDB') throw new Error('Motor incompatible');
        return pool;
      } catch (error) {
        await pool.end().catch(() => {});
        throw new Error('No se pudo inicializar el repositorio MySQL', { cause: error });
      }
    })().catch((error) => {
      this.ready = undefined;
      throw error;
    }));
  }
  private async raw<T>(key: DocumentKey) {
    const rows = await (
      await this.pool()
    ).query(
      'SELECT value_json,revision,expires_at FROM document_records_v2 WHERE partition_key=? AND sort_key=?',
      keyParameters(key),
    );
    return record<T>(rows[0]);
  }
  async get<T>(key: DocumentKey) {
    validateKey(key);
    return live(await this.raw<T>(key));
  }
  async query<T>(input: DocumentQuery): Promise<DocumentPage<T>> {
    const q = prepareQuery(input);
    const conditions = ['partition_key=?', '(expires_at IS NULL OR expires_at>?)'];
    const parameters: any[] = [Buffer.from(q.partition), Date.now() / 1000];
    if (q.prefix) {
      conditions.push('sort_key>=?', 'sort_key<?');
      parameters.push(
        Buffer.from(q.prefix),
        Buffer.from(
          q.prefix.slice(0, -1) + String.fromCharCode(q.prefix.charCodeAt(q.prefix.length - 1) + 1),
        ),
      );
    }
    if (q.after !== undefined) {
      conditions.push('sort_key>?');
      parameters.push(Buffer.from(q.after));
    }
    if (q.before !== undefined) {
      conditions.push('sort_key<?');
      parameters.push(Buffer.from(q.before));
    }
    if (q.start !== undefined) {
      conditions.push(q.order === 'asc' ? 'sort_key>?' : 'sort_key<?');
      parameters.push(Buffer.from(q.start));
    }
    parameters.push(q.limit + 1);
    const rows = await (
      await this.pool()
    ).query(
      'SELECT partition_key,sort_key,value_json,revision,expires_at FROM document_records_v2 WHERE ' +
        conditions.join(' AND ') +
        ' ORDER BY sort_key ' +
        (q.order === 'asc' ? 'ASC' : 'DESC') +
        ' LIMIT ?',
      parameters,
    );
    const more = rows.length > q.limit;
    if (more) rows.pop();
    return {
      items: rows.map((row: any) => ({
        key: { partition: row.partition_key.toString(), sort: row.sort_key.toString() },
        ...record<T>(row)!,
      })),
      ...(more ? { cursor: q.cursorFor(rows.at(-1).sort_key.toString()) } : {}),
    };
  }
  async transact(input: DocumentTransaction) {
    input = structuredClone(input);
    const digest = validateTransaction(input),
      pool = await this.pool(),
      now = Date.now() / 1000,
      token = receipt(input, digest, now);
    for (let attempt = 0; ; attempt++) {
      let connection: SqlConnection | undefined,
        committing = false,
        rolledBack = false;
      try {
        connection = await pool.getConnection();
        await connection.query('SET SESSION innodb_lock_wait_timeout=5');
        await connection.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
        await connection.beginTransaction();
        const keys = [...input.operations.map((op) => op.key), token.key].sort(
          (a, b) =>
            a.partition.localeCompare(b.partition, 'en') || a.sort.localeCompare(b.sort, 'en'),
        );
        const rows = new Map<string, RecordValue<any> | undefined>();
        for (const key of keys) {
          const result = await connection.query(
            'SELECT value_json,revision,expires_at FROM document_records_v2 WHERE partition_key=? AND sort_key=? FOR UPDATE',
            keyParameters(key),
          );
          rows.set(JSON.stringify(key), record(result[0]));
        }
        if (!checkReceipt(rows.get(JSON.stringify(token.key)), digest, now)) {
          for (const op of input.operations)
            if (
              (live(rows.get(JSON.stringify(op.key)), now)?.revision ?? 0) !== op.expectedRevision
            )
              throw new DocumentConflictError();
          const put = async (key: DocumentKey, value: unknown, revision: number, expiry?: number) =>
            connection!.query(
              'INSERT INTO document_records_v2 (partition_key,sort_key,value_json,revision,expires_at) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE value_json=VALUES(value_json),revision=VALUES(revision),expires_at=VALUES(expires_at)',
              [...keyParameters(key), JSON.stringify(value), revision, expiry ?? null],
            );
          for (const op of input.operations) {
            if (op.type === 'put')
              await put(op.key, op.value, op.expectedRevision + 1, op.expiresAt);
            else if (op.type === 'delete')
              await connection.query(
                'DELETE FROM document_records_v2 WHERE partition_key=? AND sort_key=?',
                keyParameters(op.key),
              );
          }
          await put(token.key, token.value, 1, token.expiresAt);
        }
        committing = true;
        await connection.commit();
        return;
      } catch (error) {
        try {
          await connection?.rollback();
          rolledBack = true;
        } catch {
          /* Explicitly report unknown outcomes. */
        }
        await connection?.release();
        connection = undefined;
        if (committing) {
          if (
            checkReceipt(
              await this.raw<{ digest: string }>(token.key).catch(() => undefined),
              digest,
              now,
            )
          )
            return;
          throw new DocumentCommitUnknownError('No se pudo confirmar COMMIT', { cause: error });
        }
        const errno =
          error && typeof error === 'object' && 'errno' in error ? Number(error.errno) : 0;
        if (rolledBack && [1205, 1213].includes(errno) && attempt < 2) continue;
        if (rolledBack && [1062, 1205, 1213].includes(errno)) throw new DocumentConflictError();
        throw error;
      } finally {
        await connection?.release();
      }
    }
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    await (await this.ready?.catch(() => undefined))?.end();
  }
}
