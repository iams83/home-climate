import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import * as configApi from '@web-template-project/config';
import { infrastructureConfig, awsRuntimeConfiguration } from '../infra/dist/config.js';
import { assertBuildArtifact, assertSourceRevision, awsFrontendPath } from './aws-artifact.mjs';
import { awsRuntimeRequirements, verifyAwsRuntimeSecrets } from './aws-runtime-secrets.mjs';
const root = resolve(import.meta.dirname, '..');
const mode = process.argv[2] ?? 'synth';
const c = infrastructureConfig({ rootDir: root });
if (!['synth', 'platform', 'foundation', 'application', 'deploy'].includes(mode))
  throw new Error('Modo AWS inválido');
const cdk = resolve(root, 'node_modules/aws-cdk/bin/cdk');
function run(args, env = {}) {
  execFileSync(process.execPath, [cdk, ...args], {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      ...env,
      WEB_TEMPLATE_ROOT: root,
      WEB_TEMPLATE_ENVIRONMENT: c.environment,
      WEB_TEMPLATE_DESTINATION: 'aws',
    },
  });
}
async function outputs(layer) {
  const region = layer === 'certificate' ? 'us-east-1' : c.aws.region;
  const client = new CloudFormationClient({ region });
  const response = await client.send(
    new DescribeStacksCommand({ StackName: `${c.names.stem}-${layer}` }),
  );
  return Object.fromEntries(
    (response.Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]),
  );
}
function synth(layer = 'all') {
  run(
    [
      'synth',
      '--app',
      'node infra/dist/entry.js',
      '--output',
      `.generated/${c.environment}/aws/${layer}`,
      '--quiet',
    ],
    { WEB_TEMPLATE_CDK_LAYER: layer },
  );
}
function deploy(layer, env = {}) {
  run(
    [
      'deploy',
      `${c.names.stem}-${layer}`,
      '--app',
      'node infra/dist/entry.js',
      '--output',
      `.generated/${c.environment}/aws/${layer}`,
      '--require-approval',
      'never',
    ],
    { ...env, WEB_TEMPLATE_CDK_LAYER: layer },
  );
}
if (mode === 'synth') {
  synth();
} else {
  if (
    c.aws.accountId === '000000000000' ||
    c.aws.dns.hostedZoneId.startsWith('REPLACE_') ||
    c.aws.repository.owner.startsWith('REPLACE_')
  )
    throw new Error('Completa cuenta, zona y repositorio antes de desplegar.');
  if (mode === 'platform' || mode === 'deploy') deploy('platform');
  if (mode === 'foundation' || mode === 'deploy') {
    deploy('foundation');
    deploy('certificate');
    const out = await outputs('foundation');
    await mkdir(resolve(root, `.generated/${c.environment}/aws`), { recursive: true });
    await writeFile(
      resolve(root, `.generated/${c.environment}/aws/resources.json`),
      out.ResourceCatalog,
    );
  }
  if (mode === 'application' || mode === 'deploy') {
    const artifactDir =
      process.env.CODEBUILD_SRC_DIR_AppArtifact ?? process.env.WEB_TEMPLATE_BUILD_ARTIFACT ?? root;
    const metadata = JSON.parse(
      await readFile(resolve(artifactDir, 'build-metadata.json'), 'utf8'),
    );
    if (
      metadata.project !== c.project.name ||
      metadata.environment !== c.environment ||
      !/^[a-f0-9]{40}$/.test(metadata.revision) ||
      metadata.image !==
        `${c.aws.accountId}.dkr.ecr.${c.aws.region}.amazonaws.com/${c.names.backend}:${metadata.revision}` ||
      (process.env.CODEBUILD_RESOLVED_SOURCE_VERSION !== undefined &&
        process.env.CODEBUILD_RESOLVED_SOURCE_VERSION !== metadata.revision)
    )
      throw new Error('Identidad del artefacto o imagen AWS inesperada');
    assertSourceRevision(root, metadata.revision);
    if ((await assertBuildArtifact(artifactDir, metadata, root)) !== metadata.bundleSha256)
      throw new Error('El paquete Lambda no coincide con la huella de la imagen AWS');
    const persistent = await outputs('foundation'),
      certificate = await outputs('certificate');
    if (!persistent.ResourceCatalog || !certificate.CertificateArn)
      throw new Error('Faltan recursos de las capas previas');
    const catalog = JSON.parse(persistent.ResourceCatalog);
    const runtime = configApi.loadConfig({
      rootDir: root,
      environment: c.environment,
      destination: 'aws',
      catalog,
      env: { WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(awsRuntimeConfiguration(c)) },
    });
    const secrets = new SecretsManagerClient({
      region: c.aws.region,
      ignoreConfiguredEndpointUrls: true,
    });
    try {
      const requirements = awsRuntimeRequirements(
        runtime,
        configApi,
        c.aws.accountId,
        c.aws.region,
      );
      const version = await verifyAwsRuntimeSecrets(secrets, requirements);
      console.log(
        `Secretos del runtime verificados para ${metadata.revision}: versión ${version}.`,
      );
    } finally {
      secrets.destroy();
    }
    deploy('application', {
      WEB_TEMPLATE_RESOURCES: persistent.ResourceCatalog,
      WEB_TEMPLATE_CERTIFICATE_ARN: certificate.CertificateArn,
      APP_REVISION: metadata.revision,
    });
    const published = await outputs('application');
    if (published.WebBucket !== c.names.web) throw new Error('Bucket de publicación inesperado');
    const frontend = resolve(artifactDir, awsFrontendPath);
    const bucket = `s3://${published.WebBucket}`;
    execFileSync(
      'aws',
      ['s3', 'sync', frontend, bucket, '--exclude', 'index.html', '--region', c.aws.region],
      { stdio: 'inherit' },
    );
    execFileSync(
      'aws',
      [
        's3',
        'cp',
        resolve(frontend, 'index.html'),
        `${bucket}/index.html`,
        '--cache-control',
        'no-cache',
        '--content-type',
        'text/html; charset=utf-8',
        '--region',
        c.aws.region,
      ],
      { stdio: 'inherit' },
    );
    const invalidation = JSON.parse(
      execFileSync(
        'aws',
        [
          'cloudfront',
          'create-invalidation',
          '--distribution-id',
          published.DistributionId,
          '--paths',
          '/*',
          '--output',
          'json',
        ],
        { encoding: 'utf8' },
      ),
    );
    execFileSync(
      'aws',
      [
        'cloudfront',
        'wait',
        'invalidation-completed',
        '--distribution-id',
        published.DistributionId,
        '--id',
        invalidation.Invalidation.Id,
      ],
      { stdio: 'inherit' },
    );
    execFileSync(
      process.execPath,
      [
        resolve(root, 'scripts/smoke.mjs'),
        published.PublicUrl,
        c.project.name,
        c.environment,
        metadata.revision,
      ],
      { stdio: 'inherit' },
    );
  }
}
