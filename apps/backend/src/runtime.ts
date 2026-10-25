import type { Config } from '@web-template-project/config';
import { AwsSecrets, FileSecrets } from './secrets.js';
import { DiskFiles, S3Files } from './files.js';
import { DynamoRepository } from './repository.js';
import { SqliteRepository } from './sqlite-repository.js';
import { MysqlRepository } from './mysql-repository.js';
import { disabledRepository, disabledFiles } from './disabled-services.js';
import type { Repository, FileStore, SecretStore } from './ports.js';
export type Services = { repository: Repository; files: FileStore; secrets: SecretStore };
export function createServices(c: Config, options: { secrets?: SecretStore } = {}): Services {
  const s = c.services;
  const secrets =
    options.secrets ??
    (s.secrets.provider === 'file'
      ? new FileSecrets(s.secrets.file, s.secrets.keyEnv)
      : new AwsSecrets(s.secrets.secretId));
  const repository =
    s.database.provider === 'none'
      ? disabledRepository()
      : s.database.provider === 'sqlite'
        ? new SqliteRepository(s.database.file)
        : s.database.provider === 'mysql'
          ? new MysqlRepository(
              secrets,
              s.database.connectionSecret,
              s.database.database,
              s.database.connectionLimit,
            )
          : new DynamoRepository(s.database.table);
  const files =
    s.files.provider === 'none'
      ? disabledFiles()
      : s.files.provider === 'local'
        ? new DiskFiles(s.files.directory)
        : new S3Files(s.files.bucket);
  return { repository, files, secrets };
}
