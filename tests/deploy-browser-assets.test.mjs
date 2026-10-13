import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, copyFile, mkdtemp, mkdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import childProcess from 'node:child_process';

test('vista del launcher: compilador propio, solicitudes simultáneas y servicio liberado incluso tras errores', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'web-template-browser-assets-'));
  const launcher = join(root, 'utils/deploy-assistant');
  await mkdir(launcher, { recursive: true });
  t.after(async () => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir())));
    assert.ok(root.includes('web-template-browser-assets-'));
    await rm(root, { recursive: true, force: true });
  });
  await copyFile(
    new URL('../utils/deploy-assistant/browser-assets.mjs', import.meta.url),
    join(launcher, 'browser-assets.mjs'),
  );
  // Only public compiler/YAML dependencies are copied; no application configuration.
  for (const name of ['esbuild', '@esbuild', 'yaml']) {
    await cp(
      new URL(`../utils/deploy-assistant/node_modules/${name}`, import.meta.url),
      join(launcher, 'node_modules', name),
      { recursive: true },
    );
  }
  const spawned = [];
  const originalSpawn = childProcess.spawn;
  childProcess.spawn = function (command, ...args) {
    const child = originalSpawn.call(this, command, ...args);
    spawned.push({ command, child, exited: new Promise((done) => child.once('close', done)) });
    return child;
  };
  t.after(() => {
    childProcess.spawn = originalSpawn;
    for (const { child } of spawned) {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
  });
  const { bundleConfigurationPreview } = await import(
    pathToFileURL(join(launcher, 'browser-assets.mjs')).href
  );
  await assert.rejects(bundleConfigurationPreview('export const invalid = ;'), /Build failed/);
  const bundles = await Promise.all(
    [1, 2, 3].map((value) =>
      bundleConfigurationPreview(
        `export { stringify } from 'yaml'; export const value = ${value};`,
      ),
    ),
  );
  for (const [index, source] of bundles.entries()) {
    assert.match(source, new RegExp(`var value = ${index + 1};`));
    assert.doesNotMatch(source, /from ["']yaml["']|require\(["']yaml["']\)/);
  }
  assert.equal(spawned.length, 4);
  for (const { command, exited } of spawned) {
    assert.ok(resolve(command).startsWith(resolve(launcher) + sep));
    let timer;
    try {
      await Promise.race([
        exited,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('El compilador sigue abierto.')), 5000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  // Windows refuses this rename if the native service still owns the executable.
  const binary = spawned[0].command;
  await rename(binary, binary + '.released');
  await rename(binary + '.released', binary);
});
