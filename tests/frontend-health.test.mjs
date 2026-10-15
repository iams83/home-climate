import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
async function component(fetcher) {
  const source = (
    await readFile(new URL('../apps/frontend/src/app.ts', import.meta.url), 'utf8')
  ).replaceAll('import.meta.url', JSON.stringify('https://example.test/demo/assets/app.js'));
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  let App;
  runInNewContext(code, {
    exports: {},
    URL,
    AbortSignal,
    fetch: fetcher,
    customElements: {
      define(_name, value) {
        App = value;
      },
    },
    require(name) {
      if (name === 'lit')
        return { LitElement: class {}, unsafeCSS: (x) => x, html: (_strings, ...values) => values };
      if (name.endsWith('?raw')) return { default: '' };
      if (name === './external-template.js')
        return { externalTemplate: () => (bindings) => bindings };
      return require(name);
    },
  });
  return new App();
}

test('frontend: muestra recursos fallidos de un 503 aunque falle la carga de sesión, y permite reintentar', async () => {
  let failed = true;
  const calls = [];
  const app = await component(async (url) => {
    calls.push(url);
    if (url.endsWith('/health'))
      return Response.json(
        {
          ok: !failed,
          revision: 'fixture',
          resources: { secrets: 'OK', files: 'OK', database: failed ? 'ERROR' : 'OK', auth: 'OK' },
        },
        { status: failed ? 503 : 200 },
      );
    if (url.endsWith('/hello'))
      return Response.json({
        message: 'Hola',
        project: 'fixture',
        environment: 'main',
        destination: 'dinahosting',
        revision: 'fixture',
      });
    return Response.json({ error: { code: 'PROVIDER_UNAVAILABLE' } }, { status: 503 });
  });
  await app.load();
  let view = app.render();
  assert.equal(view.healthFailed, true);
  assert.equal(view.healthSummary, 'Hay recursos con errores.');
  assert.ok(JSON.stringify(view.healthItems).includes('Base de datos'));
  assert.ok(JSON.stringify(view.healthItems).includes('ERROR'));
  assert.ok(calls.includes('/demo/api/health'));
  failed = false;
  await app.loadHealth();
  view = app.render();
  assert.equal(view.healthFailed, false);
  assert.equal(view.healthSummary, 'Todos los recursos están disponibles.');
});

test('frontend: errores de red, JSON inválido o estado incoherente muestran fallo de comprobación sin reflejar valores', async () => {
  for (const fetcher of [
    async () => {
      throw new Error('fictional-private-value');
    },
    async () => Response.json({ message: 'fictional-private-value' }, { status: 503 }),
    async () =>
      Response.json({
        ok: true,
        revision: 'x',
        resources: { secrets: 'OK', files: 'OK', database: 'ERROR', auth: 'OK' },
      }),
  ]) {
    const app = await component(fetcher);
    await app.loadHealth();
    const view = app.render();
    assert.equal(view.healthFailed, true);
    assert.equal(view.healthChecking, false);
    assert.equal(view.healthSummary, 'No se pudo comprobar el estado de los recursos.');
    assert.ok(!JSON.stringify(view).includes('fictional-private'));
  }
});
