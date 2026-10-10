import test from 'node:test';
import assert from 'node:assert/strict';
import { App, DefaultStackSynthesizer, aws_cloudfront as cf } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { infrastructureConfig } from '../../infra/dist/config.js';
import { PlatformStack } from '../../infra/dist/platform.js';
import { FoundationStack } from '../../infra/dist/foundation.js';
import { ApplicationStack } from '../../infra/dist/application.js';
import { CertificateStack } from '../../infra/dist/certificate.js';
import { resolve } from 'node:path';
import { mkdtemp, cp, writeFile, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { roleArn } from '../../infra/dist/config.js';
import { tmpdir } from 'node:os';
const root = resolve(import.meta.dirname, '../..');
test('rechaza cuentas AWS distintas entre dev y main', async () => {
  const directory = await mkdtemp(resolve(tmpdir(), 'template-infra-'));
  await cp(resolve(root, 'config'), resolve(directory, 'config'), { recursive: true });
  await writeFile(
    resolve(directory, 'config/deployments/main/aws.yaml'),
    "infrastructure:\n  aws:\n    accountId: '111122223333'\n",
  );
  assert.throws(
    () => infrastructureConfig({ rootDir: directory, env: {} }),
    /compartir proyecto, cuenta AWS y región/,
  );
});
function setup(environment = 'dev') {
  const c = infrastructureConfig({ rootDir: root, environment, env: {} });
  const app = new App();
  const props = {
    env: { account: c.aws.accountId, region: c.aws.region },
    synthesizer: new DefaultStackSynthesizer(),
  };
  return { c, app, props };
}
test('ambos entornos: recursos persistentes retenidos e identidad separada', () => {
  for (const environment of ['dev', 'main']) {
    const { c, app, props } = setup(environment);
    const t = Template.fromStack(new FoundationStack(app, c.names.foundation, c, props));
    t.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: c.names.table,
      TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true },
    });
    t.hasResourceProperties('AWS::Cognito::UserPool', { UserPoolName: `${c.names.stem}-identity` });
    for (const resource of Object.values(t.toJSON().Resources))
      if (
        [
          'AWS::S3::Bucket',
          'AWS::DynamoDB::Table',
          'AWS::Cognito::UserPool',
          'AWS::SecretsManager::Secret',
        ].includes(resource.Type)
      )
        assert.equal(resource.DeletionPolicy, 'Retain');
  }
});
test('CloudFront /api y /api/* separados de SPA, sin caché, Lambda imagen y zona importada', () => {
  const { c, app, props } = setup();
  const t = Template.fromStack(
    new ApplicationStack(
      app,
      c.names.application,
      c,
      {
        catalog: { project: c.project.name, environment: 'dev', destination: 'aws', resources: {} },
        certificateArn: `arn:aws:acm:us-east-1:${c.aws.accountId}:certificate/test`,
        imageTag: '0123456789012345678901234567890123456789',
      },
      props,
    ),
  );
  const resources = Object.values(t.toJSON().Resources),
    dist = resources.find((r) => r.Type === 'AWS::CloudFront::Distribution').Properties
      .DistributionConfig;
  assert.deepEqual(
    dist.CacheBehaviors.map((b) => b.PathPattern),
    ['/api', '/api/*'],
  );
  assert.ok(
    dist.CacheBehaviors.every(
      (b) => b.CachePolicyId === cf.CachePolicy.CACHING_DISABLED.cachePolicyId,
    ),
  );
  assert.ok(dist.CacheBehaviors.every((b) => !b.FunctionAssociations));
  assert.equal(dist.CustomErrorResponses, undefined);
  t.hasResourceProperties('AWS::Lambda::Function', {
    PackageType: 'Image',
    FunctionName: `${c.names.stem}-api`,
  });
  t.resourceCountIs('AWS::Route53::HostedZone', 0);
  t.resourceCountIs('AWS::Route53::RecordSet', 2);
});
test('pipeline: seed administrado, builds ECR propios, ramas y ejecución secuencial', () => {
  for (const environment of ['dev', 'main']) {
    const { c, app, props } = setup(environment);
    const t = Template.fromStack(new PlatformStack(app, c.names.platform, c, props));
    const resources = Object.values(t.toJSON().Resources),
      p = resources.find((r) => r.Type === 'AWS::CodePipeline::Pipeline').Properties;
    assert.equal(p.ExecutionMode, 'QUEUED');
    assert.equal(p.Stages[0].Actions[0].Configuration.BranchName, environment);
    assert.deepEqual(
      p.Stages.map((s) => s.Name),
      ['Source', 'Tools', 'Foundation', 'Application', 'Publish'],
    );
    const builds = resources.filter((r) => r.Type === 'AWS::CodeBuild::Project');
    assert.equal(
      builds.filter((r) => r.Properties.Environment.Image === 'aws/codebuild/standard:7.0').length,
      1,
    );
    assert.equal(
      builds.filter(
        (r) =>
          r.Properties.Environment.ImagePullCredentialsType === 'SERVICE_ROLE' &&
          JSON.stringify(r.Properties.Environment.Image).includes('ToolsImages'),
      ).length,
      3,
    );
    t.hasResourceProperties('AWS::ECR::Repository', {
      RepositoryName: c.names.backend,
      ImageTagMutability: 'IMMUTABLE',
    });
    t.hasResourceProperties('AWS::ECR::Repository', { RepositoryName: c.names.tools });
    assert.ok(!JSON.stringify(t.toJSON()).includes('AdministratorAccess'));
  }
});
test('certificado us-east-1 valida solo el dominio propio', () => {
  const { c, app, props } = setup();
  const t = Template.fromStack(
    new CertificateStack(app, c.names.certificate, c, {
      ...props,
      env: { account: c.aws.accountId, region: 'us-east-1' },
    }),
  );
  t.hasResourceProperties('AWS::CertificateManager::Certificate', {
    DomainName: c.names.hostname,
    ValidationMethod: 'DNS',
  });
});

test('IAM: creación con ámbito válido y condiciones; runtime autoriza UpdateItem', () => {
  for (const environment of ['dev', 'main']) {
    const { c, app, props } = setup(environment);
    const template = Template.fromStack(
      new PlatformStack(app, c.names.platform, c, props),
    ).toJSON();
    const statements = Object.values(template.Resources)
      .filter(
        (resource) =>
          resource.Type === 'AWS::IAM::Policy' || resource.Type === 'AWS::IAM::ManagedPolicy',
      )
      .flatMap((resource) => resource.Properties.PolicyDocument.Statement);
    const permission = (action) =>
      statements.filter((statement) => [].concat(statement.Action).includes(action));
    const certificate = permission('acm:RequestCertificate');
    assert.equal(certificate.length, 1);
    assert.equal(certificate[0].Resource, '*');
    assert.deepEqual(certificate[0].Condition['ForAllValues:StringEquals']['acm:DomainNames'], [
      c.names.hostname,
    ]);
    assert.equal(certificate[0].Condition.StringEquals['acm:ValidationMethod'], 'DNS');
    for (const action of [
      'acm:RequestCertificate',
      'cloudfront:CreateDistribution',
      'cloudfront:CreateFunction',
    ]) {
      const [statement] = permission(action);
      assert.equal(statement.Resource, '*');
      assert.equal(statement.Condition.StringEquals['aws:RequestTag/Project'], c.project.name);
      assert.equal(statement.Condition.StringEquals['aws:RequestTag/Environment'], environment);
    }
    assert.equal(permission('cloudfront:CreateOriginAccessControl')[0].Resource, '*');
    assert.notEqual(permission('cloudfront:GetDistribution')[0].Resource, '*');
    assert.ok(
      permission('dynamodb:UpdateItem').every(
        (statement) =>
          statement.Resource ===
          `arn:aws:dynamodb:${c.aws.region}:${c.aws.accountId}:table/${c.names.table}`,
      ),
    );
    const writes = permission('s3:PutObject')
      .flatMap((statement) => [].concat(statement.Resource))
      .filter((arn) => typeof arn === 'string' && arn.includes('cdk-hnb659fds-assets'));
    assert.equal(writes.length, 3);
    for (const layer of ['foundation', 'certificate', 'application'])
      assert.ok(writes.some((arn) => arn.endsWith(`/${c.names.stem}/${layer}/*`)));
  }
});

test('síntesis de la entrada real: templates publicados por su rol y prefijo de capa', async (t) => {
  const directory = await mkdtemp(resolve(tmpdir(), 'template-publish-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const environment of ['dev', 'main']) {
    const { c } = setup(environment);
    const output = resolve(directory, environment);
    execFileSync(process.execPath, [resolve(root, 'infra/dist/entry.js')], {
      cwd: root,
      env: {
        ...process.env,
        WEB_TEMPLATE_ROOT: root,
        WEB_TEMPLATE_ENVIRONMENT: environment,
        WEB_TEMPLATE_DESTINATION: 'aws',
        WEB_TEMPLATE_PRIVATE_CONFIG: '',
        WEB_TEMPLATE_RESOURCES: '',
        WEB_TEMPLATE_RESOURCES_FILE: '',
        WEB_TEMPLATE_CDK_LAYER: 'all',
        APP_REVISION: 'synthesis-only',
        CDK_OUTDIR: output,
      },
      stdio: 'pipe',
    });
    for (const layer of ['foundation', 'certificate', 'application']) {
      const manifest = JSON.parse(
        await readFile(resolve(output, `${c.names.stem}-${layer}.assets.json`), 'utf8'),
      );
      const destinations = Object.values(manifest.files).flatMap((asset) =>
        Object.values(asset.destinations),
      );
      assert.ok(destinations.length);
      for (const destination of destinations) {
        assert.equal(destination.assumeRoleArn, roleArn(c, layer, 'deploy'));
        assert.ok(destination.objectKey.startsWith(`${c.names.stem}/${layer}/`));
        assert.equal(destination.region, layer === 'certificate' ? 'us-east-1' : c.aws.region);
      }
    }
  }
});
