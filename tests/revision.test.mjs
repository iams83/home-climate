import test from 'node:test';
import { configurationLayers } from './config-fixture.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { buildRevision, buildEnvironment } from '../scripts/build.mjs';
import { loadRevision, loadEnvironment, loadConfig } from '../packages/config/dist/index.js';
import { createApp } from '../apps/backend/dist/app.js';
import { doubles } from './helpers.mjs';

test('revisión Git: limpio, cambios staged/unstaged, no versionados y privados ignorados', async (t) => {
  const root = await mkdtemp(resolve(tmpdir(), 'template-revision-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  git('init');
  git('symbolic-ref', 'HEAD', 'refs/heads/main');
  await writeFile(resolve(root, '.gitignore'), '.local/\n.env\n.generated/\n');
  await writeFile(resolve(root, 'source.txt'), 'original');
  git('add', '.');
  git(
    '-c',
    'user.name=Revision Test',
    '-c',
    'user.email=revision@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'fixture',
  );
  const sha = git('rev-parse', 'HEAD');
  assert.equal(buildEnvironment(root, {}), 'main');
  assert.equal(loadEnvironment(root, {}), 'main');
  git('checkout', '-b', 'dev');
  assert.equal(buildEnvironment(root, {}), 'dev');
  assert.equal(loadEnvironment(root, {}), 'dev');
  await mkdir(resolve(root, '.generated'));
  await writeFile(resolve(root, '.generated/ENVIRONMENT'), 'main');
  assert.throws(() => loadEnvironment(root, {}), /rama Git cambió/);
  assert.equal(buildEnvironment(root, {}), 'dev');
  assert.equal(loadEnvironment(root, { WEB_TEMPLATE_ENVIRONMENT: 'dev' }), 'dev');
  await writeFile(resolve(root, '.generated/ENVIRONMENT'), 'dev');
  git('checkout', '-b', 'feature-test');
  assert.equal(buildEnvironment(root, {}), 'dev');
  assert.equal(loadEnvironment(root, {}), 'dev');
  assert.equal(buildEnvironment(root, { WEB_TEMPLATE_ENVIRONMENT: 'dev' }), 'dev');
  assert.throws(
    () => buildEnvironment(root, { WEB_TEMPLATE_ENVIRONMENT: 'production' }),
    /dev o main/,
  );
  git('checkout', '--detach', sha);
  assert.throws(() => buildEnvironment(root, {}), /rama Git/);
  assert.throws(() => loadEnvironment(root, {}), /Selecciona una rama/);
  git('checkout', 'main');
  await writeFile(resolve(root, '.generated/ENVIRONMENT'), 'main');
  assert.equal(buildRevision(root, {}), sha);
  await mkdir(resolve(root, '.local'));
  await writeFile(resolve(root, '.local/ignored.txt'), 'test fixture');
  assert.equal(buildRevision(root, {}), sha);
  await writeFile(resolve(root, 'source.txt'), 'modified');
  assert.equal(buildRevision(root, {}), sha + '-dirty');
  git('add', 'source.txt');
  assert.equal(buildRevision(root, {}), sha + '-dirty');
  git('restore', '--staged', 'source.txt');
  git('restore', 'source.txt');
  await writeFile(resolve(root, 'new.txt'), 'new');
  assert.equal(buildRevision(root, {}), sha + '-dirty');
  assert.equal(buildRevision(root, { APP_REVISION: 'ci-source-sha' }), 'ci-source-sha');
});

test('artefacto sin Git: revisión persistida, precedencia y rechazo de una variable distinta', async (t) => {
  const root = await mkdtemp(resolve(tmpdir(), 'template-revision-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.throws(() => buildRevision(root, {}), /revisión Git/);
  assert.throws(() => buildEnvironment(root, {}), /rama Git/);
  assert.throws(() => loadEnvironment(root, {}), /Falta entorno/);
  assert.equal(buildEnvironment(root, { WEB_TEMPLATE_ENVIRONMENT: 'main' }), 'main');
  assert.equal(loadRevision(root, {}), 'unknown');
  assert.equal(loadRevision(root, { APP_REVISION: 'archive-sha' }), 'archive-sha');
  await mkdir(resolve(root, '.generated'));
  await writeFile(resolve(root, '.generated/ENVIRONMENT'), 'dev');
  assert.equal(loadEnvironment(root, {}), 'dev');
  await writeFile(resolve(root, 'ENVIRONMENT'), 'main');
  assert.equal(loadEnvironment(root, {}), 'main');
  assert.throws(() => loadEnvironment(root, { WEB_TEMPLATE_ENVIRONMENT: 'dev' }), /no coincide/);
  assert.equal(loadEnvironment(root, { WEB_TEMPLATE_ENVIRONMENT: 'main' }), 'main');
  await writeFile(resolve(root, '.generated/REVISION'), 'repo-build');
  assert.equal(loadRevision(root, {}), 'repo-build');
  await writeFile(resolve(root, 'REVISION'), 'packaged-build');
  assert.equal(loadRevision(root, {}), 'packaged-build');
  assert.equal(loadRevision(root, { APP_REVISION: 'packaged-build' }), 'packaged-build');
  assert.throws(() => loadRevision(root, { APP_REVISION: 'stale' }), /no coincide/);
  await writeFile(resolve(root, 'REVISION'), '');
  assert.throws(() => loadRevision(root, {}), /vacía/);
});

test('health y hello publican la misma revisión capturada al crear la aplicación', async () => {
  const config = loadConfig({
    rootDir: resolve(import.meta.dirname, '..'),
    layerContents: configurationLayers(resolve(import.meta.dirname, '..')),
    environment: 'dev',
    env: {},
  });
  const application = createApp(config, {
    services: doubles(),
    identityProvider: { async check() {} },
    revision: 'a'.repeat(40) + '-dirty',
    serveFrontend: false,
  });
  try {
    const hello = await (await application.app.request('/api/hello')).json();
    const response = await application.app.request('/api/health');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), {
      ok: true,
      revision: hello.revision,
      resources: { secrets: 'OK', files: 'OK', database: 'OK', auth: 'OK' },
    });
    const spec = await (await application.app.request('/api/openapi.json')).json();
    assert.ok(spec.paths['/api/health']);
  } finally {
    await application.close();
  }
});
