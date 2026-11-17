import { AuthorizationResponseError, ResponseBodyError } from 'openid-client';
import { isProviderDiagnostic, providerErrorCode } from './provider-diagnostics.js';

const loginStages = [
  'AUTH_LOGIN_UNAVAILABLE',
  'AUTH_CLIENT_NOT_CONFIGURED',
  'AUTH_SECRET_UNAVAILABLE',
  'AUTH_DISCOVERY_UNAVAILABLE',
  'AUTH_AUTHORIZATION_UNAVAILABLE',
  'AUTH_STATE_STORAGE_UNAVAILABLE',
] as const;
const callbackStages = [
  'AUTH_CALLBACK_CODE_MISSING',
  'AUTH_CALLBACK_AUTHORIZATION_REJECTED',
  'AUTH_CALLBACK_CLIENT_REJECTED',
  'AUTH_CALLBACK_GRANT_REJECTED',
  'AUTH_CALLBACK_TOKEN_REJECTED',
  'AUTH_CALLBACK_RESPONSE_INVALID',
] as const;
const stages = [...loginStages, ...callbackStages] as const;

export function isAuthDiagnostic(value: string): boolean {
  return (
    isProviderDiagnostic(value, '[auth/login]', loginStages) ||
    isProviderDiagnostic(value, '[auth/callback]', callbackStages)
  );
}
// Only predefined identifiers reach logs; exception messages, URIs and payloads do not.
export class AuthProviderError extends Error {
  readonly stage: (typeof stages)[number];
  constructor(stage: (typeof stages)[number], cause?: unknown) {
    super('Proveedor de autenticación no disponible', { cause });
    this.stage = stages.includes(stage) ? stage : 'AUTH_AUTHORIZATION_UNAVAILABLE';
  }
  static fromCallback(cause: unknown) {
    if (cause instanceof AuthorizationResponseError)
      return new AuthProviderError('AUTH_CALLBACK_AUTHORIZATION_REJECTED', cause);
    if (cause instanceof ResponseBodyError) {
      if (cause.error === 'invalid_client' || cause.error === 'unauthorized_client')
        return new AuthProviderError('AUTH_CALLBACK_CLIENT_REJECTED', cause);
      if (cause.error === 'invalid_grant')
        return new AuthProviderError('AUTH_CALLBACK_GRANT_REJECTED', cause);
      return new AuthProviderError('AUTH_CALLBACK_TOKEN_REJECTED', cause);
    }
    return new AuthProviderError('AUTH_CALLBACK_RESPONSE_INVALID', cause);
  }
  get invalidCallback() {
    return this.stage.startsWith('AUTH_CALLBACK_');
  }
  diagnostic() {
    const stage = stages.includes(this.stage) ? this.stage : 'AUTH_AUTHORIZATION_UNAVAILABLE';
    const code = providerErrorCode(this.cause);
    const prefix = this.invalidCallback ? '[auth/callback]' : '[auth/login]';
    return `${prefix} ${stage}${code ? ' ' + code : ''}`;
  }
}
