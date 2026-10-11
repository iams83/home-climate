import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { decryptSecrets } from '../apps/backend/dist/secrets.js';
test('CLI crea, actualiza y renueva clave usando stdin; no revela valores', async (t) => {
  const dir = await mkdtemp(resolve(tmpdir(), 'template-cli-')),
    path = resolve(dir, 'secrets.enc.json'),
    key = 'original-private-key-at-least-16',
    next = 'replacement-private-key-at-least-16';
  t.after(() => rm(dir, { recursive: true, force: true }));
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

test('CLI lista nombres, revela solo el valor solicitado y borra sin cambiar otros secretos', async (t) => {
  const dir = await mkdtemp(resolve(tmpdir(), 'template-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = resolve(dir, 'secrets.enc.json');
  const key = 'fake-cli-key-at-least-16-bytes';
  const values = {
    'google.clientSecret': 'fake-oauth-value',
    'demo.signingKey': 'fake-demo-value',
  };
  const script = resolve(import.meta.dirname, '../scripts/secrets.mjs');
  const run = (mode, args = [], password = key, input) =>
    spawnSync(process.execPath, [script, mode, path, ...args], {
      env: { ...process.env, WEB_TEMPLATE_SECRETS_KEY: password },
      input,
      encoding: 'utf8',
    });
  assert.equal(run('create', [], key, JSON.stringify(values)).status, 0);
  const original = await readFile(path, 'utf8');
  const listed = run('list');
  assert.equal(listed.status, 0);
  assert.equal(listed.stdout, 'demo.signingKey\ngoogle.clientSecret\n');
  assert.equal(listed.stderr, '');
  const revealed = run('reveal', ['demo.signingKey']);
  assert.equal(revealed.status, 0);
  assert.equal(revealed.stdout, 'fake-demo-value\n');
  assert.equal(revealed.stderr, '');
  assert.equal(await readFile(path, 'utf8'), original);
  for (const [mode, args, password] of [
    ['list', [], 'wrong-key-at-least-16'],
    ['reveal', ['google.clientSecret'], 'wrong-key-at-least-16'],
    ['delete', ['demo.signingKey'], 'wrong-key-at-least-16'],
    ['reveal', ['missing']],
    ['delete', ['missing']],
    ['delete', []],
    ['reveal', []],
    ['list', ['extra']],
    ['delete', ['demo.signingKey', 'extra']],
    ['delete', ['invalid/name']],
  ]) {
    const failed = run(mode, args, password);
    assert.equal(failed.status, 1);
    assert.equal(failed.stdout, '');
    for (const value of Object.values(values)) assert.ok(!failed.stderr.includes(value));
    assert.equal(await readFile(path, 'utf8'), original);
  }
  const deleted = run('delete', ['demo.signingKey']);
  assert.equal(deleted.status, 0);
  for (const value of Object.values(values)) assert.ok(!deleted.stdout.includes(value));
  assert.deepEqual(decryptSecrets(await readFile(path, 'utf8'), key), {
    'google.clientSecret': 'fake-oauth-value',
  });
  assert.equal(run('reveal', ['demo.signingKey']).status, 1);
  assert.equal(run('reveal', ['google.clientSecret']).stdout, 'fake-oauth-value\n');
  assert.equal(run('delete', ['google.clientSecret']).status, 0);
  assert.equal(run('list').stdout, '');
  assert.deepEqual(decryptSecrets(await readFile(path, 'utf8'), key), {});
});
