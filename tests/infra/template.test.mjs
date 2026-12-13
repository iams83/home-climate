import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { App, DefaultStackSynthesizer, aws_cloudfront as cf } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { infrastructureConfig } from '../../infra/dist/config.js';
import { PlatformStack } from '../../infra/dist/platform.js';
import { FoundationStack } from '../../infra/dist/foundation.js';
import { ApplicationStack } from '../../infra/dist/application.js';
import { CertificateStack } from '../../infra/dist/certificate.js';
import { runtimePermissions, executionPermissions } from '../../infra/dist/permissions.js';
import { loadConfig } from '../../packages/config/dist/index.js';
import { configurationLayers } from '../config-fixture.mjs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { copyFile, mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { roleArn } from '../../infra/dist/config.js';
import { tmpdir } from 'node:os';
import { publicEnvironment } from '../../utils/deploy-assistant/local-runtime.mjs';
import { configurationFixture, writeConfiguration } from '../config-fixture.mjs';
import { writeProductCspDefinition } from '../product-csp-fixture.mjs';
const root = resolve(import.meta.dirname, '../..');
const configRoot = await configurationFixture({ after });

test('recursos opcionales: CDK, catálogo y permisos omiten los servicios desactivados en dev/main', () => {
  for (const environment of ['dev', 'main'])
    for (const [database, files, auth] of [
      ['none', 'none', 'none'],
      ['dynamodb', 'none', 'cognito'],
      ['none', 's3', 'none'],
    ]) {
      const services = Object.fromEntries(
        Object.entries({ database, files, auth })
          .filter(([, provider]) => provider === 'none')
          .map(([key, provider]) => [key, { provider }]),
      );
      const layerContents = {
        ...configurationLayers(configRoot),
        [resolve(configRoot, 'config/deployments', environment, 'aws.yaml')]: JSON.stringify({
          services,
          app: {
            publicUrl: `https://web-template-project${environment === 'dev' ? '-dev' : ''}.lavandadev.net`,
          },
        }),
      };
      const c = infrastructureConfig({ rootDir: configRoot, environment, env: {}, layerContents });
      const app = new App();
      const props = { env: { account: c.aws.accountId, region: c.aws.region } };
      const foundation = Template.fromStack(new FoundationStack(app, c.names.foundation, c, props));
      foundation.resourceCountIs('AWS::DynamoDB::Table', database === 'none' ? 0 : 1);
      foundation.resourceCountIs('AWS::S3::Bucket', files === 'none' ? 0 : 1);
      foundation.resourceCountIs('AWS::S3::BucketPolicy', files === 'none' ? 0 : 1);
      foundation.resourceCountIs('AWS::Cognito::UserPool', auth === 'none' ? 0 : 1);
      foundation.resourceCountIs('AWS::Cognito::UserPoolClient', auth === 'none' ? 0 : 1);
      const output = foundation.toJSON().Outputs.ResourceCatalog.Value;
      const catalog = JSON.parse(
        typeof output === 'string'
          ? output
          : output['Fn::Join'][1]
              .map((value) => (typeof value === 'string' ? value : 'synthetic-output'))
              .join(''),
      );
      for (const [resource, provider] of Object.entries({ database, files, auth }))
        assert.equal(Object.hasOwn(catalog.resources, resource), provider !== 'none');
      // Disabled providers need no catalog entry to load the exact Lambda snapshot.
      const configuration = loadConfig({
        rootDir: configRoot,
        environment,
        destination: 'aws',
        env: {},
        layerContents,
        catalog,
      });
      assert.equal(configuration.services.files.provider, files);
      const runtime = runtimePermissions(c).map((p) => p.toStatementJson());
      const execution = executionPermissions(c, 'foundation').map((p) => p.toStatementJson());
      for (const statements of [runtime, execution]) {
        const serialized = JSON.stringify(statements);
        if (files === 'none') assert.ok(!serialized.includes(c.names.files));
        if (database === 'none') assert.ok(!serialized.includes('dynamodb:'));
        if (auth === 'none') assert.ok(!serialized.includes('cognito-idp:'));
      }
      const application = Template.fromStack(
        new ApplicationStack(
          new App(),
          c.names.application,
          c,
          {
            catalog,
            certificateArn: `arn:aws:acm:us-east-1:${c.aws.accountId}:certificate/test`,
            imageTag: 'synthesis-only',
          },
          props,
        ),
      );
      application.resourceCountIs('AWS::S3::Bucket', 1);
      application.hasResourceProperties('AWS::S3::Bucket', { BucketName: c.names.web });
    }
});
test('rechaza cuentas AWS distintas entre dev y main', async (t) => {
  const directory = await mkdtemp(resolve(tmpdir(), 'template-infra-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeConfiguration(directory);
  await writeFile(
    resolve(directory, 'config/deployments/main/aws.yaml'),
    "infrastructure:\n  aws:\n    accountId: '111122223333'\n",
  );
  assert.throws(
    () => infrastructureConfig({ rootDir: directory, environment: 'dev', env: {} }),
    /compartir proyecto, cuenta AWS y región/,
  );
});
function setup(environment = 'dev') {
  const c = infrastructureConfig({ rootDir: configRoot, environment, env: {} });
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
    const secret = t.findResources('AWS::SecretsManager::Secret');
    assert.deepEqual(Object.keys(secret), ['SecretsA3BCC2E9']);
    assert.equal(secret.SecretsA3BCC2E9.Properties.Name, c.names.secret);
    assert.equal(secret.SecretsA3BCC2E9.Properties.GenerateSecretString, undefined);
    assert.equal(secret.SecretsA3BCC2E9.Properties.SecretString, undefined);
    for (const resource of Object.values(t.toJSON().Resources))
      if (
        [
          'AWS::S3::Bucket',
          'AWS::S3::BucketPolicy',
          'AWS::DynamoDB::Table',
          'AWS::Cognito::UserPool',
          'AWS::SecretsManager::Secret',
        ].includes(resource.Type)
      ) {
        assert.equal(resource.DeletionPolicy, 'Retain');
        assert.equal(resource.UpdateReplacePolicy, 'Retain');
      }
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
  const variables = resources.find((r) => r.Type === 'AWS::Lambda::Function').Properties.Environment
    .Variables;
  const snapshot = JSON.parse(variables.WEB_TEMPLATE_RUNTIME_CONFIGURATION);
  assert.equal(snapshot.deployment.environment, 'dev');
  assert.equal(snapshot.deployment.destination, 'aws');
  assert.equal(snapshot.environment, undefined);
  assert.equal(snapshot.destination, undefined);
  assert.equal(snapshot.configuration.app.publicUrl, c.raw.app.publicUrl);
  assert.equal(snapshot.configuration.infrastructure, undefined);
  assert.equal(snapshot.configuration.deployment, undefined);
  assert.match(snapshot.configuration.services.secrets.secretId, /\$\{resources\./);
  assert.ok(
    Buffer.byteLength(JSON.stringify(variables)) < 4096,
    'El entorno Lambda debe caber en su límite',
  );
  assert.deepEqual(
    dist.CacheBehaviors.map((b) => b.PathPattern),
    ['/api', '/api/*', '/assets/*'],
  );
  assert.ok(
    dist.CacheBehaviors.slice(0, 2).every(
      (b) => b.CachePolicyId === cf.CachePolicy.CACHING_DISABLED.cachePolicyId,
    ),
  );
  assert.equal(dist.CacheBehaviors[0].FunctionAssociations, undefined);
  assert.equal(dist.CacheBehaviors[1].FunctionAssociations[0].EventType, 'viewer-request');
  assert.equal(
    dist.CacheBehaviors[2].CachePolicyId,
    cf.CachePolicy.CACHING_OPTIMIZED.cachePolicyId,
  );
  assert.equal(
    dist.DefaultCacheBehavior.CachePolicyId,
    cf.CachePolicy.CACHING_DISABLED.cachePolicyId,
  );
  assert.deepEqual(
    dist.DefaultCacheBehavior.ResponseHeadersPolicyId,
    dist.CacheBehaviors[2].ResponseHeadersPolicyId,
  );
  t.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
    ResponseHeadersPolicyConfig: {
      SecurityHeadersConfig: {
        ContentSecurityPolicy: { Override: true },
        ContentTypeOptions: { Override: true },
        ReferrerPolicy: { Override: true, ReferrerPolicy: 'same-origin' },
      },
    },
  });
  t.hasResourceProperties('AWS::ApiGatewayV2::Api', { ProtocolType: 'WEBSOCKET' });
  t.hasResourceProperties('AWS::ApiGatewayV2::Stage', { StageName: c.environment });
  assert.equal(dist.CustomErrorResponses, undefined);
  t.hasResourceProperties('AWS::Lambda::Function', {
    PackageType: 'Image',
    FunctionName: `${c.names.stem}-api`,
  });
  t.resourceCountIs('AWS::Route53::HostedZone', 0);
  t.resourceCountIs('AWS::Route53::RecordSet', 2);
});
test('CloudFront añade los orígenes CSP declarados por el producto', async (t) => {
  const root = await configurationFixture(t);
  await writeProductCspDefinition(root, {
    scriptSrc: ['https://cdn.example.test'],
    frameSrc: ['https://player.example.test'],
  });
  const c = infrastructureConfig({ rootDir: root, environment: 'dev', env: {} });
  const app = new App();
  const props = { env: { account: c.aws.accountId, region: c.aws.region } };
  const template = Template.fromStack(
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
  template.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
    ResponseHeadersPolicyConfig: {
      SecurityHeadersConfig: {
        ContentSecurityPolicy: {
          ContentSecurityPolicy:
            "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' https://cdn.example.test; frame-src 'self' https://player.example.test; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; connect-src 'self' wss://web-template-project-dev.lavandadev.net",
          Override: true,
        },
      },
    },
  });
});
test('pipeline: seed administrado, builds ECR propios, ramas y ejecución secuencial', () => {
  for (const environment of ['dev', 'main']) {
    const { c, app, props } = setup(environment);
    const t = Template.fromStack(new PlatformStack(app, c.names.platform, c, props));
    const resources = Object.values(t.toJSON().Resources),
      p = resources.find((r) => r.Type === 'AWS::CodePipeline::Pipeline').Properties;
    assert.equal(p.ExecutionMode, 'QUEUED');
    assert.equal(p.Stages[0].Actions[0].Configuration.BranchName, environment);
    assert.equal(p.Stages[0].Actions[0].Configuration.OutputArtifactFormat, 'CODEBUILD_CLONE_REF');
    assert.deepEqual(
      p.Stages.map((s) => s.Name),
      ['Source', 'Tools', 'Foundation', 'Application', 'Publish'],
    );
    const builds = resources.filter((r) => r.Type === 'AWS::CodeBuild::Project');
    const policies = resources.filter((r) => r.Type === 'AWS::IAM::Policy');
    const connection = p.Stages[0].Actions[0].Configuration.ConnectionArn;
    for (const kind of ['tools', 'foundation', 'app', 'publish']) {
      const role = Object.entries(t.toJSON().Resources).find(
        ([, resource]) => resource.Properties?.RoleName === `${c.names.stem}-${kind}-build`,
      )[0];
      const policy = policies.find((r) => r.Properties.Roles.some(({ Ref }) => Ref === role));
      for (const action of ['codeconnections:UseConnection', 'codestar-connections:UseConnection'])
        assert.ok(
          policy.Properties.PolicyDocument.Statement.some(
            (statement) =>
              statement.Action === action &&
              JSON.stringify(statement.Resource) === JSON.stringify(connection),
          ),
        );
      const reads = policy.Properties.PolicyDocument.Statement.filter((statement) =>
        [statement.Action].flat().includes('secretsmanager:GetSecretValue'),
      );
      assert.deepEqual(
        reads,
        kind === 'publish'
          ? [
              {
                Action: ['secretsmanager:DescribeSecret', 'secretsmanager:GetSecretValue'],
                Effect: 'Allow',
                Resource: `arn:aws:secretsmanager:${c.aws.region}:${c.aws.accountId}:secret:${c.names.secret}-??????`,
              },
            ]
          : [],
      );
    }
    for (const build of builds) {
      const [checkSource] = JSON.parse(build.Properties.Source.BuildSpec).phases.build.commands;
      assert.match(checkSource, /git rev-parse --verify HEAD.*CODEBUILD_RESOLVED_SOURCE_VERSION/);
      assert.ok(
        build.Properties.Environment.EnvironmentVariables.some(
          (variable) => variable.Name === 'WEB_TEMPLATE_DESTINATION' && variable.Value === 'aws',
        ),
      );
    }
    const toolsBuild = builds.find((r) => r.Properties.Name === `${c.names.stem}-tools`);
    const toolsCommands = JSON.parse(toolsBuild.Properties.Source.BuildSpec).phases.build.commands;
    assert.deepEqual(toolsCommands.slice(1), [
      'n 24.19.0',
      'node scripts/pipeline-build.mjs tools',
    ]);
    const appBuild = builds.find((r) => r.Properties.Name === `${c.names.stem}-app`);
    const appSpec = JSON.parse(appBuild.Properties.Source.BuildSpec);
    const commands = appSpec.phases.build.commands;
    assert.deepEqual(appSpec.artifacts.files, [
      'release/aws/**/*',
      'release/frontend/**/*',
      'build-metadata.json',
    ]);
    assert.ok(
      commands.indexOf('npm ci --prefix utils/deploy-assistant') > commands.indexOf('npm ci'),
    );
    assert.ok(
      commands.indexOf('npm ci --prefix utils/deploy-assistant') <
        commands.indexOf('npm run check'),
    );
    assert.ok(
      commands.indexOf('npm run check') <
        commands.indexOf('node scripts/pipeline-build.mjs backend'),
    );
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

test('Tools prepara su cargador desde un checkout limpio y bloquea AWS deshabilitado antes de ECR', async (t) => {
  const checkout = await configurationFixture(t);
  const base = resolve(checkout, 'config/base.yaml');
  await writeFile(base, (await readFile(base, 'utf8')) + 'destinations:\n  aws: {enable: false}\n');
  await mkdir(resolve(checkout, 'scripts'));
  for (const file of ['pipeline-build.mjs', 'npm-cli.mjs'])
    await copyFile(resolve(root, 'scripts', file), resolve(checkout, 'scripts', file));
  const npm = resolve(checkout, 'npm-fixture.mjs');
  const configUrl = pathToFileURL(resolve(root, 'packages/config/dist/index.js')).href;
  await writeFile(
    npm,
    `import { appendFile, mkdir, writeFile } from 'node:fs/promises';
const args = process.argv.slice(2);
await appendFile('npm-commands.jsonl', JSON.stringify(args) + '\\n');
if (args[0] === 'run') {
  await mkdir('packages/config/dist', { recursive: true });
  await writeFile('packages/config/dist/index.js', ${JSON.stringify(`export { loadEnabledDestinations } from '${configUrl}';\n`)});
}`,
  );
  await assert.rejects(readFile(resolve(checkout, 'packages/config/dist/index.js')), {
    code: 'ENOENT',
  });
  assert.throws(
    () =>
      execFileSync(process.execPath, ['scripts/pipeline-build.mjs', 'tools'], {
        cwd: checkout,
        stdio: 'pipe',
        env: {
          SystemRoot: process.env.SystemRoot,
          PATH: '',
          npm_execpath: npm,
          PROJECT_NAME: 'web-template-project',
          WEB_TEMPLATE_ENVIRONMENT: 'main',
          AWS_ACCOUNT_ID: '000000000000',
          AWS_REGION: 'eu-west-1',
        },
      }),
    /DESTINATION_DISABLED/,
  );
  const calls = await readFile(resolve(checkout, 'npm-commands.jsonl'), 'utf8');
  assert.deepEqual(calls.trim().split('\n').map(JSON.parse), [
    ['ci', '--ignore-scripts', '--no-audit', '--no-fund'],
    ['run', 'build', '-w', '@web-template-project/config'],
  ]);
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
    const runtimeNameArn = `arn:aws:iam::${c.aws.accountId}:role/${c.names.stem}-runtime`;
    const runtimePathArn = `arn:aws:iam::${c.aws.accountId}:role/${c.project.name}/${environment}/runtime/${c.names.stem}-*`;
    const byRuntimeName = statements.filter((statement) => statement.Resource === runtimeNameArn);
    assert.equal(byRuntimeName.length, 1);
    assert.deepEqual(byRuntimeName[0].Action, ['iam:GetRole', 'iam:DeleteRole']);
    for (const action of ['iam:GetRole', 'iam:DeleteRole', 'iam:CreateRole', 'iam:PassRole']) {
      assert.ok(permission(action).some((statement) => statement.Resource === runtimePathArn));
    }
    const stageTags = [
      `arn:aws:apigateway:${c.aws.region}::/apis/*/stages`,
      `arn:aws:apigateway:${c.aws.region}::/apis/*/stages/$default`,
      `arn:aws:apigateway:${c.aws.region}::/apis/*/stages/${c.environment}`,
    ];
    for (const action of ['apigateway:TagResource', 'apigateway:UntagResource']) {
      const matches = permission(action);
      assert.equal(matches.length, 1);
      assert.deepEqual(matches[0].Resource, stageTags);
    }
    const certificate = permission('acm:RequestCertificate');
    assert.equal(certificate.length, 1);
    assert.equal(certificate[0].Resource, '*');
    assert.deepEqual(certificate[0].Condition['ForAllValues:StringEquals']['acm:DomainNames'], [
      c.names.hostname,
    ]);
    assert.deepEqual(certificate[0].Condition.StringEquals, {
      'aws:RequestedRegion': 'us-east-1',
      'acm:ValidationMethod': 'DNS',
    });
    assert.deepEqual(certificate[0].Condition.StringEqualsIfExists, {
      'aws:RequestTag/Project': c.project.name,
      'aws:RequestTag/Environment': environment,
      'acm:Export': 'DISABLED',
    });
    assert.deepEqual(certificate[0].Condition.Null, {
      'acm:DomainNames': 'false',
      'acm:CertificateAuthority': 'true',
    });
    for (const action of ['cloudfront:CreateDistribution', 'cloudfront:CreateFunction']) {
      const [statement] = permission(action);
      assert.equal(statement.Resource, '*');
      assert.equal(statement.Condition.StringEquals['aws:RequestTag/Project'], c.project.name);
      assert.equal(statement.Condition.StringEquals['aws:RequestTag/Environment'], environment);
    }
    assert.equal(permission('cloudfront:CreateOriginAccessControl')[0].Resource, '*');
    assert.notEqual(permission('cloudfront:GetDistribution')[0].Resource, '*');
    const domain = permission('cognito-idp:DescribeUserPoolDomain');
    assert.equal(domain.length, 1);
    assert.equal(domain[0].Resource, '*');
    assert.equal(domain[0].Condition, undefined);
    for (const action of ['cognito-idp:CreateUserPoolDomain', 'cognito-idp:DeleteUserPoolDomain']) {
      const [statement] = permission(action);
      assert.equal(
        statement.Resource,
        `arn:aws:cognito-idp:${c.aws.region}:${c.aws.accountId}:userpool/*`,
      );
      assert.equal(
        statement.Condition.StringEqualsIfExists['aws:ResourceTag/Project'],
        c.project.name,
      );
      assert.equal(
        statement.Condition.StringEqualsIfExists['aws:ResourceTag/Environment'],
        environment,
      );
    }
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

test('S3: rol Lambda y boundary permiten distinguir un objeto ausente en ambos entornos', () => {
  for (const environment of ['dev', 'main']) {
    const { c, app, props } = setup(environment);
    const platformStack = new PlatformStack(app, c.names.platform, c, props);
    const applicationStack = new ApplicationStack(
      app,
      c.names.application,
      c,
      {
        catalog: { project: c.project.name, environment, destination: 'aws', resources: {} },
        certificateArn: `arn:aws:acm:us-east-1:${c.aws.accountId}:certificate/test`,
        imageTag: '0123456789012345678901234567890123456789',
      },
      props,
    );
    const platform = Template.fromStack(platformStack).toJSON();
    const application = Template.fromStack(applicationStack).toJSON();
    const boundary = Object.values(platform.Resources).find(
      (r) =>
        r.Type === 'AWS::IAM::ManagedPolicy' &&
        r.Properties.ManagedPolicyName === `${c.names.stem}-runtime-boundary`,
    );
    const policies = Object.values(application.Resources).filter(
      (r) => r.Type === 'AWS::IAM::Policy',
    );
    assert.equal(policies.length, 1);
    assert.ok(boundary);
    for (const policy of [boundary, ...policies]) {
      const statements = policy.Properties.PolicyDocument.Statement;
      const permission = (action) => statements.filter((s) => [].concat(s.Action).includes(action));
      assert.equal(permission('s3:ListBucket').length, 1);
      assert.equal(permission('s3:ListBucket')[0].Resource, `arn:aws:s3:::${c.names.files}`);
      assert.equal(permission('s3:ListBucket')[0].Condition, undefined);
      for (const action of ['s3:GetObject', 's3:PutObject', 's3:DeleteObject']) {
        assert.equal(permission(action).length, 1);
        assert.equal(permission(action)[0].Resource, `arn:aws:s3:::${c.names.files}/*`);
      }
    }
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
        WEB_TEMPLATE_ROOT: configRoot,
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

test('entrada CDK: AWS deshabilitado detiene la síntesis en dev y main antes de generar un ensamblado', async (t) => {
  const fixtureRoot = await configurationFixture(t);
  const base = resolve(fixtureRoot, 'config/base.yaml');
  await writeFile(base, (await readFile(base, 'utf8')) + 'destinations:\n  aws: {enable: false}\n');
  const output = resolve(fixtureRoot, 'assembly');
  for (const environment of ['dev', 'main']) {
    assert.throws(
      () =>
        execFileSync(process.execPath, [resolve(root, 'infra/dist/entry.js')], {
          cwd: root,
          stdio: 'pipe',
          env: {
            ...publicEnvironment(),
            WEB_TEMPLATE_ROOT: fixtureRoot,
            WEB_TEMPLATE_ENVIRONMENT: environment,
            CDK_OUTDIR: output,
          },
        }),
      /DESTINATION_DISABLED/,
    );
  }
  await assert.rejects(readFile(resolve(output, 'manifest.json')), { code: 'ENOENT' });
});

test('entrada CDK: conserva el catálogo seleccionado por archivo en el entorno de Lambda', async (t) => {
  const fixtureRoot = await configurationFixture(t);
  const c = infrastructureConfig({ rootDir: fixtureRoot, environment: 'main', env: {} });
  const catalog = {
    project: c.project.name,
    environment: 'main',
    destination: 'aws',
    resources: {
      files: { bucket: c.names.files },
      database: { table: c.names.table },
      secrets: { application: c.names.secret },
      auth: {
        issuer: `https://cognito-idp.${c.aws.region}.amazonaws.com/fixture-catalog-pool`,
        clientId: 'fixture-selected-client',
      },
    },
  };
  const path = resolve(fixtureRoot, 'catalog.json'),
    output = resolve(fixtureRoot, 'assembly');
  await writeFile(path, JSON.stringify(catalog));
  execFileSync(process.execPath, [resolve(root, 'infra/dist/entry.js')], {
    cwd: root,
    stdio: 'pipe',
    env: {
      ...publicEnvironment(),
      WEB_TEMPLATE_ROOT: fixtureRoot,
      WEB_TEMPLATE_ENVIRONMENT: 'main',
      WEB_TEMPLATE_DESTINATION: 'aws',
      WEB_TEMPLATE_RESOURCES_FILE: path,
      WEB_TEMPLATE_CDK_LAYER: 'application',
      CDK_OUTDIR: output,
      APP_REVISION: 'a'.repeat(40),
    },
  });
  const template = JSON.parse(
    await readFile(resolve(output, c.names.application + '.template.json'), 'utf8'),
  );
  const fn = Object.values(template.Resources).find(
    (resource) => resource.Type === 'AWS::Lambda::Function',
  );
  assert.deepEqual(JSON.parse(fn.Properties.Environment.Variables.WEB_TEMPLATE_RESOURCES), catalog);
});
