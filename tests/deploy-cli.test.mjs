import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { AssistantClient } from '../utils/deploy-assistant/cli-client.mjs';
import { runCli } from '../utils/deploy-assistant/cli.mjs';
import { createAssistantServer } from '../utils/deploy-assistant/server.mjs';
import { encryptSecrets, decryptSecrets } from '../apps/backend/dist/secrets.js';
import { publicEnvironment } from '../utils/deploy-assistant/local-runtime.mjs';
import { writeConfiguration } from './config-fixture.mjs';

const masterPassword = 'fictional-cli-master-password';
const runtimeSecret = 'fictional-google-secret-not-for-output';
const values = {
  'google.clientSecret': runtimeSecret,
  'private.unused': 'fictional-unrelated-private-value',
};
const makeState = () => ({
  checkout: { branch: 'main', revision: 'a', fingerprint: 'fp', environment: 'main' },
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
  const vaultEntries = { ...values, ...options.values };
  let vaultUnlocked = options.unlocked ?? true;
  let context = 'context-1';
  let counter = 0;
  let awsPlatformJob = options.awsPlatformJob ?? null;
  let awsPlatformPoll = 0;
  const state = makeState();
  const calls = [];
  const events = [];
  const fetch = async (url, request = {}) => {
    const parsed = new URL(url);
    const path = parsed.pathname;
    const body = request.body ? JSON.parse(request.body) : undefined;
    calls.push({ path, search: parsed.search, ...request, body });
    const json = (data, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    if (path === '/api/deployment/state')
      return json({
        configurationVersion: 8,
        csrf: 'fictional-csrf-token',
        context,
        environment: 'main',
        enabledDestinations: ['local', 'dinahosting', 'aws'],
        vault: {
          exists: true,
          unlocked: vaultUnlocked,
          dirty: false,
          expiresAt: vaultUnlocked ? '2026-12-19T16:00:00.000Z' : null,
          count: vaultUnlocked ? Object.keys(vaultEntries).length : 0,
        },
      });
    assert.equal(request.headers.Origin, 'http://127.0.0.1:4317');
    assert.equal(request.headers['X-CSRF-Token'], 'fictional-csrf-token');
    if (path === '/api/vault/state')
      return json({
        exists: true,
        unlocked: vaultUnlocked,
        dirty: false,
        expiresAt: vaultUnlocked ? '2026-12-19T16:00:00.000Z' : null,
        count: vaultUnlocked ? Object.keys(vaultEntries).length : 0,
        names: vaultUnlocked ? Object.keys(vaultEntries).sort() : [],
        webAuthorized: false,
      });
    if (path === '/api/vault/entries') {
      if (!vaultUnlocked) return json({ error: 'Almacén bloqueado.', code: 'VAULT_LOCKED' }, 409);
      if (body.action === 'put') vaultEntries[body.name] = body.value;
      else if (body.action === 'generate') vaultEntries[body.name] = 'a'.repeat(64);
      else if (body.action === 'remove') delete vaultEntries[body.name];
      else if (body.action === 'rename') {
        vaultEntries[body.newName] = vaultEntries[body.name];
        delete vaultEntries[body.name];
      }
      return json({ saved: true, name: body.newName ?? body.name });
    }
    if (path === '/api/configuration/runtime-prepare') {
      if (!vaultUnlocked) return json({ error: 'Almacén bloqueado.', code: 'VAULT_LOCKED' }, 409);
      if (options.missing)
        return json(
          { error: 'Faltan secretos.', code: 'MISSING_SECRETS', missing: ['absent.secret'] },
          409,
        );
      state.runtimeGeneration = {
        generation: 'new-generation',
        passwordName: 'launcher.runtime.local.main.new-generation.password',
      };
      return json({
        generation: 'new-generation',
        runtimeFile: 'runtime.yaml',
        keyEnv: 'APP_SECRETS_KEY',
        count: 1,
        passwordName: 'launcher.runtime.local.main.new-generation.password',
      });
    }
    if (path === '/api/configuration/runtime-activate') {
      if (!vaultUnlocked) return json({ error: 'Almacén bloqueado.', code: 'VAULT_LOCKED' }, 409);
      return json({ ok: true, generation: 'new-generation' });
    }
    if (
      [
        '/api/configuration/load',
        '/api/configuration/preview',
        '/api/configuration/connection',
        '/api/configuration/secrets',
        '/api/configuration/probe-sftp',
        '/api/configuration/probe-mysql',
      ].includes(path)
    )
      return json({ valid: true, ok: true, files: [], reference: 'configuration-ref' });
    if (path === '/api/local/state' || path === '/api/dinahosting/state') return json(state);
    if (path === '/api/aws/state')
      return json({
        branch: 'main',
        environment: 'main',
        context,
        enabled: true,
        profile: { 'credentials.profile': 'fixture-aws' },
        job: awsPlatformJob,
      });
    if (path === '/api/aws/check') {
      if (body.step === 'review')
        return json({
          review: { id: 'review-id-1', revision: 'a'.repeat(40), stacks: [] },
          context,
          environment: 'main',
        });
      return json({ ok: true, step: body.step, context, environment: 'main' });
    }
    if (path === '/api/aws/platform') {
      awsPlatformJob = {
        id: 'platform-job-1',
        status: 'running',
        verifiedRevision: 'a'.repeat(40),
      };
      return json({ job: awsPlatformJob, context, environment: 'main' }, 202);
    }
    if (path === '/api/aws/platform/state') {
      awsPlatformPoll++;
      if (awsPlatformJob?.status === 'running' && awsPlatformPoll >= 2)
        awsPlatformJob = { ...awsPlatformJob, status: 'succeeded' };
      return json({ job: awsPlatformJob, context, environment: 'main' });
    }
    if (path === '/api/aws/pipeline') {
      return json({
        execution: '11111111-2222-3333-4444-555555555555',
        revision: 'a'.repeat(40),
        messages: [`${body.step} ok`],
        context,
        environment: 'main',
      });
    }
    if (path === '/api/local/process') {
      state.process = body.process;
      return json({ ok: true });
    }
    if (path === '/api/local/run' || path === '/api/local/control') {
      const step = body.step ?? body.action;
      const id = 'job-' + ++counter;
      const job = { id, step, status: 'passed' };
      state.job = job;
      state.history.push(job);
      if (state.steps.find((s) => s.id === step))
        state.steps.find((s) => s.id === step).completed = true;
      if (step === 'start') state.application.running = true;
      state.terminal.entries.push({ id: ++state.terminal.sequence, text: step + ' done\r\n' });
      return json({ job: id }, 202);
    }
    if (path === '/api/deployment/profile/apply' || path === '/api/deployment/profile') {
      if (!vaultUnlocked && path.endsWith('/apply'))
        return json({ error: 'Almacén bloqueado.', code: 'VAULT_LOCKED' }, 409);
      return json({ ok: true, configured: true });
    }
    if (path === '/api/dinahosting/clean-runtime-keys') {
      if (options.cleanFail) return json({ error: 'El fichero ha cambiado.' }, 409);
      delete vaultEntries['launcher.runtime.dinahosting.main.Old12345.password'];
      return json({ removed: 1, names: ['launcher.runtime.dinahosting.main.Old12345.password'] });
    }
    if (path === '/api/dinahosting/run') return json({ job: 'remote-job' }, 202);
    return json({ error: 'Unknown test route: ' + path }, 404);
  };
  const client = new AssistantClient({
    fetch,
    emit: (e) => events.push(e),
    sleep: async () => {},
  });
  return {
    client,
    fetch,
    state,
    calls,
    events,
    entries: vaultEntries,
    setUnlocked: (v) => {
      vaultUnlocked = v;
    },
    change: () => {
      context = 'context-2';
    },
  };
}

async function cli(args, fixture, stdin = '', env = {}) {
  let stdout = '';
  const code = await runCli(args, {
    fetch: fixture.fetch,
    sleep: async () => {},
    input: Readable.from([stdin]),
    output: { write: (s) => (stdout += s) },
    env,
  });
  return {
    code,
    stdout,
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

test('CLI delegates runtime preparation and activation to server without touching credentials', async () => {
  const f = fake();
  const prepared = await f.client.prepareRuntime('local');
  assert.equal(prepared.count, 1);
  assert.ok(f.calls.some((c) => c.path === '/api/configuration/runtime-prepare'));
  await f.client.launch('local', 'start');
  assert.ok(f.calls.some((c) => c.path === '/api/configuration/runtime-activate'));
  assert.ok(f.calls.some((c) => c.path === '/api/local/control' && c.body.action === 'start'));
  // No passwords or secret files ever sent or received.
  assert.equal(
    f.calls.some((c) => c.body && 'password' in c.body),
    false,
  );
  f.client.close();
});

test('CLI surfaces VAULT_LOCKED, missing secrets and stale configuration context with exit code 3', async () => {
  const locked = fake({ unlocked: false });
  const vaultStatus = await cli(['vault', 'status'], locked);
  assert.equal(vaultStatus.code, 0);
  assert.equal(vaultStatus.records[0].data.unlocked, false);

  const lockedApply = await cli(['profile', 'apply'], locked);
  assert.equal(lockedApply.code, 3);
  assert.equal(lockedApply.records[0].error.code, 'VAULT_LOCKED');

  const lockedList = await cli(['secrets', 'list'], locked);
  assert.equal(lockedList.code, 3);
  assert.equal(lockedList.records[0].error.code, 'VAULT_LOCKED');

  const missing = fake({ missing: true });
  await assert.rejects(
    missing.client.prepareRuntime('local'),
    (e) => e.exitCode === 3 && e.detail.missing[0] === 'absent.secret',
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

test('CLI reconciles verified Dinahosting runtime deletions server-side', async () => {
  const obsolete = 'launcher.runtime.dinahosting.main.Old12345.password';
  const f = fake({ values: { [obsolete]: 'fictional-key' } });
  Object.assign(f.state, {
    targets: [{ id: 'main', environment: 'main' }],
    runtimeGeneration: { generation: 'New12345' },
    job: { id: 'prune-job', step: 'prune-runtime', status: 'passed' },
    runtimeCleanup: { job: 'prune-job', verified: false, keyGenerations: ['Old12345', 'New12345'] },
    steps: [{ id: 'prune-runtime', completed: true }],
  });
  await f.client.watch('dinahosting', { job: 'prune-job', cleanupRuntimeKeys: true });
  assert.equal(
    f.calls.some((c) => c.path === '/api/dinahosting/clean-runtime-keys'),
    false,
  );
  f.state.runtimeCleanup.verified = true;
  assert.equal((await f.client.plan('dinahosting')).status, 'done');
  assert.equal(
    f.calls.some((c) => c.path === '/api/dinahosting/clean-runtime-keys'),
    true,
  );
  assert.deepEqual(f.events.find((event) => event.type === 'runtime-keys-cleaned').data, {
    removed: 1,
    job: 'prune-job',
  });
});

test('CLI operates Dinahosting profile apply, upload and passenger without touching SFTP/runtime passwords', async () => {
  const f = fake();
  f.state.runtimeGeneration = { generation: 'Gen12345', uploaded: true };
  await f.client.applyProfile('dinahosting');
  assert.ok(f.calls.some((c) => c.path === '/api/deployment/profile/apply'));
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
    f.calls.filter((c) => c.path === '/api/deployment/profile/apply').at(-1).body.renew,
    'true',
  );
  await f.client.launch('dinahosting', 'passenger');
  const passengerBody = f.calls.filter((c) => c.path === '/api/dinahosting/run').at(-1).body;
  assert.deepEqual(passengerBody, { step: 'passenger', generation: 'Gen12345' });
  assert.equal('password' in passengerBody, false);
});

test('CLI supports full AWS status, steps, platform confirmation/wait, pipeline and plan', async () => {
  const f = fake();
  const status = await cli(['status', '--destination', 'aws'], f);
  assert.equal(status.code, 0);
  assert.equal(status.records[0].data.profile['credentials.profile'], 'fixture-aws');

  // AWS plan pauses with exit code 3 at platform confirmation after running check steps.
  const firstPlan = await cli(['plan', 'update', '--destination', 'aws'], f);
  assert.equal(firstPlan.code, 3);
  assert.equal(firstPlan.records.at(-1).error.step.id, 'platform');
  assert.equal(firstPlan.records.at(-1).error.review.id, 'review-id-1');

  // Explicit platform confirmation + --wait polls until succeeded.
  const deployPlatform = await cli(
    [
      'run',
      'platform',
      '--destination',
      'aws',
      '--confirmation',
      'confirmed',
      '--review',
      'review-id-1',
      '--wait',
    ],
    f,
  );
  assert.equal(deployPlatform.code, 0);
  assert.equal(deployPlatform.records.at(-1).data.job.status, 'succeeded');

  // Once platform is succeeded for the reviewed revision, plan runs pipeline steps and pauses at accept.
  const secondPlan = await cli(['plan', 'update', '--destination', 'aws'], f);
  assert.equal(secondPlan.code, 3);
  assert.equal(secondPlan.records.at(-1).error.step.id, 'accept');
  assert.deepEqual(
    f.calls.filter((c) => c.path === '/api/aws/pipeline').map((c) => c.body.step),
    ['connection', 'foundation', 'catalog', 'runtime', 'build', 'publish', 'smoke'],
  );

  // Explicit accept verification completes.
  const accepted = await cli(
    ['run', 'accept', '--destination', 'aws', '--confirmation', 'verified'],
    f,
  );
  assert.equal(accepted.code, 0);
  assert.equal(accepted.records[0].data.accepted, true);
});

test('CLI manages secrets via server hot vault without revealing values and rejects retired flags', async () => {
  const f = fake();
  let result = await cli(
    ['secrets', 'set', 'private.new', '--input', '-'],
    f,
    JSON.stringify({ value: 'fictional-new-private-value' }),
  );
  assert.equal(result.code, 0);
  assert.equal(result.stdout.includes('fictional-new-private-value'), false);
  assert.equal(f.entries['private.new'], 'fictional-new-private-value');

  result = await cli(['secrets', 'rename', 'private.new', 'private.renamed'], f);
  assert.equal(result.code, 0);
  assert.equal(f.entries['private.new'], undefined);
  assert.equal(f.entries['private.renamed'], 'fictional-new-private-value');

  // Retired flags and commands are cleanly rejected with exit code 2.
  for (const invalidArgs of [
    ['secrets', 'list', '--password-stdin'],
    ['secrets', 'list', '--token-stdin'],
    ['secrets', 'rekey', '--input', '-'],
    ['status', '--password', masterPassword],
    ['config', 'save', '--input', '.local/secrets.enc.json'],
    ['watch', '--after', '5'],
    ['api', 'POST', '/api/vault/reveal', '--input', '-'],
    ['api', 'POST', '/api/deployment/tokens', '--input', '-'],
  ]) {
    const res = await cli(invalidArgs, f, '{}');
    assert.equal(res.code, 2, `Expected code 2 for ${invalidArgs.join(' ')}`);
  }
});

test('CLI binary operates against the real loopback API once human unlocks the hot server vault', async (t) => {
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
    configure: () => {},
  };
  const assistant = createAssistantServer({ root, controller, env: publicEnvironment() });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const url = `http://127.0.0.1:${assistant.server.address().port}`;
  const execute = (args, stdin = '') =>
    new Promise((done, reject) => {
      const child = spawn(
        process.execPath,
        [resolve('utils/deploy-assistant/cli.mjs'), ...args, '--url', url],
        {
          windowsHide: true,
          env: publicEnvironment(),
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (data) => (stdout += data));
      child.stderr.on('data', (data) => (stderr += data));
      child.on('error', reject);
      child.on('close', (code) => done({ code, stdout, stderr }));
      child.stdin.end(stdin);
    });

  // Before human unlocks: CLI reports locked cleanly with exit code 3.
  const locked = await execute(['secrets', 'list']);
  assert.equal(locked.code, 3);
  assert.equal(JSON.parse(locked.stdout).error.code, 'VAULT_LOCKED');

  // Human unlocks once in server RAM via web API.
  const ctx = await (await fetch(url + '/api/deployment/state')).json();
  const unlock = await fetch(url + '/api/vault/unlock', {
    method: 'POST',
    headers: { Origin: url, 'X-CSRF-Token': ctx.csrf, 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: masterPassword }),
  });
  assert.equal(unlock.status, 200);

  // Agent CLI now runs completely without passwords or tokens!
  const listed = await execute(['secrets', 'list']);
  assert.equal(listed.code, 0, listed.stdout + listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout).data.names, Object.keys(values).sort());
  assert.equal(listed.stdout.includes(runtimeSecret), false);

  const generated = await execute(['secrets', 'generate', 'new.secret']);
  assert.equal(generated.code, 0, generated.stdout);
  const saved = decryptSecrets(
    await readFile(resolve(root, '.local/local/secrets.enc.json'), 'utf8'),
    masterPassword,
  );
  assert.match(saved['new.secret'], /^[a-f0-9]{64}$/);
  assert.equal(generated.stdout.includes(saved['new.secret']), false);

  const applied = await execute(['profile', 'apply']);
  assert.equal(applied.code, 0, applied.stdout);

  const status = await execute(['status']);
  assert.equal(status.code, 0, status.stdout);
  assert.equal(status.stdout.includes('csrf'), false);

  const awsStatus = await execute(['status', '--destination', 'aws']);
  assert.equal(awsStatus.code, 0, awsStatus.stdout);
});
