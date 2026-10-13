import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Server } from 'node:net';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
const root = resolve(import.meta.dirname, '../..'),
  release = resolve(root, 'release/node');
import { createHash, randomBytes } from 'node:crypto';
import { NedbRepository } from '../../apps/backend/dist/nedb-repository.js';
import { smoke } from '../../scripts/smoke.mjs';
import { publicConfigurationFiles } from '../../scripts/release-config.mjs';
import { loadBuildConfig } from '../../packages/config/dist/index.js';
test('artefacto sin node_modules/privados; AWS solo API', async () => {
  for (const kind of ['node', 'aws']) {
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
  assert.ok(!(await readdir(resolve(root, 'release/aws'))).includes('apps'));
});
test('Passenger simulado: bundle arranca fuera del cwd, raíz/subcarpeta y API 404 JSON', async () => {
  const environment = (await readFile(resolve(release, 'ENVIRONMENT'), 'utf8')).trim();
  const { name: project } = JSON.parse(await readFile(resolve(release, 'package.json'), 'utf8'));
  const revision = await readFile(resolve(release, 'REVISION'), 'utf8');
  const variables = [
    'WEB_TEMPLATE_ROOT',
    'WEB_TEMPLATE_DESTINATION',
    'WEB_TEMPLATE_ENVIRONMENT',
    'WEB_TEMPLATE_PRIVATE_CONFIG',
    'APP_REVISION',
  ];
  const previousEnv = Object.fromEntries(variables.map((name) => [name, process.env[name]]));
  const privateDir = await mkdtemp(resolve(tmpdir(), 'template-release-'));
  const original = Server.prototype.listen;
  const previous = process.cwd();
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
  process.chdir(privateDir);
  try {
    const { startServer } = await import(
      pathToFileURL(resolve(release, 'apps/backend/dist/server.js')).href
    );
    for (const base of ['', '/demo']) {
      const databaseFile = resolve(
        privateDir,
        `${project}-${environment}-${base ? 'subfolder' : 'root'}.db`,
      );
      const sessionId = randomBytes(32).toString('base64url');
      const seed = new NedbRepository(databaseFile);
      try {
        await seed.put(
          'session:' + createHash('sha256').update(sessionId).digest('hex'),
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
        `app:\n  publicUrl: http://localhost:3000${base}\n  basePath: ${base || '/'}\nservices:\n  database:\n    provider: nedb\n    file: ${JSON.stringify(databaseFile)}\n`,
      );
      const server = await startServer();
      try {
        const url = `http://127.0.0.1:${server.address().port}${base}`;
        assert.equal((await fetch(url + '/api/hello')).status, 200);
        const docs = await fetch(url + '/api/docs');
        assert.equal(docs.status, 200);
        assert.ok((await docs.text()).includes(`${base}/api/docs/swagger-ui-bundle.js`));
        assert.equal((await fetch(url + '/api/docs/swagger-ui-bundle.js')).status, 200);
        assert.equal((await fetch(url + '/api/docs/swagger-ui.css')).status, 200);
        const index = await fetch(url + '/');
        assert.equal(index.status, 200);
        const html = await index.text();
        assert.ok(html.includes('template-app'));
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
        const saved = await fetch(url + '/api/demo/note', {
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
          (await (await fetch(url + '/api/demo/note', { headers: { cookie } })).json()).text,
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
    delete globalThis.PhusionPassenger;
    for (const [name, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
