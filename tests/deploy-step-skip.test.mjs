import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { createPlanRunner, isPlanRunning } from './plan-runner.mjs';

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
  let platformJob = null,
    platformComplete = false;
  const platformRequests = [];
  const pipelineRequests = [];
  let publishRetried = false;
  const pipelineExecution = 'aaaaaaaa-2222-3333-4444-555555555555';
  const runtimeName = 'global.demo.signingKey';
  let reviewId = '11111111-2222-3333-4444-555555555555',
    platformFailure = '';
  let gitConsent = '',
    gitReview = 'b'.repeat(64);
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
    addEventListener() {},
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
  };
  const dependency = new Proxy(
    {
      createPlanRunner,
      isPlanRunning,
      unifiedSource: () => ({
        unlocked: () => true,
        dirty: () => false,
        names: () => [runtimeName],
        value: () => '-',
      }),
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
      if (url.startsWith('/api/aws/platform/state?')) {
        if (platformJob && platformComplete)
          platformJob = {
            ...platformJob,
            status: 'succeeded',
            cloudFormationStatus: 'CREATE_COMPLETE',
            message: 'Plataforma verificada.',
            diagnostic: undefined,
          };
        return {
          ok: true,
          json: async () => ({
            job: platformJob,
            context: context.context,
            environment: context.environment,
          }),
        };
      }
      if (url === '/api/aws/platform') {
        const body = JSON.parse(options.body);
        platformRequests.push(body);
        if (platformFailure === 'network') throw new Error('Se perdió la respuesta del envío.');
        if (platformFailure)
          return {
            ok: false,
            json: async () => ({ error: platformFailure, operationStarted: false }),
          };
        assert.equal(body.confirmation, 'confirmed');
        platformJob = {
          id: body.review,
          revision: 'a'.repeat(40),
          stack: 'fixture-dev-platform',
          account: '111122223333',
          region: 'eu-west-1',
          changeSet: 'fixture-change-set',
          status: 'running',
          cloudFormationStatus: 'CREATE_IN_PROGRESS',
          message: 'Creando plataforma.',
        };
        return {
          ok: true,
          json: async () => ({
            job: platformJob,
            context: context.context,
            environment: context.environment,
          }),
        };
      }
      if (url === '/api/aws/pipeline') {
        const body = JSON.parse(options.body);
        pipelineRequests.push(body);
        if (body.operation === 'retry') publishRetried = true;
        return {
          ok: true,
          json: async () => ({
            context: context.context,
            environment: context.environment,
            execution: pipelineExecution,
            ...(body.operation === 'inspect' && { names: [runtimeName] }),
            ...(body.step === 'publish' &&
              !publishRetried && {
                retry: true,
                waiting: 'Publish falló en la ejecución revisada.',
              }),
            ...(body.operation === 'retry' && { waiting: 'Reintento enviado.' }),
          }),
        };
      }
      if (url === '/api/aws/check') {
        const body = JSON.parse(options.body);
        checks.push(body);
        const original = { context: context.context, environment: context.environment };
        if (body.step === 'repository' && context.dirty) {
          if (body.confirmation === 'confirmed' && body.review === gitReview)
            gitConsent = gitReview;
          if (gitConsent !== gitReview)
            return {
              ok: false,
              json: async () => ({
                code: 'GIT_CONFIRMATION_REQUIRED',
                review: gitReview,
                error: 'Git tiene cambios. La versión podría no ser trazable. ¿Quieres continuar?',
              }),
            };
        }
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
                  ...(body.step === 'repository' && body.skip !== 'true'
                    ? {
                        source: {
                          repository: 'fixture-owner/fixture-repository',
                          branch: context.environment,
                          revision: 'a'.repeat(40),
                          localBranch: context.branch,
                          ...(context.dirty
                            ? { dirty: true, workspaceRevision: 'a'.repeat(40) + '-dirty' }
                            : {}),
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
                          id: reviewId,
                          project: 'fixture',
                          account: '111122223333',
                          region: 'eu-west-1',
                          profile: 'fixture-sso',
                          environment: context.environment,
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
  await click({ step: '0' });
  await click({ action: 'run' });
  assert.equal(checks.at(-1).step, 'repository');
  await click({ step: '0' });
  assert.ok(app.innerHTML.includes('<dd><code>' + 'a'.repeat(40)));
  failCheck = true;
  await click({ action: 'run' });
  assert.ok(!app.innerHTML.includes('<dd><code>' + 'a'.repeat(40)));
  failCheck = false;
  await click({ action: 'run' });
  for (const step of ['1', '2', '3']) {
    await click({ step });
    await click({ action: 'skip' });
  }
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
  await click({ step: '6' });
  await click({ action: 'run' });
  assert.equal(modal.open, true);
  assert.match(modal.innerHTML, /Confirmar despliegue/);
  assert.match(modal.innerHTML, /111122223333/);
  assert.equal(platformRequests.length, 0, 'Mostrar el plan no modifica AWS');
  await click({ close: '' });
  assert.equal(platformRequests.length, 0, 'Cancelar no modifica AWS');
  await click({ action: 'run' });
  await click({ action: 'confirm-platform' });
  assert.equal(platformRequests.length, 1);
  assert.match(app.innerHTML, /CREATE_IN_PROGRESS/);
  assert.match(app.innerHTML, /Creando plataforma/);
  platformJob = {
    ...platformJob,
    cloudFormationStatus: 'UPDATE_IN_PROGRESS',
    events: [
      {
        time: '2026-11-02T22:35:40.000Z',
        resource: 'ArtifactsBucket',
        type: 'AWS::S3::Bucket',
        status: 'CREATE_COMPLETE',
      },
    ],
  };
  await click({ action: 'platform-state' });
  assert.match(
    app.innerHTML,
    /CloudFormation UPDATE_IN_PROGRESS:/,
    'Registra cambios sin esperar a que cambie el estado global del trabajo',
  );
  assert.match(app.innerHTML, /Eventos recientes de CloudFormation/);
  assert.match(app.innerHTML, /ArtifactsBucket/);
  platformJob = {
    ...platformJob,
    status: 'unknown',
    cloudFormationStatus: 'CREATE_COMPLETE',
    message: 'La creación terminó; falta verificar la plantilla.',
    diagnostic: { operation: 'GetTemplate', code: 'TIMEOUT' },
  };
  await click({ action: 'platform-state' });
  assert.match(app.innerHTML, /GetTemplate: TIMEOUT/);
  assert.match(app.innerHTML, /terminó; falta verificar/);
  assert.equal(platformRequests.length, 1, 'Una verificación fallida no repite el despliegue');
  platformComplete = true;
  const poll = timers.findLast((timer) => timer.delay === 3000);
  await poll.fn();
  await new Promise(setImmediate);
  assert.match(app.innerHTML, /CREATE_COMPLETE/);
  await click({ action: 'run' });
  assert.equal(platformRequests.length, 1, 'Consultar el mismo trabajo no vuelve a desplegar');
  reviewId = '22222222-3333-4444-5555-666666666666';
  await click({ step: '5' });
  await click({ action: 'run' });
  await click({ step: '6' });
  await click({ action: 'run' });
  platformFailure = 'No se pudo consultar bootstrap CDK en eu-west-1.';
  await click({ action: 'confirm-platform' });
  assert.match(app.innerHTML, /Nuevo despliegue no iniciado/);
  assert.match(app.innerHTML, /Último trabajo registrado · revisión anterior/);
  assert.equal(
    (app.innerHTML.match(/role="alert"/g) || []).length,
    1,
    'El error del intento actual se muestra una sola vez',
  );
  await click({ action: 'platform-state' });
  assert.match(
    app.innerHTML,
    /Nuevo despliegue no iniciado/,
    'Consultar el resultado anterior no borra el error del intento nuevo',
  );
  platformFailure = '';
  platformJob = {
    ...platformJob,
    verifiedReview: reviewId,
    verifiedRevision: 'a'.repeat(40),
    message: 'La plataforma existente coincide con la revisión actual.',
  };
  await click({ action: 'platform-state' });
  assert.doesNotMatch(app.innerHTML, /role="alert"/);
  assert.doesNotMatch(app.innerHTML, /Último trabajo registrado · revisión anterior/);
  await click({ action: 'run' });
  assert.equal(
    platformRequests.length,
    2,
    'Una revisión reconocida sin cambios no vuelve a enviar CDK',
  );
  reviewId = '33333333-4444-5555-6666-777777777777';
  await click({ step: '5' });
  await click({ action: 'run' });
  await click({ step: '6' });
  await click({ action: 'run' });
  platformFailure = 'network';
  await click({ action: 'confirm-platform' });
  assert.match(app.innerHTML, /No se ha confirmado el envío del intento actual/);
  await click({ action: 'run' });
  assert.equal(
    platformRequests.length,
    3,
    'Una respuesta perdida no autoriza reenviar al consultar un trabajo anterior',
  );
  assert.equal(modal.open, false);
  platformFailure = '';
  await click({ step: '5' });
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
  await click({ action: 'run' });
  assert.equal(checks.at(-1).step, 'repository');
  assert.equal(modal.open, true, 'Git es el primer paso y ofrece continuar con cambios');
  assert.match(modal.innerHTML, /podría no ser trazable/);
  const beforeCancel = checks.length;
  await click({ close: '' });
  assert.equal(checks.length, beforeCancel, 'Cancelar no ejecuta ni completa el paso');
  await click({ action: 'run' });
  await click({ action: 'confirm-aws-git' });
  assert.equal(checks.at(-1).confirmation, 'confirmed');
  assert.equal(checks.at(-1).review, gitReview);
  await click({ step: '0' });
  assert.match(app.innerHTML, /-dirty/);
  gitReview = 'c'.repeat(64);
  await click({ action: 'skip' });
  assert.equal(modal.open, true, 'Omitir también exige confirmar los cambios nuevos');
  await click({ action: 'confirm-aws-git' });
  assert.equal(checks.at(-1).skip, 'true');
  assert.match(app.innerHTML, /Omitido por el usuario/);
  await click({ step: '0' });
  gitReview = 'd'.repeat(64);
  await click({ action: 'run' });
  const beforeStale = checks.length;
  context.context = 'changed-after-dialog';
  await click({ action: 'confirm-aws-git' });
  assert.equal(checks.length, beforeStale, 'Una confirmación de otro contexto no se envía');
  assert.equal(requests.length, 0);

  await click({ action: 'reset' });
  platformJob = null;
  platformComplete = false;
  platformFailure = '';
  context.context = 'plan-clean';
  context.dirty = false;
  const beforePlan = checks.length;
  const beforePlatform = platformRequests.length;
  assert.match(app.innerHTML, /data-action="run-aws-plan"[^>]*>.*Ejecutar plan/);
  await click({ action: 'run-aws-plan' });
  assert.deepEqual(
    checks.slice(beforePlan).map(({ step }) => step),
    ['repository', 'configuration', 'dependencies', 'identity', 'bootstrap', 'review'],
  );
  assert.equal(platformRequests.length, beforePlatform);
  assert.match(modal.innerHTML, /Confirmar despliegue/);
  platformComplete = true;
  await click({ action: 'confirm-platform' });
  await new Promise(setImmediate);
  assert.equal(platformRequests.length, beforePlatform + 1);
  assert.match(app.innerHTML, /Ejecuta Preparar los secretos del runtime/);
  assert.deepEqual(
    pipelineRequests.map(({ step }) => step),
    ['connection', 'foundation', 'catalog'],
  );
  assert.equal(pipelineRequests.at(-1).execution, pipelineExecution);
  await click({ action: 'run' });
  assert.deepEqual(
    pipelineRequests.slice(3).map(({ step, operation }) => [step, operation]),
    [
      ['runtime', undefined],
      ['build', undefined],
      ['publish', undefined],
    ],
  );
  assert.equal(pipelineRequests[3].values, undefined);
  assert.match(app.innerHTML, /Reintentar Publish/);
  await click({ action: 'retry-aws-publish' });
  assert.equal(pipelineRequests.at(-1).operation, 'retry');
  assert.equal(pipelineRequests.at(-1).execution, pipelineExecution);
  await click({ action: 'run-aws-plan' });
  assert.equal(pipelineRequests.at(-1).step, 'smoke');
  assert.match(app.innerHTML, /confirma la aceptación funcional/);
  await click({ action: 'run' });
  assert.match(modal.innerHTML, /He comprobado el flujo funcional/);
  await click({ action: 'confirm-aws-acceptance' });
  assert.match(app.innerHTML, /Plan completado/);

  await click({ action: 'reset' });
  platformJob = null;
  context.context = 'plan-dirty';
  context.dirty = true;
  gitReview = 'e'.repeat(64);
  const beforeConsent = checks.length;
  await click({ action: 'run-aws-plan' });
  assert.deepEqual(
    checks.slice(beforeConsent).map(({ step }) => step),
    ['repository'],
  );
  assert.match(app.innerHTML, /Confirma si quieres continuar con cambios locales en Git/);
  await click({ action: 'confirm-aws-git' });
  assert.equal(checks[beforeConsent + 1].review, gitReview);
  assert.equal(checks.at(-1).step, 'review');
  assert.equal(platformRequests.length, beforePlatform + 1);
  await click({ close: '' });

  await click({ action: 'reset' });
  context.dirty = false;
  context.context = 'plan-stop';
  const beforeStop = checks.length;
  holdCheck = true;
  const stopping = click({ action: 'run-aws-plan' });
  await new Promise(setImmediate);
  await click({ action: 'stop-aws-plan' });
  releaseCheck();
  await stopping;
  assert.deepEqual(
    checks.slice(beforeStop).map(({ step }) => step),
    ['repository'],
  );
  assert.match(app.innerHTML, /Secuencia detenida/);
  holdCheck = false;
  failCheck = true;
  const beforeFailure = checks.length;
  await click({ action: 'run-aws-plan' });
  assert.deepEqual(
    checks.slice(beforeFailure).map(({ step }) => step),
    ['configuration'],
  );
  assert.match(app.innerHTML, /role="alert">Configuración inválida: fixture &lt;error&gt;/);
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
  const profiles = { local: {}, dinahosting: {}, aws: {} };
  runInNewContext(outputText, {
    exports,
    require: () => ({
      unifiedSource: () => ({ unlocked: () => false, sync: async () => {} }),
      onSourceChanged: () => {},
    }),
    document: { querySelector: () => null },
    fetch: async (url, options = {}) => {
      const body = options.body ? JSON.parse(options.body) : {};
      if (url.endsWith('/state'))
        return {
          ok: true,
          json: async () => ({
            branch: 'dev',
            environment: 'dev',
            context: 'fixture-dev',
            csrf: 'fixture-csrf',
            configurationVersion: 8,
            profiles,
          }),
        };
      if (url.endsWith('/profile')) {
        profiles[body.destination] = { 'credentials.profile': body['credentials.profile'] };
        return { ok: true, json: async () => ({ ok: true, profile: profiles[body.destination] }) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await exports.refreshDeployment();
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
