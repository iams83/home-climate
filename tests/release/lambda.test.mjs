import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import {
  loadConfig,
  loadBuildConfig,
  loadEnabledDestinations,
  loadProductDefinition,
  runtimeSnapshot,
} from '../../packages/config/dist/index.js';
const definition = loadProductDefinition(resolve(import.meta.dirname, '../..'));
const unsupported = definition && !definition.destinations.includes('aws');
const awsEnabled = loadEnabledDestinations({
  rootDir: resolve(import.meta.dirname, '../..'),
  env: {},
}).includes('aws');
test(
  'bundle Lambda responde HTTP API v2, API JSON y sin frontend (sin AWS real)',
  { skip: !awsEnabled },
  async () => {
    const root = resolve(import.meta.dirname, '../..');
    const environment = (await readFile(resolve(root, 'release/aws/ENVIRONMENT'), 'utf8')).trim();
    const { name: project } = JSON.parse(
      await readFile(resolve(root, 'release/aws/package.json'), 'utf8'),
    );
    const revision = await readFile(resolve(root, 'release/aws/REVISION'), 'utf8');
    const fixtureFile = resolve(root, 'lambda-http-fixture.yaml');
    process.env.WEB_TEMPLATE_ROOT = resolve(root, 'release/aws');
    delete process.env.WEB_TEMPLATE_ENVIRONMENT;
    process.env.WEB_TEMPLATE_DESTINATION = 'aws';
    process.env.AWS_REGION = 'eu-west-1';
    delete process.env.APP_REVISION;
    process.env.WEB_TEMPLATE_RESOURCES = JSON.stringify({
      project,
      environment,
      destination: 'aws',
      resources: {
        database: { table: 'own-table' },
        files: { bucket: 'own-bucket' },
        secrets: { application: 'own-secret' },
        auth: {
          issuer: 'https://cognito-idp.eu-west-1.amazonaws.com/test-pool',
          clientId: 'client',
        },
      },
    });
    process.env.WEB_TEMPLATE_RUNTIME_CONFIGURATION = JSON.stringify(
      runtimeSnapshot(
        loadConfig({
          rootDir: root,
          environment,
          destination: 'aws',
          env: { WEB_TEMPLATE_RESOURCES: process.env.WEB_TEMPLATE_RESOURCES },
          privateFile: fixtureFile,
          layerContents: {
            [fixtureFile]: JSON.stringify({
              app: { publicUrl: 'https://example.invalid' },
              services: {
                secrets: {
                  provider: 'aws-secrets-manager',
                  secretId: '${resources.secrets.application}',
                },
                database: { provider: 'dynamodb', table: '${resources.database.table}' },
                files: { provider: 's3', bucket: '${resources.files.bucket}' },
                auth: {
                  provider: 'cognito',
                  issuer: '${resources.auth.issuer}',
                  clientId: '${resources.auth.clientId}',
                },
              },
            }),
          },
        }),
      ),
    );
    const { handler } = await import(pathToFileURL(resolve(root, 'release/aws/index.mjs')).href);
    const event = (path) => ({
      version: '2.0',
      routeKey: '$default',
      rawPath: path,
      rawQueryString: '',
      headers: { host: 'api.example' },
      requestContext: {
        accountId: '000000000000',
        apiId: 'test-api',
        domainName: 'api.example',
        domainPrefix: 'api',
        http: {
          method: 'GET',
          path,
          protocol: 'HTTP/1.1',
          sourceIp: '127.0.0.1',
          userAgent: 'test',
        },
        requestId: 'test-request',
        routeKey: '$default',
        stage: '$default',
        time: 'test',
        timeEpoch: 0,
      },
      isBase64Encoded: false,
    });
    const response = await handler(event('/api/hello'), {});
    assert.equal(response.statusCode, 200);
    assert.equal(JSON.parse(response.body).destination, 'aws');
    assert.equal(JSON.parse(response.body).revision, revision);
    assert.equal(JSON.parse(response.body).project, project);
    assert.equal(JSON.parse(response.body).environment, environment);
    const missing = await handler(event('/api/missing'), {});
    assert.equal(missing.statusCode, 404);
    assert.ok(missing.headers['content-type'].includes('application/json'));
    const ui = await handler(event('/'), {});
    assert.equal(ui.statusCode, 404);
    const docs = await handler(event('/api/docs'), {});
    assert.equal(docs.statusCode, 200);
    assert.match(docs.headers['content-type'], /text\/html/);
    assert.ok(docs.body.includes('/api/docs/swagger-ui-bundle.js'));
    for (const file of ['swagger-ui-bundle.js', 'swagger-ui.css', 'swagger-initializer.js']) {
      const asset = await handler(event('/api/docs/' + file), {});
      assert.equal(asset.statusCode, 200);
      assert.ok(asset.body.length > 100);
    }
  },
);

test(
  'bundle Lambda: arranca sin base de datos, ficheros ni Cognito y sin sus entradas de catálogo',
  { skip: !awsEnabled },
  async () => {
    const root = resolve(import.meta.dirname, '../..');
    const environment = (await readFile(resolve(root, 'release/aws/ENVIRONMENT'), 'utf8')).trim();
    const { name: project } = JSON.parse(
      await readFile(resolve(root, 'release/aws/package.json'), 'utf8'),
    );
    const catalog = {
      project,
      environment,
      destination: 'aws',
      resources: { secrets: { application: 'fixture-secret' } },
    };
    const config = loadConfig({
      rootDir: root,
      environment,
      destination: 'aws',
      env: {},
      catalog,
      layerContents: {
        [resolve(root, `config/deployments/${environment}/aws.yaml`)]: JSON.stringify({
          app: { publicUrl: 'https://example.invalid' },
          services: {
            database: { provider: 'none' },
            files: { provider: 'none' },
            auth: { provider: 'none' },
          },
        }),
      },
    });
    const snapshot = runtimeSnapshot(config);
    process.env.WEB_TEMPLATE_ROOT = resolve(root, 'release/aws');
    delete process.env.WEB_TEMPLATE_ENVIRONMENT;
    process.env.WEB_TEMPLATE_DESTINATION = 'aws';
    delete process.env.APP_REVISION;
    process.env.WEB_TEMPLATE_RESOURCES = JSON.stringify(catalog);
    process.env.WEB_TEMPLATE_RUNTIME_CONFIGURATION = JSON.stringify(snapshot);
    const { handler } = await import(
      pathToFileURL(resolve(root, 'release/aws/index.mjs')).href + '?optional'
    );
    const request = async (path) =>
      handler(
        {
          version: '2.0',
          routeKey: '$default',
          rawPath: path,
          rawQueryString: '',
          headers: {
            host: 'api.example',
            cookie: 'wts_' + catalog.project + '_' + catalog.environment + '=' + 's'.repeat(43),
          },
          requestContext: { http: { method: 'GET', path, protocol: 'HTTP/1.1' } },
          isBase64Encoded: false,
        },
        {},
      );
    assert.equal((await request('/api/hello')).statusCode, 200);
    assert.deepEqual(JSON.parse((await request('/api/auth/session')).body), {
      authenticated: false,
    });
    assert.deepEqual(JSON.parse((await request('/api/config')).body).capabilities, {
      database: false,
      files: false,
      auth: false,
    });
    assert.equal((await request('/api/auth/login')).statusCode, 404);
    const spec = JSON.parse((await request('/api/openapi.json')).body);
    assert.equal(spec.paths['/api/product/file'], undefined);
    assert.equal(spec.paths['/api/product/note'], undefined);
  },
);
test('un producto que requiere Node rechaza explícitamente AWS', { skip: !unsupported }, () => {
  const rootDir = resolve(import.meta.dirname, '../..');
  const project = loadBuildConfig({ rootDir, environment: 'dev', env: {} }).project.name;
  assert.throws(
    () =>
      loadConfig({
        rootDir: resolve(import.meta.dirname, '../..'),
        environment: 'dev',
        destination: 'aws',
        env: {},
        catalog: {
          project,
          environment: 'dev',
          destination: 'aws',
          resources: {
            database: { table: 'fixture' },
            files: { bucket: 'fixture' },
            secrets: { application: 'fixture' },
            auth: { issuer: 'https://example.test', clientId: 'fixture' },
          },
        },
      }),
    /PRODUCT_DESTINATION_UNSUPPORTED/,
  );
});
