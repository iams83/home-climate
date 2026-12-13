import type { z } from 'zod';
import type { ServiceCapabilities } from '@web-template-project/contracts';
export type TransportIdentity = {
  principal?: Principal;
  application?: ApplicationPrincipal;
  machine: boolean;
  revalidate?: () => Promise<void>;
};
export type WebSocketConnection = {
  connectionId: string;
  identity: TransportIdentity;
};
export type WebSocketSender = {
  send(connectionId: string, message: string): Promise<void>;
  close(connectionId: string, code?: number, reason?: string): Promise<void>;
};
export type ProductWebSocketHandler = {
  onConnect?(connection: WebSocketConnection): void | Promise<void>;
  onMessage?(
    connection: WebSocketConnection,
    data: string,
    sender: WebSocketSender,
  ): void | Promise<void>;
  onDisconnect?(connection: WebSocketConnection): void | Promise<void>;
};
/** Streaming protocols, confined to /api/product/<path>. */
export type ProductTransport = {
  path: string;
  /** Omit to accept browser sessions only. Bearer credentials never accept Origin. */
  secretAlias?: string;
  /** Explicit opt-in. Empty scopes still requires a valid application key. */
  apiKeyScopes?: string[];
  /** Product-owned credentials. Return undefined only for unclaimed key namespaces. */
  authenticateApiKey?(request: Request): Promise<ApplicationPrincipal | undefined>;
  authorize(identity: TransportIdentity): void | Promise<void>;
  fetch?(request: Request, identity: TransportIdentity): Response | Promise<Response>;
  websocket?: ProductWebSocketHandler;
};
export type DocumentKey = { partition: string; sort: string };
export type RecordValue<T> = { value: T; revision: number; expiresAt?: number };
export type DocumentQuery = {
  partition: string;
  prefix?: string;
  after?: string;
  before?: string;
  order?: 'asc' | 'desc';
  limit?: number;
  cursor?: string;
};
export type DocumentPage<T> = {
  items: (RecordValue<T> & { key: DocumentKey })[];
  cursor?: string;
};
export type DocumentOperation =
  | { type: 'put'; key: DocumentKey; value: unknown; expectedRevision: number; expiresAt?: number }
  | { type: 'delete' | 'check'; key: DocumentKey; expectedRevision: number };
export type DocumentTransaction = { requestId: string; operations: DocumentOperation[] };
const documentError = Symbol.for('web-template.document-error');
// Host and product are bundled independently. Preserve instanceof across them.
export class DocumentConflictError extends Error {
  readonly name = 'DocumentConflictError';
  readonly [documentError] = 'conflict';
  static [Symbol.hasInstance](value: unknown) {
    return value instanceof Error && (value as DocumentConflictError)[documentError] === 'conflict';
  }
}
export class DocumentRequestMismatchError extends Error {
  readonly name = 'DocumentRequestMismatchError';
  readonly [documentError] = 'request-mismatch';
  static [Symbol.hasInstance](value: unknown) {
    return (
      value instanceof Error &&
      (value as DocumentRequestMismatchError)[documentError] === 'request-mismatch'
    );
  }
}
export class DocumentCommitUnknownError extends Error {
  readonly name = 'DocumentCommitUnknownError';
  readonly [documentError] = 'commit-unknown';
  static [Symbol.hasInstance](value: unknown) {
    return (
      value instanceof Error &&
      (value as DocumentCommitUnknownError)[documentError] === 'commit-unknown'
    );
  }
}
export interface DocumentStore {
  get<T>(key: DocumentKey): Promise<RecordValue<T> | undefined>;
  put<T>(
    key: DocumentKey,
    value: T,
    options?: { expiresAt?: number; expectedRevision?: number },
  ): Promise<number>;
  consume<T>(key: DocumentKey): Promise<RecordValue<T> | undefined>;
  delete(key: DocumentKey): Promise<void>;
  query<T>(query: DocumentQuery): Promise<DocumentPage<T>>;
  transact(transaction: DocumentTransaction): Promise<void>;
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
export type Principal = {
  issuer: string;
  subject: string;
  email?: string;
  ownerKey: string;
  authenticatedAt?: number;
};
export type ApplicationPrincipal = {
  clientId: string;
  scopes: readonly string[];
  expiresAt?: number;
};
export type RequestContext = {
  request: Request;
  params: Record<string, string>;
  query: Record<string, string>;
  principal?: Principal;
  application?: ApplicationPrincipal;
};
export type RouteSpec<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> = {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  access: 'public' | 'session' | 'apiKey' | 'sessionOrApiKey';
  apiKeyScopes?: string[];
  maxBodySize?: number;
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
    public status: 400 | 401 | 403 | 404 | 409 | 429 | 503,
    public code: string,
  ) {
    super(code);
  }
}
export function isProductHttpError(error: unknown): error is ProductHttpError {
  return (
    error instanceof Error &&
    (error as ProductHttpError)[httpError] === true &&
    [400, 401, 403, 404, 409, 429, 503].includes((error as ProductHttpError).status) &&
    /^[A-Z][A-Z0-9_]*$/.test((error as ProductHttpError).code)
  );
}
