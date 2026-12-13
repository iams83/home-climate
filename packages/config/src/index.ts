import { readFileSync, existsSync } from 'node:fs';
import { resolve, posix, relative, sep, isAbsolute } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const environmentSchema = z.enum(['dev', 'main']);
const destinationSchema = z.enum(['local', 'dinahosting', 'aws']);
const destinationSetting = z.object({ enable: z.boolean().optional() }).strict().optional();
const destinationsSchema = z
  .object({ local: destinationSetting, dinahosting: destinationSetting, aws: destinationSetting })
  .strict();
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
const browserOrigin = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.hostname.includes('*') &&
      url.origin === value
    );
  } catch {
    return false;
  }
}, 'Debe ser un origen HTTP(S) exacto, sin ruta ni barra final');
const secretReference = nonempty.refine((value) => /\$\{secret\.[a-zA-Z0-9_.-]+\}/.test(value));
const secrets = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('file'), file: nonempty, keyEnv: nonempty }).strict(),
  z.object({ provider: z.literal('aws-secrets-manager'), secretId: nonempty }).strict(),
]);
const files = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('none') }).strict(),
  z.object({ provider: z.literal('local'), directory: nonempty }).strict(),
  z.object({ provider: z.literal('s3'), bucket: nonempty }).strict(),
]);
const database = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('none') }).strict(),
  z.object({ provider: z.literal('sqlite'), file: nonempty }).strict(),
  z
    .object({
      provider: z.literal('mysql'),
      connectionSecret: secretReference,
      database: nonempty,
      connectionLimit: z.number().int().min(1).max(20).default(5),
    })
    .strict(),
  z.object({ provider: z.literal('dynamodb'), table: nonempty }).strict(),
]);
const auth = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('none') }).strict(),
  z
    .object({ provider: z.literal('google'), clientId: z.string(), clientSecret: secretReference })
    .strict(),
  z.object({ provider: z.literal('cognito'), issuer: nonempty, clientId: nonempty }).strict(),
]);
const apiKeys = z
  .discriminatedUnion('provider', [
    z.object({ provider: z.literal('none') }).strict(),
    z
      .object({
        provider: z.literal('secrets'),
        clients: z
          .array(
            z
              .object({
                id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
                secret: z.string().regex(/^\$\{secret\.[a-zA-Z0-9_.-]+\}$/),
                scopes: z.array(z.string().regex(/^[a-z][a-z0-9:_-]{0,95}$/)).max(64),
                enabled: z.boolean().default(true),
                expiresAt: z.number().int().positive().optional(),
              })
              .strict(),
          )
          .max(100)
          .refine(
            (clients) => new Set(clients.map((c) => c.id)).size === clients.length,
            'API_KEY_DUPLICATE_CLIENT',
          ),
      })
      .strict(),
  ])
  .default({ provider: 'none' });
const awsInfrastructureSchema = z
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
export const infrastructureSchema = z.union([
  awsInfrastructureSchema,
  z
    .object({
      provider: z.literal('sftp_copy'),
      sftp: z
        .object({
          url: nonempty,
          password: nonempty.optional(),
          fingerprint: z.string().optional(),
        })
        .strict(),
    })
    .strict(),
]);
export const configSchema = z
  .object({
    schemaVersion: z.literal(1),
    project: z.object({ name: slugSchema }).strict(),
    app: z
      .object({
        publicUrl: z.string().url(),
        basePath: nonempty,
        homeDir: nonempty.optional(),
        apiPath: z.literal('/api'),
        apiBase: nonempty,
        origin: z.string().url(),
        additionalOrigins: z.array(browserOrigin).max(20).default([]),
        sessionSeconds: z.number().int().min(60).max(86400).default(28800),
      })
      .strict(),
    runtime: z
      .object({
        mode: z.enum(['node', 'passenger', 'lambda']),
        host: nonempty.default('127.0.0.1'),
        port: z.number().int().min(1).max(65535).default(3000),
        lanHost: z.ipv4().optional(),
      })
      .strict(),
    services: z.object({ secrets, files, database, auth, apiKeys }).strict(),
    demo: z
      .object({ enabled: z.boolean().default(true), signingSecret: nonempty })
      .strict()
      .default({ enabled: true, signingSecret: '${secret.global.demo.signingKey}' }),
    product: z
      .object({
        configVersion: z.number().int().positive(),
        public: z.unknown(),
        server: z.unknown(),
        secrets: z.record(z.string(), z.string()),
      })
      .strict()
      .optional(),
    deployment: z
      .object({
        environment: environmentSchema,
        destination: z.enum(['local', 'dinahosting', 'aws']),
        id: z
          .union([
            z.string().uuid(),
            z.string().regex(/^[A-Za-z0-9]{8}$/),
            z.literal('${deployment.id}'),
          ])
          .optional(),
      })
      .strict(),
    infrastructure: infrastructureSchema.optional(),
  })
  .strict();
export type Config = z.infer<typeof configSchema> & {
  rootDir: string;
  privateDir: string;
};
type Map = Record<string, unknown>;
function isMap(value: unknown): value is Map {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function assertEditableConfiguration(
  value: unknown,
  destination: string,
  layer: string,
  deploymentLayer = false,
  baseLayer = false,
): void {
  if (isMap(value) && Object.hasOwn(value, 'destinations')) {
    if (!baseLayer)
      throw new Error('Configuración inválida: destinations: solo se declara en las capas base.');
    validateDestinations(value.destinations);
  }
  if (isMap(value) && isMap(value.deployment))
    for (const field of ['id', 'environment', 'destination'])
      if (Object.hasOwn(value.deployment, field))
        throw new Error(
          `Configuración inválida: deployment.${field}: solo lectura (${layer}). Lo calcula el launcher o el paquete.`,
        );
  if (isMap(value) && isMap(value.app)) {
    for (const field of ['basePath', 'apiBase', 'origin'])
      if (Object.hasOwn(value.app, field))
        throw new Error(
          `Configuración inválida: app.${field}: solo lectura. Elimina este campo de la capa ${layer}; se calcula desde app.publicUrl y app.apiPath.`,
        );
    if (Object.hasOwn(value.app, 'homeDir') && !deploymentLayer)
      throw new Error(
        `Configuración inválida: app.homeDir: solo se permite en Montaje o YAML privado (${layer}).`,
      );
  }
  if (
    ['local', 'dinahosting'].includes(destination) &&
    isMap(value) &&
    isMap(value.services) &&
    isMap(value.services.secrets) &&
    Object.hasOwn(value.services.secrets, 'file')
  )
    throw new Error(
      `Configuración inválida: services.secrets.file: solo lectura en ${destination === 'local' ? 'Local' : 'Dinahosting'}. Elimina este campo de la capa ${layer}; la ruta se calcula automáticamente.`,
    );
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
function readLayer(path: string, optional: boolean, contents?: LoadOptions['layerContents']): Map {
  if (!contents || !Object.hasOwn(contents, path)) return yaml(path, optional);
  const content = contents[path];
  if (content === null && optional) return {};
  if (typeof content !== 'string') throw new Error(`Falta capa obligatoria: ${path}`);
  const value: unknown = parse(content, { maxAliasCount: 0 });
  assertSafe(value);
  if (!isMap(value)) throw new Error('Se requiere un mapa YAML');
  return value;
}
function validateDestinations(value: unknown) {
  const parsed = destinationsSchema.safeParse(value);
  if (!parsed.success)
    throw new Error(
      'Configuración inválida: ' +
        parsed.error.issues.map((issue) => ['destinations', ...issue.path].join('.')).join(', '),
    );
  return parsed.data;
}
export function loadEnabledDestinations(options: LoadOptions = {}) {
  const env = options.env ?? process.env;
  const root = resolve(options.rootDir ?? env.WEB_TEMPLATE_ROOT ?? process.cwd());
  const definition = options.productDefinition ?? loadProductDefinition(root);
  const read = (file: string) => {
    const value = readLayer(resolve(root, file), true, options.layerContents);
    return Object.hasOwn(value, 'destinations') ? validateDestinations(value.destinations) : {};
  };
  const base = read('config/base.yaml');
  const product = definition ? read('product/config/base.yaml') : {};
  return destinationSchema.options.filter(
    (destination) =>
      (product[destination]?.enable ?? base[destination]?.enable ?? true) &&
      (!definition || definition.destinations.includes(destination)),
  );
}
function destinationDisabled(destination?: string): Error {
  const message = destination
    ? `Destino deshabilitado o incompatible con el producto: ${destination}.`
    : 'No hay destinos de despliegue habilitados.';
  return Object.assign(new Error(`DESTINATION_DISABLED: ${message}`), {
    code: 'DESTINATION_DISABLED',
  });
}
export function secretNames(value: string): string[] {
  const names = Array.from(value.matchAll(/\$\{secret\.([a-zA-Z0-9_.-]+)\}/g), (m) => m[1]!);
  return Array.from(new Set(names));
}
export function collectSecretReferences(value: unknown): string[] {
  const names = new Set<string>();
  function visit(item: unknown) {
    if (typeof item === 'string')
      for (const match of item.matchAll(/\$\{secret\.([a-zA-Z0-9_.-]+)\}/g)) names.add(match[1]!);
    else if (item && typeof item === 'object') {
      if (
        'provider' in item &&
        item.provider === 'secrets' &&
        'clients' in item &&
        Array.isArray(item.clients)
      )
        item.clients.filter((client) => client?.enabled !== false).forEach(visit);
      else Object.values(item).forEach(visit);
    }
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
      ...(config.product ? { product: config.product } : {}),
    }),
  ) as z.infer<typeof configSchema>;
  if (config.deployment.destination === 'dinahosting' && config.app.homeDir) {
    const portable = (value: string) => {
      if (value.includes('${secret.')) return value;
      const path =
        config.app.homeDir!.startsWith('/') && value.startsWith('/')
          ? posix.relative(config.app.homeDir!, value)
          : relative(config.app.homeDir!, value).split(sep).join('/');
      return path === '..' || path.startsWith('../') ? value : path || '.';
    };
    if (configuration.services.secrets.provider === 'file')
      configuration.services.secrets.file = portable(configuration.services.secrets.file);
    if (configuration.services.files.provider === 'local')
      configuration.services.files.directory = portable(configuration.services.files.directory);
    if (configuration.services.database.provider === 'sqlite')
      configuration.services.database.file = portable(configuration.services.database.file);
  }
  if (!config.demo.enabled || config.services.auth.provider === 'none')
    configuration.demo.signingSecret = 'disabled';
  return {
    deployment: {
      environment: config.deployment.environment,
      destination: config.deployment.destination,
      ...(config.deployment.id ? { id: config.deployment.id } : {}),
    },
    configuration,
  };
}
export function resolveReferences(
  value: unknown,
  context: Map,
  preserveSecrets = false,
  path = '',
): unknown {
  const cache = new Map<string, unknown>();
  let visits = 0;
  function reference(key: string, stack: string[]): unknown {
    if (
      !/^(project\.name|paths\.privateDir|deployment\.(id|environment|destination)|resources\.[a-zA-Z0-9_.-]+|config\.[a-zA-Z0-9_.-]+)$/.test(
        key,
      ) ||
      key.split('.').some((part) => ['__proto__', 'prototype', 'constructor'].includes(part))
    )
      throw new Error(`Referencia no permitida: ${key}`);
    if (stack.includes(key)) throw new Error(`Referencia circular: ${[...stack, key].join(' → ')}`);
    if (stack.length >= 64 || ++visits > 10000) throw new Error('Referencia demasiado compleja');
    if (cache.has(key)) return cache.get(key);
    let result: unknown = context;
    for (const part of key.split('.'))
      result =
        result && typeof result === 'object' && Object.hasOwn(result, part)
          ? (result as Map)[part]
          : undefined;
    if (key === 'deployment.id' && result === undefined && context.pendingDeployment === true)
      return '${deployment.id}';
    if (['config.app.basePath', 'config.app.apiBase', 'config.app.origin'].includes(key)) {
      const tree = context.config;
      const url =
        isMap(tree) && isMap(tree.app) && tree.app.publicUrl === undefined
          ? undefined
          : reference('config.app.publicUrl', [...stack, key]);
      result = derivedAppValues(
        url,
        key === 'config.app.apiBase' &&
          isMap(tree) &&
          isMap(tree.app) &&
          tree.app.apiPath !== undefined
          ? reference('config.app.apiPath', [...stack, key])
          : '/api',
      )[key.split('.').at(-1)! as 'basePath' | 'apiBase' | 'origin'];
      if (result === undefined) throw new Error(`Referencia sin resolver: ${key}`);
    } else {
      if (result === undefined) throw new Error(`Referencia sin resolver: ${key}`);
      if (!['string', 'number', 'boolean'].includes(typeof result))
        throw new Error(`Referencia no escalar: ${key}`);
      result = visit(result, '', [...stack, key], false);
    }
    cache.set(key, result);
    return result;
  }
  function visit(item: unknown, field: string, stack: string[], validate = true): unknown {
    if (typeof item === 'string') {
      const replace = (key: string): unknown => {
        if (/^secret\.[a-zA-Z0-9_.-]+$/.test(key)) {
          return '${' + key + '}';
        }
        return reference(key, stack);
      };
      const exact = item.match(/^\$\{([^}]+)\}$/);
      const resolved = exact
        ? replace(exact[1]!)
        : item.replace(/\$\{([^}]+)\}/g, (_, key: string) => String(replace(key)));
      if (typeof resolved === 'string') {
        if (resolved.length > 128 * 1024) throw new Error('Referencia demasiado compleja');
        if (
          validate &&
          !preserveSecrets &&
          resolved.includes('${secret.') &&
          !(
            (field.startsWith('services.') &&
              !field.startsWith('services.secrets.') &&
              !field.endsWith('.provider')) ||
            field === 'demo.signingSecret' ||
            field.startsWith('product.secrets.') ||
            [
              'infrastructure.sftp.url',
              'infrastructure.sftp.password',
              'infrastructure.sftp.fingerprint',
            ].includes(field)
          )
        )
          throw new Error(`Referencia de secreto no admitida en ${field}`);
        if (
          validate &&
          field.startsWith('infrastructure.sftp.') &&
          resolved.includes('${deployment.id}')
        )
          throw new Error(
            `Referencia sin resolver: deployment.id en ${field}. El acceso de publicación necesita un destino definido antes de generar runtime.`,
          );
        let remaining = resolved.replace(/\$\{secret\.[a-zA-Z0-9_.-]+\}/g, '');
        if (context.pendingDeployment === true)
          remaining = remaining.replace(/\$\{deployment\.id\}/g, '');
        if (remaining.includes('${'))
          throw new Error(`Referencia sin resolver o incompleta en ${field || 'configuración'}`);
      }
      return resolved;
    }
    if (Array.isArray(item))
      return item.map((entry, index) => visit(entry, `${field}.${index}`, stack, validate));
    if (isMap(item))
      return Object.fromEntries(
        Object.entries(item).map(([key, entry]) => [
          key,
          visit(entry, field ? `${field}.${key}` : key, stack, validate),
        ]),
      );
    return item;
  }
  return visit(value, path, []);
}
export type LoadOptions = {
  productDefinition?: ProductDefinition;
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
  /** Internal launcher preview path; never accepted from editable YAML layers. */
  runtimeSecretsFile?: string;
  deploymentId?: string;
  /** Editor only: keep deployment.id symbolic until generation. */
  pendingDeployment?: boolean;
};
export function derivedBasePath(publicUrl: unknown): string {
  if (publicUrl === undefined) return '/';
  if (typeof publicUrl !== 'string')
    throw new Error('Configuración inválida: app.publicUrl: invalid_type');
  try {
    return normalizeBasePath(new URL(publicUrl).pathname) || '/';
  } catch {
    throw new Error('Configuración inválida: app.publicUrl: URL o ruta inválida');
  }
}
function derivedAppValues(publicUrl: unknown, apiPath: unknown) {
  if (apiPath !== '/api') throw new Error('Configuración inválida: app.apiPath: invalid_value');
  if (typeof publicUrl === 'string' && publicUrl.includes('${secret.'))
    throw new Error('Referencia de secreto no admitida en app.publicUrl');
  const basePath = derivedBasePath(publicUrl);
  return {
    basePath,
    apiBase: `${basePath === '/' ? '' : basePath}${apiPath}`,
    ...(typeof publicUrl === 'string' ? { origin: new URL(publicUrl).origin } : {}),
  };
}
export function loadLayers(options: LoadOptions = {}) {
  const env = options.env ?? process.env;
  const rootDir = resolve(options.rootDir ?? env.WEB_TEMPLATE_ROOT ?? process.cwd());
  const definition = options.productDefinition ?? loadProductDefinition(rootDir);
  const destination = destinationSchema.parse(
    options.destination ?? env.WEB_TEMPLATE_DESTINATION ?? 'local',
  );
  const enabled = loadEnabledDestinations({ ...options, rootDir, productDefinition: definition });
  if (!enabled.includes(destination)) {
    if (definition && !definition.destinations.includes(destination))
      throw new Error('PRODUCT_DESTINATION_UNSUPPORTED');
    throw destinationDisabled(destination);
  }
  const environment =
    options.environment === undefined
      ? loadEnvironment(rootDir, env)
      : environmentSchema.parse(options.environment);
  let privateDir = resolve(
    options.privateDir ??
      env.WEB_TEMPLATE_PRIVATE_DIR ??
      (destination === 'local'
        ? resolve(rootDir, '.local', 'local')
        : resolve(rootDir, '.local', environment, destination)),
  );
  let raw: unknown = {};
  let deploymentId = options.deploymentId;
  const deploymentIdSchema =
    destination === 'dinahosting' ? z.string().regex(/^[A-Za-z0-9]{8}$/) : z.string().uuid();
  if (deploymentId !== undefined && !deploymentIdSchema.safeParse(deploymentId).success)
    throw new Error('Configuración inválida: deployment.id: identificador inválido');
  const privateFile = options.privateFile ?? env.WEB_TEMPLATE_PRIVATE_CONFIG;
  const editableLayer = (path: string, optional = false): Map => {
    const value = readLayer(path, optional, options.layerContents);
    const baseLayer = [
      resolve(rootDir, 'config/base.yaml'),
      resolve(rootDir, 'product/config/base.yaml'),
    ].includes(path);
    assertEditableConfiguration(
      value,
      destination,
      path,
      path.startsWith(resolve(rootDir, 'config/deployments') + sep) ||
        path.startsWith(resolve(rootDir, 'product/config/deployments') + sep) ||
        Boolean(privateFile && path === resolve(privateFile)),
      baseLayer,
    );
    if (baseLayer) delete value.destinations;
    return value;
  };
  const runtimeFile = options.runtimeFile ?? env.WEB_TEMPLATE_RUNTIME_CONFIG;
  const runtimeJSON = env.WEB_TEMPLATE_RUNTIME_CONFIGURATION;
  if (runtimeFile || runtimeJSON) {
    const snapshot = runtimeFile
      ? yaml(resolve(rootDir, runtimeFile))
      : (JSON.parse(runtimeJSON!) as Map);
    assertSafe(snapshot);
    const metadata = z
      .object({
        deployment: z
          .object({
            environment: environmentSchema,
            destination: destinationSchema,
            id: deploymentIdSchema.optional(),
          })
          .strict(),
        configuration: z.record(z.string(), z.unknown()),
      })
      .strict()
      .safeParse(snapshot);
    if (!metadata.success || (deploymentId && deploymentId !== metadata.data.deployment.id))
      throw new Error('Configuración inválida: deployment.id: metadatos inválidos o incompatibles');
    deploymentId = metadata.data.deployment.id;
    if (
      metadata.data.deployment.environment !== environment ||
      metadata.data.deployment.destination !== destination
    )
      throw new Error('La configuración efectiva pertenece a otro entorno/destino');
    raw = metadata.data.configuration;
  } else
    for (const [path, optional] of [
      [resolve(rootDir, 'config/base.yaml'), false],
      [resolve(rootDir, `config/environments/${environment}.yaml`), false],
      [resolve(rootDir, `config/destinations/${destination}.yaml`), false],
      [resolve(rootDir, `config/deployments/${environment}/${destination}.yaml`), true],
    ] as const)
      for (const [layerPath, layerOptional] of [
        [path, optional],
        ...(loadProductMetadata(rootDir)
          ? [
              [
                path.replace(resolve(rootDir, 'config'), resolve(rootDir, 'product/config')),
                optional,
              ],
            ]
          : []),
      ] as [string, boolean][])
        if (options.includeMount !== false || !layerPath.includes(`${sep}deployments${sep}`))
          raw = mergeLayers(raw, editableLayer(layerPath, layerOptional));
  if (privateFile && !runtimeFile && !runtimeJSON)
    raw = mergeLayers(raw, editableLayer(resolve(privateFile), Boolean(options.layerContents)));
  if (!isMap(raw)) throw new Error('Configuración inválida');
  if (isMap(raw.demo) && raw.demo.enabled === false) raw.demo.signingSecret = 'disabled';
  if (raw.deployment !== undefined && !isMap(raw.deployment))
    throw new Error('Configuración inválida: deployment: invalid_type');
  let catalog = options.catalog;
  if (
    destination !== 'aws' &&
    (catalog || env.WEB_TEMPLATE_RESOURCES || env.WEB_TEMPLATE_RESOURCES_FILE)
  )
    throw new Error('El catálogo de recursos solo está disponible para AWS');
  if (!catalog && env.WEB_TEMPLATE_RESOURCES)
    catalog = JSON.parse(env.WEB_TEMPLATE_RESOURCES) as Map;
  if (!catalog && env.WEB_TEMPLATE_RESOURCES_FILE)
    catalog = yaml(resolve(env.WEB_TEMPLATE_RESOURCES_FILE));
  const context: Map = {
    project: raw.project,
    paths: { privateDir: options.previewPrivateDir ?? privateDir },
    resources: catalog?.resources ?? {},
    deployment: { environment, destination, id: deploymentId },
    pendingDeployment: options.pendingDeployment === true && !deploymentId,
    config: {
      ...raw,
      deployment: {
        ...(isMap(raw.deployment) ? raw.deployment : {}),
        environment,
        destination,
        ...(deploymentId
          ? { id: deploymentId }
          : options.pendingDeployment
            ? { id: '${deployment.id}' }
            : {}),
      },
    },
  };
  const project = z
    .object({ name: slugSchema })
    .parse(resolveReferences(raw.project, context, false, 'project'));
  context.project = project;
  if (
    catalog &&
    (catalog.project !== project.name ||
      catalog.environment !== environment ||
      catalog.destination !== destination)
  )
    throw new Error('El catálogo pertenece a otro proyecto/entorno/destino');
  if (
    ['local', 'dinahosting'].includes(destination) &&
    !runtimeFile &&
    !runtimeJSON &&
    isMap(raw.services) &&
    isMap(raw.services.secrets) &&
    resolveReferences(
      raw.services.secrets.provider,
      context,
      false,
      'services.secrets.provider',
    ) === 'file'
  )
    raw.services.secrets.file =
      options.runtimeSecretsFile ??
      (destination === 'dinahosting'
        ? '.local/secrets.enc.json'
        : posix.join('.local', environment, destination, 'secrets.enc.json'));
  if (
    destination === 'dinahosting' &&
    isMap(raw.app) &&
    typeof raw.app.homeDir === 'string' &&
    !options.privateDir &&
    !env.WEB_TEMPLATE_PRIVATE_DIR
  ) {
    context.paths = { privateDir: '${config.app.homeDir}/.local' };
    const home = resolveReferences(raw.app.homeDir, context, false, 'app.homeDir') as string;
    if (typeof home !== 'string')
      throw new Error('Configuración inválida: app.homeDir: invalid_type');
    privateDir = options.previewRoot ? posix.resolve(home, '.local') : resolve(home, '.local');
    context.paths = { privateDir: privateDir };
  }
  if (isMap(raw.app)) {
    const derived = derivedAppValues(
      resolveReferences(raw.app.publicUrl, context, false, 'app.publicUrl'),
      raw.app.apiPath === undefined
        ? '/api'
        : resolveReferences(raw.app.apiPath, context, false, 'app.apiPath'),
    );
    for (const [field, value] of Object.entries(derived)) {
      if ((runtimeFile || runtimeJSON) && raw.app[field] !== undefined && raw.app[field] !== value)
        throw new Error(
          `Configuración inválida: app.${field}: el snapshot no coincide con app.publicUrl y app.apiPath`,
        );
      raw.app[field] = value;
    }
  }
  raw.deployment = {
    ...(isMap(raw.deployment) ? raw.deployment : {}),
    environment,
    destination,
    ...(deploymentId
      ? { id: deploymentId }
      : options.pendingDeployment
        ? { id: '${deployment.id}' }
        : {}),
  };
  if (isMap(context.config)) context.config.deployment = raw.deployment;
  if (definition && isMap(raw.product) && raw.product.configVersion !== definition.configVersion)
    throw new Error('PRODUCT_CONFIG_INCOMPATIBLE');
  return {
    definition,
    raw,
    project,
    environment,
    destination,
    rootDir,
    privateDir,
    context,
    deploymentId: deploymentId ?? (options.pendingDeployment ? '${deployment.id}' : undefined),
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
  if (c.services.database.provider === 'none' && c.services.auth.provider !== 'none')
    throw new Error(
      'El login necesita base de datos para sesiones y estado OAuth; configura services.auth.provider: none o habilita database',
    );
  const definition = loaded.definition;
  if (definition) {
    c.demo.enabled = false;
    c.product = validateProduct(c.product, definition);
  } else if (c.product) throw new Error('PRODUCT_DEFINITION_REQUIRED');
  if (c.services.auth.provider === 'none') c.demo.enabled = false;
  if (!c.demo.enabled) c.demo.signingSecret = 'disabled';
  else if (!secretNames(c.demo.signingSecret).length)
    throw new Error('Configuración inválida: demo.signingSecret: referencia de secreto requerida');
  if (loaded.destination === 'dinahosting') {
    if (
      !c.app.homeDir ||
      !(options.previewRoot
        ? posix.isAbsolute(c.app.homeDir)
        : isAbsolute(c.app.homeDir) || posix.isAbsolute(c.app.homeDir)) ||
      /[\x00-\x1f]/.test(c.app.homeDir) ||
      c.app.homeDir.split(/[\\/]/).some((part) => part === '.' || part === '..')
    )
      throw new Error(
        'Configuración inválida: app.homeDir: Dinahosting requiere un directorio absoluto del servidor, sin segmentos relativos',
      );
  } else if (c.app.homeDir !== undefined)
    throw new Error('Configuración inválida: app.homeDir: solo se admite en Dinahosting');
  const storageRoot = loaded.destination === 'dinahosting' ? c.app.homeDir! : loaded.rootDir;
  if (
    c.runtime.lanHost !== undefined &&
    (loaded.destination !== 'local' ||
      c.runtime.mode !== 'node' ||
      !['127.0.0.1', 'localhost', '::1'].includes(c.runtime.host) ||
      !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(c.runtime.lanHost))
  )
    throw new Error(
      'runtime.lanHost requiere destino Local, Node en loopback y una IPv4 privada de la interfaz LAN.',
    );
  const storagePath = (path: string) =>
    options.previewRoot ? posix.resolve(storageRoot, path) : resolve(storageRoot, path);
  if (
    loaded.destination === 'dinahosting' &&
    c.services.secrets.provider === 'file' &&
    (posix.isAbsolute(c.services.secrets.file) ||
      /[\\:]/.test(c.services.secrets.file) ||
      posix.normalize(c.services.secrets.file) !== c.services.secrets.file ||
      c.services.secrets.file.split('/').some((part) => part === '..'))
  )
    throw new Error(
      'Configuración inválida: services.secrets.file: debe ser una ruta relativa dentro del directorio de despliegue Dinahosting.',
    );
  if (c.services.secrets.provider === 'file')
    c.services.secrets.file = storagePath(c.services.secrets.file);
  if (c.services.files.provider === 'local' && !c.services.files.directory.includes('${secret.'))
    c.services.files.directory = storagePath(c.services.files.directory);
  if (c.services.database.provider === 'sqlite' && !c.services.database.file.includes('${secret.'))
    c.services.database.file = storagePath(c.services.database.file);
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
    loaded.destination !== 'local' &&
    c.app.additionalOrigins.some((origin) => origin.startsWith('http:'))
  )
    throw new Error('app.additionalOrigins necesita HTTPS fuera de Local');
  if (
    loaded.destination === 'aws' &&
    (c.runtime.mode !== 'lambda' || c.services.files.provider === 'local')
  )
    throw new Error('AWS necesita Lambda y almacenamiento de ficheros persistente remoto');
  if (c.runtime.mode === 'lambda' && c.services.database.provider === 'sqlite')
    throw new Error('SQLite necesita disco persistente; no se admite en Lambda');
  return {
    ...c,
    ...{
      rootDir: loaded.rootDir,
      privateDir: loaded.privateDir,
    },
    app: { ...c.app, basePath: base || '/', publicUrl: url.href.replace(/\/$/, '') },
  };
}

/** Compile only public inputs from layers 1–3; mount/private files are deployment inputs. */
export function loadBuildConfig(options: LoadOptions = {}) {
  const destination =
    options.destination ??
    (options.env ?? process.env).WEB_TEMPLATE_DESTINATION ??
    loadEnabledDestinations(options)[0];
  if (destination === undefined) throw destinationDisabled();
  const layers = loadLayers({
    ...options,
    destination,
    includeMount: false,
    privateFile: undefined,
    catalog: undefined,
    runtimeFile: undefined,
    deploymentId: undefined,
    pendingDeployment: false,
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
  return {
    ...loaded,
    infrastructure: awsInfrastructureSchema.parse(
      resolveReferences(loaded.raw.infrastructure, loaded.context, false, 'infrastructure'),
    ),
  };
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
  c.raw.app = resolveReferences(c.raw.app, c.context, false, 'app');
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
  const providers = z
    .object({
      secrets: z.object({ provider: z.string(), secretId: nonempty.optional() }),
      database: z.object({ provider: z.enum(['none', 'sqlite', 'mysql', 'dynamodb']) }),
      files: z.object({ provider: z.enum(['none', 'local', 's3']) }),
      auth: z.object({ provider: z.enum(['none', 'google', 'cognito']) }),
    })
    .parse(c.raw.services);
  apiKeys.parse(
    resolveReferences((c.raw.services as Map).apiKeys, c.context, true, 'services.apiKeys'),
  );
  if (
    resolveReferences(providers.secrets.provider, c.context, false, 'services.secrets.provider') ===
    'aws-secrets-manager'
  ) {
    const expectedName = `${c.project.name}-${c.environment}-secrets`;
    // Validate against the resource CDK will create, even before a real catalog exists.
    // The editor's tentative catalog must not determine the deployment permission scope.
    const secretId = resolveReferences(
      providers.secrets.secretId,
      {
        ...c.context,
        resources: { ...(c.context.resources as Map), secrets: { application: expectedName } },
      },
      false,
      'services.secrets.secretId',
    );
    const arnPrefix = `arn:aws:secretsmanager:${aws.region}:${aws.accountId}:secret:${expectedName}-`;
    if (
      secretId !== expectedName &&
      !(
        typeof secretId === 'string' &&
        secretId.startsWith(arnPrefix) &&
        /^[A-Za-z0-9]{6}$/.test(secretId.slice(arnPrefix.length))
      )
    )
      throw new Error(
        'Configuración inválida: services.secrets.secretId: el secreto no coincide con el recurso y los permisos CDK del proyecto/entorno. Usa ${resources.secrets.application}; un secreto externo requiere adaptar la infraestructura y los permisos.',
      );
  }
  if (providers.database.provider === 'none' && providers.auth.provider !== 'none')
    throw new Error(
      'El login necesita base de datos para sesiones y estado OAuth; configura services.auth.provider: none o habilita database',
    );
  return {
    ...c,
    providers: {
      database: providers.database.provider,
      files: providers.files.provider,
      auth: providers.auth.provider,
    },
  };
}
export function publicConfig(c: Config) {
  return {
    project: c.project.name,
    environment: c.deployment.environment,
    destination: c.deployment.destination,
    basePath: c.app.basePath,
    apiBase: c.app.apiBase,
    authProvider: c.services.auth.provider,
    capabilities: serviceCapabilities(c.services),
    demoEnabled: c.demo.enabled,
    ...(c.product ? { product: c.product.public } : {}),
  };
}

export function serviceCapabilities(services: Config['services']) {
  return {
    database: services.database.provider !== 'none',
    files: services.files.provider !== 'none',
    auth: services.auth.provider !== 'none',
    ...(services.apiKeys?.provider === 'secrets' ? { apiKeys: true as const } : {}),
  };
}

export type ProductDefinition = {
  templateApi: number;
  configVersion: number;
  publicSchema: z.ZodType;
  serverSchema: z.ZodType;
  secretAliases: readonly string[];
  destinations: readonly string[];
  contentSecurityPolicy?: {
    scriptSrc?: readonly string[];
    frameSrc?: readonly string[];
  };
};
export function loadProductMetadata(rootDir: string) {
  const packaged = resolve(rootDir, 'APPLICATION');
  const source = resolve(rootDir, 'product/template.json');
  if (!existsSync(packaged) && !existsSync(source)) {
    if (existsSync(resolve(rootDir, 'product'))) throw new Error('PRODUCT_METADATA_MISSING');
    return undefined;
  }
  const data = JSON.parse(readFileSync(existsSync(packaged) ? packaged : source, 'utf8'));
  if (data.templateApi !== 2) throw new Error('PRODUCT_API_INCOMPATIBLE');
  if (data.mode === 'demo' && existsSync(packaged)) return undefined;
  if (data.mode !== 'product') throw new Error('PRODUCT_API_INCOMPATIBLE');
  return {
    ...data,
    artifactDirectory: existsSync(packaged) ? '_product' : '.generated/product',
  };
}
export function loadProductDefinition(rootDir: string): ProductDefinition | undefined {
  const metadata = loadProductMetadata(rootDir);
  if (!metadata) return undefined;
  const entry = existsSync(resolve(rootDir, 'APPLICATION'))
    ? resolve(rootDir, '_product/definition.cjs')
    : resolve(rootDir, 'product/definition/index.cjs');
  const require = createRequire(resolve(rootDir, 'package.json'));
  delete require.cache[require.resolve(entry)];
  let definition: ProductDefinition;
  try {
    definition = require(entry).definition as ProductDefinition;
  } catch {
    throw new Error('PRODUCT_DEFINITION_INVALID');
  }
  if (
    !definition ||
    definition.templateApi !== 2 ||
    !Number.isInteger(definition.configVersion) ||
    definition.configVersion < 1 ||
    !definition.publicSchema?.safeParse ||
    !definition.serverSchema?.safeParse ||
    !Array.isArray(definition.secretAliases) ||
    !Array.isArray(definition.destinations) ||
    new Set(definition.secretAliases).size !== definition.secretAliases.length ||
    definition.secretAliases.some((alias) => !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(alias))
  )
    throw new Error('PRODUCT_DEFINITION_INVALID');
  const csp = definition.contentSecurityPolicy;
  if (csp !== undefined) {
    if (
      !csp ||
      typeof csp !== 'object' ||
      Array.isArray(csp) ||
      Object.keys(csp).some((key) => !['scriptSrc', 'frameSrc'].includes(key))
    )
      throw new Error('PRODUCT_CSP_INVALID');
    for (const origins of [csp.scriptSrc, csp.frameSrc]) {
      if (
        origins !== undefined &&
        (!Array.isArray(origins) ||
          new Set(origins).size !== origins.length ||
          origins.some((origin) => {
            if (typeof origin !== 'string') return true;
            try {
              const url = new URL(origin);
              return (
                url.protocol !== 'https:' ||
                url.origin !== origin ||
                origin.includes('*') ||
                url.pathname !== '/' ||
                url.search !== '' ||
                url.hash !== '' ||
                url.username !== '' ||
                url.password !== ''
              );
            } catch {
              return true;
            }
          }))
      )
        throw new Error('PRODUCT_CSP_INVALID');
    }
  }
  return definition;
}
export function productContentSecurityPolicy(rootDir: string) {
  return loadProductDefinition(rootDir)?.contentSecurityPolicy ?? {};
}
function validateProduct(
  value: Config['product'],
  definition: ProductDefinition,
): NonNullable<Config['product']> {
  const product = value ?? {
    configVersion: definition.configVersion,
    public: {},
    server: {},
    secrets: {},
  };
  if (product.configVersion !== definition.configVersion)
    throw new Error('PRODUCT_CONFIG_INCOMPATIBLE');
  for (const [field, schema] of [
    ['public', definition.publicSchema],
    ['server', definition.serverSchema],
  ] as const) {
    const result = schema.safeParse(product[field]);
    if (!result.success)
      throw new Error(
        'Configuración inválida: product.' +
          field +
          ': ' +
          result.error.issues.map((issue) => issue.path.join('.') + ': ' + issue.code).join('; '),
      );
    product[field] = result.data;
  }
  if (
    collectSecretReferences(product.public).length ||
    collectSecretReferences(product.server).length
  )
    throw new Error('PRODUCT_SECRET_REFERENCE_INVALID');
  if (
    Object.keys(product.secrets).some((alias) => !definition.secretAliases.includes(alias)) ||
    definition.secretAliases.some((alias) => !Object.hasOwn(product.secrets, alias))
  )
    throw new Error('PRODUCT_SECRET_ALIAS_INVALID');
  for (const ref of Object.values(product.secrets))
    if (!/^\$\{secret\.[a-zA-Z0-9_.-]+\}$/.test(ref))
      throw new Error('PRODUCT_SECRET_REFERENCE_INVALID');
  return product;
}
