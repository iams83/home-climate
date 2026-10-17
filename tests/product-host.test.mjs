import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { PlatformClient } from '../packages/extension-api/dist/frontend.js';
test('host: monta una vez tras cargar sesión y reemplaza el árbol al salir', async () => {
  const source = (
    await readFile(new URL('../apps/frontend/src/app.ts', import.meta.url), 'utf8')
  ).replaceAll('import.meta.url', JSON.stringify('https://example.test/demo/assets/app.js'));
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  let Host;
  const contexts = [];
  const fetcher = async (path) =>
    path.endsWith('/config')
      ? Response.json({ project: 'project', basePath: '/demo', product: { title: 'Producto' } })
      : path.endsWith('/auth/session')
        ? Response.json({
            authenticated: true,
            identity: { issuer: 'https://example.test', subject: 'alice' },
            csrfToken: 'fixture-csrf',
          })
        : Response.json({ ok: true });
  const document = { title: '' };
  runInNewContext(code, {
    exports: {},
    URL,
    document,
    fetch: fetcher,
    HTMLElement: class {
      isConnected = true;
      replaceChildren() {}
    },
    customElements: {
      define(_tag, constructor) {
        Host = constructor;
      },
    },
    require(name) {
      if (name === './browser-runtime.js') return {};
      if (name === 'virtual:product-frontend')
        return {
          mountProduct: (context) => {
            contexts.push(context);
            return {};
          },
        };
      if (name === '@web-template-project/extension-api/frontend')
        return {
          PlatformClient: class extends PlatformClient {
            constructor(api) {
              super(api, fetcher);
            }
          },
        };
      throw new Error(name);
    },
  });
  const host = new Host();
  await host.connectedCallback();
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].client.state.identity.subject, 'alice');
  assert.equal(document.title, 'Producto');
  await contexts[0].client.logout();
  assert.equal(contexts.length, 2);
  assert.equal(contexts[1].client.state.authenticated, false);
  host.disconnectedCallback();
});
