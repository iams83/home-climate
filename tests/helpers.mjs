import { MemoryDocuments } from './document-fixture.mjs';
export class MemoryRepository extends MemoryDocuments {}
export const documentKey = (value) => {
  if (typeof value !== 'string') return value;
  const at = value.indexOf(':');
  return at < 0
    ? { partition: value, sort: 'record' }
    : { partition: value.slice(0, at), sort: value.slice(at + 1) };
};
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
