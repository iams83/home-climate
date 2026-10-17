import { build } from 'esbuild';
import { mkdir, cp, writeFile, rm, readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { packageProduct } from './product.mjs';
import { copyPublicConfiguration } from './release-config.mjs';
import { loadBuildConfig } from '../packages/config/dist/index.js';
const root = resolve(import.meta.dirname, '..');
const revision = (await readFile(resolve(root, '.generated/REVISION'), 'utf8')).trim();
const environment = (await readFile(resolve(root, '.generated/ENVIRONMENT'), 'utf8')).trim();
if (!revision) throw new Error('Falta la revisión del build');
if (!['dev', 'main'].includes(environment)) throw new Error('Falta el entorno del build');
const { project } = loadBuildConfig({ rootDir: root, environment });
const banner =
  "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);";
const shared = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner: { js: banner },
  logLevel: 'warning',
  sourcemap: false,
};
for (const kind of ['node', 'aws']) {
  const output = resolve(root, 'release', kind);
  const releaseRoot = resolve(root, 'release');
  if (!output.startsWith(releaseRoot + sep)) throw new Error('Ruta de artefacto fuera de release');
  await rm(output, { recursive: true, force: true });
  await mkdir(output, { recursive: true });
  await cp(resolve(root, '.generated/swagger-ui'), resolve(output, 'swagger-ui'), {
    recursive: true,
  });
  await copyPublicConfiguration(root, output);
  await packageProduct(root, output);
  await writeFile(
    resolve(output, 'package.json'),
    JSON.stringify(
      {
        name: project.name,
        version: '0.1.0',
        private: true,
        type: 'module',
        engines: { node: '>=22.16.0' },
      },
      null,
      2,
    ),
  );
  if (kind === 'node') {
    await build({
      ...shared,
      entryPoints: [resolve(root, 'apps/backend/dist/server.js')],
      outfile: resolve(output, 'apps/backend/dist/server.js'),
    });
    await cp(resolve(root, 'apps/frontend/dist'), resolve(output, 'apps/frontend/dist'), {
      recursive: true,
    });
    await cp(resolve(root, 'start.cjs'), resolve(output, 'start.cjs'));
  } else
    await build({
      ...shared,
      entryPoints: [resolve(root, 'apps/backend/dist/lambda.js')],
      outfile: resolve(output, 'index.mjs'),
    });
  await writeFile(resolve(output, 'REVISION'), revision);
  await writeFile(resolve(output, 'ENVIRONMENT'), environment);
}
console.log(
  'Artefactos: release/node (Passenger) y release/aws (Lambda). No contienen directorios privados.',
);
