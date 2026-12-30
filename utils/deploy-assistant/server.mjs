import { createServer } from 'node:http';
import { readFile, lstat } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import {
  randomBytes,
  timingSafeEqual,
  randomUUID,
  randomInt,
  scrypt as deriveKey,
} from 'node:crypto';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { posix } from 'node:path';
import {
  createGitManager,
  validateProfile,
  sftpProfileChanges,
  profileIdentity,
} from './deployment-runtime.mjs';
import { createLocalController, LocalError } from './local-runtime.mjs';
import { createDinahostingController } from './dinahosting-runtime.mjs';
import { createLocalSecretStore } from './local-secrets.mjs';
import { createRuntimeConfiguration } from './runtime-configuration.mjs';
import { parseSftpUri } from './sftp-uri.mjs';
import {
  runtimeSnapshot,
  collectSecretReferences,
  loadEnabledDestinations,
} from './configuration-library.mjs';
import { checkAwsPipeline } from './aws-pipeline.mjs';
import { stringify } from 'yaml';
import { bundleConfigurationPreview } from './browser-assets.mjs';
import { generationPaths } from './local-runtime-generation.mjs';
import { digest } from './yaml-files.mjs';
import { dirtyGitWarning } from './git-clean-check.mjs';
import { checkAwsPrerequisite } from './aws-preflight.mjs';
import { createAwsPlatformController } from './aws-platform.mjs';
import {
  createVaultSession,
  DEFAULT_VAULT_TTL_MS,
  vaultCookieHeader,
  clearVaultCookieHeader,
} from './vault-session.mjs';
import { SecretVault } from './vault-model.mjs';
import { obsoleteRuntimeKeyNames } from './runtime-key-cleanup.mjs';
import { probeFingerprint } from './sftp-runtime.mjs';

const scrypt = promisify(deriveKey);
const newSubsetVault = () =>
  new SecretVault(
    async (password, salt, N, r, p, length) =>
      new Uint8Array(await scrypt(password, salt, length, { N, r, p })),
  );

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.ts', 'text/javascript; charset=utf-8']],
  ['/local.js', ['local.ts', 'text/javascript; charset=utf-8']],
  ['/plan-runner.js', ['plan-runner.ts', 'text/javascript; charset=utf-8']],
  ['/dinahosting.js', ['dinahosting.ts', 'text/javascript; charset=utf-8']],
  ['/terminal.js', ['terminal.ts', 'text/javascript; charset=utf-8']],
  ['/vault.js', ['vault.ts', 'text/javascript; charset=utf-8']],
  ['/secret-source.js', ['secret-source.ts', 'text/javascript; charset=utf-8']],
  ['/runtime-export.js', ['runtime-export.ts', 'text/javascript; charset=utf-8']],
  ['/runtime-key-cleanup.mjs', ['runtime-key-cleanup.mjs', 'text/javascript; charset=utf-8']],
  ['/vault-model.mjs', ['vault-model.mjs', 'text/javascript; charset=utf-8']],
  ['/deployment.js', ['deployment.ts', 'text/javascript; charset=utf-8']],
  ['/sftp-uri.mjs', ['sftp-uri.mjs', 'text/javascript; charset=utf-8']],
  ['/configuration.js', ['configuration.ts', 'text/javascript; charset=utf-8']],
  ['/configuration-preview.js', ['configuration-preview.ts', 'text/javascript; charset=utf-8']],
  ['/vendor/scrypt.js', ['node_modules/scrypt-js/scrypt.js', 'text/javascript; charset=utf-8']],
  [
    '/vendor/xterm.js',
    ['node_modules/@xterm/xterm/lib/xterm.js', 'text/javascript; charset=utf-8'],
  ],
  ['/vendor/xterm.css', ['node_modules/@xterm/xterm/css/xterm.css', 'text/css; charset=utf-8']],
  [
    '/vendor/addon-fit.js',
    ['node_modules/@xterm/addon-fit/lib/addon-fit.js', 'text/javascript; charset=utf-8'],
  ],
]);
const equals = (a, b) => {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
async function readBody(request, limit = 4096) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new LocalError('Solicitud demasiado grande.', 413);
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)),
    );
  } catch {
    throw new LocalError('JSON inválido.', 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new LocalError('Objeto JSON requerido.', 400);
  return body;
}
function fields(body, allowed) {
  if (
    Object.keys(body).some((key) => !allowed.includes(key)) ||
    Object.values(body).some((value) => typeof value !== 'string')
  )
    throw new LocalError('Solicitud inválida.', 400);
}
function checkRuntimeReferences(value, path = '') {
  if (typeof value === 'string') {
    if (value.replace(/\$\{secret\.[a-zA-Z0-9_.-]+\}/g, '').includes('${'))
      throw new LocalError(
        `Referencia sin resolver o incompleta en ${path}. Revisa la configuración antes de generar el runtime.`,
        409,
      );
  } else if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value))
      checkRuntimeReferences(entry, path ? `${path}.${key}` : key);
  }
}
export function createAssistantServer(options = {}) {
  const root = options.root || resolve(import.meta.dirname, '../..');
  const probeSftpFingerprint = options.probeFingerprint || probeFingerprint;
  const createMysqlConnection =
    options.createMysqlConnection ||
    (async (config) => {
      const { createConnection } = await import('mariadb');
      return createConnection(config);
    });
  const enabledDestinations = () => loadEnabledDestinations({ rootDir: root, env: {} });
  const requireDestination = (destination) => {
    if (!['local', 'dinahosting', 'aws'].includes(destination))
      throw new LocalError('Destino no disponible.', 400);
    if (!enabledDestinations().includes(destination))
      throw Object.assign(new LocalError(`Destino deshabilitado: ${destination}.`), {
        code: 'DESTINATION_DISABLED',
      });
  };
  let awsReview, platform;
  const awsReviews = new Map();
  const awsGitConsents = new Map();
  const awsGitApproval = (state, body = {}) => ({
    confirmation: body.confirmation,
    review: body.review,
    skipRemote: body.skip === 'true',
    consent: () => awsGitConsents.get(state.context),
    onConsent: (value) => {
      awsGitConsents.clear();
      if (value) awsGitConsents.set(state.context, value);
    },
  });
  const controller =
    options.controller ||
    createLocalController({
      root,
      ...options,
      requireRuntimeGeneration: true,
      verifyRuntime: async (generation) => {
        const masterFile = resolve(root, '.local/local/secrets.enc.json');
        const master = await lstat(masterFile).catch(() => null);
        if (!master?.isFile() || master.isSymbolicLink())
          throw new LocalError(
            `El almacén unificado no está disponible: ${masterFile}. Crea y desbloquea el fichero desde Secretos y genera el runtime de nuevo.`,
          );
        const state = await git.state();
        const effective = await runtimeConfiguration.effective('local', state);
        if (
          !effective.valid ||
          generation.environment !== state.environment ||
          generation.signature !== digest(runtimeSignature(effective.config, 'local', state))
        )
          throw new LocalError(
            'La configuración o el contexto cambió. Genera el runtime local de nuevo.',
          );
      },
    });
  const csrf = randomBytes(32).toString('base64url');
  const secretStore =
    options.secretStore ||
    createLocalSecretStore({ resolveFile: () => resolve(root, '.local/local/secrets.enc.json') });
  const remote =
    options.remoteController ||
    createDinahostingController({
      root,
      branchManaged: true,
      onRemoval: () => {
        stagedRuntime = undefined;
      },
      verifyRuntime: async (generation) => {
        const state = await git.state();
        const effective = await runtimeConfiguration.effective('dinahosting', state);
        if (
          !stagedRuntime ||
          stagedRuntime.generation !== generation ||
          !effective.valid ||
          stagedRuntime.signature !== runtimeSignature(effective.config, 'dinahosting', state)
        )
          throw new LocalError(
            'La configuración o el acceso cambió. Genera el runtime de nuevo.',
            409,
          );
      },
      configReader: async () => {
        const state = await git.state();
        const effective = await runtimeConfiguration.effective('dinahosting', state);
        if (!effective.valid)
          throw new LocalError('Valida las capas del runtime antes de continuar.');
        const c = effective.config;
        return {
          project: c.project.name,
          environment: c.deployment.environment,
          providers: Object.fromEntries(
            Object.entries(c.services).map(([name, value]) => [name, value.provider]),
          ),
          requiredSecrets: collectSecretReferences(snapshotFor(c).configuration),
        };
      },
      guard: (step) => {
        if (awsReview || platform?.activity().busy)
          throw new LocalError('Espera a que termine la operación AWS.');
        const state = controller.activity?.();
        if (state?.busy || (state?.running && ['dependencies', 'build'].includes(step)))
          throw new LocalError(
            'Detén la aplicación local y espera a que terminen sus operaciones antes de operar en Dinahosting.',
          );
      },
    });
  const localGuard = () => {
    if (awsReview || platform?.activity().busy)
      throw new LocalError('Espera a que termine la operación AWS.');
    if (remote.activity().busy)
      throw new LocalError('Espera a que termine la operación Dinahosting.');
  };
  const deploymentStore = options.deploymentStore || secretStore;
  const vaultSession =
    options.vaultSession ||
    createVaultSession({
      store: deploymentStore,
      ttlMs: options.vaultTtlMs ?? DEFAULT_VAULT_TTL_MS,
      now: options.now,
    });
  const git =
    options.gitManager ||
    createGitManager({
      root,
      env: options.env,
      guard: () => {
        if (
          controller.activity?.().busy ||
          awsReview ||
          platform?.activity().busy ||
          controller.activity?.().running ||
          remote.activity().busy ||
          runtimeConfiguration.activity().busy
        )
          throw new LocalError(
            'Detén la aplicación local y espera a que terminen las operaciones antes de cambiar de rama.',
          );
      },
    });
  const runtimeConfiguration = createRuntimeConfiguration({
    root,
    remote,
    previewDeploymentId: async (destination, state, config) => {
      if (destination === 'dinahosting')
        return stagedRuntime?.signature === runtimeSignature(config, destination, state)
          ? stagedRuntime.generation
          : undefined;
      if (destination !== 'local') return undefined;
      return controller.previewDeploymentId?.(
        state.environment,
        digest(runtimeSignature(config, destination, state)),
      );
    },
    guard: () => {
      localGuard();
      if (controller.activity?.().busy || controller.activity?.().running)
        throw new LocalError(
          'Detén la aplicación local y espera a que terminen las operaciones antes de guardar YAML.',
        );
    },
  });
  platform = createAwsPlatformController({
    root,
    env: options.env,
    execute: options.awsExecute,
    effective: runtimeConfiguration.effective,
    profile: (state) => runtimeConfiguration.profile('aws', state.environment),
    getReview: (id) => awsReviews.get(id),
    guard: (context) => git.check(context),
    check: (step, state) =>
      checkAwsPrerequisite({
        root,
        state,
        step,
        effective: runtimeConfiguration.effective,
        profile: () => runtimeConfiguration.profile('aws', state.environment),
        env: options.env,
        execute: options.awsExecute,
        gitApproval: awsGitApproval(state),
      }),
  });
  let stagedRuntime;
  const snapshotFor = (config) => runtimeSnapshot(config);
  const runtimeSignature = (config, destination, state) =>
    stringify({
      context: state.context,
      configuration: snapshotFor(config),
      deployment: config.deployment || null,
      ...(config.infrastructure ? { infrastructure: config.infrastructure } : {}),
      profile: profileIdentity(runtimeConfiguration.profile(destination, state.environment)),
    });
  const publicProfileKeys = (destination) => [
    'config.privatefile',
    ...(destination === 'aws'
      ? [
          'config.resourcesfile',
          'credentials.profile',
          'credentials.rolearn',
          'credentials.sessionname',
        ]
      : []),
  ];
  function publicProfile(destination, environment) {
    if (!environment) return {};
    const keys = publicProfileKeys(destination);
    const saved = {};
    if (vaultSession.quickState().unlocked) {
      try {
        const stored = vaultSession.getPrefixed(`deployment.${destination}.${environment}.`);
        for (const key of keys) if (stored[key]) saved[key] = stored[key];
      } catch {
        // Vault may have just expired.
      }
    }
    const active = runtimeConfiguration.profile(destination, environment);
    for (const key of keys) if (active[key]) saved[key] = active[key];
    return saved;
  }
  function publicProfiles(environment) {
    return {
      local: publicProfile('local', environment),
      dinahosting: publicProfile('dinahosting', environment),
      aws: publicProfile('aws', environment),
    };
  }
  async function applyDestinationProfile(destination, state, { renew = false, overrides } = {}) {
    requireDestination(destination);
    if (!state.environment)
      throw new LocalError('Selecciona una rama válida antes de aplicar el destino.', 409);
    const keys = publicProfileKeys(destination);
    const previous = runtimeConfiguration.profile(destination, state.environment);
    const base = {};
    if (vaultSession.quickState().unlocked) {
      const stored = vaultSession.getPrefixed(`deployment.${destination}.${state.environment}.`);
      for (const key of keys) if (stored[key]) base[key] = stored[key];
    } else if (!overrides) {
      vaultSession.requireUnlocked();
    }
    const next = { ...base };
    if (overrides) {
      for (const key of keys) {
        if (!Object.hasOwn(overrides, key)) continue;
        if (overrides[key]) next[key] = overrides[key];
        else delete next[key];
      }
    }
    const validated = validateProfile({ destination, ...next });
    if (destination === 'dinahosting') {
      vaultSession.requireUnlocked();
      if (!renew) runtimeConfiguration.setProfile(destination, state.environment, validated);
      try {
        const effective = await runtimeConfiguration.publicEffective('dinahosting', state);
        const infrastructure = effective.config?.infrastructure;
        if (effective.valid && infrastructure?.provider === 'sftp_copy') {
          const resolved = vaultSession.resolveValue(infrastructure.sftp);
          if (resolved.missing.length) {
            const fingerprint = infrastructure.sftp?.fingerprint;
            const fingerprintSecret =
              typeof fingerprint === 'string'
                ? /^\$\{secret\.([^}]+)\}$/.exec(fingerprint)?.[1]
                : undefined;
            const message =
              fingerprintSecret && resolved.missing.includes(fingerprintSecret)
                ? `Falta «${fingerprintSecret}» en Secretos. En Configuración consulta la huella SFTP, contrástala con tu proveedor, guárdala con ese nombre en el almacén unificado y vuelve a aplicar el acceso.`
                : `Faltan en Secretos estas entradas del acceso SFTP: ${resolved.missing.map((name) => `«${name}»`).join(', ')}. Desbloquea el almacén unificado, créalas o corrígelas y vuelve a aplicar el acceso.`;
            throw Object.assign(new LocalError(message, 409), {
              code: 'MISSING_SECRETS',
              missing: resolved.missing,
            });
          }
          const connection = resolved.value;
          let url;
          try {
            url = new URL(connection.url);
          } catch {
            throw new LocalError('infrastructure.sftp.url: la URL SFTP no es válida.', 400);
          }
          if (connection.password !== undefined)
            url.password = encodeURIComponent(connection.password);
          validated['sftp.uri'] = url.toString();
          validated['sftp.fingerprint'] = connection.fingerprint || '';
        }
        const finalProfile = validateProfile({ destination, ...validated });
        if (renew) {
          const restoring = !previous['sftp.uri'];
          const changes = sftpProfileChanges(previous, finalProfile).filter(
            (key) => !restoring || !['sftp.uri', 'sftp.fingerprint'].includes(key),
          );
          if (!finalProfile['sftp.uri'] || changes.length)
            throw new LocalError(
              `Cambió el acceso SFTP${changes.length ? ` (${changes.join(', ')})` : ''}. Pulsa «Aplicar acceso SFTP» y revisa el plan de nuevo.`,
              409,
            );
          remote.renewAccess({
            ...parseSftpUri(finalProfile['sftp.uri']),
            environment: state.environment,
            fingerprint: finalProfile['sftp.fingerprint'] || '',
          });
          if (restoring)
            runtimeConfiguration.setProfile(destination, state.environment, finalProfile);
          return {
            ok: true,
            configured: true,
            profile: publicProfile(destination, state.environment),
          };
        }
        runtimeConfiguration.setProfile(destination, state.environment, finalProfile);
        if (!finalProfile['sftp.uri']) {
          remote.forget(state.environment);
          return {
            ok: true,
            configured: false,
            profile: publicProfile(destination, state.environment),
          };
        }
        const connection = parseSftpUri(finalProfile['sftp.uri']);
        const privateDir = posix.join(
          connection.remoteDir,
          '.local',
          state.environment,
          'dinahosting',
        );
        remote.configure({
          id: state.environment,
          name: `Dinahosting · ${state.environment}`,
          branch: state.branch,
          environment: state.environment,
          host: connection.host,
          port: connection.port,
          remoteDir: connection.remoteDir,
          url: effective.valid
            ? effective.config.app.publicUrl
            : 'https://configuration-pending.example.invalid',
          fingerprint: finalProfile['sftp.fingerprint'] || '',
          username: connection.username,
          password: connection.password,
          secretFile:
            effective.valid && effective.config.services.secrets.provider === 'file'
              ? posix.resolve(
                  connection.remoteDir,
                  runtimeSnapshot(effective.config).configuration.services.secrets.file,
                )
              : posix.join(privateDir, 'secrets.enc.json'),
          configurationReady: effective.valid && !finalProfile['config.privatefile'],
          fileSecrets: !effective.valid || effective.config.services.secrets.provider === 'file',
        });
        return {
          ok: true,
          configured: true,
          profile: publicProfile(destination, state.environment),
        };
      } catch (cause) {
        runtimeConfiguration.setProfile(destination, state.environment, previous);
        throw cause;
      }
    }
    if (renew) throw new LocalError('Renovación no disponible.', 400);
    runtimeConfiguration.setProfile(destination, state.environment, validated);
    try {
      if (destination === 'local') {
        localGuard();
        controller.configure(state.environment, validated);
      } else if (destination !== 'aws') {
        throw new LocalError('Destino no disponible.', 400);
      }
      return { ok: true, configured: true, profile: publicProfile(destination, state.environment) };
    } catch (cause) {
      runtimeConfiguration.setProfile(destination, state.environment, previous);
      throw cause;
    }
  }
  async function prepareRuntimeGeneration(destination, state) {
    vaultSession.requireSaved();
    let connection;
    if (destination === 'dinahosting') {
      try {
        connection = parseSftpUri(
          runtimeConfiguration.profile(destination, state.environment)['sftp.uri'],
        );
      } catch {
        throw Object.assign(
          new LocalError(
            'El acceso SFTP de este entorno no está aplicado en esta sesión. Pulsa «Aplicar acceso SFTP» antes de generar el runtime Dinahosting.',
            409,
          ),
          { code: 'SFTP_ACCESS_NOT_APPLIED' },
        );
      }
    }
    if (destination === 'local') {
      localGuard();
      if (controller.activity?.().busy || controller.activity?.().running)
        throw new LocalError(
          'Detén la aplicación y espera a que termine la operación antes de generar el runtime.',
        );
    }
    const effective = await runtimeConfiguration.effective(destination, state);
    if (!effective.valid) throw new LocalError(effective.errors.join(' '), 409);
    if (
      !['local', 'dinahosting'].includes(destination) ||
      effective.config.services.secrets.provider !== 'file'
    )
      throw new LocalError(
        'La generación del runtime requiere Local o Dinahosting con provider: file.',
        400,
      );
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const generation =
      destination === 'dinahosting'
        ? Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('')
        : randomUUID();
    const generated = await runtimeConfiguration.effective(destination, state, {
      deploymentId: generation,
    });
    if (!generated.valid) throw new LocalError(generated.errors.join(' '), 409);
    const snapshot = snapshotFor(generated.config);
    checkRuntimeReferences(snapshot);
    const paths =
      destination === 'local'
        ? generationPaths(root, state.environment, generation)
        : (() => {
            const directory = posix.join(connection.remoteDir, '.local', 'runtime', generation);
            return {
              runtimeFile: posix.join(directory, 'runtime.yaml'),
              secretFile: posix.join(directory, 'secrets.enc.json'),
            };
          })();
    snapshot.configuration.services.secrets.file =
      destination === 'local'
        ? paths.secretFile
        : posix.relative(connection.remoteDir, paths.secretFile);
    const names = collectSecretReferences(snapshot.configuration);
    const values = new Map();
    const missing = [];
    for (const name of names) {
      if (!vaultSession.hasValue(name)) {
        missing.push(name);
        continue;
      }
      const value = vaultSession.getValue(name);
      if (typeof value !== 'string' || !value.length) missing.push(name);
      else values.set(name, value);
    }
    if (missing.length)
      throw Object.assign(
        new LocalError(
          `No se puede generar el runtime. Faltan secretos o no tienen valor: ${missing.join(', ')}. Añádelos y guarda el almacén unificado.`,
          409,
        ),
        { code: 'MISSING_SECRETS', missing },
      );
    const template = {
      generation,
      context: state.context,
      environment: state.environment,
      destination,
      yaml: stringify(snapshot),
      names,
      runtimeFile: paths.runtimeFile,
      ...(destination === 'dinahosting'
        ? {
            serverRuntimeFile: posix.join(
              generated.config.app.homeDir,
              '.local',
              'runtime',
              generation,
              'runtime.yaml',
            ),
          }
        : {}),
      secretFile: paths.secretFile,
      keyEnv: snapshot.configuration.services.secrets.keyEnv,
    };
    const signature = runtimeSignature(effective.config, destination, state);
    const password = randomBytes(32).toString('hex');
    const passwordName = `launcher.runtime.${destination}.${state.environment}.${generation}.password`;
    const subset = newSubsetVault();
    try {
      await subset.create(password);
      for (const [key, value] of values) subset.put(key, value);
      const exported = await subset.exportEncrypted();
      // Durable recovery key in the master vault precedes runtime staging.
      await vaultSession.putAndSave({ [passwordName]: password });
      await git.check(state.context);
      const rechecked = await runtimeConfiguration.effective(destination, state);
      if (!rechecked.valid || runtimeSignature(rechecked.config, destination, state) !== signature)
        throw new LocalError('La configuración cambió. Genera el runtime de nuevo.', 409);
      if (destination === 'local') {
        localGuard();
        await controller.stageRuntime(template, exported.encoded, signature, password);
      } else {
        remote.stageRuntime({ ...template, encoded: exported.encoded });
        stagedRuntime = { generation, signature };
      }
      return {
        generation,
        runtimeFile:
          destination === 'dinahosting' ? template.serverRuntimeFile : template.runtimeFile,
        keyEnv: template.keyEnv,
        count: names.length,
        passwordName,
      };
    } finally {
      subset.lock();
    }
  }
  async function activateLocalRuntimeGeneration(state, reference) {
    vaultSession.requireUnlocked();
    const snapshot = await controller.snapshot();
    const generation = snapshot.runtimeGeneration;
    if (!generation) throw new LocalError('Genera primero el runtime local.', 409);
    if (reference && reference !== generation.generation)
      throw new LocalError(
        'La generación seleccionada no coincide con el runtime local actual.',
        409,
      );
    const password = vaultSession.getValue(generation.passwordName);
    await controller.setRuntimePassword(state.environment, generation.generation, password);
    return { ok: true, generation: generation.generation };
  }
  async function adoptRuntime(destination, state, result) {
    if (!result.valid) {
      if (destination === 'dinahosting') remote.configurationPending?.();
      return;
    }
    const c = result.config;
    const uri = runtimeConfiguration.profile(destination, state.environment)['sftp.uri'];
    if (destination === 'dinahosting' && remote.runtimeConfiguration && uri)
      remote.runtimeConfiguration({
        url: c.app.publicUrl,
        secretFile:
          c.services.secrets.provider === 'file'
            ? posix.resolve(
                parseSftpUri(uri).remoteDir,
                runtimeSnapshot(c).configuration.services.secrets.file,
              )
            : undefined,
        fileSecrets: c.services.secrets.provider === 'file',
      });
  }
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    );
    const json = (status, value, extraHeaders = {}) => {
      response
        .writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
          ...extraHeaders,
        })
        .end(JSON.stringify(value));
    };
    try {
      const host = `127.0.0.1:${server.address().port}`;
      const origin = `http://${host}`;
      if (
        request.headers.host !== host ||
        (request.headers.origin && request.headers.origin !== origin) ||
        request.headers['sec-fetch-site'] === 'cross-site'
      )
        throw new LocalError('Origen no permitido.', 403);
      const path = new URL(request.url, origin).pathname;
      if (path.startsWith('/api/')) {
        if (request.method === 'GET' && path === '/api/deployment/state') {
          const state = await git.state();
          const vault = vaultSession.quickState();
          json(200, {
            ...state,
            csrf,
            root,
            configurationVersion: 8,
            enabledDestinations: enabledDestinations(),
            file: resolve(root, '.local/local/secrets.enc.json'),
            vault: {
              ...vault,
              webAuthorized: vaultSession.isWebAuthorized(request),
            },
            profiles: publicProfiles(state.environment),
          });
          return;
        }
        if (request.method === 'GET' && path === '/api/vault/state') {
          if (!equals(request.headers['x-csrf-token'] || '', csrf))
            throw new LocalError('Solicitud no autorizada.', 403);
          json(200, await vaultSession.status(request));
          return;
        }
        if (request.method === 'GET' && path === '/api/dinahosting/secrets') {
          if (!equals(request.headers['x-csrf-token'] || '', csrf))
            throw new LocalError('Solicitud no autorizada.', 403);
          requireDestination('dinahosting');
          const query = new URL(request.url, origin).searchParams;
          if (
            [...query.keys()].some((key) => key !== 'target') ||
            query.getAll('target').length !== 1
          )
            throw new LocalError('Solicitud inválida.', 400);
          json(200, await remote.secrets({ target: query.get('target') }));
          return;
        }
        if (request.method === 'GET' && path === '/api/local/state') {
          json(200, {
            ...(await controller.snapshot()),
            csrf,
            enabled: enabledDestinations().includes('local'),
            vault: vaultSession.quickState(),
          });
          return;
        }
        if (request.method === 'GET' && path === '/api/dinahosting/state') {
          json(200, {
            ...(await remote.snapshot()),
            csrf,
            enabled: enabledDestinations().includes('dinahosting'),
            vault: vaultSession.quickState(),
          });
          return;
        }
        if (request.method === 'GET' && path === '/api/aws/state') {
          if (!equals(request.headers['x-csrf-token'] || '', csrf))
            throw new LocalError('Solicitud no autorizada.', 403);
          const state = await git.state();
          const enabled = enabledDestinations().includes('aws');
          const job =
            enabled && state.environment ? await platform.snapshot(state).catch(() => null) : null;
          json(200, {
            ...state,
            csrf,
            enabled,
            profile: publicProfile('aws', state.environment),
            vault: vaultSession.quickState(),
            job,
          });
          return;
        }
        if (request.method === 'GET' && path === '/api/aws/platform/state') {
          if (!equals(request.headers['x-csrf-token'] || '', csrf))
            throw new LocalError('Solicitud no autorizada.', 403);
          requireDestination('aws');
          const query = new URL(request.url, origin).searchParams;
          if (
            [...query.keys()].some((key) => key !== 'context') ||
            query.getAll('context').length !== 1
          )
            throw new LocalError('Solicitud inválida.', 400);
          const state = await git.check(query.get('context'));
          json(200, {
            job: await platform.snapshot(state),
            context: state.context,
            environment: state.environment,
          });
          return;
        }
        if (request.method !== 'POST') throw new LocalError('Ruta no encontrada.', 404);
        if (
          request.headers.origin !== origin ||
          !equals(request.headers['x-csrf-token'] || '', csrf)
        )
          throw new LocalError('Solicitud no autorizada.', 403);
        if (!request.headers['content-type']?.startsWith('application/json'))
          throw new LocalError('Se requiere application/json.', 415);
        const body = await readBody(
          request,
          ['/api/dinahosting/secrets', '/api/vault/entries'].includes(path)
            ? 150 * 1024
            : path.startsWith('/api/configuration/')
              ? 900 * 1024
              : path === '/api/deployment/profile'
                ? 24 * 1024
                : 4096,
        );
        // Stopping the owned local process is still available after disabling its destination.
        const destinationRoute = path.match(/^\/api\/(local|dinahosting|aws)\//)?.[1];
        if (destinationRoute && !(path === '/api/local/control' && body.action === 'stop'))
          requireDestination(destinationRoute);
        if (path.startsWith('/api/vault/')) {
          if (path === '/api/vault/unlock') {
            fields(body, ['password']);
            const { state, webSessionId } = await vaultSession.unlock(body.password);
            json(200, state, { 'Set-Cookie': vaultCookieHeader(webSessionId) });
            return;
          }
          if (path === '/api/vault/create') {
            fields(body, ['password']);
            const { state, webSessionId } = await vaultSession.create(body.password);
            json(200, state, { 'Set-Cookie': vaultCookieHeader(webSessionId) });
            return;
          }
          if (path === '/api/vault/lock') {
            fields(body, []);
            json(200, await vaultSession.lock(), { 'Set-Cookie': clearVaultCookieHeader() });
            return;
          }
          if (path === '/api/vault/reload') {
            fields(body, []);
            json(200, await vaultSession.reload(), { 'Set-Cookie': clearVaultCookieHeader() });
            return;
          }
          if (path === '/api/vault/save') {
            fields(body, []);
            json(200, await vaultSession.save(request));
            return;
          }
          if (path === '/api/vault/discard') {
            fields(body, []);
            json(200, await vaultSession.discard(request));
            return;
          }
          if (path === '/api/vault/reveal') {
            fields(body, ['name']);
            json(200, await vaultSession.reveal(request, body.name));
            return;
          }
          if (path === '/api/vault/rekey') {
            fields(body, ['password', 'persist']);
            json(200, await vaultSession.rekey(request, body.password, body.persist === 'true'));
            return;
          }
          if (path === '/api/vault/export') {
            fields(body, []);
            json(200, await vaultSession.exportEncrypted(request));
            return;
          }
          if (path === '/api/vault/entries') {
            const { names, ...rest } = body;
            fields(rest, [
              'action',
              'name',
              'newName',
              'value',
              'previous',
              'overwrite',
              'persist',
            ]);
            if (
              names !== undefined &&
              (!Array.isArray(names) || names.some((n) => typeof n !== 'string'))
            )
              throw new LocalError('Lista de nombres inválida.', 400);
            json(200, await vaultSession.mutate(request, body));
            return;
          }
          throw new LocalError('Ruta no encontrada.', 404);
        }
        git.idle();
        if (path === '/api/aws/platform') {
          fields(body, ['context', 'review', 'confirmation']);
          const state = await git.check(body.context);
          if (
            awsReview ||
            runtimeConfiguration.activity().busy ||
            controller.activity?.().busy ||
            controller.activity?.().running ||
            remote.activity().busy
          )
            throw new LocalError(
              'Detén la aplicación local y espera a que terminen las operaciones antes de desplegar AWS.',
            );
          let job;
          try {
            job = await platform.launch({
              state,
              review: body.review,
              confirmation: body.confirmation,
            });
          } catch (error) {
            if (error instanceof LocalError) error.operationStarted = false;
            throw error;
          }
          json(202, { job, context: state.context, environment: state.environment });
          return;
        }
        if (awsReview || platform.activity().busy)
          throw new LocalError('Espera a que termine la operación AWS.');
        if (runtimeConfiguration.activity().busy)
          throw new LocalError('Espera a que termine el guardado de configuración.');
        if (path === '/api/aws/pipeline') {
          fields(body, ['context', 'step', 'operation', 'execution']);
          const valid =
            body.operation === undefined || (body.step === 'publish' && body.operation === 'retry');
          if (!valid) throw new LocalError('Operación de pipeline inválida.', 400);
          const state = await git.check(body.context);
          if (awsReview || platform.activity().busy || runtimeConfiguration.activity().busy)
            throw new LocalError(
              'Espera a que termine la operación AWS o el guardado de configuración.',
            );
          const owner = new AbortController();
          awsReview = owner;
          try {
            const result = await checkAwsPipeline({
              root,
              state,
              body,
              effective: runtimeConfiguration.effective,
              profile: () => runtimeConfiguration.profile('aws', state.environment),
              env: options.env,
              execute: options.awsExecute,
              secretsClient: options.awsSecretsClient,
              checkPublic: options.awsSmoke,
              gitApproval: awsGitApproval(state),
              resolveRuntimeSecrets: async (names) => {
                if (!names.length) return Object.create(null);
                vaultSession.requireSaved();
                const available = new Set(vaultSession.getNames());
                const missing = names.filter((name) => !available.has(name));
                if (missing.length)
                  throw Object.assign(
                    new LocalError(
                      `Completa las entradas del almacén unificado: ${missing.join(', ')}. Usa «-» cuando el valor ya esté en AWS.`,
                      409,
                    ),
                    { code: 'MISSING_SECRETS', missing },
                  );
                const values = Object.create(null);
                for (const name of names) values[name] = vaultSession.getValue(name);
                return values;
              },
              guard: () => {
                if (owner.signal.aborted)
                  throw new LocalError('La comprobación de CodePipeline se ha cancelado.');
                return git.check(body.context);
              },
            });
            json(200, { ...result, context: state.context, environment: state.environment });
          } finally {
            awsReview = undefined;
          }
          return;
        }
        if (path === '/api/aws/check') {
          fields(body, ['context', 'step', 'confirmation', 'review', 'skip']);
          if (
            (body.step !== 'repository' &&
              ['confirmation', 'review', 'skip'].some((key) => body[key] !== undefined)) ||
            (body.confirmation !== undefined && body.confirmation !== 'confirmed') ||
            (body.review !== undefined && !/^[a-f0-9]{64}$/.test(body.review)) ||
            (body.skip !== undefined && body.skip !== 'true')
          )
            throw new LocalError('Confirmación Git inválida.', 400);
          const state = await git.check(body.context);
          const review = body.step === 'review';
          if (awsReview) throw new LocalError('Espera a que termine la revisión AWS.');
          if (
            review &&
            (controller.activity?.().busy ||
              controller.activity?.().running ||
              remote.activity().busy)
          )
            throw new LocalError(
              'Detén la aplicación local y espera a que terminen las operaciones antes de revisar AWS.',
            );
          if (review) {
            awsReviews.clear();
            awsReview = new AbortController();
          }
          let result;
          try {
            result = await checkAwsPrerequisite({
              root,
              state,
              step: body.step,
              effective: runtimeConfiguration.effective,
              profile: () => runtimeConfiguration.profile('aws', state.environment),
              env: options.env,
              execute: options.awsExecute,
              guard: () => git.check(body.context),
              signal: awsReview?.signal,
              gitApproval: awsGitApproval(state, body),
            });
            await git.check(body.context);
            if (result.record) {
              awsReviews.set(result.record.id, result.record);
              delete result.record;
            }
          } finally {
            if (review) awsReview = undefined;
          }
          json(200, { ...result, context: state.context, environment: state.environment });
          return;
        }
        if (path === '/api/deployment/git-check') {
          fields(body, ['context', 'confirmation']);
          if (body.confirmation !== undefined && body.confirmation !== 'confirmed')
            throw new LocalError('Confirmación inválida.', 400);
          const state = await git.check(body.context);
          if (state.dirty && body.confirmation !== 'confirmed')
            throw new LocalError(dirtyGitWarning);
          json(200, { ok: true, dirty: state.dirty, context: state.context });
          return;
        }
        if (path.startsWith('/api/configuration/')) {
          fields(body, [
            'destination',
            'context',
            'environment',
            'reference',
            'drafts',
            'versions',
            'id',
            'content',
            'version',
            'includeMount',
            'resolveSecrets',
          ]);
          const state = await git.check(body.context);
          if (!['local', 'dinahosting', 'aws'].includes(body.destination))
            throw new LocalError('Destino no disponible.', 400);
          if (path !== '/api/configuration/secrets' || body.destination !== 'local')
            requireDestination(body.destination);
          let result;
          if (path === '/api/configuration/runtime-prepare') {
            result = await prepareRuntimeGeneration(body.destination, state);
          } else if (path === '/api/configuration/runtime-activate') {
            if (body.destination !== 'local') throw new LocalError('Destino no disponible.', 400);
            result = await activateLocalRuntimeGeneration(state, body.reference);
          } else if (path === '/api/configuration/connection') {
            const effective = await runtimeConfiguration.publicEffective(body.destination, state);
            if (!effective.valid) throw new LocalError(effective.errors.join(' '), 409);
            result = { connection: effective.config?.infrastructure || null };
          } else if (path === '/api/configuration/probe-sftp') {
            if (body.destination !== 'dinahosting')
              throw new LocalError('La prueba SFTP está disponible en Dinahosting.', 400);
            const effective = await runtimeConfiguration.publicEffective('dinahosting', state);
            const infrastructure = effective.config?.infrastructure;
            if (!effective.valid || infrastructure?.provider !== 'sftp_copy')
              throw new LocalError(
                'Configura infrastructure.sftp en las capas de Dinahosting antes de consultar la huella.',
                409,
              );
            let endpoint;
            try {
              endpoint = new URL(infrastructure.sftp.url);
              const port = endpoint.port ? Number(endpoint.port) : 22;
              if (
                endpoint.protocol !== 'sftp:' ||
                !endpoint.hostname ||
                !Number.isInteger(port) ||
                port < 1 ||
                port > 65535
              )
                throw new Error();
            } catch {
              throw new LocalError(
                'La URL infrastructure.sftp.url no es válida para consultar la huella.',
                400,
              );
            }
            const fingerprint = await probeSftpFingerprint({
              host: endpoint.hostname.replace(/^\[|\]$/g, ''),
              port: endpoint.port || '22',
            });
            result = { fingerprint };
          } else if (path === '/api/configuration/probe-mysql') {
            if (!['local', 'dinahosting'].includes(body.destination))
              throw new LocalError('Solicitud de prueba MySQL inválida.', 400);
            vaultSession.requireUnlocked();
            const effective = body.drafts
              ? await runtimeConfiguration.preview(body.destination, state, body)
              : await runtimeConfiguration.effective(body.destination, state);
            const configured = effective.config?.services?.database;
            if (!effective.valid || configured?.provider !== 'mysql')
              throw new LocalError(
                'La configuración efectiva no usa MySQL o contiene errores.',
                409,
              );
            const resolvedConnection = vaultSession.resolveValue(configured.connectionSecret);
            const resolvedDatabase = vaultSession.resolveValue(configured.database);
            const missing = Array.from(
              new Set([...resolvedConnection.missing, ...resolvedDatabase.missing]),
            );
            if (missing.length)
              throw Object.assign(
                new LocalError(
                  `Faltan secretos en el almacén unificado para probar MySQL: ${missing.join(', ')}.`,
                  409,
                ),
                { code: 'MISSING_SECRETS', missing },
              );
            const database = String(resolvedDatabase.value || '');
            const connectionUri = String(resolvedConnection.value || '');
            if (!database || database.length > 255 || /\$\{secret\./.test(database))
              throw new LocalError('La referencia de la base MySQL no se resolvió.', 400);
            let uri;
            try {
              uri = new URL(connectionUri);
              if (
                !['mysql:', 'mariadb:'].includes(uri.protocol) ||
                !uri.hostname ||
                !uri.username ||
                uri.hash ||
                (uri.pathname !== '' &&
                  uri.pathname !== '/' &&
                  decodeURIComponent(uri.pathname.slice(1)) !== database) ||
                [...uri.searchParams.keys()].some((key) => key !== 'ssl') ||
                uri.searchParams.getAll('ssl').length > 1 ||
                (uri.searchParams.get('ssl') !== null &&
                  !['true', 'false'].includes(uri.searchParams.get('ssl')))
              )
                throw new Error();
              const port = uri.port ? Number(uri.port) : 3306;
              if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
            } catch {
              throw new LocalError('Referencia de conexión MySQL inválida o no resuelta.', 400);
            }
            let connection;
            try {
              connection = await createMysqlConnection({
                host: uri.hostname.replace(/^\[|\]$/g, ''),
                port: uri.port ? Number(uri.port) : 3306,
                user: decodeURIComponent(uri.username),
                password: decodeURIComponent(uri.password),
                database,
                connectTimeout: 5000,
                socketTimeout: 10000,
                ssl: uri.searchParams.get('ssl') === 'true',
                multipleStatements: false,
              });
              await connection.query('SELECT 1');
              result = { ok: true };
            } catch {
              throw new LocalError(
                'No se pudo conectar a MySQL. Comprueba host, puerto, credenciales, base y TLS.',
                502,
              );
            } finally {
              await connection?.end().catch(() => {});
            }
          } else if (path === '/api/configuration/secrets') {
            if (body.destination === 'local') {
              json(200, {
                provider: 'file',
                environment: state.environment,
                file: resolve(root, '.local/local/secrets.enc.json'),
                configured: true,
                ...(await runtimeConfiguration.secretReferences(state)),
              });
              return;
            }
            const effective = await runtimeConfiguration.effective(body.destination, state);
            await adoptRuntime(body.destination, state, effective);
            if (!effective.valid) throw new LocalError(effective.errors.join(' '), 409);
            const secrets = effective.config.services.secrets;
            result = {
              provider: secrets.provider,
              environment: state.environment,
              ...(secrets.provider === 'file'
                ? {
                    file:
                      body.destination === 'dinahosting'
                        ? secrets.file
                        : resolve(root, secrets.file),
                    configured:
                      body.destination !== 'dinahosting' ||
                      Boolean(
                        runtimeConfiguration.profile('dinahosting', state.environment)['sftp.uri'],
                      ),
                  }
                : { secretId: secrets.secretId }),
            };
          } else if (path === '/api/configuration/load') {
            result = await runtimeConfiguration.load(body.destination, state);
            const effective = await runtimeConfiguration.preview(body.destination, state, {
              ...result,
              drafts: JSON.stringify(
                Object.fromEntries(
                  result.files
                    .filter((file) => file.selected && file.available)
                    .map((file) => [file.id, file.exists ? file.content : '{}\n']),
                ),
              ),
            });
            await adoptRuntime(
              body.destination,
              state,
              body.destination === 'dinahosting' &&
                effective.config?.deployment.id !== '${deployment.id}'
                ? await runtimeConfiguration.effective(body.destination, state)
                : effective,
            );
            delete effective.config;
            delete effective.files;
            result = { ...result, ...effective };
          } else if (path === '/api/configuration/preview') {
            if (body.resolveSecrets === 'true') vaultSession.requireWeb(request);
            result = await runtimeConfiguration.preview(body.destination, state, body);
            if (body.resolveSecrets === 'true' && result.value !== undefined) {
              const resolved = vaultSession.resolveValue(result.value);
              result.resolvedYaml = stringify(resolved.value);
              result.resolvedCount = resolved.resolved;
              result.secretErrors = resolved.missing.map(
                (name) => `Falta la entrada «${name}» en el almacén unificado.`,
              );
            }
            delete result.config;
            delete result.files;
          } else if (path === '/api/configuration/save') {
            result = await runtimeConfiguration.save(body.destination, state, body);
            stagedRuntime = undefined;
            remote.invalidateRuntime?.();
            if (body.destination === 'local')
              controller.configure(
                state.environment,
                runtimeConfiguration.profile('local', state.environment),
              );
            else if (body.destination === 'dinahosting')
              await adoptRuntime(
                body.destination,
                state,
                await runtimeConfiguration.effective(body.destination, state),
              );
          } else throw new LocalError('Ruta no encontrada.', 404);
          json(200, result);
        } else if (path === '/api/deployment/branch') {
          fields(body, ['branch', 'context', 'confirmation']);
          json(200, await git.switchBranch(body));
        } else if (path === '/api/deployment/profile/apply') {
          fields(body, ['destination', 'context', 'renew']);
          if (body.renew !== undefined && body.renew !== 'true')
            throw new LocalError('Renovación inválida.', 400);
          requireDestination(body.destination);
          const state = await git.check(body.context);
          json(
            200,
            await applyDestinationProfile(body.destination, state, {
              renew: body.renew === 'true',
            }),
          );
        } else if (path === '/api/deployment/profile') {
          const allowedPublic = [
            'config.privatefile',
            'config.resourcesfile',
            'credentials.profile',
            'credentials.rolearn',
            'credentials.sessionname',
          ];
          fields(body, ['destination', 'context', 'persist', ...allowedPublic]);
          requireDestination(body.destination);
          validateProfile(body);
          const state = await git.check(body.context);
          const overrides = Object.fromEntries(
            publicProfileKeys(body.destination)
              .filter((key) => Object.hasOwn(body, key))
              .map((key) => [key, body[key]]),
          );
          const shouldPersist =
            body.persist !== 'false' &&
            Object.keys(overrides).length > 0 &&
            vaultSession.quickState().unlocked;
          if (shouldPersist) vaultSession.requireSaved();
          const applied = await applyDestinationProfile(body.destination, state, { overrides });
          if (shouldPersist) {
            const prefix = `deployment.${body.destination}.${state.environment}.`;
            const entries = Object.fromEntries(
              Object.entries(overrides).map(([key, value]) => [prefix + key, value]),
            );
            await vaultSession.putAndSave(entries);
          }
          json(200, applied);
        } else if (path === '/api/dinahosting/secrets') {
          fields(body, ['target', 'encoded', 'version', 'reference']);
          json(200, await remote.secrets(body, true));
        } else if (path === '/api/dinahosting/configure') {
          throw new LocalError(
            'Aplica la configuración del entorno actual desde Configuración.',
            400,
          );
        } else if (path === '/api/dinahosting/select') {
          fields(body, ['process']);
          remote.select(body);
          json(200, { ok: true });
        } else if (path === '/api/dinahosting/forget') {
          fields(body, []);
          remote.forget();
          json(200, { ok: true });
        } else if (path === '/api/dinahosting/clean-runtime-keys') {
          fields(body, []);
          vaultSession.requireSaved();
          const snapshot = await remote.snapshot();
          const names = obsoleteRuntimeKeyNames(snapshot);
          const removed = names.length ? await vaultSession.removeSaved(names) : 0;
          json(200, { removed, names });
        } else if (path === '/api/dinahosting/run') {
          fields(body, ['step', 'confirmation', 'plan', 'generation', 'review']);
          if (body.confirmation !== undefined && body.confirmation !== 'confirmed')
            throw new LocalError('Confirmación inválida.', 400);
          let payload = body;
          if (body.step === 'passenger') {
            vaultSession.requireUnlocked();
            const snapshot = await remote.snapshot();
            const generation = body.generation || snapshot.runtimeGeneration?.generation;
            if (!snapshot.runtimeGeneration?.uploaded || !generation)
              throw new LocalError('Publica primero la generación del runtime.', 409);
            const env = snapshot.checkout?.environment || (await git.state()).environment;
            const password = vaultSession.getValue(
              `launcher.runtime.dinahosting.${env}.${generation}.password`,
            );
            payload = { ...body, generation, password };
          }
          json(202, { job: remote.launch(body.step, payload) });
        } else if (path === '/api/dinahosting/skip') {
          fields(body, ['step', 'confirmation', 'review']);
          json(200, { job: await remote.skip(body.step, body) });
        } else if (path === '/api/dinahosting/resize') {
          fields(body, ['cols', 'rows']);
          remote.resize(body.cols, body.rows);
          json(200, { ok: true });
        } else if (path === '/api/local/process') {
          localGuard();
          fields(body, ['process']);
          controller.select(body.process);
          json(200, { ok: true });
        } else if (path === '/api/local/run') {
          localGuard();
          fields(body, ['step', 'confirmation', 'review']);
          if (
            body.confirmation !== undefined &&
            !(body.step === 'accept' && body.confirmation === 'verified') &&
            !(body.step === 'git-clean' && body.confirmation === 'confirmed')
          )
            throw new LocalError('Confirmación inválida.', 400);
          json(202, { job: controller.launch(body.step, body) });
        } else if (path === '/api/local/skip') {
          localGuard();
          fields(body, ['step', 'confirmation', 'review']);
          json(200, { job: await controller.skip(body.step, body) });
        } else if (path === '/api/local/resize') {
          fields(body, ['cols', 'rows']);
          controller.resize(body.cols, body.rows);
          json(200, { ok: true });
        } else if (path === '/api/local/control') {
          localGuard();
          fields(body, ['action', 'force']);
          if (
            !['start', 'stop'].includes(body.action) ||
            (body.force !== undefined && (body.action !== 'start' || body.force !== 'true'))
          )
            throw new LocalError('Solicitud inválida.', 400);
          if (body.action === 'start') {
            const snapshot = await controller.snapshot();
            if (snapshot.runtimeGeneration) {
              const state = await git.state();
              await activateLocalRuntimeGeneration(state);
            }
          }
          json(202, { job: controller.launch(body.action, body, true) });
        } else throw new LocalError('Ruta no encontrada.', 404);
        return;
      }
      const asset = assets.get(path);
      if (!asset || !['GET', 'HEAD'].includes(request.method))
        throw new LocalError('Ruta no encontrada.', 404);
      let body = await readFile(new URL(asset[0], import.meta.url), 'utf8');
      if (asset[0] === 'configuration-preview.ts') {
        body = await bundleConfigurationPreview(body);
      } else if (asset[0].endsWith('.ts')) body = stripTypeScriptTypes(body);
      response.writeHead(200, { 'Content-Type': asset[1] });
      response.end(request.method === 'HEAD' ? undefined : body);
    } catch (error) {
      json(error instanceof LocalError ? error.status : 500, {
        error: error instanceof LocalError ? error.message : 'No se pudo completar la solicitud.',
        ...(error instanceof LocalError && error.operationStarted === false
          ? { operationStarted: false }
          : {}),
        ...(error instanceof LocalError &&
        [
          'DESTINATION_DISABLED',
          'SFTP_ACCESS_NOT_APPLIED',
          'VAULT_LOCKED',
          'VAULT_DIRTY',
          'WEB_SESSION_REQUIRED',
          'MISSING_SECRETS',
        ].includes(error.code)
          ? { code: error.code }
          : {}),
        ...(error instanceof LocalError && error.code === 'MISSING_SECRETS' && error.missing
          ? { missing: error.missing }
          : {}),
        ...(error instanceof LocalError && error.code === 'GIT_CONFIRMATION_REQUIRED'
          ? { code: error.code, review: error.review }
          : {}),
      });
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  const close = async () => {
    awsReview?.abort();
    const results = await Promise.allSettled([
      vaultSession.close(),
      platform.close(),
      remote.close(),
      controller.close(),
      new Promise((done) => server.close(done)),
    ]);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
  };
  return { server, controller, remote, vaultSession, close };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length) throw new Error('Uso: node utils/deploy-assistant/server.mjs');
  try {
    await Promise.all([
      readFile(new URL('node_modules/node-pty/package.json', import.meta.url)),
      readFile(new URL('node_modules/@xterm/xterm/lib/xterm.js', import.meta.url)),
      readFile(new URL('node_modules/@xterm/addon-fit/lib/addon-fit.js', import.meta.url)),
      readFile(new URL('node_modules/scrypt-js/scrypt.js', import.meta.url)),
      readFile(new URL('node_modules/ssh2-sftp-client/package.json', import.meta.url)),
    ]);
  } catch {
    console.error(
      'Faltan dependencias del asistente. Ejecuta: npm ci --prefix utils/deploy-assistant',
    );
    process.exit(1);
  }
  const assistant = createAssistantServer();
  assistant.server.listen(4317, '127.0.0.1', () =>
    console.log('Deploy Assistant: http://127.0.0.1:4317'),
  );
  assistant.server.on('error', (error) => {
    console.error(
      error.code === 'EADDRINUSE'
        ? 'El puerto 4317 está ocupado.'
        : 'No se pudo iniciar el asistente.',
    );
    process.exitCode = 1;
  });
  process.on('SIGINT', () => void assistant.close());
  process.on('SIGTERM', () => void assistant.close());
}
