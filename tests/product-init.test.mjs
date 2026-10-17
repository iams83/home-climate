import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { configurationFixture } from './config-fixture.mjs';
import { initializeProduct } from '../scripts/product.mjs';
test('inicializar el fork crea la demo en product sin renombrar el núcleo', async (t) => {
  const root = await configurationFixture(t, 'template-name');
  const manifest = '{"name":"web-template-project","private":true}';
  await writeFile(resolve(root, 'package.json'), manifest);
  execFileSync('git', ['init'], { cwd: root, stdio: 'pipe' });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=.git/no-hooks',
      'commit',
      '--allow-empty',
      '-m',
      'template',
    ],
    { cwd: root, stdio: 'pipe' },
  );
  const base = await readFile(resolve(root, 'config/base.yaml'), 'utf8');
  await initializeProduct('my-fork', root);
  assert.equal(await readFile(resolve(root, 'config/base.yaml'), 'utf8'), base);
  assert.equal(await readFile(resolve(root, 'package.json'), 'utf8'), manifest);
  assert.match(await readFile(resolve(root, 'product/config/base.yaml'), 'utf8'), /name: my-fork/);
  assert.match(
    await readFile(resolve(root, 'product/backend/src/demo.ts'), 'utf8'),
    /registerDemo/,
  );
  assert.match(
    await readFile(resolve(root, 'product/frontend/src/index.ts'), 'utf8'),
    /ProductFrontendContext/,
  );
  await assert.rejects(initializeProduct('other-fork', root), /PRODUCT_ALREADY_EXISTS/);
});
