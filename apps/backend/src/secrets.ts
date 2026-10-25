import { randomBytes, scryptSync, createCipheriv, createDecipheriv } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { z } from 'zod';
import type { SecretStore } from './ports.js';
import { secretNames } from '@web-template-project/config';
import type { Config } from '@web-template-project/config';
import { resolve } from 'node:path';

export async function resolveSecret(value: string, store: SecretStore): Promise<string> {
  const names = secretNames(value);
  if (!names.length) throw new TypeError('Referencia de secreto requerida');
  const values = new Map<string, string>();
  for (const name of names) values.set(name, await store.get(name));
  return value.replace(/\$\{secret\.([a-zA-Z0-9_.-]+)\}/g, (_, name: string) => values.get(name)!);
}
export async function resolveRuntimeConfiguration(
  config: Config,
  store: SecretStore,
): Promise<Config> {
  async function visit(value: unknown, path: string): Promise<unknown> {
    if (path === 'apiKeys') return value;
    if (typeof value === 'string') {
      if (['auth.clientSecret', 'database.connectionSecret'].includes(path)) return value;
      return value.includes('${secret.') ? resolveSecret(value, store) : value;
    }
    if (value && typeof value === 'object')
      return Object.fromEntries(
        await Promise.all(
          Object.entries(value).map(async ([name, entry]) => [
            name,
            await visit(entry, path ? `${path}.${name}` : name),
          ]),
        ),
      );
    return value;
  }
  const services = {
    ...config.services,
    ...((await visit(
      Object.fromEntries(Object.entries(config.services).filter(([name]) => name !== 'secrets')),
      '',
    )) as Config['services']),
  };
  if (services.files.provider === 'local')
    services.files.directory = resolve(
      config.app.homeDir ?? config.rootDir,
      services.files.directory,
    );
  if (services.database.provider === 'sqlite')
    services.database.file = resolve(config.app.homeDir ?? config.rootDir, services.database.file);
  return { ...config, services };
}
const valuesSchema = z.record(z.string().regex(/^[a-zA-Z0-9_.-]+$/), z.string().min(1));
const envelopeSchema = z
  .object({
    version: z.literal(1),
    algorithm: z.literal('aes-256-gcm'),
    kdf: z.literal('scrypt'),
    salt: z.string(),
    iv: z.string(),
    tag: z.string(),
    ciphertext: z.string(),
  })
  .strict();
export type SecretValues = z.infer<typeof valuesSchema>;
const aad = Buffer.from('web-template-secret-envelope-v1');
function passwordCheck(password: string) {
  if (Buffer.byteLength(password) < 16) throw new Error('La clave debe tener al menos 16 bytes');
}
export function encryptSecrets(values: SecretValues, password: string): string {
  passwordCheck(password);
  const valid = valuesSchema.parse(values);
  const salt = randomBytes(16),
    iv = randomBytes(12),
    key = scryptSync(password, salt, 32);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(valid), 'utf8'), cipher.final()]);
  key.fill(0);
  return (
    JSON.stringify(
      {
        version: 1,
        algorithm: 'aes-256-gcm',
        kdf: 'scrypt',
        salt: salt.toString('base64'),
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        ciphertext: ciphertext.toString('base64'),
      },
      null,
      2,
    ) + '\n'
  );
}
export function decryptSecrets(encoded: string, password: string): SecretValues {
  try {
    passwordCheck(password);
    const e = envelopeSchema.parse(JSON.parse(encoded));
    const salt = Buffer.from(e.salt, 'base64'),
      iv = Buffer.from(e.iv, 'base64'),
      tag = Buffer.from(e.tag, 'base64');
    if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16) throw new Error();
    const key = scryptSync(password, salt, 32);
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      return valuesSchema.parse(
        JSON.parse(
          Buffer.concat([
            decipher.update(Buffer.from(e.ciphertext, 'base64')),
            decipher.final(),
          ]).toString('utf8'),
        ),
      );
    } finally {
      key.fill(0);
    }
  } catch {
    throw new Error('No se pudo descifrar el sobre de secretos');
  }
}
function secret(values: SecretValues, name: string): string {
  const value = values[name];
  if (!Object.hasOwn(values, name) || typeof value !== 'string' || !value)
    throw new Error(`Secreto lógico no configurado: ${name}`);
  return value;
}
export class FileSecrets implements SecretStore {
  constructor(
    private path: string,
    private keyEnv: string,
    private env: NodeJS.ProcessEnv = process.env,
  ) {}
  private async values() {
    const key = this.env[this.keyEnv];
    if (!key) throw new Error(`Falta variable de clave: ${this.keyEnv}`);
    return decryptSecrets(await readFile(this.path, 'utf8'), key);
  }
  async check(names: readonly string[] = []) {
    const values = await this.values();
    for (const name of names) secret(values, name);
  }
  async get(name: string) {
    return secret(await this.values(), name);
  }
}
export class AwsSecrets implements SecretStore {
  constructor(
    private secretId: string,
    private client = new SecretsManagerClient({}),
  ) {}
  private async values() {
    const result = await this.client.send(new GetSecretValueCommand({ SecretId: this.secretId }), {
      abortSignal: AbortSignal.timeout(10000),
    });
    if (!result.SecretString) throw new Error('Se requiere SecretString JSON');
    return valuesSchema.parse(JSON.parse(result.SecretString));
  }
  async check(names: readonly string[] = []) {
    const values = await this.values();
    for (const name of names) secret(values, name);
  }
  async get(name: string) {
    return secret(await this.values(), name);
  }
}
