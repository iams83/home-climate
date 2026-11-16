import test from 'node:test';
import { createPlanRunner, isPlanRunning } from './plan-runner.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { createRequire } from 'node:module';
import { SecretVault, validateSecretValues } from '../utils/deploy-assistant/vault-model.mjs';
import { encryptSecrets, decryptSecrets } from '../apps/backend/dist/secrets.js';

const password = 'fixture-password-á-e\u0301-16-bytes';
const nextPassword = 'fixture-replacement-password-16';
let scrypt;
try {
  scrypt = createRequire(new URL('../utils/deploy-assistant/vault-model.mjs', import.meta.url))(
    'scrypt-js',
  ).scrypt;
} catch {
  /* optional tool dependencies */
}
const options = {
  skip: scrypt
    ? false
    : 'Instala las dependencias del asistente para verificar la compatibilidad del gestor',
};
const fixture = {
  'demo.signingKey': 'fixture-HMAC-value',
  'google.clientSecret': 'fixture-OAuth-value',
  'sftp.password': 'fixture-SFTP-value',
};

async function runtimeVaultUI(now = Date.now) {
  const source = await readFile(
    new URL('../utils/deploy-assistant/vault.ts', import.meta.url),
    'utf8',
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const environment = {
    context: {
      environment: 'dev',
      context: 'fixture-dev',
      csrf: 'fixture-csrf',
      configurationVersion: 7,
    },
    metadata: { provider: 'file', file: '/private/fixture.enc.json', configured: true },
    calls: [],
    failure: '',
    pending: null,
    vaults: [],
    active: false,
    handlers: {},
    fields: {},
    list: { innerHTML: '', scrollTop: 0 },
    exists: false,
    tokens: [],
    sealed: [],
  };
  class Vault {
    constructor() {
      environment.vaults.push(this);
    }
    unlocked = false;
    dirty = false;
    entries = { fixture: 'fixture-private-value' };
    lock() {
      this.unlocked = this.dirty = false;
    }
    value(name) {
      return this.entries[name] || 'fixture-private-value';
    }
    names(query = '') {
      return Object.keys(this.entries).filter((name) => name.includes(query));
    }
    put(name, value) {
      this.entries[name] = value;
      this.dirty = true;
    }
    remove(name) {
      delete this.entries[name];
      this.dirty = true;
    }
    async unlock() {
      this.unlocked = true;
    }
    async create() {
      this.entries = {};
      this.unlocked = this.dirty = true;
    }
  }
  const dialog = {
    innerHTML: '',
    open: false,
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
    querySelector: (selector) => environment.fields[selector] || null,
    addEventListener: () => {},
  };
  environment.dialog = dialog;
  const menu = {
    innerHTML: '',
    open: false,
    style: {},
    offsetWidth: 180,
    offsetHeight: 64,
    matches: () => menu.open,
    showPopover: () => (menu.open = true),
    hidePopover: () => (menu.open = false),
    querySelector: () => null,
    focus() {},
  };
  environment.menu = menu;
  const exports = {};
  runInNewContext(outputText, {
    exports,
    require: () => ({
      SecretVault: Vault,
      deploymentContext: () => environment.context,
      refreshDeployment: async () => {},
      setUnifiedSource: (source) => {
        environment.source = source;
      },
      unifiedSource: () => environment.source,
      sourceChanged: () => {},
      sealUnlockToken: async (...args) => {
        environment.sealed.push(args);
        return 'fixture-ui-private-token';
      },
      unifiedSecret: (name) => {
        if (!environment.source.unlocked()) throw new Error('Desbloquea el almacén unificado.');
        return environment.source.value(name);
      },
    }),
    Date: class extends Date {
      static now() {
        return now();
      }
    },
    document: {
      documentElement: { clientWidth: 800, clientHeight: 600 },
      querySelector: (selector) =>
        ({
          '.vault-list': environment.list,
          '#modal': dialog,
          '#vault-tree-menu': menu,
          '#vault-tree-menu:popover-open': menu.open ? menu : null,
        })[selector] ?? null,
      addEventListener: (name, callback) => (environment.handlers[name] ||= []).push(callback),
    },
    window: { addEventListener: () => {} },
    navigator: {
      clipboard: {
        writeText: async (value) => {
          environment.copied = value;
        },
      },
    },
    setInterval: () => {},
    fetch: async (url, options) => {
      environment.calls.push({ url, options });
      if (url === '/api/deployment/tokens') {
        const body = JSON.parse(options.body);
        if (body.action === 'create') {
          const record = {
            id: 'a'.repeat(64),
            publicKey: 'fixture-public-key',
            binding: 'fixture-binding',
            expiresAt: body.expiresAt,
          };
          environment.tokens.push(record);
          return { ok: true, json: async () => record };
        }
        if (body.action === 'revoke')
          environment.tokens = environment.tokens.filter((t) => t.id !== body.id);
        return { ok: true, json: async () => ({ tokens: environment.tokens }) };
      }
      if (url === '/api/configuration/secrets') {
        if (environment.pending) await environment.pending;
        return {
          ok: !environment.failure,
          json: async () =>
            environment.failure ? { error: environment.failure } : { ...environment.metadata },
        };
      }
      if (url.endsWith('/state')) return { ok: true, json: async () => ({ csrf: 'fixture-csrf' }) };
      return {
        ok: true,
        json: async () => ({
          path: environment.metadata.file,
          version: 'missing',
          reference: 'fixture',
          exists: environment.exists,
          encoded: environment.exists ? 'fixture-encrypted-envelope' : '',
        }),
      };
    },
  });
  exports.setupVault({
    redraw: () => {},
    icon: () => '',
    escape: (s) => s,
    active: () => environment.active,
  });
  return { ui: exports, environment };
}

test('UI Secretos: crea tokens con los cinco intervalos desde el envío, los copia y revoca sin enviar la contraseña', async () => {
  let now = Date.now();
  const { ui, environment: e } = await runtimeVaultUI(() => now);
  e.exists = true;
  await ui.openUnifiedVault();
  const click = (action, extra = {}) =>
    ui.vaultClick({ dataset: { vaultAction: action, ...extra } });
  const submit = async (mode) => {
    const form = {
      id: 'vault-form',
      dataset: { vaultScope: 'local:', vaultForm: mode },
      querySelectorAll: () => [],
      querySelector: (selector) => e.fields[selector],
    };
    for (const callback of e.handlers.submit) await callback({ target: form, preventDefault() {} });
  };
  assert.match(ui.renderVault(), /data-vault-action="create-token" disabled/);
  e.fields['#vault-password'] = { value: password };
  await submit('unlock');
  e.vaults[0].dirty = true;
  assert.match(ui.renderVault(), /data-vault-action="create-token" disabled/);
  e.vaults[0].dirty = false;
  await click('create-token');
  assert.match(e.dialog.innerHTML, /<select id="vault-token-duration" required>/);
  assert.doesNotMatch(e.dialog.innerHTML, /datetime-local|vault-token-expiry/);
  assert.deepEqual(
    [...e.dialog.innerHTML.matchAll(/<option value="(\d+)">([^<]+)<\/option>/g)].map(
      ([, value, label]) => [Number(value), label],
    ),
    [
      [1, '1 hora'],
      [4, '4 horas'],
      [8, '8 horas'],
      [72, '3 días'],
      [168, '7 días'],
    ],
  );
  e.fields['#vault-token'] = { value: '' };
  for (const value of ['', '0', '-1', '2', '1.5', '169', 'invalid']) {
    e.fields['#vault-token-duration'] = { value };
    const before = e.calls.length;
    await submit('create-token');
    assert.equal(e.calls.length, before);
    assert.equal(e.sealed.length, 0);
  }
  for (const hours of [1, 4, 8, 72, 168]) {
    await click('create-token');
    now += 60000;
    e.fields['#vault-token-duration'] = { value: String(hours) };
    await submit('create-token');
    const issued = JSON.parse(e.calls.at(-1).options.body);
    assert.equal(issued.action, 'create');
    assert.equal(Date.parse(issued.expiresAt), Math.floor(now / 1000) * 1000 + hours * 3600000);
    assert.equal(issued.reference, 'fixture');
  }
  assert.equal(e.sealed[0][2], password);
  assert.equal(e.fields['#vault-token'].value, 'fixture-ui-private-token');
  assert.match(e.dialog.innerHTML, /Token CLI creado|no se conserva/);
  await click('copy-token');
  assert.equal(e.copied, 'fixture-ui-private-token');
  assert.ok(
    e.calls.every(
      ({ options }) =>
        !options?.body?.includes(password) && !options?.body?.includes('fixture-ui-private-token'),
    ),
  );
  await click('tokens');
  assert.match(e.dialog.innerHTML, /Revocar/);
  await click('revoke-token', { tokenId: 'a'.repeat(64) });
  assert.match(e.dialog.innerHTML, /No hay tokens vigentes/);
});

test('UI Secretos: explica la pérdida de contraseña y solo crea desde cero después de borrar y recargar', async () => {
  const { ui, environment: e } = await runtimeVaultUI();
  e.exists = true;
  await ui.openUnifiedVault();
  const click = (action) => ui.vaultClick({ dataset: { vaultAction: action } });
  let html = ui.renderVault();
  assert.match(html, /borrar manualmente este fichero/);
  assert.match(html, /\/private\/fixture.enc.json/);
  assert.match(html, /Perderás todos sus secretos/);
  assert.doesNotMatch(html, /data-vault-action="new"/);
  await click('cancel');
  await click('new');
  assert.equal(e.dialog.open, false);
  await click('unlock');
  assert.match(e.dialog.innerHTML, /borrar manualmente este fichero/);
  await click('cancel');
  e.exists = false;
  await click('reload-local');
  html = ui.renderVault();
  assert.match(html, /contraseña nueva para empezar de cero/);
  assert.match(html, /data-vault-action="new"/);
  await click('new');
  assert.equal(e.dialog.open, true);
  assert.match(e.dialog.innerHTML, /Repite la contraseña/);
  e.fields['#vault-password'] = { value: password };
  e.fields['#vault-repeat'] = { value: password };
  const form = {
    id: 'vault-form',
    dataset: { vaultScope: 'local:', vaultForm: 'new' },
    querySelectorAll: () => [],
    querySelector: (selector) => e.fields[selector],
  };
  for (const callback of [...e.handlers.submit])
    await callback({ target: form, preventDefault() {} });
  assert.equal(e.source.unlocked(), true);
  assert.equal(e.source.dirty(), true);
  assert.deepEqual(e.vaults[0].entries, {});
  assert.match(ui.renderVault(), /Cambios sin guardar/);
  assert.ok(e.calls.every(({ options }) => !options?.body?.includes(password)));
});

test('UI Secretos: agrupa por puntos y filtra por el nombre completo, conservando los pliegues', async () => {
  const { ui, environment: e } = await runtimeVaultUI();
  await ui.openUnifiedVault();
  e.active = true;
  e.vaults[0].unlocked = true;
  e.vaults[0].entries = {
    standalone: 'fixture-standalone-value',
    service: 'fixture-prefix-value',
    'service.auth.clientSecret': 'fixture-auth-value',
    'service.auth.clientId': 'fixture-id-value',
    'service..token': 'fixture-empty-segment-value',
  };
  const html = ui.renderVault();
  assert.match(html, /data-vault-entry="standalone"[^>]*><span[^>]*>standalone<\/span>/);
  assert.match(html, /data-vault-entry="service"/);
  assert.match(html, /data-vault-branch="service" open>.*data-vault-branch="service\.auth" open>/);
  assert.match(
    html,
    /data-vault-entry="service\.auth\.clientSecret"[^>]*><span[^>]*>clientSecret<\/span>/,
  );
  assert.match(
    html,
    /data-vault-branch="service\." open>.*\(vacío\).*data-vault-entry="service\.\.token"/,
  );
  assert.doesNotMatch(html, /fixture-auth-value/);

  for (const callback of e.handlers.toggle)
    callback({ target: { dataset: { vaultBranch: 'service' }, isConnected: true, open: false } });
  await ui.vaultClick({ dataset: { vaultEntry: 'standalone' } });
  assert.match(ui.renderVault(), /data-vault-branch="service"\s*>/);

  const search = (value) => {
    for (const callback of e.handlers.input) callback({ target: { id: 'vault-search', value } });
    return e.list.innerHTML;
  };
  const match = search('AUTH.CLIENTSECRET');
  assert.match(
    match,
    /data-vault-branch="service" open>.*data-vault-entry="service\.auth\.clientSecret"/,
  );
  assert.doesNotMatch(match, /standalone|clientId/);
  assert.match(search('inexistente'), /No hay entradas que mostrar/);
  assert.match(search(''), /data-vault-branch="service"\s*>/);

  await ui.vaultClick({ dataset: { vaultEntry: 'service.auth.clientSecret' } });
  assert.match(ui.renderVault(), /<h2>service\.auth\.clientSecret<\/h2>/);
});

test('UI Secretos: el menú pliega carpetas y confirma el borrado de las claves indicadas', async () => {
  const { ui, environment: e } = await runtimeVaultUI();
  e.metadata.references = [{ name: 'service.pending', usages: [] }];
  await ui.openUnifiedVault();
  e.active = true;
  const vault = e.vaults[0];
  vault.unlocked = true;
  vault.entries = {
    service: 'fixture-prefix-value',
    'service.auth.key': 'fixture-auth-value',
    'service.other': 'fixture-other-value',
    'serviceable.key': 'fixture-other-prefix-value',
    standalone: 'fixture-standalone-value',
  };
  const branch = { dataset: { vaultBranch: 'service' }, open: true };
  const openMenu = (target, keyboard = false) => {
    const row = {
      dataset: target.dataset,
      parentElement: target,
      matches: () => target === branch,
      isConnected: true,
      focus() {},
      getBoundingClientRect: () => ({ left: 20, bottom: 40 }),
    };
    let prevented = false;
    const event = {
      target: { closest: () => row },
      preventDefault: () => (prevented = true),
      ...(keyboard ? { shiftKey: true, key: 'F10' } : { clientX: 795, clientY: 595 }),
    };
    for (const callback of e.handlers[keyboard ? 'keydown' : 'contextmenu']) callback(event);
    assert.equal(prevented, true);
    assert.equal(e.menu.open, true);
  };
  const choose = (treeAction) =>
    e.menu.onclick({
      target: { closest: () => ({ dataset: { treeAction }, disabled: false }) },
      stopPropagation() {},
    });
  const confirm = async () => {
    const form = {
      id: 'vault-form',
      dataset: { vaultScope: 'local:', vaultForm: 'delete' },
      querySelectorAll: () => [],
    };
    for (const callback of e.handlers.submit) await callback({ target: form, preventDefault() {} });
  };

  openMenu(branch);
  assert.match(e.menu.innerHTML, /Plegar carpeta/);
  assert.deepEqual(e.menu.style, { left: '616px', top: '532px' });
  choose('toggle');
  assert.equal(branch.open, false);
  openMenu(branch, true);
  assert.match(e.menu.innerHTML, /Desplegar carpeta/);
  choose('toggle');
  assert.equal(branch.open, true);

  for (const callback of e.handlers.input)
    callback({ target: { id: 'vault-search', value: 'auth.key' } });
  assert.doesNotMatch(e.list.innerHTML, /service\.other/);
  openMenu(branch);
  choose('delete');
  assert.match(
    e.dialog.innerHTML,
    /<code>service\.auth\.key<\/code>.*<code>service\.other<\/code>/,
  );
  assert.doesNotMatch(
    e.dialog.innerHTML,
    /<code>service<\/code>|serviceable|service\.pending|fixture-auth-value/,
  );
  await ui.vaultClick({ dataset: { vaultAction: 'cancel' } });
  assert.equal(vault.names().length, 5);
  assert.equal(vault.dirty, false);

  openMenu(branch);
  choose('delete');
  await confirm();
  assert.deepEqual(vault.names(), ['service', 'serviceable.key', 'standalone']);
  assert.equal(vault.dirty, true);
  for (const callback of e.handlers.input) callback({ target: { id: 'vault-search', value: '' } });
  assert.match(e.list.innerHTML, /data-vault-entry="service\.pending".*No introducido todavía/);
  openMenu({ dataset: { vaultEntry: 'service.pending' } });
  assert.match(e.menu.innerHTML, /data-tree-action="delete" disabled/);

  await ui.vaultClick({ dataset: { vaultEntry: 'standalone' } });
  openMenu({ dataset: { vaultEntry: 'service' } });
  assert.doesNotMatch(e.menu.innerHTML, /data-tree-action="toggle"/);
  choose('delete');
  assert.match(e.dialog.innerHTML, /<strong>service<\/strong>/);
  await confirm();
  assert.deepEqual(vault.names(), ['serviceable.key', 'standalone']);
  assert.match(ui.renderVault(), /<h2>standalone<\/h2>/);
});

test('UI Secretos: enumera pendientes, conserva sus nombres y permite introducir un valor sin crear entradas vacías', async () => {
  const { ui, environment: e } = await runtimeVaultUI();
  e.metadata.references = [
    { name: 'fixture', usages: [{ destination: 'local', environment: 'dev' }] },
    { name: 'main.oauth', usages: [{ destination: 'dinahosting', environment: 'main' }] },
    {
      name: 'local.oauth',
      usages: [
        { destination: 'local', environment: 'dev' },
        { destination: 'local', environment: 'main' },
      ],
    },
  ];
  await ui.openUnifiedVault();
  e.vaults[0].unlocked = true;
  const click = (action) => ui.vaultClick({ dataset: { vaultAction: action } });
  const select = (name) => ui.vaultClick({ dataset: { vaultEntry: name } });
  let html = ui.renderVault();
  assert.match(html, /2 sin introducir/);
  assert.match(
    html,
    /data-vault-entry="local\.oauth"[^>]*><span[^>]*>oauth<small>No introducido todavía/,
  );
  assert.deepEqual(e.source.names(), ['fixture']);
  await select('local.oauth');
  assert.match(ui.renderVault(), /Solicitado por Local · dev, Local · main/);
  await click('create-required');
  assert.match(e.dialog.innerHTML, /<code>local.oauth<\/code>/);
  assert.doesNotMatch(e.dialog.innerHTML, /id="vault-name"/);
  await click('cancel');
  assert.deepEqual(e.source.names(), ['fixture']);
  await click('create-required');
  e.fields['#vault-value'] = { value: 'fixture-new-private-value' };
  const form = {
    id: 'vault-form',
    dataset: { vaultScope: 'local:', vaultForm: 'create-required' },
    querySelectorAll: () => [],
    querySelector: (selector) => e.fields[selector],
  };
  for (const callback of [...e.handlers.submit])
    await callback({ target: form, preventDefault() {} });
  assert.equal(e.source.value('local.oauth'), 'fixture-new-private-value');
  html = ui.renderVault();
  assert.match(html, /1 sin introducir/);
  assert.doesNotMatch(
    html,
    /data-vault-entry="local\.oauth"[^>]*><span[^>]*>oauth<small>|fixture-new-private-value/,
  );
  assert.match(html, /Cambios sin guardar/);
  e.metadata.references.push({
    name: 'new.reference',
    usages: [{ destination: 'aws', environment: 'main' }],
  });
  const previousNames = e.source.names();
  const previousFileReads = e.calls.filter(({ url }) => url === '/api/local/secrets').length;
  await click('refresh-references');
  assert.deepEqual(e.source.names(), previousNames);
  assert.equal(e.source.dirty(), true);
  assert.match(
    ui.renderVault(),
    /data-vault-entry="new\.reference"[^>]*><span[^>]*>reference<small>No introducido todavía/,
  );
  assert.equal(e.calls.filter(({ url }) => url === '/api/local/secrets').length, previousFileReads);
  assert.ok(e.calls.every(({ options }) => !options?.body?.includes('fixture-new-private-value')));
  e.active = true;
  for (const callback of [...e.handlers.change])
    callback({
      target: {
        id: 'vault-file',
        files: [{ name: 'extra.json', size: 2, text: async () => '{}' }],
      },
    });
  await new Promise((done) => setImmediate(done));
  e.vaults[1].unlocked = true;
  assert.doesNotMatch(ui.renderVault(), /No introducido todavía|new.reference|local.oauth/);
});

test('UI Secretos: marca entradas por destino sin referencias en las configuraciones guardadas', async () => {
  const { ui, environment: e } = await runtimeVaultUI();
  e.metadata.references = [
    { name: 'local.dev.shared', usages: [{ destination: 'aws', environment: 'main' }] },
    { name: 'aws.main.missing', usages: [{ destination: 'aws', environment: 'main' }] },
  ];
  await ui.openUnifiedVault();
  const unused = ['aws.dev.old', 'dinahosting.dev.old', 'local.main.old'];
  const unmarked = ['global.demo.signingKey', 'locality.old', 'local.dev.shared'];
  e.vaults[0].unlocked = true;
  for (const name of [...unused, ...unmarked]) e.vaults[0].put(name, 'fictional');
  const label = 'No necesaria para el despliegue';
  const row = (html, name) => html.split(`data-vault-entry="${name}"`)[1].split('</button>')[0];
  const html = ui.renderVault();
  for (const name of unused) assert.ok(row(html, name).includes(label), name);
  for (const name of unmarked) assert.ok(!row(html, name).includes(label), name);
  assert.match(row(html, 'aws.main.missing'), /No introducido todavía/);
  await ui.vaultClick({ dataset: { vaultEntry: unused[0] } });
  assert.ok(ui.renderVault().includes(`<span class="badge">${label}</span>`));

  const refresh = () => ui.vaultClick({ dataset: { vaultAction: 'refresh-references' } });
  e.metadata.references.push({
    name: unused[0],
    usages: [{ destination: 'aws', environment: 'dev' }],
  });
  await refresh();
  assert.ok(!row(ui.renderVault(), unused[0]).includes(label));
  assert.ok(!ui.renderVault().includes(`<span class="badge">${label}</span>`));
  e.metadata.referenceWarnings = ['Dinahosting · dev: falta consultar una capa.'];
  await refresh();
  assert.ok(!ui.renderVault().includes(label));
  assert.match(ui.renderVault(), /Dinahosting · dev: falta consultar una capa/);
});

test('explorador: mantiene sesiones independientes, confirma conflictos y conserva cambios al cancelar el cierre', async () => {
  const { ui, environment: e } = await runtimeVaultUI();
  e.active = true;
  await ui.openUnifiedVault();
  e.vaults[0].unlocked = true;
  const click = (action) => ui.vaultClick({ dataset: { vaultAction: action } });
  const select = (id) => ui.vaultClick({ dataset: { vaultDocument: id } });
  const submit = async (mode, scope = 'general:file-1') => {
    const form = {
      id: 'vault-form',
      dataset: { vaultScope: scope, vaultForm: mode },
      querySelectorAll: () => [],
      querySelector: (selector) => e.fields[selector],
    };
    for (const callback of [...e.handlers.submit])
      await callback({ target: form, preventDefault() {} });
  };
  const file = { name: 'fixture-extra.json', size: 2, text: async () => '{}' };
  for (const callback of [...e.handlers.change])
    callback({ target: { id: 'vault-file', files: [file] } });
  await new Promise((done) => setImmediate(done));
  assert.equal(e.vaults.length, 2);
  e.fields['#vault-password'] = { value: password };
  await submit('unlock');
  e.vaults[1].entries.fixture = 'fixture-additional-value';
  e.vaults[1].entries['extra.service.key'] = 'fixture-extra-value';
  assert.equal(ui.vaultContext().unlocked, true);
  assert.match(
    ui.renderVault(),
    /data-vault-branch="extra" open>.*data-vault-entry="extra\.service\.key"/,
  );
  assert.ok(
    ui.renderVaultSidebar().indexOf('Almacén unificado') <
      ui.renderVaultSidebar().indexOf('fixture-extra.json'),
  );
  assert.equal(e.source.value('fixture'), 'fixture-private-value');
  await click('copy-all');
  assert.match(e.dialog.innerHTML, /Revisar conflictos/);
  assert.equal(e.vaults[0].value('fixture'), 'fixture-private-value');
  await click('cancel');
  await click('copy-all');
  await submit('copy');
  assert.equal(e.vaults[0].value('fixture'), 'fixture-additional-value');
  assert.equal(e.vaults[0].dirty, true);
  e.vaults[1].dirty = true;
  const closing = click('close');
  await new Promise((done) => setImmediate(done));
  assert.match(e.dialog.innerHTML, /Cambios sin guardar/);
  await click('cancel');
  await closing;
  assert.equal(ui.vaultContext().dirty, true);
  await select('unified');
  assert.equal(ui.vaultContext().dirty, true);
  assert.equal(ui.vaultContext().unlocked, true);
  await select('file-1');
  e.vaults[1].dirty = false;
  await click('close');
  assert.doesNotMatch(ui.renderVaultSidebar(), /fixture-extra.json/);
  assert.equal(ui.vaultContext().unlocked, true);
});

test('UI Secretos: abre el almacén central local y rechaza metadatos de otro proveedor', async () => {
  const { ui, environment } = await runtimeVaultUI();
  const open = ui.openUnifiedVault;
  const render = ui.renderVault;
  await open();
  assert.match(render(), /El fichero configurado aún no existe/);
  assert.match(render(), /Crear fichero/);
  const metadataCall = environment.calls[0];
  assert.equal(JSON.parse(metadataCall.options.body).destination, 'local');
  assert.equal(metadataCall.options.headers['X-CSRF-Token'], 'fixture-csrf');
  assert.ok(environment.calls.some(({ url }) => url === '/api/local/secrets'));
  environment.calls = [];
  environment.metadata = { provider: 'aws-secrets-manager', secretId: 'fixture-aws-secret' };
  await open();
  assert.match(render(), /El almacén unificado local no está disponible/);
  assert.doesNotMatch(render(), /fixture-aws-secret|AWS Secrets Manager/);
  assert.deepEqual(
    environment.calls.map(({ url }) => url),
    ['/api/configuration/secrets'],
  );
  environment.metadata = {
    provider: 'file',
    file: '/private/changed.enc.json',
    configured: true,
  };
  await open();
  assert.match(render(), /changed.enc.json/);
  assert.doesNotMatch(render(), /AWS Secrets Manager/);
});

test('UI Secretos: metadatos incompletos o fallidos no abren ficheros', async () => {
  const { ui, environment } = await runtimeVaultUI();
  environment.metadata.configured = false;
  await ui.openUnifiedVault();
  assert.match(ui.renderVault(), /El almacén unificado local no está disponible/);
  assert.equal(environment.calls.length, 1);
  environment.failure = 'No se pudieron consultar las referencias';
  await ui.openUnifiedVault();
  assert.match(ui.renderVault(), /No se pudieron consultar las referencias/);
  assert.equal(environment.calls.length, 2);
});

test('UI Dinahosting: Configuración muestra el editor del runtime', async () => {
  const source = await readFile(
    new URL('../utils/deploy-assistant/dinahosting.ts', import.meta.url),
    'utf8',
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports,
    require: () => ({
      renderRuntimeConfiguration: () => 'fixture configuration editor',
      renderDeploymentConfiguration: () => '',
      createPlanRunner,
      isPlanRunning,
      deploymentError: () => '',
      setupTerminal: () => {},
    }),
    document: { querySelector: () => null },
    fetch: async () => ({
      ok: true,
      json: async () => ({
        checkout: { branch: 'dev' },
        targets: [],
        steps: [],
        history: [],
        job: null,
      }),
    }),
    setTimeout: () => {},
    clearTimeout: () => {},
  });
  exports.setupDinahosting({
    redraw: () => {},
    active: () => true,
    icon: () => '',
    escape: (s) => s,
    changeView: () => {},
  });
  await exports.refreshDinahosting();
  assert.match(exports.renderDinahosting('config'), /fixture configuration editor/);
});

test('UI Secretos: descarta una consulta anterior al cambiar de entorno', async () => {
  const { ui, environment } = await runtimeVaultUI();
  let release;
  environment.pending = new Promise((done) => {
    release = done;
  });
  const loading = ui.openUnifiedVault();
  await new Promise((done) => setImmediate(done));
  environment.context = { ...environment.context, environment: 'main', context: 'fixture-main' };
  release();
  await loading;
  assert.doesNotMatch(ui.renderVault(), /fixture.enc.json|Crear fichero/);
  assert.equal(environment.calls.length, 1);
});

test('fuente unificada: exige desbloqueo y conserva la fuente al cambiar de contexto', async () => {
  const { ui, environment } = await runtimeVaultUI();
  await ui.openUnifiedVault();
  const source = await readFile(
    new URL('../utils/deploy-assistant/secret-source.ts', import.meta.url),
    'utf8',
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  const shared = {};
  runInNewContext(outputText, { exports: shared });
  shared.setUnifiedSource(environment.source);
  assert.throws(() => shared.unifiedSecret('fixture'), /Desbloquea/);
  environment.vaults[0].unlocked = true;
  assert.equal(shared.unifiedSecret('fixture'), 'fixture-private-value');
  environment.context = { ...environment.context, environment: 'main', context: 'fixture-main' };
  assert.equal(shared.unifiedSecret('fixture'), 'fixture-private-value');
  environment.vaults[0].unlocked = false;
  assert.throws(() => shared.unifiedSecret('fixture'), /Desbloquea/);
});

test(
  'gestor: abre sobres de la CLI y exporta sobres que lee el backend, sin normalizar contraseñas',
  options,
  async () => {
    const vault = new SecretVault(scrypt);
    await vault.unlock(encryptSecrets(fixture, password), password);
    assert.equal(vault.unlocked, true);
    assert.equal(vault.dirty, false);
    assert.deepEqual(vault.names(), Object.keys(fixture).sort());
    assert.equal(vault.value('google.clientSecret'), fixture['google.clientSecret']);
    vault.put('local.path', 'C:\\fixture\\folder');
    const first = await vault.exportEncrypted(),
      second = await vault.exportEncrypted();
    assert.deepEqual(decryptSecrets(first.encoded, password), {
      ...fixture,
      'local.path': 'C:\\fixture\\folder',
    });
    assert.notEqual(JSON.parse(first.encoded).iv, JSON.parse(second.encoded).iv);
    assert.ok(!first.encoded.includes('fixture-HMAC-value'));
    vault.markSaved(first.revision);
    assert.equal(vault.dirty, false);
  },
);

test(
  'gestor: contraseña incorrecta, fichero manipulado y formatos desconocidos no revelan datos',
  options,
  async () => {
    const vault = new SecretVault(scrypt);
    const encoded = encryptSecrets(fixture, password);
    const changed = JSON.parse(encoded);
    changed.tag = Buffer.alloc(16).toString('base64');
    for (const [file, key] of [
      [encoded, nextPassword],
      [JSON.stringify(changed), password],
      ['{}', password],
      [JSON.stringify(fixture), password],
      [encoded.replace('aes-256-gcm', 'aes-128-cbc'), password],
    ]) {
      await assert.rejects(vault.unlock(file, key), (error) => {
        assert.match(error.message, /No se pudo abrir/);
        assert.ok(!error.message.includes('fixture-HMAC-value'));
        return true;
      });
      assert.equal(vault.unlocked, false);
    }
  },
);

test(
  'gestor: crear, editar, renombrar, filtrar y borrar; claves especiales sin contaminación de prototipo',
  options,
  async () => {
    const vault = new SecretVault(scrypt);
    await vault.create(password);
    assert.equal(vault.dirty, true);
    vault.put('servicio.old', '<script>fixture</script>\nsegunda línea');
    vault.put('servicio.new', 'fixture-renamed', 'servicio.old');
    assert.deepEqual(vault.names('NEW'), ['servicio.new']);
    assert.throws(() => vault.put('servicio.new', 'fixture-duplicate'), /Ya existe/);
    assert.throws(() => vault.put('nombre invalido', 'fixture-value'), /nombre/);
    assert.throws(() => vault.put('vacío', ''), /nombre/);
    assert.throws(() => vault.put('empty', ''), /no vacío/);
    assert.throws(() => vault.put('__proto__', 'fixture-proto'), /reservado/);
    vault.put('constructor', 'fixture-constructor');
    const result = decryptSecrets((await vault.exportEncrypted()).encoded, password);
    assert.equal(Object.hasOwn(result, '__proto__'), false);
    assert.equal(result.constructor, 'fixture-constructor');
    assert.equal({}.polluted, undefined);
    vault.remove('servicio.new');
    assert.throws(() => vault.value('servicio.new'), /no encontrada/);
  },
);

test(
  'gestor: cambiar contraseña, guardar revisión exacta y bloquear descarta acceso al texto',
  options,
  async () => {
    const vault = new SecretVault(scrypt);
    await vault.unlock(encryptSecrets(fixture, password), password);
    await vault.rekey(nextPassword);
    assert.equal(vault.dirty, true);
    const result = await vault.exportEncrypted();
    assert.throws(() => decryptSecrets(result.encoded, password), /No se pudo descifrar/);
    assert.deepEqual(decryptSecrets(result.encoded, nextPassword), fixture);
    vault.put('later.change', 'fixture-later');
    vault.markSaved(result.revision);
    assert.equal(vault.dirty, true);
    vault.lock();
    assert.equal(vault.unlocked, false);
    assert.equal(vault.dirty, false);
    assert.throws(() => vault.names(), /Desbloquea/);
    assert.throws(() => vault.value('demo.signingKey'), /Desbloquea/);
    await assert.rejects(vault.exportEncrypted(), /Desbloquea/);
  },
);

test(
  'gestor: límites de contenido y claves; rechaza arrays y valores que no sean texto',
  options,
  async () => {
    assert.throws(() => validateSecretValues([]), /diccionario/);
    assert.throws(() => validateSecretValues({ key: { nested: 'fixture' } }), /texto/);
    assert.throws(() => validateSecretValues({ key: 'x'.repeat(65536) }), /64 KiB/);
    assert.throws(() => validateSecretValues({ ['x'.repeat(257)]: 'fixture' }), /nombre/);
    const vault = new SecretVault(scrypt);
    await assert.rejects(vault.create('short'), /16 y 1024/);
    await assert.rejects(vault.create('x'.repeat(1025)), /16 y 1024/);
    await assert.rejects(vault.unlock('x'.repeat(131073), password), /No se pudo abrir/);
  },
);
