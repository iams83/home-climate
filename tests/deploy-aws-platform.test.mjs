import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { checkAwsReview } from '../utils/deploy-assistant/aws-review.mjs';
import { createAwsPlatformController } from '../utils/deploy-assistant/aws-platform.mjs';
import { publicEnvironment } from '../utils/deploy-assistant/local-runtime.mjs';
import { writeConfiguration } from './config-fixture.mjs';
import { awsDiagnostic } from '../utils/deploy-assistant/aws-diagnostics.mjs';

const account = '111122223333',
  revision = 'a'.repeat(40),
  project = 'fixture';
const template = { Resources: { Fixture: { Type: 'AWS::S3::Bucket' } } };
const missing = () =>
  Object.assign(new Error('fixture-private-error'), {
    stderr: 'ValidationError: Stack does not exist',
  });
async function fixture(t, environment = 'main') {
  const root = await mkdtemp(resolve(tmpdir(), 'aws-platform-test-'));
  t.after(async () => {
    assert.ok(root.startsWith(resolve(tmpdir()) + sep) && root.includes('aws-platform-test-'));
    await rm(root, { recursive: true, force: true });
  });
  await writeConfiguration(root);
  await mkdir(resolve(root, 'apps/backend/src'), { recursive: true });
  const state = { environment, context: environment + '-context' };
  const config = {
    project: { name: project },
    infrastructure: { aws: { accountId: account, region: 'eu-west-1' } },
  };
  const profile = { 'credentials.profile': 'fixture-sso' },
    calls = [],
    checks = [];
  let exists = false,
    status = 'CREATE_COMPLETE',
    remoteTemplate = template,
    failure = false,
    hold,
    started;
  const ready = new Promise((done) => {
    started = done;
  });
  const effective = async () => ({ valid: true, config, tentative: true });
  const execute = async (file, args, options) => {
    calls.push({ file, args, options });
    if (file === 'aws') {
      if (args.some((arg) => arg.endsWith('-certificate'))) throw missing();
      if (!exists) throw missing();
      if (args.includes('get-template')) return { stdout: JSON.stringify(remoteTemplate) };
      if (args.includes('describe-stack-events'))
        return {
          stdout: JSON.stringify([
            {
              time: '2026-11-02T22:35:40.000Z',
              resource: 'Fixture',
              type: 'AWS::S3::Bucket',
              status,
            },
          ]),
        };
      assert.ok(args.includes('describe-stacks'));
      return {
        stdout: JSON.stringify({
          id: `arn:aws:cloudformation:eu-west-1:${account}:stack/${project}-${environment}-platform/fixture-id`,
          status,
          project,
          environment,
        }),
      };
    }
    if (args[0].endsWith('entry.js')) {
      const artifacts = {};
      for (const layer of ['platform', 'foundation', 'certificate', 'application']) {
        const name = `${project}-${environment}-${layer}`;
        artifacts[name] = {
          type: 'aws:cloudformation:stack',
          environment: `aws://${account}/${layer === 'certificate' ? 'us-east-1' : 'eu-west-1'}`,
          properties: { templateFile: name + '.template.json' },
        };
        await writeFile(
          resolve(options.env.CDK_OUTDIR, name + '.template.json'),
          JSON.stringify(template),
        );
      }
      await writeFile(
        resolve(options.env.CDK_OUTDIR, 'manifest.json'),
        JSON.stringify({ artifacts }),
      );
    }
    if (args.includes('deploy')) {
      started();
      if (hold) await hold(options.signal);
      if (failure) throw new Error('fixture-private-CDK-output');
      exists = true;
    }
    return {
      stdout: args.includes('diff')
        ? 'Number of stacks with differences: 0'
        : 'fixture-private-command-output',
    };
  };
  const base = {
    root,
    state,
    effective,
    profile: () => profile,
    env: publicEnvironment(),
    execute,
  };
  let receipt = (
    await checkAwsReview({
      ...base,
      identity: async () => {},
      repository: async () => ({ source: { revision } }),
    })
  ).record;
  const create = (extra = {}) => {
    const controller = createAwsPlatformController({
      ...base,
      getReview: (id) => (id === receipt.id ? receipt : undefined),
      guard: async (context) => assert.equal(context, state.context),
      check: async (step) => {
        checks.push(step);
        return { source: { revision } };
      },
      ...extra,
    });
    t.after(() => controller.close());
    return controller;
  };
  calls.length = 0;
  return {
    root,
    state,
    config,
    profile,
    calls,
    execute,
    checks,
    ready,
    create,
    receipt: () => receipt,
    request: () => ({ state, review: receipt.id, confirmation: 'confirmed' }),
    remote: (value, nextStatus = status, body = remoteTemplate) => {
      exists = value;
      status = nextStatus;
      remoteTemplate = body;
    },
    hold: (fn) => {
      hold = fn;
    },
    fail: () => {
      failure = true;
    },
    review: async () => {
      receipt = (
        await checkAwsReview({
          ...base,
          identity: async () => {},
          repository: async () => ({ source: { revision } }),
        })
      ).record;
    },
  };
}
async function settle(controller, state) {
  for (let i = 0; i < 200; i++) {
    const job = await controller.snapshot(state);
    if (!controller.activity().busy || job?.status === 'unknown') return job;
    await delay(5);
  }
  throw new Error('fixture timeout');
}

for (const environment of ['dev', 'main'])
  test(`AWS plataforma ${environment}: despliega solo el ensamblado revisado, guarda ID antes de escribir y no repite peticiones`, async (t) => {
    const f = await fixture(t, environment);
    const controller = f.create({
      env: {
        ...publicEnvironment(),
        AWS_SECRET_ACCESS_KEY: 'fixture-private-key',
        AWS_ENDPOINT_URL: 'fixture-private-endpoint',
        WEB_TEMPLATE_SECRETS_KEY: 'fixture-private-key',
      },
    });
    let release;
    f.hold(async (signal) => {
      const file = resolve(
        f.root,
        `.generated/${environment}/aws/platform/${project}-${account}-eu-west-1.json`,
      );
      const saved = JSON.parse(await readFile(file, 'utf8'));
      assert.equal(saved.id, f.receipt().id);
      await new Promise((done) => {
        release = done;
        signal.addEventListener('abort', done, { once: true });
      });
    });
    const launched = await controller.launch(f.request());
    await f.ready;
    while (!release) await delay(1);
    assert.equal(launched.status, 'running');
    assert.equal((await controller.launch(f.request())).id, launched.id);
    assert.equal(controller.activity().busy, true);
    release();
    const result = await settle(controller, f.state);
    assert.equal(result.status, 'succeeded');
    assert.deepEqual(f.checks, ['identity', 'repository', 'bootstrap']);
    const deployments = f.calls.filter(({ args }) => args.includes('deploy'));
    assert.equal(deployments.length, 1);
    const { args, options } = deployments[0];
    assert.equal(args[2], `${project}-${environment}-platform`);
    assert.equal(args[args.indexOf('--app') + 1], resolve(f.root, f.receipt().assembly));
    assert.ok(args.includes('--exclusively') && args.includes('--no-lookups'));
    assert.equal(args[args.indexOf('--change-set-name') + 1], result.changeSet);
    assert.equal(args[args.indexOf('--profile') + 1], 'fixture-sso');
    assert.equal(options.env.AWS_REGION, 'eu-west-1');
    for (const name of ['AWS_SECRET_ACCESS_KEY', 'AWS_ENDPOINT_URL', 'WEB_TEMPLATE_SECRETS_KEY'])
      assert.equal(options.env[name], undefined);
    assert.equal(options.windowsHide, true);
    assert.doesNotMatch(JSON.stringify(result), /fixture-private|templateHash/);
    assert.equal(result.events[0].resource, 'Fixture');
    assert.equal(result.eventDiagnostic, undefined);
    assert.ok(
      f.calls.some(
        ({ args }) =>
          args.includes('describe-stack-events') &&
          !args.some((value) => value.includes('StatusReason')),
      ),
    );
    assert.equal((await controller.launch(f.request())).id, launched.id);
    assert.equal(f.calls.filter(({ args }) => args.includes('deploy')).length, 1);
  });

test('AWS plataforma: rechaza revisión omitida, confirmación ausente y cambios locales/remotos antes de escribir', async (t) => {
  for (const change of [
    'missing',
    'confirmation',
    'context',
    'source',
    'profile',
    'configuration',
    'assembly',
    'remote',
    'busy-stack',
  ]) {
    await t.test(change, async (t) => {
      const f = await fixture(t),
        controller = f.create(),
        request = f.request();
      if (change === 'missing') request.review = '11111111-2222-3333-4444-555555555555';
      if (change === 'confirmation') delete request.confirmation;
      if (change === 'context') request.state = { ...f.state, context: 'other-context' };
      if (change === 'source')
        await writeFile(resolve(f.root, 'apps/backend/src/changed.ts'), '// changed');
      if (change === 'profile') f.profile['credentials.profile'] = 'another-profile';
      if (change === 'configuration') f.config.project.name = 'other-project';
      if (change === 'assembly')
        await writeFile(resolve(f.root, f.receipt().assembly, 'manifest.json'), '{}');
      if (change === 'remote') f.remote(true);
      if (change === 'busy-stack') f.remote(true, 'UPDATE_IN_PROGRESS');
      await assert.rejects(controller.launch(request));
      assert.equal(f.calls.filter(({ args }) => args.includes('deploy')).length, 0);
      assert.equal(controller.activity().busy, false);
    });
  }
});

test('AWS plataforma: error CDK, rollback o plantilla ajena no acreditan éxito ni revelan salida', async (t) => {
  for (const kind of ['command', 'rollback', 'template'])
    await t.test(kind, async (t) => {
      const f = await fixture(t),
        controller = f.create();
      if (kind === 'command') f.fail();
      if (kind === 'rollback')
        f.hold(async () => {
          f.remote(true, 'ROLLBACK_COMPLETE');
        });
      if (kind === 'template')
        f.hold(async () => {
          f.remote(true, 'CREATE_COMPLETE', { Resources: {} });
        });
      await controller.launch(f.request());
      const result = await settle(controller, f.state);
      assert.equal(result.status, 'failed');
      assert.doesNotMatch(JSON.stringify(result), /fixture-private/);
      assert.equal(f.calls.filter(({ args }) => args.includes('deploy')).length, 1);
    });
});

test('AWS plataforma: reinicio recupera el ID y observa CloudFormation sin reenviar CDK', async (t) => {
  const f = await fixture(t),
    first = f.create();
  f.hold(async (signal) => {
    f.remote(true, 'CREATE_IN_PROGRESS');
    await new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(new Error('fixture-private-abort')), {
        once: true,
      }),
    );
  });
  const launched = await first.launch(f.request());
  await f.ready;
  await first.close();
  const recovered = f.create({ getReview: () => undefined });
  assert.equal(
    (await recovered.launch(f.request())).id,
    launched.id,
    'Repetir solicitud no exige ni ejecuta otra revisión',
  );
  const running = await recovered.snapshot(f.state);
  assert.equal(running.id, launched.id);
  assert.equal(running.status, 'running');
  await assert.rejects(
    recovered.launch({ ...f.request(), review: '11111111-2222-3333-4444-555555555555' }),
    /sin resolver/,
  );
  f.remote(true, 'CREATE_COMPLETE');
  const complete = await recovered.snapshot(f.state);
  assert.equal(complete.status, 'succeeded');
  assert.equal(recovered.activity().busy, false);
  assert.equal(f.calls.filter(({ args }) => args.includes('deploy')).length, 1);
});

test('AWS plataforma: fallos de identidad, Git o bootstrap impiden toda escritura', async (t) => {
  for (const step of ['identity', 'repository', 'bootstrap'])
    await t.test(step, async (t) => {
      const f = await fixture(t);
      const controller = f.create({
        check: async (id) => {
          if (id === step) throw new Error('fixture-prerequisite-failure');
          return { source: { revision } };
        },
      });
      await assert.rejects(controller.launch(f.request()));
      assert.equal(controller.activity().busy, false);
      assert.equal(f.calls.filter(({ args }) => args.includes('deploy')).length, 0);
    });
});

test('AWS plataforma: consulta fallida conserva la incertidumbre y permite recuperar sin reenviar', async (t) => {
  const f = await fixture(t);
  let offline = false;
  const controller = f.create({
    execute: async (file, args, options) => {
      if (offline && file === 'aws') throw new Error('fixture-private-network');
      return f.execute(file, args, options);
    },
  });
  f.hold(async () => {
    f.remote(true, 'UPDATE_IN_PROGRESS');
    offline = true;
  });
  await controller.launch(f.request());
  const uncertain = await settle(controller, f.state);
  assert.equal(uncertain.status, 'unknown');
  assert.doesNotMatch(JSON.stringify(uncertain), /fixture-private/);
  await assert.rejects(
    controller.launch({ ...f.request(), review: '11111111-2222-3333-4444-555555555555' }),
    /sin resolver/,
  );
  offline = false;
  f.remote(true, 'UPDATE_COMPLETE');
  assert.equal((await controller.snapshot(f.state)).status, 'succeeded');
  assert.equal(f.calls.filter(({ args }) => args.includes('deploy')).length, 1);
});

test('AWS plataforma: un stack ajeno y un registro manipulado no se adoptan', async (t) => {
  const f = await fixture(t);
  f.remote(true);
  const alien = f.create({
    execute: async (file, args, options) => {
      const result = await f.execute(file, args, options);
      if (args.includes('describe-stacks'))
        return {
          stdout: JSON.stringify({ ...JSON.parse(result.stdout), project: 'other-project' }),
        };
      return result;
    },
  });
  await assert.rejects(alien.launch(f.request()), /sin identidad válida/);
  assert.equal(f.calls.filter(({ args }) => args.includes('deploy')).length, 0);
  f.remote(false);
  const controller = f.create();
  await controller.launch(f.request());
  await settle(controller, f.state);
  const path = resolve(f.root, `.generated/main/aws/platform/${project}-${account}-eu-west-1.json`);
  const record = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify({ ...record, unexpected: 'fixture-never-expose' }));
  const recovered = f.create();
  await assert.rejects(recovered.snapshot(f.state), /validar el registro/);
});

test('AWS plataforma: CREATE_COMPLETE con verificación fallida conserva el estado y se recupera sin desplegar', async (t) => {
  for (const [cause, code] of [
    [{ killed: true, code: 1 }, 'TIMEOUT'],
    [
      {
        stderr: 'An error occurred (AccessDenied) when calling GetTemplate: fixture-private-value',
        code: 254,
      },
      'ACCESS_DENIED',
    ],
    [
      {
        stderr: 'An error occurred (ExpiredToken) when calling GetTemplate: fixture-private-value',
        code: 254,
      },
      'SESSION_EXPIRED',
    ],
  ])
    await t.test(code, async (t) => {
      const f = await fixture(t);
      let failing = false;
      const controller = f.create({
        execute: async (file, args, options) => {
          if (failing && args.includes('get-template'))
            throw Object.assign(new Error('fixture-private-error'), cause);
          return f.execute(file, args, options);
        },
      });
      f.hold(async () => {
        f.remote(true, 'CREATE_COMPLETE');
        failing = true;
      });
      const initial = await controller.launch(f.request());
      const uncertain = await settle(controller, f.state);
      assert.equal(uncertain.status, 'unknown');
      assert.equal(uncertain.cloudFormationStatus, 'CREATE_COMPLETE');
      assert.match(uncertain.message, /terminó; falta verificar la plantilla/);
      assert.equal(uncertain.diagnostic.operation, 'GetTemplate');
      assert.equal(uncertain.diagnostic.code, code);
      assert.doesNotMatch(JSON.stringify(uncertain), /fixture-private/);
      assert.equal(uncertain.events[0].resource, 'Fixture');
      failing = false;
      const recovered = await controller.snapshot(f.state);
      assert.equal(recovered.id, initial.id);
      assert.equal(recovered.status, 'succeeded');
      assert.equal(recovered.diagnostic, undefined);
      assert.equal(f.calls.filter(({ args }) => args.includes('deploy')).length, 1);
    });
});

test('AWS plataforma: clasificación de errores y eventos acotados no publican mensajes originales', async (t) => {
  for (const [cause, code] of [
    [{ stderr: 'AccessDenied fixture-private' }, 'ACCESS_DENIED'],
    [{ stderr: 'Unable to locate credentials fixture-private' }, 'NO_CREDENTIALS'],
    [{ stderr: 'Could not connect to endpoint fixture-private' }, 'NETWORK'],
    [{ stderr: 'ThrottlingException fixture-private' }, 'THROTTLED'],
    [{ stderr: 'ValidationError fixture-private' }, 'VALIDATION_ERROR'],
    [{ code: 'ENOENT' }, 'CLI_NOT_FOUND'],
    [{ stderr: 'fixture-private' }, 'COMMAND_FAILED'],
  ]) {
    const diagnostic = awsDiagnostic(cause, 'CdkDeploy');
    assert.equal(diagnostic.code, code);
    assert.doesNotMatch(JSON.stringify(diagnostic), /fixture-private/);
  }
  const f = await fixture(t);
  const controller = f.create({
    execute: async (file, args, options) => {
      if (args.includes('describe-stack-events'))
        return {
          stdout: JSON.stringify([
            {
              time: '2026-11-02T22:35:40.000Z',
              resource: 'Fixture',
              type: 'AWS::S3::Bucket',
              status: 'CREATE_COMPLETE',
              reason: 'fixture-private-value',
            },
          ]),
        };
      return f.execute(file, args, options);
    },
  });
  await controller.launch(f.request());
  const completed = await settle(controller, f.state);
  assert.equal(
    completed.status,
    'succeeded',
    'El diagnóstico de eventos no invalida la verificación de plantilla',
  );
  assert.equal(completed.eventDiagnostic.operation, 'DescribeStackEvents');
  assert.equal(completed.events, undefined);
  assert.doesNotMatch(JSON.stringify(completed), /fixture-private/);
});

test('AWS plataforma: otra revisión de la misma plantilla reconoce el trabajo previo sin desplegar ni exigir bootstrap de escritura', async (t) => {
  const f = await fixture(t),
    first = f.create();
  const original = await first.launch(f.request());
  await settle(first, f.state);
  await f.review();
  const review = f.receipt().id;
  assert.notEqual(review, original.id);
  const checks = [];
  const controller = f.create({
    check: async (step) => {
      checks.push(step);
      if (step === 'bootstrap') throw new Error('fixture-bootstrap-unavailable');
      return { source: { revision } };
    },
  });
  const confirmed = await controller.launch(f.request());
  assert.equal(confirmed.id, original.id);
  assert.equal(confirmed.status, 'succeeded');
  assert.equal(confirmed.verifiedReview, review);
  assert.equal(confirmed.verifiedRevision, revision);
  assert.deepEqual(checks, ['identity', 'repository']);
  assert.match(confirmed.message, /sin cambios en AWS/);
  assert.equal(f.calls.filter(({ args }) => args.includes('deploy')).length, 1);
  const recovered = f.create({
    getReview: () => undefined,
    check: () => assert.fail('No repetir comprobaciones del mismo recibo'),
  });
  assert.equal((await recovered.launch(f.request())).verifiedReview, review);
  assert.equal((await recovered.snapshot(f.state)).id, original.id);
  f.remote(true, 'UPDATE_COMPLETE', { Resources: { Other: { Type: 'AWS::S3::Bucket' } } });
  await f.review();
  await assert.rejects(
    controller.launch(f.request()),
    /fixture-bootstrap-unavailable/,
    'Un cambio real conserva la comprobación de bootstrap antes de escribir',
  );
  assert.equal(f.calls.filter(({ args }) => args.includes('deploy')).length, 1);
});
