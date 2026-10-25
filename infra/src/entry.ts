import { App, DefaultStackSynthesizer, type StackProps } from 'aws-cdk-lib';
import { infrastructureConfig, roleArn } from './config.js';
import { PlatformStack } from './platform.js';
import { FoundationStack } from './foundation.js';
import { CertificateStack } from './certificate.js';
import { ApplicationStack } from './application.js';
const c = infrastructureConfig();
const app = new App();
const layer = process.env.WEB_TEMPLATE_CDK_LAYER ?? 'all';
function props(which: string): StackProps {
  return {
    env: { account: c.aws.accountId, region: which === 'certificate' ? 'us-east-1' : c.aws.region },
    synthesizer:
      which === 'platform'
        ? new DefaultStackSynthesizer()
        : new DefaultStackSynthesizer({
            deployRoleArn: roleArn(c, which, 'deploy'),
            fileAssetPublishingRoleArn: roleArn(c, which, 'deploy'),
            bucketPrefix: `${c.names.stem}/${which}/`,
            cloudFormationExecutionRole: roleArn(c, which, 'execution'),
          }),
  };
}
if (layer === 'all' || layer === 'platform')
  new PlatformStack(app, c.names.platform, c, props('platform'));
if (layer === 'all' || layer === 'foundation')
  new FoundationStack(app, c.names.foundation, c, props('foundation'));
if (layer === 'all' || layer === 'certificate')
  new CertificateStack(app, c.names.certificate, c, props('certificate'));
if (layer === 'all' || layer === 'application') {
  const catalog = process.env.WEB_TEMPLATE_RESOURCES
    ? JSON.parse(process.env.WEB_TEMPLATE_RESOURCES)
    : {
        project: c.project.name,
        environment: c.environment,
        destination: 'aws',
        resources: Object.keys(c.context.resources as object).length
          ? c.context.resources
          : {
              ...(c.providers.files === 's3' ? { files: { bucket: c.names.files } } : {}),
              ...(c.providers.database === 'dynamodb'
                ? { database: { table: c.names.table } }
                : {}),
              secrets: { application: c.names.secret },
              ...(c.providers.auth === 'cognito'
                ? {
                    auth: {
                      issuer: `https://cognito-idp.${c.aws.region}.amazonaws.com/synthesis-only-pool`,
                      clientId: 'synthesis-only-client',
                    },
                  }
                : {}),
            },
      };
  new ApplicationStack(
    app,
    c.names.application,
    c,
    {
      catalog,
      certificateArn:
        process.env.WEB_TEMPLATE_CERTIFICATE_ARN ??
        `arn:aws:acm:us-east-1:${c.aws.accountId}:certificate/00000000-0000-0000-0000-000000000000`,
      imageTag: process.env.APP_REVISION ?? 'synthesis-only',
    },
    props('application'),
  );
}
app.synth();
