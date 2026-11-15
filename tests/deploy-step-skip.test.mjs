import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

test('UI AWS: planes incrementales, comprobaciones reales, omisiones y pasos pendientes sin simulaciones', async () => {
  const source = await readFile(
    new URL('../utils/deploy-assistant/app.ts', import.meta.url),
    'utf8',
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const app = { innerHTML: '' },
    listeners = {},
    timers = [],
    requests = [],
    checks = [];
  let holdCheck = false,
    failCheck = false,
    releaseCheck;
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
      if (url === '/api/aws/check') {
        const body = JSON.parse(options.body);
        checks.push(body);
        const original = { context: context.context, environment: context.environment };
        if (holdCheck)
          await new Promise((done) => {
            releaseCheck = done;
          });
        return {
          ok: !failCheck,
          json: async () =>
            failCheck
              ? { error: 'Configuración inválida: fixture <error>' }
              : {
                  ...original,
                  ...(body.step === 'identity'
                    ? {
                        identity: {
                          account: '111122223333',
                          region: 'eu-west-1',
                          profile: 'fixture-sso',
                          arn: 'arn:aws:sts::111122223333:assumed-role/Fixture/launcher',
                        },
                      }
                    : {}),
                  ...(body.step === 'repository'
                    ? {
                        source: {
                          repository: 'fixture-owner/fixture-repository',
                          branch: context.environment,
                          revision: 'a'.repeat(40),
                          localBranch: context.branch,
                        },
                      }
                    : {}),
                  ...(body.step === 'bootstrap'
                    ? {
                        prerequisites: {
                          zone: 'fixture.example.com',
                          hostedZoneId: 'ZFIXTURE',
                          toolkits: 'eu-west-1: versión 30 · us-east-1: versión 30',
                        },
                      }
                    : {}),
                  ...(body.step === 'review'
                    ? {
                        review: {
                          revision: 'a'.repeat(40),
                          assembly: '.generated/dev/aws/review-fixture',
                          stacks: [
                            {
                              name: 'fixture-dev-platform',
                              region: 'eu-west-1',
                              changed: true,
                              tentative: true,
                              resources: [
                                { action: '+', type: 'AWS::S3::Bucket', id: 'FixtureBucket' },
                              ],
                            },
                          ],
                        },
                      }
                    : {}),
                  messages: [
                    body.step === 'identity'
                      ? 'Principal: arn:aws:sts::111122223333:assumed-role/Fixture/launcher'
                      : 'Comprobación de fixture completada.',
                  ],
                },
        };
      }
      assert.equal(url, '/api/deployment/git-check');
      assert.equal(JSON.parse(options.body).context, context.context);
      requests.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ context: context.context, dirty: context.dirty }) };
    },
  });
  const click = (dataset) =>
    listeners.click({ target: { closest: () => ({ dataset, disabled: false }) } });
  await click({ destination: 'aws', view: 'process' });
  for (const process of ['test', 'install', 'update', 'remove']) {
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
    assert.match(app.innerHTML, /Omitido por el usuario/);
    await click({ destination: 'aws', view: 'history' });
    assert.match(app.innerHTML, /Omitido por el usuario/);
    await click({ destination: 'aws', view: 'process' });
  }
  await click({ process: 'install' });
  await click({ step: '3' });
  await click({ action: 'run' });
  assert.equal(checks.at(-1).step, 'repository');
  await click({ step: '3' });
  assert.ok(app.innerHTML.includes('<dd><code>' + 'a'.repeat(40)));
  failCheck = true;
  await click({ action: 'run' });
  assert.ok(!app.innerHTML.includes('<dd><code>' + 'a'.repeat(40)));
  failCheck = false;
  await click({ action: 'run' });
  await click({ step: '4' });
  await click({ action: 'skip' });
  await click({ action: 'run' });
  assert.equal(checks.at(-1).step, 'review');
  assert.match(app.innerHTML, /<h2>Revisar pruebas, síntesis y cambios/);
  assert.match(app.innerHTML, /FixtureBucket/);
  assert.match(app.innerHTML, /Provisional: catálogo o certificado pendiente/);
  failCheck = true;
  await click({ action: 'run' });
  assert.doesNotMatch(app.innerHTML, /FixtureBucket/);
  failCheck = false;
  await click({ action: 'run' });
  await click({ action: 'skip' });
  await click({ step: '5' });
  assert.doesNotMatch(app.innerHTML, /FixtureBucket/);
  await click({ process: 'test' });
  await click({ step: '1' });
  holdCheck = true;
  const running = click({ action: 'run' });
  await new Promise(setImmediate);
  assert.match(app.innerHTML.match(/<button[^>]*data-action="skip"[^>]*>/)[0], /disabled/);
  await click({ action: 'skip' });
  releaseCheck();
  await running;
  holdCheck = false;
  assert.equal(checks.at(-1).step, 'dependencies');
  assert.match(app.innerHTML, /Comprobado/);
  assert.doesNotMatch(app.innerHTML, /Completado · simulado|0 errores demo|9f8e7d6/);
  await click({ action: 'run' });
  assert.equal(checks.at(-1).step, 'identity');
  assert.match(app.innerHTML, /111122223333 · perfil fixture-sso/);
  await click({ step: '2' });
  assert.match(app.innerHTML, /arn:aws:sts::111122223333:assumed-role\/Fixture\/launcher/);
  failCheck = true;
  await click({ action: 'run' });
  assert.doesNotMatch(app.innerHTML, /111122223333 · perfil fixture-sso/);
  assert.doesNotMatch(
    app.innerHTML,
    /<dd><code>arn:aws:sts::111122223333:assumed-role\/Fixture\/launcher/,
  );
  assert.match(app.innerHTML, /Pendiente de comprobar con STS/);
  failCheck = false;
  await click({ action: 'run' });
  await click({ action: 'run' });
  assert.equal(checks.at(-1).step, 'bootstrap');
  await click({ step: '3' });
  assert.match(app.innerHTML, /<dd><code>fixture.example.com/);
  failCheck = true;
  await click({ action: 'run' });
  assert.doesNotMatch(app.innerHTML, /<dd><code>fixture.example.com/);
  failCheck = false;
  await click({ action: 'run' });
  await click({ step: '3' });
  await click({ action: 'skip' });
  await click({ step: '3' });
  assert.doesNotMatch(app.innerHTML, /<dd><code>fixture.example.com/);
  await click({ step: '4' });
  // The next step remains pending and cannot be marked complete by a timer.
  assert.match(app.innerHTML.match(/<button[^>]*data-action="run"[^>]*>/)[0], /disabled/);
  const count = checks.length;
  await click({ action: 'run' });
  assert.equal(checks.length, count);
  assert.match(toast.textContent, /pendiente de implementación/);
  await click({ step: '1' });
  failCheck = true;
  await click({ action: 'run' });
  assert.match(app.innerHTML, /role="alert">Configuración inválida: fixture &lt;error&gt;/);
  assert.ok(!app.innerHTML.includes('fixture <error>'));
  failCheck = false;
  // A late response cannot restore progress after a checkout change.
  holdCheck = true;
  const stale = click({ action: 'run' });
  await new Promise(setImmediate);
  context.context = 'another-checkout';
  releaseCheck();
  await stale;
  holdCheck = false;
  assert.doesNotMatch(app.innerHTML, /<small>Comprobado<\/small>/);
  await click({ action: 'reset' });
  assert.doesNotMatch(app.innerHTML, /Omitido por el usuario/);
  assert.equal(requests.length, 0, 'AWS no duplica el consentimiento Git local');
  await click({ process: 'install' });
  assert.doesNotMatch(app.innerHTML, /Comprobar que Git está limpio/);
  assert.match(app.innerHTML, /Comprobar Git y rama remota/);
  context.dirty = true;
  context.context = 'dirty-context';
  await click({ process: 'install' });
  for (const step of ['0', '1', '2']) {
    await click({ step });
    await click({ action: 'skip' });
  }
  await click({ step: '3' });
  failCheck = true;
  await click({ action: 'run' });
  assert.equal(checks.at(-1).step, 'repository');
  assert.equal(modal.open, false, 'Git sucio no ofrece consentimiento para una publicación AWS');
  assert.match(app.innerHTML, /role="alert"/);
  assert.equal(requests.length, 0);
});

test('UI AWS: permite seleccionar el perfil CLI sin pedir credenciales', async () => {
  const source = await readFile(
    new URL('../utils/deploy-assistant/deployment.ts', import.meta.url),
    'utf8',
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports,
    require: () => ({
      unifiedSource: () => ({ unlocked: () => false }),
    }),
  });
  let html = exports.renderDeploymentConfiguration('aws');
  assert.match(html, /name="credentials.profile"[^>]*value="default"/);
  assert.ok(!html.includes('Configura el acceso SFTP'));
  assert.ok(!html.includes('name="credentials.rolearn"'));
  await exports.updateDeploymentProfile('aws', {
    'credentials.profile': 'fixture-sso',
  });
  html = exports.renderDeploymentConfiguration('aws');
  assert.match(html, /name="credentials.profile"[^>]*value="fixture-sso"/);
  assert.ok(!html.includes('name="credentials.rolearn"'));
  assert.ok(!html.includes('name="credentials.sessionname"'));
  assert.match(html, /roles y sus sesiones se configuran en ese perfil/);
  for (const destination of ['local', 'dinahosting'])
    assert.ok(
      !exports.renderDeploymentConfiguration(destination).includes('name="credentials.profile"'),
    );
});
