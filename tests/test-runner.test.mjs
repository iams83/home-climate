import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { testFiles } from '../scripts/test.mjs';

test('el runner rechaza suites vacías y pruebas de release ausentes', async (t) => {
  const directory = await mkdtemp(resolve(tmpdir(), 'template-runner-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(resolve(directory, 'tests/release'), { recursive: true });
  assert.throws(() => testFiles(directory, 'release'), /No se encontraron/);
  await writeFile(resolve(directory, 'tests/release/artifact.test.mjs'), '');
  assert.throws(() => testFiles(directory, 'release'), /lambda.test.mjs/);
  await writeFile(resolve(directory, 'tests/release/lambda.test.mjs'), '');
  assert.equal(testFiles(directory, 'release').length, 2);
});
