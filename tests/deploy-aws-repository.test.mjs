import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import { parse, stringify } from 'yaml';
import { writeConfiguration } from './config-fixture.mjs';
import { publicEnvironment } from '../utils/deploy-assistant/local-runtime.mjs';
import { createRuntimeConfiguration } from '../utils/deploy-assistant/runtime-configuration.mjs';
import { createAssistantServer } from '../utils/deploy-assistant/server.mjs';
import { checkAwsPrerequisite } from '../utils/deploy-assistant/aws-preflight.mjs';

const exec = promisify(execFile);
const sha = 'a'.repeat(40);
const remoteUrl = 'git@github.com:fixture-owner/fixture-repository.git';

async function gitFixture(t) {
  const directory = await mkdtemp(resolve(tmpdir(), 'template-aws-git-'));
  t.after(async () => {
    assert.ok(
      directory.startsWith(resolve(tmpdir()) + sep) && directory.includes('template-aws-git-'),
    );
    await rm(directory, { recursive: true, force: true });
  });
  const root = resolve(directory, 'checkout'),
    bare = resolve(directory, 'remote.git');
  const emptyConfig = resolve(directory, 'gitconfig');
  await mkdir(root);
  await writeFile(emptyConfig, '');
  const env = { ...publicEnvironment(), GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
  const git = async (...args) =>
    (
      await exec('git', args, {
        cwd: root,
        env,
        windowsHide: true,
        timeout: 10000,
      })
    ).stdout.trim();
  await git('init', '-b', 'main');
  await git('init', '--bare', '--initial-branch=main', bare);
  await writeConfiguration(root);
  const destination = resolve(root, 'config/destinations/aws.yaml');
  const config = parse(await readFile(destination, 'utf8'));
  config.infrastructure.aws.repository = { owner: 'fixture-owner', name: 'fixture-repository' };
  await writeFile(destination, stringify(config));
  await writeFile(resolve(root, '.gitignore'), '.local/\n');
  await writeFile(resolve(root, 'README.md'), 'fixture');
  await git('add', '.');
  const commit = () =>
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-am',
      'fixture',
    );
  await commit();
  await git('branch', 'feature/example');
  await git('remote', 'add', 'origin', remoteUrl);
  await git('push', bare, 'HEAD:refs/heads/main', 'HEAD:refs/heads/dev');
  const calls = [];
  let afterQuery = () => {};
  const execute = async (command, args, settings) => {
    assert.equal(command, 'git');
    calls.push(args);
    if (args.includes('ls-remote')) {
      assert.equal(args.at(-2), 'origin');
      args = [...args.slice(0, -2), bare, args.at(-1)];
    }
    const result = await exec(command, args, {
      ...settings,
      env: { ...settings.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' },
    });
    if (args.includes('ls-remote')) await afterQuery();
    return result;
  };
  const editor = createRuntimeConfiguration({ root, remote: {} });
  const check = (environment = 'main', gitApproval = {}) =>
    checkAwsPrerequisite({
      step: 'repository',
      root,
      state: { environment },
      effective: editor.effective,
      env,
      execute,
      gitApproval,
    });
  return { root, bare, git, commit, check, execute, calls, during: (fn) => (afterQuery = fn) };
}

test('AWS rama remota: Git real contrasta main y dev desde una rama auxiliar sin fetch ni push', async (t) => {
  const s = await gitFixture(t);
  const revision = await s.git('rev-parse', 'HEAD');
  const refs = await s.git('for-each-ref', '--format=%(refname) %(objectname)');
  for (const [branch, environment] of [
    ['main', 'main'],
    ['feature/example', 'dev'],
  ]) {
    await s.git('switch', branch);
    const result = await s.check(environment);
    assert.deepEqual(result.source, {
      repository: 'fixture-owner/fixture-repository',
      branch: environment,
      revision,
      localBranch: branch,
    });
    assert.match(result.messages.join(' '), /no acredita.*CodeConnections/);
  }
  assert.equal(await s.git('status', '--porcelain'), '');
  assert.equal(await s.git('for-each-ref', '--format=%(refname) %(objectname)'), refs);
  assert.ok(
    s.calls.every((args) => !['fetch', 'push', 'pull', 'switch', 'commit'].includes(args[0])),
  );
  await assert.rejects(access(resolve(s.root, '.git/FETCH_HEAD')), { code: 'ENOENT' });
});

test('AWS rama remota: cambios sin commit requieren consentimiento vigente y los commits deben estar publicados', async (t) => {
  const s = await gitFixture(t);
  const original = await s.git('rev-parse', 'HEAD');
  await writeFile(resolve(s.root, 'README.md'), 'changed fixture');
  let proof;
  await assert.rejects(s.check(), (error) => {
    assert.equal(error.code, 'GIT_CONFIRMATION_REQUIRED');
    assert.match(error.message, /podría no ser trazable/);
    proof = error.review;
    return true;
  });
  assert.ok(!s.calls.some((args) => args.includes('ls-remote')));
  let consent;
  const approval = {
    confirmation: 'confirmed',
    review: proof,
    consent: () => consent,
    onConsent: (value) => {
      consent = value;
    },
  };
  const result = await s.check('main', approval);
  assert.equal(result.source.dirty, true);
  assert.equal(result.source.revision, original);
  assert.equal(result.source.workspaceRevision, original + '-dirty');
  assert.match(result.messages.join(' '), /CodePipeline publicará el commit remoto/);
  assert.equal((await s.check('main', { consent: () => consent })).source.dirty, true);
  const path = resolve(s.root, 'config/base.yaml');
  const saved = await readFile(path, 'utf8');
  await writeFile(path, saved + '\n# first change\n');
  let changedProof;
  await assert.rejects(s.check('main', approval), (error) => {
    changedProof = error.review;
    return error.code === 'GIT_CONFIRMATION_REQUIRED' && error.review !== proof;
  });
  await s.check('main', { ...approval, review: changedProof });
  await writeFile(path, saved + '\n# other change\n');
  await assert.rejects(
    s.check('main', { ...approval, review: changedProof }),
    (error) => error.code === 'GIT_CONFIRMATION_REQUIRED' && error.review !== changedProof,
  );
  await writeFile(path, saved);
  await s.commit();
  await assert.rejects(s.check(), /SHA.*no coincide con HEAD/);
  assert.equal(await s.git('--git-dir', s.bare, 'rev-parse', 'refs/heads/main'), original);
});

test('AWS rama remota: omitir comprueba Git local y exige consentimiento sin consultar origin ni el remoto', async (t) => {
  const s = await gitFixture(t);
  await writeFile(resolve(s.root, 'README.md'), 'dirty fixture');
  let review;
  await assert.rejects(s.check('main', { skipRemote: true }), (error) => {
    review = error.review;
    return error.code === 'GIT_CONFIRMATION_REQUIRED';
  });
  const result = await s.check('main', { skipRemote: true, confirmation: 'confirmed', review });
  assert.equal(result.git.dirty, true);
  assert.equal(result.source, undefined);
  assert.ok(!s.calls.some((args) => args.includes('ls-remote')));
});

test('AWS rama remota: detecta rama ausente y HEAD separado con Git real', async (t) => {
  const s = await gitFixture(t);
  await s.git('--git-dir', s.bare, 'update-ref', '-d', 'refs/heads/main');
  await assert.rejects(s.check(), /No existe la rama remota main/);
  await s.git('switch', '--detach', 'HEAD');
  await assert.rejects(s.check(), /HEAD está separado/);
});

function mocked(options = {}) {
  const snapshot = { origin: remoteUrl, revision: sha, branch: 'main', dirty: false };
  const repository = { owner: 'fixture-owner', name: 'fixture-repository' };
  let query = async () => ({ stdout: `${sha}\trefs/heads/main\n` });
  const calls = [];
  const check = () =>
    checkAwsPrerequisite({
      root: process.cwd(),
      state: { environment: 'main' },
      step: 'repository',
      effective: async () => ({ valid: true, config: { infrastructure: { aws: { repository } } } }),
      env: {
        ...publicEnvironment(),
        AWS_SECRET_ACCESS_KEY: 'fixture-private-key',
        GIT_TRACE: '1',
        GIT_SSH_COMMAND: 'fixture-private-command',
        SSH_AUTH_SOCK: 'fixture-agent',
      },
      execute: async (command, args, settings) => {
        calls.push(args);
        assert.equal(command, 'git');
        assert.equal(settings.windowsHide, true);
        assert.equal(settings.env.AWS_SECRET_ACCESS_KEY, undefined);
        assert.equal(settings.env.GIT_TRACE, undefined);
        assert.equal(settings.env.GIT_SSH_COMMAND, undefined);
        assert.equal(settings.env.SSH_AUTH_SOCK, 'fixture-agent');
        assert.equal(settings.env.GIT_TERMINAL_PROMPT, '0');
        assert.equal(settings.env.GCM_INTERACTIVE, 'never');
        if (args.includes('ls-remote')) {
          assert.ok(args.includes('core.askPass='));
          assert.ok(args.some((arg) => arg.includes('StrictHostKeyChecking=yes')));
          return query();
        }
        return {
          stdout:
            args[0] === 'remote'
              ? snapshot.origin
              : args[0] === 'rev-parse'
                ? snapshot.revision
                : args[0] === 'branch'
                  ? snapshot.branch
                  : snapshot.dirty
                    ? ' M README.md'
                    : '',
        };
      },
      ...options,
    });
  return { check, snapshot, repository, calls, query: (fn) => (query = fn) };
}

test('AWS rama remota: contrasta GitHub HTTPS/SSH y rechaza otro destino sin mostrar la URL', async () => {
  for (const origin of [
    remoteUrl,
    'https://github.com/fixture-owner/fixture-repository.git',
    'ssh://git@github.com/fixture-owner/fixture-repository.git',
    'ssh://git@ssh.github.com:443/fixture-owner/fixture-repository.git',
  ]) {
    const s = mocked();
    s.snapshot.origin = origin;
    assert.equal((await s.check()).source.revision, sha);
  }
  for (const origin of [
    'https://github.com/other/repository.git',
    'https://fixture-private-token@github.com/fixture-owner/fixture-repository.git',
    'https://github.com.evil.invalid/fixture-owner/fixture-repository.git',
    'git@github-alias:fixture-owner/fixture-repository.git',
    'file:///fixture-private-path',
  ]) {
    const s = mocked();
    s.snapshot.origin = origin;
    await assert.rejects(s.check(), (error) => {
      assert.match(error.message, /origin no coincide/);
      assert.ok(!error.message.includes(origin));
      assert.ok(!error.message.includes('fixture-private'));
      return true;
    });
    assert.ok(!s.calls.some((args) => args.includes('ls-remote')));
  }
});

test('AWS rama remota: errores y respuestas inesperadas se sanean sin acreditar resultados', async () => {
  for (const [properties, expected] of [
    [{ code: 2 }, /No existe la rama/],
    [{ killed: true }, /tiempo permitido/],
    [{ stderr: 'Host key verification failed' }, /clave SSH/],
    [{ stderr: 'Permission denied (publickey)' }, /autenticar o acceder/],
    [{ stderr: 'Could not resolve hostname' }, /No se pudo consultar la rama remota/],
  ]) {
    const s = mocked();
    s.query(async () => {
      throw Object.assign(new Error('fixture-private-message'), {
        ...properties,
        stderr: (properties.stderr || '') + ' fixture-private-output',
      });
    });
    await assert.rejects(s.check(), (error) => {
      assert.match(error.message, expected);
      assert.ok(!error.message.includes('fixture-private'));
      return true;
    });
  }
  for (const stdout of [
    '',
    'fixture-private-output',
    `${sha}\trefs/heads/dev\n`,
    `${sha}\trefs/heads/main\n${sha}\trefs/heads/main\n`,
  ]) {
    const s = mocked();
    s.query(async () => ({ stdout }));
    await assert.rejects(s.check(), /Git no devolvió un SHA válido/);
  }
});

test('AWS rama remota: descarta checkout, origin o configuración cambiantes durante la consulta', async () => {
  for (const change of [
    (s) => {
      s.snapshot.dirty = true;
    },
    (s) => {
      s.snapshot.revision = 'b'.repeat(40);
    },
    (s) => {
      s.snapshot.origin = 'https://github.com/fixture-owner/fixture-repository.git';
    },
    (s) => {
      s.repository.name = 'changed-repository';
    },
  ]) {
    const s = mocked();
    s.query(async () => {
      change(s);
      return { stdout: `${sha}\trefs/heads/main\n` };
    });
    await assert.rejects(s.check(), /Cambió el checkout, origin o repositorio/);
  }
});

test('AWS rama remota HTTP: contexto/CSRF y resultado público con Git real y transporte local', async (t) => {
  const s = await gitFixture(t);
  const assistant = createAssistantServer({
    root: s.root,
    awsExecute: s.execute,
    controller: { activity: () => ({}), close: async () => {} },
    remoteController: { activity: () => ({}), close: async () => {} },
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const state = await (await fetch(origin + '/api/deployment/state')).json();
  const post = (body = {}, csrf = state.csrf) =>
    fetch(origin + '/api/aws/check', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ step: 'repository', context: state.context, ...body }),
    });
  assert.equal((await post({}, '')).status, 403);
  assert.equal((await post({ context: 'stale' })).status, 409);
  const response = await post();
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.source, {
    repository: 'fixture-owner/fixture-repository',
    branch: 'main',
    revision: await s.git('rev-parse', 'HEAD'),
    localBranch: 'main',
  });
  assert.ok(!JSON.stringify(result).includes(s.root));
  await writeFile(resolve(s.root, 'README.md'), 'dirty HTTP fixture');
  const dirtyState = await (await fetch(origin + '/api/deployment/state')).json();
  const pending = await (await post({ context: dirtyState.context })).json();
  assert.equal(pending.code, 'GIT_CONFIRMATION_REQUIRED');
  assert.match(pending.review, /^[a-f0-9]{64}$/);
  const accepted = await post({
    context: dirtyState.context,
    confirmation: 'confirmed',
    review: pending.review,
  });
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).source.dirty, true);
  assert.equal(
    (await post({ context: dirtyState.context })).status,
    200,
    'Reutiliza el consentimiento para el mismo estado',
  );
  await writeFile(
    resolve(s.root, 'config/base.yaml'),
    (await readFile(resolve(s.root, 'config/base.yaml'), 'utf8')) + '\n# changed after consent',
  );
  const changedState = await (await fetch(origin + '/api/deployment/state')).json();
  const stale = await post({
    context: changedState.context,
    confirmation: 'confirmed',
    review: pending.review,
  });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, 'GIT_CONFIRMATION_REQUIRED');
  s.during(() => writeFile(resolve(s.root, 'README.md'), 'changed during query'));
  const rejected = await post();
  assert.equal(rejected.status, 409);
  assert.ok(!Object.hasOwn(await rejected.json(), 'source'));
});
