import {
  DocumentConflictError,
  DocumentRequestMismatchError,
} from '@web-template-project/extension-api/backend';
const id = (key) => JSON.stringify([key.partition, key.sort]);
const live = (row) =>
  row && (row.expiresAt === undefined || row.expiresAt > Date.now() / 1000) ? row : undefined;
// Explicitly synthetic adapter for product protocol/UI tests.
export class MemoryDocuments {
  records = new Map();
  receipts = new Map();
  async get(key) {
    return structuredClone(live(this.records.get(id(key))));
  }
  async put(key, value, options = {}) {
    const previous = live(this.records.get(id(key)));
    if (
      options.expectedRevision !== undefined &&
      options.expectedRevision !== (previous?.revision ?? 0)
    )
      throw new DocumentConflictError();
    const revision = (previous?.revision ?? 0) + 1;
    this.records.set(id(key), {
      value: structuredClone(value),
      revision,
      ...(options.expiresAt === undefined ? {} : { expiresAt: options.expiresAt }),
    });
    return revision;
  }
  async consume(key) {
    const row = structuredClone(live(this.records.get(id(key))));
    this.records.delete(id(key));
    return row;
  }
  async delete(key) {
    this.records.delete(id(key));
  }
  async transact(input) {
    const fingerprint = JSON.stringify(input.operations);
    const receipt = this.receipts.get(input.requestId);
    if (receipt) {
      if (receipt !== fingerprint) throw new DocumentRequestMismatchError();
      return;
    }
    for (const op of input.operations)
      if ((live(this.records.get(id(op.key)))?.revision ?? 0) !== op.expectedRevision)
        throw new DocumentConflictError();
    for (const op of input.operations) {
      if (op.type === 'put')
        this.records.set(id(op.key), {
          value: structuredClone(op.value),
          revision: op.expectedRevision + 1,
          ...(op.expiresAt === undefined ? {} : { expiresAt: op.expiresAt }),
        });
      if (op.type === 'delete') this.records.delete(id(op.key));
    }
    this.receipts.set(input.requestId, fingerprint);
  }
  async query(q) {
    let start;
    if (q.cursor) {
      const cursor = JSON.parse(Buffer.from(q.cursor, 'base64url').toString());
      if (cursor.partition !== q.partition) throw new TypeError('Cursor mismatch');
      start = cursor.sort;
    }
    const descending = q.order === 'desc';
    const items = [...this.records]
      .flatMap(([encoded, row]) => {
        const [partition, sort] = JSON.parse(encoded);
        return partition === q.partition &&
          live(row) &&
          (!q.prefix || sort.startsWith(q.prefix)) &&
          (q.after === undefined || sort > q.after) &&
          (q.before === undefined || sort < q.before) &&
          (!start || (descending ? sort < start : sort > start))
          ? [{ key: { partition, sort }, ...structuredClone(row) }]
          : [];
      })
      .sort(
        (a, b) =>
          (a.key.sort < b.key.sort ? -1 : a.key.sort > b.key.sort ? 1 : 0) * (descending ? -1 : 1),
      );
    const limit = q.limit ?? 100,
      more = items.length > limit;
    items.splice(limit);
    return {
      items,
      ...(more
        ? {
            cursor: Buffer.from(
              JSON.stringify({ partition: q.partition, sort: items.at(-1).key.sort }),
            ).toString('base64url'),
          }
        : {}),
    };
  }
  async close() {}
}
