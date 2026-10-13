import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSecret, AwsSecrets } from '../apps/backend/dist/secrets.js';

test('secret: resuelve strings compuestos una sola vez y conserva la sintaxis antigua', async () => {
  const values = {
    user: 'fixture-user',
    password: 'fixture-${secret.other}',
    legacy: 'fixture-value',
  };
  const calls = [];
  const store = {
    async get(name) {
      calls.push(name);
      return values[name];
    },
  };
  assert.equal(
    await resolveSecret(
      'mysql://${secret.user}:${secret.password}@localhost/${secret.user}',
      store,
    ),
    'mysql://fixture-user:fixture-${secret.other}@localhost/fixture-user',
  );
  assert.deepEqual(calls, ['user', 'password']);
  assert.equal(await resolveSecret('legacy', store), 'fixture-value');
});

test('secret: usa el proveedor AWS y falla cuando falta la entrada (SDK simulado)', async () => {
  const store = new AwsSecrets('fixture-secret-id', {
    async send(command) {
      assert.equal(command.input.SecretId, 'fixture-secret-id');
      return { SecretString: JSON.stringify({ 'google.clientSecret': 'fixture-client-secret' }) };
    },
  });
  assert.equal(
    await resolveSecret('${secret.google.clientSecret}', store),
    'fixture-client-secret',
  );
  await assert.rejects(
    resolveSecret('${secret.missing}', store),
    /Secreto lógico no configurado: missing/,
  );
});
