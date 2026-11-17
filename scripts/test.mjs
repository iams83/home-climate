import { metadata } from './product.mjs';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

export function testFiles(root, suite) {
  const directory = { app: 'tests', infra: 'tests/infra', release: 'tests/release' }[suite];
  if (!directory) throw new Error('Suite de pruebas desconocida');
  const files = readdirSync(resolve(root, directory))
    .filter((file) => file.endsWith('.test.mjs'))
    .sort();
  if (!files.length) throw new Error(`No se encontraron pruebas: ${suite}`);
  if (suite === 'release')
    for (const required of ['artifact.test.mjs', 'lambda.test.mjs'])
      if (!files.includes(required)) throw new Error(`Falta la prueba de empaquetado: ${required}`);
  const result = files.map((file) => resolve(root, directory, file));
  const product = metadata(root);
  if (product?.suites.includes(suite)) {
    const visit = (dir) =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        if (entry.isSymbolicLink()) throw new Error('Enlace en pruebas del producto');
        if (
          entry.name.startsWith('.') ||
          /^(?:node_modules|dist|private|credentials)$/.test(entry.name)
        )
          return [];
        return entry.isDirectory()
          ? visit(resolve(dir, entry.name))
          : entry.name.endsWith('.test.mjs')
            ? [resolve(dir, entry.name)]
            : [];
      });
    const own = visit(resolve(root, 'product/tests', suite));
    if (!own.length) throw new Error('No se encontraron pruebas del producto: ' + suite);
    result.push(...own);
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(import.meta.dirname, '..');
  // Suites build temporary forks and start subprocesses; bound their combined resource use.
  const result = spawnSync(
    process.execPath,
    ['--test', '--test-concurrency=4', ...testFiles(root, process.argv[2])],
    { cwd: root, stdio: 'inherit' },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
