import { renderRuntimeConfiguration, hasUnsavedConfiguration } from './configuration.js';
import { prepareRuntime, activateLocalRuntime } from './runtime-export.js';
import { renderDeploymentConfiguration, deploymentProfile } from './deployment.js';
import { setupTerminal, mountTerminal, clearTerminal, type TerminalStream } from './terminal.js';
import { renderLocalVault } from './vault.js';
import { createPlanRunner, isPlanRunning } from './plan-runner.js';
export type ConfigurationPaths = {
  root: string;
  configurationFiles: { label: string; path: string }[];
  privateDirectory: string;
  secretFile: string | null;
  databaseFile: string | null;
  filesDirectory: string | null;
};

export function renderStepOperations(
  operations: string[] | undefined,
  escape: (value: string) => string,
  note = 'El resultado real se registra en la consola. Un fallo puede interrumpir estas operaciones antes de completarlas.',
) {
  if (!operations?.length) return '';
  return (
    '<section class="step-operations" aria-label="Operaciones del paso"><h3>Operaciones previstas</h3><ol>' +
    operations.map((operation) => '<li>' + escape(operation) + '</li>').join('') +
    '</ol><p class="workflow-note">' +
    escape(note) +
    '</p></section>'
  );
}

export function renderConfigurationPaths(
  paths: ConfigurationPaths,
  escape: (value: string) => string,
) {
  const fields: [string, string | null][] = [
    ['Raíz de la aplicación', paths.root],
    ...paths.configurationFiles.map(({ label, path }): [string, string] => [label, path]),
    ['Directorio privado', paths.privateDirectory],
    ['Fichero de secretos', paths.secretFile],
    ['Fichero NeDB', paths.databaseFile],
    ['Directorio de archivos de trabajo', paths.filesDirectory],
  ];
  return `<div class="form-grid">${fields
    .filter((field): field is [string, string] => field[1] !== null)
    .map(
      ([label, path]) =>
        `<div class="form-field"><label>${escape(label)}</label><code>${escape(path)}</code></div>`,
    )
    .join('')}</div>`;
}

type LocalStep = {
  id: string;
  title: string;
  description: string;
  command: string;
  checks: string[];
  operations?: string[];
  manual?: boolean;
  review?: string;
  completed: { time: string; manual: boolean; confirmation?: string; skipped?: boolean } | null;
};
type LocalJob = {
  id: string;
  step: string;
  status: 'running' | 'passed' | 'failed' | 'skipped';
  error: string | null;
  startedAt: string;
  finishedAt?: string;
  process?: string;
};
type LocalState = {
  csrf: string;
  runtimeGenerationError?: string | null;
  runtimeGeneration?: {
    generation: string;
    runtimeFile: string;
    secretFile: string;
    passwordName: string;
    keyReady: boolean;
    count: number;
    publicOnly: boolean;
  } | null;
  process: string;
  checkout: {
    root: string;
    branch: string;
    sha: string;
    revision: string;
    fingerprint?: string;
    dirty: boolean;
    dependencies: boolean;
    node: string;
    error: string | null;
  };
  config: null | {
    project: string;
    environment: string;
    url: string;
    host: string;
    port: number;
    basePath: string;
    apiBase: string;
    authConfigured: boolean;
    requiredSecrets: string[];
    providers: Record<string, string>;
    paths?: ConfigurationPaths;
  };
  built: null | { environment: string; revision: string };
  application: {
    running: boolean;
    starting: boolean;
    stopping: boolean;
    forced: boolean;
    error: string | null;
    url: string | null;
  };
  preparation: { status: 'armed' | 'pending' | 'unknown'; reason: string };
  verification: LocalStep[];
  steps: LocalStep[];
  job: LocalJob | null;
  logs: { time: string; text: string; kind: string }[];
  terminal: TerminalStream;
  history: LocalJob[];
};
let data: LocalState | null = null;
let gitConfirmation: { review: string; skip: boolean } | undefined;
function confirmDirtyGit(skip = false) {
  const step = data?.steps.find((step) => step.id === 'git-clean');
  if (!step?.review) throw new Error('Refresca la comprobación de Git.');
  gitConfirmation = { review: step.review, skip };
  const modal = document.querySelector<HTMLDialogElement>('#modal')!;
  modal.innerHTML = `<h2 id="modal-title">Git tiene cambios</h2><p>${escape(step.description)}</p><div class="dialog-actions"><button class="button quiet" data-close>Cancelar</button><button class="button primary" data-local-confirm="confirmed" data-local-confirm-step="git-clean">Continuar sabiendo que la versión podría no ser trazable</button></div>`;
  modal.showModal();
}
let error = '',
  pending = false,
  pendingControl = '',
  disconnected = true,
  selected = 'git-clean',
  poll: ReturnType<typeof setTimeout>;
let redraw: () => void = () => {};
let icon: (name: string) => string = () => '';
let escape: (value: string) => string = (value) => value;
let isLocal: () => boolean = () => false;
const cleared = new Set<string>();
const processLabels: Record<string, string> = {
  test: 'Test',
  install: 'Primera instalación',
  update: 'Actualización',
};
export function localContext() {
  return {
    branch: data?.checkout.branch || 'desconocida',
    running: Boolean(data?.application.running),
    busy: pending || data?.job?.status === 'running' || sequence.state().running,
    failed: data?.job?.status === 'failed',
    status: serverStatus(),
  };
}
export function setupLocal(options: {
  redraw: () => void;
  icon: (name: string) => string;
  escape: (value: string) => string;
  isLocal: () => boolean;
}) {
  ({ redraw, icon, escape, isLocal } = options);
  let size = '',
    timer: ReturnType<typeof setTimeout>;
  setupTerminal((cols, rows) => {
    const next = `${cols}/${rows}`;
    if (next === size) return;
    size = next;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!data) return;
      void fetch('/api/local/resize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': data.csrf },
        body: JSON.stringify({
          cols: String(Math.max(20, Math.min(300, cols))),
          rows: String(Math.max(2, Math.min(120, rows))),
        }),
      }).catch(() => {
        size = '';
      });
    }, 150);
  }, isLocal);
  void refreshLocal();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refreshLocal();
  });
}
export async function refreshLocal() {
  clearTimeout(poll);
  try {
    const response = await fetch('/api/local/state', { cache: 'no-store' });
    if (!response.ok) throw new Error('No se pudo consultar el asistente local.');
    const next: LocalState = await response.json();
    const changed = JSON.stringify(next) !== JSON.stringify(data) || Boolean(error);
    data = next;
    disconnected = false;
    error = '';
    if (!data.steps.some((s) => s.id === selected))
      selected = data.steps.find((s) => !s.completed)?.id || data.steps[0]?.id || '';
    if (
      changed &&
      isLocal() &&
      !document.querySelector('[data-deployment-form], [data-runtime-editor]')
    )
      redraw();
    updateServerControls();
  } catch {
    disconnected = true;
    error = 'No se puede conectar con el asistente. Arráncalo o comprueba su terminal.';
    if (isLocal() && !document.querySelector('[data-deployment-form], [data-runtime-editor]'))
      redraw();
    updateServerControls();
  } finally {
    poll = setTimeout(() => void refreshLocal(), data?.job?.status === 'running' ? 1000 : 2000);
  }
}
async function post(path: string, body: Record<string, string>) {
  if (pending || !data) return false;
  pending = true;
  pendingControl = path === 'control' ? body.action || '' : '';
  error = '';
  redraw();
  try {
    const response = await fetch(`/api/local/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': data.csrf },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo completar la solicitud.');
    await refreshLocal();
    return true;
  } catch (cause) {
    error = cause instanceof Error ? cause.message : 'Error de conexión.';
    return false;
  } finally {
    pending = false;
    pendingControl = '';
    if (isLocal()) redraw();
  }
}
const sequence = createPlanRunner({
  snapshot: () =>
    data
      ? {
          key: JSON.stringify([
            data.checkout.branch,
            data.process,
            data.checkout.revision,
            data.checkout.fingerprint,
          ]),
          steps: data.steps,
          job: data.job,
          error: disconnected ? 'Se perdió la conexión con el launcher.' : error || undefined,
        }
      : undefined,
  refresh: refreshLocal,
  execute: (step) => executeLocalStep(step.id),
  pauseReason: (step) => {
    if (step.id === 'git-clean' && data?.steps.find((s) => s.id === step.id)?.manual) {
      confirmDirtyGit();
      return 'Git tiene cambios. Confirma si quieres continuar con una versión que podría no ser trazable.';
    }
    if (data?.steps.find((s) => s.id === step.id)?.manual)
      return `Confirma «${step.title}» para continuar el plan.`;
    if (['smoke', 'accept'].includes(step.id) && !data?.application.running)
      return 'Enciende el servidor desde la cabecera para continuar el plan.';
    if (!['smoke', 'accept'].includes(step.id) && data?.application.running)
      return 'Apaga el servidor desde la cabecera para continuar el plan.';
    return undefined;
  },
  select: (step) => {
    selected = step.id;
  },
  changed: () => {
    if (isLocal()) redraw();
  },
});
const busy = () => pending || data?.job?.status === 'running' || isPlanRunning();
async function executeLocalStep(id: string) {
  if (id === 'runtime') {
    if (hasUnsavedConfiguration())
      throw new Error('Guarda los borradores antes de generar el runtime.');
    pending = true;
    redraw();
    try {
      await prepareRuntime('local');
    } finally {
      pending = false;
      redraw();
    }
  }
  return post('run', { step: id });
}
function applicationLink() {
  return !disconnected && data?.application.running && data.application.url
    ? `<a class="button quiet" href="${escape(data.application.url)}" target="_blank" rel="noopener noreferrer">${icon('external')}Abrir aplicación</a>`
    : '';
}
function serverStatus() {
  if (disconnected) return data ? 'Sin conexión' : 'Consultando…';
  if (data?.application.stopping || pendingControl === 'stop') return 'Apagando…';
  if (data?.application.starting || pendingControl === 'start') return 'Arrancando…';
  return data?.application.running ? 'Encendido' : 'Apagado';
}
function serverControls() {
  const running = Boolean(data?.application.running);
  const armed = data?.preparation.status === 'armed';
  const disabled = Boolean(busy()) || disconnected;
  return `<div class="local-controls"><button class="button quiet" data-local-refresh ${busy() ? 'disabled' : ''}>${icon('refresh')}Refrescar</button><button class="button quiet server-switch" role="switch" aria-label="Servidor local" aria-checked="${running}" data-local-control="${running ? 'stop' : 'start'}" ${disabled || (!running && !armed) ? 'disabled' : ''}><span class="switch-track" aria-hidden="true"></span>Servidor local: ${serverStatus()}</button>${!running && !armed ? `<button class="button quiet" data-local-control="start" data-local-force="true" ${disabled ? 'disabled' : ''}>${icon('play')}Forzar arranque</button>` : ''}${applicationLink()}</div><div class="server-preparation"><span class="badge ${armed ? 'ok' : 'warn'}">${armed ? 'ARMADO' : 'SIN VERIFICAR'}</span><span>${escape(disconnected ? 'No se puede confirmar el estado del servidor.' : data?.preparation.reason || 'Consultando preparación…')}</span>${running && data?.application.forced ? '<span>Arranque forzado.</span>' : ''}${data?.application.error ? `<span class="server-error" role="alert">${escape(data.application.error)}</span>` : ''}</div>`;
}
function updateServerControls() {
  if (!isLocal()) return;
  const controls = document.querySelector<HTMLElement>('[data-local-server-controls]');
  const html = serverControls();
  if (controls && controls.innerHTML !== html) {
    const focused = controls.contains(document.activeElement)
      ? (document.activeElement as HTMLButtonElement)
      : null;
    const selector =
      focused?.getAttribute('role') === 'switch'
        ? '[role="switch"]'
        : focused?.dataset.localForce
          ? '[data-local-force]'
          : focused?.dataset.localRefresh !== undefined
            ? '[data-local-refresh]'
            : '';
    controls.innerHTML = html;
    if (selector)
      controls.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
  }
  const status = document.querySelector<HTMLElement>('[data-local-server-status]');
  if (status) status.textContent = serverStatus();
}
function heading() {
  if (!data)
    return `<header class="workspace-heading local-heading"><div data-local-server-controls>${serverControls()}</div></header><div class="notice">${error || 'Consultando el checkout local…'}</div>`;
  const c = data.checkout;
  return `<header class="workspace-heading local-heading"><span class="field-label">CHECKOUT ACTUAL</span><div data-local-server-controls>${serverControls()}</div></header>
  <div class="target-strip"><div class="target-identity">${icon('monitor')}<div><strong>${escape(deploymentProfile('local').label || data.config?.project || 'Repositorio local')} <span class="badge accent">${escape(c.branch)}</span></strong><code>${escape(c.root)}</code></div></div><button class="button quiet branch-label" data-deployment-action="branch">${icon('branch')}${escape(c.branch)}</button></div>
  ${error ? `<div class="notice production" role="alert">${escape(error)}</div>` : ''}${c.error ? `<div class="notice production">${escape(c.error)}</div>` : c.branch === '(HEAD separado)' ? '<div class="notice production">Selecciona una rama Git antes de desplegar.</div>' : ''}`;
}
function processView() {
  if (!data) return '';
  const s = data.steps.find((s) => s.id === selected) || data.steps[0];
  if (!s) return '<div class="notice">No hay pasos disponibles para este proceso.</div>';
  const index = data.steps.indexOf(s);
  const next = s.completed ? data.steps[index + 1] : undefined;
  const blocked =
    data.steps.slice(0, index).some((s) => !s.completed) ||
    (['smoke', 'accept'].includes(s.id) ? !data.application.running : data.application.running);
  const privatePending = s.id === 'accept' && !data.config?.authConfigured;
  const count = data.steps.filter((s) => s.completed).length;
  const activeJob = data.job?.step === s.id ? data.job : null;
  return `<div class="overview"><div class="overview-cell"><div class="meta-label">${icon('branch')}Origen local</div><div class="meta-value">${escape(data.checkout.branch)} <span class="badge">${data.checkout.dirty ? 'Con cambios' : 'Limpio'}</span></div></div><div class="overview-cell"><div class="meta-label">${icon('file')}Revisión del checkout</div><div class="meta-value" title="${escape(data.checkout.revision)}"><code>${escape(data.checkout.sha.slice(0, 12))}${data.checkout.dirty ? '-dirty' : ''}</code></div></div><div class="overview-cell"><div class="meta-label">${icon('check')}Build verificado</div><div class="meta-value"><code>${data.built ? escape(data.built.revision.slice(0, 12)) + (data.built.revision.endsWith('-dirty') ? '-dirty' : '') : 'Pendiente'}</code></div></div></div>
  <div class="process-toolbar"><h2 class="section-title">Plan de ejecución <span class="badge">${data.steps.length} pasos</span></h2><div class="segmented" aria-label="Proceso local">${Object.entries(
    processLabels,
  )
    .map(
      ([key, label]) =>
        `<button data-local-process="${key}" aria-pressed="${data!.process === key}" class="${data!.process === key ? 'active' : ''}" ${busy() ? 'disabled' : ''}>${label}</button>`,
    )
    .join(
      '',
    )}</div><button type="button" class="button primary" data-local-plan="${sequence.state().running ? 'stop' : 'start'}" ${!sequence.state().running && (busy() || disconnected || Boolean(data.checkout.error) || data.checkout.branch === '(HEAD separado)' || hasUnsavedConfiguration()) ? 'disabled' : ''}>${icon(sequence.state().running ? 'stop' : 'play')}${sequence.state().running ? 'Detener secuencia' : sequence.state().status === 'waiting' ? 'Continuar plan' : 'Ejecutar plan'}</button></div>
  ${sequence.state().message ? `<p class="notice ${sequence.state().status === 'failed' ? 'production' : ''}" role="${sequence.state().status === 'failed' ? 'alert' : 'status'}">${escape(sequence.state().message)}</p>` : ''}
  <div class="plan-grid"><section class="panel"><div class="panel-heading"><span>${processLabels[data.process]}</span><span>EJECUCIÓN LOCAL</span></div><div class="step-list">${data.steps.map((step, i) => `<button class="step ${step.id === s.id ? 'selected' : ''} ${step.completed?.skipped ? 'skipped' : step.completed ? 'done' : ''}" data-local-step="${step.id}" aria-current="${step.id === s.id ? 'step' : 'false'}"><span class="step-number">${step.completed?.skipped ? icon('chevron') : step.completed ? icon('check') : String(i + 1).padStart(2, '0')}</span><span class="step-text"><strong>${escape(step.title)}</strong><small>${step.completed ? (step.completed.skipped ? 'Omitido por el usuario' : step.completed.manual ? 'Confirmado por el usuario' : 'Completado') : step.manual ? 'Confirmación del usuario' : data!.job?.status === 'running' && data!.job.step === step.id ? 'En ejecución…' : 'Comando / comprobación'}</small></span>${icon(step.id === s.id ? 'chevron' : step.manual ? 'external' : 'terminal')}</button>`).join('')}</div><div class="plan-foot"><p><span>Progreso</span><span>${count} / ${data.steps.length}</span></p><progress class="progress-track" value="${count}" max="${data.steps.length}" aria-label="Progreso local"></progress><p>Se conserva en el servidor hasta reiniciarlo</p></div></section>
  <section class="panel"><div class="panel-heading"><span>Detalle del paso</span><span class="badge ${s.manual ? 'warn' : 'accent'}">${s.manual ? 'MANUAL' : 'AUTOMÁTICO'}</span></div><div class="detail-body"><div class="step-kicker">PASO ${String(index + 1).padStart(2, '0')} / ${String(data.steps.length).padStart(2, '0')}</div><h2>${escape(s.title)}</h2><p class="detail-description">${escape(s.description)}</p>${renderStepOperations(s.operations, escape)}${s.checks.map((check) => `<div class="check-row">${icon(s.completed && !s.completed.skipped ? 'check' : 'info')}${escape(check)}<span class="badge">${s.completed ? (s.completed.skipped ? 'omitido' : s.completed.manual ? 'manual' : 'correcto') : 'por comprobar'}</span></div>`).join('')}
  <div class="command-block"><div class="command-label"><span>Operación del asistente</span><span>${s.manual ? 'MANUAL' : 'REAL'}</span></div><code><span class="prompt">${s.manual ? '↗' : '$'}</span>${escape(s.command)}</code></div>
  ${activeJob?.status === 'failed' ? `<div class="notice production" role="alert">${escape(activeJob.error || 'El paso ha fallado.')}</div>` : blocked ? `<div class="notice">${data.application.running && !['smoke', 'accept'].includes(s.id) ? 'Apaga el servidor desde la cabecera para continuar.' : ['smoke', 'accept'].includes(s.id) && !data.application.running ? 'Enciende el servidor desde la cabecera para comprobarlo.' : 'Completa los pasos anteriores para habilitar este paso.'}</div>` : ''}
  ${privatePending ? '<div class="notice">Para aceptar el flujo privado, configura OAuth y los secretos y vuelve a arrancar la aplicación.</div>' : ''}<div class="detail-actions">${next ? `<button class="button primary" data-local-step="${next.id}" ${busy() ? 'disabled' : ''}>${icon('chevron')}Ir al siguiente paso</button>` : ''}<button class="button ${s.completed ? 'quiet' : 'primary'} ${busy() ? 'running' : ''}" data-local-run="${s.id}" ${busy() || blocked || privatePending || Boolean(data.checkout.error) || Boolean(data.checkout.error) || data.checkout.branch === '(HEAD separado)' ? 'disabled' : ''}>${icon(busy() ? 'refresh' : s.manual ? 'check' : 'play')}${busy() ? 'Operación en curso…' : s.completed ? 'Repetir paso' : s.manual ? 'Revisar y confirmar' : 'Ejecutar este paso'}</button><button class="button quiet" data-local-skip="${s.id}" ${busy() || disconnected || s.completed?.skipped ? 'disabled' : ''}>${icon('chevron')}Saltar paso</button>${applicationLink()}</div><div class="workflow-note">${icon('lock')}Edita y desbloquea el almacén unificado en Secretos antes de arrancar.</div></div></section></div>`;
}
function configView() {
  return (
    (data?.runtimeGenerationError
      ? `<p class="notice" role="alert">${escape(data.runtimeGenerationError)}</p>`
      : '') +
    (data?.runtimeGeneration
      ? `<section class="panel"><div class="panel-heading"><span>Runtime local seleccionado</span><span class="badge">${data.runtimeGeneration.count} secretos</span></div><div class="detail-body"><p>Resultado efectivo: <code>${escape(data.runtimeGeneration.runtimeFile)}</code></p><p>Sobre del servidor: <code>${escape(data.runtimeGeneration.secretFile)}</code></p><p>Encender y apagar reutiliza esta generación. Los cambios en configuración o secretos se aplican al generar otra.</p></div></section>`
      : '') +
    renderRuntimeConfiguration('local', Boolean(busy()) || Boolean(data?.application.running)) +
    renderDeploymentConfiguration(
      'local',
      {},
      Boolean(busy()) || Boolean(data?.application.running),
    )
  );
}
function verificationView() {
  if (!data) return '';
  const state = data;
  return `<section class="panel local-verification"><div class="panel-heading"><span>Comprobar la aplicación encendida</span><span>DESPUÉS DEL ARRANQUE</span></div><div class="detail-body"><p>Smoke y aceptación se realizan después de encender el servidor; no forman parte de la preparación.</p>${state.verification.map((step) => `<div class="check-row"><span>${escape(step.title)}</span><span class="badge ${step.completed?.skipped ? 'warn' : step.completed ? 'ok' : ''}">${step.completed?.skipped ? 'Omitido' : step.completed ? 'Completado' : 'Pendiente'}</span><button class="button quiet" data-local-run="${step.id}" ${busy() || !state.application.running || (step.id === 'accept' && (!state.verification[0]?.completed || state.verification[0]?.completed?.skipped || state.runtimeGeneration?.publicOnly || !state.config?.authConfigured)) ? 'disabled' : ''}>${icon(step.manual ? 'check' : 'play')}${step.manual ? 'Revisar y confirmar' : 'Ejecutar smoke'}</button><button class="button quiet" data-local-skip="${step.id}" ${busy() || disconnected || step.completed?.skipped ? 'disabled' : ''}>${icon('chevron')}Saltar paso</button></div>${renderStepOperations(step.operations, escape)}`).join('')}${state.job?.status === 'failed' && ['smoke', 'accept'].includes(state.job.step) ? `<div class="notice production" role="alert">${escape(state.job.error || 'La comprobación falló.')}</div>` : ''}</div></section>`;
}
function secretsView() {
  return renderLocalVault();
}
function historyView() {
  return `<h2 class="section-title">Historial local</h2><section class="panel">${
    data?.history.length
      ? `<table class="history-table"><thead><tr><th>Hora</th><th>Proceso / paso</th><th>Resultado</th></tr></thead><tbody>${[
          ...data.history,
        ]
          .reverse()
          .map(
            (job) =>
              `<tr><td>${escape(new Date(job.startedAt).toLocaleTimeString('es-ES'))}</td><td>${escape(processLabels[job.process!] || 'Control')} / ${escape(job.step)}</td><td><span class="badge ${job.status === 'passed' ? 'ok' : 'warn'}">${job.status === 'skipped' ? 'Omitido' : job.status === 'passed' ? 'Completado' : 'Falló'}</span>${job.error ? `<small>${escape(job.error)}</small>` : ''}</td></tr>`,
          )
          .join('')}</tbody></table>`
      : '<div class="empty-state">Todavía no has ejecutado pasos locales.</div>'
  }</section>`;
}
export function renderLocal(view: string) {
  return (
    heading() +
    (
      { process: processView, config: configView, secrets: secretsView, history: historyView }[
        view
      ] || processView
    )() +
    (view === 'process' && data?.process !== 'test' ? verificationView() : '')
  );
}
export function localConsole(tab: string) {
  if (tab === 'output')
    return '<div id="local-terminal" aria-label="Terminal de salida local"></div>';
  const logs =
    tab === 'checks'
      ? data?.steps.map((s) => ({
          time: '',
          text: `${s.completed?.skipped ? '↷' : s.completed ? '✓' : '·'} ${s.title}: ${s.completed ? (s.completed.skipped ? 'omitido por el usuario' : s.completed.manual ? 'confirmación del usuario' : 'completado') : 'pendiente'}`,
          kind: s.completed?.skipped ? 'warn' : s.completed ? 'success' : '',
        }))
      : tab === 'activity'
        ? data?.history.map((job) => ({
            time: new Date(job.startedAt).toLocaleTimeString('es-ES'),
            text: `${job.step}: ${job.status}${job.error ? ' · ' + job.error : ''}`,
            kind: job.status === 'failed' ? 'warn' : '',
          }))
        : data?.logs;
  return (
    (logs || [])
      .filter((l) => !cleared.has(l.time + l.text))
      .map(
        (l) =>
          `<div class="log-line"><span class="log-time">${escape(l.time)}</span><span class="log-text ${escape(l.kind)}">${escape(l.text)}</span></div>`,
      )
      .join('') ||
    '<div class="log-line"><span class="log-text">Sin salida. Ejecuta un paso para ver su resultado.</span></div>'
  );
}
export function clearLocalConsole() {
  for (const l of data?.logs || []) cleared.add(l.time + l.text);
  clearTerminal(data?.terminal);
}
export function mountLocalTerminal() {
  mountTerminal(data?.terminal);
}
export async function localClick(button: HTMLButtonElement): Promise<boolean> {
  const d = button.dataset;
  try {
    if (d.localPlan) {
      if (d.localPlan === 'stop') sequence.stop();
      else if (!busy() && !hasUnsavedConfiguration()) {
        if (sequence.state().status === 'waiting') await sequence.resume();
        else await sequence.start();
      }
      return true;
    }
    if (d.localRefresh !== undefined) {
      await refreshLocal();
      return true;
    }
    if (d.localStep) {
      selected = d.localStep;
      redraw();
      return true;
    }
    if (d.localProcess) {
      if (busy()) return true;
      sequence.reset();
      selected = d.localProcess === 'test' ? 'prepare' : 'git-clean';
      await post('process', { process: d.localProcess });
      return true;
    }
    if (d.localControl) {
      if (busy()) return true;
      if (d.localControl === 'start') await activateLocalRuntime(data?.runtimeGeneration);
      if (
        await post('control', {
          action: d.localControl,
          ...(d.localForce ? { force: 'true' } : {}),
        })
      )
        await sequence.resume();
      return true;
    }
    if (d.localRun) {
      if (busy()) return true;
      if (d.localRun === 'git-clean' && data?.steps.find((s) => s.id === 'git-clean')?.manual) {
        confirmDirtyGit();
      } else if (d.localRun === 'accept') {
        const modal = document.querySelector<HTMLDialogElement>('#modal')!;
        modal.innerHTML =
          '<h2 id="modal-title">Aceptación funcional</h2><p>Comprueba en la aplicación login, nota, fichero y HMAC. Detén y arranca el proceso propio desde el asistente y comprueba persistencia, logout y nuevo login antes de confirmar.</p><div class="dialog-actions"><button class="button quiet" data-close>Cancelar</button><button class="button primary" data-local-confirm="verified" data-local-confirm-step="accept">He comprobado el flujo y la persistencia</button></div>';
        modal.showModal();
      } else await executeLocalStep(d.localRun);
      return true;
    }
    if (d.localSkip) {
      if (busy()) return true;
      if (d.localSkip === 'git-clean' && data?.steps.find((s) => s.id === 'git-clean')?.manual) {
        confirmDirtyGit(true);
        return true;
      }
      if (await post('skip', { step: d.localSkip })) {
        const index = data!.steps.findIndex((step) => step.id === d.localSkip);
        if (index >= 0) selected = data!.steps[index + 1]?.id || d.localSkip;
        redraw();
        if (sequence.state().status === 'waiting') await sequence.resume();
        else sequence.reset();
      }
      return true;
    }
    if (d.localConfirm && d.localConfirmStep) {
      document.querySelector<HTMLDialogElement>('#modal')!.close();
      const reviewed = d.localConfirmStep === 'git-clean' ? gitConfirmation : undefined;
      gitConfirmation = undefined;
      if (d.localConfirmStep === 'git-clean' && !reviewed)
        throw new Error('Vuelve a revisar el estado de Git.');
      if (
        await post(reviewed?.skip ? 'skip' : 'run', {
          step: d.localConfirmStep,
          confirmation: d.localConfirm,
          ...(reviewed ? { review: reviewed.review } : {}),
        })
      ) {
        if (reviewed?.skip) selected = data?.steps[1]?.id || 'git-clean';
        await sequence.resume();
      }
      return true;
    }
    return false;
  } catch (cause) {
    error = cause instanceof Error ? cause.message : 'No se pudo preparar el runtime local.';
    pending = false;
    redraw();
    return true;
  }
}
