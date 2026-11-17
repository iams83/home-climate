import test from 'node:test';
import { configurationLayers } from './config-fixture.mjs';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { loadConfig } from '../packages/config/dist/index.js';
import { createApp } from '../apps/backend/dist/app.js';
import { AuthProviderError } from '../apps/backend/dist/auth-errors.js';
import { OidcProvider } from '../apps/backend/dist/oidc.js';
import { doubles } from './helpers.mjs';

test('login: distingue cliente, secreto y discovery sin registrar valores originales', async () => {
  for (const stage of ['client', 'secret', 'discovery']) {
    const auth = {
      provider: 'google',
      clientId: stage === 'client' ? '' : 'fictional-client',
      clientSecret: '${secret.fixture.google}',
    };
    const provider = new OidcProvider(
      auth,
      {
        get: async () => {
          if (stage === 'secret') throw new Error('fictional-sensitive-secret');
          return 'fictional-sensitive-secret';
        },
      },
      async () => {
        throw Object.assign(new Error('fictional-sensitive-network-message'), {
          cause: { code: 'ENOTFOUND' },
        });
      },
    );
    await assert.rejects(
      provider.authorization(
        { state: 'fixture', nonce: 'fixture', verifier: 'fixture' },
        'https://example.invalid/api/auth/callback',
      ),
      (error) => {
        assert.equal(error instanceof AuthProviderError, true);
        assert.match(
          error.diagnostic(),
          new RegExp(
            {
              client: 'AUTH_CLIENT_NOT_CONFIGURED',
              secret: 'AUTH_SECRET_UNAVAILABLE',
              discovery: 'AUTH_DISCOVERY_UNAVAILABLE.*ENOTFOUND',
            }[stage],
          ),
        );
        assert.doesNotMatch(error.diagnostic(), /fictional-sensitive/);
        return true;
      },
    );
  }
});

test('login: errores de proveedor y persistencia conservan JSON genérico; logs solo de fase/código', async () => {
  const config = loadConfig({
    rootDir: resolve(import.meta.dirname, '..'),
    layerContents: configurationLayers(resolve(import.meta.dirname, '..')),
    environment: 'dev',
    env: {},
  });
  for (const stage of ['authorization', 'storage']) {
    const services = doubles(),
      logs = [];
    const provider = {
      authorization: async () => {
        if (stage === 'authorization')
          throw new AuthProviderError(
            'AUTH_DISCOVERY_UNAVAILABLE',
            Object.assign(new Error('fictional-sensitive-value'), { code: 'ECONNREFUSED' }),
          );
        return 'https://provider.example/authorize';
      },
    };
    if (stage === 'storage')
      services.repository.put = async () => {
        throw new Error('fictional-sensitive-query', {
          cause: { code: 'ER_ACCESS_DENIED_ERROR', message: 'fictional-sensitive-password' },
        });
      };
    const application = createApp(config, {
      services,
      identityProvider: provider,
      serveFrontend: false,
      reportAuthFailure: (message) => logs.push(message),
    });
    const response = await application.app.request('/api/auth/login');
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: { code: 'PROVIDER_UNAVAILABLE' } });
    assert.deepEqual(logs, [
      stage === 'authorization'
        ? '[auth/login] AUTH_DISCOVERY_UNAVAILABLE ECONNREFUSED'
        : '[auth/login] AUTH_STATE_STORAGE_UNAVAILABLE ER_ACCESS_DENIED_ERROR',
    ]);
    assert.doesNotMatch(JSON.stringify(logs), /fictional-sensitive/);
    assert.equal(response.headers.get('set-cookie'), null);
    await application.close();
  }
  const cyclic = { code: 'fictional-sensitive-value' };
  cyclic.cause = cyclic;
  assert.equal(
    new AuthProviderError('AUTH_SECRET_UNAVAILABLE', cyclic).diagnostic(),
    '[auth/login] AUTH_SECRET_UNAVAILABLE',
  );
  assert.equal(
    new AuthProviderError('AUTH_SECRET_UNAVAILABLE', {
      get code() {
        throw new Error('fictional-sensitive-value');
      },
    }).diagnostic(),
    '[auth/login] AUTH_SECRET_UNAVAILABLE',
  );
});

test('callback: distingue rechazo de cliente y código, respuesta inválida y ausencia de código', async (t) => {
  const rootDir = resolve(import.meta.dirname, '..');
  const config = loadConfig({
    rootDir,
    layerContents: configurationLayers(rootDir),
    environment: 'dev',
    env: {},
  });
  const logs = [];
  let tokenError, tokenCalls = 0;
  const provider = new OidcProvider(
    { provider: 'google', clientId: 'fictional-client', clientSecret: '${secret.fixture.google}' },
    { get: async () => 'fictional-sensitive-secret' },
    async (url) => {
      if (new URL(url).pathname.endsWith('/.well-known/openid-configuration'))
        return Response.json({
          issuer: 'https://accounts.google.com',
          authorization_endpoint: 'https://accounts.google.com/authorize',
          token_endpoint: 'https://accounts.google.com/token',
          jwks_uri: 'https://accounts.google.com/jwks',
          response_types_supported: ['code'],
          id_token_signing_alg_values_supported: ['RS256'],
          token_endpoint_auth_methods_supported: ['client_secret_post'],
        });
      assert.equal(new URL(url).pathname, '/token');
      tokenCalls++;
      if (!tokenError)
        return Response.json({ access_token: 'fictional-sensitive-token', token_type: 'Bearer' });
      return Response.json(
        { error: tokenError, error_description: 'fictional-sensitive-message' },
        { status: tokenError === 'invalid_client' ? 401 : 400 },
      );
    },
  );
  const application = createApp(config, {
    services: doubles(),
    identityProvider: provider,
    serveFrontend: false,
    reportAuthFailure: (message) => logs.push(message),
  });
  t.after(() => application.close());
  const code = 'code=fictional-sensitive-code';
  for (const [query, error, stage] of [
    ['', undefined, 'CODE_MISSING'],
    [
      'error=access_denied&error_description=fictional-sensitive-description',
      undefined,
      'AUTHORIZATION_REJECTED',
    ],
    [code, 'invalid_client', 'CLIENT_REJECTED'],
    [code, 'invalid_grant', 'GRANT_REJECTED'],
    [code, 'fictional-sensitive-provider-error', 'TOKEN_REJECTED'],
    [code, undefined, 'RESPONSE_INVALID'],
  ]) {
    tokenError = error;
    const login = await application.app.request('/api/auth/login');
    assert.equal(login.status, 302);
    const state = new URL(login.headers.get('Location')).searchParams.get('state');
    const cookie = login.headers.getSetCookie()[0].split(';')[0];
    const response = await application.app.request(`/api/auth/callback?state=${state}&${query}`, {
      headers: { cookie },
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: { code: 'INVALID_OIDC_CALLBACK' } });
    assert.equal(logs.at(-1), `[auth/callback] AUTH_CALLBACK_${stage}`);
  }
  assert.equal(tokenCalls, 4);
  assert.equal(logs.length, 6);
});
