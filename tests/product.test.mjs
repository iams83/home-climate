import { documentKey } from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, writeFile, readFile, symlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { execFileSync } from 'node:child_process';
import {
  loadConfig,
  runtimeSnapshot,
  loadProductMetadata,
  collectSecretReferences,
} from '../packages/config/dist/index.js';
import { createApplication } from '../apps/backend/dist/application.js';
import { ProductHttpError } from '../packages/extension-api/dist/backend.js';
import { PlatformClient } from '../packages/extension-api/dist/frontend.js';
import { doubles } from './helpers.mjs';
import { configurationFixture } from './config-fixture.mjs';
import {
  initializeProduct,
  buildProduct,
  packageProduct,
  checkBoundaries,
} from '../scripts/product.mjs';
import { copyPublicConfiguration } from '../scripts/release-config.mjs';
import { createRuntimeConfiguration } from '../utils/deploy-assistant/runtime-configuration.mjs';
const configFor = (root) =>
  loadConfig({ rootDir: root, environment: 'dev', destination: 'local', env: {} });
async function session(config, services, expiresAt = Math.floor(Date.now() / 1000) + 600) {
  const id = 's'.repeat(43);
  await services.repository.put(
    documentKey('session:' + createHash('sha256').update(id).digest('hex')),
    { identity: { issuer: 'https://example.test', subject: 'alice' }, csrfToken: 'csrf-fixture' },
    { expiresAt },
  );
  return {
    cookie: `wts_${config.project.name}_dev=${id}`,
    Origin: config.app.origin,
    'X-CSRF-Token': 'csrf-fixture',
    'Content-Type': 'application/json',
  };
}
test('producto: las rutas privadas cargan sesión; escrituras conservan CSRF y datos separados', async (t) => {
  const config = configFor(await configurationFixture(t));
  config.demo.enabled = false;
  const services = doubles();
  const app = await createApplication({
    config,
    services,
    appOptions: { serveFrontend: false },
    product: ({ routes, documents }) => {
      routes.register(
        {
          method: 'get',
          path: '/public',
          access: 'public',
          description: 'Público',
          output: z.object({ ok: z.boolean() }),
        },
        () => ({ ok: true }),
      );
      routes.register(
        {
          method: 'get',
          path: '/private',
          access: 'session',
          description: 'Privado',
          output: z.object({ subject: z.string() }),
        },
        ({ principal }) => ({ subject: principal.subject }),
      );
      routes.register(
        {
          method: 'put',
          path: '/record',
          access: 'session',
          description: 'Guardar',
          input: z.object({ text: z.string() }),
          output: z.object({ revision: z.number() }),
        },
        async ({ input }) => ({
          revision: await documents.put(documentKey('session:reserved'), input, {
            expectedRevision: 0,
          }),
        }),
      );
      routes.register(
        {
          method: 'get',
          path: '/missing',
          access: 'session',
          description: 'No existe',
          output: z.object({}),
        },
        () => {
          throw new ProductHttpError(404, 'ORDER_NOT_FOUND');
        },
      );
    },
  });
  t.after(() => app.close());
  const headers = await session(config, services);
  assert.equal((await app.app.request('/api/product/public')).status, 200);
  assert.equal((await app.app.request('/api/product/private')).status, 401);
  const privateResponse = await app.app.request('/api/product/private', { headers });
  assert.deepEqual(await privateResponse.json(), { subject: 'alice' });
  assert.equal(privateResponse.headers.get('cache-control'), 'no-store');
  assert.equal(
    (
      await app.app.request('/api/product/record', {
        method: 'PUT',
        headers: { cookie: headers.cookie, Origin: config.app.origin },
        body: '{}',
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await app.app.request('/api/product/record', {
        method: 'PUT',
        headers,
        body: '{"text":"hola"}',
      })
    ).status,
    200,
  );
  assert.ok(
    services.repository.records.has(
      JSON.stringify([`product:${config.project.name}:dev:session`, 'reserved']),
    ),
  );
  assert.ok(!services.repository.records.has(JSON.stringify(['session', 'reserved'])));
  assert.equal(
    (
      await app.app.request('/api/product/record', {
        method: 'PUT',
        headers,
        body: '{"text":"otro"}',
      })
    ).status,
    409,
  );
  assert.equal(
    (await app.app.request('/api/product/record', { method: 'PUT', headers, body: '{"text":7}' }))
      .status,
    400,
  );
  assert.equal((await app.app.request('/api/product/missing', { headers })).status, 404);
  assert.equal((await app.app.request('/api/product/note', { headers })).status, 404);
  await session(config, services, Math.floor(Date.now() / 1000) - 1);
  assert.equal((await app.app.request('/api/product/private', { headers })).status, 401);
});
test('producto: cierre idempotente, limpieza al fallar y rechazo de registro inseguro', async (t) => {
  const config = configFor(await configurationFixture(t));
  for (const invalid of [
    { method: 'post', path: '/bad-access', access: 'anonymous' },
    { method: 'get', path: '/../auth', access: 'session' },
    { method: 'get', path: '/implicit' },
  ])
    await assert.rejects(
      createApplication({
        config,
        services: doubles(),
        product: ({ routes }) =>
          routes.register({ ...invalid, description: 'Error', output: z.object({}) }, () => ({})),
      }),
      /PRODUCT_ROUTE_INVALID/,
    );
  const events = [];
  await assert.rejects(
    createApplication({
      config,
      services: doubles(),
      product: ({ onDispose }) => {
        onDispose(() => events.push('clean'));
        throw new Error('startup');
      },
    }),
    /startup/,
  );
  assert.deepEqual(events, ['clean']);
  const services = doubles();
  services.repository.close = async () => events.push('repository');
  const application = await createApplication({
    config,
    services,
    product: ({ onDispose }) => {
      onDispose(() => events.push('product'));
    },
  });
  await Promise.all([application.close(), application.close()]);
  assert.deepEqual(events, ['clean', 'product', 'repository']);
});
test('cliente: 401 invalida respuestas anteriores y no expone el token CSRF', async () => {
  let release;
  const client = new PlatformClient('/mount/api', async (path) => {
    if (path.endsWith('/auth/session'))
      return Response.json({
        authenticated: true,
        identity: { issuer: 'i', subject: 's' },
        csrfToken: 'fictional-csrf',
      });
    if (path.endsWith('/slow'))
      return new Promise((done) => {
        release = () => done(Response.json({ private: 'old-session' }));
      });
    return Response.json({ error: { code: 'AUTH_REQUIRED' } }, { status: 401 });
  });
  await client.refreshSession();
  assert.equal(client.state.csrfToken, undefined);
  const pending = client.request('slow');
  await assert.rejects(client.request('expired'), (error) => error.status === 401);
  release();
  await assert.rejects(pending, /SESSION_CHANGED/);
  assert.equal(client.state.authenticated, false);
});
async function productFixture(t) {
  const root = await configurationFixture(t);
  execFileSync('git', ['init'], { cwd: root, stdio: 'pipe' });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=.git/no-hooks',
      'commit',
      '--allow-empty',
      '-m',
      'template baseline',
    ],
    { cwd: root, stdio: 'pipe' },
  );
  await initializeProduct('derived-project', root);
  await copyFile(
    new URL('../tsconfig.base.json', import.meta.url),
    resolve(root, 'tsconfig.base.json'),
  );
  await writeFile(resolve(root, 'package.json'), '{"type":"module"}');
  await symlink(
    fileURLToPath(new URL('../node_modules', import.meta.url)),
    resolve(root, 'node_modules'),
    'junction',
  );
  return root;
}
test('fork generado: configuración, build, bundle, secretos declarados y versiones', async (t) => {
  const root = await productFixture(t);
  const config = configFor(root);
  assert.equal(config.project.name, 'derived-project');
  assert.equal(config.demo.enabled, false);
  assert.deepEqual(config.product.public, { title: 'derived-project' });
  assert.equal(runtimeSnapshot(config).configuration.product.configVersion, 1);
  const editor = createRuntimeConfiguration({ root });
  const state = { environment: 'dev', branch: 'dev', context: 'fixture' };
  assert.equal((await editor.effective('local', state)).valid, true);
  assert.equal((await editor.effective('dinahosting', state)).valid, true);
  assert.ok((await editor.load('local', state)).files.some((file) => file.id === 'product-base'));
  await assert.rejects(initializeProduct('other', root), /PRODUCT_ALREADY_EXISTS/);
  await buildProduct(root);
  const output = resolve(root, 'artifact');
  await mkdir(output);
  await copyPublicConfiguration(root, output);
  await packageProduct(root, output);
  assert.deepEqual(JSON.parse(await readFile(resolve(output, 'APPLICATION'), 'utf8')), {
    mode: 'product',
    templateApi: 2,
    destinations: ['local', 'dinahosting', 'aws'],
  });
  const packaged = loadConfig({
    rootDir: output,
    environment: 'dev',
    destination: 'local',
    env: { WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(runtimeSnapshot(config)) },
  });
  const app = await createApplication({
    config: packaged,
    services: doubles(),
    appOptions: { serveFrontend: false },
  });
  t.after(() => app.close());
  assert.deepEqual(await (await app.app.request('/api/product/hello')).json(), {
    message: 'derived-project',
  });
  assert.equal((await app.app.request('/api/product/identity')).status, 401);
  assert.equal((await app.app.request('/api/product/note')).status, 401);
  const definitionPath = resolve(root, 'product/definition/index.cjs');
  await writeFile(
    definitionPath,
    (await readFile(definitionPath, 'utf8')).replace(
      /secretAliases:\s*\[[^\]]*\]/,
      'secretAliases: []',
    ),
  );
  const basePath = resolve(root, 'product/config/base.yaml');
  await writeFile(
    basePath,
    (await readFile(basePath, 'utf8')).replace(
      /  secrets:\s*\n    signingKey:[^\n]*/,
      '  secrets: {}',
    ),
  );
  const withoutHmac = configFor(root);
  assert.deepEqual(withoutHmac.product.secrets, {});
  assert.ok(
    !collectSecretReferences(runtimeSnapshot(withoutHmac).configuration).includes(
      'global.demo.signingKey',
    ),
  );
  await writeFile(
    resolve(root, 'product/config/environments/dev.yaml'),
    'product:\n  public:\n    title: ${config.product.secrets.payment}\n  secrets:\n    payment: ${secret.fictional.payment}\n',
  );
  assert.throws(() => configFor(root), /secreto no admitida/);
  await writeFile(
    resolve(root, 'product/config/environments/dev.yaml'),
    'product:\n  configVersion: 9\n',
  );
  assert.throws(() => configFor(root), /PRODUCT_CONFIG_INCOMPATIBLE/);
  await writeFile(
    resolve(root, 'product/template.json'),
    '{"mode":"product","templateApi":9,"suites":["app"]}',
  );
  assert.throws(() => loadProductMetadata(root), /PRODUCT_API_INCOMPATIBLE/);
});
test('metadatos: fuente y paquete exigen el modo y la API vigentes', async (t) => {
  const root = await productFixture(t);
  const source = resolve(root, 'product/template.json');
  const packaged = resolve(root, 'APPLICATION');
  for (const path of [source, packaged]) {
    for (const value of [
      { templateApi: 2 },
      { mode: 'unknown', templateApi: 2 },
      { mode: 'product', templateApi: 1 },
      { mode: 'demo', templateApi: 1 },
    ]) {
      await writeFile(path, JSON.stringify(value));
      assert.throws(() => loadProductMetadata(root), /PRODUCT_API_INCOMPATIBLE/);
    }
    await writeFile(path, JSON.stringify({ mode: 'demo', templateApi: 2 }));
    if (path === packaged) assert.equal(loadProductMetadata(root), undefined);
    else assert.throws(() => loadProductMetadata(root), /PRODUCT_API_INCOMPATIBLE/);
    await writeFile(path, JSON.stringify({ mode: 'product', templateApi: 2 }));
    assert.equal(loadProductMetadata(root).mode, 'product');
  }
});
test('frontera: impide importar el núcleo y módulos de servidor desde el navegador', async (t) => {
  const root = await productFixture(t);
  await checkBoundaries(root);
  await writeFile(
    resolve(root, 'product/backend/src/internal.ts'),
    "import '../../../apps/backend/src/app.js';",
  );
  await assert.rejects(checkBoundaries(root), /PRODUCT_INTERNAL_IMPORT/);
  await writeFile(resolve(root, 'product/backend/src/internal.ts'), '');
  await writeFile(resolve(root, 'product/frontend/src/internal.ts'), "import '@project/backend';");
  await assert.rejects(checkBoundaries(root), /PRODUCT_BROWSER_IMPORT/);
  await writeFile(
    resolve(root, 'product/frontend/src/internal.ts'),
    "import '@project/contracts';",
  );
  await writeFile(resolve(root, 'product/contracts/src/internal.ts'), "import '@project/backend';");
  await assert.rejects(checkBoundaries(root), /PRODUCT_BROWSER_IMPORT/);
});
test('frontera: paquetes compartidos declarados de navegador y aplicaciones locales independientes', async (t) => {
  const root = await productFixture(t);
  await mkdir(resolve(root, 'product/widgets/src'), { recursive: true });
  await writeFile(
    resolve(root, 'product/widgets/package.json'),
    '{"name":"@project/widgets","private":true,"webTemplate":{"browser":true}}',
  );
  const source = resolve(root, 'product/widgets/src/index.ts');
  await writeFile(source, "import 'node:fs';");
  await assert.rejects(checkBoundaries(root), /PRODUCT_BROWSER_IMPORT/);
  await writeFile(source, "import '../../backend/src/index.js';");
  await assert.rejects(checkBoundaries(root), /PRODUCT_BROWSER_IMPORT/);
  await writeFile(source, "export const widget = 'ok';");
  const metadataFile = resolve(root, 'product/template.json');
  const metadata = JSON.parse(await readFile(metadataFile, 'utf8'));
  await mkdir(resolve(root, 'local-tool'));
  await writeFile(
    resolve(root, 'local-tool/package.json'),
    '{"private":true,"workspaces":["apps/*"]}',
  );
  await writeFile(metadataFile, JSON.stringify({ ...metadata, localApplications: ['local-tool'] }));
  await checkBoundaries(root);
  await writeFile(metadataFile, JSON.stringify({ ...metadata, localApplications: ['apps'] }));
  await assert.rejects(checkBoundaries(root), /PRODUCT_LOCAL_APPLICATION_INVALID/);
  await writeFile(metadataFile, JSON.stringify({ ...metadata, localApplications: '../outside' }));
  await assert.rejects(checkBoundaries(root), /PRODUCT_LOCAL_APPLICATION_INVALID/);
});

test('documentos: errores de idempotencia y commit incierto conservan estado HTTP y códigos públicos', async (t) => {
  const { DocumentRequestMismatchError, DocumentCommitUnknownError } =
    await import('../packages/extension-api/dist/backend.js');
  let failure;
  const application = await createApplication({
    config: configFor(await configurationFixture(t)),
    services: doubles(),
    product: ({ routes }) =>
      routes.register(
        {
          method: 'get',
          path: '/document-failure',
          access: 'public',
          output: z.object({}),
          description: 'Synthetic failure',
        },
        () => {
          throw failure;
        },
      ),
    appOptions: { serveFrontend: false },
  });
  t.after(() => application.close());
  for (const [error, status, code] of [
    [
      new DocumentRequestMismatchError('synthetic private detail'),
      409,
      'DOCUMENT_REQUEST_MISMATCH',
    ],
    [new DocumentCommitUnknownError('synthetic private detail'), 503, 'DOCUMENT_COMMIT_UNKNOWN'],
  ]) {
    failure = error;
    const response = await application.app.request('/api/product/document-failure');
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: { code } });
  }
});
