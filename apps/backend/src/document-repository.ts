import { createHash, randomUUID } from 'node:crypto';
import {
  DocumentConflictError,
  DocumentRequestMismatchError,
  type DocumentKey,
  type DocumentQuery,
  type DocumentPage,
  type DocumentTransaction,
  type RecordValue,
} from '@web-template-project/extension-api/backend';
import { assertExpiration, type Repository } from './ports.js';

export const DOCUMENT_LIMITS = {
  operations: 99,
  itemBytes: 384 * 1024,
  transactionBytes: 3 * 1024 * 1024,
  receiptSeconds: 86400,
} as const;
export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const keyId = (key: DocumentKey) => JSON.stringify([key.partition, key.sort]);
export const live = <T>(row: RecordValue<T> | undefined, now = Date.now() / 1000) =>
  row && (row.expiresAt === undefined || row.expiresAt > now) ? row : undefined;
export function validateKey(key: DocumentKey) {
  if (
    !key ||
    typeof key.partition !== 'string' ||
    typeof key.sort !== 'string' ||
    !/^[\x20-\x7e]{1,1024}$/.test(key.partition) ||
    key.partition.startsWith('!') ||
    !/^[\x20-\x7e]{1,1024}$/.test(key.sort)
  )
    throw new TypeError('Clave de documentos inválida');
}
function canonical(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + Array.from(value, canonical).join(',') + ']';
  if (
    value &&
    typeof value === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    return (
      '{' +
      Object.keys(value)
        .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical((value as Record<string, unknown>)[k]))
        .join(',') +
      '}'
    );
  throw new TypeError('El documento debe contener JSON válido');
}
export function validateTransaction(input: DocumentTransaction) {
  if (
    !input ||
    typeof input.requestId !== 'string' ||
    !/^[A-Za-z0-9_.:-]{1,160}$/.test(input.requestId) ||
    !Array.isArray(input.operations) ||
    !input.operations.length ||
    input.operations.length > DOCUMENT_LIMITS.operations
  )
    throw new TypeError('Transacción de documentos inválida');
  const seen = new Set<string>();
  for (const op of input.operations) {
    validateKey(op.key);
    if (
      !['put', 'check', 'delete'].includes(op.type) ||
      !Number.isSafeInteger(op.expectedRevision) ||
      op.expectedRevision < 0 ||
      op.expectedRevision >= Number.MAX_SAFE_INTEGER ||
      seen.has(keyId(op.key))
    )
      throw new TypeError('Operación de documentos inválida o clave repetida');
    seen.add(keyId(op.key));
    if (op.type === 'put') {
      assertExpiration(op.expiresAt);
      if (
        Buffer.byteLength(canonical(op.value)) + Buffer.byteLength(keyId(op.key)) >
        DOCUMENT_LIMITS.itemBytes
      )
        throw new TypeError('Documento demasiado grande');
    }
  }
  const normalized = input.operations.map((op) =>
    op.type === 'put' && op.expiresAt === undefined
      ? { type: op.type, key: op.key, value: op.value, expectedRevision: op.expectedRevision }
      : op,
  );
  const encoded = canonical(normalized);
  if (Buffer.byteLength(encoded) > DOCUMENT_LIMITS.transactionBytes)
    throw new TypeError('Transacción demasiado grande');
  return hash(encoded);
}
export function prepareQuery(query: DocumentQuery) {
  validateKey({ partition: query.partition, sort: 'query' });
  for (const value of [query.prefix, query.after, query.before])
    if (value !== undefined && (typeof value !== 'string' || !/^[\x20-\x7e]{0,1024}$/.test(value)))
      throw new TypeError('Rango de consulta inválido');
  if (query.order !== undefined && !['asc', 'desc'].includes(query.order))
    throw new TypeError('Orden inválido');
  const limit = query.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw new TypeError('Límite de consulta inválido');
  const scope = hash(
    JSON.stringify([
      query.partition,
      query.prefix ?? null,
      query.after ?? null,
      query.before ?? null,
      query.order ?? 'asc',
    ]),
  );
  let start: string | undefined;
  if (query.cursor !== undefined) {
    try {
      if (typeof query.cursor !== 'string') throw new Error();
      const value = JSON.parse(Buffer.from(query.cursor, 'base64url').toString());
      if (
        value.scope !== scope ||
        typeof value.sort !== 'string' ||
        !/^[\x20-\x7e]{1,1024}$/.test(value.sort)
      )
        throw new Error();
      start = value.sort;
    } catch {
      throw new TypeError('Cursor de documentos inválido');
    }
  }
  return {
    ...query,
    limit,
    order: query.order ?? 'asc',
    start,
    cursorFor: (sort: string) => Buffer.from(JSON.stringify({ scope, sort })).toString('base64url'),
  };
}
export function matchesSort(sort: string, query: DocumentQuery) {
  return (
    (query.prefix === undefined || sort.startsWith(query.prefix)) &&
    (query.after === undefined || sort > query.after) &&
    (query.before === undefined || sort < query.before)
  );
}
export function receipt(input: DocumentTransaction, digest: string, now: number) {
  return {
    key: { partition: '!transactions', sort: hash(input.requestId) },
    value: { digest },
    revision: 1,
    expiresAt: Math.ceil(now) + DOCUMENT_LIMITS.receiptSeconds,
  };
}
export function checkReceipt(
  row: RecordValue<{ digest: string }> | undefined,
  digest: string,
  now: number,
) {
  if (!live(row, now)) return false;
  if (row!.value.digest !== digest)
    throw new DocumentRequestMismatchError('El requestId ya identifica otra transacción');
  return true;
}
export abstract class DocumentRepository implements Repository {
  abstract get<T>(key: DocumentKey): Promise<RecordValue<T> | undefined>;
  abstract query<T>(query: DocumentQuery): Promise<DocumentPage<T>>;
  abstract transact(input: DocumentTransaction): Promise<void>;
  abstract close(): Promise<void>;
  async put<T>(
    key: DocumentKey,
    value: T,
    options: { expectedRevision?: number; expiresAt?: number } = {},
  ) {
    for (let attempt = 0; ; attempt++) {
      const expectedRevision = options.expectedRevision ?? (await this.get(key))?.revision ?? 0;
      try {
        await this.transact({
          requestId: randomUUID(),
          operations: [
            {
              type: 'put',
              key,
              value,
              expectedRevision,
              ...(options.expiresAt === undefined ? {} : { expiresAt: options.expiresAt }),
            },
          ],
        });
        return expectedRevision + 1;
      } catch (error) {
        if (
          !(error instanceof DocumentConflictError) ||
          options.expectedRevision !== undefined ||
          attempt >= 31
        )
          throw error;
      }
    }
  }
  async consume<T>(key: DocumentKey): Promise<RecordValue<T> | undefined> {
    for (let attempt = 0; ; attempt++) {
      const row = await this.get<T>(key);
      if (!row) return;
      try {
        await this.transact({
          requestId: randomUUID(),
          operations: [{ type: 'delete', key, expectedRevision: row.revision }],
        });
        return live(row);
      } catch (error) {
        if (!(error instanceof DocumentConflictError) || attempt >= 31) throw error;
      }
    }
  }
  async delete(key: DocumentKey) {
    await this.consume(key);
  }
}
