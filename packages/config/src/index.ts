import { readFileSync, existsSync } from 'node:fs';
import { resolve, posix } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { execFileSync } from 'node:child_process';

const environmentSchema = z.enum(['dev', 'main']);
export function loadEnvironment(
  rootDir: string,
  env: NodeJS.ProcessEnv = process.env,
): 'dev' | 'main' {
  const packaged = resolve(rootDir, 'ENVIRONMENT');
  if (existsSync(packaged)) {
    const environment = environmentSchema.parse(readFileSync(packaged, 'utf8').trim());
    if (env.WEB_TEMPLATE_ENVIRONMENT && env.WEB_TEMPLATE_ENVIRONMENT !== environment)
      throw new Error('WEB_TEMPLATE_ENVIRONMENT no coincide con el entorno del paquete');
    return environment;
  }
  // Explicit selection is retained for CI and cross-environment checks in a source checkout.
  if (env.WEB_TEMPLATE_ENVIRONMENT) return environmentSchema.parse(env.WEB_TEMPLATE_ENVIRONMENT);
  const recorded = resolve(rootDir, '.generated/ENVIRONMENT');
  if (existsSync(resolve(rootDir, '.git'))) {
    let branch: string;
    try {
      branch = execFileSync('git', ['branch', '--show-current'], {
        cwd: rootDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch {
      throw new Error('No se pudo identificar la rama Git del entorno');
    }
    if (!branch) throw new Error('Selecciona una rama Git antes de construir');
    const environment = branch === 'main' ? 'main' : 'dev';
    if (existsSync(recorded) && readFileSync(recorded, 'utf8').trim() !== environment)
      throw new Error('La rama Git cambió desde el build; recompila antes de arrancar');
    return environment;
  }
  if (existsSync(recorded)) return environmentSchema.parse(readFileSync(recorded, 'utf8').trim());
  throw new Error(
    'Falta entorno: utiliza un clon dev/main, un paquete compilado o WEB_TEMPLATE_ENVIRONMENT en CI',
  );
}

/** Revision of the built artifact, independent of the runtime checkout or cwd. */
export function loadRevision(rootDir: string, env: NodeJS.ProcessEnv = process.env): string {
  for (const file of ['REVISION', '.generated/REVISION']) {
    const path = resolve(rootDir, file);
    if (existsSync(path)) {
      const revision = readFileSync(path, 'utf8').trim();
      if (!revision) throw new Error('Revisión del build vacía');
      if (env.APP_REVISION && env.APP_REVISION.trim() !== revision)
        throw new Error('APP_REVISION no coincide con la revisión compilada');
      return revision;
    }
  }
  return env.APP_REVISION?.trim() || 'unknown';
}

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
    demo: z
      .object({ signingSecret: nonempty })
      .strict()
      .default({ signingSecret: '${secret.demo.signingKey}' }),
    deployment: z
      .object({
        provider: z.literal('sftp_copy'),
        url: nonempty,
        password: nonempty.optional(),
        fingerprint: z.string().optional(),
      })
      .strict()
      .optional(),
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
export function secretNames(value: string): string[] {
  const names = Array.from(value.matchAll(/\$\{secret\.([a-zA-Z0-9_.-]+)\}/g), (m) => m[1]!);
  return Array.from(new Set(names.length ? names : [value]));
}
export function collectSecretReferences(value: unknown): string[] {
  const names = new Set<string>();
  function visit(item: unknown) {
    if (typeof item === 'string')
      for (const match of item.matchAll(/\$\{secret\.([a-zA-Z0-9_.-]+)\}/g)) names.add(match[1]!);
    else if (item && typeof item === 'object') Object.values(item).forEach(visit);
  }
  visit(value);
  return [...names].sort();
}
export function runtimeSnapshot(config: Config) {
  const configuration = JSON.parse(
    JSON.stringify({
      schemaVersion: config.schemaVersion,
      project: config.project,
      app: config.app,
      runtime: config.runtime,
      services: config.services,
      demo: config.demo,
    }),
  ) as z.infer<typeof configSchema>;
  const reference = (value: string) =>
    value.includes('${secret.') ? value : '${secret.' + value + '}';
  if (configuration.services.auth.provider === 'google')
    configuration.services.auth.clientSecret = reference(configuration.services.auth.clientSecret);
  if (configuration.services.database.provider === 'mysql')
    configuration.services.database.connectionSecret = reference(
      configuration.services.database.connectionSecret,
    );
  configuration.demo.signingSecret = reference(configuration.demo.signingSecret);
  return { environment: config.environment, destination: config.destination, configuration };
}
export function resolveReferences(
  value: unknown,
  context: Map,
  preserveSecrets = false,
  path = '',
): unknown {
  if (typeof value === 'string')
    return value.replace(/\$\{([^}]+)\}/g, (_, key: string) => {
      if (/^secret\.[a-zA-Z0-9_.-]+$/.test(key)) {
        if (
          preserveSecrets ||
          (path.startsWith('services.') &&
            !path.startsWith('services.secrets.') &&
            !path.endsWith('.provider')) ||
          path === 'demo.signingSecret' ||
          path.startsWith('deployment.')
        )
          return '${' + key + '}';
        throw new Error(`Referencia de secreto no admitida en ${path}`);
      }
      if (!/^(environment|project\.name|paths\.privateDir|resources\.[a-zA-Z0-9_.]+)$/.test(key))
        throw new Error(`Referencia no permitida: ${key}`);
      let result: unknown = context;
      for (const part of key.split('.')) result = isMap(result) ? result[part] : undefined;
      if (typeof result !== 'string') throw new Error(`Referencia sin resolver: ${key}`);
      return result;
    });
  if (Array.isArray(value))
    return value.map((item, index) =>
      resolveReferences(item, context, preserveSecrets, `${path}.${index}`),
    );
  if (isMap(value))
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        resolveReferences(v, context, preserveSecrets, path ? `${path}.${k}` : k),
      ]),
    );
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
  /** Unsaved editor layers; keys are the exact paths requested by this loader. */
  layerContents?: Record<string, string | null>;
  /** POSIX paths for previewing a Passenger installation from a Windows checkout. */
  previewRoot?: string;
  previewPrivateDir?: string;
  includeMount?: boolean;
  runtimeFile?: string;
};
export function loadLayers(options: LoadOptions = {}) {
  const env = options.env ?? process.env;
  const rootDir = resolve(options.rootDir ?? env.WEB_TEMPLATE_ROOT ?? process.cwd());
  const environment =
    options.environment === undefined
      ? loadEnvironment(rootDir, env)
      : environmentSchema.parse(options.environment);
  const destination = z
    .enum(['local', 'dinahosting', 'aws'])
    .parse(options.destination ?? env.WEB_TEMPLATE_DESTINATION ?? 'local');
  const privateDir = resolve(
    options.privateDir ??
      env.WEB_TEMPLATE_PRIVATE_DIR ??
      (destination === 'local'
        ? resolve(rootDir, '.local', 'local')
        : resolve(rootDir, '.local', environment, destination)),
  );
  let raw: unknown = {};
  const readLayer = (path: string, optional = false): Map => {
    if (!options.layerContents || !Object.hasOwn(options.layerContents, path))
      return yaml(path, optional);
    const content = options.layerContents[path];
    if (content === null && optional) return {};
    if (typeof content !== 'string') throw new Error(`Falta capa obligatoria: ${path}`);
    const value: unknown = parse(content, { maxAliasCount: 0 });
    assertSafe(value);
    if (!isMap(value)) throw new Error('Se requiere un mapa YAML');
    return value;
  };
  const runtimeFile = options.runtimeFile ?? env.WEB_TEMPLATE_RUNTIME_CONFIG;
  const runtimeJSON = env.WEB_TEMPLATE_RUNTIME_CONFIGURATION;
  if (runtimeFile || runtimeJSON) {
    const snapshot = runtimeFile
      ? yaml(resolve(rootDir, runtimeFile))
      : (JSON.parse(runtimeJSON!) as Map);
    assertSafe(snapshot);
    if (
      snapshot.environment !== environment ||
      snapshot.destination !== destination ||
      !isMap(snapshot.configuration)
    )
      throw new Error('La configuración efectiva pertenece a otro entorno/destino');
    raw = snapshot.configuration;
  } else
    for (const [path, optional] of [
      [resolve(rootDir, 'config/base.yaml'), false],
      [resolve(rootDir, `config/environments/${environment}.yaml`), false],
      [resolve(rootDir, `config/destinations/${destination}.yaml`), false],
      [resolve(rootDir, `config/deployments/${environment}/${destination}.yaml`), true],
    ] as const)
      if (
        options.includeMount !== false ||
        !path.includes(`${resolve(rootDir, 'config/deployments')}`)
      )
        raw = mergeLayers(raw, readLayer(path, optional));
  const privateFile = options.privateFile ?? env.WEB_TEMPLATE_PRIVATE_CONFIG;
  if (privateFile && !runtimeFile && !runtimeJSON)
    raw = mergeLayers(raw, readLayer(resolve(privateFile), Boolean(options.layerContents)));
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
    context: {
      environment,
      project,
      paths: { privateDir: options.previewPrivateDir ?? privateDir },
      resources: catalog?.resources ?? {},
    },
  };
}
export function loadConfig(options: LoadOptions = {}): Config {
  const loaded = loadLayers(options);
  const resolved = resolveReferences(loaded.raw, loaded.context);
  const parsed = configSchema.safeParse(resolved);
  if (!parsed.success)
    throw new Error(
      `Configuración inválida: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.code}`).join('; ')}`,
    );
  const c = parsed.data;
  const unifiedFile = (options.env ?? process.env).WEB_TEMPLATE_UNIFIED_SECRETS_FILE;
  if (c.services.secrets.provider === 'file' && loaded.destination === 'local' && unifiedFile)
    c.services.secrets.file = unifiedFile;
  if (c.services.files.provider === 'local' && !c.services.files.directory.includes('${secret.'))
    c.services.files.directory = options.previewRoot
      ? posix.resolve(options.previewRoot, c.services.files.directory)
      : resolve(loaded.rootDir, c.services.files.directory);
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

/** Compile only public inputs from layers 1–3; mount/private files are deployment inputs. */
export function loadBuildConfig(options: LoadOptions = {}) {
  const layers = loadLayers({
    ...options,
    includeMount: false,
    privateFile: undefined,
    catalog: undefined,
    runtimeFile: undefined,
    env: {
      ...(options.env ?? process.env),
      WEB_TEMPLATE_PRIVATE_CONFIG: undefined,
      WEB_TEMPLATE_RUNTIME_CONFIG: undefined,
      WEB_TEMPLATE_RUNTIME_CONFIGURATION: undefined,
      WEB_TEMPLATE_RESOURCES: undefined,
      WEB_TEMPLATE_RESOURCES_FILE: undefined,
    },
  });
  const app = z.object({ basePath: nonempty }).parse(layers.raw.app);
  app.basePath = resolveReferences(app.basePath, layers.context) as string;
  return {
    project: layers.project,
    environment: layers.environment,
    destination: layers.destination,
    rootDir: layers.rootDir,
    app: { basePath: normalizeBasePath(app.basePath) || '/' },
  };
}
export function loadInfrastructure(options: LoadOptions = {}) {
  const loaded = loadLayers({ ...options, destination: 'aws' });
  return { ...loaded, infrastructure: infrastructureSchema.parse(loaded.raw.infrastructure) };
}
/** Deployment constraints shared by CDK and the configuration editor. No AWS calls. */
export function loadAwsDeployment(options: LoadOptions = {}) {
  const c = loadInfrastructure(options),
    aws = c.infrastructure.aws;
  const other = loadInfrastructure({
    ...options,
    environment: c.environment === 'dev' ? 'main' : 'dev',
    catalog: undefined,
    env: {
      ...(options.env ?? process.env),
      WEB_TEMPLATE_RESOURCES: undefined,
      WEB_TEMPLATE_RESOURCES_FILE: undefined,
    },
  });
  if (
    other.project.name !== c.project.name ||
    other.infrastructure.aws.accountId !== aws.accountId ||
    other.infrastructure.aws.region !== aws.region
  )
    throw new Error('dev y main deben compartir proyecto, cuenta AWS y región');
  if (`${c.project.name}-${c.environment}`.length > 32)
    throw new Error(
      'El prefijo proyecto-entorno supera 32 caracteres: elige un nombre Unix más corto.',
    );
  const rawApp = z.object({ publicUrl: z.url(), basePath: z.string() }).parse(c.raw.app);
  const publicUrl = new URL(rawApp.publicUrl);
  if (
    rawApp.basePath !== '/' ||
    publicUrl.pathname !== '/' ||
    publicUrl.protocol !== 'https:' ||
    publicUrl.port ||
    publicUrl.username ||
    publicUrl.password ||
    publicUrl.search ||
    publicUrl.hash
  )
    throw new Error('El despliegue CloudFront inicial requiere HTTPS en la raíz del dominio.');
  if (
    publicUrl.hostname !==
    `${c.project.name}${c.environment === 'dev' ? '-dev' : ''}.${aws.dns.zoneName}`
  )
    throw new Error('publicUrl no coincide con el subdominio de proyecto y entorno configurado');
  return c;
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
