import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { findNpmCli } from './npm-cli.mjs';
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
const revision = process.env.CODEBUILD_RESOLVED_SOURCE_VERSION;
let bundleSha256;
if (mode === 'tools') {
  // Tools starts in a clean checkout. Prepare the config loader before importing it.
  const npm = await findNpmCli(process.env);
  if (!npm) throw new Error('No se encuentra npm para preparar Tools.');
  execFileSync(process.execPath, [npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
    stdio: 'inherit',
  });
  execFileSync(process.execPath, [npm, 'run', 'build', '-w', '@web-template-project/config'], {
    stdio: 'inherit',
  });
  const { loadEnabledDestinations } = await import('../packages/config/dist/index.js');
  if (!loadEnabledDestinations().includes('aws'))
    throw new Error('DESTINATION_DISABLED: AWS deshabilitado.');
} else if (mode === 'backend') {
  const { assertBuildArtifact, assertSourceRevision } = await import('./aws-artifact.mjs');
  assertSourceRevision(process.cwd(), revision);
  bundleSha256 = await assertBuildArtifact(process.cwd(), { project, environment, revision });
} else throw new Error('Build desconocido');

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
} else {
  const repo = `${project}-${environment}-backend`,
    image = `${registry}/${repo}:${revision}`;
  const label = 'template.lambda.bundle';
  if (exists(repo, revision)) {
    docker(['pull', '--platform', 'linux/amd64', image]);
    const actual = execFileSync(
      'docker',
      ['inspect', '--format', `{{index .Config.Labels "${label}"}}`, image],
      { encoding: 'utf8' },
    ).trim();
    if (actual !== bundleSha256) throw new Error('La imagen ECR no coincide con el paquete Lambda');
  } else {
    docker([
      'buildx',
      'build',
      '--platform',
      'linux/amd64',
      '--provenance=false',
      '--load',
      '--label',
      `${label}=${bundleSha256}`,
      '-f',
      'docker/lambda.Dockerfile',
      '-t',
      image,
      'release/aws',
    ]);
    docker(['push', image]);
  }
  await writeFile(
    'build-metadata.json',
    JSON.stringify({ project, environment, revision, image, bundleSha256 }, null, 2),
  );
}
