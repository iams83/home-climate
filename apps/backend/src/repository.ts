import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
} from '@aws-sdk/lib-dynamodb';
import { assertExpiration, ConflictError, type Repository, type RecordValue } from './ports.js';
function live<T>(value: RecordValue<T> | undefined): RecordValue<T> | undefined {
  return value && (value.expiresAt === undefined || value.expiresAt > Date.now() / 1000)
    ? value
    : undefined;
}
export class DynamoRepository implements Repository {
  constructor(
    private table: string,
    private client = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
      marshallOptions: { removeUndefinedValues: true },
    }),
  ) {}
  async get<T>(key: string) {
    const r = await this.client.send(
      new GetCommand({ TableName: this.table, Key: { pk: key }, ConsistentRead: true }),
    );
    return live(r.Item as RecordValue<T> | undefined);
  }
  async put<T>(
    key: string,
    value: T,
    options: { expiresAt?: number; expectedRevision?: number } = {},
  ) {
    assertExpiration(options.expiresAt);
    const expected = options.expectedRevision;
    if (expected === undefined) {
      const result = await this.client.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { pk: key },
          UpdateExpression:
            'SET #value = :value' +
            (options.expiresAt !== undefined ? ', #expiresAt = :expiresAt' : ' REMOVE #expiresAt') +
            ' ADD #revision :one',
          ExpressionAttributeNames: {
            '#value': 'value',
            '#revision': 'revision',
            '#expiresAt': 'expiresAt',
          },
          ExpressionAttributeValues: {
            ':value': value,
            ':one': 1,
            ...(options.expiresAt !== undefined ? { ':expiresAt': options.expiresAt } : {}),
          },
          ReturnValues: 'UPDATED_NEW',
        }),
      );
      return result.Attributes!.revision as number;
    }
    const revision = expected + 1;
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.table,
          Item: {
            pk: key,
            value,
            revision,
            ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
          },
          ConditionExpression: expected === 0 ? 'attribute_not_exists(pk)' : 'revision = :expected',
          ...(expected === 0 ? {} : { ExpressionAttributeValues: { ':expected': expected } }),
        }),
      );
      return revision;
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'name' in error &&
        error.name === 'ConditionalCheckFailedException'
      )
        throw new ConflictError();
      throw error;
    }
  }
  async consume<T>(key: string) {
    const r = await this.client.send(
      new DeleteCommand({ TableName: this.table, Key: { pk: key }, ReturnValues: 'ALL_OLD' }),
    );
    return live(r.Attributes as RecordValue<T> | undefined);
  }
  async delete(key: string) {
    await this.client.send(new DeleteCommand({ TableName: this.table, Key: { pk: key } }));
  }
  async close() {}
}
