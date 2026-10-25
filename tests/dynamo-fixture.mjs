export function dynamoFixture() {
  const records = new Map(),
    calls = [];
  const id = (key) => JSON.stringify([key.pk, key.sk]);
  let loseCommit = false;
  const client = {
    async send(command) {
      const input = command.input,
        name = command.constructor.name;
      calls.push({ name, input });
      if (name === 'GetCommand') return { Item: structuredClone(records.get(id(input.Key))) };
      if (name === 'QueryCommand') {
        const v = input.ExpressionAttributeValues,
          forward = input.ScanIndexForward;
        const items = [...records.values()]
          .filter(
            (row) =>
              row.pk === v[':pk'] &&
              (v[':lower'] === undefined || row.sk >= v[':lower']) &&
              (v[':upper'] === undefined || row.sk <= v[':upper']) &&
              (!input.ExclusiveStartKey ||
                (forward
                  ? row.sk > input.ExclusiveStartKey.sk
                  : row.sk < input.ExclusiveStartKey.sk)),
          )
          .sort((a, b) => (a.sk < b.sk ? -1 : a.sk > b.sk ? 1 : 0) * (forward ? 1 : -1));
        const page = items.slice(0, input.Limit),
          more = items.length > page.length;
        return {
          Items: structuredClone(
            page.filter((row) => row.expiresAt === undefined || row.expiresAt > v[':now']),
          ),
          ...(more ? { LastEvaluatedKey: { pk: page.at(-1).pk, sk: page.at(-1).sk } } : {}),
        };
      }
      if (name === 'TransactWriteCommand') {
        for (const operation of input.TransactItems) {
          const op = operation.Put ?? operation.Delete ?? operation.ConditionCheck;
          const old = records.get(id(op.Key ?? op.Item)),
            v = op.ExpressionAttributeValues,
            now = v[':now'];
          const valid = op.ConditionExpression.includes('attribute_not_exists(pk)')
            ? !old || (old.expiresAt !== undefined && old.expiresAt <= now)
            : old?.revision === v[':revision'] &&
              (old.expiresAt === undefined || old.expiresAt > now);
          if (!valid)
            throw Object.assign(new Error('synthetic conflict'), {
              name: 'TransactionCanceledException',
              CancellationReasons: [{ Code: 'ConditionalCheckFailed' }],
            });
        }
        for (const op of input.TransactItems) {
          if (op.Put) records.set(id(op.Put.Item), structuredClone(op.Put.Item));
          if (op.Delete) records.delete(id(op.Delete.Key));
        }
        if (loseCommit) {
          loseCommit = false;
          throw new Error('synthetic response loss');
        }
        return {};
      }
      throw new Error('Unexpected command ' + name);
    },
  };
  return {
    client,
    records,
    calls,
    loseNextCommit() {
      loseCommit = true;
    },
  };
}
