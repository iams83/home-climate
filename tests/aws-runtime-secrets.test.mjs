import test from 'node:test';
import assert from 'node:assert/strict';
import { syncAwsRuntimeSecrets, verifyAwsRuntimeSecrets } from '../scripts/aws-runtime-secrets.mjs';

const arn = 'arn:aws:secretsmanager:eu-west-1:111122223333:secret:fixture-main-secrets-AbCd12';
const first = 'a'.repeat(32),
  external = 'b'.repeat(32);
function store(initial) {
  const versions = new Map(initial === undefined ? [] : [[first, initial]]);
  let current = initial === undefined ? undefined : first;
  const stages = new Map();
  const calls = [];
  return {
    calls,
    values: () => versions.get(current),
    version: () => current,
    raceAtPromotion: false,
    async send({ constructor, input }) {
      const operation = constructor.name;
      calls.push(operation);
      if (operation === 'DescribeSecretCommand')
        return { ARN: arn, VersionIdsToStages: current ? { [current]: ['AWSCURRENT'] } : {} };
      assert.equal(input.SecretId, arn);
      if (operation === 'GetSecretValueCommand') {
        assert.equal(input.VersionId, current);
        return {
          ARN: arn,
          VersionId: current,
          SecretString: JSON.stringify(versions.get(current)),
        };
      }
      if (operation === 'PutSecretValueCommand') {
        versions.set(input.ClientRequestToken, JSON.parse(input.SecretString));
        stages.set(input.VersionStages[0], input.ClientRequestToken);
        current ??= input.ClientRequestToken;
        return {};
      }
      assert.equal(operation, 'UpdateSecretVersionStageCommand');
      if (input.VersionStage !== 'AWSCURRENT') {
        assert.equal(stages.get(input.VersionStage), input.RemoveFromVersionId);
        stages.delete(input.VersionStage);
        return {};
      }
      if (this.raceAtPromotion) {
        current = external;
        versions.set(current, { remote: 'fictional-operator-edit' });
      }
      if (input.RemoveFromVersionId !== current)
        throw new Error('fictional-sdk-error-with-private-value');
      current = input.MoveToVersionId;
      return {};
    },
  };
}
const requirements = (names) => ({
  secretId: 'fixture-main-secrets',
  names,
  ownsArn: (value) => value === arn,
});

test('AWS runtime: merges only missing entries, preserves foreign keys and repeats without a new version', async () => {
  const client = store({ remote: 'fictional-existing', unrelated: 'fictional-preserve' });
  const wanted = requirements(['remote', 'new.key']);
  await assert.rejects(verifyAwsRuntimeSecrets(client, wanted), /Faltan secretos.*new\.key/);
  const result = await syncAwsRuntimeSecrets(client, wanted, {
    remote: '-',
    'new.key': 'fictional-new',
  });
  assert.deepEqual(result.added, ['new.key']);
  assert.deepEqual(client.values(), {
    remote: 'fictional-existing',
    unrelated: 'fictional-preserve',
    'new.key': 'fictional-new',
  });
  assert.equal(await verifyAwsRuntimeSecrets(client, wanted), result.version);
  assert.deepEqual(
    await syncAwsRuntimeSecrets(client, wanted, { remote: 'fictional-existing', 'new.key': '-' }),
    { version: result.version, added: [] },
  );
  assert.equal(client.calls.filter((name) => name === 'PutSecretValueCommand').length, 1);
});

test('AWS runtime: conflicts and missing remote values abort the entire copy without publishing values', async () => {
  const client = store({ conflict: 'fictional-valid-remote' });
  const wanted = requirements(['new', 'conflict', 'missing']);
  await assert.rejects(
    syncAwsRuntimeSecrets(client, wanted, {
      new: 'fictional-new',
      conflict: 'fictional-local',
      missing: '-',
    }),
    (error) => {
      assert.match(error.message, /Valores distintos en AWS: conflict/);
      assert.match(error.message, /requiere un valor válido en AWS: missing/);
      assert.doesNotMatch(error.message, /fictional/);
      return true;
    },
  );
  assert.ok(!client.calls.includes('PutSecretValueCommand'));
  assert.deepEqual(client.values(), { conflict: 'fictional-valid-remote' });
});

test('AWS runtime: initializes the first version and refuses to replace a concurrent AWSCURRENT', async () => {
  const empty = store();
  const wanted = requirements([]);
  await assert.rejects(verifyAwsRuntimeSecrets(empty, wanted), /no tiene una versión vigente/);
  const created = await syncAwsRuntimeSecrets(empty, wanted, {});
  assert.equal(await verifyAwsRuntimeSecrets(empty, wanted), created.version);
  assert.deepEqual(empty.values(), {});

  const changing = store({ remote: 'fictional-initial' });
  changing.raceAtPromotion = true;
  await assert.rejects(
    syncAwsRuntimeSecrets(changing, requirements(['new']), { new: 'fictional-new' }),
    (error) => {
      assert.match(error.message, /promoción de AWSCURRENT/);
      assert.doesNotMatch(error.message, /fictional/);
      return true;
    },
  );
  assert.equal(changing.version(), external);
  assert.deepEqual(changing.values(), { remote: 'fictional-operator-edit' });
});
