import { DatabaseSync } from 'node:sqlite';
import { mkdir, lstat, chmod } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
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

export class SqliteRepository extends DocumentRepository {
  private db?: DatabaseSync;
  private ready?: Promise<DatabaseSync>;
  private closed = false;
  constructor(private readonly file: string) {
    super();
  }
  private open() {
    if (this.closed) return Promise.reject(new Error('Repositorio SQLite cerrado'));
    return (this.ready ??= (async () => {
      if (this.file !== ':memory:') {
        const path = resolve(this.file);
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (info && (!info.isFile() || info.isSymbolicLink()))
          throw new Error('SQLite requiere un fichero regular privado');
      }
      const db = new DatabaseSync(this.file);
      try {
        if (this.file !== ':memory:') await chmod(this.file, 0o600);
        db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
          CREATE TABLE IF NOT EXISTS document_records_v2 (
            partition TEXT NOT NULL COLLATE BINARY, sort TEXT NOT NULL COLLATE BINARY,
            value_json TEXT NOT NULL CHECK(json_valid(value_json)), revision INTEGER NOT NULL,
            expires_at REAL, PRIMARY KEY(partition,sort));
          CREATE INDEX IF NOT EXISTS document_expiration ON document_records_v2(expires_at);`);
        this.db = db;
        return db;
      } catch (error) {
        db.close();
        throw error;
      }
    })().catch((error) => {
      this.ready = undefined;
      throw error;
    }));
  }
  private row<T>(row: any): RecordValue<T> | undefined {
    return row
      ? {
          value: JSON.parse(row.value_json),
          revision: row.revision,
          ...(row.expires_at === null ? {} : { expiresAt: row.expires_at }),
        }
      : undefined;
  }
  async get<T>(key: DocumentKey) {
    validateKey(key);
    return live(
      this.row<T>(
        (await this.open())
          .prepare('SELECT * FROM document_records_v2 WHERE partition=? AND sort=?')
          .get(key.partition, key.sort),
      ),
    );
  }
  async query<T>(input: DocumentQuery): Promise<DocumentPage<T>> {
    const query = prepareQuery(input),
      db = await this.open();
    const conditions = ['partition=?', '(expires_at IS NULL OR expires_at>?)'];
    const parameters: (string | number)[] = [query.partition, Date.now() / 1000];
    if (query.prefix) {
      conditions.push('sort>=?', 'sort<?');
      parameters.push(
        query.prefix,
        query.prefix.slice(0, -1) +
          String.fromCharCode(query.prefix.charCodeAt(query.prefix.length - 1) + 1),
      );
    }
    if (query.after !== undefined) {
      conditions.push('sort>?');
      parameters.push(query.after);
    }
    if (query.before !== undefined) {
      conditions.push('sort<?');
      parameters.push(query.before);
    }
    if (query.start !== undefined) {
      conditions.push(query.order === 'asc' ? 'sort>?' : 'sort<?');
      parameters.push(query.start);
    }
    const rows = db
      .prepare(
        `SELECT * FROM document_records_v2 WHERE ${conditions.join(' AND ')} ORDER BY sort ${query.order === 'asc' ? 'ASC' : 'DESC'} LIMIT ?`,
      )
      .all(...parameters, query.limit + 1) as any[];
    const more = rows.length > query.limit;
    if (more) rows.pop();
    return {
      items: rows.map((row) => ({
        key: { partition: row.partition, sort: row.sort },
        ...this.row<T>(row)!,
      })),
      ...(more ? { cursor: query.cursorFor(rows.at(-1).sort) } : {}),
    };
  }
  async transact(input: DocumentTransaction) {
    input = structuredClone(input);
    const digest = validateTransaction(input),
      db = await this.open(),
      now = Date.now() / 1000;
    const token = receipt(input, digest, now);
    const get = (key: DocumentKey) =>
      this.row<any>(
        db
          .prepare('SELECT * FROM document_records_v2 WHERE partition=? AND sort=?')
          .get(key.partition, key.sort),
      );
    db.exec('BEGIN IMMEDIATE');
    let committing = false;
    try {
      if (!checkReceipt(get(token.key), digest, now)) {
        for (const op of input.operations)
          if ((live(get(op.key), now)?.revision ?? 0) !== op.expectedRevision)
            throw new DocumentConflictError();
        const put = db.prepare(
          'INSERT INTO document_records_v2 VALUES(?,?,?,?,?) ON CONFLICT(partition,sort) DO UPDATE SET value_json=excluded.value_json,revision=excluded.revision,expires_at=excluded.expires_at',
        );
        for (const op of input.operations) {
          if (op.type === 'put')
            put.run(
              op.key.partition,
              op.key.sort,
              JSON.stringify(op.value),
              op.expectedRevision + 1,
              op.expiresAt ?? null,
            );
          else if (op.type === 'delete')
            db.prepare('DELETE FROM document_records_v2 WHERE partition=? AND sort=?').run(
              op.key.partition,
              op.key.sort,
            );
        }
        put.run(
          token.key.partition,
          token.key.sort,
          JSON.stringify(token.value),
          1,
          token.expiresAt,
        );
      }
      committing = true;
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* COMMIT may already have completed. */
      }
      if (committing) {
        try {
          if (checkReceipt(get(token.key), digest, now)) return;
        } catch {
          /* Preserve the unknown outcome. */
        }
        throw new DocumentCommitUnknownError('No se pudo confirmar COMMIT SQLite', {
          cause: error,
        });
      }
      throw error;
    }
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    await this.ready?.catch(() => {});
    this.db?.close();
  }
}
