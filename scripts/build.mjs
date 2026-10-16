import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sourceFingerprint } from './source-fingerprint.mjs';

export function buildEnvironment(root, env = process.env) {
  let environment = env.WEB_TEMPLATE_ENVIRONMENT;
  if (!environment) {
    try {
      environment = execFileSync('git', ['branch', '--show-current'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      if (!environment) throw new Error('HEAD separado');
      environment = environment === 'main' ? 'main' : 'dev';
    } catch {
      throw new Error('Falta rama Git: selecciona WEB_TEMPLATE_ENVIRONMENT para CI');
    }
  }
  if (!['dev', 'main'].includes(environment))
    throw new Error('WEB_TEMPLATE_ENVIRONMENT debe ser dev o main para CI/pruebas');
  return environment;
}

export function buildRevision(root, env = process.env) {
  // CodeBuild receives a source archive without .git. Explicit revisions also support tests.
  if (env.APP_REVISION?.trim()) return env.APP_REVISION.trim();
  try {
    const git = (args) =>
      execFileSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    const sha = git(['rev-parse', '--verify', 'HEAD']);
    if (!/^[a-f0-9]{40,64}$/.test(sha)) throw new Error('SHA inválido');
    // Only inspect Git metadata; never read private files or the contents of changes.
    const dirty = git(['status', '--porcelain', '--untracked-files=normal']);
    return sha + (dirty ? '-dirty' : '');
  } catch {
    throw new Error(
      'No se pudo obtener la revisión Git. Compila desde un clon con commits o define APP_REVISION explícitamente.',
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(import.meta.dirname, '..');
  const environment = buildEnvironment(root);
  const revision = buildRevision(root);
  const fingerprint = sourceFingerprint(root);
  // A failed/partial build must not leave a certificate for the previous outputs.
  rmSync(resolve(root, '.generated/SOURCE_FINGERPRINT'), { force: true });
  console.log(`Identidad del build: ${environment}, ${revision}`);
  const result = spawnSync(
    process.execPath,
    [process.env.npm_execpath, 'run', 'build:workspaces'],
    {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, APP_REVISION: revision, WEB_TEMPLATE_ENVIRONMENT: environment },
    },
  );
  if (result.error) throw result.error;
  if (result.status === 0) {
    if (sourceFingerprint(root) !== fingerprint)
      throw new Error('Las fuentes cambiaron durante el build. Vuelve a construir.');
    mkdirSync(resolve(root, '.generated'), { recursive: true });
    writeFileSync(resolve(root, '.generated/REVISION'), revision);
    writeFileSync(resolve(root, '.generated/ENVIRONMENT'), environment);
    writeFileSync(resolve(root, '.generated/SOURCE_FINGERPRINT'), fingerprint);
  }
  process.exitCode = result.status ?? 1;
}
