import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

export const slugSchema = z
  .string()
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
  .max(32);
const nonempty = z.string().min(1);
const secrets = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('file'), file: nonempty, keyEnv: nonempty }).strict(),
  z.object({ provider: z.literal('aws-secrets-manager'), secretId: nonempty }).strict(),
]);
const files = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('local'), directory: nonempty }).strict(),
  z.object({ provider: z.literal('s3'), bucket: nonempty }).strict(),
]);
const database = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('nedb'), file: nonempty }).strict(),
  z
    .object({
      provider: z.literal('mysql'),
      connectionSecret: nonempty,
      database: nonempty,
      connectionLimit: z.number().int().min(1).max(20).default(5),
    })
    .strict(),
  z.object({ provider: z.literal('dynamodb'), table: nonempty }).strict(),
]);
const auth = z.discriminatedUnion('provider', [
  z
    .object({ provider: z.literal('google'), clientId: z.string(), clientSecret: nonempty })
    .strict(),
  z.object({ provider: z.literal('cognito'), issuer: nonempty, clientId: nonempty }).strict(),
]);
export const infrastructureSchema = z
  .object({
    aws: z
      .object({
        accountId: z.string().regex(/^\d{12}$/),
        region: nonempty,
        dns: z.object({ zoneName: nonempty, hostedZoneId: nonempty }).strict(),
        repository: z
          .object({ owner: nonempty, name: nonempty, connectionArn: z.string().optional() })
          .strict(),
        toolsVersion: slugSchema.default('v1'),
        cognitoCallbacks: z.array(z.string().url()).default([]),
      })
      .strict(),
  })
  .strict();
export const configSchema = z
  .object({
    schemaVersion: z.literal(1),
    project: z.object({ name: slugSchema }).strict(),
    app: z
      .object({
        publicUrl: z.string().url(),
        basePath: nonempty,
        apiPath: z.literal('/api'),
        sessionSeconds: z.number().int().min(60).max(86400).default(28800),
      })
      .strict(),
    runtime: z
      .object({
        mode: z.enum(['node', 'passenger', 'lambda']),
        host: nonempty.default('127.0.0.1'),
        port: z.number().int().min(1).max(65535).default(3000),
      })
      .strict(),
    services: z.object({ secrets, files, database, auth }).strict(),
    infrastructure: infrastructureSchema.optional(),
  })
  .strict();
export type Config = z.infer<typeof configSchema> & {
  environment: 'dev' | 'main';
  destination: 'local' | 'dinahosting' | 'aws';
  rootDir: string;
  privateDir: string;
  apiBase: string;
  origin: string;
};
type Map = Record<string, unknown>;
function isMap(value: unknown): value is Map {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function assertSafe(value: unknown): void {
  if (isMap(value))
    for (const [key, item] of Object.entries(value)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key))
        throw new Error('Clave YAML reservada');
      assertSafe(item);
    }
  else if (Array.isArray(value)) value.forEach(assertSafe);
}
export function mergeLayers(base: unknown, patch: unknown): unknown {
  assertSafe(patch);
  if (!isMap(base) || !isMap(patch)) return patch;
  if ('provider' in patch && patch.provider !== base.provider) return { ...patch };
  const result: Map = { ...base };
  for (const [key, value] of Object.entries(patch))
    result[key] = key in base ? mergeLayers(base[key], value) : value;
  return result;
}
export function normalizeBasePath(input: string): string {
  if (!input.startsWith('/') || /[?#\\]|\.\.|\/\//.test(input))
    throw new Error('app.basePath debe ser una ruta absoluta normalizada');
  return input === '/' ? '' : input.replace(/\/$/, '');
}
function yaml(path: string, optional = false): Map {
  if (optional && !existsSync(path)) return {};
  try {
    const value: unknown = parse(readFileSync(path, 'utf8'), { maxAliasCount: 0 });
    assertSafe(value);
    if (!isMap(value)) throw new Error('Se requiere un mapa YAML');
    return value;
  } catch {
    throw new Error(`No se puede leer un mapa YAML válido: ${path}`);
  }
}
function reference(value: unknown, context: Map): unknown {
  if (typeof value === 'string')
    return value.replace(/\$\{([^}]+)\}/g, (_, key: string) => {
      if (!/^(environment|project\.name|paths\.privateDir|resources\.[a-zA-Z0-9_.]+)$/.test(key))
        throw new Error(`Referencia no permitida: ${key}`);
      let result: unknown = context;
      for (const part of key.split('.')) result = isMap(result) ? result[part] : undefined;
      if (typeof result !== 'string') throw new Error(`Referencia sin resolver: ${key}`);
      return result;
    });
  if (Array.isArray(value)) return value.map((item) => reference(item, context));
  if (isMap(value))
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, reference(v, context)]));
  return value;
}
export type LoadOptions = {
  rootDir?: string;
  environment?: string;
  destination?: string;
  privateDir?: string;
  privateFile?: string;
  catalog?: Map;
  env?: NodeJS.ProcessEnv;
};
export function loadLayers(options: LoadOptions = {}) {
  const env = options.env ?? process.env;
  const rootDir = resolve(options.rootDir ?? env.WEB_TEMPLATE_ROOT ?? process.cwd());
  const environment = z
    .enum(['dev', 'main'])
    .parse(options.environment ?? env.WEB_TEMPLATE_ENVIRONMENT ?? 'dev');
  const destination = z
    .enum(['local', 'dinahosting', 'aws'])
    .parse(options.destination ?? env.WEB_TEMPLATE_DESTINATION ?? 'local');
  const privateDir = resolve(
    options.privateDir ??
      env.WEB_TEMPLATE_PRIVATE_DIR ??
      resolve(rootDir, '.local', environment, destination),
  );
  let raw: unknown = {};
  for (const [path, optional] of [
    [resolve(rootDir, 'config/base.yaml'), false],
    [resolve(rootDir, `config/environments/${environment}.yaml`), false],
    [resolve(rootDir, `config/destinations/${destination}.yaml`), false],
    [resolve(rootDir, `config/deployments/${environment}/${destination}.yaml`), true],
  ] as const)
    raw = mergeLayers(raw, yaml(path, optional));
  const privateFile = options.privateFile ?? env.WEB_TEMPLATE_PRIVATE_CONFIG;
  if (privateFile) raw = mergeLayers(raw, yaml(resolve(privateFile)));
  if (!isMap(raw)) throw new Error('Configuración inválida');
  const project = z.object({ name: slugSchema }).parse(raw.project);
  let catalog = options.catalog;
  if (!catalog && env.WEB_TEMPLATE_RESOURCES)
    catalog = JSON.parse(env.WEB_TEMPLATE_RESOURCES) as Map;
  if (!catalog && env.WEB_TEMPLATE_RESOURCES_FILE)
    catalog = yaml(resolve(env.WEB_TEMPLATE_RESOURCES_FILE));
  if (
    catalog &&
    (catalog.project !== project.name ||
      catalog.environment !== environment ||
      catalog.destination !== destination)
  )
    throw new Error('El catálogo pertenece a otro proyecto/entorno/destino');
  return {
    raw,
    project,
    environment,
    destination,
    rootDir,
    privateDir,
    context: { environment, project, paths: { privateDir }, resources: catalog?.resources ?? {} },
  };
}
export function loadConfig(options: LoadOptions = {}): Config {
  const loaded = loadLayers(options);
  const resolved = reference(loaded.raw, loaded.context);
  const parsed = configSchema.safeParse(resolved);
  if (!parsed.success)
    throw new Error(
      `Configuración inválida: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.code}`).join('; ')}`,
    );
  const c = parsed.data;
  const base = normalizeBasePath(c.app.basePath);
  const url = new URL(c.app.publicUrl);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    normalizeBasePath(url.pathname) !== base
  )
    throw new Error(
      'publicUrl debe incluir exactamente basePath, sin credenciales, consulta ni fragmento',
    );
  if (!['http:', 'https:'].includes(url.protocol))
    throw new Error('publicUrl debe usar HTTP o HTTPS');
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw new Error('HTTP solo se admite en localhost');
  if (
    loaded.destination === 'aws' &&
    (c.runtime.mode !== 'lambda' || c.services.files.provider === 'local')
  )
    throw new Error('AWS necesita Lambda y almacenamiento de ficheros persistente remoto');
  if (c.runtime.mode === 'lambda' && c.services.database.provider === 'nedb')
    throw new Error('NeDB necesita disco persistente; no se admite en Lambda');
  return {
    ...c,
    ...{
      environment: loaded.environment,
      destination: loaded.destination,
      rootDir: loaded.rootDir,
      privateDir: loaded.privateDir,
      apiBase: `${base}/api`,
      origin: url.origin,
    },
    app: { ...c.app, basePath: base || '/', publicUrl: url.href.replace(/\/$/, '') },
  };
}
export function loadInfrastructure(options: LoadOptions = {}) {
  const loaded = loadLayers({ ...options, destination: 'aws' });
  return { ...loaded, infrastructure: infrastructureSchema.parse(loaded.raw.infrastructure) };
}
export function publicConfig(c: Config) {
  return {
    project: c.project.name,
    environment: c.environment,
    destination: c.destination,
    basePath: c.app.basePath,
    apiBase: c.apiBase,
    authProvider: c.services.auth.provider,
  };
}
