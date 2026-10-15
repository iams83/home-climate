import { isProviderDiagnostic, providerErrorCode } from './provider-diagnostics.js';

const stages = [
  'AUTH_LOGIN_UNAVAILABLE',
  'AUTH_CLIENT_NOT_CONFIGURED',
  'AUTH_SECRET_UNAVAILABLE',
  'AUTH_DISCOVERY_UNAVAILABLE',
  'AUTH_AUTHORIZATION_UNAVAILABLE',
  'AUTH_STATE_STORAGE_UNAVAILABLE',
] as const;
export function isAuthDiagnostic(value: string): boolean {
  return isProviderDiagnostic(value, '[auth/login]', stages);
}
// Only predefined identifiers reach logs; exception messages, URIs and payloads do not.
export class AuthProviderError extends Error {
  readonly stage: (typeof stages)[number];
  constructor(stage: (typeof stages)[number], cause?: unknown) {
    super('Proveedor de autenticación no disponible', { cause });
    this.stage = stages.includes(stage) ? stage : 'AUTH_AUTHORIZATION_UNAVAILABLE';
  }
  diagnostic() {
    const stage = stages.includes(this.stage) ? this.stage : 'AUTH_AUTHORIZATION_UNAVAILABLE';
    const code = providerErrorCode(this.cause);
    return `[auth/login] ${stage}${code ? ' ' + code : ''}`;
  }
}
