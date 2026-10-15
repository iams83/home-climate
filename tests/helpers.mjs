import { ConflictError } from '../apps/backend/dist/ports.js';
export class MemoryRepository {
  records = new Map();
  async get(key) {
    const r = this.records.get(key);
    return r && (r.expiresAt === undefined || r.expiresAt > Date.now() / 1000)
      ? structuredClone(r)
      : undefined;
  }
  async put(key, value, options = {}) {
    const r = this.records.get(key);
    if (options.expectedRevision !== undefined && (r?.revision ?? 0) !== options.expectedRevision)
      throw new ConflictError();
    const revision = (r?.revision ?? 0) + 1;
    this.records.set(key, {
      value: structuredClone(value),
      revision,
      ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
    });
    return revision;
  }
  async consume(key) {
    const r = await this.get(key);
    this.records.delete(key);
    return r;
  }
  async delete(key) {
    this.records.delete(key);
  }
  async close() {}
}
export function doubles() {
  const repository = new MemoryRepository(),
    filesMap = new Map();
  return {
    repository,
    files: {
      async check() {},
      async get(key) {
        return filesMap.get(key);
      },
      async put(key, v) {
        filesMap.set(key, v);
      },
      async delete(key) {
        filesMap.delete(key);
      },
    },
    secrets: {
      async check() {},
      async get() {
        return 'test-secret-never-exposed';
      },
    },
  };
}
