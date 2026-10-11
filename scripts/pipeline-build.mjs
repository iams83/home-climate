import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const mode = process.argv[2],
  project = process.env.PROJECT_NAME,
  environment = process.env.WEB_TEMPLATE_ENVIRONMENT,
  account = process.env.AWS_ACCOUNT_ID,
  region = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION;
if (
  !/^[a-z][a-z0-9-]*$/.test(project ?? '') ||
  !['dev', 'main'].includes(environment) ||
  !/^\d{12}$/.test(account ?? '') ||
  !region
)
  throw new Error('Entorno de build incompleto');
const registry = `${account}.dkr.ecr.${region}.amazonaws.com`;
function aws(args) {
  return execFileSync('aws', [...args, '--region', region], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
const password = aws(['ecr', 'get-login-password']);
execFileSync('docker', ['login', '--username', 'AWS', '--password-stdin', registry], {
  input: password,
  stdio: ['pipe', 'inherit', 'inherit'],
});
function exists(repository, tag) {
  try {
    aws([
      'ecr',
      'describe-images',
      '--repository-name',
      repository,
      '--image-ids',
      `imageTag=${tag}`,
    ]);
    return true;
  } catch (error) {
    if (error.stderr?.toString().includes('ImageNotFoundException')) return false;
    throw new Error('No se pudo comprobar la imagen ECR');
  }
}
function docker(args) {
  execFileSync('docker', args, { stdio: 'inherit' });
}
if (mode === 'tools') {
  const tag = process.env.TOOLS_VERSION,
    repo = `${project}-${environment}-tools`,
    image = `${registry}/${repo}:${tag}`;
  const digest = createHash('sha256')
    .update(await readFile('docker/tools.Dockerfile'))
    .digest('hex');
  if (exists(repo, tag)) {
    docker(['pull', image]);
    const actual = execFileSync(
      'docker',
      ['inspect', '--format', '{{index .Config.Labels "template.tools.definition"}}', image],
      { encoding: 'utf8' },
    ).trim();
    if (actual !== digest)
      throw new Error(
        'Cambió tools.Dockerfile: incrementa infrastructure.aws.toolsVersion; el tag es inmutable.',
      );
  } else {
    docker([
      'build',
      '--platform',
      'linux/amd64',
      '--label',
      `template.tools.definition=${digest}`,
      '-f',
      'docker/tools.Dockerfile',
      '-t',
      image,
      '.',
    ]);
    docker(['push', image]);
  }
} else if (mode === 'backend') {
  const revision = process.env.CODEBUILD_RESOLVED_SOURCE_VERSION;
  if (!/^[a-f0-9]{40}$/.test(revision ?? '')) throw new Error('Falta revisión Git verificable');
  const repo = `${project}-${environment}-backend`,
    image = `${registry}/${repo}:${revision}`;
  if (!exists(repo, revision)) {
    docker([
      'buildx',
      'build',
      '--platform',
      'linux/amd64',
      '--provenance=false',
      '--load',
      '--build-arg',
      `APP_REVISION=${revision}`,
      '--build-arg',
      `WEB_TEMPLATE_ENVIRONMENT=${environment}`,
      '-f',
      'docker/lambda.Dockerfile',
      '-t',
      image,
      '.',
    ]);
    docker(['push', image]);
  }
  await writeFile(
    'build-metadata.json',
    JSON.stringify({ project, environment, revision, image }, null, 2),
  );
} else throw new Error('Build desconocido');
