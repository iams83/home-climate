import { createHash } from 'node:crypto';
import { constants, lstatSync, openSync, readFileSync, closeSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

// Only public build/test inputs. Never traverse private directories, mounts or outputs.
const files = new Set([
  'package.json',
  'package-lock.json',
  'tsconfig.base.json',
  'start.cjs',
  '.dockerignore',
  '.gitignore',
  ...['backend', 'frontend'].flatMap((app) => [
    `apps/${app}/package.json`,
    `apps/${app}/tsconfig.json`,
  ]),
  'apps/frontend/index.html',
  'apps/frontend/vite.config.ts',
  ...['config', 'contracts'].flatMap((name) => [
    `packages/${name}/package.json`,
    `packages/${name}/tsconfig.json`,
  ]),
  'infra/tsconfig.json',
  'product/template.json',
  'product/tsconfig.json',
  ...['modules/demo', 'packages/extension-api'].flatMap((p) => [
    p + '/package.json',
    p + '/tsconfig.json',
  ]),
  ...[
    'base.yaml',
    ...['dev', 'main'].map((e) => `environments/${e}.yaml`),
    ...['local', 'dinahosting', 'aws'].map((d) => `destinations/${d}.yaml`),
  ].map((p) => 'product/config/' + p),
  'config/base.yaml',
  ...['dev', 'main'].map((name) => `config/environments/${name}.yaml`),
  ...['local', 'dinahosting', 'aws'].map((name) => `config/destinations/${name}.yaml`),
  ...['package.json', 'package-lock.json', 'tsconfig.json'].map(
    (name) => `utils/deploy-assistant/${name}`,
  ),
]);
const directories = [
  'product',
  'modules/demo/src',
  'packages/extension-api/src',
  'product/backend',
  'product/frontend',
  'product/contracts',
  'product/definition',
  'product/infra',
  'product/tests',
  'apps/backend/src',
  'apps/frontend/src',
  'packages/config/src',
  'packages/contracts/src',
  'infra/src',
  'scripts',
  'tests',
  'docker',
  'utils/deploy-assistant',
];
const excluded = (path) =>
  path === 'release' ||
  path.startsWith('release/') ||
  path
    .split('/')
    .some(
      (part) =>
        /^(?:node_modules|dist|coverage|private(?:[.-].*)?|credentials?(?:[.-].*)?)$/i.test(part) ||
        (part.startsWith('.') && !files.has(path)) ||
        /(?:\.enc\.json(?:\..*)?|\.(?:pem|key|p12|pfx|env|log))$/i.test(part),
    );
const source = (path) =>
  files.has(path) ||
  (directories.some((dir) => path.startsWith(dir + '/')) &&
    (path.startsWith('product/frontend/public/') ||
      /\.(?:ts|mts|mjs|cjs|html|css|svg|png|jpg|jpeg|webp|ico|Dockerfile)$/.test(path) ||
      /product\/[^/]+\/(?:package|tsconfig)\.json$/.test(path) ||
      (path.startsWith('product/') && path.includes('/assets/') && path.endsWith('.json'))));
const ancestor = (path) =>
  [...files, ...directories].some((entry) => entry === path || entry.startsWith(path + '/'));

export function sourceFingerprint(root) {
  const hash = createHash('sha256');
  function visit(path = '') {
    if (
      path &&
      (excluded(path) ||
        !(source(path) || ancestor(path) || directories.some((dir) => path.startsWith(dir + '/'))))
    )
      return;
    let info;
    try {
      info = lstatSync(resolve(root, path));
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    if (info.isSymbolicLink()) throw new Error('Enlace en las fuentes públicas');
    if (info.isDirectory()) {
      for (const name of readdirSync(resolve(root, path)).sort())
        visit(path ? `${path}/${name}` : name);
    } else if (source(path)) {
      if (!info.isFile() || info.size > 16 * 1024 * 1024)
        throw new Error('Fuente pública no regular o demasiado grande');
      const fd = openSync(resolve(root, path), constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      try {
        hash
          .update(path + '\0')
          .update(readFileSync(fd))
          .update('\0');
      } finally {
        closeSync(fd);
      }
    }
  }
  visit();
  return hash.digest('hex');
}
