import { aws_iam as iam } from 'aws-cdk-lib';
import { productPermissions } from './product.js';
import type { InfraConfig } from './config.js';
const statement = (
  actions: string[],
  resources: string[],
  conditions?: Record<string, Record<string, unknown>>,
) => new iam.PolicyStatement({ actions, resources, conditions });
export function runtimePermissions(c: InfraConfig) {
  const regional = `:${c.aws.region}:${c.aws.accountId}:`;
  return [
    ...productPermissions(c, 'runtime'),
    ...(c.providers.files === 's3'
      ? [
          statement(['s3:ListBucket'], [`arn:aws:s3:::${c.names.files}`]),
          statement(
            ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'],
            [`arn:aws:s3:::${c.names.files}/*`],
          ),
        ]
      : []),
    ...(c.providers.database === 'dynamodb'
      ? [
          statement(
            [
              'dynamodb:GetItem',
              'dynamodb:PutItem',
              'dynamodb:UpdateItem',
              'dynamodb:DeleteItem',
              'dynamodb:Query',
              'dynamodb:ConditionCheckItem',
            ],
            [`arn:aws:dynamodb${regional}table/${c.names.table}`],
          ),
        ]
      : []),
    statement(
      ['secretsmanager:GetSecretValue'],
      [`arn:aws:secretsmanager${regional}secret:${c.names.secret}-*`],
    ),
    statement(
      ['logs:CreateLogStream', 'logs:PutLogEvents'],
      [`arn:aws:logs${regional}log-group:/aws/lambda/${c.names.stem}-api:*`],
    ),
  ];
}
export function runtimeBoundaryPermissions(c: InfraConfig) {
  return [
    ...runtimePermissions(c),
    ...(c.providers.database === 'dynamodb'
      ? [
          statement(
            ['execute-api:ManageConnections'],
            ['POST', 'DELETE'].flatMap((method) =>
              ['', '/*'].map(
                (path) =>
                  `arn:aws:execute-api:${c.aws.region}:${c.aws.accountId}:*/${c.environment}/${method}/@connections${path}`,
              ),
            ),
          ),
        ]
      : []),
  ];
}
export function executionPermissions(
  c: InfraConfig,
  layer: 'foundation' | 'certificate' | 'application',
) {
  const regional = `:${c.aws.region}:${c.aws.accountId}:`;
  const bootstrapRead = statement(
    ['ssm:GetParameter', 'ssm:GetParameters'],
    [
      `arn:aws:ssm:${layer === 'certificate' ? 'us-east-1' : c.aws.region}:${c.aws.accountId}:parameter/cdk-bootstrap/hnb659fds/version`,
    ],
  );
  if (layer === 'foundation')
    return [
      ...productPermissions(c, 'foundation'),
      bootstrapRead,
      ...(c.providers.files === 's3'
        ? [
            statement(
              [
                's3:CreateBucket',
                's3:Get*',
                's3:List*',
                's3:PutBucket*',
                's3:PutEncryptionConfiguration',
                's3:PutLifecycleConfiguration',
                's3:PutBucketPublicAccessBlock',
              ],
              [`arn:aws:s3:::${c.names.files}`],
            ),
          ]
        : []),
      ...(c.providers.database === 'dynamodb'
        ? [
            statement(
              [
                'dynamodb:CreateTable',
                'dynamodb:Describe*',
                'dynamodb:UpdateTable',
                'dynamodb:UpdateContinuousBackups',
                'dynamodb:UpdateTimeToLive',
                'dynamodb:TagResource',
                'dynamodb:UntagResource',
                'dynamodb:ListTagsOfResource',
              ],
              [`arn:aws:dynamodb${regional}table/${c.names.table}`],
            ),
          ]
        : []),
      statement(
        [
          'secretsmanager:CreateSecret',
          'secretsmanager:DescribeSecret',
          'secretsmanager:GetSecretValue',
          'secretsmanager:PutSecretValue',
          'secretsmanager:UpdateSecret',
          'secretsmanager:TagResource',
          'secretsmanager:UntagResource',
        ],
        [`arn:aws:secretsmanager${regional}secret:${c.names.secret}-*`],
      ),
      statement(['secretsmanager:GetRandomPassword'], ['*']),
      ...(c.providers.auth === 'cognito'
        ? [
            statement(['cognito-idp:CreateUserPool'], ['*'], {
              StringEquals: {
                'aws:RequestTag/Project': c.project.name,
                'aws:RequestTag/Environment': c.environment,
              },
            }),
            statement(
              [
                'cognito-idp:DescribeUserPool',
                'cognito-idp:UpdateUserPool',
                'cognito-idp:TagResource',
                'cognito-idp:UntagResource',
                'cognito-idp:ListTagsForResource',
              ],
              [`arn:aws:cognito-idp${regional}userpool/*`],
              {
                StringEquals: {
                  'aws:ResourceTag/Project': c.project.name,
                  'aws:ResourceTag/Environment': c.environment,
                },
              },
            ),
            // Clientes y dominios heredan la pertenencia del pool. El servicio asigna el ID.
            statement(
              [
                'cognito-idp:CreateUserPoolClient',
                'cognito-idp:DescribeUserPoolClient',
                'cognito-idp:UpdateUserPoolClient',
                'cognito-idp:DeleteUserPoolClient',
                'cognito-idp:CreateUserPoolDomain',
                'cognito-idp:UpdateUserPoolDomain',
                'cognito-idp:DeleteUserPoolDomain',
              ],
              [`arn:aws:cognito-idp${regional}userpool/*`],
              {
                StringEqualsIfExists: {
                  'aws:ResourceTag/Project': c.project.name,
                  'aws:ResourceTag/Environment': c.environment,
                },
              },
            ),
            // Esta consulta no admite ARN de recurso ni condiciones de etiquetas.
            statement(['cognito-idp:DescribeUserPoolDomain'], ['*']),
          ]
        : []),
    ];
  const dns = statement(
    ['route53:ChangeResourceRecordSets'],
    [`arn:aws:route53:::hostedzone/${c.aws.dns.hostedZoneId}`],
    {
      'ForAllValues:StringLike': {
        'route53:ChangeResourceRecordSetsNormalizedRecordNames': [
          c.names.hostname,
          `_*.${c.names.hostname}`,
        ],
      },
    },
  );
  if (layer === 'certificate')
    return [
      ...(layer === 'certificate' ? [] : productPermissions(c, layer)),
      bootstrapRead,
      statement(['acm:RequestCertificate'], ['*'], {
        StringEquals: {
          'aws:RequestedRegion': 'us-east-1',
          'acm:ValidationMethod': 'DNS',
        },
        // CloudFormation puede solicitar el certificado antes de aplicar las etiquetas.
        StringEqualsIfExists: {
          'aws:RequestTag/Project': c.project.name,
          'aws:RequestTag/Environment': c.environment,
          'acm:Export': 'DISABLED',
        },
        Null: {
          'acm:DomainNames': 'false',
          'acm:CertificateAuthority': 'true',
        },
        'ForAllValues:StringEquals': { 'acm:DomainNames': [c.names.hostname] },
      }),
      statement(
        [
          'acm:DescribeCertificate',
          'acm:DeleteCertificate',
          'acm:AddTagsToCertificate',
          'acm:RemoveTagsFromCertificate',
          'acm:ListTagsForCertificate',
        ],
        [`arn:aws:acm:us-east-1:${c.aws.accountId}:certificate/*`],
      ),
      statement(
        ['route53:GetHostedZone', 'route53:ListResourceRecordSets'],
        [`arn:aws:route53:::hostedzone/${c.aws.dns.hostedZoneId}`],
      ),
      dns,
      statement(['route53:GetChange'], ['arn:aws:route53:::change/*']),
    ];
  const appRoles = `arn:aws:iam::${c.aws.accountId}:role/${c.project.name}/${c.environment}/runtime/${c.names.stem}-*`;
  const boundary = `arn:aws:iam::${c.aws.accountId}:policy/${c.project.name}/${c.environment}/${c.names.stem}-runtime-boundary`;
  return [
    ...productPermissions(c, 'application'),
    bootstrapRead,
    statement(
      [
        'lambda:CreateFunction',
        'lambda:GetFunction',
        'lambda:GetFunctionConfiguration',
        'lambda:UpdateFunctionCode',
        'lambda:UpdateFunctionConfiguration',
        'lambda:DeleteFunction',
        'lambda:TagResource',
        'lambda:UntagResource',
        'lambda:ListTags',
        'lambda:AddPermission',
        'lambda:RemovePermission',
        'lambda:GetPolicy',
      ],
      [`arn:aws:lambda${regional}function:${c.names.stem}-*`],
    ),
    statement(['iam:CreateRole', 'iam:PutRolePermissionsBoundary'], [appRoles], {
      StringEquals: { 'iam:PermissionsBoundary': boundary },
    }),
    // IAM evalúa el nombre sin path al consultar o borrar el rol antes de que exista.
    statement(
      ['iam:GetRole', 'iam:DeleteRole'],
      [`arn:aws:iam::${c.aws.accountId}:role/${c.names.stem}-runtime`],
    ),
    statement(
      [
        'iam:GetRole',
        'iam:UpdateAssumeRolePolicy',
        'iam:UpdateRole',
        'iam:DeleteRole',
        'iam:PutRolePolicy',
        'iam:GetRolePolicy',
        'iam:DeleteRolePolicy',
        'iam:TagRole',
        'iam:UntagRole',
        'iam:ListRolePolicies',
        'iam:ListAttachedRolePolicies',
        'iam:AttachRolePolicy',
        'iam:DetachRolePolicy',
      ],
      [appRoles],
    ),
    statement(['iam:PassRole'], [appRoles], {
      StringEquals: { 'iam:PassedToService': 'lambda.amazonaws.com' },
    }),
    statement(['iam:GetPolicy', 'iam:GetPolicyVersion'], [boundary]),
    statement(
      [
        's3:CreateBucket',
        's3:Get*',
        's3:List*',
        's3:PutBucket*',
        's3:PutEncryptionConfiguration',
        's3:PutLifecycleConfiguration',
        's3:PutBucketPublicAccessBlock',
        's3:DeleteBucketPolicy',
      ],
      [`arn:aws:s3:::${c.names.web}`],
    ),
    statement(
      [
        'logs:CreateLogGroup',
        'logs:DescribeLogGroups',
        'logs:PutRetentionPolicy',
        'logs:DeleteRetentionPolicy',
        'logs:DeleteLogGroup',
        'logs:TagResource',
        'logs:UntagResource',
        'logs:ListTagsForResource',
      ],
      [
        `arn:aws:logs${regional}log-group:/aws/lambda/${c.names.stem}-api`,
        `arn:aws:logs${regional}log-group:/aws/lambda/${c.names.stem}-api:*`,
      ],
    ),
    statement(['logs:DescribeLogGroups'], ['*']),
    statement(
      [
        'apigateway:GET',
        'apigateway:POST',
        'apigateway:PUT',
        'apigateway:PATCH',
        'apigateway:DELETE',
      ],
      [
        `arn:aws:apigateway:${c.aws.region}::/apis`,
        `arn:aws:apigateway:${c.aws.region}::/apis/*`,
        `arn:aws:apigateway:${c.aws.region}::/tags/*`,
      ],
    ),
    statement(
      ['apigateway:TagResource', 'apigateway:UntagResource'],
      [
        `arn:aws:apigateway:${c.aws.region}::/apis/*/stages`,
        `arn:aws:apigateway:${c.aws.region}::/apis/*/stages/$default`,
        `arn:aws:apigateway:${c.aws.region}::/apis/*/stages/${c.environment}`,
      ],
    ),
    statement(['cloudfront:CreateDistribution', 'cloudfront:CreateFunction'], ['*'], {
      StringEquals: {
        'aws:RequestTag/Project': c.project.name,
        'aws:RequestTag/Environment': c.environment,
      },
    }),
    statement(
      ['cloudfront:CreateOriginAccessControl', 'cloudfront:CreateResponseHeadersPolicy'],
      ['*'],
    ),
    statement(
      [
        'cloudfront:GetDistribution',
        'cloudfront:GetDistributionConfig',
        'cloudfront:UpdateDistribution',
        'cloudfront:DeleteDistribution',
        'cloudfront:UpdateFunction',
        'cloudfront:PublishFunction',
        'cloudfront:DescribeFunction',
        'cloudfront:GetFunction',
        'cloudfront:DeleteFunction',
        'cloudfront:GetOriginAccessControl',
        'cloudfront:UpdateOriginAccessControl',
        'cloudfront:DeleteOriginAccessControl',
        'cloudfront:TagResource',
        'cloudfront:UntagResource',
        'cloudfront:ListTagsForResource',
      ],
      [
        `arn:aws:cloudfront::${c.aws.accountId}:distribution/*`,
        `arn:aws:cloudfront::${c.aws.accountId}:function/${c.names.stem}-*`,
        `arn:aws:cloudfront::${c.aws.accountId}:origin-access-control/*`,
      ],
    ),
    statement(
      [
        'cloudfront:GetResponseHeadersPolicy',
        'cloudfront:GetResponseHeadersPolicyConfig',
        'cloudfront:UpdateResponseHeadersPolicy',
        'cloudfront:DeleteResponseHeadersPolicy',
      ],
      [`arn:aws:cloudfront::${c.aws.accountId}:response-headers-policy/*`],
    ),
    statement(
      ['acm:DescribeCertificate'],
      [`arn:aws:acm:us-east-1:${c.aws.accountId}:certificate/*`],
    ),
    statement(
      ['route53:GetHostedZone', 'route53:ListResourceRecordSets'],
      [`arn:aws:route53:::hostedzone/${c.aws.dns.hostedZoneId}`],
    ),
    dns,
    statement(['route53:GetChange'], ['arn:aws:route53:::change/*']),
    statement(['ecr:GetAuthorizationToken'], ['*']),
    statement(
      [
        'ecr:BatchGetImage',
        'ecr:GetDownloadUrlForLayer',
        'ecr:GetRepositoryPolicy',
        'ecr:SetRepositoryPolicy',
      ],
      [`arn:aws:ecr${regional}repository/${c.names.backend}`],
    ),
  ];
}
