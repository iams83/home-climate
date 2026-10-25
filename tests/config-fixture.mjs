import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve, sep } from 'node:path';
import { stringify } from 'yaml';

// Synthetic profiles belong to tests. Never copy a developer's installation or private layers.
export function configurationLayers(root, project = 'web-template-project') {
  const layers = {
    'base.yaml': { schemaVersion: 1, project: { name: project }, app: { apiPath: '/api' } },
    'destinations/local.yaml': {
      runtime: { mode: 'node', host: '127.0.0.1', port: 3000 },
      services: {
        secrets: { provider: 'file', keyEnv: 'WEB_TEMPLATE_SECRETS_KEY' },
        files: { provider: 'local', directory: '${paths.privateDir}/files' },
        database: {
          provider: 'sqlite',
          file: '${paths.privateDir}/${project.name}-${deployment.environment}.db',
        },
        auth: { provider: 'google', clientId: '', clientSecret: '${secret.google.clientSecret}' },
      },
    },
    'destinations/dinahosting.yaml': {
      runtime: { mode: 'passenger', host: '127.0.0.1', port: 3000 },
      services: {
        secrets: { provider: 'file', keyEnv: 'WEB_TEMPLATE_SECRETS_KEY' },
        files: { provider: 'local', directory: '.local/files' },
        database: {
          provider: 'mysql',
          connectionSecret: '${secret.mysql.connection}',
          database: '${project.name}-${deployment.environment}',
          connectionLimit: 5,
        },
        auth: { provider: 'google', clientId: '', clientSecret: '${secret.google.clientSecret}' },
      },
    },
    'destinations/aws.yaml': {
      runtime: { mode: 'lambda', host: '127.0.0.1', port: 3000 },
      services: {
        secrets: { provider: 'aws-secrets-manager', secretId: '${resources.secrets.application}' },
        files: { provider: 's3', bucket: '${resources.files.bucket}' },
        database: { provider: 'dynamodb', table: '${resources.database.table}' },
        auth: {
          provider: 'cognito',
          issuer: '${resources.auth.issuer}',
          clientId: '${resources.auth.clientId}',
        },
      },
      infrastructure: {
        aws: {
          accountId: '000000000000',
          region: 'eu-west-1',
          dns: { zoneName: 'lavandadev.net', hostedZoneId: 'REPLACE_HOSTED_ZONE_ID' },
          repository: { owner: 'REPLACE_GITHUB_OWNER', name: project },
          toolsVersion: 'v1',
        },
      },
    },
  };
  for (const environment of ['dev', 'main']) {
    layers[`environments/${environment}.yaml`] = { app: { sessionSeconds: 28800 } };
    layers[`deployments/${environment}/local.yaml`] = {
      app: { publicUrl: 'http://localhost:3000' },
    };
    layers[`deployments/${environment}/dinahosting.yaml`] = {
      app: {
        publicUrl: `https://${project}${environment === 'dev' ? '-dev' : ''}.example.com`,
        homeDir: `/srv/${project}/${environment}`,
      },
    };
    layers[`deployments/${environment}/aws.yaml`] = {
      app: {
        publicUrl: `https://\${project.name}${environment === 'dev' ? '-dev' : ''}.\${config.infrastructure.aws.dns.zoneName}`,
      },
      infrastructure: { aws: { cognitoCallbacks: [] } },
    };
  }
  return Object.fromEntries(
    Object.entries(layers).map(([file, value]) => [
      resolve(root, 'config', file),
      stringify(value),
    ]),
  );
}

export async function writeConfiguration(root, project) {
  for (const [path, content] of Object.entries(configurationLayers(root, project))) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
}

export async function configurationFixture(t, project) {
  const root = await mkdtemp(resolve(tmpdir(), 'template-config-fixture-'));
  t.after(async () => {
    if (!root.startsWith(resolve(tmpdir()) + sep) || !root.includes('template-config-fixture-'))
      throw new Error('Ruta de fixture fuera del directorio temporal');
    await rm(root, { recursive: true, force: true });
  });
  await writeConfiguration(root, project);
  return root;
}
