import { documentKey } from '../helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Server } from 'node:net';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { WebSocket } from 'ws';
const root = resolve(import.meta.dirname, '../..'),
  release = resolve(root, 'release/node');
import { createHash, randomBytes } from 'node:crypto';
import { SqliteRepository } from '../../apps/backend/dist/sqlite-repository.js';
import { encryptSecrets } from '../../apps/backend/dist/secrets.js';
import { smoke } from '../../scripts/smoke.mjs';
import { assertBuildArtifact } from '../../scripts/aws-artifact.mjs';
import { publicConfigurationFiles } from '../../scripts/release-config.mjs';
import {
  loadBuildConfig,
  loadConfig,
  loadEnabledDestinations,
  loadLayers,
  loadProductMetadata,
  runtimeSnapshot,
} from '../../packages/config/dist/index.js';
const enabled = loadEnabledDestinations({ rootDir: root, env: {} });
const artifacts = [
  ...(enabled.some((destination) => destination !== 'aws') ? ['node'] : []),
  ...(enabled.includes('aws') ? ['aws'] : []),
];
test('artefacto sin node_modules/privados; AWS solo API', async () => {
  for (const kind of artifacts) {
    const output = resolve(root, 'release', kind);
    const manifest = JSON.parse(await readFile(resolve(output, 'package.json'), 'utf8'));
    const environment = (await readFile(resolve(output, 'ENVIRONMENT'), 'utf8')).trim();
    const config = loadBuildConfig({ rootDir: output, environment, env: {} });
    assert.equal(manifest.name, config.project.name);
    const entries = await readdir(resolve(root, 'release', kind));
    assert.ok(!entries.includes('node_modules'));
    assert.ok(!entries.includes('.local'));
    assert.ok(
      !(await readdir(resolve(root, 'release', kind, 'config'))).includes('private.example.yaml'),
    );
    const configRoot = resolve(root, 'release', kind, 'config');
    const configEntries = await readdir(configRoot, { recursive: true, withFileTypes: true });
    const allowed = new Set(publicConfigurationFiles.map((file) => resolve(configRoot, file)));
    for (const entry of configEntries) {
      assert.equal(entry.isSymbolicLink(), false);
      if (entry.isFile()) assert.ok(allowed.has(resolve(entry.parentPath, entry.name)), entry.name);
    }
  }
  if (!enabled.includes('aws')) return;
  assert.ok(!(await readdir(resolve(root, 'release/aws'))).includes('apps'));
  const aws = resolve(root, 'release/aws');
  const { name: project } = JSON.parse(await readFile(resolve(aws, 'package.json'), 'utf8'));
  const environment = (await readFile(resolve(aws, 'ENVIRONMENT'), 'utf8')).trim();
  const revision = (await readFile(resolve(aws, 'REVISION'), 'utf8')).trim();
  assert.match(
    await assertBuildArtifact(root, { project, environment, revision }),
    /^[a-f0-9]{64}$/,
  );
});
test('Passenger simulado: bundle arranca fuera del cwd, raíz/subcarpeta y API 404 JSON', async (t) => {
  if (!enabled.includes('dinahosting')) return t.skip('Dinahosting deshabilitado');
  const environment = (await readFile(resolve(release, 'ENVIRONMENT'), 'utf8')).trim();
  const { name: project } = JSON.parse(await readFile(resolve(release, 'package.json'), 'utf8'));
  const revision = await readFile(resolve(release, 'REVISION'), 'utf8');
  const productSecrets = Object.fromEntries(
    Object.values(
      loadLayers({
        rootDir: release,
        environment,
        destination: 'dinahosting',
        includeMount: false,
        env: {},
      }).raw.product?.secrets ?? {},
    ).map((reference) => [reference.slice('${secret.'.length, -1), 'fictional-product-secret']),
  );
  const variables = [
    'WEB_TEMPLATE_ROOT',
    'WEB_TEMPLATE_DESTINATION',
    'WEB_TEMPLATE_ENVIRONMENT',
    'WEB_TEMPLATE_PRIVATE_CONFIG',
    'WEB_TEMPLATE_RUNTIME_CONFIG',
    'WEB_TEMPLATE_SECRETS_KEY_FILE',
    'WEB_TEMPLATE_SECRETS_KEY',
    'APP_REVISION',
  ];
  const previousEnv = Object.fromEntries(variables.map((name) => [name, process.env[name]]));
  const privateDir = await mkdtemp(resolve(tmpdir(), 'template-release-'));
  const original = Server.prototype.listen;
  const previous = process.cwd();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (resource, options) => {
    const url = new URL(resource instanceof Request ? resource.url : resource);
    if (
      url.hostname === 'accounts.google.com' &&
      url.pathname.endsWith('.well-known/openid-configuration')
    )
      return Response.json({
        issuer: 'https://accounts.google.com',
        authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
        token_endpoint: 'https://accounts.google.com/token',
        jwks_uri: 'https://accounts.google.com/jwks',
        response_types_supported: ['code'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: ['client_secret_post'],
      });
    return originalFetch(resource, options);
  };
  let configured = false;
  globalThis.PhusionPassenger = {
    configure(options) {
      configured = options.autoInstall === false;
    },
  };
  Server.prototype.listen = function (...args) {
    if (args[0] === 'passenger') return original.call(this, 0, '127.0.0.1', args[1]);
    return original.apply(this, args);
  };
  process.env.WEB_TEMPLATE_ROOT = release;
  process.env.WEB_TEMPLATE_DESTINATION = 'dinahosting';
  delete process.env.WEB_TEMPLATE_ENVIRONMENT;
  delete process.env.APP_REVISION;
  process.env.WEB_TEMPLATE_PRIVATE_CONFIG = resolve(privateDir, 'private.yaml');
  delete process.env.WEB_TEMPLATE_SECRETS_KEY;
  await mkdir(resolve(privateDir, '.local'));
  await writeFile(
    resolve(privateDir, '.local/secrets.enc.json'),
    encryptSecrets(
      {
        'global.demo.signingKey': 'fictional-signing-key',
        'google.clientSecret': 'fictional-google-secret',
        ...productSecrets,
      },
      'fictional-generation-password',
    ),
    { mode: 0o600 },
  );
  process.env.WEB_TEMPLATE_SECRETS_KEY_FILE = resolve(privateDir, 'passenger-key.json');
  await writeFile(
    process.env.WEB_TEMPLATE_SECRETS_KEY_FILE,
    JSON.stringify({
      keyEnv: 'WEB_TEMPLATE_SECRETS_KEY',
      password: 'fictional-generation-password',
    }),
    { mode: 0o600 },
  );
  process.chdir(privateDir);
  try {
    for (const base of ['', '/demo', '/login-error']) {
      const databaseFile = resolve(
        privateDir,
        `${project}-${environment}-${base ? base.slice(1) : 'root'}.db`,
      );
      const sessionId = randomBytes(32).toString('base64url');
      const seed = new SqliteRepository(databaseFile);
      try {
        await seed.put(
          documentKey('session:' + createHash('sha256').update(sessionId).digest('hex')),
          {
            identity: { issuer: 'https://test.example', subject: 'artifact' },
            csrfToken: 'test-csrf',
          },
          { expiresAt: Date.now() / 1000 + 60 },
        );
      } finally {
        await seed.close();
      }
      await writeFile(
        process.env.WEB_TEMPLATE_PRIVATE_CONFIG,
        `app:\n  homeDir: ${JSON.stringify(privateDir)}\n  publicUrl: http://localhost:3000${base}\nservices:\n  database:\n    provider: sqlite\n    file: ${JSON.stringify(databaseFile)}\n  auth:\n    provider: google\n    clientId: ${base === '/login-error' ? "''" : 'fictional-google-client'}\n    clientSecret: \u0024{secret.google.clientSecret}\n`,
      );
      process.env.WEB_TEMPLATE_RUNTIME_CONFIG = resolve(privateDir, 'runtime.yaml');
      await writeFile(
        process.env.WEB_TEMPLATE_RUNTIME_CONFIG,
        JSON.stringify(
          runtimeSnapshot(
            loadConfig({
              rootDir: release,
              destination: 'dinahosting',
              environment,
              privateFile: process.env.WEB_TEMPLATE_PRIVATE_CONFIG,
              env: {},
            }),
          ),
        ),
      );
      const require = createRequire(import.meta.url);
      delete require.cache[require.resolve(resolve(release, 'start.cjs'))];
      const server = await require(resolve(release, 'start.cjs'));
      assert.equal(process.env.WEB_TEMPLATE_SECRETS_KEY, undefined);
      try {
        const url = `http://127.0.0.1:${server.address().port}${base}`;
        // Every resource is reported even when Google is not configured.
        const health = await fetch(url + '/api/health');
        assert.equal(health.status, base === '/login-error' ? 503 : 200);
        assert.deepEqual(await health.json(), {
          ok: base !== '/login-error',
          revision,
          resources: {
            secrets: 'OK',
            files: 'OK',
            database: 'OK',
            auth: base === '/login-error' ? 'ERROR' : 'OK',
          },
        });
        if (base === '/login-error') {
          assert.equal(health.headers.get('X-Health-Diagnostics'), 'file');
          assert.match(
            await readFile(resolve(privateDir, '.local/diagnostics/health.log'), 'utf8'),
            /HEALTH_AUTH_UNAVAILABLE\n$/,
          );
          assert.equal((await fetch(url + '/.local/diagnostics/health.log')).status, 404);
        }
        const login = await fetch(url + '/api/auth/login', { redirect: 'manual' });
        if (base === '/login-error') {
          assert.equal(login.status, 503);
          assert.equal(login.headers.get('X-Auth-Diagnostics'), 'file');
          assert.deepEqual(await login.json(), { error: { code: 'PROVIDER_UNAVAILABLE' } });
          assert.match(
            await readFile(resolve(privateDir, '.local/diagnostics/auth.log'), 'utf8'),
            /\[auth\/login\] AUTH_CLIENT_NOT_CONFIGURED\n$/,
          );
          assert.equal((await fetch(url + '/.local/diagnostics/auth.log')).status, 404);
          continue;
        }
        assert.equal(login.status, 302);
        const authorization = new URL(login.headers.get('location'));
        assert.equal(authorization.origin, 'https://accounts.google.com');
        assert.equal(
          authorization.searchParams.get('redirect_uri'),
          `http://localhost:3000${base}/api/auth/callback`,
        );
        assert.equal(process.env.WEB_TEMPLATE_SECRETS_KEY, undefined);
        assert.equal((await fetch(url + '/api/hello')).status, 200);
        const docs = await fetch(url + '/api/docs');
        assert.equal(docs.status, 200);
        assert.ok((await docs.text()).includes(`${base}/api/docs/swagger-ui-bundle.js`));
        assert.equal((await fetch(url + '/api/docs/swagger-ui-bundle.js')).status, 200);
        assert.equal((await fetch(url + '/api/docs/swagger-ui.css')).status, 200);
        const index = await fetch(url + '/');
        assert.equal(index.status, 200);
        const html = await index.text();
        assert.ok(html.includes('application-host'));
        const asset = html.match(/src="([^"]+\.js)"/)[1];
        assert.equal((await fetch(new URL(asset, url + '/'))).status, 200);
        await smoke(url, { project, environment, revision });
        for (const route of ['nested/route', 'nested/']) {
          const pageUrl = url + '/' + route;
          const nested = await fetch(pageUrl);
          assert.equal(nested.status, 200);
          const markup = await nested.text();
          const baseHref = markup.match(/<base href="([^"]+)"/)[1];
          assert.equal(baseHref, (base || '') + '/');
          const script = markup.match(/src="([^"]+\.js)"/)[1];
          const response = await fetch(new URL(script, new URL(baseHref, pageUrl)));
          assert.equal(response.status, 200);
          assert.match(response.headers.get('content-type'), /javascript/);
        }
        const missing = await fetch(url + '/api/missing');
        assert.equal(missing.status, 404);
        assert.match(missing.headers.get('content-type'), /application\/json/);
        assert.equal((await fetch(url + '/missing.js')).status, 404);
        // Exercise the embedded driver inside the standalone bundle, using only test credentials.
        const cookie = `wts_${project}_${environment}=` + sessionId;
        const session = await (
          await fetch(url + '/api/auth/session', { headers: { cookie } })
        ).json();
        assert.equal(session.authenticated, true);
        if (loadProductMetadata(release)) continue;
        const socket = new WebSocket(url.replace('http:', 'ws:') + '/api/product/echo/ws', {
          headers: { cookie, Origin: 'http://localhost:3000' },
          handshakeTimeout: 3000,
        });
        try {
          await once(socket, 'open');
          const reply = once(socket, 'message');
          socket.send('Eco del paquete Passenger');
          assert.equal((await reply)[0].toString(), 'Eco del paquete Passenger');
        } finally {
          const closed = once(socket, 'close');
          socket.close();
          await closed;
        }
        const signed = await fetch(url + '/api/product/secret', {
          method: 'POST',
          headers: { cookie, Origin: 'http://localhost:3000', 'X-CSRF-Token': session.csrfToken },
        });
        assert.equal(signed.status, 200);
        assert.equal((await signed.json()).configured, true);
        assert.equal(process.env.WEB_TEMPLATE_SECRETS_KEY, undefined);
        const saved = await fetch(url + '/api/product/note', {
          method: 'PUT',
          headers: {
            cookie,
            Origin: 'http://localhost:3000',
            'X-CSRF-Token': session.csrfToken,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ text: 'bundle persisted', expectedRevision: 0 }),
        });
        assert.equal(saved.status, 200);
        assert.equal(
          (await (await fetch(url + '/api/product/note', { headers: { cookie } })).json()).text,
          'bundle persisted',
        );
      } finally {
        server.close();
        await once(server, 'close');
      }
    }
    assert.equal(configured, true);
  } finally {
    process.chdir(previous);
    Server.prototype.listen = original;
    globalThis.fetch = originalFetch;
    delete globalThis.PhusionPassenger;
    for (const [name, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
