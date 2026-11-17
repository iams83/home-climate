import { randomBytes, scrypt as deriveKey } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { SecretVault } from './vault-model.mjs';
import { openUnlockToken, parseUnlockToken } from './unlock-token.mjs';
import { obsoleteRuntimeKeyNames } from './runtime-key-cleanup.mjs';

const scrypt = promisify(deriveKey);
const newVault = () =>
  new SecretVault(
    async (password, salt, N, r, p, length) =>
      new Uint8Array(await scrypt(password, salt, length, { N, r, p })),
  );
export class CliError extends Error {
  constructor(message, exitCode = 1, detail) {
    super(message);
    this.exitCode = exitCode;
    this.detail = detail;
  }
}

export const apiRoutes = {
  GET: [
    '/api/deployment/state',
    '/api/local/state',
    '/api/dinahosting/state',
    '/api/deployment/secrets',
    '/api/local/secrets',
    '/api/dinahosting/secrets',
  ],
  POST: [
    '/api/deployment/git-check',
    '/api/deployment/branch',
    '/api/deployment/profile',
    '/api/deployment/secrets',
    '/api/deployment/runtime-key',
    ...[
      'runtime-template',
      'runtime-stage',
      'runtime-key',
      'connection',
      'secrets',
      'load',
      'preview',
      'save',
    ].map((p) => '/api/configuration/' + p),
    ...['process', 'run', 'skip', 'resize', 'control', 'secrets'].map((p) => '/api/local/' + p),
    ...['select', 'forget', 'run', 'skip', 'resize', 'secrets'].map((p) => '/api/dinahosting/' + p),
  ],
};

export class AssistantClient {
  constructor({
    url = 'http://127.0.0.1:4317',
    password,
    token,
    fetch = globalThis.fetch,
    emit = () => {},
    signal,
    pollMs = 500,
    timeoutMs = 30 * 60 * 1000,
    sleep = delay,
  } = {}) {
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'http:' ||
      parsed.hostname !== '127.0.0.1' ||
      !parsed.port ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash
    )
      throw new CliError('Usa http://127.0.0.1:PUERTO, sin ruta ni credenciales.', 2);
    if (
      !Number.isInteger(pollMs) ||
      pollMs < 100 ||
      pollMs > 60000 ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 86400000
    )
      throw new CliError('Intervalo o plazo de espera inválido.', 2);
    Object.assign(this, {
      origin: parsed.origin,
      password,
      token,
      fetch,
      emit,
      signal,
      pollMs,
      timeoutMs,
      sleep,
    });
    this.redactions = new Set();
    this.vault = newVault();
    this.cursors = new Map();
  }
  protect(value) {
    if (typeof value === 'string' && value) this.redactions.add(value);
    return value;
  }
  safe(value) {
    if (typeof value === 'string') {
      for (const secret of [...this.redactions].sort((a, b) => b.length - a.length))
        value = value.split(secret).join('[redacted]');
      return value.replace(/sftp:\/\/[^\s/]+@/gi, 'sftp://[redacted]@');
    }
    if (Array.isArray(value)) return value.map((v) => this.safe(v));
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value)
          .filter(
            ([key]) =>
              ![
                'csrf',
                'encoded',
                'password',
                'token',
                'privateKey',
                'sftp.uri',
                'secrets.password',
              ].includes(key),
          )
          .map(([key, entry]) => [key, this.safe(entry)]),
      );
    return value;
  }
  event(type, data) {
    this.emit({ type, data: this.safe(data) });
  }
  async connect() {
    const state = await this.request('GET', '/api/deployment/state', undefined, false);
    if (
      state.configurationVersion !== 7 ||
      typeof state.csrf !== 'string' ||
      typeof state.context !== 'string'
    )
      throw new CliError(
        'Versión de launcher incompatible. Reinicia Deploy Assistant con este checkout.',
      );
    this.csrf = this.protect(state.csrf);
    this.context = state;
    return state;
  }
  async request(method, path, body, authenticated = true, privateOperation = false) {
    const pathOnly = path.split('?')[0];
    if (
      (!apiRoutes[method]?.includes(pathOnly) &&
        !(privateOperation && method === 'POST' && path === '/api/deployment/tokens')) ||
      path.includes('#') ||
      path.includes('://')
    )
      throw new CliError('Operación de API no disponible.', 2);
    if (authenticated && !this.csrf) await this.connect();
    this.signal?.throwIfAborted();
    let response;
    try {
      response = await this.fetch(this.origin + path, {
        method,
        redirect: 'error',
        signal: AbortSignal.any([
          AbortSignal.timeout(60000),
          ...(this.signal ? [this.signal] : []),
        ]),
        headers: {
          Origin: this.origin,
          ...(authenticated ? { 'X-CSRF-Token': this.csrf } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      this.signal?.throwIfAborted();
      throw new CliError(
        method === 'POST'
          ? 'Respuesta de escritura sin confirmar. Consulta estado/historial; la orden no se reenvía automáticamente.'
          : 'No se puede consultar el launcher. Comprueba su URL y que esté iniciado.',
        method === 'POST' ? 3 : 1,
      );
    }
    let data;
    try {
      data = await response.json();
    } catch {
      throw new CliError(
        'Respuesta JSON inválida; consulta el estado antes de repetir una orden.',
        method === 'POST' ? 3 : 1,
      );
    }
    if (!response.ok)
      throw new CliError(data.error || 'Operación rechazada por el launcher.', 1, {
        status: response.status,
        code: data.code,
      });
    return data;
  }
  destination(destination) {
    if (!['local', 'dinahosting', 'aws'].includes(destination))
      throw new CliError('Destino desconocido.', 2);
    return destination;
  }
  requireEnabled(destination) {
    if (
      this.context?.enabledDestinations &&
      !this.context.enabledDestinations.includes(destination)
    )
      throw new CliError(`Destino deshabilitado: ${destination}.`, 1, {
        code: 'DESTINATION_DISABLED',
      });
  }
  runnable(destination) {
    this.destination(destination);
    if (destination === 'aws')
      throw new CliError(
        'El proceso AWS del launcher sigue simulado; usa su CLI/pipeline. Configuración y Git sí están disponibles.',
        2,
      );
    return destination;
  }
  async state(destination = 'local') {
    this.runnable(destination);
    return this.request('GET', '/api/' + destination + '/state');
  }
  async configuration(destination, operation = 'load', data = {}) {
    this.destination(destination);
    await this.connect();
    if (destination !== 'local' || operation !== 'secrets') this.requireEnabled(destination);
    if (data.context !== undefined && data.context !== this.context.context)
      throw new CliError(
        'El contexto cambió desde la lectura. Recarga la configuración antes de guardar.',
        3,
      );
    const result = await this.request('POST', '/api/configuration/' + operation, {
      ...data,
      destination,
      context: this.context.context,
    });
    return { ...result, context: this.context.context };
  }
  async unlock(create = false) {
    if (this.vault.unlocked) return;
    this.file = await this.request('GET', '/api/deployment/secrets');
    if (!this.file.exists && !create)
      throw new CliError('El almacén unificado no existe. Créalo con secrets create.');
    if (this.file.exists && create) throw new CliError('El almacén ya existe; no se reemplaza.');
    let password;
    if (this.token) {
      if (create)
        throw new CliError('Crea el almacén con contraseña antes de generar un token.', 2);
      try {
        const token = this.protect(await this.token());
        const { publicKey, expiresAt } = parseUnlockToken(token);
        const key = await this.request(
          'POST',
          '/api/deployment/tokens',
          { action: 'key', publicKey, expiresAt },
          true,
          true,
        );
        this.protect(key.privateKey);
        password = this.protect(await openUnlockToken(token, key.privateKey, key.binding));
      } catch (error) {
        if (error instanceof CliError) throw error;
        throw new CliError('Token inválido o caducado. Crea otro desde el almacén de la web.');
      }
    } else password = this.protect(await this.password?.());
    if (!password)
      throw new CliError('Se requiere la contraseña del almacén mediante entrada privada.', 2);
    try {
      if (create) await this.vault.create(password);
      else await this.vault.unlock(this.file.encoded, password);
      for (const name of this.vault.names()) this.protect(this.vault.value(name));
    } finally {
      password = undefined;
    }
  }
  value(name) {
    return this.protect(this.vault.value(name));
  }
  async persistVault(encoded) {
    this.file = {
      ...this.file,
      ...(await this.request('POST', '/api/deployment/secrets', {
        reference: this.file.reference,
        version: this.file.version,
        encoded,
      })),
    };
  }
  async saveVault() {
    const exported = await this.vault.exportEncrypted();
    await this.persistVault(exported.encoded);
    this.vault.markSaved(exported.revision);
  }
  async cleanRuntimeKeys(snapshot) {
    const names = obsoleteRuntimeKeyNames(snapshot);
    if (!names.length) return;
    await this.unlock();
    const removed = await this.vault.removeSaved(names, (encoded) => this.persistVault(encoded));
    if (removed) this.event('runtime-keys-cleaned', { removed, job: snapshot.job.id });
  }
  resolveSecrets(value) {
    if (typeof value === 'string')
      return value.replace(/\$\{secret\.([a-zA-Z0-9_.-]+)\}/g, (_, name) => this.value(name));
    if (Array.isArray(value)) return value.map((v) => this.resolveSecrets(v));
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.resolveSecrets(v)]));
    return value;
  }
  async applyProfile(destination, { renew = false } = {}) {
    this.destination(destination);
    await this.connect();
    this.requireEnabled(destination);
    await this.unlock();
    const prefix = `deployment.${destination}.${this.context.environment}.`;
    const allowed = [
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
    const profile = Object.fromEntries(
      this.vault
        .names()
        .filter((name) => name.startsWith(prefix) && allowed.includes(name.slice(prefix.length)))
        .map((name) => [name.slice(prefix.length), this.value(name)]),
    );
    if (destination === 'dinahosting') {
      // Select the private YAML before resolving its SFTP references, as the web does.
      // A live session can be renewed without resetting package/progress.
      if (!renew)
        await this.request('POST', '/api/deployment/profile', {
          destination,
          context: this.context.context,
          ...profile,
        });
      const { connection } = await this.configuration(destination, 'connection');
      if (connection?.provider !== 'sftp_copy')
        throw new CliError('Configura infrastructure.sftp en las capas del destino.');
      const resolved = this.resolveSecrets(connection.sftp);
      const url = new URL(resolved.url);
      if (resolved.password !== undefined) url.password = encodeURIComponent(resolved.password);
      profile['sftp.uri'] = this.protect(url.toString());
      profile['sftp.fingerprint'] = resolved.fingerprint || '';
    }
    return this.request('POST', '/api/deployment/profile', {
      destination,
      context: this.context.context,
      ...profile,
      ...(renew ? { renew: 'true' } : {}),
    });
  }
  async prepareRuntime(destination) {
    this.runnable(destination);
    const template = await this.configuration(destination, 'runtime-template');
    const context = this.context.context;
    await this.unlock();
    const values = new Map(),
      missing = [];
    for (const name of template.names) {
      try {
        const value = this.value(name);
        if (!value) throw new Error();
        values.set(name, value);
      } catch {
        missing.push(name);
      }
    }
    if (missing.length) throw new CliError('Faltan secretos o están vacíos.', 3, { missing });
    const password = this.protect(randomBytes(32).toString('hex'));
    const name = `launcher.runtime.${destination}.${template.environment}.${template.generation}.password`;
    const subset = newVault();
    try {
      await subset.create(password);
      for (const [key, value] of values) subset.put(key, value);
      const exported = await subset.exportEncrypted();
      this.vault.put(name, password);
      await this.saveVault(); // Durable recovery key precedes staging.
      const staged = await this.request('POST', '/api/configuration/runtime-stage', {
        destination,
        context,
        reference: template.generation,
        encoded: exported.encoded,
        ...(destination === 'local' ? { password } : {}),
      });
      return { ...staged, passwordName: name };
    } finally {
      subset.lock();
    }
  }
  async activateRuntime(snapshot) {
    this.requireEnabled('local');
    const generation = snapshot.runtimeGeneration;
    if (!generation) throw new CliError('Genera primero el runtime local.');
    await this.unlock();
    return this.configuration('local', 'runtime-key', {
      reference: generation.generation,
      password: this.value(generation.passwordName),
    });
  }
  async select(destination, process) {
    this.runnable(destination);
    return this.request(
      'POST',
      `/api/${destination}/${destination === 'local' ? 'process' : 'select'}`,
      { process },
    );
  }
  async launch(destination, step, options = {}) {
    this.runnable(destination);
    const body = { step, ...options };
    const before = await this.state(destination);
    if (before.job?.status === 'running')
      throw new CliError('Hay un trabajo activo. Obsérvalo antes de lanzar otro.', 3, {
        job: before.job,
      });
    if (destination === 'local' && ['start', 'stop'].includes(step)) {
      if (step === 'start') await this.activateRuntime(before);
      return this.request('POST', '/api/local/control', { action: step, ...options });
    }
    if (step === 'runtime') {
      const index = before.steps.findIndex((s) => s.id === 'runtime');
      if (index < 0 || before.steps.slice(0, index).some((s) => !s.completed))
        throw new CliError('Completa los pasos anteriores antes de generar el runtime.');
      await this.prepareRuntime(destination);
    }
    if (
      destination === 'dinahosting' &&
      [
        'connect',
        'compare',
        'upload',
        'passenger',
        'block-http',
        'inventory',
        'remove',
        'prune-runtime',
      ].includes(step)
    ) {
      const target = before.targets?.find((t) => t.id === before.selected);
      if (!(before.process === 'uninstall' && target?.hasCredentials))
        await this.applyProfile(destination, { renew: true });
    }
    if (destination === 'dinahosting' && step === 'passenger') {
      if (!before.runtimeGeneration?.uploaded)
        throw new CliError('Publica primero la generación del runtime.');
      await this.unlock();
      body.generation = before.runtimeGeneration.generation;
      body.password = this.value(
        `launcher.runtime.dinahosting.${before.checkout.environment ?? this.context.environment}.${body.generation}.password`,
      );
    }
    return this.request('POST', `/api/${destination}/run`, body);
  }
  async watch(
    destination,
    {
      job,
      follow = true,
      after,
      terminalSession,
      expectedContext,
      cleanupRuntimeKeys = false,
    } = {},
  ) {
    this.runnable(destination);
    const deadline = Date.now() + this.timeoutMs;
    const previous = after === undefined ? this.cursors.get(destination) : undefined;
    after ??= previous?.after ?? 0;
    let cursor = after,
      session = terminalSession ?? previous?.session,
      lastState;
    for (;;) {
      this.signal?.throwIfAborted();
      const snapshot = await this.state(destination);
      const terminal = snapshot.terminal;
      if (terminal) {
        if (session !== terminal.session) {
          if (session || cursor)
            this.event('gap', {
              reason: 'terminal_session_changed',
              previousSession: session,
              after: cursor,
              session: terminal.session,
            });
          cursor = session === undefined && terminalSession === undefined ? after : 0;
          session = terminal.session;
        }
        if (terminal.entries?.length && terminal.entries[0].id > cursor + 1)
          this.event('gap', {
            reason: 'terminal_retention',
            after: cursor,
            next: terminal.entries[0].id,
            session,
          });
        for (const entry of terminal.entries ?? [])
          if (entry.id > cursor) {
            this.event('log', { ...entry, session });
            cursor = entry.id;
          }
        this.cursors.set(destination, { session, after: cursor });
      }
      const compact = { ...snapshot, terminal: undefined, logs: undefined };
      const serialized = JSON.stringify(compact);
      if (lastState !== serialized) {
        this.event('state', compact);
        lastState = serialized;
      }
      const current = job
        ? snapshot.job?.id === job
          ? snapshot.job
          : snapshot.history?.find((j) => j.id === job)
        : snapshot.job;
      if (job && !current)
        throw new CliError(
          'El trabajo ya no está en el launcher (reinicio o retención). No se vuelve a ejecutar.',
          3,
          { job, session, after: cursor },
        );
      if (
        expectedContext &&
        JSON.stringify([
          snapshot.checkout?.branch,
          snapshot.checkout?.revision,
          snapshot.checkout?.fingerprint,
          snapshot.process,
          snapshot.selected,
        ]) !== expectedContext
      )
        throw new CliError('Cambió el checkout, el destino o el plan. Se detiene la secuencia.', 3);
      if (destination === 'dinahosting' && cleanupRuntimeKeys && current?.id === snapshot.job?.id)
        await this.cleanRuntimeKeys(snapshot);
      if (current?.status === 'failed')
        throw new CliError(current.error || 'El trabajo falló.', 1, {
          job: current,
          session,
          after: cursor,
        });
      if (!follow || (job && current?.status !== 'running')) {
        const result = { job: current ?? null, session, after: cursor };
        this.event('result', result);
        return result;
      }
      if (Date.now() >= deadline)
        throw new CliError('Plazo de observación agotado; el trabajo sigue en el launcher.', 3, {
          job,
          session,
          after: cursor,
        });
      await this.sleep(this.pollMs, undefined, { signal: this.signal });
    }
  }
  async plan(destination, process) {
    this.runnable(destination);
    if (process) await this.select(destination, process);
    let snapshot = await this.state(destination);
    const identity = (s) =>
      JSON.stringify([
        s.checkout?.branch,
        s.checkout?.revision,
        s.checkout?.fingerprint,
        s.process,
        s.selected,
      ]);
    const expectedContext = identity(snapshot);
    for (;;) {
      if (snapshot.job?.status === 'running')
        await this.watch(destination, {
          job: snapshot.job.id,
          expectedContext,
          cleanupRuntimeKeys: true,
        });
      snapshot = await this.state(destination);
      if (identity(snapshot) !== expectedContext)
        throw new CliError('Cambió el contexto del plan. Consulta el estado.', 3);
      if (destination === 'dinahosting') await this.cleanRuntimeKeys(snapshot);
      const step = snapshot.steps.find((step) => !step.completed);
      if (!step)
        return {
          status: 'done',
          skipped: snapshot.steps.filter((s) => s.completed?.skipped).map((s) => s.id),
        };
      if (step.manual || ['upload', 'remove'].includes(step.id))
        throw new CliError('El plan espera la revisión y confirmación de este paso.', 3, {
          destination,
          step,
        });
      if (
        destination === 'local' &&
        snapshot.application.running &&
        !['start', 'smoke', 'accept'].includes(step.id)
      )
        throw new CliError('Detén el servidor local antes de continuar el plan.', 3, {
          action: 'stop',
          step,
        });
      const { job } = await this.launch(destination, step.id);
      if (typeof job !== 'string' || !job)
        throw new CliError(
          'Respuesta sin ID de trabajo. Consulta status/jobs antes de repetir la orden.',
          3,
        );
      this.event('accepted', { destination, step: step.id, job });
      await this.watch(destination, { job, expectedContext, cleanupRuntimeKeys: true });
      snapshot = await this.state(destination);
    }
  }
  close() {
    this.vault.lock();
    this.redactions.clear();
    this.password = undefined;
    this.token = undefined;
  }
}
