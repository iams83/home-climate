import { createRequire } from 'node:module';
import { mkdir, copyFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const require = createRequire(resolve(root, 'apps/backend/package.json'));
const source = dirname(require.resolve('swagger-ui-dist/package.json'));
const output = resolve(root, '.generated/swagger-ui');
await mkdir(output, { recursive: true });
for (const name of [
  'swagger-ui.css',
  'swagger-ui-bundle.js',
  'swagger-ui-bundle.js.LICENSE.txt',
  'LICENSE',
  'NOTICE',
])
  await copyFile(resolve(source, name), resolve(output, name));
