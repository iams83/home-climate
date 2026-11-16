import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { AssistantClient, CliError } from '../utils/deploy-assistant/cli-client.mjs';
import { runCli } from '../utils/deploy-assistant/cli.mjs';
import { createAssistantServer } from '../utils/deploy-assistant/server.mjs';
import { encryptSecrets, decryptSecrets } from '../apps/backend/dist/secrets.js';
import { publicEnvironment } from '../utils/deploy-assistant/local-runtime.mjs';
import { writeConfiguration } from './config-fixture.mjs';
import { sealUnlockToken } from '../utils/deploy-assistant/unlock-token.mjs';

const masterPassword = 'fictional-cli-master-password';
const runtimeSecret = 'fictional-google-secret-not-for-output';
const values = {
  'google.clientSecret': runtimeSecret,
  'private.unused': 'fictional-unrelated-private-value',
};
const makeState = () => ({
  checkout: { branch: 'main', revision: 'a', fingerprint: 'fp' },
  process: 'update',
  selected: 'main',
  application: { running: false },
  steps: [
    { id: 'prepare', completed: null },
    { id: 'build', completed: null },
    { id: 'accept', manual: true, completed: null },
  ],
  terminal: { session: 'session-1', sequence: 0, entries: [] },
  history: [],
  job: null,
});

function fake(options = {}) {
  let encoded = encryptSecrets({ ...values, ...options.values }, masterPassword),
    version = 'v1',
    context = 'context-1',
    counter = 0;
  const state = makeState(),
    calls = [],
    events = [];
  const fetch = async (url, request = {}) => {
    const path = new URL(url).pathname;
    const body = request.body ? JSON.parse(request.body) : undefined;
    calls.push({ path, ...request, body });
    const json = (data, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    if (path === '/api/deployment/state')
      return json({
        configurationVersion: 7,
        csrf: 'fictional-csrf-token',
        context,
        environment: 'main',
      });
    assert.equal(request.headers.Origin, 'http://127.0.0.1:4317');
    assert.equal(request.headers['X-CSRF-Token'], 'fictional-csrf-token');
    if (path === '/api/deployment/secrets') {
      if (request.method === 'GET')
        return json({ exists: true, encoded, version, reference: 'master-ref' });
      if (body.version !== version) return json({ error: 'El fichero ha cambiado.' }, 409);
      encoded = body.encoded;
      version = 'v' + (++counter + 1);
      return json({ version });
    }
    if (path === '/api/configuration/runtime-template')
      return json({
        context,
        environment: 'main',
        generation: 'new-generation',
        names: options.missing ? ['absent.secret'] : ['google.clientSecret'],
      });
    if (path === '/api/configuration/runtime-stage') {
      assert.equal(body.context, 'context-1');
      assert.deepEqual(decryptSecrets(body.encoded, body.password), {
        'google.clientSecret': runtimeSecret,
      });
      state.runtimeGeneration = {
        generation: 'new-generation',
        passwordName: 'launcher.runtime.local.main.new-generation.password',
      };
      return json({ generation: 'new-generation', runtimeFile: 'runtime.yaml', count: 1 });
    }
    if (path === '/api/configuration/runtime-key') return json({ ok: true });
    if (path === '/api/configuration/load' || path === '/api/configuration/preview')
      return json({ valid: true, files: [], reference: 'configuration-ref' });
    if (path === '/api/local/state' || path === '/api/dinahosting/state') return json(state);
    if (path === '/api/local/process') {
      state.process = body.process;
      return json({ ok: true });
    }
    if (path === '/api/local/run' || path === '/api/local/control') {
      const step = body.step ?? body.action,
        id = 'job-' + ++counter;
      const job = { id, step, status: 'passed' };
      state.job = job;
      state.history.push(job);
      if (state.steps.find((s) => s.id === step))
        state.steps.find((s) => s.id === step).completed = true;
      if (step === 'start') state.application.running = true;
      state.terminal.entries.push({ id: ++state.terminal.sequence, text: step + ' done\r\n' });
      return json({ job: id }, 202);
    }
    if (path === '/api/deployment/profile') return json({ ok: true });
    if (path === '/api/configuration/connection')
      return json({
        connection: {
          provider: 'sftp_copy',
          sftp: {
            url: 'sftp://${secret.sftp.user}@example.invalid/app',
            password: '${secret.sftp.password}',
            fingerprint: 'SHA256:fictional',
          },
        },
      });
    if (path === '/api/dinahosting/run') return json({ job: 'remote-job' }, 202);
    return json({ error: 'Unknown test route' }, 404);
  };
  const client = new AssistantClient({
    fetch,
    password: async () => masterPassword,
    emit: (e) => events.push(e),
    sleep: async () => {},
  });
  return {
    client,
    fetch,
    state,
    calls,
    events,
    values: () => decryptSecrets(encoded, masterPassword),
    encoded: () => encoded,
    change: () => {
      context = 'context-2';
    },
    conflict: () => {
      version = 'external';
    },
  };
}
async function cli(args, fixture, stdin = '', env = {}) {
  let stdout = '',
    stderr = '';
  const code = await runCli(args, {
    fetch: fixture.fetch,
    sleep: async () => {},
    input: Readable.from([stdin]),
    output: { write: (s) => (stdout += s) },
    error: { write: (s) => (stderr += s) },
    env,
  });
  return {
    code,
    stdout,
    stderr,
    records: stdout.trim()
      ? stdout
          .trim()
          .split('\n')
          .map((s) => JSON.parse(s))
      : [],
  };
}

test('CLI uses Origin/CSRF, rejects other hosts/redirects and never retries an uncertain mutation', async () => {
  for (const url of [
    'https://127.0.0.1:4317',
    'http://localhost:4317',
    'http://example.invalid:4317',
    'http://127.0.0.1:4317/path',
    'http://user:secret@127.0.0.1:4317',
  ])
    assert.throws(
      () => new AssistantClient({ url }),
      (e) => e.exitCode === 2,
    );
  const f = fake();
  const result = await cli(['status'], f);
  assert.equal(result.code, 0);
  assert.equal(result.stdout.includes('fictional-csrf-token'), false);
  assert.equal(f.calls[0].redirect, 'error');
  let mutations = 0;
  f.client.fetch = async (url, request) => {
    if (request.method === 'POST') {
      mutations++;
      throw new Error('lost response');
    }
    return f.fetch(url, request);
  };
  await assert.rejects(
    f.client.select('local', 'update'),
    (e) => e.exitCode === 3 && /sin confirmar/.test(e.message),
  );
  assert.equal(mutations, 1);
  await assert.rejects(f.client.request('POST', '/arbitrary', {}), (e) => e.exitCode === 2);
});

test('CLI derives a selective runtime, saves its recovery key before stage and opens it for start', async () => {
  const f = fake();
  const prepared = await f.client.prepareRuntime('local');
  assert.equal(prepared.count, 1);
  const saved = f.values();
  assert.equal(typeof saved[prepared.passwordName], 'string');
  assert.equal(saved['private.unused'], values['private.unused']);
  const save = f.calls.findIndex(
    (c) => c.path === '/api/deployment/secrets' && c.method === 'POST',
  );
  assert.ok(save < f.calls.findIndex((c) => c.path === '/api/configuration/runtime-stage'));
  await f.client.launch('local', 'start');
  const key = f.calls.find((c) => c.path === '/api/configuration/runtime-key').body;
  assert.equal(key.password, saved[prepared.passwordName]);
  assert.ok(f.calls.some((c) => c.path === '/api/local/control' && c.body.action === 'start'));
  f.client.event('result', {
    ...saved,
    encoded: f.encoded(),
    password: masterPassword,
    nested: ['password=' + runtimeSecret],
  });
  const output = JSON.stringify(f.events);
  for (const secret of [masterPassword, runtimeSecret, values['private.unused'], key.password])
    assert.equal(output.includes(secret), false);
  f.client.close();
  assert.equal(f.client.vault.unlocked, false);
});

test('CLI does not stage on missing secrets, vault conflict or a stale configuration context', async () => {
  const missing = fake({ missing: true });
  await assert.rejects(
    missing.client.prepareRuntime('local'),
    (e) => e.exitCode === 3 && e.detail.missing[0] === 'absent.secret',
  );
  assert.equal(
    missing.calls.some((c) => c.path === '/api/configuration/runtime-stage'),
    false,
  );
  const conflict = fake();
  await conflict.client.unlock();
  conflict.conflict();
  await assert.rejects(conflict.client.prepareRuntime('local'), /cambiado/);
  assert.equal(
    conflict.calls.some((c) => c.path === '/api/configuration/runtime-stage'),
    false,
  );
  const stale = fake();
  const read = await stale.client.configuration('local');
  stale.change();
  await assert.rejects(
    stale.client.configuration('local', 'save', {
      context: read.context,
      drafts: '{}',
      versions: '{}',
    }),
    (e) => e.exitCode === 3,
  );
  assert.equal(
    stale.calls.some((c) => c.path === '/api/configuration/save'),
    false,
  );
});

test('CLI runs automatic plan steps once, streams without duplicate logs and pauses for manual evidence', async () => {
  const f = fake();
  await assert.rejects(
    f.client.plan('local', 'update'),
    (e) => e.exitCode === 3 && e.detail.step.id === 'accept',
  );
  assert.deepEqual(
    f.calls.filter((c) => c.path === '/api/local/run').map((c) => c.body.step),
    ['prepare', 'build'],
  );
  assert.deepEqual(
    f.events.filter((e) => e.type === 'log').map((e) => e.data.id),
    [1, 2],
  );
  const again = await cli(['plan'], f);
  assert.equal(again.code, 3);
  assert.equal(again.records.at(-1).error.step.id, 'accept');
  assert.equal(f.calls.filter((c) => c.path === '/api/local/run').length, 2);
  f.state.steps = [
    { id: 'git-clean', manual: true, review: 'specific-git-review', completed: null },
  ];
  await assert.rejects(
    f.client.plan('local'),
    (e) => e.detail.step.review === 'specific-git-review',
  );
});

test('CLI watching detects retention gaps, replaced jobs, restarted launchers and abort without cancellation', async () => {
  const f = fake();
  f.state.terminal = {
    session: 'session-2',
    sequence: 9,
    entries: [
      { id: 8, text: 'done' },
      { id: 9, text: 'done2' },
    ],
  };
  f.state.history = [{ id: 'old-job', status: 'passed' }];
  f.state.job = { id: 'new-job', status: 'running' };
  const result = await f.client.watch('local', {
    job: 'old-job',
    after: 2,
    terminalSession: 'session-1',
  });
  assert.equal(result.job.id, 'old-job');
  assert.deepEqual(
    f.events.filter((e) => e.type === 'gap').map((e) => e.data.reason),
    ['terminal_session_changed', 'terminal_retention'],
  );
  await assert.rejects(f.client.watch('local', { job: 'unknown' }), (e) => e.exitCode === 3);
  const abort = new AbortController();
  f.client.signal = abort.signal;
  f.client.sleep = async () => abort.abort();
  await assert.rejects(f.client.watch('local', { job: 'new-job' }));
  assert.equal(
    f.calls.some((c) => c.path.includes('cancel')),
    false,
  );
});

test('CLI reconciles verified runtime deletions without touching active or unrelated keys', async () => {
  const obsolete = 'launcher.runtime.dinahosting.main.Old12345.password';
  const active = 'launcher.runtime.dinahosting.main.New12345.password';
  const other = 'launcher.runtime.dinahosting.dev.Old12345.password';
  const pending = 'launcher.runtime.dinahosting.main.Keep1234.password';
  const passwords = Object.fromEntries(
    [obsolete, active, other, pending].map((name) => [name, 'fictional-key']),
  );
  const f = fake({ values: passwords });
  Object.assign(f.state, {
    targets: [{ id: 'main', environment: 'main' }],
    runtimeGeneration: { generation: 'New12345' },
    job: { id: 'prune-job', step: 'prune-runtime', status: 'passed' },
    runtimeCleanup: { job: 'prune-job', verified: false, keyGenerations: ['Old12345', 'New12345'] },
    steps: [{ id: 'prune-runtime', completed: true }],
  });
  await f.client.watch('dinahosting', { job: 'prune-job', cleanupRuntimeKeys: true });
  f.state.runtimeCleanup.verified = true;
  await f.client.watch('dinahosting', { job: 'prune-job' });
  assert.equal(
    f.calls.some((call) => call.path === '/api/deployment/secrets'),
    false,
  );
  await f.client.unlock();
  f.conflict();
  await assert.rejects(f.client.plan('dinahosting'), /ha cambiado/);
  assert.equal(f.client.vault.dirty, false);
  assert.ok(f.client.vault.names().includes(obsolete));
  f.client.vault.lock();
  assert.equal((await f.client.plan('dinahosting')).status, 'done');
  const { [obsolete]: _removed, ...retained } = passwords;
  assert.deepEqual(f.values(), { ...values, ...retained });
  assert.deepEqual(f.events.find((event) => event.type === 'runtime-keys-cleaned').data, {
    removed: 1,
    job: 'prune-job',
  });
});

test('CLI prepares SFTP from logical secrets and supplies the exact upload/removal confirmation tokens', async () => {
  const f = fake({
    values: { 'sftp.user': 'fictional-user', 'sftp.password': 'fictional-sftp-private-password' },
  });
  await f.client.applyProfile('dinahosting');
  const profile = f.calls.filter((c) => c.path === '/api/deployment/profile').at(-1).body;
  assert.match(
    profile['sftp.uri'],
    /^sftp:\/\/fictional-user:fictional-sftp-private-password@example.invalid\/app$/,
  );
  await f.client.launch('dinahosting', 'upload', {
    confirmation: 'confirmed',
    plan: 'reviewed-upload-id',
  });
  assert.deepEqual(f.calls.find((c) => c.path === '/api/dinahosting/run').body, {
    step: 'upload',
    confirmation: 'confirmed',
    plan: 'reviewed-upload-id',
  });
  assert.equal(
    f.calls.filter((c) => c.path === '/api/deployment/profile').at(-1).body.renew,
    'true',
  );
  f.client.event('profile', profile);
  assert.equal(JSON.stringify(f.events).includes('fictional-sftp-private-password'), false);
});

test('CLI private input can edit/rename/rekey secrets without revealing values or accepting password arguments', async () => {
  const f = fake();
  let result = await cli(
    ['secrets', 'set', 'private.new', '--input', '-'],
    f,
    JSON.stringify({ value: 'fictional-new-private-value' }),
    { DEPLOY_ASSISTANT_PASSWORD: masterPassword },
  );
  assert.equal(result.code, 0);
  assert.equal(result.stdout.includes('fictional-new-private-value'), false);
  assert.equal(f.values()['private.new'], 'fictional-new-private-value');
  result = await cli(
    ['secrets', 'rename', 'private.new', 'private.renamed', '--password-stdin'],
    f,
    masterPassword + '\r\n',
  );
  assert.equal(result.code, 0);
  assert.equal(f.values()['private.new'], undefined);
  result = await cli(['secrets', 'list', '--password-stdin'], f, 'wrong-password-but-long-enough');
  assert.equal(result.code, 1);
  assert.equal(result.stdout.includes('wrong-password'), false);
  result = await cli(['status', '--password', masterPassword], f);
  assert.equal(result.code, 2);
  assert.equal(result.stdout.includes(masterPassword), false);
  result = await cli(['plan', '--confirmation', 'confirmed'], f);
  assert.equal(result.code, 2, 'No blanket confirmation for plans');
  result = await cli(['config', 'save', '--input', '.local/secrets.enc.json'], f);
  assert.equal(result.code, 2, 'Private paths are rejected before filesystem reads');
  result = await cli(['watch', '--after', '5'], f);
  assert.equal(result.code, 2, 'A cursor must identify the journal session');
  result = await cli(['plan', '--destination', 'aws'], f);
  assert.equal(result.code, 2);
  assert.match(result.stdout, /simulado/);
  const nextPassword = 'fictional-cli-new-master-password';
  result = await cli(
    ['secrets', 'rekey', '--input', '-'],
    f,
    JSON.stringify({ password: nextPassword }),
    { DEPLOY_ASSISTANT_PASSWORD: masterPassword },
  );
  assert.equal(result.code, 0);
  assert.equal(result.stdout.includes(nextPassword), false);
  assert.equal(
    decryptSecrets(f.encoded(), nextPassword)['private.renamed'],
    'fictional-new-private-value',
  );
});

test('CLI binary works against the real loopback API and encrypted temporary vault without a browser', async (t) => {
  const root = await mkdtemp(resolve(tmpdir(), 'deploy-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeConfiguration(root);
  await writeFile(resolve(root, '.gitignore'), '.local/\n');
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      windowsHide: true,
      stdio: 'pipe',
      env: publicEnvironment(),
    });
  git('init', '-b', 'main');
  git('add', '.');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'fixture',
  );
  await mkdir(resolve(root, '.local/local'), { recursive: true });
  await writeFile(
    resolve(root, '.local/local/secrets.enc.json'),
    encryptSecrets(values, masterPassword),
  );
  const state = makeState();
  const controller = {
    snapshot: async () => state,
    close: async () => {},
    activity: () => ({ busy: false, running: false }),
  };
  const assistant = createAssistantServer({ root, controller, env: publicEnvironment() });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const url = `http://127.0.0.1:${assistant.server.address().port}`;
  const execute = (args, stdin = '', privateEnv = {}) =>
    new Promise((done, reject) => {
      const child = spawn(
        process.execPath,
        [resolve('utils/deploy-assistant/cli.mjs'), ...args, '--url', url],
        {
          windowsHide: true,
          env: { ...publicEnvironment(), ...privateEnv },
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
      let stdout = '',
        stderr = '';
      child.stdout.on('data', (data) => (stdout += data));
      child.stderr.on('data', (data) => (stderr += data));
      child.on('error', reject);
      child.on('close', (code) => done({ code, stdout, stderr }));
      child.stdin.end(stdin);
    });
  const result = await execute(['secrets', 'list', '--password-stdin'], masterPassword);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).data.names, Object.keys(values).sort());
  assert.equal(result.stdout.includes(runtimeSecret), false);
  const added = await execute(
    ['secrets', 'generate', 'new.secret', '--password-stdin'],
    masterPassword,
  );
  assert.equal(added.code, 0, added.stdout);
  const saved = decryptSecrets(
    await readFile(resolve(root, '.local/local/secrets.enc.json'), 'utf8'),
    masterPassword,
  );
  assert.match(saved['new.secret'], /^[a-f0-9]{64}$/);
  assert.equal(added.stdout.includes(saved['new.secret']), false);
  const status = await execute(['status']);
  assert.equal(status.code, 0, status.stdout);
  assert.equal(status.stdout.includes('csrf'), false);
  const context = await (await fetch(url + '/api/deployment/state')).json();
  const headers = { Origin: url, 'X-CSRF-Token': context.csrf, 'Content-Type': 'application/json' };
  const master = await (await fetch(url + '/api/deployment/secrets', { headers })).json();
  const tokenRequest = async (body, extra = {}) =>
    fetch(url + '/api/deployment/tokens', {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    });
  assert.equal(
    (await tokenRequest({ action: 'list' }, { Origin: 'https://example.invalid' })).status,
    403,
  );
  assert.equal((await tokenRequest({ action: 'list' }, { 'X-CSRF-Token': 'invalid' })).status, 403);
  assert.equal(
    (
      await tokenRequest({
        action: 'create',
        expiresAt: new Date(Math.floor(Date.now() / 1000) * 1000 + 60000).toISOString(),
        reference: master.reference,
        version: 'old-version',
      })
    ).status,
    409,
  );
  const registration = await tokenRequest({
    action: 'create',
    expiresAt: new Date(Math.floor(Date.now() / 1000) * 1000 + 600000).toISOString(),
    reference: master.reference,
    version: master.version,
  });
  assert.equal(registration.status, 200, await registration.clone().text());
  const created = await registration.json();
  assert.equal('privateKey' in created, false);
  const token = await sealUnlockToken(
    created.publicKey,
    created.expiresAt,
    masterPassword,
    created.binding,
  );
  for (const result of [
    await execute(['secrets', 'list', '--token-stdin'], token + '\r\n'),
    await execute(['secrets', 'list'], '', { DEPLOY_ASSISTANT_TOKEN: token }),
    await execute(['secrets', 'list', '--token-env', 'FIXTURE_TOKEN'], '', {
      FIXTURE_TOKEN: token,
    }),
  ]) {
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.ok(JSON.parse(result.stdout).data.names.includes('google.clientSecret'));
    assert.ok(!result.stdout.includes(token));
    assert.ok(!result.stdout.includes(masterPassword));
    assert.ok(!result.stdout.includes('privateKey'));
  }
  assert.equal((await execute(['secrets', 'list', '--token', token])).code, 2);
  assert.equal(
    (await execute(['secrets', 'list', '--token-stdin', '--password-stdin'], token)).code,
    2,
  );
  assert.equal((await execute(['secrets', 'list', '--token-stdin'], 'invalid-token')).code, 1);
  assert.equal(
    (
      await execute(
        ['api', 'POST', '/api/deployment/tokens', '--input', '-'],
        JSON.stringify({
          action: 'key',
          publicKey: created.publicKey,
          expiresAt: created.expiresAt,
        }),
      )
    ).code,
    2,
  );
  const revoked = await tokenRequest({ action: 'revoke', id: created.id });
  assert.equal(revoked.status, 200);
  const rejected = await execute(['secrets', 'list', '--token-stdin'], token);
  assert.equal(rejected.code, 1);
  assert.ok(!rejected.stdout.includes(token));
});
