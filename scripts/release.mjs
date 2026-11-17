import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdir, cp, writeFile, rm, readFile, lstat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { packageProduct } from './product.mjs';
import { configurationFilesFor, copyPublicConfiguration } from './release-config.mjs';
import { loadBuildConfig, loadEnabledDestinations } from '../packages/config/dist/index.js';
const root = resolve(import.meta.dirname, '..');
const revision = (await readFile(resolve(root, '.generated/REVISION'), 'utf8')).trim();
const environment = (await readFile(resolve(root, '.generated/ENVIRONMENT'), 'utf8')).trim();
if (!revision) throw new Error('Falta la revisión del build');
if (!['dev', 'main'].includes(environment)) throw new Error('Falta el entorno del build');
const buildOptions = { rootDir: root, environment };
const compiled = loadBuildConfig(buildOptions);
const { project } = compiled;
const enabled = loadEnabledDestinations(buildOptions);
const configurationFiles = configurationFilesFor(enabled);
const nodeDestination =
  compiled.destination !== 'aws'
    ? compiled.destination
    : enabled.find((destination) => destination !== 'aws');
const frontendDirectory = resolve(root, 'apps/frontend/dist');
async function copyFrontend(destination, output) {
  const target = loadBuildConfig({ ...buildOptions, destination });
  if (target.app.basePath === compiled.app.basePath) {
    await cp(frontendDirectory, output, { recursive: true });
    return;
  }
  execFileSync(
    process.execPath,
    [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', output],
    {
      cwd: resolve(root, 'apps/frontend'),
      stdio: 'inherit',
      env: {
        ...process.env,
        WEB_TEMPLATE_DESTINATION: destination,
        WEB_TEMPLATE_ENVIRONMENT: environment,
        APP_REVISION: revision,
      },
    },
  );
}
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
const releaseRoot = resolve(root, 'release');
await mkdir(releaseRoot, { recursive: true });
const releaseDirectory = await lstat(releaseRoot);
if (!releaseDirectory.isDirectory() || releaseDirectory.isSymbolicLink())
  throw new Error('La carpeta release debe ser un directorio sin enlaces');
const kinds = ['node', 'aws', 'frontend'];
for (const kind of kinds) {
  const output = resolve(releaseRoot, kind);
  if (!output.startsWith(releaseRoot + sep)) throw new Error('Ruta de artefacto fuera de release');
  await rm(output, { recursive: true, force: true });
}
for (const kind of kinds) {
  const output = resolve(releaseRoot, kind);
  if (kind === 'frontend') {
    if (enabled.includes('aws')) await copyFrontend('aws', output);
    continue;
  }
  if (kind === 'node' ? !nodeDestination : !enabled.includes('aws')) continue;
  await mkdir(output, { recursive: true });
  await cp(resolve(root, '.generated/swagger-ui'), resolve(output, 'swagger-ui'), {
    recursive: true,
  });
  await copyPublicConfiguration(root, output, configurationFiles);
  await packageProduct(root, output, configurationFiles);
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
    await copyFrontend(nodeDestination, resolve(output, 'apps/frontend/dist'));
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
  [
    nodeDestination && 'release/node (Node/Passenger)',
    enabled.includes('aws') && 'release/aws (Lambda) y release/frontend (web AWS)',
  ]
    .filter(Boolean)
    .join(' · '),
);
