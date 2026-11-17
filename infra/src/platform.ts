import {
  Stack,
  Duration,
  RemovalPolicy,
  CfnOutput,
  Tags,
  aws_iam as iam,
  aws_ecr as ecr,
  aws_s3 as s3,
  aws_logs as logs,
  aws_codebuild as build,
  aws_codepipeline as pipeline,
  aws_codepipeline_actions as actions,
  aws_codeconnections as connections,
  type StackProps,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { type InfraConfig, roleArn } from './config.js';
import { runtimeBoundaryPermissions, executionPermissions } from './permissions.js';
export class PlatformStack extends Stack {
  constructor(scope: Construct, id: string, c: InfraConfig, props: StackProps) {
    super(scope, id, props);
    Tags.of(this).add('Project', c.project.name);
    Tags.of(this).add('Environment', c.environment);
    const rolePath = `/${c.project.name}/${c.environment}/deployment/`;
    const tools = new ecr.Repository(this, 'ToolsImages', {
      repositoryName: c.names.tools,
      imageTagMutability: ecr.TagMutability.IMMUTABLE,
      imageScanOnPush: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const backend = new ecr.Repository(this, 'BackendImages', {
      repositoryName: c.names.backend,
      imageTagMutability: ecr.TagMutability.IMMUTABLE,
      imageScanOnPush: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    backend.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal('lambda.amazonaws.com')],
        actions: ['ecr:BatchGetImage', 'ecr:GetDownloadUrlForLayer'],
        conditions: {
          ArnLike: {
            'aws:SourceArn': `arn:aws:lambda:${c.aws.region}:${c.aws.accountId}:function:${c.names.stem}-api`,
          },
        },
      }),
    );
    // Conservar imágenes etiquetadas para rollback. Solo las capas sin tag caducan.
    for (const repo of [tools, backend])
      repo.addLifecycleRule({ tagStatus: ecr.TagStatus.UNTAGGED, maxImageAge: Duration.days(7) });
    new iam.ManagedPolicy(this, 'RuntimeBoundary', {
      managedPolicyName: `${c.names.stem}-runtime-boundary`,
      path: `/${c.project.name}/${c.environment}/`,
      statements: runtimeBoundaryPermissions(c),
    });
    const artifacts = new s3.Bucket(this, 'Artifacts', {
      bucketName: c.names.artifacts,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: true,
      lifecycleRules: [
        { expiration: Duration.days(30), noncurrentVersionExpiration: Duration.days(7) },
      ],
      removalPolicy: RemovalPolicy.RETAIN,
    });
    for (const layer of ['foundation', 'certificate', 'application'] as const) {
      const execution = new iam.Role(this, `${layer}Execution`, {
        roleName: `${c.names.stem}-${layer}-execution`,
        path: rolePath,
        assumedBy: new iam.ServicePrincipal('cloudformation.amazonaws.com'),
      });
      executionPermissions(c, layer).forEach((s) => execution.addToPolicy(s));
      const region = layer === 'certificate' ? 'us-east-1' : c.aws.region;
      const deploy = new iam.Role(this, `${layer}Deploy`, {
        roleName: `${c.names.stem}-${layer}-deploy`,
        path: rolePath,
        assumedBy: new iam.AccountPrincipal(c.aws.accountId),
      });
      deploy.addToPolicy(
        new iam.PolicyStatement({
          actions: [
            'cloudformation:CreateStack',
            'cloudformation:UpdateStack',
            'cloudformation:DeleteStack',
            'cloudformation:CreateChangeSet',
            'cloudformation:DescribeChangeSet',
            'cloudformation:DeleteChangeSet',
            'cloudformation:ExecuteChangeSet',
            'cloudformation:DescribeStacks',
            'cloudformation:DescribeStackEvents',
            'cloudformation:GetTemplate',
            'cloudformation:GetTemplateSummary',
            'cloudformation:ListStackResources',
            'cloudformation:DescribeStackResources',
            'cloudformation:ContinueUpdateRollback',
          ],
          resources: [
            `arn:aws:cloudformation:${region}:${c.aws.accountId}:stack/${c.names.stem}-${layer}/*`,
          ],
        }),
      );
      deploy.addToPolicy(
        new iam.PolicyStatement({
          actions: ['iam:PassRole'],
          resources: [execution.roleArn],
          conditions: { StringEquals: { 'iam:PassedToService': 'cloudformation.amazonaws.com' } },
        }),
      );
      deploy.addToPolicy(
        new iam.PolicyStatement({
          actions: ['ssm:GetParameter'],
          resources: [
            `arn:aws:ssm:${region}:${c.aws.accountId}:parameter/cdk-bootstrap/hnb659fds/version`,
          ],
        }),
      );
      deploy.addToPolicy(
        new iam.PolicyStatement({
          actions: ['s3:GetObject', 's3:GetObjectVersion', 's3:PutObject'],
          resources: [
            `arn:aws:s3:::cdk-hnb659fds-assets-${c.aws.accountId}-${region}/${c.names.stem}/${layer}/*`,
          ],
        }),
      );
      deploy.addToPolicy(
        new iam.PolicyStatement({
          actions: [
            's3:GetBucketLocation',
            's3:ListBucket',
            's3:GetBucketVersioning',
            's3:GetEncryptionConfiguration',
          ],
          resources: [`arn:aws:s3:::cdk-hnb659fds-assets-${c.aws.accountId}-${region}`],
        }),
      );
    }
    const connectionArn =
      c.aws.repository.connectionArn ??
      new connections.CfnConnection(this, 'GitConnection', {
        connectionName: c.names.stem,
        providerType: 'GitHub',
        tags: [
          { key: 'Project', value: c.project.name },
          { key: 'Environment', value: c.environment },
        ],
      }).attrConnectionArn;
    const pipelineRole = new iam.Role(this, 'PipelineRole', {
      roleName: `${c.names.stem}-pipeline`,
      path: rolePath,
      assumedBy: new iam.ServicePrincipal('codepipeline.amazonaws.com'),
    });
    const useConnection = new iam.PolicyStatement({
      actions: ['codeconnections:UseConnection'],
      resources: [connectionArn],
    });
    pipelineRole.addToPolicy(useConnection);
    const pipe = new pipeline.Pipeline(this, 'Pipeline', {
      pipelineName: c.names.stem,
      role: pipelineRole,
      artifactBucket: artifacts,
      pipelineType: pipeline.PipelineType.V2,
      executionMode: pipeline.ExecutionMode.QUEUED,
    });
    const source = new pipeline.Artifact('Source');
    const compiled = new pipeline.Artifact('AppArtifact');
    pipe.addStage({
      stageName: 'Source',
      actions: [
        new actions.CodeStarConnectionsSourceAction({
          actionName: 'Git',
          connectionArn,
          owner: c.aws.repository.owner,
          repo: c.aws.repository.name,
          branch: c.environment,
          output: source,
          triggerOnPush: true,
          codeBuildCloneOutput: true,
        }),
      ],
    });
    const project = (kind: string, commands: string[], managed = false, privileged = false) => {
      const role = new iam.Role(this, `${kind}BuildRole`, {
        roleName: `${c.names.stem}-${kind}-build`,
        path: rolePath,
        assumedBy: new iam.ServicePrincipal('codebuild.amazonaws.com'),
      });
      role.addToPolicy(useConnection);
      tools.grantPull(role);
      const group = new logs.LogGroup(this, `${kind}BuildLogs`, {
        logGroupName: `/aws/codebuild/${c.names.stem}-${kind}`,
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.RETAIN,
      });
      const p = new build.PipelineProject(this, `${kind}Build`, {
        projectName: `${c.names.stem}-${kind}`,
        role,
        timeout: Duration.minutes(45),
        environment: {
          buildImage: managed
            ? build.LinuxBuildImage.STANDARD_7_0
            : build.LinuxBuildImage.fromEcrRepository(tools, c.aws.toolsVersion),
          privileged,
          computeType: build.ComputeType.MEDIUM,
          environmentVariables: {
            WEB_TEMPLATE_ENVIRONMENT: { value: c.environment },
            WEB_TEMPLATE_DESTINATION: { value: 'aws' },
            AWS_ACCOUNT_ID: { value: c.aws.accountId },
            PROJECT_NAME: { value: c.project.name },
            TOOLS_VERSION: { value: c.aws.toolsVersion },
          },
        },
        logging: { cloudWatch: { logGroup: group } },
        buildSpec: build.BuildSpec.fromObject({
          version: '0.2',
          phases: {
            ...(privileged && !managed
              ? {
                  install: {
                    commands: [
                      'if ! docker info > /dev/null 2>&1; then nohup dockerd --host=unix:///var/run/docker.sock --storage-driver=overlay2 > /tmp/docker.log 2>&1 & fi',
                      'timeout 30 sh -c "until docker info > /dev/null 2>&1; do sleep 1; done"',
                    ],
                  },
                }
              : {}),
            build: {
              commands: [
                'checkout_revision="$(git rev-parse --verify HEAD)" && test "$checkout_revision" = "$CODEBUILD_RESOLVED_SOURCE_VERSION"',
                ...commands,
              ],
            },
          },
          ...(kind === 'app'
            ? {
                artifacts: {
                  files: ['release/aws/**/*', 'release/frontend/**/*', 'build-metadata.json'],
                },
              }
            : {}),
        }),
      });
      // CloudFormation espera el ARN completo si el rol tiene Path.
      // El literal evita un falso aviso E3050 del validador CDK actual.
      const resource = p.node.defaultChild as build.CfnProject;
      resource.serviceRole = `arn:aws:iam::${c.aws.accountId}:role${rolePath}${c.names.stem}-${kind}-build`;
      resource.addResourceDependency(role.node.defaultChild as iam.CfnRole);
      return { p, role };
    };
    const seed = project(
      'tools',
      [
        'n 24.19.0',
        'npm ci',
        'npm run build -w @web-template-project/config',
        'node scripts/pipeline-build.mjs tools',
      ],
      true,
      true,
    );
    tools.grantPullPush(seed.role);
    seed.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['ecr:DescribeImages'],
        resources: [tools.repositoryArn],
      }),
    );
    pipe.addStage({
      stageName: 'Tools',
      actions: [
        new actions.CodeBuildAction({ actionName: 'SeedOrVerify', project: seed.p, input: source }),
      ],
    });
    const persistent = project('foundation', [
      'npm ci',
      'npm run build:infra',
      'node scripts/aws.mjs foundation',
    ]);
    const appBuild = project(
      'app',
      [
        'export APP_REVISION="$CODEBUILD_RESOLVED_SOURCE_VERSION"',
        'npm ci',
        'npm ci --prefix utils/deploy-assistant',
        'npm run check',
        'node scripts/pipeline-build.mjs backend',
      ],
      false,
      true,
    );
    backend.grantPullPush(appBuild.role);
    appBuild.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['ecr:DescribeImages'],
        resources: [backend.repositoryArn],
      }),
    );
    const publication = project('publish', [
      'npm ci',
      'npm run build:infra',
      'node scripts/aws.mjs application',
    ]);
    for (const [role, layers] of [
      [persistent.role, ['foundation', 'certificate']],
      [publication.role, ['application']],
    ] as const) {
      for (const layer of layers)
        role.addToPolicy(
          new iam.PolicyStatement({
            actions: ['sts:AssumeRole'],
            resources: [roleArn(c, layer, 'deploy')],
          }),
        );
      role.addToPolicy(
        new iam.PolicyStatement({
          actions: ['cloudformation:DescribeStacks'],
          resources: ['foundation', 'certificate', 'application'].map(
            (layer) =>
              `arn:aws:cloudformation:${layer === 'certificate' ? 'us-east-1' : c.aws.region}:${c.aws.accountId}:stack/${c.names.stem}-${layer}/*`,
          ),
        }),
      );
    }
    // Publicación solo en el bucket web propio; los datos privados no se sincronizan.
    publication.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['secretsmanager:DescribeSecret', 'secretsmanager:GetSecretValue'],
        resources: [
          `arn:aws:secretsmanager:${c.aws.region}:${c.aws.accountId}:secret:${c.names.secret}-??????`,
        ],
      }),
    );
    publication.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:ListBucket'],
        resources: [`arn:aws:s3:::${c.names.web}`],
      }),
    );
    publication.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:PutObject', 's3:DeleteObject'],
        resources: [`arn:aws:s3:::${c.names.web}/*`],
      }),
    );
    publication.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['cloudfront:CreateInvalidation', 'cloudfront:GetInvalidation'],
        resources: [`arn:aws:cloudfront::${c.aws.accountId}:distribution/*`],
      }),
    );
    backend.grantPull(publication.role);
    pipe.addStage({
      stageName: 'Foundation',
      actions: [
        new actions.CodeBuildAction({
          actionName: 'ResourcesAndCertificate',
          project: persistent.p,
          input: source,
        }),
      ],
    });
    pipe.addStage({
      stageName: 'Application',
      actions: [
        new actions.CodeBuildAction({
          actionName: 'TestAndBuild',
          project: appBuild.p,
          input: source,
          outputs: [compiled],
        }),
      ],
    });
    pipe.addStage({
      stageName: 'Publish',
      actions: [
        new actions.CodeBuildAction({
          actionName: 'DeployAndSmoke',
          project: publication.p,
          input: source,
          extraInputs: [compiled],
        }),
      ],
    });
    new CfnOutput(this, 'ConnectionArn', { value: connectionArn });
    new CfnOutput(this, 'ToolsRepository', { value: tools.repositoryUri });
    new CfnOutput(this, 'BackendRepository', { value: backend.repositoryUri });
  }
}
