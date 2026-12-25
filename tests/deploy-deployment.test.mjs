import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { writeConfiguration } from './config-fixture.mjs';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import {
  createGitManager,
  deploymentEnvironment,
} from '../utils/deploy-assistant/deployment-runtime.mjs';
import { createAssistantServer } from '../utils/deploy-assistant/server.mjs';
import { publicEnvironment } from '../utils/deploy-assistant/local-runtime.mjs';
import { loadConfig } from '../packages/config/dist/index.js';
import { encryptSecrets, decryptSecrets } from '../apps/backend/dist/secrets.js';
import { createDinahostingController } from '../utils/deploy-assistant/dinahosting-runtime.mjs';

async function fixture(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'deployment-context-'));
  t.after(async () => {
    assert.ok(
      resolve(root).startsWith(resolve(tmpdir()) + sep) && root.includes('deployment-context-'),
    );
    await rm(root, { recursive: true, force: true });
  });
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      env: publicEnvironment(),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
      .toString()
      .trim();
  git('init', '-b', 'dev');
  await writeFile(resolve(root, '.gitignore'), '.local/\n');
  await writeFile(resolve(root, 'tracked.txt'), 'original');
  await writeFile(resolve(root, 'other.txt'), 'original');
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
  git('branch', 'main');
  git('branch', 'feature/test');
  return { root, git };
}
test('Dinahosting: ramas auxiliares comparten dev, main selecciona su destino y omitir configuración borra credenciales', async (t) => {
  const { root } = await fixture(t);
  let branch = 'dev';
  const controller = createDinahostingController({
    root,
    env: publicEnvironment(),
    branchManaged: true,
    checkout: async () => ({ branch, sha: 'a'.repeat(40), revision: 'a'.repeat(40), dirty: false }),
  });
  t.after(() => controller.close());
  for (const environment of ['dev', 'main'])
    controller.configure({
      id: environment,
      name: environment,
      branch: environment,
      environment,
      host: 'sftp.example.invalid',
      port: '22',
      remoteDir: '/app/' + environment,
      url: 'https://' + environment + '.example.invalid',
      fingerprint: 'SHA256:' + 'a'.repeat(43),
      username: 'fixture',
      password: 'fictional-sftp-key',
    });
  assert.equal((await controller.snapshot()).selected, 'dev');
  branch = 'feature/test';
  assert.equal((await controller.snapshot()).selected, 'dev');
  branch = 'main';
  const main = await controller.snapshot();
  assert.equal(main.selected, 'main');
  assert.equal(main.targets.find((t) => t.id === 'main').remoteDir, '/app/main');
  controller.clear('main');
  assert.equal((await controller.snapshot()).selected, '');
  assert.equal(JSON.stringify(await controller.snapshot()).includes('fictional-sftp-key'), false);
  branch = 'dev';
  assert.equal((await controller.snapshot()).selected, 'dev');
});
test('Git: entorno inferido, confirmación vigente, cambios locales y bloqueo por actividad', async (t) => {
  const { root, git } = await fixture(t);
  let running = false;
  const manager = createGitManager({
    root,
    env: publicEnvironment(),
    guard: () => {
      if (running) throw new Error('running');
    },
  });
  assert.equal(deploymentEnvironment('feature/test'), 'dev');
  assert.equal(deploymentEnvironment('desconocida'), 'dev');
  assert.equal(deploymentEnvironment('main'), 'main');
  assert.equal(deploymentEnvironment('(HEAD separado)'), null);
  await writeFile(resolve(root, 'tracked.txt'), 'staged');
  git('add', 'tracked.txt');
  await writeFile(resolve(root, 'other.txt'), 'unstaged');
  await writeFile(resolve(root, 'new.txt'), 'untracked');
  const state = await manager.state();
  assert.deepEqual(state.changes, { staged: 1, unstaged: 1, untracked: 1 });
  await assert.rejects(
    manager.switchBranch({ branch: 'main', context: state.context }),
    /Confirma/,
  );
  await assert.rejects(
    manager.switchBranch({ branch: '-bad', context: state.context, confirmation: 'confirmed' }),
    /rama local/,
  );
  running = true;
  await assert.rejects(
    manager.switchBranch({ branch: 'main', context: state.context, confirmation: 'confirmed' }),
    /running/,
  );
  running = false;
  const changed = await manager.switchBranch({
    branch: 'feature/test',
    context: state.context,
    confirmation: 'confirmed',
  });
  assert.equal(changed.environment, 'dev');
  assert.equal(changed.dirty, true);
  await assert.rejects(manager.check(state.context), /checkout cambió/);
  const main = await manager.switchBranch({
    branch: 'main',
    context: changed.context,
    confirmation: 'confirmed',
  });
  assert.equal(main.environment, 'main');
  assert.equal(git('status', '--porcelain').split('\n').length, 3);
});

test('Git HTTP: limpio continúa; staged, unstaged y untracked exigen consentimiento vigente con Origin/CSRF', async (t) => {
  const { root, git } = await fixture(t);
  const assistant = createAssistantServer({ root, env: publicEnvironment() });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const state = () => fetch(origin + '/api/deployment/state').then((r) => r.json());
  const initial = await state();
  const post = (body, headers = {}) =>
    fetch(origin + '/api/deployment/git-check', {
      method: 'POST',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        'X-CSRF-Token': initial.csrf,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  assert.equal(
    (await post({ context: initial.context }, { Origin: 'https://other.example' })).status,
    403,
  );
  assert.equal((await post({ context: initial.context }, { 'X-CSRF-Token': 'wrong' })).status, 403);
  assert.equal((await post({ context: initial.context, command: 'arbitrary' })).status, 400);
  assert.equal((await post({ context: initial.context })).status, 200);
  await mkdir(resolve(root, '.local'));
  await writeFile(resolve(root, '.local/ignored-fixture.txt'), 'synthetic ignored data');
  assert.equal((await state()).context, initial.context);
  await writeFile(resolve(root, 'tracked.txt'), 'staged');
  git('add', 'tracked.txt');
  await writeFile(resolve(root, 'other.txt'), 'unstaged');
  await writeFile(resolve(root, 'new.txt'), 'untracked');
  const dirty = await state();
  assert.deepEqual(dirty.changes, { staged: 1, unstaged: 1, untracked: 1 });
  assert.equal((await post({ context: initial.context, confirmation: 'confirmed' })).status, 409);
  const warning = await post({ context: dirty.context });
  assert.equal(warning.status, 409);
  assert.match((await warning.json()).error, /podría no ser trazable/);
  assert.equal((await post({ context: dirty.context, confirmation: 'confirmed' })).status, 200);
  await writeFile(resolve(root, 'another.txt'), 'second untracked file');
  assert.equal((await post({ context: dirty.context, confirmation: 'confirmed' })).status, 409);
});
test('despliegue: fichero fijo cifrado, CSRF, perfiles ligados a Git y ausencia de credenciales públicas', async (t) => {
  const { root } = await fixture(t);
  await writeConfiguration(root);
  await writeFile(
    resolve(root, 'config/deployments/dev/dinahosting.yaml'),
    `app:\n  publicUrl: https://dev.example.invalid\n  homeDir: /home/fixture/app\ninfrastructure:\n  provider: sftp_copy\n  sftp:\n    url: 'sftp://\${secret.sftp.user}@sftp.example.invalid/app/dev'\n    password: '\${secret.sftp.password}'\n`,
  );
  const profiles = [];
  const remoteProfiles = [];
  const controller = {
    snapshot: async () => ({}),
    configure: (env, values) => profiles.push({ env, values }),
    activity: () => ({ busy: false, running: false }),
    close: async () => {},
  };
  const remote = {
    snapshot: async () => ({}),
    configure: (values) => remoteProfiles.push(values),
    activity: () => ({ busy: false }),
    close: async () => {},
  };
  const assistant = createAssistantServer({
    root,
    env: publicEnvironment(),
    controller,
    remoteController: remote,
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const state = await (await fetch(origin + '/api/deployment/state')).json();
  const headers = {
    Origin: origin,
    'Content-Type': 'application/json',
    'X-CSRF-Token': state.csrf,
  };
  const post = (path, body) =>
    fetch(origin + '/api/deployment/' + path, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  assert.equal((await fetch(origin + '/api/vault/state')).status, 403);
  const backing = await (await fetch(origin + '/api/vault/state', { headers })).json();
  assert.equal(backing.exists, false);
  const password = 'fictional-deployment-master-key';
  await mkdir(resolve(root, '.local/local'), { recursive: true });
  await writeFile(
    resolve(root, '.local/local/secrets.enc.json'),
    encryptSecrets(
      {
        'sftp.user': 'fixture',
        'sftp.password': 'fictional-sftp-key',
      },
      password,
    ),
  );
  const unlocked = await fetch(origin + '/api/vault/unlock', {
    method: 'POST',
    headers,
    body: JSON.stringify({ password }),
  });
  assert.equal(unlocked.status, 200);
  assert.equal((await post('profile', { destination: 'aws', context: state.context })).status, 200);
  assert.equal(
    (await post('profile', { destination: 'local', context: state.context, label: 'Obsoleto' }))
      .status,
    400,
  );
  assert.equal(
    (
      await post('profile', {
        destination: 'local',
        context: state.context,
        'secrets.password': 'fictional-runtime-key',
      })
    ).status,
    400,
  );
  assert.equal(
    (await post('profile/apply', { destination: 'local', context: state.context })).status,
    200,
  );
  assert.equal(profiles[0].env, 'dev');
  assert.equal(
    (await post('profile/apply', { destination: 'dinahosting', context: state.context })).status,
    200,
  );
  assert.equal(remoteProfiles[0].id, 'dev');
  assert.equal(remoteProfiles[0].branch, 'dev');
  assert.equal(
    (await post('branch', { branch: 'main', context: state.context, confirmation: 'confirmed' }))
      .status,
    200,
  );
  assert.equal(
    (await post('profile', { destination: 'local', context: state.context })).status,
    409,
  );
  const main = await (await fetch(origin + '/api/deployment/state')).json();
  assert.equal(main.file, state.file);
  assert.equal(main.environment, 'main');
  assert.equal(JSON.stringify(main).includes('fictional-sftp-key'), false);
});
test('configuración: borradores YAML validados sin escribir ni cambiar otros destinos', async (t) => {
  const { root } = await fixture(t);
  await writeConfiguration(root);
  const env = { WEB_TEMPLATE_ENVIRONMENT: 'dev' };
  const path = resolve(root, 'config/deployments/dev/local.yaml');
  const layerContents = {
    [path]:
      'runtime:\n  port: 4111\napp:\n  publicUrl: http://127.0.0.1:4111/demo\nservices:\n  database:\n    file: fixture.db\n  files:\n    directory: work\n',
  };
  const c = loadConfig({ rootDir: root, env, layerContents });
  assert.equal(c.runtime.port, 4111);
  assert.equal(c.app.basePath, '/demo');
  assert.equal(c.services.database.file, resolve(root, 'fixture.db'));
  assert.equal(c.services.secrets.file, resolve(root, '.local/dev/local/secrets.enc.json'));
  assert.equal(c.services.files.directory, resolve(root, 'work'));
  const remote = loadConfig({ rootDir: root, destination: 'dinahosting', env, layerContents });
  assert.equal(remote.runtime.mode, 'passenger');
  assert.notEqual(remote.app.publicUrl, c.app.publicUrl);
  assert.throws(() =>
    loadConfig({ rootDir: root, env, layerContents: { [path]: 'runtime:\n  unknown: 1\n' } }),
  );
});
