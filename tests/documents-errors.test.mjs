import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import {
  DocumentConflictError,
  DocumentRequestMismatchError,
  DocumentCommitUnknownError,
} from '../packages/extension-api/dist/backend.js';
test('errores de documentos: identidad estable entre bundles de host y producto', async () => {
  const bundle = await build({
    entryPoints: ['packages/extension-api/src/backend.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
  });
  const foreign = { exports: {} };
  runInNewContext(bundle.outputFiles[0].text, {
    module: foreign,
    exports: foreign.exports,
    Error,
    Symbol,
  });
  for (const type of [
    DocumentConflictError,
    DocumentRequestMismatchError,
    DocumentCommitUnknownError,
  ]) {
    const error = new foreign.exports[type.name]('synthetic');
    assert.ok(error instanceof type);
    assert.equal(error.name, type.name);
    assert.ok(!(new Error('synthetic') instanceof type));
  }
});
