import { repositoryContract } from './documents-contract.mjs';
import { dynamoFixture } from './dynamo-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { S3Files } from '../apps/backend/dist/files.js';
import { AwsSecrets } from '../apps/backend/dist/secrets.js';
import { DynamoRepository } from '../apps/backend/dist/repository.js';
import { DocumentCommitUnknownError } from '../packages/extension-api/dist/backend.js';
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
  const denied = Object.assign(new Error('Forbidden'), { name: 'AccessDenied' });
  const unavailable = new S3Files('own-bucket', {
    async send() {
      throw denied;
    },
  });
  await assert.rejects(unavailable.get('user/demo.txt'), (error) => error === denied);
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

repositoryContract(
  'DynamoDB simulado',
  async () => new DynamoRepository('own-table', dynamoFixture().client),
);

test('DynamoDB: una respuesta perdida se confirma con el recibo sin duplicar la escritura', async () => {
  const fixture = dynamoFixture(),
    repository = new DynamoRepository('own-table', fixture.client);
  fixture.loseNextCommit();
  await repository.transact({
    requestId: 'lost-response',
    operations: [
      { type: 'put', key: { partition: 'test', sort: 'one' }, value: 1, expectedRevision: 0 },
    ],
  });
  assert.equal((await repository.get({ partition: 'test', sort: 'one' })).revision, 1);
  assert.equal(fixture.calls.filter((call) => call.name === 'TransactWriteCommand').length, 1);
  assert.ok(
    fixture.calls
      .filter((call) => call.name === 'GetCommand')
      .every((call) => call.input.ConsistentRead === true),
  );
});
test('DynamoDB: un resultado sin confirmar no provoca reintentos ciegos', async () => {
  const fixture = dynamoFixture();
  let writes = 0;
  const repository = new DynamoRepository('own-table', {
    async send(command) {
      if (command.constructor.name === 'TransactWriteCommand') {
        writes++;
        throw new Error('synthetic timeout');
      }
      return fixture.client.send(command);
    },
  });
  await assert.rejects(
    repository.transact({
      requestId: 'unknown',
      operations: [
        { type: 'put', key: { partition: 'test', sort: 'one' }, value: 1, expectedRevision: 0 },
      ],
    }),
    DocumentCommitUnknownError,
  );
  assert.equal(writes, 1);
});
