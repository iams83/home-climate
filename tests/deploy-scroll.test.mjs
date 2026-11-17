import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { createPlanRunner, isPlanRunning } from './plan-runner.mjs';

const source = await readFile(new URL('../utils/deploy-assistant/app.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
});

function fixture(section = 'deployments', enabledDestinations) {
  const listeners = {};
  const callbacks = {};
  const panels = new Map();
  let html = '';
  let mounted = false;
  const context = { branch: 'dev', environment: 'dev', status: 'fixture', enabledDestinations };
  const app = {
    get innerHTML() {
      return html;
    },
    set innerHTML(value) {
      html = value;
      mounted = section === 'secrets';
      // Replacing innerHTML creates fresh scroll containers, initially at zero.
      for (const selector of ['.editor', '.sidebar', '.vault-list']) {
        let top = 0;
        let left = 0;
        panels.set(selector, {
          get scrollTop() {
            return top;
          },
          set scrollTop(value) {
            // The configuration/terminal must be mounted before restoration.
            top = mounted ? Math.min(value, 1200) : 0;
          },
          get scrollLeft() {
            return left;
          },
          set scrollLeft(value) {
            left = value;
          },
        });
      }
    },
  };
  const dependency = new Proxy(
    {
      createPlanRunner,
      isPlanRunning,
      setupLocal: (options) => (callbacks.local = options.redraw),
      setupDinahosting: (options) => (callbacks.dinahosting = options.redraw),
      setupVault: (options) => (callbacks.vault = options.redraw),
      localContext: () => context,
      dinahostingContext: () => context,
      deploymentContext: () => context,
      vaultContext: () => context,
      renderLocal: (view) => `Local/${view}`,
      renderDinahosting: (view) => `Dinahosting/${view}`,
      mountConfiguration: () => (mounted = true),
    },
    { get: (target, name) => target[name] || (() => '') },
  );
  runInNewContext(outputText, {
    exports: {},
    require: () => dependency,
    document: {
      body: { dataset: {} },
      querySelector: (selector) =>
        selector === '#app'
          ? app
          : selector === '#modal'
            ? { addEventListener() {} }
            : panels.get(selector) || null,
      addEventListener: (name, fn) => (listeners[name] = fn),
    },
    window: { addEventListener() {} },
    location: { hash: `#${section}` },
  });
  return {
    app,
    panels,
    callbacks,
    click: (dataset) =>
      listeners.click({ target: { closest: () => ({ dataset, disabled: false }) } }),
  };
}

test('UI: filtra destinos y muestra un estado vacío cuando todos están deshabilitados', () => {
  const { app } = fixture('deployments', ['dinahosting']);
  assert.match(app.innerHTML, /Dinahosting\/config/);
  assert.doesNotMatch(app.innerHTML, /data-destination="(?:local|aws)"/);
  const empty = fixture('deployments', []).app.innerHTML;
  assert.match(empty, /No hay destinos de despliegue habilitados/);
  assert.doesNotMatch(empty, /data-destination=/);
  assert.match(empty, /data-action="secrets-manager"/);
});

test('UI: abre vistas por destino y conserva el scroll durante las actualizaciones', async () => {
  const { app, panels, callbacks, click } = fixture();
  const groups = [...app.innerHTML.matchAll(/<li class="destination-group"><h2.*?<\/ul><\/li>/g)];
  assert.equal(groups.length, 3);
  for (const [index, destination] of ['local', 'dinahosting', 'aws'].entries()) {
    assert.deepEqual(
      [...groups[index][0].matchAll(/data-destination="([^"]+)" data-view="([^"]+)"/g)].map(
        ([, target, view]) => [target, view],
      ),
      ['config', 'process', 'history'].map((view) => [destination, view]),
    );
  }
  for (const [destination, name] of [
    ['local', 'Local'],
    ['dinahosting', 'Dinahosting'],
  ]) {
    await click({ destination, view: 'process' });
    assert.ok(app.innerHTML.includes(`<div class="editor">${name}/process</div>`));
    assert.ok(
      app.innerHTML.includes(
        `data-destination="${destination}" data-view="process" aria-current="page"`,
      ),
    );
    assert.equal((app.innerHTML.match(/data-view="[^"]+" aria-current="page"/g) || []).length, 1);
    const editor = panels.get('.editor');
    editor.scrollTop = 640;
    editor.scrollLeft = 48;
    panels.get('.sidebar').scrollTop = 120;
    for (let update = 0; update < 3; update++) {
      callbacks[destination]();
      assert.notEqual(panels.get('.editor'), editor, 'Se ha reconstruido el DOM');
      assert.equal(panels.get('.editor').scrollTop, 640);
      assert.equal(panels.get('.editor').scrollLeft, 48);
      assert.equal(panels.get('.sidebar').scrollTop, 120);
    }
    await click({ destination, view: 'history' });
    assert.ok(app.innerHTML.includes(`<div class="editor">${name}/history</div>`));
    assert.equal(panels.get('.editor').scrollTop, 0, 'Una vista nueva empieza arriba');
  }
});

test('UI: Secretos conserva el scroll del editor, la lista y la barra lateral', () => {
  const { panels, callbacks } = fixture('secrets');
  panels.get('.editor').scrollTop = 450;
  panels.get('.sidebar').scrollTop = 100;
  panels.get('.vault-list').scrollTop = 320;
  callbacks.vault();
  assert.equal(panels.get('.editor').scrollTop, 450);
  assert.equal(panels.get('.sidebar').scrollTop, 100);
  assert.equal(panels.get('.vault-list').scrollTop, 320);
});
