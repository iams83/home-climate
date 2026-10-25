import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { ApiError } from '../packages/extension-api/dist/frontend.js';

test('ApiError conserva su identidad entre el cliente y bundles independientes del producto', async () => {
  const bundle = await build({
    entryPoints: ['packages/extension-api/src/frontend.ts'],
    bundle: true,
    platform: 'browser',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
  });
  const product = { exports: {} };
  runInNewContext(bundle.outputFiles[0].text, {
    module: product,
    exports: product.exports,
    Error,
    Symbol,
  });
  const ProductApiError = product.exports.ApiError;
  assert.notEqual(ApiError, ProductApiError);
  for (const [status, code] of [
    [401, 'AUTH_REQUIRED'],
    [401, 'SESSION_CHANGED'],
    [409, 'REVISION_CONFLICT'],
  ]) {
    for (const [Source, Target] of [
      [ApiError, ProductApiError],
      [ProductApiError, ApiError],
    ]) {
      const error = new Source(status, code, 'Mensaje de prueba');
      assert.ok(error instanceof Target);
      assert.ok(error instanceof Error);
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      assert.equal(error.message, 'Mensaje de prueba');
    }
  }
  for (const value of [
    null,
    undefined,
    'error',
    new Error('AUTH_REQUIRED'),
    { status: 401, code: 'AUTH_REQUIRED' },
  ]) {
    assert.equal(value instanceof ApiError, false);
    assert.equal(value instanceof ProductApiError, false);
  }
});
