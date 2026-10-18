import type { z } from 'zod';
import type { ServiceCapabilities } from '@web-template-project/contracts';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
export type TransportIdentity = {
  principal?: Principal;
  machine: boolean;
  revalidate?: () => Promise<void>;
};
/** Node-only streaming protocols, confined to /api/product/<path>. */
export type ProductTransport = {
  path: string;
  /** Omit to accept browser sessions only. Bearer credentials never accept Origin. */
  secretAlias?: string;
  authorize(identity: TransportIdentity): void | Promise<void>;
  fetch(request: Request, identity: TransportIdentity): Response | Promise<Response>;
  upgrade?(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    identity: TransportIdentity,
  ): void;
};
export type RecordValue<T> = { value: T; revision: number; expiresAt?: number };
export interface DocumentStore {
  get<T>(key: string): Promise<RecordValue<T> | undefined>;
  put<T>(
    key: string,
    value: T,
    options?: { expiresAt?: number; expectedRevision?: number },
  ): Promise<number>;
  consume<T>(key: string): Promise<RecordValue<T> | undefined>;
  delete(key: string): Promise<void>;
}
export interface FileStore {
  check(): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
  put(key: string, data: Uint8Array): Promise<void>;
  delete(key: string): Promise<void>;
}
export interface SecretReader {
  get(alias: string): Promise<string>;
}
export type Principal = { issuer: string; subject: string; ownerKey: string };
export type RequestContext = {
  request: Request;
  params: Record<string, string>;
  query: Record<string, string>;
  principal?: Principal;
};
export type RouteSpec<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> = {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  access: 'public' | 'session';
  input?: I;
  output: O;
  description: string;
};
export interface RouteRegistry {
  register<I extends z.ZodType, O extends z.ZodType>(
    spec: RouteSpec<I, O>,
    handler: (context: RequestContext & { input: z.infer<I> }) => z.infer<O> | Promise<z.infer<O>>,
  ): void;
}
export type ProductBackendContext = {
  runtime: {
    rootDir: string;
    homeDir: string;
    apiBase: string;
    origin: string;
    destination: string;
  };
  capabilities: ServiceCapabilities;
  routes: RouteRegistry;
  documents: DocumentStore;
  files: FileStore;
  secrets: SecretReader;
  configuration: { public: unknown; server: unknown };
  environment: 'dev' | 'main';
  project: string;
  onDispose(dispose: () => void | Promise<void>): void;
};
export type ProductBackend = (
  context: ProductBackendContext,
) =>
  | void
  | { dispose?: () => void | Promise<void>; transports?: ProductTransport[] }
  | Promise<void | { dispose?: () => void | Promise<void>; transports?: ProductTransport[] }>;
const httpError = Symbol.for('web-template.http-error');
export class ProductHttpError extends Error {
  readonly [httpError] = true;
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 503,
    public code: string,
  ) {
    super(code);
  }
}
export function isProductHttpError(error: unknown): error is ProductHttpError {
  return (
    error instanceof Error &&
    (error as ProductHttpError)[httpError] === true &&
    [400, 401, 403, 404, 409, 503].includes((error as ProductHttpError).status) &&
    /^[A-Z][A-Z0-9_]*$/.test((error as ProductHttpError).code)
  );
}
