import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import ts from 'typescript';

test('cliente: fetch nativo conserva el receptor del navegador', async () => {
  const source = await readFile(
    new URL('../packages/extension-api/src/frontend.ts', import.meta.url),
    'utf8',
  );
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = {
    exports: {},
    require: createRequire(import.meta.url),
    browserGlobal: true,
    fetch: function (url) {
      assert.equal(this.browserGlobal, true, 'fetch exige Window como receptor');
      assert.equal(url, '/api/hello');
      return Promise.resolve(Response.json({ message: 'Hola' }));
    },
  };
  runInNewContext(code, context);
  const client = new context.exports.PlatformClient('/api');
  assert.deepEqual(await client.request('hello'), { message: 'Hola' });
});

test('frontend: el arranque valida con Zod sin intentar eval bajo CSP estricta', async () => {
  const root = resolve(import.meta.dirname, '..');
  const bundle = await build({
    stdin: {
      resolveDir: root,
      contents: `
        import './apps/frontend/src/app.ts';
        import { z } from 'zod';
        const schema = z.object({ title: z.string() }).strict();
        globalThis.validationResult = [
          schema.safeParse({ title: 'Demo' }).success,
          schema.safeParse({ title: 42 }).success,
          schema.safeParse({ title: 'Demo', unexpected: true }).success,
        ];
      `,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    define: { 'import.meta.url': JSON.stringify('https://example.test/assets/app.js') },
    plugins: [
      {
        name: 'product-test-entry',
        setup(plugin) {
          plugin.onResolve({ filter: /^virtual:product-frontend$/ }, () => ({
            path: 'product',
            namespace: 'test',
          }));
          plugin.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
            contents: 'export function mountProduct() { return document.createElement("main"); }',
          }));
        },
      },
    ],
  });
  let probes = 0;
  const context = {
    HTMLElement: class {},
    customElements: { define() {} },
    Function: function () {
      probes++;
      throw new EvalError('CSP forbids dynamic code');
    },
  };
  runInNewContext(bundle.outputFiles[0].text, context, {
    codeGeneration: { strings: false, wasm: false },
  });
  assert.equal(probes, 0, 'Ni siquiera debe probar si el navegador permite eval');
  assert.deepEqual(Array.from(context.validationResult), [true, false, false]);
});
