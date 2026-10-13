import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve, sep } from 'node:path';
import { copyPublicConfiguration, publicConfigurationFiles } from '../scripts/release-config.mjs';

async function fixture(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'release-config-fixture-'));
  t.after(async () => {
    assert.ok(root.startsWith(resolve(tmpdir()) + sep));
    await rm(root, { recursive: true, force: true });
  });
  for (const file of publicConfigurationFiles) {
    const path = resolve(root, 'config', file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '# public fixture\n');
  }
  return root;
}

test('release copia solo las capas públicas permitidas a Node y Lambda', async (t) => {
  const root = await fixture(t);
  await mkdir(resolve(root, 'config/deployments/dev'), { recursive: true });
  for (const file of [
    'private.example.yaml',
    'private.yaml',
    'extra.json',
    'deployments/dev/extra.yaml',
  ])
    await writeFile(resolve(root, 'config', file), 'fictional excluded fixture');
  // An unlisted link must never be traversed.
  await mkdir(resolve(root, 'extra-fixture'));
  await symlink(
    resolve(root, 'extra-fixture'),
    resolve(root, 'config/extra-directory'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  for (const kind of ['node', 'aws']) {
    const output = resolve(root, 'output', kind);
    await copyPublicConfiguration(root, output);
    const entries = await readdir(resolve(output, 'config'), {
      recursive: true,
      withFileTypes: true,
    });
    const files = entries
      .filter((entry) => entry.isFile())
      .map((entry) =>
        resolve(entry.parentPath, entry.name)
          .slice(resolve(output, 'config').length + 1)
          .split(sep)
          .join('/'),
      );
    assert.deepEqual(files.sort(), [...publicConfigurationFiles].sort());
  }
});

test('release admite montajes ausentes y exige las capas obligatorias', async (t) => {
  const root = await fixture(t);
  await rm(resolve(root, 'config/deployments'), { recursive: true, force: true });
  const output = resolve(root, 'output');
  await copyPublicConfiguration(root, output);
  assert.deepEqual((await readdir(resolve(output, 'config'))).sort(), [
    'base.yaml',
    'destinations',
    'environments',
  ]);
  await rm(resolve(root, 'config/base.yaml'));
  await assert.rejects(copyPublicConfiguration(root, resolve(root, 'invalid')), { code: 'ENOENT' });
});

test('release rechaza enlaces en las rutas públicas antes de copiar contenidos', async (t) => {
  for (const directory of ['config', 'config/environments']) {
    const root = await fixture(t);
    const donor = resolve(root, 'public-donor');
    await mkdir(donor);
    await rm(resolve(root, directory), { recursive: true });
    await symlink(
      donor,
      resolve(root, directory),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const output = resolve(root, 'output');
    await assert.rejects(
      copyPublicConfiguration(root, output),
      /Entrada de configuración pública inválida/,
    );
    await assert.rejects(readdir(output), { code: 'ENOENT' });
  }
});

test('release rechaza una capa pública que no sea un fichero regular', async (t) => {
  const root = await fixture(t);
  await rm(resolve(root, 'config/base.yaml'));
  await mkdir(resolve(root, 'config/base.yaml'));
  await assert.rejects(
    copyPublicConfiguration(root, resolve(root, 'output')),
    /Entrada de configuración pública inválida/,
  );
});
