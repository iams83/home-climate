import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve, sep } from 'node:path';
import { writeConfiguration } from './config-fixture.mjs';
import { createAssistantServer } from '../utils/deploy-assistant/server.mjs';
import { checkAwsPrerequisite } from '../utils/deploy-assistant/aws-preflight.mjs';
import { LocalError, publicEnvironment } from '../utils/deploy-assistant/local-runtime.mjs';

async function fixture(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'template-aws-preflight-'));
  t.after(async () => {
    assert.ok(root.startsWith(resolve(tmpdir()) + sep));
    assert.ok(root.includes('template-aws-preflight-'));
    await rm(root, { recursive: true, force: true });
  });
  await writeConfiguration(root);
  await writeFile(
    resolve(root, 'config/destinations/aws.yaml'),
    `runtime:
  mode: lambda
services:
  secrets:
    provider: aws-secrets-manager
    secretId: '\${resources.secrets.application}'
  files:
    provider: none
  database:
    provider: none
  auth:
    provider: none
infrastructure:
  aws:
    accountId: '111122223333'
    region: eu-west-1
    dns:
      zoneName: lavandadev.net
      hostedZoneId: ZFIXTURE
    repository:
      owner: fixture-owner
      name: fixture-repository
`,
  );
  return root;
}

async function serverFixture(t, options = {}) {
  const root = await fixture(t);
  let current = { environment: 'main', branch: 'main', context: 'main-context', dirty: false };
  const assistant = createAssistantServer({
    root,
    controller: { activity: () => ({}), close: async () => {} },
    remoteController: { activity: () => ({}), close: async () => {} },
    gitManager: {
      state: async () => current,
      check: async (context) => {
        if (context !== current.context) throw new LocalError('El checkout cambió.');
        return current;
      },
      idle() {},
    },
    ...options,
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const { csrf } = await (await fetch(origin + '/api/deployment/state')).json();
  return {
    root,
    origin,
    csrf,
    change: (state) => (current = state),
    post: (body, headers = {}) =>
      fetch(origin + '/api/aws/check', {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          ...headers,
        },
        body: JSON.stringify({ context: current.context, ...body }),
      }),
  };
}

test('AWS preflight: configura main/dev sin catálogo real, secretos ni llamadas AWS', async (t) => {
  const s = await serverFixture(t, {
    awsExecute: () => assert.fail('La configuración no debe ejecutar AWS CLI'),
  });
  for (const environment of ['main', 'dev']) {
    s.change({ environment, branch: environment, context: environment + '-context' });
    const response = await s.post({ step: 'configuration' });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.environment, environment);
    assert.deepEqual(result.summary, {
      project: 'web-template-project',
      environment,
      account: '111122223333',
      region: 'eu-west-1',
      url: `https://web-template-project${environment === 'dev' ? '-dev' : ''}.lavandadev.net`,
      repository: 'fixture-owner/fixture-repository',
    });
    assert.match(result.messages.join(' '), /Sin catálogo real/);
    assert.ok(!JSON.stringify(result).includes('tentative-'));
    assert.ok(!Object.hasOwn(result, 'config'));
  }
});

test('AWS preflight: marca campos pendientes e incompatibilidades del secreto sin aceptar el paso', async (t) => {
  const s = await serverFixture(t);
  const deployment = resolve(s.root, 'config/deployments/main/aws.yaml');
  const app = 'app:\n  publicUrl: https://web-template-project.lavandadev.net\n';
  await writeFile(
    deployment,
    app +
      "infrastructure:\n  aws:\n    accountId: '000000000000'\n    dns:\n      hostedZoneId: REPLACE_HOSTED_ZONE_ID\n    repository:\n      owner: REPLACE_GITHUB_OWNER\n",
  );
  // The account invariant runs before the placeholder check; keep both environments consistent.
  await writeFile(
    resolve(s.root, 'config/deployments/dev/aws.yaml'),
    "infrastructure:\n  aws:\n    accountId: '000000000000'\n",
  );
  const rejected = await s.post({ step: 'configuration' });
  assert.equal(rejected.status, 400);
  const message = (await rejected.json()).error;
  assert.match(message, /accountId/);
  assert.match(message, /dns.hostedZoneId/);
  assert.match(message, /repository.owner/);
  await writeFile(
    resolve(s.root, 'config/deployments/dev/aws.yaml'),
    'app:\n  publicUrl: https://web-template-project-dev.lavandadev.net\n',
  );
  await writeFile(
    deployment,
    app + 'services:\n  secrets:\n    secretId: fixture-external-secret\n',
  );
  const secret = await s.post({ step: 'configuration' });
  assert.equal(secret.status, 400);
  const error = (await secret.json()).error;
  assert.match(error, /services.secrets.secretId/);
  assert.ok(!error.includes('fixture-external-secret'));
});

test('AWS preflight HTTP: protege contexto, CSRF y campos; no ejecuta pasos pendientes', async (t) => {
  let calls = 0;
  const s = await serverFixture(t, { awsExecute: () => calls++ });
  for (const body of [
    { step: 'platform' },
    { step: 'dependencies', command: 'arbitrary' },
    { step: ['configuration'] },
  ])
    assert.equal((await s.post(body)).status, 400);
  assert.equal((await s.post({ step: 'configuration', context: 'old-context' })).status, 409);
  assert.equal((await s.post({ step: 'configuration' }, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal(
    (await s.post({ step: 'configuration' }, { Origin: 'https://other.example.invalid' })).status,
    403,
  );
  assert.equal(calls, 0);
});

test('AWS preflight: herramientas locales, entorno sin credenciales y errores saneados', async (t) => {
  const root = await fixture(t);
  const options = { root, step: 'dependencies', state: { environment: 'main' } };
  await assert.rejects(checkAwsPrerequisite(options), /Faltan dependencias/);
  for (const file of [
    'package-lock.json',
    'node_modules/typescript/package.json',
    'node_modules/aws-cdk/bin/cdk',
    'utils/deploy-assistant/node_modules/node-pty/package.json',
  ]) {
    await mkdir(dirname(resolve(root, file)), { recursive: true });
    await writeFile(resolve(root, file), '{}');
  }
  const env = {
    ...publicEnvironment(),
    AWS_SECRET_ACCESS_KEY: 'fixture-never-forward',
    WEB_TEMPLATE_PRIVATE_CONFIG: 'fixture-never-read',
  };
  const commands = [];
  const result = await checkAwsPrerequisite({
    ...options,
    env,
    execute: async (command, args, settings) => {
      commands.push(command);
      assert.deepEqual(args, ['--version']);
      assert.equal(settings.env.AWS_SECRET_ACCESS_KEY, undefined);
      assert.equal(settings.env.WEB_TEMPLATE_PRIVATE_CONFIG, undefined);
      assert.equal(settings.windowsHide, true);
      return {
        stdout: command === 'git' ? 'git version 2.50.1.windows.1' : 'aws-cli/2.30.0 Python/3.13',
      };
    },
  });
  assert.deepEqual(commands, ['git', 'aws']);
  assert.match(result.messages.join(' '), /AWS CLI v2: 2.30.0/);
  for (const execute of [
    async () => {
      throw new Error('fixture-private-command-error');
    },
    async () => ({ stdout: 'fixture-private-output' }),
  ])
    await assert.rejects(checkAwsPrerequisite({ ...options, env, execute }), (error) => {
      assert.match(error.message, /No se pudo comprobar Git/);
      assert.ok(!error.message.includes('fixture-private'));
      return true;
    });
});

const caller = {
  Account: '111122223333',
  Arn: 'arn:aws:sts::111122223333:assumed-role/Fixture/launcher',
};
const identityOptions = (extra = {}) => ({
  step: 'identity',
  root: process.cwd(),
  state: { environment: 'main' },
  effective: async () => ({
    valid: true,
    config: {
      infrastructure: { aws: { accountId: caller.Account, region: 'eu-west-1' } },
    },
  }),
  execute: async () => ({ stdout: JSON.stringify(caller) }),
  ...extra,
});

test('AWS identidad HTTP: perfil por entorno, STS proyectado y rechazo de otra cuenta', async (t) => {
  let account = caller.Account;
  let duringQuery = () => {};
  const selected = [];
  const s = await serverFixture(t, {
    awsExecute: async (command, args, settings) => {
      assert.equal(command, 'aws');
      assert.deepEqual(args.slice(0, 2), ['sts', 'get-caller-identity']);
      selected.push(args[args.indexOf('--profile') + 1]);
      assert.equal(args[args.indexOf('--region') + 1], 'eu-west-1');
      assert.ok(args.includes('--no-cli-pager'));
      assert.ok(args.includes('--no-cli-auto-prompt'));
      assert.equal(settings.windowsHide, true);
      duringQuery();
      return {
        stdout: JSON.stringify({
          Account: account,
          Arn: caller.Arn.replace(caller.Account, account),
          Credentials: 'fixture-never-publish',
        }),
      };
    },
  });
  for (const environment of ['main', 'dev']) {
    s.change({ environment, branch: environment, context: environment + '-context' });
    const saved = await fetch(s.origin + '/api/deployment/profile', {
      method: 'POST',
      headers: { Origin: s.origin, 'Content-Type': 'application/json', 'X-CSRF-Token': s.csrf },
      body: JSON.stringify({
        destination: 'aws',
        context: environment + '-context',
        'credentials.profile': 'fixture-' + environment,
      }),
    });
    assert.equal(saved.status, 200);
    const response = await s.post({ step: 'identity' });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual(result.identity, {
      account: caller.Account,
      arn: caller.Arn,
      profile: 'fixture-' + environment,
      region: 'eu-west-1',
    });
    assert.equal(result.environment, environment);
    assert.match(result.messages.join(' '), /no comprueba permisos/);
    assert.ok(!JSON.stringify(result).includes('fixture-never-publish'));
  }
  assert.deepEqual(selected, ['fixture-main', 'fixture-dev']);
  account = '999988887777';
  const rejected = await s.post({ step: 'identity' });
  assert.equal(rejected.status, 409);
  const body = await rejected.json();
  assert.match(body.error, /cuenta devuelta por STS no coincide/);
  assert.ok(!Object.hasOwn(body, 'identity'));
  account = caller.Account;
  duringQuery = () => s.change({ environment: 'main', branch: 'main', context: 'new-context' });
  const stale = await s.post({ step: 'identity' });
  assert.equal(stale.status, 409);
  const discarded = await stale.json();
  assert.match(discarded.error, /checkout cambió/);
  assert.ok(!Object.hasOwn(discarded, 'identity'));
});

test('AWS identidad: default explícito, sin claves ambientales ni endpoints alternativos', async () => {
  const result = await checkAwsPrerequisite(
    identityOptions({
      env: {
        ...publicEnvironment(),
        AWS_ACCESS_KEY_ID: 'fixture-key',
        AWS_SECRET_ACCESS_KEY: 'fixture-secret',
        AWS_SESSION_TOKEN: 'fixture-token',
        AWS_PROFILE: 'wrong-profile',
        AWS_ENDPOINT_URL: 'https://wrong.example.invalid',
        AWS_ENDPOINT_URL_STS: 'https://wrong.example.invalid',
        WEB_TEMPLATE_PRIVATE_CONFIG: 'fixture-private',
        AWS_CONFIG_FILE: 'fixture-config-path',
        AWS_SHARED_CREDENTIALS_FILE: 'fixture-credentials-path',
      },
      execute: async (_, args, options) => {
        assert.equal(args[args.indexOf('--profile') + 1], 'default');
        for (const name of [
          'AWS_ACCESS_KEY_ID',
          'AWS_SECRET_ACCESS_KEY',
          'AWS_SESSION_TOKEN',
          'AWS_PROFILE',
          'AWS_ENDPOINT_URL',
          'AWS_ENDPOINT_URL_STS',
          'WEB_TEMPLATE_PRIVATE_CONFIG',
        ])
          assert.equal(options.env[name], undefined);
        assert.equal(options.env.AWS_CONFIG_FILE, 'fixture-config-path');
        assert.equal(options.env.AWS_SHARED_CREDENTIALS_FILE, 'fixture-credentials-path');
        assert.equal(options.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS, 'true');
        assert.equal(options.env.AWS_EC2_METADATA_DISABLED, 'true');
        assert.equal(options.env.AWS_MAX_ATTEMPTS, '1');
        assert.equal(options.timeout, 10000);
        return { stdout: JSON.stringify(caller) };
      },
    }),
  );
  assert.equal(result.identity.profile, 'default');
});

test('AWS identidad: SSO, credenciales, perfil ausente, red y timeout con errores saneados', async () => {
  for (const [details, properties, expected] of [
    ['Error loading SSO Token: Token has expired and refresh failed', {}, /sesión SSO.*caducado/],
    ['The config profile (fixture) could not be found', {}, /No existe el perfil/],
    ['Unable to locate credentials', {}, /No hay credenciales/],
    ['An error occurred (ExpiredToken)', {}, /No hay credenciales/],
    ['Could not connect to the endpoint URL', {}, /No se pudo conectar con STS/],
    ['', { killed: true }, /tiempo permitido/],
    ['', { code: 'ENOENT' }, /No se encuentra AWS CLI/],
    ['Unexpected CLI failure', {}, /No se pudo comprobar la identidad AWS/],
  ])
    await assert.rejects(
      checkAwsPrerequisite(
        identityOptions({
          profile: () => ({ 'credentials.profile': 'fixture-sso' }),
          execute: async () => {
            throw Object.assign(new Error('fixture-private-message'), {
              stderr: details + ' fixture-private-stderr',
              stdout: 'fixture-private-stdout',
              ...properties,
            });
          },
        }),
      ),
      (error) => {
        assert.match(error.message, expected);
        assert.ok(!error.message.includes('fixture-private'));
        if (/sesión SSO/.test(error.message))
          assert.ok(error.message.includes('aws sso login --profile "fixture-sso"'));
        return true;
      },
    );
});

test('AWS identidad: rechaza selección inválida y roles heredados antes de consultar STS', async () => {
  for (const profile of [
    { 'credentials.profile': '--debug' },
    { 'credentials.profile': 'fixture\n--debug' },
    { 'credentials.profile': 'fixture; command' },
    { 'credentials.rolearn': 'arn:aws:iam::111122223333:role/Fixture' },
    { 'credentials.sessionname': 'fixture-session' },
  ])
    await assert.rejects(
      checkAwsPrerequisite(
        identityOptions({
          profile: () => profile,
          execute: () => assert.fail('No ejecutar STS con selección inválida'),
        }),
      ),
      /Perfil AWS CLI inválido|campos heredados/,
    );
});

test('AWS identidad: rechaza respuestas inválidas y descarta cambios durante la consulta', async () => {
  for (const value of [
    'not JSON fixture-private',
    null,
    {},
    { ...caller, Account: 111122223333 },
    { ...caller, Arn: 'fixture-private' },
    { ...caller, Arn: caller.Arn.replace(caller.Account, '999988887777') },
  ])
    await assert.rejects(
      checkAwsPrerequisite(
        identityOptions({
          execute: async () => ({
            stdout: typeof value === 'string' ? value : JSON.stringify(value),
          }),
        }),
      ),
      (error) => {
        assert.match(error.message, /STS no devolvió una identidad válida/);
        assert.ok(!error.message.includes('fixture-private'));
        return true;
      },
    );
  let selected = 'fixture-main';
  await assert.rejects(
    checkAwsPrerequisite(
      identityOptions({
        profile: () => ({ 'credentials.profile': selected }),
        execute: async () => {
          selected = 'another-profile';
          return { stdout: JSON.stringify(caller) };
        },
      }),
    ),
    /Cambió la cuenta, región o selección/,
  );
  for (const change of [{ accountId: '999988887777' }, { region: 'us-east-1' }]) {
    const aws = { accountId: caller.Account, region: 'eu-west-1' };
    await assert.rejects(
      checkAwsPrerequisite(
        identityOptions({
          effective: async () => ({ valid: true, config: { infrastructure: { aws } } }),
          execute: async () => {
            Object.assign(aws, change);
            return { stdout: JSON.stringify(caller) };
          },
        }),
      ),
      /Cambió la cuenta, región o selección/,
    );
  }
});
