import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { checkAwsReview, summarizeCdkDiff } from '../utils/deploy-assistant/aws-review.mjs';
import { writeConfiguration } from './config-fixture.mjs';
import { publicEnvironment } from '../utils/deploy-assistant/local-runtime.mjs';

const account = '111122223333',
  revision = 'a'.repeat(40);
const resourceDiff =
  '[+] AWS::S3::Bucket FrontendBucket FrontendBucketABC123\n  [+] Value: fixture-private-value\n✨ Number of stacks with differences: 1';
const source = { repository: 'fixture-owner/repo', branch: 'main', localBranch: 'main', revision };
const config = () => ({
  project: { name: 'web-template-project' },
  infrastructure: { aws: { accountId: account, region: 'eu-west-1' } },
});

async function fixture(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'aws-review-test-'));
  t.after(async () => {
    assert.ok(root.startsWith(resolve(tmpdir()) + sep) && root.includes('aws-review-test-'));
    await rm(root, { recursive: true, force: true });
  });
  await writeConfiguration(root);
  return root;
}
async function assembly(directory, environment = 'main', mutate = () => {}) {
  const artifacts = {};
  for (const layer of ['platform', 'foundation', 'certificate', 'application']) {
    const name = `web-template-project-${environment}-${layer}`;
    artifacts[name] = {
      type: 'aws:cloudformation:stack',
      environment: `aws://${account}/${layer === 'certificate' ? 'us-east-1' : 'eu-west-1'}`,
      properties: { templateFile: name + '.template.json' },
    };
    await writeFile(
      resolve(directory, name + '.template.json'),
      JSON.stringify({ Resources: { Fixture: { Type: 'AWS::S3::Bucket' } } }),
    );
  }
  const manifest = { artifacts };
  mutate(manifest);
  await writeFile(resolve(directory, 'manifest.json'), JSON.stringify(manifest));
}
function options(root, extra = {}) {
  return {
    root,
    state: { environment: 'main' },
    profile: () => ({}),
    effective: async () => ({ valid: true, config: config(), tentative: true }),
    identity: async () => ({}),
    repository: async () => ({ source }),
    env: publicEnvironment(),
    execute: async (file, args, settings) => {
      if (file === 'aws')
        throw Object.assign(new Error('fixture-private'), {
          stderr: 'ValidationError: Stack does not exist',
        });
      if (args[0].endsWith('entry.js')) await assembly(settings.env.CDK_OUTDIR);
      return { stdout: args.includes('diff') ? resourceDiff : 'fixture-private-command-output' };
    },
    ...extra,
  };
}

test('AWS revisión: suites y síntesis sin credenciales, diff por región sin escrituras y resumen sin valores', async (t) => {
  const root = await fixture(t);
  const calls = [],
    selected = {
      'credentials.profile': 'fixture-sso',
      'config.privatefile': 'fixture-private-config-path',
      'config.resourcesfile': 'fixture-catalog-path',
    };
  let repositoryCalls = 0,
    identityCalls = 0;
  const base = options(root);
  const result = await checkAwsReview(
    options(root, {
      profile: () => selected,
      env: {
        ...publicEnvironment(),
        AWS_SECRET_ACCESS_KEY: 'fixture-private-key',
        AWS_ENDPOINT_URL: 'fixture-private-endpoint',
        WEB_TEMPLATE_SECRETS_KEY: 'fixture-private-key',
        WEB_TEMPLATE_PRIVATE_CONFIG: 'fixture-wrong-path',
        MYSQL_TEST_CONNECTION_URI: 'fixture-private-database',
      },
      repository: async () => {
        repositoryCalls++;
        return { source };
      },
      identity: async () => {
        identityCalls++;
      },
      execute: async (file, args, settings) => {
        calls.push({ file, args, settings });
        for (const key of [
          'AWS_SECRET_ACCESS_KEY',
          'AWS_ENDPOINT_URL',
          'WEB_TEMPLATE_SECRETS_KEY',
          'MYSQL_TEST_CONNECTION_URI',
        ])
          assert.equal(settings.env[key], undefined);
        assert.equal(settings.windowsHide, true);
        if (args.includes('check')) {
          assert.equal(settings.env.APP_REVISION, revision);
          assert.equal(settings.env.WEB_TEMPLATE_ENVIRONMENT, 'main');
          assert.equal(settings.env.WEB_TEMPLATE_DESTINATION, 'local');
          assert.equal(settings.env.WEB_TEMPLATE_PRIVATE_CONFIG, undefined);
          assert.equal(settings.env.AWS_PROFILE, undefined);
        } else if (args[0].endsWith('entry.js')) {
          assert.equal(settings.env.WEB_TEMPLATE_PRIVATE_CONFIG, selected['config.privatefile']);
          assert.equal(settings.env.WEB_TEMPLATE_RESOURCES_FILE, selected['config.resourcesfile']);
          assert.equal(settings.env.AWS_PROFILE, undefined);
        } else if (args.includes('diff')) {
          assert.equal(args[args.indexOf('--method') + 1], 'template');
          assert.ok(
            args.includes('--no-change-set') &&
              args.includes('--no-lookups') &&
              args.includes('--exclusively'),
          );
          assert.equal(args[args.indexOf('--profile') + 1], 'fixture-sso');
          assert.equal(settings.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS, 'true');
        }
        return base.execute(file, args, settings);
      },
    }),
  );
  assert.equal(repositoryCalls, 2);
  assert.equal(identityCalls, 1);
  assert.equal(calls.filter((call) => call.args.includes('check')).length, 1);
  assert.deepEqual(
    result.review.stacks.map((stack) => stack.region),
    ['eu-west-1', 'eu-west-1', 'us-east-1', 'eu-west-1'],
  );
  assert.deepEqual(
    result.review.stacks.map((stack) => stack.tentative),
    [false, false, false, true],
  );
  assert.ok(result.review.stacks.every((stack) => stack.changed));
  assert.deepEqual(result.review.stacks[0].resources, [
    { action: '+', type: 'AWS::S3::Bucket', id: 'FrontendBucketABC123' },
  ]);
  assert.ok(!JSON.stringify(result).includes('fixture-private'));
  assert.match(result.review.assembly, /^\.generated\/main\/aws\/review-/);
  const second = await checkAwsReview(base);
  assert.notEqual(
    second.review.assembly,
    result.review.assembly,
    'No reutilizar ensamblados de otro intento',
  );
});

test('AWS revisión: catálogo y certificado existentes permiten revisar application sin marcadores', async (t) => {
  const root = await fixture(t);
  const base = options(root);
  const certificate = `arn:aws:acm:us-east-1:${account}:certificate/11111111-2222-3333-4444-555555555555`;
  const result = await checkAwsReview(
    options(root, {
      state: { environment: 'dev' },
      effective: async () => ({ valid: true, config: config(), tentative: false }),
      repository: async () => ({ source: { ...source, branch: 'dev', localBranch: 'feature' } }),
      execute: async (file, args, settings) => {
        if (file === 'aws') {
          if (args.includes('get-template')) return { stdout: JSON.stringify({ Resources: {} }) };
          return { stdout: JSON.stringify(certificate) };
        }
        if (args[0].endsWith('entry.js')) {
          assert.equal(settings.env.WEB_TEMPLATE_CERTIFICATE_ARN, certificate);
          await assembly(settings.env.CDK_OUTDIR, 'dev');
          return { stdout: '' };
        }
        if (args.includes('diff')) return { stdout: 'Number of stacks with differences: 0' };
        return base.execute(file, args, settings);
      },
    }),
  );
  assert.ok(result.review.stacks.every((stack) => !stack.tentative && !stack.changed));
  assert.ok(result.review.stacks.every((stack) => stack.name.includes('-dev-')));
});

test('AWS revisión: un fallo de suite, síntesis, certificado o diff detiene la revisión sin filtrar salida', async (t) => {
  const root = await fixture(t);
  for (const stage of ['check', 'entry.js', 'diff', 'certificate']) {
    const base = options(root),
      calls = [];
    await assert.rejects(
      checkAwsReview(
        options(root, {
          execute: async (file, args, settings) => {
            calls.push(args);
            if (
              (stage === 'certificate' && file === 'aws') ||
              args.some(
                (arg) => arg === stage || arg.endsWith('/' + stage) || arg.endsWith('\\' + stage),
              )
            )
              throw Object.assign(new Error('fixture-private-message'), {
                stdout: 'fixture-private-out',
                stderr: 'fixture-private-error',
              });
            return base.execute(file, args, settings);
          },
        }),
      ),
      (error) => {
        assert.ok(!error.message.includes('fixture-private'));
        return true;
      },
    );
    if (stage === 'check') assert.equal(calls.length, 1, 'No seguir tras un fallo de pruebas');
  }
});

test('AWS revisión: no acepta ensamblado ausente, incompleto, ajeno o con rutas fuera de la carpeta', async (t) => {
  const root = await fixture(t);
  for (const mutate of [
    (manifest) => delete manifest.artifacts['web-template-project-main-platform'],
    (manifest) => (manifest.missing = [{}]),
    (manifest) =>
      (manifest.artifacts['web-template-project-main-platform'].environment =
        'aws://999988887777/us-east-1'),
    (manifest) =>
      (manifest.artifacts['web-template-project-main-platform'].properties.stackName =
        'other-stack'),
    (manifest) =>
      delete manifest.artifacts['web-template-project-main-platform'].properties.templateFile,
    (manifest) =>
      (manifest.artifacts['web-template-project-main-platform'].properties.templateFile =
        '../../outside.json'),
  ]) {
    const base = options(root);
    await assert.rejects(
      checkAwsReview(
        options(root, {
          execute: async (file, args, settings) => {
            if (args[0].endsWith('entry.js')) {
              await assembly(settings.env.CDK_OUTDIR, 'main', mutate);
              return { stdout: '' };
            }
            assert.ok(!args.includes('diff'), 'No consultar AWS con un ensamblado inválido');
            return base.execute(file, args, settings);
          },
        }),
      ),
      /síntesis|ensamblado|artefacto/,
    );
  }
});

test('AWS revisión: cambios de código/configuración/perfil o rama remota invalidan todo el resultado', async (t) => {
  for (const change of ['source', 'configuration', 'profile', 'remote']) {
    const root = await fixture(t),
      c = config(),
      profile = {};
    let repoCalls = 0;
    const base = options(root);
    await assert.rejects(
      checkAwsReview(
        options(root, {
          profile: () => profile,
          effective: async () => ({ valid: true, config: c, tentative: true }),
          repository: async () => ({
            source: {
              ...source,
              ...(change === 'remote' && ++repoCalls > 1 ? { revision: 'b'.repeat(40) } : {}),
            },
          }),
          execute: async (file, args, settings) => {
            if (args.includes('check')) {
              if (change === 'source')
                await writeFile(resolve(root, 'config/base.yaml'), '# fixture changed');
              if (change === 'configuration') c.infrastructure.aws.region = 'us-east-1';
              if (change === 'profile') profile['credentials.profile'] = 'another-profile';
            }
            return base.execute(file, args, settings);
          },
        }),
      ),
      /Cambió/,
    );
  }
});

test('AWS revisión: errores, sustituciones y secciones sin recursos en el resumen del diff', () => {
  assert.deepEqual(
    summarizeCdkDiff(
      '\x1b[32m[~] AWS::Lambda::Function Backend BackendABC123 replace\x1b[0m\nNumber of stacks with differences: 1',
    ),
    {
      changed: true,
      resources: [{ action: '~', type: 'AWS::Lambda::Function', id: 'BackendABC123' }],
    },
  );
  assert.deepEqual(
    summarizeCdkDiff('Outputs\nfixture-private-value\nNumber of stacks with differences: 1'),
    { changed: true, resources: [] },
  );
  for (const output of [
    'fixture-private-error',
    resourceDiff + '\nNumber of stacks with differences: 0',
    resourceDiff.replace('differences: 1', 'differences: 0'),
  ])
    assert.throws(() => summarizeCdkDiff(output), /resumen|incoherente/);
});

test('AWS revisión: cambios del ensamblado o del stack remoto durante el diff invalidan el recibo', async (t) => {
  for (const kind of ['assembly', 'remote']) {
    const root = await fixture(t),
      base = options(root);
    let diffs = 0;
    await assert.rejects(
      checkAwsReview(
        options(root, {
          execute: async (file, args, settings) => {
            if (args.includes('diff')) {
              diffs++;
              if (kind === 'assembly')
                await writeFile(
                  resolve(
                    args[args.indexOf('--app') + 1],
                    'web-template-project-main-platform.template.json',
                  ),
                  JSON.stringify({ Resources: {} }),
                );
            }
            if (kind === 'remote' && diffs && args.includes('get-template'))
              return { stdout: JSON.stringify({ Resources: {} }) };
            return base.execute(file, args, settings);
          },
        }),
      ),
      /cambió|cambió en AWS/,
    );
  }
});

test('AWS revisión: parser contrastado con CDK real y dos plantillas locales, sin consultas AWS', async (t) => {
  const { App, Stack, CfnResource } = await import('aws-cdk-lib');
  const root = await fixture(t),
    directory = resolve(root, 'assembly');
  const app = new App({ autoSynth: false, outdir: directory });
  const stack = new Stack(app, 'LocalDiff', { env: { account, region: 'eu-west-1' } });
  new CfnResource(stack, 'Fixture', { type: 'AWS::S3::Bucket' });
  app.synth();
  const baseline = resolve(root, 'baseline.json');
  await writeFile(baseline, JSON.stringify({ Resources: {} }));
  const output = await promisify(execFile)(
    process.execPath,
    [
      resolve('node_modules/aws-cdk/bin/cdk'),
      'diff',
      'LocalDiff',
      '--app',
      directory,
      '--template',
      baseline,
      '--no-color',
      '--no-notices',
      '--ci',
    ],
    {
      cwd: root,
      env: publicEnvironment(),
      windowsHide: true,
      timeout: 30000,
      maxBuffer: 1024 * 1024,
    },
  );
  const summary = summarizeCdkDiff(output.stdout + '\n' + output.stderr);
  assert.equal(summary.changed, true);
  assert.ok(summary.resources.some((resource) => resource.type === 'AWS::S3::Bucket'));
});
