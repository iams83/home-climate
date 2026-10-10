import { MongoClient, type Collection } from 'mongodb';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  assertExpiration,
  ConflictError,
  type Repository,
  type RecordValue,
  type SecretStore,
} from './ports.js';
type MongoRecord = { _id: string; value: unknown; revision: number; expiresAt?: Date };
function live<T>(value: RecordValue<T> | undefined): RecordValue<T> | undefined {
  return value && (value.expiresAt === undefined || value.expiresAt > Date.now() / 1000)
    ? value
    : undefined;
}
function mongoRecord<T>(r: MongoRecord | null): RecordValue<T> | undefined {
  return r
    ? live({
        value: r.value as T,
        revision: r.revision,
        ...(r.expiresAt !== undefined ? { expiresAt: r.expiresAt.getTime() / 1000 } : {}),
      })
    : undefined;
}
export class MongoRepository implements Repository {
  private client?: MongoClient;
  private ready?: Promise<Collection<MongoRecord>>;
  constructor(
    private secrets: SecretStore,
    private connectionSecret: string,
    private database: string,
  ) {}
  private async collection() {
    this.ready ??= (async () => {
      this.client = new MongoClient(await this.secrets.get(this.connectionSecret), {
        serverSelectionTimeoutMS: 5000,
      });
      await this.client.connect();
      const c = this.client.db(this.database).collection<MongoRecord>('records');
      await c.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
      return c;
    })().catch(async (error) => {
      await this.client?.close();
      this.ready = undefined;
      throw error;
    });
    return this.ready;
  }
  async get<T>(key: string) {
    return mongoRecord<T>(await (await this.collection()).findOne({ _id: key }));
  }
  async put<T>(
    key: string,
    value: T,
    options: { expiresAt?: number; expectedRevision?: number } = {},
  ) {
    assertExpiration(options.expiresAt);
    const c = await this.collection();
    const expected = options.expectedRevision;
    const document = {
      value,
      ...(options.expiresAt !== undefined ? { expiresAt: new Date(options.expiresAt * 1000) } : {}),
    };
    if (expected === 0) {
      try {
        await c.insertOne({ _id: key, ...document, revision: 1 });
        return 1;
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 11000)
          throw new ConflictError();
        throw error;
      }
    }
    if (expected !== undefined) {
      const result = await c.updateOne(
        { _id: key, revision: expected },
        {
          $set: document,
          $inc: { revision: 1 },
          ...(options.expiresAt === undefined ? { $unset: { expiresAt: '' } } : {}),
        },
      );
      if (!result.matchedCount) throw new ConflictError();
      return expected + 1;
    }
    const result = await c.findOneAndUpdate(
      { _id: key },
      {
        $set: document,
        $inc: { revision: 1 },
        ...(options.expiresAt === undefined ? { $unset: { expiresAt: '' } } : {}),
      },
      { upsert: true, returnDocument: 'after' },
    );
    return result!.revision;
  }
  async consume<T>(key: string) {
    return mongoRecord<T>(await (await this.collection()).findOneAndDelete({ _id: key }));
  }
  async delete(key: string) {
    await (await this.collection()).deleteOne({ _id: key });
  }
  async close() {
    await this.client?.close();
  }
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
