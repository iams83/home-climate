// Use the runtime's source and pinned libraries before the application's first build.
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
const file = new URL('../../packages/config/src/index.ts', import.meta.url);
const source = stripTypeScriptTypes(await readFile(file, 'utf8'))
  .replace("from 'yaml'", `from '${import.meta.resolve('yaml')}'`)
  .replace("from 'zod'", `from '${import.meta.resolve('zod')}'`);
const library = await import(
  'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
);
export const {
  loadProductMetadata,
  loadEnabledDestinations,
  loadConfig,
  loadLayers,
  mergeLayers,
  loadAwsDeployment,
  resolveReferences,
  runtimeSnapshot,
  collectSecretReferences,
  secretNames,
  configSchema,
  assertEditableConfiguration,
} = library;
