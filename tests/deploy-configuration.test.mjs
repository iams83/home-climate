import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { stringify, parse } from 'yaml';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntimeConfiguration } from '../utils/deploy-assistant/runtime-configuration.mjs';
import {
  readYamlFile,
  saveYamlFile,
  readRemoteYaml,
  saveRemoteYaml,
} from '../utils/deploy-assistant/yaml-files.mjs';
import { createAssistantServer } from '../utils/deploy-assistant/server.mjs';
import {
  localProfileEnvironment,
  validateProfile,
  profileFieldsForDestination,
} from '../utils/deploy-assistant/deployment-runtime.mjs';
import { createDinahostingController } from '../utils/deploy-assistant/dinahosting-runtime.mjs';
import { encryptSecrets } from '../apps/backend/dist/secrets.js';
import { writeConfiguration } from './config-fixture.mjs';
const state = { environment: 'dev', branch: 'dev', context: 'fixture-context' };

test('Local/Dinahosting: catálogo retirado del perfil, capas y entorno de procesos; AWS lo conserva', async (t) => {
  const root = await fixture(t);
  let remoteReads = 0;
  const editor = createRuntimeConfiguration({
    root,
    remote: {
      configurationFiles: async () => {
        remoteReads++;
        throw Error('No leer catálogo remoto');
      },
    },
  });
  for (const destination of ['local', 'dinahosting']) {
    assert.ok(!profileFieldsForDestination(destination).includes('config.resourcesfile'));
    assert.throws(
      () => validateProfile({ destination, 'config.resourcesfile': '/never-read-catalog.yaml' }),
      /no pertenece/,
    );
    // An obsolete selection must not cause any local or SFTP read, even if its path is invalid.
    editor.setProfile(destination, 'dev', {
      'config.resourcesfile': '/never-read-secrets.enc.json',
    });
    const loaded = await editor.load(destination, state);
    assert.ok(!loaded.files.some((file) => file.id === 'catalog'));
    assert.equal((await editor.effective(destination, state)).valid, true);
  }
  assert.equal(remoteReads, 0);
  assert.deepEqual(
    localProfileEnvironment({ 'config.resourcesfile': '/never-read-catalog.yaml' }, root),
    {},
  );
  assert.ok(profileFieldsForDestination('aws').includes('config.resourcesfile'));
  assert.deepEqual(
    validateProfile({ destination: 'aws', 'config.resourcesfile': '/catalog.yaml' }),
    { 'config.resourcesfile': '/catalog.yaml' },
  );
  const assistant = createAssistantServer({
    root,
    controller: { activity: () => ({}), close: async () => {} },
    remoteController: { activity: () => ({}), close: async () => {} },
    gitManager: { state: async () => state, check: async () => state, idle() {} },
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const { csrf } = await (await fetch(origin + '/api/deployment/state')).json();
  for (const destination of ['local', 'dinahosting']) {
    const rejected = await fetch(origin + '/api/deployment/profile', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({
        destination,
        context: state.context,
        'config.resourcesfile': '/never-read-catalog.yaml',
      }),
    });
    assert.equal(rejected.status, 400);
  }
});

test('API exportación: prepara subconjunto en servidor desde almacén caliente y rechaza cambios o sobrescrituras', async (t) => {
  const root = await fixture(t);
  const mountFile = resolve(root, 'config/deployments/dev/dinahosting.yaml');
  const mount = parse(await readFile(mountFile, 'utf8'));
  mount.infrastructure = {
    provider: 'sftp_copy',
    sftp: {
      url: 'sftp://${secret.publish.user}@example.invalid/app/dev',
      password: '${secret.publish.password}',
      fingerprint: '${secret.publish.fingerprint}',
    },
  };
  await writeFile(mountFile, stringify(mount));
  const runtimeDestination = resolve(root, 'config/destinations/dinahosting.yaml');
  const runtimeSettings = parse(await readFile(runtimeDestination, 'utf8'));
  runtimeSettings.services.files.directory =
    '.local/releases/${deployment.id}/${config.runtime.mode}';
  await writeFile(runtimeDestination, stringify(runtimeSettings));
  const masterPassword = 'fixture-export-master-password-16';
  await mkdir(resolve(root, '.local/local'), { recursive: true });
  await writeFile(
    resolve(root, '.local/local/secrets.enc.json'),
    encryptSecrets(
      {
        'publish.user': 'fixture-user',
        'publish.password': 'fixture-password',
        'publish.fingerprint': 'SHA256:' + 'a'.repeat(43),
        'global.demo.signingKey': 'fixture-private-runtime',
        'google.clientSecret': 'fixture-google-secret',
        'mysql.connection': 'mysql://u:p@127.0.0.1/db',
      },
      masterPassword,
    ),
  );
  const staged = [];
  const assistant = createAssistantServer({
    root,
    controller: { activity: () => ({}), close: async () => {} },
    remoteController: {
      activity: () => ({}),
      close: async () => {},
      configure() {},
      stageRuntime: (body) => staged.push(body),
    },
    gitManager: { state: async () => state, check: async () => state, idle() {} },
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const { csrf } = await (await fetch(origin + '/api/deployment/state')).json();
  const post = (path, body = {}, token = csrf) =>
    fetch(origin + '/api/' + path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': token },
      body: JSON.stringify({ destination: 'dinahosting', context: state.context, ...body }),
    });
  const unlock = await fetch(origin + '/api/vault/unlock', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    body: JSON.stringify({ password: masterPassword }),
  });
  assert.equal(unlock.status, 200);
  assert.equal((await post('deployment/profile/apply')).status, 200);
  const connection = await post('configuration/connection');
  assert.equal(connection.status, 200);
  assert.deepEqual(await connection.json(), { connection: mount.infrastructure });
  assert.equal((await post('configuration/runtime-prepare', {}, 'wrong')).status, 403);
  const result = await post('configuration/runtime-prepare');
  assert.equal(result.status, 200, await result.clone().text());
  const metadata = await result.json();
  assert.equal(staged.length, 1);
  assert.deepEqual(staged[0].names, [
    'global.demo.signingKey',
    'google.clientSecret',
    'mysql.connection',
  ]);
  assert.match(staged[0].yaml, /\$\{secret.google.clientSecret\}/);
  assert.doesNotMatch(staged[0].yaml, /fixture-password|infrastructure:|sftp_copy/);
  const snapshot = parse(staged[0].yaml);
  assert.deepEqual(snapshot.deployment, {
    environment: 'dev',
    destination: 'dinahosting',
    id: metadata.generation,
  });
  assert.equal(snapshot.configuration.deployment, undefined);
  assert.equal(
    snapshot.configuration.services.files.directory,
    `.local/releases/${metadata.generation}/passenger`,
  );
  assert.doesNotMatch(staged[0].yaml, /\$\{(?:config\.|deployment\.)/);
  assert.equal(
    staged[0].runtimeFile,
    `/app/dev/.local/runtime/${metadata.generation}/runtime.yaml`,
  );
  assert.equal(
    snapshot.configuration.services.secrets.file,
    `.local/runtime/${metadata.generation}/secrets.enc.json`,
  );
  assert.equal(
    staged[0].secretFile,
    `/app/dev/.local/runtime/${metadata.generation}/secrets.enc.json`,
  );
  const homeDir = snapshot.configuration.app.homeDir;
  assert.notEqual(homeDir, '/app/dev');
  assert.equal(
    metadata.runtimeFile,
    `${homeDir}/.local/runtime/${metadata.generation}/runtime.yaml`,
  );
  assert.doesNotMatch(JSON.stringify(metadata), /fixture-private-runtime|fixture-google-secret/);
  assert.equal(metadata.encoded, undefined);
  assert.equal(metadata.yaml, undefined);
  const editor = await (await post('configuration/load')).json();
  const preview = await (
    await post('configuration/preview', {
      reference: editor.reference,
      environment: 'dev',
      drafts: '{}',
    })
  ).json();
  assert.equal(preview.value.deployment.id, metadata.generation);
  assert.equal(
    preview.value.services.secrets.file,
    `.local/runtime/${metadata.generation}/secrets.enc.json`,
  );
  const destinationFile = resolve(root, 'config/destinations/dinahosting.yaml');
  const forbidden = parse(await readFile(destinationFile, 'utf8'));
  forbidden.services.secrets.file = 'forbidden-fixture.enc.json';
  await writeFile(destinationFile, stringify(forbidden));
  const blocked = await post('configuration/runtime-prepare');
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).error, /services.secrets.file: solo lectura en Dinahosting/);
  assert.equal(staged.length, 1);
});

async function previewTools() {
  const source = await readFile(
    new URL('../utils/deploy-assistant/configuration-preview.ts', import.meta.url),
    'utf8',
  );
  const exports = {};
  runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      exports,
      require: () => ({ stringify }),
    },
  );
  return exports;
}

test('preview: muestra interpolaciones secret completas y compuestas sin cambiar fuentes ni revelar valores en errores', async () => {
  const { resolvePreviewSecrets } = await previewTools();
  const tree = {
    password: '${secret.google.clientSecret}',
    url: 'sftp://${secret.deployment.sftp.user}@example.invalid/${secret.directory}',
    nested: ['${secret.google.clientSecret}', 'public'],
  };
  const lookup = (name) =>
    ({
      'google.clientSecret': 'fixture-password-value',
      'deployment.sftp.user': 'fixture-user',
      directory: 'fixture-folder',
    })[name];
  const resolved = resolvePreviewSecrets(tree, lookup);
  assert.equal(resolved.errors.length, 0);
  assert.equal(resolved.resolved, 4);
  assert.equal(resolved.value.password, 'fixture-password-value');
  assert.equal(resolved.value.url, 'sftp://fixture-user@example.invalid/fixture-folder');
  assert.equal(resolved.value.nested[0], 'fixture-password-value');
  assert.equal(resolved.value.nested[1], 'public');
  assert.equal(tree.password, '${secret.google.clientSecret}');
  const missing = resolvePreviewSecrets(tree, () => {
    throw Error('fixture-secret-in-error');
  });
  assert.equal(missing.resolved, 0);
  assert.match(missing.errors.join(' '), /google.clientSecret/);
  assert.doesNotMatch(missing.errors.join(' '), /fixture-secret-in-error/);
  assert.equal(missing.value.url, tree.url);
  const partial = resolvePreviewSecrets(tree, (name) =>
    name === 'directory' ? undefined : lookup(name),
  );
  assert.equal(partial.value.url, tree.url, 'Con un campo incompleto se conserva su referencia');
  assert.doesNotMatch(partial.errors.join(' '), /fixture-password-value|fixture-user/);
});

test('UI Resultado efectivo: selector Fuente/variables/secretos sin modificar borradores ni enviar secretos', async () => {
  const source = await readFile(
    new URL('../utils/deploy-assistant/configuration.ts', import.meta.url),
    'utf8',
  );
  const tools = await previewTools();
  const handlers = {},
    calls = [];
  let invalidateDuringRefresh = true;
  const panel = { innerHTML: '', querySelector: () => null };
  const body = {
    valid: true,
    saveValid: true,
    reference: 'fixture-reference',
    errors: [],
    origins: {},
    yaml: 'password: ${secret.fixture.password}\n',
    sourceYaml:
      'path: ${config.project.name}/${deployment.id}\npassword: ${secret.fixture.password}\n',
    sourceOrigins: { path: 'base' },
    value: { password: '${secret.fixture.password}' },
    secretSource: { provider: 'file', file: '/fixture/selected.enc.json' },
    files: [
      {
        id: 'base',
        selected: true,
        available: true,
        exists: true,
        content: 'fixture: public\n',
        path: '/fixture/base.yaml',
      },
    ],
  };
  const exports = {};
  runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      exports,
      require: () => ({
        ...tools,
        deploymentContext: () => ({ ...state, csrf: 'fixture', configurationVersion: 8 }),
        deploymentProfile: () => ({}),
        refreshDeployment: async () => {
          if (invalidateDuringRefresh) {
            invalidateDuringRefresh = false;
            exports.invalidateConfiguration();
          }
        },
      }),
      document: {
        activeElement: null,
        addEventListener: (name, callback) => {
          handlers[name] = callback;
        },
        querySelector: (selector) =>
          selector === '[data-runtime-editor]'
            ? { dataset: { runtimeEditor: 'local' } }
            : selector === '[data-runtime-result]'
              ? panel
              : null,
      },
      window: { addEventListener: () => {} },
      clearTimeout: () => {},
      setTimeout: () => 1,
      fetch: async (url, options) => {
        const parsedBody = JSON.parse(options.body);
        calls.push({ url, body: parsedBody });
        if (url.endsWith('/preview'))
          assert.equal(
            parsedBody.reference,
            body.reference,
            'La vista conserva la selección cargada',
          );
        return {
          ok: true,
          json: async () => ({
            ...body,
            partial: parsedBody.includeMount === 'false',
            ...(parsedBody.resolveSecrets === 'true'
              ? {
                  resolvedYaml:
                    'password: fixture-plaintext-password</textarea><script>fixture</script>\n',
                  resolvedCount: 1,
                  secretErrors: [],
                }
              : {}),
          }),
        };
      },
    },
  );
  const settle = () => new Promise((done) => setImmediate(done));
  exports.setupConfiguration({
    redraw: () => {},
    escape: (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
  });
  let html = exports.renderRuntimeConfiguration('local');
  assert.match(html, /type="checkbox" data-preview-option="includeMount" checked/);
  assert.match(html, /select data-preview-option="resolution"/);
  assert.match(html, /value="variables" selected/);
  assert.match(html, />Fuente<.*>Resolver variables<.*>Resolver secretos</);
  assert.doesNotMatch(html, /type="checkbox" data-preview-option="resolveSecrets"/);
  exports.mountConfiguration();
  await settle();
  const draftsBefore = calls.length;
  handlers.change({ target: { dataset: { previewOption: 'resolution' }, value: 'source' } });
  assert.match(panel.innerHTML, /\$\{config.project.name\}\/\$\{deployment.id\}/);
  assert.match(panel.innerHTML, /\$\{secret.fixture.password\}/);
  assert.equal(calls.length, draftsBefore);
  handlers.change({ target: { dataset: { previewOption: 'resolution' }, value: 'secrets' } });
  await settle();
  assert.equal(calls.at(-1).body.resolveSecrets, 'true');
  assert.match(
    panel.innerHTML,
    /fixture-plaintext-password&lt;\/textarea&gt;&lt;script&gt;fixture&lt;\/script&gt;/,
  );
  assert.doesNotMatch(panel.innerHTML, /<script>|SECRETO RESUELTO|se muestran ocultos/);
  handlers.change({ target: { dataset: { previewOption: 'includeMount' }, checked: false } });
  await settle();
  assert.equal(calls.at(-1).body.includeMount, 'false');
  assert.match(panel.innerHTML, /VISTA PARCIAL/);
  assert.doesNotMatch(panel.innerHTML, /role="alert"|Puede faltar información|POR CORREGIR/);
  assert.equal(JSON.parse(calls.at(-1).body.drafts).base, 'fixture: public\n');
  assert.doesNotMatch(JSON.stringify(calls), /fixture-plaintext-password/);
  assert.equal(exports.hasUnsavedConfiguration(), false);
  handlers.change({ target: { dataset: { previewOption: 'includeMount' }, checked: true } });
  await settle();
  assert.equal(calls.at(-1).body.includeMount, 'true');
  assert.doesNotMatch(panel.innerHTML, /VISTA PARCIAL|Cambió la rama|POR CORREGIR/);
  exports.invalidateConfiguration();
  const beforeReload = calls.length;
  handlers.change({ target: { dataset: { previewOption: 'includeMount' }, checked: false } });
  await settle();
  assert.equal(calls[beforeReload].url, '/api/configuration/load');
  assert.equal(calls.at(-1).body.includeMount, 'false');
  assert.match(panel.innerHTML, /VISTA PARCIAL/);
  assert.doesNotMatch(panel.innerHTML, /Cambió la rama|POR CORREGIR/);
  handlers.change({ target: { dataset: { previewOption: 'includeMount' }, checked: true } });
  await settle();
  assert.doesNotMatch(panel.innerHTML, /VISTA PARCIAL|Cambió la rama|POR CORREGIR/);
  handlers.change({ target: { dataset: { previewOption: 'resolution' }, value: 'variables' } });
  assert.match(panel.innerHTML, /\$\{secret.fixture.password\}/);
  assert.doesNotMatch(panel.innerHTML, /fixture-plaintext-password/);
  assert.doesNotMatch(panel.innerHTML, /\$\{config.project.name\}/);
  handlers.change({ target: { dataset: { previewOption: 'resolution' }, value: 'source' } });
  assert.match(panel.innerHTML, /\$\{config.project.name\}\/\$\{deployment.id\}/);
  assert.doesNotMatch(panel.innerHTML, /fixture-plaintext-password/);
  handlers.input({ target: { matches: () => true, value: 'fixture: edited\n' } });
  exports.invalidateConfiguration();
  const beforeDraftPreview = calls.length;
  handlers.change({ target: { dataset: { previewOption: 'includeMount' }, checked: false } });
  await settle();
  assert.equal(
    calls[beforeDraftPreview].url,
    '/api/configuration/preview',
    'Un borrador no se recarga automáticamente',
  );
  assert.equal(JSON.parse(calls.at(-1).body.drafts).base, 'fixture: edited\n');
  assert.equal(exports.hasUnsavedConfiguration(), true);
});
async function fixture(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'yaml-editor-fixture-'));
  t.after(async () => {
    assert.ok(root.startsWith(resolve(tmpdir()) + sep) && root.includes('yaml-editor-fixture-'));
    await rm(root, { recursive: true, force: true });
  });
  await writeConfiguration(root);
  return root;
}
test('editor: comparte el cargador fuente sin necesitar dist ni un primer build', async (t) => {
  const root = await fixture(t);
  for (const dir of ['packages/config/src', 'utils/deploy-assistant'])
    await mkdir(resolve(root, dir), { recursive: true });
  await copyFile(
    new URL('../packages/config/src/index.ts', import.meta.url),
    resolve(root, 'packages/config/src/index.ts'),
  );
  await copyFile(
    new URL('../utils/deploy-assistant/configuration-library.mjs', import.meta.url),
    resolve(root, 'utils/deploy-assistant/configuration-library.mjs'),
  );
  await symlink(
    resolve(import.meta.dirname, '../node_modules'),
    resolve(root, 'node_modules'),
    'junction',
  );
  const { loadConfig } = await import(
    pathToFileURL(resolve(root, 'utils/deploy-assistant/configuration-library.mjs')).href
  );
  const config = loadConfig({ rootDir: root, environment: 'dev', destination: 'local', env: {} });
  assert.equal(config.services.database.provider, 'sqlite');
  assert.equal(config.runtime.port, 3000);
  await assert.rejects(readFile(resolve(root, 'packages/config/dist/index.js')), {
    code: 'ENOENT',
  });
});
const drafts = (loaded) =>
  Object.fromEntries(
    loaded.files
      .filter((file) => file.selected && file.available)
      .map((file) => [file.id, file.exists ? file.content : '{}\n']),
  );
test('Local: ruta generada solo en Resultado efectivo; preview y guardado rechazan sobrescrituras sin escribir', async (t) => {
  const root = await fixture(t),
    editor = createRuntimeConfiguration({ root });
  const loaded = await editor.load('local', state);
  const effective = await editor.preview('local', state, { ...loaded, drafts: '{}' });
  assert.equal(effective.valid, true);
  assert.equal(effective.origins['services.secrets.file'], 'runtime');
  assert.equal(
    effective.value.services.secrets.file,
    resolve(root, '.local/dev/local/deployments/${deployment.id}/secrets.enc.json'),
  );
  for (const id of ['base', 'environment', 'destination', 'deployment']) {
    const file = loaded.files.find((file) => file.id === id);
    // Replace the entire fixture layer to avoid duplicate YAML mapping keys.
    const value = parse(file.content || '{}');
    value.services ??= {};
    value.services.secrets ??= {};
    value.services.secrets.file = 'forbidden-fixture-path.enc.json';
    const draft = stringify(value);
    const preview = await editor.preview('local', state, {
      ...loaded,
      drafts: JSON.stringify({ [id]: draft }),
    });
    assert.equal(preview.valid, false, id);
    assert.equal(preview.saveValid, false, id);
    assert.match(preview.errors.join(' '), /services.secrets.file: solo lectura en Local/);
    const partial = await editor.preview('local', state, {
      ...loaded,
      includeMount: 'false',
      drafts: JSON.stringify({ [id]: draft }),
    });
    assert.equal(partial.valid, false, id);
    assert.equal(partial.saveValid, false, id);
    await assert.rejects(
      editor.save('local', state, { ...loaded, id, version: file.version, content: draft }),
      /solo lectura en Local/,
    );
    assert.equal(await readFile(file.path, 'utf8'), file.content);
  }
  const privateFile = resolve(root, 'fixture-readonly-private.yaml');
  await writeFile(privateFile, '{}\n');
  editor.setProfile('local', 'dev', { 'config.privatefile': privateFile });
  const selected = await editor.load('local', state);
  const file = selected.files.find((file) => file.id === 'private');
  await assert.rejects(
    editor.save('local', state, {
      ...selected,
      id: 'private',
      version: file.version,
      content: 'services:\n  secrets:\n    file: forbidden-fixture-path.enc.json\n',
    }),
    /solo lectura en Local/,
  );
  assert.equal(await readFile(privateFile, 'utf8'), '{}\n');
});
test('Dinahosting: file relativo y calculado; bloquea sobrescrituras en las cinco capas sin subir ni guardar', async (t) => {
  const root = await fixture(t);
  const privateContent = '{}\n';
  let writes = 0;
  const editor = createRuntimeConfiguration({
    root,
    remote: {
      configurationFiles: async ({ files }) =>
        files.map((file) => {
          if (file.content !== undefined) writes++;
          return {
            path: file.path,
            content: privateContent,
            exists: true,
            version: 'fixture-version',
          };
        }),
    },
  });
  const profile = {
    'config.privatefile': '/private/readonly.yaml',
    'sftp.uri': 'sftp://fixture:fictional-password@fixture.example/hosting/app',
  };
  editor.setProfile('dinahosting', 'dev', profile);
  let loaded = await editor.load('dinahosting', state);
  let effective = await editor.preview('dinahosting', state, { ...loaded, drafts: '{}' });
  const relative = '.local/runtime/${deployment.id}/secrets.enc.json';
  assert.equal(effective.valid, true);
  assert.equal(effective.origins['services.secrets.file'], 'runtime');
  assert.equal(effective.value.services.secrets.file, relative);
  assert.equal(
    effective.config.services.secrets.file,
    effective.config.app.homeDir + '/' + relative,
  );
  assert.equal(parse(effective.yaml).services.secrets.file, relative);
  editor.setProfile('dinahosting', 'dev', {
    ...profile,
    'sftp.uri': 'sftp://fixture:fictional-password@fixture.example/other/app',
  });
  loaded = await editor.load('dinahosting', state);
  effective = await editor.preview('dinahosting', state, {
    ...loaded,
    includeMount: 'false',
    drafts: '{}',
  });
  assert.equal(effective.value.services.secrets.file, relative);
  for (const id of ['base', 'environment', 'destination', 'deployment', 'private']) {
    const file = loaded.files.find((file) => file.id === id);
    const value = parse(file.content || '{}');
    value.services ??= {};
    value.services.secrets ??= {};
    value.services.secrets.file = relative;
    const draft = stringify(value);
    for (const includeMount of ['true', 'false']) {
      const preview = await editor.preview('dinahosting', state, {
        ...loaded,
        includeMount,
        drafts: JSON.stringify({ [id]: draft }),
      });
      assert.equal(preview.valid, false, id);
      assert.equal(preview.saveValid, false, id);
      assert.match(preview.errors.join(' '), /services.secrets.file: solo lectura en Dinahosting/);
    }
    await assert.rejects(
      editor.save('dinahosting', state, { ...loaded, id, version: file.version, content: draft }),
      /solo lectura en Dinahosting/,
    );
    if (id !== 'private') assert.equal(await readFile(file.path, 'utf8'), file.content);
  }
  assert.equal(writes, 0);
});
test('Secretos: inventario de dev/main mezcla capas, deduplica nombres y consulta solo YAML seleccionados', async (t) => {
  const root = await fixture(t);
  const yaml = {
    'base.yaml': 'project:\n  name: fixture\ndemo:\n  signingSecret: ${secret.shared.signing}\n',
    'environments/dev.yaml': '{}\n',
    'environments/main.yaml': '{}\n',
    'destinations/local.yaml':
      'services:\n  auth:\n    provider: google\n    clientSecret: ${secret.local.google}\n  database:\n    provider: mysql\n    connectionSecret: ${secret.local.mysql}\n',
    'destinations/dinahosting.yaml':
      'services:\n  auth:\n    provider: google\n    clientSecret: ${secret.remote.google}\n',
    'destinations/aws.yaml': 'services:\n  auth:\n    provider: cognito\n',
    'deployments/dev/local.yaml':
      'services:\n  database:\n    provider: sqlite\napp:\n  publicUrl: https://${secret.shared.signing}.invalid\n',
    'deployments/main/local.yaml': 'services:\n  auth:\n    clientSecret: ${secret.main.google}\n',
    'deployments/dev/dinahosting.yaml':
      'deployment:\n  url: sftp://${secret.dev.sftp.user}@example.invalid/home/app\n  password: ${secret.dev.sftp.password}\n',
    'deployments/main/dinahosting.yaml': '{}\n',
    'deployments/dev/aws.yaml': '{}\n',
    'deployments/main/aws.yaml': '{}\n',
    'fixture-private.yaml':
      'demo:\n  signingSecret: ${secret.private.signing}\nservices:\n  auth:\n    clientSecret: ${secret.dev.local.google}\n',
  };
  for (const [file, content] of Object.entries(yaml))
    await writeFile(resolve(root, 'config', file), content);
  let remoteReads = 0;
  const controller = createRuntimeConfiguration({
    root,
    remote: {
      configurationFiles: async () => {
        remoteReads++;
        return [
          {
            exists: true,
            content: 'demo:\n  signingSecret: ${secret.remote.private}\n',
            version: 'fixture',
          },
        ];
      },
    },
  });
  controller.setProfile('local', 'dev', {
    'config.privatefile': resolve(root, 'config/fixture-private.yaml'),
  });
  controller.setProfile('dinahosting', 'dev', { 'config.privatefile': '/fixture/private.yaml' });
  let inventory = await controller.secretReferences(state);
  const usages = (name) => inventory.references.find((item) => item.name === name)?.usages;
  assert.deepEqual(usages('local.mysql'), [{ destination: 'local', environment: 'main' }]);
  assert.deepEqual(usages('dev.local.google'), [{ destination: 'local', environment: 'dev' }]);
  assert.deepEqual(usages('main.google'), [{ destination: 'local', environment: 'main' }]);
  assert.deepEqual(usages('private.signing'), [{ destination: 'local', environment: 'dev' }]);
  assert.deepEqual(usages('shared.signing'), [
    { destination: 'local', environment: 'dev' },
    { destination: 'dinahosting', environment: 'dev' },
    { destination: 'aws', environment: 'dev' },
    { destination: 'local', environment: 'main' },
    { destination: 'dinahosting', environment: 'main' },
    { destination: 'aws', environment: 'main' },
  ]);
  assert.deepEqual(usages('dev.sftp.password'), [
    { destination: 'dinahosting', environment: 'dev' },
  ]);
  assert.equal(remoteReads, 0);
  assert.match(inventory.referenceWarnings.join(' '), /capa privada remota/);
  assert.doesNotMatch(JSON.stringify(inventory), /sftp:|example.invalid|fixture-private.yaml/);
  await controller.load('dinahosting', state);
  inventory = await controller.secretReferences(state);
  assert.deepEqual(usages('remote.private'), [{ destination: 'dinahosting', environment: 'dev' }]);
  assert.equal(remoteReads, 1);
  assert.deepEqual(inventory.referenceWarnings, []);
  await writeFile(
    resolve(root, 'config/environments/main.yaml'),
    'fixture-confidential-value: [\n',
  );
  inventory = await controller.secretReferences(state);
  assert.equal(inventory.referenceWarnings.length, 3);
  assert.doesNotMatch(JSON.stringify(inventory), /fixture-confidential-value/);
});
test('arranque: enumera las capas de los tres destinos sin configuración de despliegue ni conexión SFTP', async (t) => {
  const root = await fixture(t);
  let connections = 0;
  const remote = createDinahostingController({
    root,
    branchManaged: true,
    sftpFactory: async () => {
      connections++;
      throw Error('No debe conectar para leer las capas versionadas');
    },
    checkout: async () => ({ ...state, sha: 'a'.repeat(40), dirty: false }),
  });
  const controller = {
    activity: () => ({ busy: false, running: false }),
    configure: () => {},
    close: async () => {},
  };
  const assistant = createAssistantServer({
    root,
    controller,
    remoteController: remote,
    gitManager: { state: async () => state, check: async () => state, idle: () => {} },
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const publicState = await (await fetch(origin + '/api/deployment/state')).json();
  assert.equal(publicState.configurationVersion, 8);
  for (const destination of ['local', 'dinahosting', 'aws']) {
    const response = await fetch(origin + '/api/configuration/load', {
      method: 'POST',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        'X-CSRF-Token': publicState.csrf,
      },
      body: JSON.stringify({ destination, context: state.context }),
    });
    assert.equal(response.status, 200, destination);
    const loaded = await response.json();
    assert.equal(loaded.files.length, 5, destination);
    assert.equal(loaded.valid, true, destination);
    assert.equal(loaded.files[2].path, resolve(root, 'config/destinations', `${destination}.yaml`));
    assert.equal(
      loaded.files[3].path,
      resolve(root, 'config/deployments/dev', `${destination}.yaml`),
    );
    assert.ok(loaded.reference);
  }
  assert.equal(connections, 0);
  assert.deepEqual((await remote.snapshot()).targets, []);
});

test('destinos deshabilitados: la API bloquea operaciones y conserva el inventario común y el apagado', async (t) => {
  const root = await fixture(t);
  const base = resolve(root, 'config/base.yaml');
  const original = await readFile(base, 'utf8');
  const activity = () => ({ busy: false, running: false });
  const calls = [];
  const assistant = createAssistantServer({
    root,
    controller: {
      activity,
      snapshot: async () => ({ history: [{ id: 'prior-job' }] }),
      launch: (step) => {
        calls.push(step);
        return 'stop-job';
      },
      close: async () => {},
    },
    gitManager: { state: async () => state, check: async () => state, idle: () => {} },
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const get = async (path) => (await fetch(origin + path)).json();
  const prior = await get('/api/deployment/state');
  assert.deepEqual(prior.enabledDestinations, ['local', 'dinahosting', 'aws']);
  const post = async (path, body) => {
    const response = await fetch(origin + path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': prior.csrf },
      body: JSON.stringify({ ...body }),
    });
    return [response.status, await response.json()];
  };
  await writeFile(
    base,
    original + 'destinations:\n  local: {enable: false}\n  dinahosting: {enable: false}\n',
  );
  assert.deepEqual((await get('/api/deployment/state')).enabledDestinations, ['aws']);
  for (const [path, body] of [
    ['/api/local/control', { action: 'start' }],
    ['/api/dinahosting/run', { step: 'upload' }],
    ['/api/configuration/runtime-template', { destination: 'local', context: state.context }],
    ['/api/deployment/profile', { destination: 'dinahosting', context: state.context }],
  ]) {
    const [status, result] = await post(path, body);
    assert.equal(status, 409, path);
    assert.equal(result.code, 'DESTINATION_DISABLED');
  }
  const [status, inventory] = await post('/api/configuration/secrets', {
    destination: 'local',
    context: state.context,
  });
  assert.equal(status, 200);
  assert.deepEqual(
    inventory.references.find((reference) => reference.name === 'global.demo.signingKey')?.usages,
    ['dev', 'main'].map((environment) => ({ destination: 'aws', environment })),
  );
  const local = await get('/api/local/state');
  assert.equal(local.enabled, false);
  assert.equal(local.history[0].id, 'prior-job');
  assert.deepEqual(await post('/api/local/control', { action: 'stop' }), [
    202,
    { job: 'stop-job' },
  ]);
  assert.deepEqual(calls, ['stop']);
  await writeFile(base, original + 'destinations:\n  aws: {enable: false}\n');
  const [awsStatus, awsError] = await post('/api/aws/check', {});
  assert.equal(awsStatus, 409);
  assert.equal(awsError.code, 'DESTINATION_DISABLED');
});

test('Fuente: conserva variables de las capas y borradores, sin campos calculados ni catálogo tentativo', async (t) => {
  const root = await fixture(t);
  const editor = createRuntimeConfiguration({ root });
  const loaded = await editor.load('local', state);
  const drafts = {
    deployment: stringify({
      app: { publicUrl: 'http://localhost:${config.runtime.port}' },
      runtime: { port: 4111 },
      services: {
        files: {
          provider: 'local',
          directory: '${config.project.name}/${deployment.environment}/${deployment.id}',
        },
      },
    }),
  };
  const included = await editor.preview('local', state, {
    ...loaded,
    drafts: JSON.stringify(drafts),
    includeMount: 'true',
  });
  assert.equal(included.valid, true);
  const source = parse(included.sourceYaml);
  assert.equal(source.app.publicUrl, 'http://localhost:${config.runtime.port}');
  assert.equal(
    source.services.files.directory,
    '${config.project.name}/${deployment.environment}/${deployment.id}',
  );
  assert.equal(source.services.secrets.file, undefined);
  assert.equal(source.app.basePath, undefined);
  assert.equal(source.deployment?.id, undefined);
  assert.equal(included.sourceOrigins['services.files.directory'], 'deployment');
  assert.equal(included.sourceOrigins['app.basePath'], undefined);
  assert.equal(included.value.app.publicUrl, 'http://localhost:4111');
  assert.equal(included.value.app.origin, 'http://localhost:4111');
  assert.equal(included.value.app.apiBase, '/api');
  assert.equal(included.value.deployment.environment, 'dev');
  assert.equal(included.value.deployment.destination, 'local');
  for (const field of ['environment', 'destination', 'deploymentId', 'apiBase', 'origin'])
    assert.equal(Object.hasOwn(included.value, field), false);
  const excluded = await editor.preview('local', state, {
    ...loaded,
    drafts: JSON.stringify(drafts),
    includeMount: 'false',
  });
  assert.equal(parse(excluded.sourceYaml).services.files.directory, '${paths.privateDir}/files');
  assert.equal(parse(excluded.sourceYaml).app.publicUrl, undefined);
  assert.equal(excluded.sourceOrigins['services.files.directory'], 'destination');
  const broken = await editor.preview('local', state, {
    ...loaded,
    drafts: JSON.stringify({ deployment: 'app:\n  publicUrl: ${config.missing}\n' }),
  });
  assert.equal(broken.valid, false);
  assert.equal(parse(broken.sourceYaml).app.publicUrl, '${config.missing}');
  assert.equal(broken.saveValid, false);
  const awsLoaded = await editor.load('aws', state);
  const aws = await editor.preview('aws', state, { ...awsLoaded, drafts: '{}' });
  assert.match(aws.sourceYaml, /\$\{resources\./);
  assert.doesNotMatch(aws.sourceYaml, /tentative-/);
});

test('preview sin montaje: conserva el árbol parcial, sus orígenes y la validación completa para guardar', async (t) => {
  const root = await fixture(t);
  const path = resolve(root, 'config/deployments/dev/local.yaml');
  const content = 'app:\n  publicUrl: http://localhost:4111\nruntime:\n  port: 4111\n';
  await writeFile(path, content);
  const editor = createRuntimeConfiguration({ root });
  const loaded = await editor.load('local', state);
  const body = { ...loaded, drafts: '{}' };
  const included = await editor.preview('local', state, { ...body, includeMount: 'true' });
  assert.equal(included.value.runtime.port, 4111);
  assert.equal(included.origins['runtime.port'], 'deployment');
  const excluded = await editor.preview('local', state, { ...body, includeMount: 'false' });
  assert.equal(excluded.value.runtime.port, 3000);
  assert.equal(excluded.origins['runtime.port'], 'destination');
  assert.equal(excluded.value.app.publicUrl, undefined);
  assert.equal(excluded.saveValid, true);
  assert.equal(excluded.valid, true);
  assert.equal(excluded.partial, true);
  assert.deepEqual(excluded.errors, []);
  assert.match(excluded.yaml, /runtime:/);
  assert.doesNotMatch(excluded.yaml, /4111/);
  assert.equal(await readFile(path, 'utf8'), content);
  // Partial composition does not bypass full runtime validation when saving.
  const invalidDestination = loaded.files
    .find((file) => file.id === 'destination')
    .content.replace('port: 3000', 'port: invalid-port');
  assert.match(invalidDestination, /port: invalid-port/);
  const invalid = await editor.preview('local', state, {
    ...body,
    includeMount: 'false',
    drafts: JSON.stringify({ destination: invalidDestination }),
  });
  assert.equal(invalid.valid, true);
  assert.equal(invalid.partial, true);
  assert.equal(invalid.value.runtime.port, 'invalid-port');
  assert.equal(invalid.saveValid, true, 'El montaje aporta un puerto válido al guardar');
  const invalidComplete = await editor.preview('local', state, {
    ...body,
    includeMount: 'false',
    drafts: JSON.stringify({ deployment: 'runtime:\n  port: invalid-port\n' }),
  });
  assert.equal(invalidComplete.valid, true);
  assert.equal(invalidComplete.saveValid, false);
  const includedInvalid = await editor.preview('local', state, {
    ...body,
    includeMount: 'true',
    drafts: JSON.stringify({ deployment: 'runtime:\n  port: invalid-port\n' }),
  });
  assert.equal(includedInvalid.valid, false);
  assert.match(includedInvalid.errors.join(' '), /Configuración inválida:.*runtime.port/);
  await assert.rejects(
    editor.preview('local', state, { ...body, includeMount: 'yes' }),
    /Incluir montaje/,
  );
  const references = await editor.preview('local', state, {
    ...body,
    drafts: JSON.stringify({
      destination: await readFile(resolve(root, 'config/destinations/local.yaml'), 'utf8'),
    }),
  });
  assert.equal(references.value.services.auth.clientSecret, '${secret.google.clientSecret}');
  assert.match(references.value.services.secrets.file, /secrets.enc.json$/);
  assert.equal(references.secretSource.provider, 'file');
  assert.equal(references.valid, true);
  assert.equal(references.saveValid, true);
  const destination = loaded.files.find((file) => file.id === 'destination');
  const saved = await editor.save('local', state, {
    ...loaded,
    id: 'destination',
    version: destination.version,
    content: destination.content,
  });
  assert.equal(saved.saved.length, 1);
  const effective = await editor.effective('local', state);
  assert.equal(effective.config.services.auth.clientSecret, '${secret.google.clientSecret}');
  assert.equal(effective.config.services.secrets.provider, 'file');
});
test('AWS: configuración por Git, acceso separado, preview tentativo y catálogo real sin conectarse a AWS', async (t) => {
  const root = await fixture(t);
  let gitState = { ...state };
  const controller = { activity: () => ({ busy: false, running: false }), close: async () => {} };
  const remote = {
    activity: () => ({ busy: false }),
    close: async () => {},
    configurationFiles: async () => {
      throw Error('No SFTP en AWS');
    },
  };
  const git = {
    state: async () => gitState,
    idle: () => {},
    check: async (context) => {
      assert.equal(context, gitState.context);
      return gitState;
    },
  };
  const assistant = createAssistantServer({
    root,
    controller,
    remoteController: remote,
    gitManager: git,
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const { csrf } = await (await fetch(origin + '/api/deployment/state')).json();
  const post = (path, body) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ destination: 'aws', context: gitState.context, ...body }),
    });
  for (const [environment, branch] of [
    ['dev', 'feature/test'],
    ['main', 'main'],
  ]) {
    gitState = { ...state, environment, branch, context: environment };
    assert.equal(
      (
        await post('/api/deployment/profile', {
          'credentials.profile': 'fictional-sso-profile',
          'credentials.sessionname': 'fictional-session',
        })
      ).status,
      200,
    );
    for (const bad of [
      { label: 'Obsoleto' },
      { 'sftp.host': 'example.invalid' },
      { 'secrets.password': 'fictional' },
      { accountid: '123456789012' },
      { 'credentials.profile': 123 },
    ])
      assert.equal((await post('/api/deployment/profile', bad)).status, 400);
    let loaded = await (await post('/api/configuration/load', {})).json();
    assert.equal(loaded.branch, branch);
    assert.equal(loaded.environment, environment);
    assert.equal(loaded.files.length, 5);
    assert.equal(
      loaded.files[3].path,
      resolve(root, 'config', 'deployments', environment, 'aws.yaml'),
    );
    assert.equal(loaded.valid, true);
    assert.equal(loaded.tentative, true);
    assert.match(loaded.yaml, /tentative-web-template-project/);
    const hostname = `web-template-project${environment === 'dev' ? '-dev' : ''}.lavandadev.net`;
    for (const [content, expected] of [
      [`app:\n  publicUrl: https://${hostname}/demo\n`, /CloudFront/],
      ['app:\n  publicUrl: https://other.example.invalid\n', /subdominio/],
      [`app:\n  publicUrl: https://${hostname}:8443\n`, /CloudFront/],
      [
        `app:\n  publicUrl: https://${hostname}\nservices:\n  secrets:\n    secretId: web-template-project/main/config\n`,
        /services\.secrets\.secretId:.*permisos CDK/,
      ],
      [
        `app:\n  publicUrl: https://${hostname}\ninfrastructure:\n  aws:\n    accountId: '111122223333'\n`,
        /compartir proyecto/,
      ],
    ]) {
      const rejected = await post('/api/configuration/save', {
        environment,
        reference: loaded.reference,
        id: 'deployment',
        version: loaded.files[3].version,
        content,
      });
      assert.equal(rejected.status, 400);
      assert.match(JSON.stringify(await rejected.json()), expected);
      assert.equal(await readFile(loaded.files[3].path, 'utf8'), loaded.files[3].content);
    }
    await writeFile(
      loaded.files[3].path,
      `app:\n  publicUrl: https://${hostname}\nservices:\n  secrets:\n    secretId: web-template-project/main/config\n`,
    );
    const invalid = await (await post('/api/configuration/load', {})).json();
    assert.equal(invalid.valid, false);
    assert.match(invalid.errors.join(' '), /services\.secrets\.secretId:.*permisos CDK/);
    await writeFile(loaded.files[3].path, loaded.files[3].content);
    const version = loaded.files[3].version;
    const saved = await (
      await post('/api/configuration/save', {
        environment,
        reference: loaded.reference,
        id: 'deployment',
        version,
        content: `app:\n  publicUrl: https://${hostname}\n`,
      })
    ).json();
    assert.equal(saved.saved.length, 1);
    assert.doesNotMatch(await readFile(loaded.files[3].path, 'utf8'), /tentative-/);
    const catalog = resolve(root, `catalog-${environment}.yaml`);
    await writeFile(
      catalog,
      `project: web-template-project\nenvironment: ${environment}\ndestination: aws\nresources:\n  files:\n    bucket: public-fixture-bucket\n  database:\n    table: public-fixture-table\n  secrets:\n    application: public-fixture-secret-id\n  auth:\n    issuer: https://identity.example.invalid/pool\n    clientId: public-fixture-client\n`,
    );
    assert.equal(
      (
        await post('/api/deployment/profile', {
          'config.resourcesfile': catalog,
          'credentials.profile': 'fictional-sso-profile',
        })
      ).status,
      200,
    );
    loaded = await (await post('/api/configuration/load', {})).json();
    assert.equal(loaded.valid, true);
    assert.equal(loaded.tentative, false);
    assert.match(loaded.yaml, /public-fixture-table/);
    assert.equal(loaded.files[5].location, 'local');
    await writeFile(
      catalog,
      'project: otro-proyecto\nenvironment: dev\ndestination: aws\nresources: {}\n',
    );
    loaded = await (await post('/api/configuration/load', {})).json();
    assert.equal(loaded.valid, false);
    assert.match(loaded.errors.join(' '), /catálogo pertenece/);
  }
  assert.equal(
    (
      await post('/api/deployment/profile', {
        destination: 'local',
        'credentials.profile': 'fictional',
      })
    ).status,
    400,
  );
});
function fakeSftp() {
  const files = new Map([
    ['/private/private.yaml', Buffer.from('app:\n  publicUrl: https://dev.example.invalid/demo\n')],
  ]);
  let connection,
    gets = 0,
    failRename = false;
  const client = {
    connect: async (options) => {
      connection = options;
    },
    end: async () => {},
    exists: async (path) =>
      files.has(path) ? '-' : path === '/' || path === '/private' ? 'd' : false,
    stat: async (path) => ({ size: files.get(path).length }),
    get: async (path, sink) => {
      gets++;
      sink.end(files.get(path));
      await new Promise((done, fail) => {
        sink.on('finish', done);
        sink.on('error', fail);
      });
    },
    put: async (bytes, path) => {
      files.set(path, Buffer.from(bytes));
    },
    mkdir: async () => {},
    delete: async (path) => files.delete(path),
    rename: async (from, to) => {
      if (files.has(to)) throw Error('exists');
      files.set(to, files.get(from));
      files.delete(from);
    },
    posixRename: async (from, to) => {
      if (failRename) throw Error('unsupported');
      files.set(to, files.get(from));
      files.delete(from);
    },
  };
  return {
    client,
    files,
    get connection() {
      return connection;
    },
    get gets() {
      return gets;
    },
    set failRename(value) {
      failRename = value;
    },
  };
}
test('YAML: cinco capas, borradores sin escritura, validación real y origen al sustituir proveedores', async (t) => {
  const root = await fixture(t),
    editor = createRuntimeConfiguration({ root });
  const loaded = await editor.load('local', state);
  assert.equal(loaded.files.length, 5);
  assert.equal(loaded.files[3].exists, true);
  assert.equal(loaded.files[4].selected, false);
  const body = {
    ...loaded,
    drafts: JSON.stringify({
      ...drafts(loaded),
      deployment: 'runtime:\n  port: 4111\napp:\n  publicUrl: http://127.0.0.1:4111\n',
    }),
  };
  const result = await editor.preview('local', state, body);
  assert.equal(result.valid, true);
  assert.equal(result.config.runtime.port, 4111);
  assert.equal(result.origins['services.database.provider'], 'destination');
  assert.equal(result.origins['services.secrets.keyEnv'], 'destination');
  assert.equal((await editor.load('local', state)).files[3].exists, true);
  const bad = await editor.preview('local', state, {
    ...loaded,
    drafts: JSON.stringify({ ...drafts(loaded), deployment: 'runtime:\n  port: nope\n' }),
  });
  assert.equal(bad.valid, false);
  assert.match(bad.errors[0], /runtime.port/);
  const parser = await editor.preview('local', state, {
    ...loaded,
    drafts: JSON.stringify({ ...drafts(loaded), base: 'app: [\n' }),
  });
  assert.equal(parser.valid, false);
  assert.match(parser.errors[0], /base: YAML inválido.*línea/);
  const changed = await editor.preview('local', state, {
    ...loaded,
    drafts: JSON.stringify({
      ...drafts(loaded),
      deployment:
        loaded.files[3].content +
        '\nservices:\n  database:\n    provider: mysql\n    connectionSecret: ${secret.mysql.connection}\n    database: fixture\n',
    }),
  });
  assert.equal(changed.valid, true);
  assert.equal(changed.origins['services.database.file'], undefined);
  const path = loaded.files[0].path,
    original = await readFile(path, 'utf8');
  await assert.rejects(
    editor.preview('local', { ...state, branch: 'main' }, { ...body }),
    /Cambió la rama/,
  );
  assert.equal(await readFile(path, 'utf8'), original);
});
test('YAML: guardado validado, creación opcional, CAS y rechazo de secretos, enlaces y referencias obsoletas', async (t) => {
  const root = await fixture(t),
    editor = createRuntimeConfiguration({ root });
  await rm(resolve(root, 'config/deployments/dev/local.yaml'));
  const loaded = await editor.load('local', state),
    content = 'runtime:\n  port: 4111\napp:\n  publicUrl: http://127.0.0.1:4111\n';
  const result = await editor.save('local', state, {
    ...loaded,
    id: 'deployment',
    content,
    version: loaded.files[3].version,
  });
  assert.equal(result.saved.length, 1);
  assert.equal((await editor.effective('local', state)).config.runtime.port, 4111);
  await assert.rejects(
    editor.save('local', state, { ...loaded, id: 'deployment', content, version: 'missing' }),
    /cambió/,
  );
  await assert.rejects(
    editor.save('local', state, {
      ...loaded,
      id: 'deployment',
      content: 'runtime:\n  port: wrong\n',
      version: result.saved[0].version,
    }),
    /runtime.port/,
  );
  assert.equal(await readFile(loaded.files[3].path, 'utf8'), content);
  editor.setProfile('local', 'dev', { 'config.privatefile': resolve(root, 'secrets.enc.json') });
  await assert.rejects(editor.load('local', state), /nunca un fichero de secretos/);
  const linked = resolve(root, 'linked');
  await symlink(resolve(root, 'config'), linked, 'junction');
  await assert.rejects(readYamlFile(resolve(linked, 'base.yaml')), /enlaces/);
  const original = await readYamlFile(loaded.files[0].path);
  await writeFile(loaded.files[0].path, original.content + '\n# external\n');
  await assert.rejects(
    saveYamlFile(loaded.files[0].path, original.content, original.version),
    /cambió/,
  );
});
test('YAML privado: selección explícita, borradores y runtime sin overrides de despliegue', async (t) => {
  const root = await fixture(t),
    editor = createRuntimeConfiguration({ root }),
    path = resolve(root, '.local/local/private.yaml');
  await mkdir(resolve(root, '.local/local'), { recursive: true });
  await writeFile(
    path,
    'services:\n  auth:\n    provider: google\n    clientId: PUBLIC_FAKE_CLIENT\n    clientSecret: ${secret.google.clientSecret}\n',
  );
  let loaded = await editor.load('local', state);
  assert.equal(loaded.files[4].selected, false);
  editor.setProfile('local', 'dev', { 'config.privatefile': path });
  loaded = await editor.load('local', state);
  const draft =
    loaded.files.find((file) => file.id === 'private').content +
    'runtime:\n  port: 4555\napp:\n  publicUrl: http://127.0.0.1:4555\n';
  assert.doesNotMatch(await readFile(path, 'utf8'), /4555/);
  assert.equal(
    (
      await editor.preview('local', state, {
        ...loaded,
        drafts: JSON.stringify({ ...drafts(loaded), private: draft }),
      })
    ).valid,
    true,
  );
  const env = localProfileEnvironment(
    {
      'config.privatefile': path,
      'runtime.port': '4555',
      'app.publicurl': 'http://127.0.0.1:4555',
      'secrets.password': 'fictional-password',
    },
    root,
  );
  assert.deepEqual(Object.keys(env), ['WEB_TEMPLATE_PRIVATE_CONFIG']);
});
test('SFTP YAML: lectura/escritura atómica, conflictos y conservación ante extensión ausente', async () => {
  const fixture = fakeSftp(),
    { client, files } = fixture;
  const loaded = await readRemoteYaml(client, '/private/private.yaml');
  const before = files.get('/private/private.yaml').toString();
  fixture.failRename = true;
  await assert.rejects(
    saveRemoteYaml(client, '/private/private.yaml', 'app: {}\n', loaded.version),
    /unsupported/,
  );
  assert.equal(files.get('/private/private.yaml').toString(), before);
  assert.equal(files.size, 1);
  fixture.failRename = false;
  const saved = await saveRemoteYaml(client, '/private/private.yaml', 'app: {}\n', loaded.version);
  assert.notEqual(saved.version, loaded.version);
  await assert.rejects(
    saveRemoteYaml(client, '/private/private.yaml', 'app: {}\n', loaded.version),
    /cambió/,
  );
});
test('Dinahosting: capas privadas remotas, rutas POSIX y preview sin nuevas conexiones SFTP', async (t) => {
  const root = await fixture(t),
    transport = fakeSftp();
  let connections = 0;
  const remote = {
    configurationFiles: async ({ files }) => {
      connections++;
      return Promise.all(files.map((file) => readRemoteYaml(transport.client, file.path)));
    },
  };
  const editor = createRuntimeConfiguration({ root, remote });
  editor.setProfile('dinahosting', 'dev', {
    'config.privatefile': '/private/private.yaml',
    'sftp.uri': 'sftp://fixture:fictional-password@sftp.example.invalid/app/dev',
  });
  const loaded = await editor.load('dinahosting', state);
  assert.equal(loaded.files[4].location, 'sftp');
  const result = await editor.preview('dinahosting', state, {
    ...loaded,
    drafts: JSON.stringify(drafts(loaded)),
  });
  assert.equal(connections, 1);
  assert.equal(result.valid, true);
  assert.equal(result.config.app.publicUrl, 'https://dev.example.invalid/demo');
  assert.equal(
    result.config.services.secrets.file,
    result.config.app.homeDir + '/.local/runtime/${deployment.id}/secrets.enc.json',
  );
  assert.equal(
    result.value.services.secrets.file,
    '.local/runtime/${deployment.id}/secrets.enc.json',
  );
  assert.equal(result.config.services.files.directory, result.config.app.homeDir + '/.local/files');
  editor.setProfile('dinahosting', 'dev', {
    'config.privatefile': '/private/private.yaml',
    'sftp.uri': 'sftp://fixture:fictional-password@other.example.invalid/app/dev',
  });
  await assert.rejects(
    editor.preview('dinahosting', state, { ...loaded, drafts: JSON.stringify(drafts(loaded)) }),
    /Cambió/,
  );
  const unavailable = createRuntimeConfiguration({
    root,
    remote: {
      configurationFiles: async () => {
        throw Error('offline');
      },
    },
  });
  unavailable.setProfile('dinahosting', 'dev', { 'config.privatefile': '/private/private.yaml' });
  const blocked = await unavailable.load('dinahosting', state);
  assert.equal(blocked.files[4].available, false);
  assert.equal(
    (await unavailable.preview('dinahosting', state, { ...blocked, drafts: '{}' })).valid,
    false,
  );
});
test('API de configuración: CSRF, versiones, perfiles y bloqueo mientras el runtime está activo', async (t) => {
  const root = await fixture(t);
  let running = false;
  const controller = {
    activity: () => ({ busy: false, running }),
    configure: () => {},
    snapshot: async () => ({}),
    close: async () => {},
  };
  const remote = {
    activity: () => ({ busy: false }),
    snapshot: async () => ({}),
    close: async () => {},
  };
  const git = {
    state: async () => state,
    check: async (context) => {
      if (context !== state.context) throw Error('stale');
      return state;
    },
    idle: () => {},
  };
  const assistant = createAssistantServer({
    root,
    controller,
    remoteController: remote,
    gitManager: git,
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = 'http://127.0.0.1:' + assistant.server.address().port,
    stateResponse = await (await fetch(origin + '/api/deployment/state')).json();
  const post = (path, body, token = stateResponse.csrf) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': token },
      body: JSON.stringify(body),
    });
  const body = { destination: 'local', context: state.context };
  assert.equal((await post('/api/configuration/load', body, 'wrong')).status, 403);
  const loaded = await (await post('/api/configuration/load', body)).json();
  assert.equal(loaded.valid, true);
  assert.equal(loaded.files.length, 5);
  assert.equal(
    (await post('/api/deployment/profile', { ...body, 'runtime.port': '4555' })).status,
    400,
  );
  running = true;
  const response = await post('/api/configuration/save', {
    ...body,
    environment: 'dev',
    reference: loaded.reference,
    id: 'deployment',
    content: '{}\n',
    version: 'missing',
  });
  assert.equal(response.status, 409);
});
test('API Dinahosting: devuelve la versión real, guarda YAML por SFTP y deriva URL/secretos del runtime', async (t) => {
  const root = await fixture(t),
    transport = fakeSftp();
  const remote = createDinahostingController({
    root,
    branchManaged: true,
    sftpFactory: async () => transport.client,
    checkout: async () => ({
      ...state,
      sha: 'a'.repeat(40),
      revision: 'a'.repeat(40),
      dirty: false,
    }),
  });
  const controller = {
    activity: () => ({ busy: false, running: false }),
    configure: () => {},
    snapshot: async () => ({}),
    close: async () => {},
  };
  const git = { state: async () => state, check: async () => state, idle: () => {} };
  const assistant = createAssistantServer({
    root,
    controller,
    remoteController: remote,
    gitManager: git,
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = 'http://127.0.0.1:' + assistant.server.address().port,
    publicState = await (await fetch(origin + '/api/deployment/state')).json();
  const post = (path, body) =>
    fetch(origin + path, {
      method: 'POST',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        'X-CSRF-Token': publicState.csrf,
      },
      body: JSON.stringify({ destination: 'dinahosting', context: state.context, ...body }),
    });
  const mountFile = resolve(root, 'config/deployments/dev/dinahosting.yaml');
  const mount = parse(await readFile(mountFile, 'utf8'));
  mount.infrastructure = {
    provider: 'sftp_copy',
    sftp: {
      url: 'sftp://fi%40xture@sftp.example.invalid:2222/app/%64ev',
      password: '${secret.sftp.password}',
      fingerprint: '${secret.sftp.fingerprint}',
    },
  };
  await writeFile(mountFile, stringify(mount));
  const masterPassword = 'fixture-dinahosting-master-key-16';
  await mkdir(resolve(root, '.local/local'), { recursive: true });
  await writeFile(
    resolve(root, '.local/local/secrets.enc.json'),
    encryptSecrets(
      {
        'sftp.password': 'fictional:p@ss/word',
        'sftp.fingerprint': 'SHA256:' + 'a'.repeat(43),
      },
      masterPassword,
    ),
  );
  assert.equal(
    (
      await fetch(origin + '/api/vault/unlock', {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          'X-CSRF-Token': publicState.csrf,
        },
        body: JSON.stringify({ password: masterPassword }),
      })
    ).status,
    200,
  );
  assert.equal(
    (await post('/api/deployment/profile', { 'config.privatefile': '/private/private.yaml' }))
      .status,
    200,
  );
  assert.equal((await remote.snapshot()).targets[0].configurationReady, false);
  await assert.rejects(remote.secrets({ target: 'dev' }), /Carga y valida las capas/);
  const secrets = await (await post('/api/configuration/secrets', {})).json();
  assert.deepEqual(secrets, {
    provider: 'file',
    environment: 'dev',
    file:
      parse(await readFile(resolve(root, 'config/deployments/dev/dinahosting.yaml'), 'utf8')).app
        .homeDir + '/.local/runtime/${deployment.id}/secrets.enc.json',
    configured: true,
  });
  assert.equal((await remote.snapshot()).targets[0].configurationReady, true);
  const loaded = await (await post('/api/configuration/load', {})).json();
  assert.equal(loaded.valid, true);
  assert.match(loaded.files[4].version, /^[a-f0-9]{64}$/);
  assert.equal(transport.connection.username, 'fi@xture');
  assert.equal(transport.connection.password, 'fictional:p@ss/word');
  assert.equal(transport.connection.port, 2222);
  assert.doesNotMatch(JSON.stringify(loaded), /fictional:p@ss|fictional%3Ap/);
  assert.equal((await remote.snapshot()).targets[0].url, 'https://dev.example.invalid/demo');
  const content = 'app:\n  publicUrl: https://dev.example.invalid/updated\n';
  const saved = await (
    await post('/api/configuration/save', {
      environment: 'dev',
      reference: loaded.reference,
      id: 'private',
      content,
      version: loaded.files[4].version,
    })
  ).json();
  assert.equal(saved.saved.length, 1);
  assert.equal((await remote.snapshot()).targets[0].url, 'https://dev.example.invalid/updated');
  assert.equal(
    (await remote.snapshot()).targets[0].secretFile,
    '/app/dev/.local/runtime/${deployment.id}/secrets.enc.json',
  );
  remote.runtimeConfiguration({ url: 'https://dev.example.invalid', fileSecrets: false });
  await assert.rejects(remote.secrets({ target: 'dev' }), /no utiliza secretos en fichero/);
});

test('API Secretos: resuelve proveedor sin abrir sobres, exige CSRF y no devuelve YAML ni credenciales', async (t) => {
  const root = await fixture(t);
  let secretReads = 0;
  const assistant = createAssistantServer({
    root,
    controller: { activity: () => ({}), close: async () => {} },
    remoteController: { activity: () => ({}), close: async () => {} },
    secretStore: {
      load: async () => {
        secretReads++;
        throw Error('No debe abrir el sobre');
      },
    },
    gitManager: { state: async () => state, check: async () => state, idle: () => {} },
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const { csrf } = await (await fetch(origin + '/api/deployment/state')).json();
  const browserModule = await fetch(origin + '/configuration-preview.js');
  assert.equal(browserModule.status, 200);
  const browserSource = await browserModule.text();
  assert.match(browserSource, /resolvePreviewSecrets/);
  assert.doesNotMatch(browserSource, /from ["']yaml["']|require\(["']yaml["']\)/);
  const post = (destination, token = csrf) =>
    fetch(origin + '/api/configuration/secrets', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': token },
      body: JSON.stringify({ destination, context: state.context }),
    });
  assert.equal((await post('local', 'wrong')).status, 403);
  for (const destination of ['local', 'dinahosting']) {
    let response = await post(destination);
    assert.equal(response.status, 200);
    let metadata = await response.json();
    assert.equal(metadata.provider, 'file');
    assert.equal(metadata.configured, destination === 'local');
    assert.deepEqual(Object.keys(metadata).sort(), [
      'configured',
      'environment',
      'file',
      'provider',
      ...(destination === 'local' ? ['referenceWarnings', 'references'] : []),
    ]);
    await writeFile(
      resolve(root, 'config/destinations', destination + '.yaml'),
      (await readFile(resolve(root, 'config/destinations', destination + '.yaml'), 'utf8'))
        .replace(/\r\n/g, '\n')
        .replace(
          /  secrets:\n(?:    .*\n)+/,
          '  secrets:\n    provider: aws-secrets-manager\n    secretId: fixture-application-secret\n',
        ),
    );
    response = await post(destination);
    assert.equal(response.status, 200);
    metadata = await response.json();
    if (destination === 'local') {
      assert.ok(Array.isArray(metadata.references));
      assert.ok(Array.isArray(metadata.referenceWarnings));
      delete metadata.references;
      delete metadata.referenceWarnings;
    }
    assert.deepEqual(
      metadata,
      destination === 'local'
        ? {
            provider: 'file',
            environment: 'dev',
            configured: true,
            file: resolve(root, '.local/local/secrets.enc.json'),
          }
        : {
            provider: 'aws-secrets-manager',
            environment: 'dev',
            secretId: 'fixture-application-secret',
          },
    );
    await writeFile(
      resolve(root, 'config/destinations', destination + '.yaml'),
      'services:\n  secrets:\n    provider: unsupported\n',
    );
    assert.equal((await post(destination)).status, destination === 'local' ? 200 : 409);
  }
  assert.equal(secretReads, 0);
});
