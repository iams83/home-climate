import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  symlink,
  copyFile,
  readFile,
  access,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { sourceFingerprint } from '../scripts/source-fingerprint.mjs';
import { gitCheckout, publicEnvironment } from '../utils/deploy-assistant/local-runtime.mjs';
import { createGitManager } from '../utils/deploy-assistant/deployment-runtime.mjs';

async function fixture(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'source-fingerprint-'));
  t.after(async () => {
    assert.ok(root.startsWith(resolve(tmpdir()) + sep) && root.includes('source-fingerprint-'));
    await rm(root, { recursive: true, force: true });
  });
  const put = async (name, value) => {
    await mkdir(dirname(resolve(root, name)), { recursive: true });
    await writeFile(resolve(root, name), value);
  };
  return { root, put };
}

test('huella: ediciones de igual tamaño, altas y bajas de fuentes cambian el resultado', async (t) => {
  const { root, put } = await fixture(t);
  await put('apps/frontend/src/app.ts', 'one');
  const one = sourceFingerprint(root);
  await put('apps/frontend/src/app.ts', 'two');
  const two = sourceFingerprint(root);
  assert.notEqual(two, one);
  await put('apps/frontend/src/new.ts', 'new');
  assert.notEqual(sourceFingerprint(root), two);
  await rm(resolve(root, 'apps/frontend/src/new.ts'));
  assert.equal(sourceFingerprint(root), two);
  await rm(resolve(root, 'apps/frontend/src/app.ts'));
  assert.notEqual(sourceFingerprint(root), two);
  const withoutProduct = sourceFingerprint(root);
  await put('product/frontend/public/robots.txt', 'User-agent: *');
  assert.notEqual(sourceFingerprint(root), withoutProduct);
  for (const path of ['tests/release/fixture.test.mjs', 'product/tests/release/fixture.test.mjs']) {
    const before = sourceFingerprint(root);
    await put(path, 'release regression');
    const added = sourceFingerprint(root);
    assert.notEqual(added, before, path);
    await put(path, 'changed regression');
    assert.notEqual(sourceFingerprint(root), added, path);
  }
});

test('huella: cubre paquetes compartidos del producto y excluye la aplicación local independiente', async (t) => {
  const { root, put } = await fixture(t);
  await put('product/widgets/src/index.ts', 'public widget');
  const initial = sourceFingerprint(root);
  await put('product/widgets/assets/font.json', '{"glyphs":[]}');
  const assets = sourceFingerprint(root);
  assert.notEqual(assets, initial);
  await put('product/widgets/package.json', '{"private":true}');
  const manifest = sourceFingerprint(root);
  assert.notEqual(manifest, assets);
  await put('local-tool/apps/tool.ts', 'local application');
  assert.equal(sourceFingerprint(root), manifest);
});

test('huella: excluye datos, secretos, montajes y salidas sin seguir sus enlaces', async (t) => {
  const { root, put } = await fixture(t);
  await put('apps/backend/src/app.ts', 'public source');
  const baseline = sourceFingerprint(root);
  for (const name of [
    '.local/fixture.json',
    '.env',
    'config/private.yaml',
    'config/deployments/dev/local.yaml',
    '.generated/value.ts',
    'release/value.ts',
    'apps/backend/dist/app.ts',
    'apps/backend/src/fixture.enc.json',
    'utils/deploy-assistant/node_modules/fixture/index.mjs',
    'docs/example.md',
    'product/config/deployments/dev/local.yaml',
    'product/frontend/public/.env',
    'product/frontend/public/fixture.enc.json',
  ])
    await put(name, 'fictional fixture, never a real secret');
  await symlink(
    resolve(root, 'missing-private-directory'),
    resolve(root, '.local/link'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  assert.equal(sourceFingerprint(root), baseline);
  await symlink(
    resolve(root, 'missing-source-directory'),
    resolve(root, 'apps/backend/src/linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  assert.throws(() => sourceFingerprint(root), /Enlace/);
});

test('Git: dos ediciones dirty mantienen revisión pero invalidan contexto y huella', async (t) => {
  const { root, put } = await fixture(t);
  const env = publicEnvironment();
  const git = (...args) => execFileSync('git', args, { cwd: root, env, stdio: 'pipe' });
  await put('apps/frontend/src/app.ts', 'one');
  git('init', '-b', 'dev');
  git('add', '.');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'fixture',
  );
  await put('apps/frontend/src/app.ts', 'two');
  const manager = createGitManager({ root, env });
  const before = await gitCheckout(root, env);
  const context = (await manager.state()).context;
  await put('apps/frontend/src/app.ts', 'six');
  const after = await gitCheckout(root, env);
  assert.equal(after.revision, before.revision);
  assert.notEqual(after.fingerprint, before.fingerprint);
  assert.notEqual((await manager.state()).context, context);
  await assert.rejects(manager.check(context), /checkout cambió/);
});

test('build: certifica solo fuentes estables y retira la huella tras fallo o cambio durante el build', async (t) => {
  const { root, put } = await fixture(t);
  await put('apps/frontend/src/app.ts', 'one');
  await mkdir(resolve(root, 'scripts'));
  for (const file of ['build.mjs', 'source-fingerprint.mjs'])
    await copyFile(new URL(`../scripts/${file}`, import.meta.url), resolve(root, 'scripts', file));
  for (const mode of ['success', 'changed', 'failed']) {
    await put(
      'scripts/fake-npm.mjs',
      mode === 'changed'
        ? "import {writeFileSync} from 'node:fs'; writeFileSync('apps/frontend/src/app.ts','two');"
        : mode === 'failed'
          ? 'process.exit(1);'
          : 'process.exit(0);',
    );
    await put('.generated/SOURCE_FINGERPRINT', 'old');
    const before = sourceFingerprint(root);
    let error;
    try {
      execFileSync(process.execPath, ['scripts/build.mjs'], {
        cwd: root,
        stdio: 'pipe',
        env: {
          ...publicEnvironment(),
          WEB_TEMPLATE_ENVIRONMENT: 'dev',
          APP_REVISION: 'a'.repeat(40),
          npm_execpath: resolve(root, 'scripts/fake-npm.mjs'),
        },
      });
    } catch (cause) {
      error = cause;
    }
    if (mode === 'success') {
      assert.equal(error, undefined);
      assert.equal(await readFile(resolve(root, '.generated/SOURCE_FINGERPRINT'), 'utf8'), before);
    } else {
      assert.ok(error);
      if (mode === 'changed') assert.match(error.stderr.toString(), /fuentes cambiaron/);
      await assert.rejects(access(resolve(root, '.generated/SOURCE_FINGERPRINT')));
    }
  }
});
