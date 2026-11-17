import { documentKey } from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, copyFile, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { configurationFixture } from './config-fixture.mjs';
import { initializeProduct, publicFiles } from '../scripts/product.mjs';
import {
  assertBuildArtifact,
  assertSourceRevision,
  awsFrontendPath,
} from '../scripts/aws-artifact.mjs';
import { publicEnvironment } from '../utils/deploy-assistant/local-runtime.mjs';
import { doubles } from './helpers.mjs';
test(
  'fork: merge real, conflicto de lockfile y paquete actualizado conservan el negocio',
  { timeout: 180000 },
  async (t) => {
    const root = await configurationFixture(t);
    const original = fileURLToPath(new URL('../', import.meta.url));
    for (const dir of ['apps', 'packages', 'modules', 'scripts', 'scaffolds'])
      for (const file of await publicFiles(resolve(original, dir))) {
        if (
          !/\.(?:ts|mjs|cjs|html|css|svg|yaml)$/.test(file) &&
          !/\b(?:package(?:-lock)?|tsconfig)\.json$/.test(file)
        )
          continue;
        const target = resolve(root, relative(original, file));
        await mkdir(dirname(target), { recursive: true });
        await copyFile(file, target);
      }
    for (const file of [
      'package.json',
      'package-lock.json',
      'tsconfig.base.json',
      'start.cjs',
      '.dockerignore',
    ])
      await copyFile(resolve(original, file), resolve(root, file));
    await writeFile(
      resolve(root, '.gitignore'),
      'node_modules/\n.generated/\nrelease/\n**/dist/\n.local/\n',
    );
    const env = publicEnvironment();
    const options = { cwd: root, env, stdio: 'pipe' };
    const npmCli =
      process.env.npm_execpath ??
      resolve(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
    const git = (...args) =>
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
          ...args,
        ],
        options,
      )
        .toString()
        .trim();
    git('init', '--initial-branch=template');
    git('config', 'core.autocrlf', 'false');
    git('add', '.');
    git('commit', '-m', 'Template A');
    git('switch', '-c', 'project');
    await initializeProduct('fork-regression', root);
    // The fork tests the demo first, then replaces its product-owned code.
    await writeFile(
      resolve(root, 'product/contracts/src/index.ts'),
      "import {z} from 'zod'; export const orderSchema=z.object({id:z.string(),owner:z.string()}).strict();\n",
    );
    await writeFile(
      resolve(root, 'product/backend/src/index.ts'),
      "import type {ProductBackend} from '@web-template-project/extension-api/backend'; import {orderSchema} from '@project/contracts'; import {parse} from 'yaml'; export const createProductBackend:ProductBackend=({routes})=>{routes.register({method:'get',path:'/order',access:'session',description:'Pedido propio',output:orderSchema},({principal})=>({id:parse('id: order-1').id,owner:principal!.subject}));};\n",
    );
    await rm(resolve(root, 'product/backend/src/demo.ts'));
    await writeFile(
      resolve(root, 'product/frontend/src/index.ts'),
      "import type {ProductFrontend} from '@web-template-project/extension-api/frontend'; export const mountProduct:ProductFrontend=({project})=>{const title=document.createElement('h1');title.textContent=project;return title;};\n",
    );
    await mkdir(resolve(root, 'product/frontend/public'));
    await writeFile(
      resolve(root, 'product/frontend/public/robots.txt'),
      'User-agent: *\nDisallow:\n',
    );
    const manifest = JSON.parse(
      await readFile(resolve(root, 'product/backend/package.json'), 'utf8'),
    );
    manifest.dependencies.yaml = '2.9.1';
    await writeFile(
      resolve(root, 'product/backend/package.json'),
      JSON.stringify(manifest, null, 2),
    );
    await writeFile(
      resolve(root, 'product/definition/index.cjs'),
      "const {z}=require('zod');exports.definition={templateApi:2,configVersion:1,publicSchema:z.object({title:z.string()}).strict(),serverSchema:z.object({}).strict(),secretAliases:[],destinations:['local','dinahosting','aws']};\n",
    );
    await writeFile(
      resolve(root, 'product/config/base.yaml'),
      'project:\n  name: fork-regression\nproduct:\n  configVersion: 1\n  public:\n    title: Pedidos\n  server: {}\n  secrets: {}\n',
    );
    await writeFile(
      resolve(root, 'product/tests/app/identity.test.mjs'),
      "import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';const {createProductBackend}=createRequire(import.meta.url)('../../../.generated/product/backend.cjs');test('pedido por identidad',async()=>{let handler;await createProductBackend({routes:{register:(_spec,run)=>handler=run}});assert.deepEqual(await handler({principal:{subject:'alice'}}),{id:'order-1',owner:'alice'});});\n",
    );
    const changeLock = async (version) => {
      const path = resolve(root, 'package-lock.json');
      const lock = JSON.parse(await readFile(path, 'utf8'));
      lock.version = version;
      await writeFile(path, JSON.stringify(lock, null, 2) + '\n');
    };
    await changeLock('0.1.1');
    git('add', 'product', 'package-lock.json');
    git('commit', '-m', 'Fork business and dependencies');
    const hashes = async () =>
      Object.fromEntries(
        await Promise.all(
          git('ls-files', 'product')
            .split(/\r?\n/)
            .filter((file) => file !== 'product/template.json')
            .map(async (file) => [
              file,
              createHash('sha256')
                .update(await readFile(resolve(root, file)))
                .digest('hex'),
            ]),
        ),
      );
    const before = await hashes();
    git('switch', 'template');
    const appPath = resolve(root, 'apps/backend/src/app.ts');
    const appSource = await readFile(appPath, 'utf8');
    await writeFile(
      appPath,
      appSource.replace(
        "c.header('Referrer-Policy', 'same-origin');",
        "c.header('Referrer-Policy', 'no-referrer');",
      ),
    );
    await changeLock('0.1.2');
    git('add', 'apps/backend/src/app.ts', 'package-lock.json');
    git('commit', '-m', 'Template B compatible HTTP hardening');
    git('switch', 'project');
    assert.throws(() => git('merge', '--no-ff', 'template'), /Command failed/);
    assert.equal(git('diff', '--name-only', '--diff-filter=U'), 'package-lock.json');
    // Seed the parseable lock from upstream, then let npm reconcile all manifests,
    // including the additional dependency owned by the product.
    await writeFile(
      resolve(root, 'package-lock.json'),
      git('show', 'template:package-lock.json') + '\n',
    );
    // npm ci caches locked tarballs, but lock reconciliation can still need registry metadata.
    execFileSync(
      process.execPath,
      [npmCli, 'install', '--prefer-offline', '--ignore-scripts', '--no-audit', '--no-fund'],
      options,
    );
    const template = JSON.parse(await readFile(resolve(root, 'product/template.json'), 'utf8'));
    template.acceptedRevision = git('rev-parse', 'template');
    await writeFile(resolve(root, 'product/template.json'), JSON.stringify(template, null, 2));
    git('add', 'package-lock.json', 'product/template.json');
    git('commit', '-m', 'Integrate template B');
    assert.deepEqual(await hashes(), before);
    const revision = git('rev-parse', 'HEAD');
    const environment = process.env.WEB_TEMPLATE_ENVIRONMENT ?? 'dev';
    execFileSync(process.execPath, [npmCli, 'run', 'release'], {
      ...options,
      env: { ...env, WEB_TEMPLATE_ENVIRONMENT: environment, APP_REVISION: revision },
    });
    assertSourceRevision(root, revision);
    assert.throws(() => assertSourceRevision(root, '0'.repeat(40)), /HEAD no coincide/);
    const expected = { project: 'fork-regression', environment, revision };
    const digest = await assertBuildArtifact(root, expected);
    assert.match(digest, /^[a-f0-9]{64}$/);
    const bundle = resolve(root, 'release/aws/index.mjs');
    const originalBundle = await readFile(bundle, 'utf8');
    await writeFile(bundle, originalBundle + '\n// fixture change');
    assert.notEqual(await assertBuildArtifact(root, expected), digest);
    await writeFile(bundle, originalBundle);
    const unexpected = resolve(root, 'release/aws/unexpected.txt');
    await writeFile(unexpected, 'fixture');
    await assert.rejects(assertBuildArtifact(root, expected), /ruta no permitida/);
    await rm(unexpected);
    const entry = resolve(root, awsFrontendPath, 'index.html');
    const originalEntry = await readFile(entry, 'utf8');
    await writeFile(
      entry,
      originalEntry.replace(/(<script\b[^>]*\bsrc=")[^"]+/, '$1/assets/missing.js'),
    );
    await assert.rejects(assertBuildArtifact(root, expected), /Asset frontend ausente o inválido/);
    await writeFile(entry, originalEntry);
    await assert.rejects(
      assertBuildArtifact(root, { ...expected, project: 'otro' }),
      /Identidad del paquete Lambda/,
    );
    execFileSync(process.execPath, ['--test', 'product/tests/app/identity.test.mjs'], options);
    const library = await import(pathToFileURL(resolve(root, 'packages/config/dist/index.js')));
    const { createApplication } = await import(
      pathToFileURL(resolve(root, 'apps/backend/dist/application.js'))
    );
    const sourceConfig = library.loadConfig({
      rootDir: root,
      environment,
      destination: 'local',
      env: {},
    });
    const packaged = library.loadConfig({
      rootDir: resolve(root, 'release/node'),
      environment,
      destination: 'local',
      env: {
        WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(library.runtimeSnapshot(sourceConfig)),
      },
    });
    const services = doubles();
    const application = await createApplication({
      config: packaged,
      services,
      appOptions: { serveFrontend: false, revision: library.loadRevision(packaged.rootDir, {}) },
    });
    t.after(() => application.close());
    const id = 'p'.repeat(43);
    await services.repository.put(
      documentKey('session:' + createHash('sha256').update(id).digest('hex')),
      { identity: { issuer: 'https://example.test', subject: 'alice' }, csrfToken: 'fixture' },
      { expiresAt: Math.floor(Date.now() / 1000) + 300 },
    );
    const response = await application.app.request('/api/product/order', {
      headers: { cookie: `wts_fork-regression_${environment}=${id}` },
    });
    assert.deepEqual(await response.json(), { id: 'order-1', owner: 'alice' });
    assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
    const html = await readFile(
      resolve(root, 'release/node/apps/frontend/dist/index.html'),
      'utf8',
    );
    assert.ok(html.includes(revision));
    assert.ok(html.includes('fork-regression'));
    assert.equal(
      await readFile(resolve(root, 'release/node/apps/frontend/dist/robots.txt'), 'utf8'),
      'User-agent: *\nDisallow:\n',
    );
    const catalog = JSON.stringify({
      project: 'fork-regression',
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
    const lambdaConfig = library.loadConfig({
      rootDir: root,
      environment,
      destination: 'aws',
      env: { WEB_TEMPLATE_RESOURCES: catalog },
    });
    // Execute the actual Lambda bundle in isolation; these routes make no AWS calls.
    const lambdaScript = `
      import assert from 'node:assert/strict';
      const {handler}=await import(${JSON.stringify(pathToFileURL(resolve(root, 'release/aws/index.mjs')).href)});
      const event=(path)=>({version:'2.0',routeKey:'$default',rawPath:path,rawQueryString:'',headers:{host:'example.test'},requestContext:{http:{method:'GET',path,protocol:'HTTP/1.1',sourceIp:'127.0.0.1'}},isBase64Encoded:false});
      assert.equal((await handler(event('/api/hello'),{})).statusCode,200);
      assert.equal((await handler(event('/api/product/order'),{})).statusCode,401);
      const schema=await handler(event('/api/openapi.json'),{});
      assert.equal(schema.statusCode,200);
      assert.ok(JSON.parse(schema.body).paths['/api/product/order']);
    `;
    execFileSync(process.execPath, ['--input-type=module', '-e', lambdaScript], {
      ...options,
      env: {
        ...env,
        WEB_TEMPLATE_ROOT: resolve(root, 'release/aws'),
        WEB_TEMPLATE_DESTINATION: 'aws',
        WEB_TEMPLATE_ENVIRONMENT: environment,
        AWS_REGION: 'eu-west-1',
        APP_REVISION: revision,
        WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(library.runtimeSnapshot(lambdaConfig)),
      },
    });
    assert.deepEqual(await hashes(), before);
    const productBase = resolve(root, 'product/config/base.yaml');
    const base = await readFile(productBase, 'utf8');
    for (const only of ['aws', 'local', 'dinahosting']) {
      await writeFile(
        productBase,
        base +
          'destinations:\n' +
          ['local', 'dinahosting', 'aws']
            .filter((name) => name !== only)
            .map((name) => `  ${name}: { enable: false }\n`)
            .join(''),
      );
      // The previous build deliberately left both packages. Repack with the
      // active destination and check that stale output is removed.
      execFileSync(process.execPath, ['scripts/release.mjs'], { ...options, env });
      const node = resolve(root, 'release/node');
      const aws = resolve(root, 'release/aws');
      if (only === 'aws') {
        await assert.rejects(access(node), { code: 'ENOENT' });
        assert.match(await assertBuildArtifact(root, expected), /^[a-f0-9]{64}$/);
        await assert.rejects(access(resolve(aws, 'config/destinations/local.yaml')), {
          code: 'ENOENT',
        });
      } else {
        await access(resolve(node, `config/destinations/${only}.yaml`));
        await assert.rejects(access(aws), { code: 'ENOENT' });
        await assert.rejects(access(resolve(root, awsFrontendPath)), { code: 'ENOENT' });
      }
    }
  },
);
