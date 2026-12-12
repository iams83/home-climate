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
import { productContentSecurityPolicy } from '@web-template-project/config';
import { type InfraConfig, awsRuntimeConfiguration, runtimeBoundaryArn } from './config.js';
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
        WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(awsRuntimeConfiguration(c)),
        APP_REVISION: options.imageTag,
      },
    });
    const api = new apigw.HttpApi(this, 'Api', {
      apiName: `${c.names.stem}-api`,
      defaultIntegration: new integrations.HttpLambdaIntegration('Lambda', fn),
    });
    const webSocket = c.providers.database === 'dynamodb';
    const wsApi = webSocket
      ? new apigw.CfnApi(this, 'WebSocketApi', {
          name: `${c.names.stem}-ws`,
          protocolType: 'WEBSOCKET',
          routeSelectionExpression: '$request.body.action',
        })
      : undefined;
    let wsRouter: cf.Function | undefined;
    if (wsApi) {
      const wsHost = Fn.select(2, Fn.split('/', wsApi.attrApiEndpoint));
      const wsIntegration = new apigw.CfnIntegration(this, 'WsIntegration', {
        apiId: wsApi.ref,
        integrationType: 'AWS_PROXY',
        integrationMethod: 'POST',
        integrationUri: `arn:aws:apigateway:${this.region}:lambda:path/2015-03-31/functions/${fn.functionArn}/invocations`,
      });
      const connectRoute = new apigw.CfnRoute(this, 'ConnectRoute', {
        apiId: wsApi.ref,
        routeKey: '$connect',
        authorizationType: 'NONE',
        target: `integrations/${wsIntegration.ref}`,
      });
      const disconnectRoute = new apigw.CfnRoute(this, 'DisconnectRoute', {
        apiId: wsApi.ref,
        routeKey: '$disconnect',
        target: `integrations/${wsIntegration.ref}`,
      });
      const defaultRoute = new apigw.CfnRoute(this, 'DefaultRoute', {
        apiId: wsApi.ref,
        routeKey: '$default',
        target: `integrations/${wsIntegration.ref}`,
      });
      const wsStage = new apigw.CfnStage(this, 'WsStage', {
        apiId: wsApi.ref,
        stageName: c.environment,
        autoDeploy: true,
      });
      wsStage.addResourceDependency(connectRoute);
      wsStage.addResourceDependency(disconnectRoute);
      wsStage.addResourceDependency(defaultRoute);

      fn.addPermission('WebSocketInvoke', {
        principal: new iam.ServicePrincipal('apigateway.amazonaws.com'),
        sourceArn: `arn:aws:execute-api:${this.region}:${this.account}:${wsApi.ref}/${c.environment}/*`,
      });
      role.addToPolicy(
        new iam.PolicyStatement({
          actions: ['execute-api:ManageConnections'],
          resources: ['POST', 'DELETE'].flatMap((method) =>
            ['', '/*'].map(
              (path) =>
                `arn:aws:execute-api:${this.region}:${this.account}:${wsApi.ref}/${c.environment}/${method}/@connections${path}`,
            ),
          ),
        }),
      );
      wsRouter = new cf.Function(this, 'WebSocketRouter', {
        functionName: `${c.names.stem}-ws-router`,
        runtime: cf.FunctionRuntime.JS_2_0,
        code: cf.FunctionCode.fromInline(`import cf from 'cloudfront';
function handler(event) {
  const request = event.request;
  if (request.method === 'GET' && request.headers['sec-websocket-key'] &&
      /^\\/api\\/product\\/[a-z][a-z0-9-]*\\/ws$/.test(request.uri)) {
    request.querystring.path = {value: request.uri};
    request.uri = '/${c.environment}';
    cf.updateRequestOrigin({domainName: '${wsHost}'});
  }
  return request;
}`),
      });
    }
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
    const frontendHeaders = new cf.ResponseHeadersPolicy(this, 'FrontendHeaders', {
      responseHeadersPolicyName: `${c.names.stem}-frontend`,
      securityHeadersBehavior: {
        contentSecurityPolicy: {
          contentSecurityPolicy: (() => {
            const productCsp = productContentSecurityPolicy(c.rootDir);
            const scriptSources = ["'self'", ...(productCsp.scriptSrc ?? [])].join(' ');
            const frameSources = ["'self'", ...(productCsp.frameSrc ?? [])].join(' ');
            return `default-src 'self'; style-src 'self' 'unsafe-inline'; script-src ${scriptSources}; frame-src ${frameSources}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; connect-src 'self' wss://${c.names.hostname}`;
          })(),
          override: true,
        },
        contentTypeOptions: { override: true },
        referrerPolicy: { referrerPolicy: cf.HeadersReferrerPolicy.SAME_ORIGIN, override: true },
      },
    });
    const frontendOrigin = origins.S3BucketOrigin.withOriginAccessControl(web);
    const distribution = new cf.Distribution(this, 'Frontend', {
      comment: c.names.stem,
      domainNames: [c.names.hostname],
      certificate: acm.Certificate.fromCertificateArn(this, 'Certificate', options.certificateArn),
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: frontendOrigin,
        viewerProtocolPolicy: cf.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cf.CachePolicy.CACHING_DISABLED,
        responseHeadersPolicy: frontendHeaders,
        functionAssociations: [
          { function: viewer, eventType: cf.FunctionEventType.VIEWER_REQUEST },
        ],
      },
      additionalBehaviors: {
        '/api': apiBehavior,
        '/api/*': {
          ...apiBehavior,
          ...(wsRouter
            ? {
                functionAssociations: [
                  { function: wsRouter, eventType: cf.FunctionEventType.VIEWER_REQUEST },
                ],
              }
            : {}),
        },
        '/assets/*': {
          origin: frontendOrigin,
          viewerProtocolPolicy: cf.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cf.CachePolicy.CACHING_OPTIMIZED,
          responseHeadersPolicy: frontendHeaders,
        },
      },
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
    if (wsApi && c.providers.auth !== 'none')
      new CfnOutput(this, 'WebSocketUrl', {
        value: `wss://${c.names.hostname}/api/product/echo/ws`,
      });
  }
}
