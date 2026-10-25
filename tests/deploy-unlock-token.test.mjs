import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile, symlink, mkdir, rmdir, open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createUnlockTokenStore } from '../utils/deploy-assistant/unlock-token-store.mjs';
import {
  openUnlockToken,
  parseUnlockToken,
  sealUnlockToken,
  tokenExpiry,
} from '../utils/deploy-assistant/unlock-token.mjs';
import { secretFileReference } from '../utils/deploy-assistant/local-secrets.mjs';
import { createAssistantServer } from '../utils/deploy-assistant/server.mjs';
import { publicEnvironment } from '../utils/deploy-assistant/local-runtime.mjs';

const password = 'fixture-temporary-vault-password';
async function fixture(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'unlock-token-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let clock = Math.floor(Date.now() / 1000) * 1000;
  const file = {
    exists: true,
    path: resolve(root, 'fixture.enc.json'),
    encoded: JSON.stringify({ salt: 'fixture-salt' }),
    version: 'version-1',
  };
  const options = { root, store: { load: async () => ({ ...file }) }, now: () => clock };
  const store = createUnlockTokenStore(options);
  t.after(() => store.close());
  const body = {
    expiresAt: new Date(clock + 900000).toISOString(),
    reference: secretFileReference(file.path),
    version: file.version,
  };
  return {
    root,
    file,
    store,
    body,
    options,
    advance: (ms) => {
      clock += ms;
    },
  };
}

test('temporary token encrypts in the client, authenticates its visible header and binds its vault', async (t) => {
  const f = await fixture(t);
  const created = await f.store.create(f.body);
  assert.equal(created.expiresAt, tokenExpiry(Date.parse(f.body.expiresAt)));
  assert.equal('privateKey' in created, false);
  const token = await sealUnlockToken(
    created.publicKey,
    created.expiresAt,
    password,
    created.binding,
  );
  assert.ok(token.startsWith(`da1.${created.publicKey}.${created.expiresAt}.`));
  assert.ok(!token.includes(password));
  const privatePart = await f.store.key(created);
  assert.equal(await openUnlockToken(token, privatePart.privateKey, privatePart.binding), password);
  await assert.rejects(openUnlockToken(token, privatePart.privateKey, 'other-vault'));
  const parts = token.split('.');
  parts[2] = tokenExpiry(Date.parse(f.body.expiresAt) + 60000);
  await assert.rejects(
    openUnlockToken(parts.join('.'), privatePart.privateKey, privatePart.binding),
  );
  parts[2] = created.expiresAt;
  parts[5] = (parts[5][0] === 'A' ? 'B' : 'A') + parts[5].slice(1);
  await assert.rejects(
    openUnlockToken(parts.join('.'), privatePart.privateKey, privatePart.binding),
  );
  const second = await f.store.create(f.body);
  await assert.rejects(
    openUnlockToken(token, (await f.store.key(second)).privateKey, privatePart.binding),
  );
  assert.deepEqual(Object.keys((await f.store.list()).tokens[0]).sort(), ['expiresAt', 'id']);
});

test('expiry, revocation and password changes reject unlocks; normal saves keep the token valid', async (t) => {
  const f = await fixture(t),
    created = await f.store.create(f.body);
  f.file.version = 'version-2';
  assert.equal(typeof (await f.store.key(created)).privateKey, 'string');
  f.file.encoded = JSON.stringify({ salt: 'new-password-salt' });
  await assert.rejects(f.store.key(created), (e) => e.status === 403);
  assert.deepEqual((await f.store.list()).tokens, []);
  const next = await f.store.create({ ...f.body, version: f.file.version });
  await f.store.revoke(next.id);
  await assert.rejects(f.store.key(next), (e) => e.status === 403);
  await f.store.revoke(next.id);
  const expiring = await f.store.create({ ...f.body, version: f.file.version });
  f.advance(900000);
  await assert.rejects(f.store.key(expiring), (e) => e.status === 403);
  assert.deepEqual(await readdir(resolve(f.root, '.local/local/cli-tokens')), []);
  const dummy = `da1.${created.publicKey}.${created.expiresAt}.${'A'.repeat(512)}.${'A'.repeat(16)}.${'A'.repeat(24)}`;
  assert.throws(() => parseUnlockToken(dummy, Date.parse(f.body.expiresAt)));
});

test('registration validates dates, master revision and record limits; restart discards old files', async (t) => {
  const f = await fixture(t);
  for (const expiresAt of [
    'bad-date',
    new Date(Date.now() - 60000).toISOString(),
    new Date(Date.now() + 8 * 24 * 3600000).toISOString(),
  ])
    await assert.rejects(f.store.create({ ...f.body, expiresAt }), (e) => e.status === 400);
  await assert.rejects(f.store.create({ ...f.body, reference: 'other' }), (e) => e.status === 409);
  await assert.rejects(f.store.create({ ...f.body, version: 'stale' }), (e) => e.status === 409);
  await assert.rejects(f.store.revoke('../outside'), (e) => e.status === 400);
  // Eight independently usable records; issuance and cleanup are serialized.
  const records = await Promise.all(Array.from({ length: 8 }, () => f.store.create(f.body)));
  await assert.rejects(f.store.create(f.body), (e) => e.status === 409);
  const restarted = createUnlockTokenStore(f.options);
  t.after(() => restarted.close());
  assert.deepEqual((await restarted.list()).tokens, []);
  await assert.rejects(restarted.key(records[0]), (e) => e.status === 403);
  assert.deepEqual(await readdir(resolve(f.root, '.local/local/cli-tokens')), []);
});

test('a seven-day token stays usable until its deadline and longer lifetimes are refused', async (t) => {
  const f = await fixture(t);
  const now = Date.parse(f.body.expiresAt) - 900000;
  const expiresAt = new Date(now + 7 * 24 * 3600000).toISOString();
  await assert.rejects(
    f.store.create({ ...f.body, expiresAt: new Date(now + 7 * 24 * 3600000 + 1000).toISOString() }),
    (error) => error.status === 400,
  );
  const created = await f.store.create({ ...f.body, expiresAt });
  const token = await sealUnlockToken(
    created.publicKey,
    created.expiresAt,
    password,
    created.binding,
  );
  f.advance(7 * 24 * 3600000 - 1000);
  const key = await f.store.key(created);
  assert.equal(await openUnlockToken(token, key.privateKey, key.binding), password);
  f.advance(1000);
  await assert.rejects(f.store.key(created), (error) => error.status === 403);
  assert.deepEqual((await f.store.list()).tokens, []);
});

test('private records reject corruption and clean up automatically without another request', async (t) => {
  const f = await fixture(t),
    created = await f.store.create(f.body);
  const id = createHash('sha256').update(created.publicKey).digest('hex');
  const directory = resolve(f.root, '.local/local/cli-tokens');
  const path = resolve(directory, id + '.json');
  await writeFile(path, 'invalid-record');
  await assert.rejects(f.store.key(created));
  f.advance(900000);
  await new Promise((done) => setTimeout(done, 1200));
  assert.deepEqual(await readdir(directory), []);
});

test('private directory refuses a linked parent before creating files outside its root', async (t) => {
  const f = await fixture(t);
  const outside = resolve(f.root, 'outside');
  await mkdir(outside);
  await symlink(
    outside,
    resolve(f.root, '.local'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(f.store.create(f.body));
  assert.deepEqual(await readdir(outside), []);
});

test('directory setup can be retried without restarting and does not expose private errors', async (t) => {
  const f = await fixture(t);
  const blocked = resolve(f.root, '.local');
  await writeFile(blocked, 'fixture-directory-blocker');
  await assert.rejects(f.store.list(), (error) => {
    assert.equal(error.status, 500);
    assert.match(error.message, /preparación del directorio privado/);
    assert.equal(error.message.includes(f.root), false);
    assert.equal(error.message.includes('fixture-directory-blocker'), false);
    return true;
  });
  await rm(blocked);
  const created = await f.store.create(f.body);
  assert.equal(typeof (await f.store.key(created)).privateKey, 'string');
});

test(
  'Windows protects an owned directory without requiring ownership-change rights',
  {
    skip: process.platform !== 'win32',
  },
  async (t) => {
    const f = await fixture(t);
    const directory = resolve(f.root, '.local/local/cli-tokens');
    await mkdir(directory, { recursive: true });
    const literal = directory.replaceAll("'", "''");
    const script = `$ErrorActionPreference='Stop'; $sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User; $acl=[System.Security.AccessControl.DirectorySecurity]::new(); $acl.SetAccessRuleProtection($true,$false); $acl.SetOwner($sid); $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid,'Modify','ContainerInherit,ObjectInherit','None','Allow')); [System.IO.Directory]::SetAccessControl('${literal}', $acl)`;
    await promisify(execFile)(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      { windowsHide: true, env: publicEnvironment(), timeout: 10000 },
    );
    const created = await f.store.create(f.body);
    assert.equal(typeof (await f.store.key(created)).privateKey, 'string');
    const check = `$ErrorActionPreference='Stop'; $sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User; $directory=[System.IO.Directory]::GetAccessControl('${literal}'); if (!$directory.AreAccessRulesProtected) { throw 'Fixture directory inherits permissions' }; foreach ($acl in @($directory,[System.IO.File]::GetAccessControl('${literal}/${created.id}.json'))) { $rules=@($acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])); if ($rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl') { throw 'Fixture ACL is not exclusive to the current user' } }`;
    await promisify(execFile)(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(check, 'utf16le').toString('base64'),
      ],
      { windowsHide: true, env: publicEnvironment(), timeout: 10000 },
    );
  },
);

test('failed startup cleanup blocks tokens until it succeeds, including queued retries', async (t) => {
  const f = await fixture(t);
  const directory = resolve(f.root, '.local/local/cli-tokens');
  const blocked = resolve(directory, 'a'.repeat(64) + '.json');
  await mkdir(blocked, { recursive: true });
  await assert.rejects(f.store.start(), (error) => {
    assert.equal(error.status, 500);
    assert.match(error.message, /limpieza de registros de una sesión anterior/);
    assert.equal(error.message.includes(f.root), false);
    return true;
  });
  await assert.rejects(f.store.create(f.body), (error) => error.status === 500);
  assert.deepEqual(await readdir(directory), ['a'.repeat(64) + '.json']);
  await rmdir(blocked);
  const created = await Promise.all([f.store.create(f.body), f.store.create(f.body)]);
  assert.equal((await f.store.list()).tokens.length, 2);
  for (const record of created)
    assert.equal(typeof (await f.store.key(record)).privateKey, 'string');
});

test('failed shutdown cleanup invalidates every token, removes other keys and can be retried', async (t) => {
  const f = await fixture(t);
  const first = await f.store.create(f.body);
  await f.store.create(f.body);
  const directory = resolve(f.root, '.local/local/cli-tokens');
  const blocked = resolve(directory, first.id + '.json');
  // A directory occupying the known fixture file deterministically prevents unlink.
  await rm(blocked);
  await mkdir(blocked);
  try {
    await assert.rejects(f.store.close(), (e) => e.status === 500 && !e.message.includes(f.root));
    assert.deepEqual(await readdir(directory), [first.id + '.json']);
    await assert.rejects(f.store.key(first), (e) => e.status === 403);
    await assert.rejects(f.store.create(f.body), (e) => e.status === 403);
  } finally {
    await rmdir(blocked);
  }
  await f.store.close();
  assert.deepEqual(await readdir(directory), []);
});

test('a partial private-key write stays unusable and is removed by automatic cleanup', async (t) => {
  const f = await fixture(t);
  const probe = await open(resolve(f.root, 'public-probe.txt'), 'wx');
  const prototype = Object.getPrototypeOf(probe);
  const write = prototype.writeFile;
  await probe.close();
  const failure = t.mock.method(prototype, 'writeFile', async function (data) {
    await write.call(this, data.slice(0, 64));
    throw new Error('fixture partial write failure');
  });
  try {
    await assert.rejects(f.store.create(f.body), (e) => e.status === 500);
  } finally {
    failure.mock.restore();
  }
  await new Promise((done) => setTimeout(done, 1200));
  assert.deepEqual(await readdir(resolve(f.root, '.local/local/cli-tokens')), []);
  assert.deepEqual((await f.store.list()).tokens, []);
});

test('launcher closes HTTP and both controllers even when a temporary key cannot be deleted', async (t) => {
  const f = await fixture(t);
  const closed = [];
  const assistant = createAssistantServer({
    root: f.root,
    secretStore: f.options.store,
    gitManager: { state: async () => ({ context: 'fixture', environment: 'dev' }) },
    controller: {
      close: async () => {
        closed.push('local');
      },
    },
    remoteController: {
      close: async () => {
        closed.push('remote');
      },
    },
  });
  t.after(() => assistant.close());
  await new Promise((done) => assistant.server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${assistant.server.address().port}`;
  const { csrf } = await (await fetch(origin + '/api/deployment/state')).json();
  const response = await fetch(origin + '/api/deployment/tokens', {
    method: 'POST',
    headers: { Origin: origin, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...f.body, action: 'create' }),
  });
  assert.equal(response.status, 200);
  const { id } = await response.json();
  const blocked = resolve(f.root, '.local/local/cli-tokens', id + '.json');
  await rm(blocked);
  await mkdir(blocked);
  try {
    await assert.rejects(assistant.close(), (e) => e.status === 500);
    assert.deepEqual(closed.sort(), ['local', 'remote']);
    assert.equal(assistant.server.listening, false);
  } finally {
    await rmdir(blocked);
  }
});
