import { setTimeout as delay } from 'node:timers/promises';
import { obsoleteRuntimeKeyNames } from './runtime-key-cleanup.mjs';

export class CliError extends Error {
  constructor(message, exitCode = 1, detail) {
    super(message);
    this.exitCode = exitCode;
    this.detail = detail;
  }
}

export const awsCheckSteps = [
  'repository',
  'configuration',
  'dependencies',
  'identity',
  'bootstrap',
  'review',
];
export const awsPipelineSteps = [
  'connection',
  'foundation',
  'catalog',
  'runtime',
  'build',
  'publish',
  'smoke',
];

export const apiRoutes = {
  GET: [
    '/api/deployment/state',
    '/api/vault/state',
    '/api/local/state',
    '/api/dinahosting/state',
    '/api/dinahosting/secrets',
    '/api/aws/state',
    '/api/aws/platform/state',
  ],
  POST: [
    '/api/deployment/git-check',
    '/api/deployment/branch',
    '/api/deployment/profile',
    '/api/deployment/profile/apply',
    '/api/vault/entries',
    ...[
      'runtime-prepare',
      'runtime-activate',
      'connection',
      'secrets',
      'load',
      'preview',
      'save',
      'probe-sftp',
      'probe-mysql',
    ].map((p) => '/api/configuration/' + p),
    ...['process', 'run', 'skip', 'resize', 'control'].map((p) => '/api/local/' + p),
    ...['select', 'forget', 'run', 'skip', 'resize', 'secrets', 'clean-runtime-keys'].map(
      (p) => '/api/dinahosting/' + p,
    ),
    ...['check', 'platform', 'pipeline'].map((p) => '/api/aws/' + p),
  ],
};

const interventionCodes = new Set([
  'VAULT_LOCKED',
  'VAULT_DIRTY',
  'GIT_CONFIRMATION_REQUIRED',
  'MISSING_SECRETS',
]);

export class AssistantClient {
  constructor({
    url = 'http://127.0.0.1:4317',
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
      fetch,
      emit,
      signal,
      pollMs,
      timeoutMs,
      sleep,
    });
    this.redactions = new Set();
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
      state.configurationVersion !== 8 ||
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
  async request(method, path, body, authenticated = true) {
    const pathOnly = path.split('?')[0];
    if (!apiRoutes[method]?.includes(pathOnly) || path.includes('#') || path.includes('://'))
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
    if (!response.ok) {
      const exitCode = interventionCodes.has(data.code) ? 3 : 1;
      throw new CliError(data.error || 'Operación rechazada por el launcher.', exitCode, {
        status: response.status,
        ...(data.code ? { code: data.code } : {}),
        ...(data.review ? { review: data.review } : {}),
        ...(data.missing ? { missing: data.missing } : {}),
      });
    }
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
      throw new CliError('Esta operación solo aplica a Local o Dinahosting.', 2);
    return destination;
  }
  async vaultStatus() {
    return this.request('GET', '/api/vault/state');
  }
  async state(destination = 'local') {
    this.destination(destination);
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
  async applyProfile(destination, { renew = false } = {}) {
    this.destination(destination);
    await this.connect();
    this.requireEnabled(destination);
    return this.request('POST', '/api/deployment/profile/apply', {
      destination,
      context: this.context.context,
      ...(renew ? { renew: 'true' } : {}),
    });
  }
  async setProfile(destination, values, { persist = true } = {}) {
    this.destination(destination);
    await this.connect();
    this.requireEnabled(destination);
    return this.request('POST', '/api/deployment/profile', {
      destination,
      context: this.context.context,
      ...values,
      ...(persist ? {} : { persist: 'false' }),
    });
  }
  async prepareRuntime(destination) {
    this.runnable(destination);
    const run = async () => {
      await this.connect();
      this.requireEnabled(destination);
      return this.request('POST', '/api/configuration/runtime-prepare', {
        destination,
        context: this.context.context,
      });
    };
    return run().catch(async (cause) => {
      if (destination !== 'dinahosting' || cause?.detail?.code !== 'SFTP_ACCESS_NOT_APPLIED')
        throw cause;
      await this.applyProfile('dinahosting');
      return run();
    });
  }
  async activateRuntime(reference) {
    await this.connect();
    this.requireEnabled('local');
    return this.request('POST', '/api/configuration/runtime-activate', {
      destination: 'local',
      context: this.context.context,
      ...(reference ? { reference } : {}),
    });
  }
  async cleanRuntimeKeys(snapshot) {
    const names = obsoleteRuntimeKeyNames(snapshot);
    if (!names.length) return;
    const result = await this.request('POST', '/api/dinahosting/clean-runtime-keys', {});
    if (result.removed)
      this.event('runtime-keys-cleaned', { removed: result.removed, job: snapshot.job.id });
  }
  async secrets(action, { name, newName, value } = {}) {
    if (action === 'list') {
      const state = await this.vaultStatus();
      if (!state.unlocked)
        throw new CliError(
          'El almacén unificado está bloqueado o ha caducado. Desbloquéalo desde http://127.0.0.1:4317 y vuelve a intentarlo.',
          3,
          { code: 'VAULT_LOCKED' },
        );
      return {
        names: state.names,
        count: state.count,
        dirty: state.dirty,
        expiresAt: state.expiresAt,
      };
    }
    if (action === 'generate') {
      const res = await this.request('POST', '/api/vault/entries', {
        action: 'generate',
        name,
      });
      return { saved: res.saved, name: res.name ?? name };
    }
    if (action === 'set') {
      this.protect(value);
      const res = await this.request('POST', '/api/vault/entries', {
        action: 'put',
        name,
        value,
        overwrite: 'true',
      });
      return { saved: res.saved, name: res.name ?? name };
    }
    if (action === 'remove') {
      const res = await this.request('POST', '/api/vault/entries', {
        action: 'remove',
        name,
      });
      return { saved: res.saved, name };
    }
    if (action === 'rename') {
      const res = await this.request('POST', '/api/vault/entries', {
        action: 'rename',
        name,
        newName,
      });
      return { saved: res.saved, name: res.name ?? newName };
    }
    throw new CliError('Operación de secretos inválida.', 2);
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
      if (step === 'start') await this.activateRuntime(before.runtimeGeneration?.generation);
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
    if (
      destination === 'dinahosting' &&
      (step === 'maintenance' || step === 'upload') &&
      body.plan === undefined &&
      before.comparison?.id
    )
      body.plan = before.comparison.id;
    if (destination === 'dinahosting' && step === 'passenger') {
      if (!before.runtimeGeneration?.uploaded)
        throw new CliError('Publica primero la generación del runtime.');
      body.generation = before.runtimeGeneration.generation;
    }
    return this.request('POST', `/api/${destination}/run`, body);
  }
  async watchAwsPlatform(context) {
    const deadline = Date.now() + this.timeoutMs;
    let lastState;
    for (;;) {
      this.signal?.throwIfAborted();
      const result = await this.request(
        'GET',
        `/api/aws/platform/state?context=${encodeURIComponent(context)}`,
      );
      const serialized = JSON.stringify(result.job);
      if (lastState !== serialized) {
        this.event('state', result);
        lastState = serialized;
      }
      const status = result.job?.status;
      if (status === 'succeeded') return result;
      if (status === 'failed')
        throw new CliError(result.job.message || 'El despliegue de la plataforma AWS falló.', 1, {
          job: result.job,
        });
      if (status === 'unknown')
        throw new CliError(
          result.job.message || 'El estado de la plataforma AWS requiere revisión.',
          3,
          { job: result.job },
        );
      if (!status)
        throw new CliError('No hay despliegue de plataforma activo para este contexto.', 3, result);
      if (Date.now() >= deadline)
        throw new CliError('Plazo de espera agotado; la plataforma AWS sigue en curso.', 3, {
          job: result.job,
        });
      await this.sleep(this.pollMs, undefined, { signal: this.signal });
    }
  }
  async runAwsStep(step, options = {}) {
    await this.connect();
    this.requireEnabled('aws');
    const context = this.context.context;
    if (step === 'accept') {
      if (options.confirmation !== 'verified')
        throw new CliError('La aceptación funcional requiere --confirmation verified.', 3, {
          destination: 'aws',
          step: { id: 'accept', manual: true },
        });
      return { accepted: true, destination: 'aws', context, environment: this.context.environment };
    }
    if (step === 'platform') {
      if (options.confirmation !== 'confirmed' || !options.review)
        throw new CliError(
          'Desplegar la plataforma AWS requiere --confirmation confirmed y --review ID.',
          3,
          { destination: 'aws', step: { id: 'platform', manual: true } },
        );
      const launched = await this.request('POST', '/api/aws/platform', {
        context,
        review: options.review,
        confirmation: options.confirmation,
      });
      this.event('accepted', { destination: 'aws', step: 'platform', job: launched.job });
      if (options.wait) return this.watchAwsPlatform(context);
      return launched;
    }
    if (awsCheckSteps.includes(step)) {
      return this.request('POST', '/api/aws/check', {
        context,
        step,
        ...(options.confirmation ? { confirmation: options.confirmation } : {}),
        ...(options.review ? { review: options.review } : {}),
        ...(options.skipRemote ? { skip: 'true' } : {}),
      });
    }
    if (awsPipelineSteps.includes(step)) {
      const deadline = Date.now() + this.timeoutMs;
      let execution = options.execution;
      let retry = Boolean(options.retry);
      let lastWaiting;
      for (;;) {
        this.signal?.throwIfAborted();
        const result = await this.request('POST', '/api/aws/pipeline', {
          context,
          step,
          ...(execution ? { execution } : {}),
          ...(retry ? { operation: 'retry' } : {}),
        });
        if (result.execution) execution = result.execution;
        retry = false;
        if (!result.waiting) return result;
        if (result.retry)
          throw new CliError(result.waiting, 3, {
            destination: 'aws',
            step: { id: step, retry: true },
            execution: result.execution,
          });
        if (!options.wait) return result;
        if (lastWaiting !== result.waiting) {
          this.event('state', { destination: 'aws', step, ...result });
          lastWaiting = result.waiting;
        }
        if (Date.now() >= deadline)
          throw new CliError('Plazo de espera agotado; CodePipeline sigue en curso.', 3, {
            destination: 'aws',
            step,
            execution: result.execution,
          });
        await this.sleep(this.pollMs, undefined, { signal: this.signal });
      }
    }
    throw new CliError(`Paso AWS desconocido: ${step}.`, 2);
  }
  async planAws(process = 'update', options = {}) {
    if (!['install', 'update'].includes(process))
      throw new CliError('En AWS el plan admite install o update.', 2);
    await this.connect();
    this.requireEnabled('aws');
    const context = this.context.context;
    let reviewResult;
    for (const step of awsCheckSteps) {
      const res = await this.runAwsStep(step, step === 'repository' ? options : {});
      this.event('state', { destination: 'aws', step, status: 'passed', ...res });
      if (step === 'review') reviewResult = res.review;
    }
    const platformState = await this.request(
      'GET',
      `/api/aws/platform/state?context=${encodeURIComponent(context)}`,
    );
    const job = platformState.job;
    if (job?.status === 'running') {
      await this.watchAwsPlatform(context);
    } else if (
      job?.status !== 'succeeded' ||
      (reviewResult?.revision && job.verifiedRevision !== reviewResult.revision)
    ) {
      throw new CliError('El plan espera la confirmación del despliegue de plataforma AWS.', 3, {
        destination: 'aws',
        step: { id: 'platform', manual: true },
        review: reviewResult,
        job,
      });
    }
    let execution;
    for (const step of awsPipelineSteps) {
      const res = await this.runAwsStep(step, {
        execution,
        wait: Boolean(options.wait),
      });
      if (res.execution) execution = res.execution;
      if (res.waiting)
        throw new CliError(res.waiting, 3, {
          destination: 'aws',
          step: { id: step, waiting: true, ...(res.retry ? { retry: true } : {}) },
          execution: res.execution,
        });
      this.event('state', { destination: 'aws', step, status: 'passed', ...res });
    }
    throw new CliError('El plan espera la revisión y confirmación de este paso.', 3, {
      destination: 'aws',
      step: { id: 'accept', manual: true },
      execution,
    });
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
    if (destination === 'aws') {
      await this.connect();
      this.requireEnabled('aws');
      const result = await this.watchAwsPlatform(this.context.context);
      this.event('result', result);
      return result;
    }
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
  async plan(destination, process, options = {}) {
    this.destination(destination);
    if (destination === 'aws') return this.planAws(process || 'update', options);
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
      if (step.manual || step.id === 'remove')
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
    this.redactions.clear();
  }
}
