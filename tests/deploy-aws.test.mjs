import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve, sep } from 'node:path';
import { writeConfiguration } from './config-fixture.mjs';
import { createAssistantServer } from '../utils/deploy-assistant/server.mjs';
import { encryptSecrets } from '../apps/backend/dist/secrets.js';
import { checkAwsPrerequisite } from '../utils/deploy-assistant/aws-preflight.mjs';
import { LocalError, publicEnvironment } from '../utils/deploy-assistant/local-runtime.mjs';
import { minimumBootstrapVersion } from '../utils/deploy-assistant/aws-bootstrap.mjs';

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

test('AWS pipeline HTTP: prepara solo el SHA publicado y comprueba secretos antes de reintentar Publish', async (t) => {
  const revision = 'a'.repeat(40);
  const execution = '11111111-2222-3333-4444-555555555555';
  const version = 'a'.repeat(32);
  const arn =
    'arn:aws:secretsmanager:eu-west-1:111122223333:secret:web-template-project-main-secrets-AbCd12';
  const entry = 'aws.main.google.clientSecret';
  let remote = {};
  let retries = 0;
  let publicChecks = 0;
  const response = (value) => ({ stdout: JSON.stringify(value) });
  const s = await serverFixture(t, {
    awsSmoke: async (url, identity) => {
      assert.equal(url, 'https://web-template-project.lavandadev.net');
      assert.deepEqual(identity, {
        project: 'web-template-project',
        environment: 'main',
        revision,
      });
      publicChecks++;
    },
    awsSecretsClient: () => ({
      destroy() {},
      async send(command) {
        if (command.constructor.name === 'DescribeSecretCommand')
          return { ARN: arn, VersionIdsToStages: { [version]: ['AWSCURRENT'] } };
        assert.equal(command.constructor.name, 'GetSecretValueCommand');
        return { ARN: arn, VersionId: version, SecretString: JSON.stringify(remote) };
      },
    }),
    awsExecute: async (file, args) => {
      if (file === 'git') {
        if (args[0] === 'remote')
          return { stdout: 'https://github.com/fixture-owner/fixture-repository.git' };
        if (args[0] === 'rev-parse') return { stdout: revision };
        if (args[0] === 'branch') return { stdout: 'main' };
        if (args[0] === 'status') return { stdout: '' };
        if (args.includes('ls-remote')) return { stdout: `${revision}\trefs/heads/main\n` };
      }
      switch (args[1]) {
        case 'get-caller-identity':
          return response({
            Account: '111122223333',
            Arn: 'arn:aws:iam::111122223333:user/fixture',
          });
        case 'list-pipeline-executions':
          return response([{ id: execution, revision, status: retries ? 'Succeeded' : 'Failed' }]);
        case 'list-action-executions':
          return response([
            { stage: 'Source', status: 'Succeeded' },
            { stage: 'Foundation', status: 'Succeeded' },
            { stage: 'Application', status: 'Succeeded' },
            { stage: 'Publish', status: retries ? 'Succeeded' : 'Failed' },
          ]);
        case 'describe-stacks':
          return response(
            JSON.stringify({
              project: 'web-template-project',
              environment: 'main',
              destination: 'aws',
              resources: {
                secrets: { application: 'web-template-project-main-secrets' },
                database: { table: 'fixture-table' },
              },
            }),
          );
        case 'retry-stage-execution':
          assert.ok(args.includes(execution));
          assert.ok(args.includes('FAILED_ACTIONS'));
          retries++;
          return response(execution);
        default:
          return assert.fail(`Operación inesperada: ${file} ${args[0]} ${args[1]}`);
      }
    },
  });
  await writeFile(
    resolve(s.root, 'config/deployments/main/aws.yaml'),
    `app:
  publicUrl: https://web-template-project.lavandadev.net
demo:
  enabled: false
services:
  database:
    provider: dynamodb
    table: '\${resources.database.table}'
  auth:
    provider: google
    clientId: fixture-public-client
    clientSecret: '\${secret.aws.main.google.clientSecret}'
`,
  );
  const post = (body, headers = {}) =>
    fetch(s.origin + '/api/aws/pipeline', {
      method: 'POST',
      headers: {
        Origin: s.origin,
        'X-CSRF-Token': s.csrf,
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify({ context: 'main-context', ...body }),
    });
  assert.equal((await post({ step: 'runtime' }, { Origin: 'http://example.invalid' })).status, 403);
  const lockedSync = await post({ step: 'runtime', execution });
  assert.equal(lockedSync.status, 409);
  assert.equal((await lockedSync.json()).code, 'VAULT_LOCKED');

  const masterPassword = 'fictional-aws-pipeline-vault-password';
  await mkdir(resolve(s.root, '.local/local'), { recursive: true });
  await writeFile(
    resolve(s.root, '.local/local/secrets.enc.json'),
    encryptSecrets({ [entry]: '-' }, masterPassword),
    'utf8',
  );
  const unlock = await fetch(s.origin + '/api/vault/unlock', {
    method: 'POST',
    headers: { Origin: s.origin, 'X-CSRF-Token': s.csrf, 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: masterPassword }),
  });
  assert.equal(unlock.status, 200);

  assert.equal(
    (
      await post({
        step: 'runtime',
        execution: 'wrong',
      })
    ).status,
    409,
  );
  const blocked = await post({ step: 'publish', operation: 'retry', execution });
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).error, /Faltan secretos.*aws\.main\.google\.clientSecret/);
  assert.equal(retries, 0);
  remote = { [entry]: 'fictional-existing-value' };
  const preparedResponse = await post({ step: 'runtime', execution });
  const prepared = await preparedResponse.json();
  assert.equal(preparedResponse.status, 200, prepared.error);
  assert.equal(prepared.version, version);
  assert.equal(prepared.revision, revision);
  assert.equal(prepared.execution, execution);
  assert.doesNotMatch(JSON.stringify(prepared), /fictional-existing-value/);
  const retried = await (await post({ step: 'publish', operation: 'retry', execution })).json();
  assert.match(retried.waiting, /Reintento de Publish enviado/);
  assert.equal(retries, 1);
  const smoked = await post({ step: 'smoke', execution });
  const smokeResult = await smoked.json();
  assert.equal(smoked.status, 200, smokeResult.error);
  assert.equal(smokeResult.execution, execution);
  assert.equal(publicChecks, 1);
});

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

const bootstrapConfig = () => ({
  project: { name: 'web-template-project' },
  app: { publicUrl: 'https://web-template-project.lavandadev.net' },
  infrastructure: {
    aws: {
      accountId: caller.Account,
      region: 'eu-west-1',
      dns: { hostedZoneId: 'ZFIXTURE', zoneName: 'lavandadev.net' },
    },
  },
});
const bootstrapReply = (args) => {
  const region = args[args.indexOf('--region') + 1];
  switch (args[0]) {
    case 'sts':
      return caller;
    case 'route53':
      return {
        id: '/hostedzone/ZFIXTURE',
        name: 'LavandaDev.net.',
        private: false,
        nameServers: ['ns-1.awsdns-01.com.', 'ns-2.awsdns-02.net'],
      };
    case 'cloudformation':
      return {
        id: `arn:aws:cloudformation:${region}:${caller.Account}:stack/CDKToolkit/fixture-id`,
        status: 'CREATE_COMPLETE',
      };
    case 'ssm':
      return {
        name: '/cdk-bootstrap/hnb659fds/version',
        type: 'String',
        value: '30',
        arn: `arn:aws:ssm:${region}:${caller.Account}:parameter/cdk-bootstrap/hnb659fds/version`,
      };
    default:
      assert.fail('Consulta inesperada: ' + args[0]);
  }
};
const bootstrapOptions = (extra = {}) => ({
  ...identityOptions(),
  step: 'bootstrap',
  effective: async () => ({ valid: true, config: bootstrapConfig() }),
  execute: async (_, args) => ({ stdout: JSON.stringify(bootstrapReply(args)) }),
  ...extra,
});

test('AWS DNS/bootstrap HTTP: perfil main/dev, zona pública y toolkit en ambas regiones sin escrituras', async (t) => {
  const calls = [];
  let duringQuery = () => {};
  const s = await serverFixture(t, {
    awsExecute: async (command, args, settings) => {
      assert.equal(command, 'aws');
      const [service, operation] = args;
      assert.ok(
        [
          'sts/get-caller-identity',
          'route53/get-hosted-zone',
          'cloudformation/describe-stacks',
          'ssm/get-parameter',
        ].includes(`${service}/${operation}`),
      );
      assert.ok(args.includes('--query'));
      assert.equal(settings.timeout, service === 'sts' ? 10000 : 30000);
      assert.equal(settings.maxBuffer, 16 * 1024);
      assert.equal(settings.windowsHide, true);
      if (service === 'cloudformation') {
        assert.equal(args[args.indexOf('--stack-name') + 1], 'CDKToolkit');
        assert.equal(
          args[args.indexOf('--query') + 1],
          'Stacks[0].{id:StackId,status:StackStatus}',
        );
      }
      if (service === 'ssm') {
        assert.equal(args[args.indexOf('--name') + 1], '/cdk-bootstrap/hnb659fds/version');
        assert.ok(args.includes('--no-with-decryption'));
        assert.ok(!args.includes('--with-decryption'));
      }
      if (service === 'route53') assert.equal(args[args.indexOf('--id') + 1], 'ZFIXTURE');
      assert.equal(
        args[args.indexOf('--profile') + 1],
        'fixture-' + (calls.length < 6 ? 'main' : 'dev'),
      );
      calls.push([service, args[args.indexOf('--region') + 1]]);
      duringQuery(service);
      return {
        stdout: JSON.stringify({
          ...bootstrapReply(args),
          credentials: 'fixture-private-never-publish',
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
    const response = await s.post({ step: 'bootstrap' });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.environment, environment);
    assert.deepEqual(result.prerequisites, {
      zone: 'lavandadev.net',
      hostedZoneId: 'ZFIXTURE',
      nameServers: 'ns-1.awsdns-01.com., ns-2.awsdns-02.net',
      toolkits: 'eu-west-1: versión 30 · us-east-1: versión 30',
    });
    assert.match(result.messages.join(' '), /Solo lectura/);
    assert.ok(!JSON.stringify(result).includes('fixture-private'));
  }
  assert.deepEqual(calls.slice(0, 6), [
    ['sts', 'eu-west-1'],
    ['route53', 'eu-west-1'],
    ['cloudformation', 'eu-west-1'],
    ['ssm', 'eu-west-1'],
    ['cloudformation', 'us-east-1'],
    ['ssm', 'us-east-1'],
  ]);
  duringQuery = (service) => {
    if (service === 'ssm')
      s.change({ environment: 'dev', branch: 'dev', context: 'changed-context' });
  };
  const stale = await s.post({ step: 'bootstrap' });
  assert.equal(stale.status, 409);
  assert.ok(!Object.hasOwn(await stale.json(), 'prerequisites'));
});

test('AWS DNS/bootstrap: no duplica us-east-1 y mantiene el entorno CLI aislado', async () => {
  const config = bootstrapConfig();
  config.infrastructure.aws.region = 'us-east-1';
  const calls = [];
  const result = await checkAwsPrerequisite(
    bootstrapOptions({
      effective: async () => ({ valid: true, config }),
      env: {
        ...publicEnvironment(),
        AWS_SECRET_ACCESS_KEY: 'fixture-private',
        AWS_ENDPOINT_URL: 'fixture-private',
        AWS_PROFILE: 'wrong-profile',
        WEB_TEMPLATE_PRIVATE_CONFIG: 'fixture-private',
        HTTPS_PROXY: 'fixture-proxy',
      },
      execute: async (_, args, settings) => {
        for (const key of [
          'AWS_SECRET_ACCESS_KEY',
          'AWS_ENDPOINT_URL',
          'AWS_PROFILE',
          'WEB_TEMPLATE_PRIVATE_CONFIG',
        ])
          assert.equal(settings.env[key], undefined);
        assert.equal(settings.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS, 'true');
        assert.equal(settings.env.HTTPS_PROXY, 'fixture-proxy');
        assert.equal(args[args.indexOf('--profile') + 1], 'default');
        calls.push(args[0]);
        return { stdout: JSON.stringify(bootstrapReply(args)) };
      },
    }),
  );
  assert.deepEqual(calls, ['sts', 'route53', 'cloudformation', 'ssm']);
  assert.equal(result.prerequisites.toolkits, 'us-east-1: versión 30');
});

test('AWS DNS/bootstrap: exige cuenta y DNS válidos antes de consultar recursos', async () => {
  let calls = 0;
  await assert.rejects(
    checkAwsPrerequisite(
      bootstrapOptions({
        execute: async () => {
          calls++;
          return {
            stdout: JSON.stringify({
              Account: '999988887777',
              Arn: caller.Arn.replace(caller.Account, '999988887777'),
            }),
          };
        },
      }),
    ),
    /cuenta devuelta por STS no coincide/,
  );
  assert.equal(calls, 1);
  for (const dns of [
    { hostedZoneId: 'REPLACE_ZONE', zoneName: 'example.com' },
    { hostedZoneId: '--debug', zoneName: 'example.com' },
    { hostedZoneId: 'ZFIXTURE', zoneName: 'REPLACE_ZONE' },
  ]) {
    const config = bootstrapConfig();
    config.infrastructure.aws.dns = dns;
    await assert.rejects(
      checkAwsPrerequisite(
        bootstrapOptions({
          effective: async () => ({ valid: true, config }),
          execute: () => assert.fail('No consultar AWS con DNS inválido'),
        }),
      ),
      /Completa infrastructure.aws.dns/,
    );
  }
});

test('AWS DNS/bootstrap: rechaza zona privada, ID/dominio ajenos y respuestas malformadas', async () => {
  for (const zone of [
    null,
    {},
    { id: 'ZWRONG' },
    { id: 12 },
    { id: 'ZFIXTURE', name: 'other.example.com', private: false },
    { ...bootstrapReply(['route53']), private: true },
    { ...bootstrapReply(['route53']), private: null },
    { ...bootstrapReply(['route53']), nameServers: [] },
    { ...bootstrapReply(['route53']), nameServers: ['fixture-private invalid'] },
  ]) {
    await assert.rejects(
      checkAwsPrerequisite(
        bootstrapOptions({
          execute: async (_, args) => ({
            stdout: JSON.stringify(args[0] === 'route53' ? zone : bootstrapReply(args)),
          }),
        }),
      ),
      /zona|Zona|Route 53/,
    );
  }
});

test('AWS DNS/bootstrap: toolkit ausente/antiguo, rollback o región/cuenta incorrecta no acreditan preparación', async () => {
  for (const [service, replacement, expected] of [
    ['cloudformation', null, /CDKToolkit esperado/],
    [
      'cloudformation',
      {
        id: `arn:aws:cloudformation:eu-west-1:${caller.Account}:stack/CDKToolkit/fixture`,
        status: 'UPDATE_IN_PROGRESS',
      },
      /no está listo/,
    ],
    [
      'cloudformation',
      {
        id: `arn:aws:cloudformation:eu-west-1:${caller.Account}:stack/CDKToolkit/fixture`,
        status: 'UPDATE_ROLLBACK_COMPLETE',
      },
      /no está listo/,
    ],
    [
      'cloudformation',
      {
        id: 'arn:aws:cloudformation:us-east-1:999988887777:stack/CDKToolkit/fixture',
        status: 'CREATE_COMPLETE',
      },
      /CDKToolkit esperado/,
    ],
    ['ssm', null, /parámetro público/],
    [
      'ssm',
      { ...bootstrapReply(['ssm', '--region', 'eu-west-1']), value: '5' },
      /antiguo.*versión 5.*al menos 6/,
    ],
    [
      'ssm',
      { ...bootstrapReply(['ssm', '--region', 'eu-west-1']), value: 'fixture-private' },
      /parámetro público/,
    ],
    [
      'ssm',
      { ...bootstrapReply(['ssm', '--region', 'eu-west-1']), type: 'SecureString' },
      /parámetro público/,
    ],
    ['ssm', { ...bootstrapReply(['ssm', '--region', 'us-east-1']) }, /parámetro público/],
  ]) {
    await assert.rejects(
      checkAwsPrerequisite(
        bootstrapOptions({
          execute: async (_, args) => ({
            stdout: JSON.stringify(args[0] === service ? replacement : bootstrapReply(args)),
          }),
        }),
      ),
      (error) => {
        assert.match(error.message, expected);
        assert.ok(!error.message.includes('fixture-private'));
        return true;
      },
    );
  }
});

test('AWS DNS/bootstrap: permisos, recursos ausentes, sesión y red producen errores saneados', async () => {
  for (const [service, details, properties, expected] of [
    ['route53', 'NoSuchHostedZone', {}, /No existe la zona/],
    [
      'cloudformation',
      'ValidationError: Stack with id CDKToolkit does not exist',
      {},
      /Falta el bootstrap.*eu-west-1.*npx cdk bootstrap/,
    ],
    ['ssm', 'ParameterNotFound', {}, /Falta el bootstrap.*eu-west-1/],
    ['route53', 'AccessDenied', {}, /Faltan permisos.*No se ha acreditado que falten recursos/],
    ['cloudformation', 'AccessDenied', {}, /Faltan permisos/],
    ['ssm', 'AccessDeniedException', {}, /Faltan permisos/],
    ['ssm', 'ExpiredToken', {}, /acceso AWS ha caducado/],
    ['route53', 'Could not connect', {}, /No se pudo consultar Route 53/],
    ['route53', '', { killed: true }, /tiempo permitido/],
    ['route53', '', { code: 'ENOENT' }, /No se encuentra AWS CLI/],
  ]) {
    await assert.rejects(
      checkAwsPrerequisite(
        bootstrapOptions({
          execute: async (_, args) => {
            if (args[0] === service)
              throw Object.assign(new Error('fixture-private-message'), {
                stderr: details + ' fixture-private-stderr',
                ...properties,
              });
            return { stdout: JSON.stringify(bootstrapReply(args)) };
          },
        }),
      ),
      (error) => {
        assert.match(error.message, expected);
        assert.ok(!error.message.includes('fixture-private'));
        return true;
      },
    );
  }
  for (const service of ['route53', 'cloudformation', 'ssm'])
    await assert.rejects(
      checkAwsPrerequisite(
        bootstrapOptions({
          execute: async (_, args) => ({
            stdout:
              args[0] === service
                ? 'fixture-private-invalid-json'
                : JSON.stringify(bootstrapReply(args)),
          }),
        }),
      ),
      /no devolvió una respuesta JSON válida/,
    );
});

test('AWS DNS/bootstrap: descarta cambios concurrentes en DNS, cuenta, región, proyecto o perfil', async () => {
  for (const modify of [
    (c) => (c.infrastructure.aws.dns.hostedZoneId = 'ZOTHER'),
    (c) => (c.infrastructure.aws.dns.zoneName = 'other.example.com'),
    (c) => (c.infrastructure.aws.accountId = '999988887777'),
    (c) => (c.infrastructure.aws.region = 'us-east-1'),
    (c) => (c.project.name = 'other-project'),
    (c, profile) => (profile['credentials.profile'] = 'other-profile'),
  ]) {
    const config = bootstrapConfig(),
      profile = {};
    await assert.rejects(
      checkAwsPrerequisite(
        bootstrapOptions({
          effective: async () => ({ valid: true, config }),
          profile: () => profile,
          execute: async (_, args) => {
            if (args[0] === 'ssm') modify(config, profile);
            return { stdout: JSON.stringify(bootstrapReply(args)) };
          },
        }),
      ),
      /Cambió la configuración DNS/,
    );
  }
});

test('AWS DNS/bootstrap: el diagnóstico identifica GetParameter y su fallo de red sin publicar la causa original', async () => {
  await assert.rejects(
    checkAwsPrerequisite(
      bootstrapOptions({
        execute: async (_, args, options) => {
          if (args[0] === 'ssm') {
            assert.equal(options.timeout, 30000);
            assert.equal(args[args.indexOf('--cli-connect-timeout') + 1], '5');
            assert.equal(args[args.indexOf('--cli-read-timeout') + 1], '15');
            throw Object.assign(new Error('fixture-private-message'), {
              stderr: 'Could not connect to endpoint fixture-private-address',
            });
          }
          return { stdout: JSON.stringify(bootstrapReply(args)) };
        },
      }),
    ),
    (error) => {
      assert.equal(error.diagnostic.operation, 'GetParameter');
      assert.equal(error.diagnostic.code, 'NETWORK');
      assert.match(error.message, /GetParameter: NETWORK/);
      assert.doesNotMatch(error.message, /fixture-private/);
      return true;
    },
  );
});

test('AWS DNS/bootstrap: versión mínima coincide con el DefaultStackSynthesizer instalado', async (t) => {
  const { App, Stack, CfnResource, DefaultStackSynthesizer } = await import('aws-cdk-lib');
  const root = await fixture(t);
  const app = new App({ autoSynth: false, outdir: resolve(root, 'cdk-output') });
  const stack = new Stack(app, 'BootstrapContract', {
    env: { account: caller.Account, region: 'eu-west-1' },
    synthesizer: new DefaultStackSynthesizer(),
  });
  new CfnResource(stack, 'Handle', { type: 'AWS::CloudFormation::WaitConditionHandle' });
  const artifact = app.synth().getStackArtifact(stack.artifactId);
  assert.equal(artifact.requiresBootstrapStackVersion, minimumBootstrapVersion);
  assert.equal(artifact.bootstrapStackVersionSsmParameter, '/cdk-bootstrap/hnb659fds/version');
});

test('AWS revisión HTTP: trabajo exclusivo, CSRF/contexto y liberación tras fallar', async (t) => {
  let release, entered;
  const ready = new Promise((done) => (entered = done));
  const s = await serverFixture(t, {
    awsExecute: async (file, args) => {
      if (file === 'git') {
        if (args.includes('ls-remote')) return { stdout: 'a'.repeat(40) + '\trefs/heads/main\n' };
        if (args[0] === 'remote')
          return { stdout: 'git@github.com:fixture-owner/fixture-repository.git' };
        if (args[0] === 'rev-parse') return { stdout: 'a'.repeat(40) };
        if (args[0] === 'branch') return { stdout: 'main' };
        return { stdout: '' };
      }
      if (file === 'aws') return { stdout: JSON.stringify(caller) };
      assert.ok(args.includes('check'));
      entered();
      await new Promise((done) => (release = done));
      throw new Error('fixture-private-test-error');
    },
  });
  assert.equal((await s.post({ step: 'review' }, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await s.post({ step: 'review', context: 'wrong' })).status, 409);
  const first = s.post({ step: 'review' });
  await ready;
  const duplicate = await s.post({ step: 'review' });
  assert.equal(duplicate.status, 409);
  assert.match((await duplicate.json()).error, /Espеra|Espera/);
  const changed = await fetch(s.origin + '/api/deployment/profile', {
    method: 'POST',
    headers: { Origin: s.origin, 'Content-Type': 'application/json', 'X-CSRF-Token': s.csrf },
    body: JSON.stringify({
      context: 'main-context',
      destination: 'aws',
      'credentials.profile': 'other-profile',
    }),
  });
  assert.equal(changed.status, 409);
  release();
  const failed = await first;
  assert.equal(failed.status, 409);
  assert.match((await failed.json()).error, /npm run check/);
  assert.equal((await s.post({ step: 'identity' })).status, 200, 'Liberar bloqueo tras fallar');
});

test('AWS revisión HTTP: exige detener la aplicación local antes de reconstruir', async (t) => {
  const s = await serverFixture(t, {
    controller: { activity: () => ({ running: true }), close: async () => {} },
    awsExecute: () => assert.fail('No comenzar la revisión con aplicación local en marcha'),
  });
  const response = await s.post({ step: 'review' });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /Detén la aplicación local/);
});

test('AWS plataforma HTTP: revisión obligatoria, confirmación, trabajo por ID, bloqueos y consulta protegida', async (t) => {
  let exists = false,
    release,
    started;
  const ready = new Promise((done) => {
    started = done;
  });
  let deployments = 0;
  const template = { Resources: { Fixture: { Type: 'AWS::S3::Bucket' } } };
  const s = await serverFixture(t, {
    awsExecute: async (file, args, options) => {
      if (file === 'git') {
        if (args.includes('ls-remote')) return { stdout: 'a'.repeat(40) + '\trefs/heads/main\n' };
        if (args[0] === 'remote')
          return { stdout: 'git@github.com:fixture-owner/fixture-repository.git' };
        if (args[0] === 'rev-parse') return { stdout: 'a'.repeat(40) };
        if (args[0] === 'branch') return { stdout: 'main' };
        return { stdout: args[0] === 'status' ? ' M README.md' : '' };
      }
      if (file === 'aws') {
        if (args[0] === 'sts') return { stdout: JSON.stringify(caller) };
        if (args[0] !== 'cloudformation' || args.includes('CDKToolkit'))
          return { stdout: JSON.stringify(bootstrapReply(args)) };
        if (args.includes('get-template') && exists) return { stdout: JSON.stringify(template) };
        if (
          args.includes('describe-stacks') &&
          exists &&
          !args.some((arg) => arg.endsWith('-certificate'))
        )
          return {
            stdout: JSON.stringify({
              id: `arn:aws:cloudformation:eu-west-1:${caller.Account}:stack/web-template-project-main-platform/fixture-id`,
              status: 'CREATE_COMPLETE',
              project: 'web-template-project',
              environment: 'main',
            }),
          };
        throw Object.assign(new Error('fixture-private-error'), {
          stderr: 'ValidationError: Stack does not exist',
        });
      }
      if (args.includes('check')) assert.equal(options.env.APP_REVISION, 'a'.repeat(40) + '-dirty');
      if (args[0].endsWith('entry.js')) {
        const artifacts = {};
        for (const layer of ['platform', 'foundation', 'certificate', 'application']) {
          const name = `web-template-project-main-${layer}`;
          artifacts[name] = {
            type: 'aws:cloudformation:stack',
            environment: `aws://${caller.Account}/${layer === 'certificate' ? 'us-east-1' : 'eu-west-1'}`,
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
        deployments++;
        started();
        await new Promise((done) => {
          release = done;
          options.signal.addEventListener('abort', done, { once: true });
        });
        exists = true;
      }
      return {
        stdout: args.includes('diff')
          ? 'Number of stacks with differences: 0'
          : 'fixture-private-output',
      };
    },
  });
  const post = (body, headers = {}) =>
    fetch(s.origin + '/api/aws/platform', {
      method: 'POST',
      headers: {
        Origin: s.origin,
        'Content-Type': 'application/json',
        'X-CSRF-Token': s.csrf,
        ...headers,
      },
      body: JSON.stringify({ context: 'main-context', ...body }),
    });
  const get = (headers = {}) =>
    fetch(s.origin + '/api/aws/platform/state?context=main-context', {
      headers: { 'X-CSRF-Token': s.csrf, ...headers },
    });
  assert.equal((await get({ 'X-CSRF-Token': '' })).status, 403);
  assert.equal(
    (await post({ review: '11111111-2222-3333-4444-555555555555', confirmation: 'confirmed' }))
      .status,
    409,
  );
  const gitPending = await (await s.post({ step: 'repository' })).json();
  assert.equal(gitPending.code, 'GIT_CONFIRMATION_REQUIRED');
  assert.equal(
    (await s.post({ step: 'repository', confirmation: 'confirmed', review: gitPending.review }))
      .status,
    200,
  );
  const reviewed = await (await s.post({ step: 'review' })).json();
  assert.ok(reviewed.review?.id);
  assert.equal(reviewed.review.workspaceRevision, 'a'.repeat(40) + '-dirty');
  assert.equal(
    reviewed.record,
    undefined,
    'El recibo interno de revisión no se envía al navegador',
  );
  const body = { review: reviewed.review.id, confirmation: 'confirmed' };
  assert.equal((await post(body, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await post(body, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post({ ...body, command: 'arbitrary' })).status, 400);
  const unconfirmed = await post({ review: body.review });
  assert.equal(unconfirmed.status, 400);
  assert.equal((await unconfirmed.json()).operationStarted, false);
  const response = await post(body);
  assert.equal(response.status, 202);
  await ready;
  assert.equal((await response.json()).job.id, body.review);
  const duplicate = await post(body);
  assert.equal(duplicate.status, 202);
  assert.equal(deployments, 1);
  assert.equal((await s.post({ step: 'review' })).status, 409);
  assert.equal((await s.post({ step: 'identity' })).status, 409);
  assert.equal((await get()).status, 200, 'Consultar sigue disponible durante el despliegue');
  release();
  let job;
  for (let i = 0; i < 100; i++) {
    job = (await (await get()).json()).job;
    if (job.status === 'succeeded') break;
    await new Promise((done) => setTimeout(done, 5));
  }
  assert.equal(job.status, 'succeeded');
  assert.equal(job.workspaceRevision, 'a'.repeat(40) + '-dirty');
  assert.doesNotMatch(JSON.stringify(job), /fixture-private/);
  assert.equal((await post(body)).status, 202);
  assert.equal(deployments, 1);
  assert.equal((await s.post({ step: 'identity' })).status, 200);
});
