import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { configurationFixture } from './config-fixture.mjs';
import { publicEnvironment } from '../utils/deploy-assistant/local-runtime.mjs';

test('fork: actualiza también project.name personalizado antes de instalar dependencias', async (t) => {
  const root = await configurationFixture(t, 'configured-app');
  await mkdir(resolve(root, 'scripts'));
  await copyFile(
    new URL('../scripts/fork-name.mjs', import.meta.url),
    resolve(root, 'scripts/fork-name.mjs'),
  );
  const marker = ['web', 'template', 'project'].join('-');
  await writeFile(resolve(root, 'package.json'), JSON.stringify({ name: marker }));
  await writeFile(resolve(root, 'package-lock.json'), JSON.stringify({ name: marker }));
  await writeFile(resolve(root, '.gitignore'), '.local/\n');
  const options = { cwd: root, env: publicEnvironment(), stdio: 'pipe' };
  execFileSync('git', ['init'], options);
  execFileSync(process.execPath, ['scripts/fork-name.mjs', 'forked-app'], options);
  assert.match(await readFile(resolve(root, 'config/base.yaml'), 'utf8'), /name: forked-app/);
  for (const file of ['package.json', 'package-lock.json'])
    assert.equal(JSON.parse(await readFile(resolve(root, file), 'utf8')).name, 'forked-app');
  assert.ok(
    (await readFile(resolve(root, 'config/deployments/main/aws.yaml'), 'utf8')).includes(
      '${project.name}',
    ),
  );
  assert.equal(
    await readFile(resolve(root, 'scripts/fork-name.mjs'), 'utf8'),
    await readFile(new URL('../scripts/fork-name.mjs', import.meta.url), 'utf8'),
  );
});
