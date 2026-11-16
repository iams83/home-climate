import * as oidc from 'openid-client';
import { createHash } from 'node:crypto';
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
  private googleClient?: { digest: string; configuration: oidc.Configuration };
  constructor(
    private auth: Exclude<Config['services']['auth'], { provider: 'none' }>,
    private secrets: SecretStore,
    private transport?: oidc.CustomFetch,
  ) {}
  private assertClientConfigured() {
    if (!this.auth.clientId) throw new AuthProviderError('AUTH_CLIENT_NOT_CONFIGURED');
  }
  private async googleSecret() {
    if (this.auth.provider === 'google')
      return resolveSecret(this.auth.clientSecret, this.secrets).catch((cause) => {
        throw new AuthProviderError('AUTH_SECRET_UNAVAILABLE', cause);
      });
  }
  private async discover() {
    this.assertClientConfigured();
    const issuer =
      this.auth.provider === 'google' ? 'https://accounts.google.com' : this.auth.issuer;
    return oidc
      .discovery(new URL(issuer), this.auth.clientId, undefined, oidc.None(), {
        execute: [oidc.enableNonRepudiationChecks],
        ...(this.transport ? { [oidc.customFetch]: this.transport } : {}),
      })
      .catch((cause) => {
        throw new AuthProviderError('AUTH_DISCOVERY_UNAVAILABLE', cause);
      });
  }
  async check() {
    this.assertClientConfigured();
    await this.googleSecret();
    await this.discover();
  }
  private async config() {
    this.configuration ??= this.discover().catch((error) => {
      this.configuration = undefined;
      throw error;
    });
    return this.configuration;
  }
  private async tokenConfiguration() {
    const config = await this.config();
    const secret = await this.googleSecret();
    if (secret === undefined) return config;

    const digest = createHash('sha256').update(secret).digest('hex');
    if (this.googleClient?.digest === digest) return this.googleClient.configuration;
    const configuration = new oidc.Configuration(
      config.serverMetadata(),
      this.auth.clientId,
      config.clientMetadata(),
      oidc.ClientSecretPost(secret),
    );
    if (this.transport) configuration[oidc.customFetch] = this.transport;
    oidc.enableNonRepudiationChecks(configuration);
    this.googleClient = { digest, configuration };
    return configuration;
  }
  async authorization(t: LoginTransaction, redirectUri: string) {
    this.assertClientConfigured();
    await this.googleSecret();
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
    const tokens = await oidc.authorizationCodeGrant(await this.tokenConfiguration(), url, {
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
