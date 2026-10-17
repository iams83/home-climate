import * as oidc from 'openid-client';
import type { Config } from '@web-template-project/config';
import type { Identity } from '@web-template-project/contracts';
import type { SecretStore } from './ports.js';
import { resolveSecret } from './secrets.js';
import { AuthProviderError } from './auth-errors.js';
export type LoginTransaction = { state: string; nonce: string; verifier: string };
export interface IdentityProvider {
  check(): Promise<void>;
  authorization(transaction: LoginTransaction, redirectUri: string): Promise<string>;
  callback(url: URL, transaction: LoginTransaction, redirectUri: string): Promise<Identity>;
}
export class OidcProvider implements IdentityProvider {
  private configuration?: Promise<oidc.Configuration>;
  constructor(
    private auth: Exclude<Config['services']['auth'], { provider: 'none' }>,
    private secrets: SecretStore,
    private transport?: oidc.CustomFetch,
  ) {}
  private async discover() {
    if (!this.auth.clientId) throw new AuthProviderError('AUTH_CLIENT_NOT_CONFIGURED');
    const issuer =
      this.auth.provider === 'google' ? 'https://accounts.google.com' : this.auth.issuer;
    const clientSecret =
      this.auth.provider === 'google'
        ? await resolveSecret(this.auth.clientSecret, this.secrets).catch((cause) => {
            throw new AuthProviderError('AUTH_SECRET_UNAVAILABLE', cause);
          })
        : undefined;
    return oidc
      .discovery(
        new URL(issuer),
        this.auth.clientId,
        clientSecret,
        clientSecret ? oidc.ClientSecretPost(clientSecret) : oidc.None(),
        {
          execute: [oidc.enableNonRepudiationChecks],
          ...(this.transport ? { [oidc.customFetch]: this.transport } : {}),
        },
      )
      .catch((cause) => {
        throw new AuthProviderError('AUTH_DISCOVERY_UNAVAILABLE', cause);
      });
  }
  async check() {
    await this.discover();
  }
  private async config() {
    this.configuration ??= this.discover().catch((error) => {
      this.configuration = undefined;
      throw error;
    });
    return this.configuration;
  }
  async authorization(t: LoginTransaction, redirectUri: string) {
    const config = await this.config();
    return oidc.buildAuthorizationUrl(config, {
      redirect_uri: redirectUri,
      scope: 'openid email profile',
      response_type: 'code',
      state: t.state,
      nonce: t.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(t.verifier),
      code_challenge_method: 'S256',
    }).href;
  }
  async callback(url: URL, t: LoginTransaction, _redirectUri: string) {
    const tokens = await oidc.authorizationCodeGrant(await this.config(), url, {
      pkceCodeVerifier: t.verifier,
      expectedState: t.state,
      expectedNonce: t.nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims?.sub || typeof claims.iss !== 'string') throw new Error('Identidad OIDC inválida');
    return {
      issuer: claims.iss,
      subject: claims.sub,
      ...(typeof claims.name === 'string' ? { name: claims.name } : {}),
      ...(typeof claims.email === 'string' ? { email: claims.email } : {}),
    };
  }
}
