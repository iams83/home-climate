const stages = [
  'AUTH_CLIENT_NOT_CONFIGURED',
  'AUTH_SECRET_UNAVAILABLE',
  'AUTH_DISCOVERY_UNAVAILABLE',
  'AUTH_AUTHORIZATION_UNAVAILABLE',
  'AUTH_STATE_STORAGE_UNAVAILABLE',
] as const;
const codes = new Set([
  'ENOENT',
  'EACCES',
  'EPERM',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
  'ER_ACCESS_DENIED_ERROR',
  'ER_BAD_DB_ERROR',
  'ER_DBACCESS_DENIED_ERROR',
  'ER_TABLEACCESS_DENIED_ERROR',
  'ER_NO_SUCH_TABLE',
  'ER_GET_CONNECTION_TIMEOUT',
]);
// Only predefined identifiers reach logs; exception messages, URIs and payloads do not.
export class AuthProviderError extends Error {
  readonly stage: (typeof stages)[number];
  constructor(stage: (typeof stages)[number], cause?: unknown) {
    super('Proveedor de autenticación no disponible', { cause });
    this.stage = stages.includes(stage) ? stage : 'AUTH_AUTHORIZATION_UNAVAILABLE';
  }
  diagnostic() {
    const stage = stages.includes(this.stage) ? this.stage : 'AUTH_AUTHORIZATION_UNAVAILABLE';
    let code = '';
    const seen = new Set<unknown>();
    const pending: unknown[] = [this.cause];
    for (let count = 0; pending.length && count < 12; count++) {
      const error = pending.shift();
      if (!error || typeof error !== 'object' || seen.has(error)) continue;
      seen.add(error);
      try {
        const item = error as { code?: unknown; cause?: unknown; errors?: unknown };
        if (typeof item.code === 'string' && codes.has(item.code)) code = item.code;
        pending.push(item.cause);
        if (Array.isArray(item.errors)) pending.push(...item.errors.slice(0, 3));
      } catch {
        /* Untrusted exception metadata must not prevent the generic response. */
      }
    }
    return `[auth/login] ${stage}${code ? ' ' + code : ''}`;
  }
}
