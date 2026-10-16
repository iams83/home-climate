import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

test('UI AWS: todos los planes permiten Saltar paso y conservan la distinción frente a la ejecución simulada', async () => {
  const source = await readFile(
    new URL('../utils/deploy-assistant/app.ts', import.meta.url),
    'utf8',
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  const app = { innerHTML: '' },
    listeners = {},
    timers = [],
    requests = [];
  const context = {
    branch: 'dev',
    environment: 'dev',
    busy: false,
    status: 'fixture',
    dirty: false,
    context: 'fixture-context',
    csrf: 'fixture-csrf',
  };
  const modal = {
    innerHTML: '',
    open: false,
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
  };
  const dependency = new Proxy(
    {
      localContext: () => context,
      dinahostingContext: () => context,
      deploymentContext: () => context,
      refreshDeployment: async () => {},
      hasUnsavedConfiguration: () => false,
      configurationClick: () => false,
      deploymentClick: () => false,
      vaultClick: () => false,
      localClick: () => false,
      dinahostingClick: () => false,
    },
    { get: (target, name) => target[name] || (() => '') },
  );
  const toast = { textContent: '', classList: { add() {}, remove() {} } };
  runInNewContext(outputText, {
    exports: {},
    require: () => dependency,
    document: {
      body: { dataset: {} },
      querySelector: (selector) =>
        selector === '#app'
          ? app
          : selector === '#modal'
            ? modal
            : selector === '#toast'
              ? toast
              : null,
      addEventListener: (name, fn) => {
        listeners[name] = fn;
      },
    },
    window: { addEventListener() {} },
    location: { hash: '#deployments' },
    setTimeout: (fn, delay) => {
      timers.push({ fn, delay });
      return timers.length;
    },
    clearTimeout() {},
    fetch: async (url, options) => {
      assert.equal(url, '/api/deployment/git-check');
      assert.equal(JSON.parse(options.body).context, context.context);
      requests.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ context: context.context, dirty: context.dirty }) };
    },
  });
  const click = (dataset) =>
    listeners.click({ target: { closest: () => ({ dataset, disabled: false }) } });
  await click({ destination: 'aws' });
  await click({ view: 'process' });
  for (const process of ['test', 'install', 'update']) {
    await click({ process });
    const ids = [
      ...new Set([...app.innerHTML.matchAll(/data-step="(\d+)"/g)].map((match) => match[1])),
    ];
    assert.ok(ids.length);
    for (const id of ids) {
      await click({ step: id });
      const skip = app.innerHTML.match(/<button[^>]*data-action="skip"[^>]*>/)[0];
      assert.ok(!skip.includes('disabled'));
      await click({ action: 'skip' });
    }
    assert.match(app.innerHTML, /Omitido por el usuario · simulación/);
    await click({ view: 'history' });
    assert.match(app.innerHTML, /Omitido · simulación/);
    await click({ view: 'process' });
  }
  await click({ step: '1' });
  await click({ action: 'run' });
  assert.match(app.innerHTML.match(/<button[^>]*data-action="skip"[^>]*>/)[0], /disabled/);
  await click({ action: 'skip' });
  timers.find((timer) => timer.delay === 850).fn();
  assert.match(app.innerHTML, /Completado · simulado/);
  await click({ action: 'reset' });
  assert.doesNotMatch(app.innerHTML, /Omitido por el usuario/);
  assert.equal(requests.length, 2, 'Instalar y actualizar comprueban Git limpio sin preguntar');
  context.dirty = true;
  context.context = 'dirty-context';
  await click({ process: 'install' });
  await click({ step: '0' });
  await click({ action: 'run' });
  assert.equal(modal.open, true);
  assert.match(modal.innerHTML, /podría no ser trazable/);
  assert.equal(requests.length, 2, 'El aviso detiene el plan antes de confirmar');
  await click({ close: '' });
  assert.equal(modal.open, false);
  assert.equal(requests.length, 2, 'Cancelar no ejecuta el paso');
  await click({ action: 'skip' });
  assert.equal(modal.open, true, 'Saltar también exige consentimiento');
  context.context = 'changed-after-dialog';
  await click({ action: 'confirm-git' });
  assert.match(toast.textContent, /Git cambió/);
  assert.equal(requests.length, 2, 'Una confirmación antigua no continúa');
  await click({ action: 'run' });
  await click({ action: 'confirm-git' });
  assert.deepEqual(requests.at(-1), { context: context.context, confirmation: 'confirmed' });
  await click({ view: 'history' });
  assert.match(app.innerHTML, /Git comprobado/);
});
