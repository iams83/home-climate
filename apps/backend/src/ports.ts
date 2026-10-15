export type RecordValue<T> = { value: T; revision: number; expiresAt?: number };
export function assertExpiration(expiresAt: number | undefined): void {
  if (
    expiresAt !== undefined &&
    (typeof expiresAt !== 'number' || !Number.isFinite(new Date(expiresAt * 1000).getTime()))
  )
    throw new TypeError('expiresAt debe ser un timestamp Unix representable como fecha');
}
export interface Repository {
  get<T>(key: string): Promise<RecordValue<T> | undefined>;
  put<T>(
    key: string,
    value: T,
    options?: { expiresAt?: number; expectedRevision?: number },
  ): Promise<number>;
  consume<T>(key: string): Promise<RecordValue<T> | undefined>;
  delete(key: string): Promise<void>;
  close(): Promise<void>;
}
export interface FileStore {
  check(): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
  put(key: string, data: Uint8Array): Promise<void>;
  delete(key: string): Promise<void>;
}
export interface SecretStore {
  check(names?: readonly string[]): Promise<void>;
  get(name: string): Promise<string>;
}
export class ConflictError extends Error {}
export class HttpError extends Error {
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 503,
    public code: string,
  ) {
    super(code);
  }
}
