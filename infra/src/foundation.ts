import {
  Stack,
  RemovalPolicy,
  CfnOutput,
  Tags,
  aws_s3 as s3,
  aws_dynamodb as dynamodb,
  aws_secretsmanager as sm,
  aws_cognito as cognito,
  type StackProps,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { productInfrastructure, productContext } from './product.js';
import type { InfraConfig } from './config.js';
export class FoundationStack extends Stack {
  constructor(scope: Construct, id: string, c: InfraConfig, props: StackProps) {
    super(scope, id, props);
    Tags.of(this).add('Project', c.project.name);
    Tags.of(this).add('Environment', c.environment);
    const files =
      c.providers.files === 's3'
        ? new s3.Bucket(this, 'Files', {
            bucketName: c.names.files,
            encryption: s3.BucketEncryption.S3_MANAGED,
            blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
            enforceSSL: true,
            versioned: true,
            removalPolicy: RemovalPolicy.RETAIN,
          })
        : undefined;
    // Retained data must keep its HTTPS policy when the stack is removed/replaced.
    files?.policy!.applyRemovalPolicy(RemovalPolicy.RETAIN);
    const table =
      c.providers.database === 'dynamodb'
        ? new dynamodb.Table(this, 'DocumentsV2', {
            tableName: c.names.table,
            partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
            sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
            billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
            timeToLiveAttribute: 'expiresAt',
            pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
            removalPolicy: RemovalPolicy.RETAIN,
          })
        : undefined;
    const secrets = new sm.Secret(this, 'Secrets', { secretName: c.names.secret });
    // Keep the existing logical ID and let operators manage the JSON value in Secrets Manager.
    const secretResource = secrets.node.defaultChild as sm.CfnSecret;
    secretResource.generateSecretString = undefined;
    secrets.applyRemovalPolicy(RemovalPolicy.RETAIN);
    const pool =
      c.providers.auth === 'cognito'
        ? new cognito.UserPool(this, 'Identity', {
            userPoolName: `${c.names.stem}-identity`,
            selfSignUpEnabled: true,
            signInAliases: { email: true },
            autoVerify: { email: true },
            standardAttributes: { email: { required: true, mutable: true } },
            accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
            removalPolicy: RemovalPolicy.RETAIN,
          })
        : undefined;
    pool?.addDomain('LoginDomain', {
      cognitoDomain: { domainPrefix: `${c.names.stem}-${c.aws.accountId}` },
    });
    const callbacks = [
      `https://${c.names.hostname}/api/auth/callback`,
      ...c.aws.cognitoCallbacks,
      ...(c.environment === 'dev' ? ['http://localhost:3000/api/auth/callback'] : []),
    ];
    const client = pool?.addClient('Web', {
      userPoolClientName: `${c.names.stem}-web`,
      generateSecret: false,
      preventUserExistenceErrors: true,
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: [...new Set(callbacks)],
        logoutUrls: [`https://${c.names.hostname}/`],
      },
    });
    const productCatalog = productInfrastructure(c).foundation?.(this, productContext(c)) ?? {};
    if (JSON.stringify(productCatalog).includes('\${secret.'))
      throw new Error('PRODUCT_CATALOG_SECRET_REFERENCE');
    new CfnOutput(this, 'ResourceCatalog', {
      value: this.toJsonString({
        project: c.project.name,
        environment: c.environment,
        destination: 'aws',
        resources: {
          ...(Object.keys(productCatalog).length ? { product: productCatalog } : {}),
          ...(files ? { files: { bucket: files.bucketName } } : {}),
          ...(table ? { database: { table: table.tableName } } : {}),
          secrets: { application: secrets.secretName },
          ...(pool && client
            ? { auth: { issuer: pool.userPoolProviderUrl, clientId: client.userPoolClientId } }
            : {}),
        },
      }),
    });
  }
}
