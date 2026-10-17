import {
  Stack,
  Duration,
  RemovalPolicy,
  CfnOutput,
  Tags,
  Fn,
  aws_s3 as s3,
  aws_iam as iam,
  aws_ecr as ecr,
  aws_lambda as lambda,
  aws_logs as logs,
  aws_apigatewayv2 as apigw,
  aws_apigatewayv2_integrations as integrations,
  aws_cloudfront as cf,
  aws_cloudfront_origins as origins,
  aws_route53 as route53,
  aws_route53_targets as targets,
  aws_certificatemanager as acm,
  type StackProps,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { type InfraConfig, runtimeBoundaryArn } from './config.js';
import { productInfrastructure, productContext } from './product.js';
import { runtimePermissions } from './permissions.js';
export class ApplicationStack extends Stack {
  constructor(
    scope: Construct,
    id: string,
    c: InfraConfig,
    options: { catalog: Record<string, unknown>; certificateArn: string; imageTag: string },
    props: StackProps,
  ) {
    super(scope, id, props);
    productInfrastructure(c).application?.(this, {
      ...productContext(c),
      catalog: options.catalog,
    });
    Tags.of(this).add('Project', c.project.name);
    Tags.of(this).add('Environment', c.environment);
    const web = new s3.Bucket(this, 'Web', {
      bucketName: c.names.web,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const role = new iam.Role(this, 'Runtime', {
      roleName: `${c.names.stem}-runtime`,
      path: `/${c.project.name}/${c.environment}/runtime/`,
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      permissionsBoundary: iam.ManagedPolicy.fromManagedPolicyArn(
        this,
        'Boundary',
        runtimeBoundaryArn(c),
      ),
    });
    runtimePermissions(c).forEach((p) => role.addToPolicy(p));
    const repository = ecr.Repository.fromRepositoryName(this, 'BackendImages', c.names.backend);
    const logGroup = new logs.LogGroup(this, 'ApiLog', {
      logGroupName: `/aws/lambda/${c.names.stem}-api`,
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const fn = new lambda.DockerImageFunction(this, 'Backend', {
      functionName: `${c.names.stem}-api`,
      code: lambda.DockerImageCode.fromEcr(repository, { tagOrDigest: options.imageTag }),
      architecture: lambda.Architecture.X86_64,
      memorySize: 512,
      timeout: Duration.seconds(20),
      role,
      logGroup,
      environment: {
        WEB_TEMPLATE_ROOT: '/var/task',
        WEB_TEMPLATE_ENVIRONMENT: c.environment,
        WEB_TEMPLATE_DESTINATION: 'aws',
        WEB_TEMPLATE_RESOURCES: JSON.stringify(options.catalog),
        WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify({
          deployment: { environment: c.environment, destination: 'aws' },
          configuration: Object.fromEntries(
            Object.entries(c.raw).filter(
              ([key]) => !['infrastructure', 'deployment'].includes(key),
            ),
          ),
        }),
        APP_REVISION: options.imageTag,
      },
    });
    const api = new apigw.HttpApi(this, 'Api', {
      apiName: `${c.names.stem}-api`,
      defaultIntegration: new integrations.HttpLambdaIntegration('Lambda', fn),
    });
    const origin = new origins.HttpOrigin(Fn.select(2, Fn.split('/', api.apiEndpoint)), {
      protocolPolicy: cf.OriginProtocolPolicy.HTTPS_ONLY,
    });
    const apiBehavior: cf.BehaviorOptions = {
      origin,
      viewerProtocolPolicy: cf.ViewerProtocolPolicy.HTTPS_ONLY,
      allowedMethods: cf.AllowedMethods.ALLOW_ALL,
      cachePolicy: cf.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cf.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
    };
    const viewer = new cf.Function(this, 'SpaRouter', {
      functionName: `${c.names.stem}-spa`,
      runtime: cf.FunctionRuntime.JS_2_0,
      code: cf.FunctionCode.fromInline(
        "function handler(event) { var request=event.request; var uri=request.uri; if(uri.charAt(uri.length-1)==='/' || uri.split('/').pop().indexOf('.')===-1) request.uri='/index.html'; return request; }",
      ),
    });
    const distribution = new cf.Distribution(this, 'Frontend', {
      comment: c.names.stem,
      domainNames: [c.names.hostname],
      certificate: acm.Certificate.fromCertificateArn(this, 'Certificate', options.certificateArn),
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(web),
        viewerProtocolPolicy: cf.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cf.CachePolicy.CACHING_OPTIMIZED,
        functionAssociations: [
          { function: viewer, eventType: cf.FunctionEventType.VIEWER_REQUEST },
        ],
      },
      additionalBehaviors: { '/api': apiBehavior, '/api/*': apiBehavior },
    });
    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'SharedZone', {
      zoneName: c.aws.dns.zoneName,
      hostedZoneId: c.aws.dns.hostedZoneId,
    });
    new route53.ARecord(this, 'Address', {
      zone,
      recordName: c.names.hostname,
      target: route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(distribution)),
    });
    new route53.AaaaRecord(this, 'AddressV6', {
      zone,
      recordName: c.names.hostname,
      target: route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(distribution)),
    });
    new CfnOutput(this, 'WebBucket', { value: web.bucketName });
    new CfnOutput(this, 'DistributionId', { value: distribution.distributionId });
    new CfnOutput(this, 'PublicUrl', { value: `https://${c.names.hostname}` });
  }
}
