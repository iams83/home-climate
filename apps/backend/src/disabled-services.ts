import { HttpError, type Repository, type FileStore } from './ports.js';

const disabled = (resource: string) => async (): Promise<never> => {
  throw new HttpError(503, `${resource}_DISABLED`);
};

// Preserve the port contract for existing products; never discard writes or use memory as fallback.
export function disabledRepository(): Repository {
  const fail = disabled('DATABASE');
  return { get: fail, put: fail, consume: fail, delete: fail, close: async () => {} };
}
export function disabledFiles(): FileStore {
  const fail = disabled('FILES');
  return { check: fail, get: fail, put: fail, delete: fail };
}
