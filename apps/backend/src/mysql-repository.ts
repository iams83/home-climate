import { createPool, type Pool, type PoolConnection, type PoolConfig } from 'mariadb';
import { resolveSecret } from './secrets.js';
import {
  assertExpiration,
  ConflictError,
  type Repository,
  type RecordValue,
  type SecretStore,
} from './ports.js';

type SqlPool = Pick<Pool, 'query' | 'getConnection' | 'end'>;
type SqlConnection = Pick<
  PoolConnection,
  'query' | 'beginTransaction' | 'commit' | 'rollback' | 'release'
>;
type Row = { value_json: string; revision: bigint; expires_at: number | null };
const maxRevision = Number.MAX_SAFE_INTEGER;
const tableSql = `CREATE TABLE IF NOT EXISTS records (
  record_key VARBINARY(2048) NOT NULL PRIMARY KEY,
  value_json LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  revision BIGINT UNSIGNED NOT NULL,
  expires_at DOUBLE NULL,
  INDEX records_expiration (expires_at),
  CHECK (JSON_VALID(value_json)),
  CHECK (revision BETWEEN 1 AND ${maxRevision})
) ENGINE=InnoDB`;

function keyBytes(key: string): Buffer {
  const bytes = Buffer.from(key, 'utf8');
  if (!bytes.length || bytes.length > 2048) throw new TypeError('Clave de repositorio inválida');
  return bytes;
}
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
function record<T>(row: Row | undefined): RecordValue<T> | undefined {
  if (!row || (row.expires_at !== null && row.expires_at <= Date.now() / 1000)) return undefined;
  const revision = Number(row.revision);
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('Revisión MySQL inválida');
  return {
    value: JSON.parse(row.value_json) as T,
    revision,
    ...(row.expires_at !== null ? { expiresAt: row.expires_at } : {}),
  };
}
function errno(error: unknown): unknown {
  return error && typeof error === 'object' && 'errno' in error ? error.errno : undefined;
}
function operationError(error: unknown): Error {
  return error instanceof ConflictError
    ? error
    : new Error('Operación MySQL no disponible', { cause: error });
}

export class MysqlRepository implements Repository {
  private ready?: Promise<SqlPool>;
  private closing?: Promise<void>;
  private closed = false;
  constructor(
    private secrets: SecretStore,
    private connectionSecret: string,
    private database: string,
    private connectionLimit = 5,
    private makePool: (options: PoolConfig) => SqlPool = createPool,
  ) {}
  private pool(): Promise<SqlPool> {
    if (this.closed) return Promise.reject(new Error('Repositorio MySQL cerrado'));
    this.ready ??= (async () => {
      const options = connectionOptions(
        await resolveSecret(this.connectionSecret, this.secrets),
        this.database,
        this.connectionLimit,
      );
      const pool = this.makePool(options);
      try {
        await pool.query(tableSql);
        // Un objeto existente con otro motor no puede dar las garantías de este contrato.
        const rows = await pool.query(
          "SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'records'",
        );
        if (rows[0]?.ENGINE !== 'InnoDB') throw new Error();
        return pool;
      } catch (cause) {
        await pool.end().catch(() => {});
        throw new Error('No se pudo inicializar el repositorio MySQL', { cause });
      }
    })().catch((cause) => {
      this.ready = undefined;
      throw new Error('No se pudo inicializar el repositorio MySQL', { cause });
    });
    return this.ready;
  }
  private async transaction<T>(work: (connection: SqlConnection) => Promise<T>): Promise<T> {
    const pool = await this.pool();
    for (let attempt = 0; ; attempt++) {
      let connection: SqlConnection | undefined;
      let committing = false;
      try {
        connection = await pool.getConnection();
        await connection.query('SET SESSION innodb_lock_wait_timeout = 5');
        await connection.beginTransaction();
        const result = await work(connection);
        committing = true;
        await connection.commit();
        return result;
      } catch (error) {
        let rolledBack = false;
        if (connection) {
          try {
            await connection.rollback();
            rolledBack = true;
          } catch {
            /* Resultado desconocido: no reintentar. */
          }
        }
        // Solo repetir bloqueos antes de COMMIT y tras confirmar rollback.
        if (!committing && rolledBack && attempt < 2 && [1205, 1213].includes(Number(errno(error))))
          continue;
        throw operationError(error);
      } finally {
        await connection?.release();
      }
    }
  }
  async get<T>(key: string): Promise<RecordValue<T> | undefined> {
    const bytes = keyBytes(key);
    try {
      const rows = await (
        await this.pool()
      ).query('SELECT value_json, revision, expires_at FROM records WHERE record_key = ?', [bytes]);
      return record<T>(rows[0]);
    } catch (error) {
      throw operationError(error);
    }
  }
  async put<T>(
    key: string,
    value: T,
    options: { expiresAt?: number; expectedRevision?: number } = {},
  ): Promise<number> {
    assertExpiration(options.expiresAt);
    const bytes = keyBytes(key);
    const expected = options.expectedRevision;
    if (
      expected !== undefined &&
      (!Number.isSafeInteger(expected) || expected < 0 || expected >= maxRevision)
    )
      throw new TypeError('Revisión esperada inválida');
    const json = JSON.stringify(value);
    if (json === undefined) throw new TypeError('Valor de repositorio inválido');
    const expiresAt = options.expiresAt ?? null;
    return this.transaction(async (connection) => {
      if (expected === 0) {
        try {
          await connection.query(
            'INSERT INTO records (record_key, value_json, revision, expires_at) VALUES (?, ?, 1, ?)',
            [bytes, json, expiresAt],
          );
        } catch (error) {
          if (errno(error) === 1062) throw new ConflictError();
          throw error;
        }
        return 1;
      }
      if (expected !== undefined) {
        const result = await connection.query(
          'UPDATE records SET value_json = ?, revision = revision + 1, expires_at = ? WHERE record_key = ? AND revision = ?',
          [json, expiresAt, bytes, expected],
        );
        if (result.affectedRows !== 1) throw new ConflictError();
        return expected + 1;
      }
      await connection.query(
        'INSERT INTO records (record_key, value_json, revision, expires_at) VALUES (?, ?, 1, ?) ON DUPLICATE KEY UPDATE value_json = VALUES(value_json), revision = revision + 1, expires_at = VALUES(expires_at)',
        [bytes, json, expiresAt],
      );
      const rows = await connection.query('SELECT revision FROM records WHERE record_key = ?', [
        bytes,
      ]);
      const revision = Number(rows[0].revision);
      if (!Number.isSafeInteger(revision) || revision < 1) throw new Error();
      return revision;
    });
  }
  async consume<T>(key: string): Promise<RecordValue<T> | undefined> {
    const bytes = keyBytes(key);
    return this.transaction(async (connection) => {
      const rows = await connection.query(
        'SELECT value_json, revision, expires_at FROM records WHERE record_key = ? FOR UPDATE',
        [bytes],
      );
      if (!rows.length) return undefined;
      await connection.query('DELETE FROM records WHERE record_key = ?', [bytes]);
      return record<T>(rows[0]);
    });
  }
  async delete(key: string): Promise<void> {
    const bytes = keyBytes(key);
    try {
      await (await this.pool()).query('DELETE FROM records WHERE record_key = ?', [bytes]);
    } catch (error) {
      throw operationError(error);
    }
  }
  async close(): Promise<void> {
    this.closed = true;
    this.closing ??= (async () => {
      const pool = await this.ready?.catch(() => undefined);
      try {
        await pool?.end();
      } catch {
        throw new Error('No se pudo cerrar el repositorio MySQL');
      }
    })();
    return this.closing;
  }
}
