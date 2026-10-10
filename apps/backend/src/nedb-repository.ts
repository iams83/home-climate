import NedbPackage from '@seald-io/nedb';
import { lock } from 'proper-lockfile';
import { mkdir, realpath, lstat } from 'node:fs/promises';
import { resolve, dirname, basename } from 'node:path';
import { assertExpiration, ConflictError, type Repository, type RecordValue } from './ports.js';

// The package is CommonJS; its declarations describe an ESM default export.
const Datastore = NedbPackage as unknown as typeof NedbPackage.default;
type Row = { _id: string; value: unknown; revision: number; expiresAt?: Date };
type Database = InstanceType<typeof Datastore<Row>>;
function record<T>(row: Row | null): RecordValue<T> | undefined {
  if (!row || (row.expiresAt && row.expiresAt.getTime() <= Date.now())) return undefined;
  return {
    value: row.value as T,
    revision: row.revision,
    ...(row.expiresAt ? { expiresAt: row.expiresAt.getTime() / 1000 } : {}),
  };
}

/** One owner per file. Queue compound operations so CAS and consume remain atomic. */
export class NedbRepository implements Repository {
  private database?: Database;
  private ready?: Promise<void>;
  private release?: () => Promise<void>;
  private tail: Promise<unknown> = Promise.resolve();
  private closing?: Promise<void>;
  private compromised = false;

  constructor(private readonly file: string) {}

  private async open(): Promise<void> {
    const requested = resolve(this.file);
    await mkdir(dirname(requested), { recursive: true, mode: 0o700 });
    const file = resolve(await realpath(dirname(requested)), basename(requested));
    const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (info && (!info.isFile() || info.isSymbolicLink()))
      throw new Error('NeDB requiere un fichero regular privado');
    this.release = await lock(file, {
      realpath: false,
      stale: 30000,
      update: 10000,
      retries: 0,
      onCompromised: () => {
        this.compromised = true;
      },
    }).catch(() => {
      throw new Error('No se puede bloquear NeDB: utiliza un solo proceso por base de datos');
    });
    try {
      this.database = new Datastore<Row>({
        filename: file,
        modes: { fileMode: 0o600, dirMode: 0o700 },
        corruptAlertThreshold: 0,
      });
      await this.database.loadDatabaseAsync();
      await this.database.ensureIndexAsync({ fieldName: 'expiresAt', expireAfterSeconds: 0 });
      await this.database.removeAsync({ expiresAt: { $lte: new Date() } }, { multi: true });
    } catch (error) {
      this.database = undefined;
      await this.release().catch(() => {});
      this.release = undefined;
      throw error;
    }
  }

  private owned(): void {
    if (this.compromised) throw new Error('NeDB ha perdido el bloqueo; reinicia el proceso');
  }

  private run<T>(operation: (database: Database) => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error('Repositorio NeDB cerrado'));
    const next = this.tail.then(async () => {
      this.ready ??= this.open().catch((error) => {
        this.ready = undefined;
        throw error;
      });
      await this.ready;
      this.owned();
      return operation(this.database!);
    });
    this.tail = next.catch(() => {});
    return next;
  }

  get<T>(key: string): Promise<RecordValue<T> | undefined> {
    return this.run(async (database) => record<T>(await database.findOneAsync({ _id: key })));
  }

  put<T>(
    key: string,
    value: T,
    options: { expiresAt?: number; expectedRevision?: number } = {},
  ): Promise<number> {
    return this.run(async (database) => {
      assertExpiration(options.expiresAt);
      const previous = await database.findOneAsync({ _id: key });
      if (
        options.expectedRevision !== undefined &&
        options.expectedRevision !== (previous?.revision ?? 0)
      )
        throw new ConflictError();
      const revision = (previous?.revision ?? 0) + 1;
      const row: Row = {
        _id: key,
        value,
        revision,
        ...(options.expiresAt !== undefined
          ? { expiresAt: new Date(options.expiresAt * 1000) }
          : {}),
      };
      this.owned();
      await database.updateAsync({ _id: key }, row, { upsert: true });
      return revision;
    });
  }

  consume<T>(key: string): Promise<RecordValue<T> | undefined> {
    return this.run(async (database) => {
      const row = await database.findOneAsync({ _id: key });
      this.owned();
      await database.removeAsync({ _id: key }, {});
      return record<T>(row);
    });
  }

  delete(key: string): Promise<void> {
    return this.run(async (database) => {
      await database.removeAsync({ _id: key }, {});
    });
  }

  close(): Promise<void> {
    this.closing ??= this.tail.then(async () => {
      try {
        if (this.database && !this.compromised) await this.database.compactDatafileAsync();
      } finally {
        if (this.release)
          await this.release().catch((error) => {
            if (!this.compromised) throw error;
          });
        this.database = undefined;
      }
    });
    return this.closing;
  }
}
