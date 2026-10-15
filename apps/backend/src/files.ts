import { constants } from 'node:fs';
import { mkdir, lstat, open, rename, unlink, realpath, access } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
} from '@aws-sdk/client-s3';
import type { FileStore } from './ports.js';
function validKey(key: string) {
  if (
    !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(key) ||
    key.split('/').some((p) => p === '.' || p === '..')
  )
    throw new Error('Clave de fichero inválida');
}
function missing(error: unknown) {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';
}
export class DiskFiles implements FileStore {
  constructor(private directory: string) {
    this.directory = resolve(directory);
  }
  async check() {
    await this.path('health-check');
    await access(this.directory, constants.R_OK | constants.W_OK | constants.X_OK);
  }
  private async path(key: string) {
    validKey(key);
    const root = resolve(this.directory);
    await mkdir(root, { recursive: true, mode: 0o700 });
    if ((await lstat(root)).isSymbolicLink())
      throw new Error('El directorio privado no puede ser un enlace');
    const actual = await realpath(root);
    let current = actual;
    for (const segment of key.split('/').slice(0, -1)) {
      current = join(current, segment);
      await mkdir(current, { recursive: true, mode: 0o700 });
      const stat = await lstat(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Ruta privada no segura');
    }
    const path = join(current, key.split('/').at(-1)!);
    try {
      const stat = await lstat(path);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Fichero privado no seguro');
    } catch (error) {
      if (!missing(error)) throw error;
    }
    return path;
  }
  async get(key: string) {
    const path = await this.path(key);
    try {
      const fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        return await fd.readFile();
      } finally {
        await fd.close();
      }
    } catch (error) {
      if (missing(error)) return undefined;
      throw error;
    }
  }
  async put(key: string, data: Uint8Array) {
    const path = await this.path(key),
      temp = join(dirname(path), `.${randomUUID()}.tmp`);
    const fd = await open(temp, 'wx', 0o600);
    try {
      await fd.writeFile(data);
      await fd.sync();
    } finally {
      await fd.close();
    }
    try {
      await rename(temp, path);
    } finally {
      await unlink(temp).catch(() => {});
    }
  }
  async delete(key: string) {
    const path = await this.path(key);
    try {
      await unlink(path);
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }
}
export class S3Files implements FileStore {
  constructor(
    private bucket: string,
    private client = new S3Client({}),
  ) {}
  async check() {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }), {
      abortSignal: AbortSignal.timeout(10000),
    });
  }
  async get(key: string) {
    validKey(key);
    try {
      const result = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return result.Body ? await result.Body.transformToByteArray() : undefined;
    } catch (error) {
      if (error && typeof error === 'object' && 'name' in error && error.name === 'NoSuchKey')
        return undefined;
      throw error;
    }
  }
  async put(key: string, data: Uint8Array) {
    validKey(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: data,
        ContentType: 'text/plain; charset=utf-8',
      }),
    );
  }
  async delete(key: string) {
    validKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}
