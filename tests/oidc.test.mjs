import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { OidcProvider } from '../apps/backend/dist/oidc.js';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }),
  jwk = { ...publicKey.export({ format: 'jwk' }), use: 'sig', alg: 'RS256', kid: 'test-key' };
const encoded = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
test('OIDC health: discovery actual en cada comprobación, sin login ni intercambio de códigos', async () => {
  let unavailable = false,
    requests = 0;
  const provider = new OidcProvider(
    {
      provider: 'google',
      clientId: 'fictional-client',
      clientSecret: '${secret.google.clientSecret}',
    },
    {
      async get() {
        return 'fictional-secret';
      },
    },
    async (url, options) => {
      requests++;
      assert.ok(new URL(url).pathname.endsWith('.well-known/openid-configuration'));
      assert.ok(!options?.body);
      if (unavailable) throw { code: 'ENOTFOUND' };
      return Response.json({
        issuer: 'https://accounts.google.com',
        authorization_endpoint: 'https://accounts.google.com/authorize',
        token_endpoint: 'https://accounts.google.com/token',
        jwks_uri: 'https://accounts.google.com/jwks',
        response_types_supported: ['code'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: ['client_secret_post'],
      });
    },
  );
  await provider.check();
  unavailable = true;
  await assert.rejects(provider.check());
  assert.equal(requests, 2);
});
function jwt(payload, corrupt = false) {
  const input = encoded({ alg: 'RS256', kid: 'test-key' }) + '.' + encoded(payload);
  return (
    input +
    '.' +
    (corrupt ? randomBytes(256) : sign('RSA-SHA256', Buffer.from(input), privateKey)).toString(
      'base64url',
    )
  );
}
for (const [kind, secretExpression] of [
  ['google', '${secret.google.clientSecret}'],
  ['cognito', undefined],
])
  test(`${kind} ${secretExpression ?? ''}: intercambio code, PKCE, firma, issuer, aud, nonce y expiración (transporte simulado)`, async () => {
    const issuer =
        kind === 'google'
          ? 'https://accounts.google.com'
          : 'https://cognito-idp.eu-west-1.amazonaws.com/test-pool',
      clientId = 'test-client';
    const auth =
      kind === 'google'
        ? { provider: 'google', clientId, clientSecret: secretExpression }
        : { provider: 'cognito', issuer, clientId };
    let clientSecret = 'fixture-original',
      secretUnavailable = false,
      discoveryCalls = 0,
      alteration = {},
      corrupt = false,
      tokenCalls = 0;
    const transaction = {
      state: randomBytes(32).toString('base64url'),
      nonce: randomBytes(32).toString('base64url'),
      verifier: randomBytes(32).toString('base64url'),
    };
    const fetch = async (url, options) => {
      const target = new URL(url);
      if (target.pathname.includes('.well-known')) {
        discoveryCalls++;
        return Response.json({
          issuer,
          authorization_endpoint: 'https://provider.example/authorize',
          token_endpoint: 'https://provider.example/token',
          jwks_uri: 'https://provider.example/jwks',
          response_types_supported: ['code'],
          id_token_signing_alg_values_supported: ['RS256'],
          token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
        });
      }
      if (target.pathname === '/jwks') return Response.json({ keys: [jwk] });
      assert.equal(target.pathname, '/token');
      tokenCalls++;
      const body = new URLSearchParams(options.body);
      assert.equal(body.get('code_verifier'), transaction.verifier);
      assert.equal(body.get('redirect_uri'), 'http://localhost:3000/api/auth/callback');
      assert.equal(body.get('client_id'), clientId);
      if (kind === 'google') {
        if (body.get('client_secret') !== clientSecret)
          return Response.json({ error: 'invalid_client' }, { status: 401 });
      } else assert.equal(body.has('client_secret'), false);
      const now = Math.floor(Date.now() / 1000);
      return Response.json({
        access_token: 'access-token',
        token_type: 'Bearer',
        expires_in: 300,
        id_token: jwt(
          {
            iss: issuer,
            sub: 'subject',
            aud: clientId,
            iat: now,
            exp: now + 300,
            nonce: transaction.nonce,
            ...alteration,
          },
          corrupt,
        ),
      });
    };
    const provider = new OidcProvider(
      auth,
      {
        async get(name) {
          assert.equal(name, 'google.clientSecret');
          if (secretUnavailable) throw new Error('fixture unavailable');
          return clientSecret;
        },
      },
      fetch,
    );
    const authorization = new URL(
      await provider.authorization(transaction, 'http://localhost:3000/api/auth/callback'),
    );
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authorization.searchParams.get('state'), transaction.state);
    assert.equal(authorization.searchParams.get('nonce'), transaction.nonce);
    clientSecret = 'fixture-rotated';
    const callback = new URL(
      `http://localhost:3000/api/auth/callback?code=valid&state=${transaction.state}`,
    );
    assert.deepEqual(await provider.callback(callback, transaction, ''), {
      issuer,
      subject: 'subject',
    });
    assert.equal(discoveryCalls, 1);
    assert.equal(tokenCalls, 1);
    if (kind === 'google') {
      secretUnavailable = true;
      await assert.rejects(provider.callback(callback, transaction, ''), {
        stage: 'AUTH_SECRET_UNAVAILABLE',
      });
      assert.equal(tokenCalls, 1);
      secretUnavailable = false;
      clientSecret = 'fixture-rotated-again';
      assert.equal((await provider.callback(callback, transaction, '')).subject, 'subject');
      assert.equal(discoveryCalls, 1);
      assert.equal(tokenCalls, 2);
    }
    for (const invalid of [
      { iss: 'https://other.example' },
      { aud: 'other-client' },
      { nonce: 'wrong' },
      { exp: 1 },
    ]) {
      alteration = invalid;
      await assert.rejects(provider.callback(callback, transaction, ''));
    }
    alteration = {};
    corrupt = true;
    await assert.rejects(provider.callback(callback, transaction, ''));
    const before = tokenCalls;
    await assert.rejects(
      provider.callback(
        new URL('http://localhost:3000/api/auth/callback?code=valid&state=wrong'),
        transaction,
        '',
      ),
    );
    assert.equal(tokenCalls, before);
  });
