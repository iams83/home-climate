import { randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  DocumentConflictError,
  DocumentRequestMismatchError,
  DocumentCommitUnknownError,
  type DocumentKey,
  type DocumentQuery,
  type DocumentPage,
  type DocumentTransaction,
  type RecordValue,
} from '@web-template-project/extension-api/backend';
import {
  DocumentRepository,
  validateKey,
  validateTransaction,
  prepareQuery,
  live,
  receipt,
  checkReceipt,
  matchesSort,
} from './document-repository.js';

export class DynamoRepository extends DocumentRepository {
  constructor(
    private table: string,
    private client = DynamoDBDocumentClient.from(new DynamoDBClient({})),
  ) {
    super();
  }
  private raw<T>(key: DocumentKey): Promise<RecordValue<T> | undefined> {
    return this.client
      .send(
        new GetCommand({
          TableName: this.table,
          Key: { pk: key.partition, sk: key.sort },
          ConsistentRead: true,
        }),
      )
      .then((r) => this.decode<T>(r.Item));
  }
  private decode<T>(item: any): RecordValue<T> | undefined {
    return item
      ? {
          value: JSON.parse(item.valueJson),
          revision: item.revision,
          ...(item.expiresAt === undefined ? {} : { expiresAt: item.expiresAt }),
        }
      : undefined;
  }
  async get<T>(key: DocumentKey) {
    validateKey(key);
    return live(await this.raw<T>(key));
  }
  async query<T>(input: DocumentQuery): Promise<DocumentPage<T>> {
    const q = prepareQuery(input);
    const values: Record<string, unknown> = { ':pk': q.partition, ':now': Date.now() / 1000 };
    // Stored sort keys are nonempty; DynamoDB forbids empty key-condition values.
    if (q.before === '') return { items: [] };
    let lower = q.after || undefined,
      upper = q.before;
    if (q.prefix) {
      if (lower === undefined || q.prefix > lower) lower = q.prefix;
      const end =
        q.prefix.slice(0, -1) + String.fromCharCode(q.prefix.charCodeAt(q.prefix.length - 1) + 1);
      if (upper === undefined || end < upper) upper = end;
    }
    if (lower !== undefined && upper !== undefined && lower > upper) return { items: [] };
    let condition = 'pk = :pk';
    if (lower !== undefined && upper !== undefined) {
      condition += ' AND sk BETWEEN :lower AND :upper';
      values[':lower'] = lower;
      values[':upper'] = upper;
    } else if (lower !== undefined) {
      condition += ' AND sk >= :lower';
      values[':lower'] = lower;
    } else if (upper !== undefined) {
      condition += ' AND sk <= :upper';
      values[':upper'] = upper;
    }
    const result = await this.client.send(
      new QueryCommand({
        TableName: this.table,
        ConsistentRead: true,
        KeyConditionExpression: condition,
        FilterExpression: '(attribute_not_exists(expiresAt) OR expiresAt > :now)',
        ExpressionAttributeValues: values,
        Limit: q.limit,
        ScanIndexForward: q.order === 'asc',
        ...(q.start ? { ExclusiveStartKey: { pk: q.partition, sk: q.start } } : {}),
      }),
    );
    return {
      items: (result.Items ?? [])
        .filter((item) => matchesSort(item.sk, q))
        .map((item) => ({ key: { partition: item.pk, sort: item.sk }, ...this.decode<T>(item)! })),
      ...(result.LastEvaluatedKey ? { cursor: q.cursorFor(result.LastEvaluatedKey.sk) } : {}),
    };
  }
  async transact(input: DocumentTransaction) {
    input = structuredClone(input);
    const digest = validateTransaction(input),
      now = Date.now() / 1000,
      token = receipt(input, digest, now);
    if (checkReceipt(await this.raw<{ digest: string }>(token.key), digest, now)) return;
    const operations: NonNullable<
      ConstructorParameters<typeof TransactWriteCommand>[0]['TransactItems']
    > = input.operations.map((op) => {
      const values: Record<string, unknown> = { ':now': now };
      const condition =
        op.expectedRevision === 0
          ? '(attribute_not_exists(pk) OR expiresAt <= :now)'
          : 'revision = :revision AND (attribute_not_exists(expiresAt) OR expiresAt > :now)';
      if (op.expectedRevision !== 0) values[':revision'] = op.expectedRevision;
      const base = {
        TableName: this.table,
        ConditionExpression: condition,
        ExpressionAttributeValues: values,
      };
      const Key = { pk: op.key.partition, sk: op.key.sort };
      if (op.type === 'put')
        return {
          Put: {
            ...base,
            Item: {
              ...Key,
              valueJson: JSON.stringify(op.value),
              revision: op.expectedRevision + 1,
              ...(op.expiresAt === undefined ? {} : { expiresAt: op.expiresAt }),
            },
          },
        };
      if (op.type === 'delete') return { Delete: { ...base, Key } };
      return { ConditionCheck: { ...base, Key } };
    });
    operations.push({
      Put: {
        TableName: this.table,
        Item: {
          pk: token.key.partition,
          sk: token.key.sort,
          valueJson: JSON.stringify(token.value),
          revision: 1,
          expiresAt: token.expiresAt,
        },
        ConditionExpression: '(attribute_not_exists(pk) OR expiresAt <= :now)',
        ExpressionAttributeValues: { ':now': now },
      },
    });
    try {
      await this.client.send(
        new TransactWriteCommand({ TransactItems: operations, ClientRequestToken: randomUUID() }),
      );
    } catch (error) {
      try {
        if (checkReceipt(await this.raw<{ digest: string }>(token.key), digest, now)) return;
      } catch (receiptError) {
        if (receiptError instanceof DocumentRequestMismatchError) throw receiptError;
        throw new DocumentCommitUnknownError('No se pudo confirmar la transacción', {
          cause: error,
        });
      }
      if (
        error &&
        typeof error === 'object' &&
        'name' in error &&
        error.name === 'TransactionCanceledException'
      ) {
        const reasons =
          'CancellationReasons' in error && Array.isArray(error.CancellationReasons)
            ? (error.CancellationReasons as { Code?: string }[])
            : [];
        if (
          reasons.some((reason) =>
            ['ConditionalCheckFailed', 'TransactionConflict'].includes(reason.Code ?? ''),
          ) &&
          reasons.every((reason) =>
            ['None', 'ConditionalCheckFailed', 'TransactionConflict'].includes(
              reason.Code ?? 'None',
            ),
          )
        )
          throw new DocumentConflictError('Transacción rechazada', { cause: error });
        throw new Error('Transacción de documentos rechazada', { cause: error });
      }
      throw new DocumentCommitUnknownError('No se pudo confirmar la transacción', { cause: error });
    }
  }
  async close() {}
}
