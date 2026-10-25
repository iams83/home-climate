import { sessionSchema, type SessionInfo } from '@web-template-project/contracts';
import type { ServiceCapabilities } from '@web-template-project/contracts';
const apiError = Symbol.for('web-template.api-error');
export class ApiError extends Error {
  readonly [apiError] = true;
  // Host and product can load separate copies of the public API.
  static [Symbol.hasInstance](value: unknown) {
    return value instanceof Error && (value as ApiError)[apiError] === true;
  }
  constructor(
    public status: number,
    public code: string,
    message: string = code,
  ) {
    super(message);
  }
}
export class PlatformClient {
  private session: SessionInfo = { authenticated: false };
  private generation = 0;
  private listeners = new Set<() => void>();
  constructor(
    readonly apiBase: string,
    private fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init),
  ) {}
  get state(): Readonly<SessionInfo> {
    return {
      authenticated: this.session.authenticated,
      ...(this.session.identity ? { identity: { ...this.session.identity } } : {}),
    };
  }
  get sessionGeneration() {
    return this.generation;
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private update(session: SessionInfo) {
    this.session = session;
    this.generation++;
    for (const listener of this.listeners) listener();
  }
  async request<T = unknown>(
    path: string,
    options: { method?: string; body?: unknown; schema?: { parse(value: unknown): T } } = {},
  ): Promise<T> {
    const pathname = path.split('?')[0]!;
    let invalid = false;
    try {
      invalid = pathname.split('/').some((segment) => {
        const decoded = decodeURIComponent(segment);
        return decoded === '.' || decoded === '..' || /[\\/]/.test(decoded);
      });
    } catch {
      invalid = true;
    }
    if (!/^[a-zA-Z0-9_%./-]+(?:\?[^#]*)?$/.test(path) || invalid)
      throw new Error('API_PATH_INVALID');
    const generation = this.generation,
      method = options.method ?? 'GET';
    const response = await this.fetcher(`${this.apiBase.replace(/\/$/, '')}/${path}`, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(method !== 'GET' ? { 'X-CSRF-Token': this.session.csrfToken ?? '' } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
    if (generation !== this.generation) throw new ApiError(401, 'SESSION_CHANGED');
    if (response.status === 401) this.update({ authenticated: false });
    const value = await response.json();
    if (!response.ok) {
      const code = value.error?.code ?? value.code;
      throw new ApiError(
        response.status,
        typeof code === 'string' ? code : 'API_ERROR',
        typeof value.message === 'string' ? value.message : undefined,
      );
    }
    if (generation !== this.generation) throw new ApiError(401, 'SESSION_CHANGED');
    return options.schema ? options.schema.parse(value) : (value as T);
  }
  async refreshSession() {
    this.update(await this.request('auth/session', { schema: sessionSchema }));
  }
  login() {
    globalThis.location.assign(`${this.apiBase.replace(/\/$/, '')}/auth/login`);
  }
  async logout() {
    await this.request('auth/logout', { method: 'POST' });
    this.update({ authenticated: false });
  }
}
export type ProductFrontendContext = {
  capabilities?: ServiceCapabilities;
  client: PlatformClient;
  publicConfiguration: unknown;
  project: string;
  basePath: string;
};
export type ProductFrontend = (context: ProductFrontendContext) => HTMLElement;
