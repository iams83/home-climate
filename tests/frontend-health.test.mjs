import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { PlatformClient } from '../packages/extension-api/dist/frontend.js';

const require = createRequire(import.meta.url);
async function component(fetcher, realLit = false, browser = {}) {
  const source = (
    await readFile(new URL('../modules/demo/src/frontend.ts', import.meta.url), 'utf8')
  ).replaceAll('import.meta.url', JSON.stringify('https://example.test/demo/assets/app.js'));
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  let App;
  runInNewContext(code, {
    exports: {},
    URL,
    AbortSignal,
    setTimeout,
    clearTimeout,
    ...browser,
    fetch: fetcher,
    customElements: {
      define(_name, value) {
        App = value;
        if (realLit) App.finalize();
      },
    },
    require(name) {
      if (name === 'lit')
        return {
          LitElement: realLit
            ? require('lit').LitElement
            : class {
                disconnectedCallback() {}
              },
          unsafeCSS: (x) => x,
          html: (_strings, ...values) => values,
        };
      if (name.endsWith('?raw')) return { default: '' };
      if (name === './external-template.js')
        return { externalTemplate: () => (bindings) => bindings };
      return require(name);
    },
  });
  const app = new App();
  const client = new PlatformClient('/demo/api', fetcher);
  await client.refreshSession().catch(() => {});
  app.context = { client, publicConfiguration: {}, project: 'fixture', basePath: '/demo' };
  return app;
}

test('demo WebSocket: espera el eco, respeta el montaje, reconecta y descarta mensajes después de salir', async (t) => {
  const sockets = [];
  class Socket {
    static OPEN = 1;
    readyState = 0;
    sent = [];
    constructor(url) {
      this.url = String(url);
      sockets.push(this);
    }
    send(message) {
      this.sent.push(message);
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
    open() {
      this.readyState = 1;
      this.onopen();
    }
    message(data) {
      this.onmessage({ data });
    }
  }
  const app = await component(
    async (url) => {
      if (url.endsWith('/auth/session'))
        return Response.json({ authenticated: true, csrfToken: 'fixture' });
      if (url.endsWith('/hello'))
        return Response.json({
          message: 'Hola',
          project: 'fixture',
          environment: 'dev',
          destination: 'local',
          revision: 'fixture',
        });
      if (url.endsWith('/health'))
        return Response.json({
          ok: true,
          revision: 'fixture',
          resources: { secrets: 'OK', database: 'OK', files: 'OK', auth: 'OK' },
        });
      return Response.json({ text: '', revision: 0 });
    },
    false,
    { WebSocket: Socket, location: { href: 'https://example.test/demo/' } },
  );
  t.after(() => app.stopEcho());
  app.isConnected = true;
  await app.load();
  const first = sockets[0];
  assert.equal(first.url, 'wss://example.test/demo/api/product/echo/ws');
  assert.equal(app.render().echoStatus, 'Conectando…');
  first.open();
  app.render().echoInput({ target: { value: '<b>Hola</b>' } });
  let prevented = false;
  app.render().sendEcho({
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.deepEqual(first.sent, ['<b>Hola</b>']);
  assert.equal(app.render().echoResponse, '', 'No dibujar un eco optimista');
  assert.equal(app.render().echoSendDisabled, true);
  first.message('<b>Hola</b>');
  assert.equal(app.render().echoResponse, '<b>Hola</b>');
  assert.equal(app.render().echoSendDisabled, false);
  first.close();
  assert.equal(app.render().echoRetryHidden, false);
  app.render().reconnectEcho();
  const second = sockets[1];
  second.open();
  first.message('respuesta anterior');
  assert.equal(app.render().echoResponse, '');
  app.clearSession();
  second.message('respuesta privada tardía');
  assert.equal(second.readyState, 3);
  assert.equal(app.render().echoResponse, '');
  assert.equal(app.render().echoMessage, '');
  app.session = { authenticated: true };
  app.hello = { ...app.hello, destination: 'aws' };
  app.connectEcho();
  assert.equal(sockets.length, 2);
  assert.match(app.render().echoStatus, /requiere el servidor Node/);
  app.hello = { ...app.hello, destination: 'local' };
  app.connectEcho();
  sockets[2].open();
  app.disconnectedCallback();
  assert.equal(sockets[2].readyState, 3);
});

test('frontend: las respuestas actualizan los accesores reactivos de Lit con campos ES2022', async () => {
  const app = await component(
    async (url) =>
      url.endsWith('/health')
        ? Response.json({
            ok: true,
            revision: 'fixture',
            resources: { secrets: 'OK', files: 'OK', database: 'OK', auth: 'OK' },
          })
        : Response.json({ authenticated: false }),
    true,
  );
  const updates = [];
  const requestUpdate = app.requestUpdate.bind(app);
  app.requestUpdate = (...args) => {
    updates.push(args[0]);
    return requestUpdate(...args);
  };
  await app.loadHealth();
  assert.ok(updates.includes('health'));
  assert.ok(updates.includes('healthChecking'));
  assert.equal(Object.hasOwn(app, 'health'), false);
  assert.equal(app.render().healthSummary, 'Todos los recursos están disponibles.');
});

test('frontend: oculta controles opcionales y no intenta leer ficheros desactivados', async () => {
  const calls = [];
  const app = await component(async (url) => {
    calls.push(url);
    if (url.endsWith('/auth/session'))
      return Response.json({ authenticated: true, csrfToken: 'fixture' });
    if (url.endsWith('/hello'))
      return Response.json({
        message: 'Hola',
        project: 'fixture',
        environment: 'dev',
        destination: 'local',
        revision: 'fixture',
      });
    if (url.endsWith('/health'))
      return Response.json({
        ok: true,
        revision: 'fixture',
        resources: { secrets: 'OK', database: 'OK', files: 'DISABLED', auth: 'OK' },
      });
    if (url.endsWith('/note')) return Response.json({ text: 'nota', revision: 1 });
    assert.fail('No debe leer ' + url);
  });
  app.context.capabilities = { database: true, files: false, auth: true };
  await app.load();
  assert.ok(!calls.some((url) => url.endsWith('/file')));
  assert.equal(app.render().fileHidden, true);
  assert.equal(app.render().noteHidden, false);
  assert.equal(app.render().healthFailed, false);
  assert.equal(app.render().notice, 'Comunicación lista.');
  app.context.capabilities = { database: false, files: false, auth: false };
  assert.equal(app.render().authHidden, true);
});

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

async function signedInComponent(handler) {
  return component(async (url, options) => {
    if (url.endsWith('/hello'))
      return Response.json({
        message: 'Hola',
        project: 'fixture',
        environment: 'dev',
        destination: 'local',
        revision: 'fixture',
      });
    if (url.endsWith('/auth/session'))
      return Response.json({
        authenticated: true,
        identity: { issuer: 'https://identity.example.test', subject: 'alice' },
        csrfToken: 'fixture-csrf',
      });
    return handler(url, options);
  });
}

const nextTurn = () => new Promise((done) => setImmediate(done));

test('frontend: un conflicto conserva el borrador y solo guarda sobre la nueva revisión tras elegir', async () => {
  for (const useRemote of [false, true]) {
    let reads = 0;
    const writes = [];
    const app = await signedInComponent(async (url, options) => {
      if (options.method !== 'GET') {
        writes.push(JSON.parse(options.body));
        return writes.length === 1
          ? Response.json({ error: { code: 'REVISION_CONFLICT' } }, { status: 409 })
          : Response.json({ revision: 6 });
      }
      if (url.endsWith('/file')) return Response.json({ text: '' });
      return Response.json(
        ++reads === 1 ? { text: 'original', revision: 3 } : { text: 'remota', revision: 5 },
      );
    });
    await app.loadApplication();
    app.render().noteInput({ target: { value: 'mi borrador' } });
    app.render().saveNote();
    await nextTurn();
    let view = app.render();
    assert.equal(view.note, 'mi borrador');
    assert.equal(view.noteDisabled, true);
    assert.equal(view.noteConflictHidden, false);
    view.saveNote();
    await nextTurn();
    assert.equal(writes.length, 1);
    view.reloadNoteConflict();
    await nextTurn();
    view = app.render();
    assert.equal(view.note, 'mi borrador');
    assert.equal(view.noteRemote, 'remota');
    (useRemote ? view.useRemoteNote : view.keepNoteDraft)();
    view = app.render();
    assert.equal(view.note, useRemote ? 'remota' : 'mi borrador');
    assert.equal(view.noteDisabled, false);
    assert.equal(writes.length, 1, 'Elegir no escribe automáticamente');
    view.saveNote();
    await nextTurn();
    assert.deepEqual(writes[1], {
      text: useRemote ? 'remota' : 'mi borrador',
      expectedRevision: 5,
    });
  }
});

test('frontend: un 401 en logout o una escritura limpia todos los datos y permite login', async () => {
  for (const operation of ['logout', 'saveNote', 'saveFile', 'proveSecret']) {
    const app = await signedInComponent(async (url, options) => {
      if (options.method !== 'GET')
        return Response.json({ error: { code: 'AUTH_REQUIRED' } }, { status: 401 });
      return Response.json({ text: 'dato privado ficticio', revision: 3 });
    });
    await app.loadApplication();
    app.proof = 'prueba anterior';
    app.render()[operation]();
    await nextTurn();
    const view = app.render();
    assert.equal(view.authenticated, false);
    assert.equal(view.anonymous, true);
    assert.equal(view.note, '');
    assert.equal(view.file, '');
    assert.equal(view.proof, '');
    assert.equal(view.noteDisabled, true);
    assert.equal(view.fileDisabled, true);
    assert.match(view.notice, /sesión ha caducado/);
    assert.equal(app.revision, 0);
  }
});

test('frontend: un 401 durante las lecturas no permite que otra respuesta restaure datos', async () => {
  let release;
  const pending = new Promise((done) => {
    release = done;
  });
  const app = await signedInComponent(async (url) =>
    url.endsWith('/note')
      ? Response.json({ error: { code: 'AUTH_REQUIRED' } }, { status: 401 })
      : pending,
  );
  const loading = app.loadApplication();
  await nextTurn();
  release(Response.json({ text: 'respuesta anterior' }));
  await loading;
  assert.equal(app.render().authenticated, false);
  assert.equal(app.render().file, '');
  assert.equal(app.render().note, '');
});

test('frontend: una carga parcial conserva el recurso disponible y bloquea el fallido hasta reintentar', async () => {
  for (const failedResource of ['note', 'file']) {
    let failed = true;
    const writes = [];
    const app = await signedInComponent(async (url, options) => {
      const resource = url.split('/').at(-1);
      if (options.method !== 'GET') {
        writes.push({ resource, method: options.method, body: JSON.parse(options.body || '{}') });
        return Response.json(resource === 'note' ? { revision: 8 } : { ok: true });
      }
      if (resource === failedResource && failed)
        return Response.json({ error: { code: 'PROVIDER_UNAVAILABLE' } }, { status: 503 });
      return Response.json(
        resource === 'note'
          ? { text: 'nota existente', revision: 7 }
          : { text: 'fichero existente' },
      );
    });
    await app.loadApplication();
    let view = app.render();
    assert.equal(view.authenticated, true);
    assert.equal(view[failedResource + 'Disabled'], true);
    assert.equal(view[failedResource + 'RetryHidden'], false);
    const available = failedResource === 'note' ? 'file' : 'note';
    assert.equal(view[available + 'Disabled'], false);
    assert.equal(view[available], available === 'note' ? 'nota existente' : 'fichero existente');
    (failedResource === 'note' ? view.saveNote : view.saveFile)();
    if (failedResource === 'file') view.deleteFile();
    await nextTurn();
    assert.deepEqual(writes, [], 'No se escribe ni borra un recurso sin cargar');
    (available === 'note' ? view.saveNote : view.saveFile)();
    await nextTurn();
    assert.equal(
      writes[0].body.text,
      available === 'note' ? 'nota existente' : 'fichero existente',
    );
    failed = false;
    (failedResource === 'note' ? view.retryNote : view.retryFile)();
    await nextTurn();
    view = app.render();
    assert.equal(view[failedResource + 'Disabled'], false);
    assert.equal(view[failedResource + 'RetryHidden'], true);
    assert.equal(
      view[failedResource],
      failedResource === 'note' ? 'nota existente' : 'fichero existente',
    );
    assert.equal(view.notice, 'Comunicación lista.');
    (failedResource === 'note' ? view.saveNote : view.saveFile)();
    await nextTurn();
    const saved = writes.at(-1);
    assert.equal(saved.resource, failedResource);
    assert.equal(
      saved.body.text,
      failedResource === 'note' ? 'nota existente' : 'fichero existente',
    );
    if (failedResource === 'note') assert.equal(saved.body.expectedRevision, 7);
  }
});

test('frontend: no permite escribir durante la lectura inicial y habilita cada recurso al terminar', async () => {
  let releaseNote, releaseFile;
  const note = new Promise((done) => {
    releaseNote = done;
  });
  const file = new Promise((done) => {
    releaseFile = done;
  });
  const writes = [];
  const app = await signedInComponent(async (url, options) => {
    if (options.method !== 'GET') {
      writes.push(url);
      return Response.json({ ok: true });
    }
    return url.endsWith('/note') ? note : file;
  });
  const loading = app.loadApplication();
  try {
    await nextTurn();
    let view = app.render();
    assert.equal(view.authenticated, true);
    assert.equal(view.noteDisabled, true);
    assert.equal(view.fileDisabled, true);
    view.saveNote();
    view.saveFile();
    view.deleteFile();
    await nextTurn();
    assert.deepEqual(writes, []);
    releaseFile(Response.json({ text: 'contenido recibido' }));
    await nextTurn();
    view = app.render();
    assert.equal(view.file, 'contenido recibido');
    assert.equal(view.fileDisabled, false);
    assert.equal(view.noteDisabled, true);
  } finally {
    releaseFile(Response.json({ text: 'contenido recibido' }));
    releaseNote(Response.json({ text: 'nota recibida', revision: 3 }));
    await loading;
  }
  assert.equal(app.render().noteDisabled, false);
});

test('frontend: una respuesta inválida no habilita escrituras; un fichero vacío válido sí', async () => {
  for (const value of [{}, { text: null }, { text: 123 }, { text: '' }]) {
    const writes = [];
    const app = await signedInComponent(async (url, options) => {
      if (options.method !== 'GET') {
        writes.push(JSON.parse(options.body));
        return Response.json({ ok: true });
      }
      return Response.json(url.endsWith('/file') ? value : { text: 'nota', revision: 1 });
    });
    await app.loadApplication();
    const view = app.render();
    assert.equal(view.fileDisabled, value.text !== '');
    view.saveFile();
    await nextTurn();
    assert.deepEqual(writes, value.text === '' ? [{ text: '' }] : []);
  }
});

test('frontend: una lectura pendiente no restaura datos privados después de cerrar sesión', async () => {
  let release;
  const pending = new Promise((done) => {
    release = done;
  });
  const app = await signedInComponent(async (url) => {
    if (url.endsWith('/auth/logout')) return Response.json({ ok: true });
    return pending;
  });
  const loading = app.loadApplication();
  try {
    await nextTurn();
    app.render().logout();
    await nextTurn();
    assert.equal(app.render().authenticated, false);
  } finally {
    release(Response.json({ text: 'respuesta tardía', revision: 1 }));
    await loading;
  }
  assert.equal(app.render().note, '');
  assert.equal(app.render().file, '');
  assert.equal(app.render().noteDisabled, true);
  assert.equal(app.render().fileDisabled, true);
});
