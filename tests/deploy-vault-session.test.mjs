import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createAssistantServer } from '../utils/deploy-assistant/server.mjs';
import { DEFAULT_VAULT_TTL_MS } from '../utils/deploy-assistant/vault-session.mjs';
import { encryptSecrets, decryptSecrets } from '../apps/backend/dist/secrets.js';
import { writeConfiguration } from './config-fixture.mjs';

const masterPassword = 'fictional-hot-vault-master-password';

async function startServer(t, { values = { 'demo.key': 'fictional-secret-value' }, ttlMs } = {}) {
  const root = await mkdtemp(resolve(tmpdir(), 'deploy-vault-session-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeConfiguration(root);
  const secretsPath = resolve(root, '.local/local/secrets.enc.json');
  await mkdir(resolve(root, '.local/local'), { recursive: true });
  await writeFile(secretsPath, encryptSecrets(values, masterPassword), 'utf8');
  let clock = Date.parse('2026-12-19T12:00:00.000Z');
  const assistant = createAssistantServer({
    root,
    vaultTtlMs: ttlMs ?? DEFAULT_VAULT_TTL_MS,
    now: () => clock,
    gitManager: {
      state: async () => ({
        branch: 'main',
        environment: 'main',
        context: 'ctx-main',
        branches: ['main'],
        dirty: false,
        changes: { staged: 0, unstaged: 0, untracked: 0 },
      }),
      check: async (context) => {
        if (context !== 'ctx-main') throw new Error('Context mismatch');
        return { branch: 'main', environment: 'main', context: 'ctx-main', dirty: false };
      },
      idle: () => {},
    },
  });
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  t.after(() => assistant.close());
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const stateRes = await fetch(`${origin}/api/deployment/state`);
  const deployment = await stateRes.json();
  const csrf = deployment.csrf;
  const req = (path, { method = 'POST', body, cookie } = {}) =>
    fetch(`${origin}${path}`, {
      method,
      headers: {
        Origin: origin,
        'X-CSRF-Token': csrf,
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  return {
    root,
    secretsPath,
    origin,
    csrf,
    deployment,
    req,
    advance: (ms) => {
      clock += ms;
    },
  };
}

test('hot server vault stays open on reconnect, expires after 4h TTL, and writes no token files to disk', async (t) => {
  assert.equal(DEFAULT_VAULT_TTL_MS, 4 * 60 * 60 * 1000);
  const f = await startServer(t);
  assert.equal(f.deployment.configurationVersion, 8);
  assert.equal(f.deployment.vault.unlocked, false);

  // Retired token endpoint no longer exists.
  const retired = await f.req('/api/deployment/tokens', { body: { action: 'list' } });
  assert.equal(retired.status, 404);

  // Unlock once from human browser session.
  const unlock = await f.req('/api/vault/unlock', { body: { password: masterPassword } });
  assert.equal(unlock.status, 200);
  const setCookie = unlock.headers.get('set-cookie');
  assert.match(setCookie, /^da_vault_ui=[^;]+; HttpOnly; SameSite=Strict; Path=\/api\/$/);
  const cookie = setCookie.split(';')[0];
  const unlockedState = await unlock.json();
  assert.equal(unlockedState.unlocked, true);
  assert.equal(unlockedState.webAuthorized, true);
  assert.equal(unlockedState.expiresAt, '2026-12-19T16:00:00.000Z');
  assert.deepEqual(unlockedState.names, ['demo.key']);
  assert.equal(JSON.stringify(unlockedState).includes('fictional-secret-value'), false);
  assert.equal(JSON.stringify(unlockedState).includes(masterPassword), false);

  // Reconnect with same browser cookie: still open without password.
  const reconnect = await f.req('/api/vault/state', { method: 'GET', cookie });
  assert.equal(reconnect.status, 200);
  const reconnected = await reconnect.json();
  assert.equal(reconnected.unlocked, true);
  assert.equal(reconnected.webAuthorized, true);

  // No cli-tokens folder or key files written to disk.
  const localEntries = await readdir(resolve(f.root, '.local/local'));
  assert.deepEqual(localEntries, ['secrets.enc.json']);

  // Still open 1 ms before 4h TTL.
  f.advance(DEFAULT_VAULT_TTL_MS - 1);
  const beforeExpiry = await (await f.req('/api/vault/state', { method: 'GET', cookie })).json();
  assert.equal(beforeExpiry.unlocked, true);

  // Automatically locked at exact 4h TTL.
  f.advance(1);
  const afterExpiry = await (await f.req('/api/vault/state', { method: 'GET', cookie })).json();
  assert.equal(afterExpiry.unlocked, false);
  assert.equal(afterExpiry.webAuthorized, false);
  assert.deepEqual(afterExpiry.names, []);

  // Subsequent operational call fails with 409 VAULT_LOCKED.
  const lockedApply = await f.req('/api/deployment/profile/apply', {
    body: { destination: 'local', context: 'ctx-main' },
  });
  assert.equal(lockedApply.status, 409);
  assert.equal((await lockedApply.json()).code, 'VAULT_LOCKED');
});

test('agents without web cookie can mutate/operate without reading secret values or master password', async (t) => {
  const f = await startServer(t);
  const unlock = await f.req('/api/vault/unlock', { body: { password: masterPassword } });
  const cookie = unlock.headers.get('set-cookie').split(';')[0];

  // Agent without cookie sees unlocked=true and names, but webAuthorized=false.
  const agentState = await (await f.req('/api/vault/state', { method: 'GET' })).json();
  assert.equal(agentState.unlocked, true);
  assert.equal(agentState.webAuthorized, false);
  assert.deepEqual(agentState.names, ['demo.key']);

  // Agent cannot reveal, rekey, export, or preview with resolveSecrets.
  for (const [path, body] of [
    ['/api/vault/reveal', { name: 'demo.key' }],
    ['/api/vault/rekey', { password: 'another-long-fictional-password' }],
    ['/api/vault/export', {}],
    [
      '/api/configuration/preview',
      { destination: 'local', context: 'ctx-main', drafts: '{}', resolveSecrets: 'true' },
    ],
  ]) {
    const res = await f.req(path, { body });
    assert.equal(res.status, 403, `Expected 403 for ${path}`);
    assert.equal((await res.json()).code, 'WEB_SESSION_REQUIRED');
  }

  // Human browser with cookie CAN reveal.
  const revealed = await f.req('/api/vault/reveal', { body: { name: 'demo.key' }, cookie });
  assert.equal(revealed.status, 200);
  assert.equal((await revealed.json()).value, 'fictional-secret-value');

  // Agent can generate, set, rename, and remove secrets atomically without receiving values.
  const gen = await f.req('/api/vault/entries', {
    body: { action: 'generate', name: 'agent.generated' },
  });
  assert.equal(gen.status, 200);
  const genBody = await gen.json();
  assert.equal(genBody.saved, true);
  assert.equal('value' in genBody, false);

  const renamed = await f.req('/api/vault/entries', {
    body: { action: 'rename', name: 'agent.generated', newName: 'agent.renamed' },
  });
  assert.equal(renamed.status, 200);

  // Verify persisted encrypted file on disk contains the generated/renamed entry.
  const { readFile } = await import('node:fs/promises');
  const persisted = decryptSecrets(await readFile(f.secretsPath, 'utf8'), masterPassword);
  assert.equal(typeof persisted['agent.renamed'], 'string');
  assert.equal(persisted['agent.renamed'].length, 64);

  // When human has unsaved web draft, agent mutation is blocked with 409 VAULT_DIRTY.
  const draft = await f.req('/api/vault/entries', {
    body: { action: 'put', name: 'web.draft', value: 'draft-val' },
    cookie,
  });
  assert.equal(draft.status, 200);
  assert.equal((await draft.json()).state.dirty, true);

  const blocked = await f.req('/api/vault/entries', {
    body: { action: 'generate', name: 'agent.blocked' },
  });
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, 'VAULT_DIRTY');

  // Explicit lock clears cookie and locks RAM immediately.
  const locked = await f.req('/api/vault/lock', { body: {}, cookie });
  assert.equal(locked.status, 200);
  assert.match(locked.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await locked.json()).unlocked, false);
});
