import test from 'node:test';
import assert from 'node:assert/strict';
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
import { localProfileEnvironment } from '../utils/deploy-assistant/deployment-runtime.mjs';
import { createDinahostingController } from '../utils/deploy-assistant/dinahosting-runtime.mjs';
const state = { environment: 'dev', branch: 'dev', context: 'fixture-context' };
async function fixture(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'yaml-editor-fixture-'));
  t.after(async () => {
    assert.ok(root.startsWith(resolve(tmpdir()) + sep) && root.includes('yaml-editor-fixture-'));
    await rm(root, { recursive: true, force: true });
  });
  for (const dir of [
    'config',
    'config/environments',
    'config/destinations',
    'config/deployments/dev',
    'config/deployments/main',
  ])
    await mkdir(resolve(root, dir), { recursive: true });
  for (const file of [
    'base.yaml',
    'environments/dev.yaml',
    'environments/main.yaml',
    'destinations/local.yaml',
    'destinations/dinahosting.yaml',
    'destinations/aws.yaml',
    'deployments/dev/local.yaml',
    'deployments/main/local.yaml',
    'deployments/dev/dinahosting.yaml',
    'deployments/main/dinahosting.yaml',
    'deployments/dev/aws.yaml',
    'deployments/main/aws.yaml',
  ])
    await copyFile(new URL('../config/' + file, import.meta.url), resolve(root, 'config', file));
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
  assert.equal(config.services.database.provider, 'nedb');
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
  assert.equal(publicState.configurationVersion, 2);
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
      [`app:\n  publicUrl: https://${hostname}/demo\n  basePath: /demo\n`, /CloudFront/],
      ['app:\n  publicUrl: https://other.example.invalid\n  basePath: /\n', /subdominio/],
      [`app:\n  publicUrl: https://${hostname}:8443\n  basePath: /\n`, /CloudFront/],
      [
        `app:\n  publicUrl: https://${hostname}\n  basePath: /\ninfrastructure:\n  aws:\n    accountId: '111122223333'\n`,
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
    const version = loaded.files[3].version;
    const saved = await (
      await post('/api/configuration/save', {
        environment,
        reference: loaded.reference,
        id: 'deployment',
        version,
        content: `app:\n  publicUrl: https://${hostname}\n  basePath: /\n`,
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
    [
      '/private/private.yaml',
      Buffer.from(
        'app:\n  publicUrl: https://dev.example.invalid/demo\n  basePath: /demo\nservices:\n  secrets:\n    file: /private/runtime.enc.json\n',
      ),
    ],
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
        '\nservices:\n  database:\n    provider: mysql\n    connectionSecret: mysql.connection\n    database: fixture\n',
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
test('YAML privado: selección explícita, traslado como borrador y runtime sin overrides de despliegue', async (t) => {
  const root = await fixture(t),
    editor = createRuntimeConfiguration({ root }),
    path = resolve(root, '.local/local/private.yaml');
  await mkdir(resolve(root, '.local/local'), { recursive: true });
  await writeFile(
    path,
    'services:\n  auth:\n    provider: google\n    clientId: PUBLIC_FAKE_CLIENT\n    clientSecret: google.clientSecret\n',
  );
  let loaded = await editor.load('local', state);
  assert.equal(loaded.files[4].selected, false);
  editor.setProfile('local', 'dev', { 'config.privatefile': path });
  loaded = await editor.load('local', state);
  const migrated = editor.migration('local', state, loaded.files, {
    'runtime.port': '4555',
    'app.publicurl': 'http://127.0.0.1:4555',
    'files.directorypath': 'work',
  });
  assert.match(migrated, /PUBLIC_FAKE_CLIENT/);
  assert.match(migrated, /4555/);
  assert.doesNotMatch(await readFile(path, 'utf8'), /4555/);
  assert.equal(
    (
      await editor.preview('local', state, {
        ...loaded,
        drafts: JSON.stringify({ ...drafts(loaded), private: migrated }),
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
  assert.equal(result.config.services.secrets.file, '/private/runtime.enc.json');
  assert.equal(result.config.services.files.directory, '/app/dev/.local/dev/dinahosting/files');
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
  const profile = {
    'config.privatefile': '/private/private.yaml',
    'sftp.uri': 'sftp://fi%40xture:fictional%3Ap%40ss%2Fword@sftp.example.invalid:2222/app/%64ev',
    'sftp.fingerprint': 'SHA256:' + 'a'.repeat(43),
  };
  assert.equal((await post('/api/deployment/profile', profile)).status, 200);
  assert.equal((await remote.snapshot()).targets[0].configurationReady, false);
  await assert.rejects(remote.secrets({ target: 'dev' }), /Carga y valida las capas/);
  const loaded = await (await post('/api/configuration/load', {})).json();
  assert.equal(loaded.valid, true);
  assert.match(loaded.files[4].version, /^[a-f0-9]{64}$/);
  assert.equal(transport.connection.username, 'fi@xture');
  assert.equal(transport.connection.password, 'fictional:p@ss/word');
  assert.equal(transport.connection.port, 2222);
  assert.doesNotMatch(JSON.stringify(loaded), /fictional:p@ss|sftp:\/\//);
  assert.equal((await remote.snapshot()).targets[0].url, 'https://dev.example.invalid/demo');
  const content =
    'app:\n  publicUrl: https://dev.example.invalid/updated\n  basePath: /updated\nservices:\n  secrets:\n    file: /private/runtime.enc.json\n';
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
  assert.equal((await remote.snapshot()).targets[0].secretFile, '/private/runtime.enc.json');
  remote.runtimeConfiguration({ url: 'https://dev.example.invalid', fileSecrets: false });
  await assert.rejects(remote.secrets({ target: 'dev' }), /no utiliza secretos en fichero/);
});
