import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { decryptSecrets } from '../apps/backend/dist/secrets.js';
test('CLI crea, actualiza y renueva clave usando stdin; no revela valores', async () => {
  const dir = await mkdtemp(resolve(tmpdir(), 'template-cli-')),
    path = resolve(dir, 'secrets.enc.json'),
    key = 'original-private-key-at-least-16',
    next = 'replacement-private-key-at-least-16';
  const script = resolve(import.meta.dirname, '../scripts/secrets.mjs');
  const run = (mode, values, env = {}) =>
    spawnSync(process.execPath, [script, mode, path], {
      env: { ...process.env, WEB_TEMPLATE_SECRETS_KEY: key, ...env },
      input: values ? JSON.stringify(values) : undefined,
      encoding: 'utf8',
    });
  const created = run('create', { 'demo.signingKey': 'private-content' });
  assert.equal(created.status, 0);
  assert.ok(!created.stdout.includes('private-content'));
  assert.equal(run('create', { 'demo.signingKey': 'other' }).status, 1);
  assert.equal(run('update', { 'google.clientSecret': 'private-oauth' }).status, 0);
  assert.equal(run('rekey', undefined, { WEB_TEMPLATE_NEW_SECRETS_KEY: next }).status, 0);
  const text = await readFile(path, 'utf8');
  assert.throws(() => decryptSecrets(text, key));
  assert.deepEqual(decryptSecrets(text, next), {
    'demo.signingKey': 'private-content',
    'google.clientSecret': 'private-oauth',
  });
});
