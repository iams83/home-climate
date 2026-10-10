import test from 'node:test';
import assert from 'node:assert/strict';
import { S3Files } from '../apps/backend/dist/files.js';
import { AwsSecrets } from '../apps/backend/dist/secrets.js';
import { DynamoRepository } from '../apps/backend/dist/repository.js';
import { ConflictError } from '../apps/backend/dist/ports.js';
test('S3: contrato de fichero y bucket propio (SDK simulado)', async () => {
  const records = new Map(),
    requests = [];
  const client = {
    async send(command) {
      requests.push(command.input);
      const i = command.input;
      if (command.constructor.name === 'PutObjectCommand') {
        records.set(i.Key, i.Body);
        return {};
      }
      if (command.constructor.name === 'DeleteObjectCommand') {
        records.delete(i.Key);
        return {};
      }
      if (!records.has(i.Key)) throw Object.assign(new Error(), { name: 'NoSuchKey' });
      return {
        Body: {
          async transformToByteArray() {
            return records.get(i.Key);
          },
        },
      };
    },
  };
  const a = new S3Files('own-bucket', client);
  assert.equal(await a.get('user/demo.txt'), undefined);
  await a.put('user/demo.txt', Buffer.from('persistent'));
  assert.equal(Buffer.from(await a.get('user/demo.txt')).toString(), 'persistent');
  await a.delete('user/demo.txt');
  assert.equal(await a.get('user/demo.txt'), undefined);
  assert.ok(requests.every((r) => r.Bucket === 'own-bucket'));
  await assert.rejects(a.get('../outside'));
});
test('Dynamo: CAS, caducidad y consumo atómico (SDK simulado)', async () => {
  const records = new Map();
  const client = {
    async send(command) {
      const i = command.input,
        k = i.Key?.pk ?? i.Item?.pk;
      if (command.constructor.name === 'GetCommand') {
        assert.equal(i.ConsistentRead, true);
        return { Item: structuredClone(records.get(k)) };
      }
      if (command.constructor.name === 'DeleteCommand') {
        const Attributes = records.get(k);
        records.delete(k);
        return { Attributes };
      }
      const old = records.get(k);
      const valid =
        i.ConditionExpression === 'attribute_not_exists(pk)'
          ? !old
          : old?.revision === i.ExpressionAttributeValues[':expected'];
      if (!valid) throw Object.assign(new Error(), { name: 'ConditionalCheckFailedException' });
      records.set(k, structuredClone(i.Item));
      return {};
    },
  };
  const a = new DynamoRepository('own-table', client);
  assert.equal(await a.put('note:user', { text: 'one' }, { expectedRevision: 0 }), 1);
  await assert.rejects(
    a.put('note:user', { text: 'other' }, { expectedRevision: 0 }),
    ConflictError,
  );
  assert.equal(await a.put('note:user', { text: 'two' }, { expectedRevision: 1 }), 2);
  assert.equal((await a.get('note:user')).value.text, 'two');
  await a.put('oauth:state', { state: 's' }, { expiresAt: Date.now() / 1000 + 600 });
  const consumed = await Promise.all([a.consume('oauth:state'), a.consume('oauth:state')]);
  assert.equal(consumed.filter(Boolean).length, 1);
  await a.put('session:expired', { identity: 'old' }, { expiresAt: 1 });
  assert.equal(await a.get('session:expired'), undefined);
  assert.equal(await a.consume('session:expired'), undefined);
});
test('Secrets Manager: mismo diccionario lógico, nunca expone otro recurso (SDK simulado)', async () => {
  const s = new AwsSecrets('own-secret', {
    async send(command) {
      assert.equal(command.input.SecretId, 'own-secret');
      return { SecretString: JSON.stringify({ 'demo.signingKey': 'value' }) };
    },
  });
  assert.equal(await s.get('demo.signingKey'), 'value');
  await assert.rejects(s.get('missing'));
});
