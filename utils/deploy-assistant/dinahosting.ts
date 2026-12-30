import { renderRuntimeConfiguration, hasUnsavedConfiguration } from './configuration.js';
import { prepareRuntime } from './runtime-export.js';
import { deploymentError, reapplyDeployment, renewDeploymentAccess } from './deployment.js';
import { setupTerminal, mountTerminal, clearTerminal, type TerminalStream } from './terminal.js';
import {
  renderConfigurationPaths,
  renderStepOperations,
  type ConfigurationPaths,
} from './local.js';
import { unifiedSource } from './secret-source.js';
import { createPlanRunner, isPlanRunning } from './plan-runner.js';
import { obsoleteRuntimeKeyNames } from './runtime-key-cleanup.mjs';
type Target = {
  id: string;
  name: string;
  branch: string;
  environment: string;
  host: string;
  port: string;
  remoteDir: string;
  url: string;
  fingerprint: string;
  secretFile: string;
  hasCredentials: boolean;
};
type Job = {
  id?: string;
  step: string;
  status: string;
  error: string | null;
  startedAt: string;
  process?: string;
  target?: string;
};
type Step = {
  id: string;
  title: string;
  description: string;
  checks: string[];
  operations?: string[];
  command: string;
  manual?: boolean;
  review?: string;
  completed: null | { time: string; manual: boolean; skipped?: boolean };
};
type State = {
  runtimeGeneration?: {
    generation: string;
    runtimeFile: string;
    keyEnv: string;
    uploaded: boolean;
    passengerConfigured?: boolean;
  } | null;
  csrf: string;
  checkout: { branch: string; revision: string; fingerprint?: string; error: string | null };
  process: string;
  targets: Target[];
  selected: string;
  steps: Step[];
  job: Job | null;
  secretsBusy?: boolean;
  built: null | { project: string; environment: string; revision: string; files: number };
  config: null | {
    providers: Record<string, string>;
    requiredSecrets: string[];
    paths?: ConfigurationPaths;
  };
  comparison: null | {
    id: string;
    entries: {
      path: string;
      size: number;
      action: 'create' | 'replace' | 'same' | 'extra';
      type?: 'file' | 'link';
    }[];
  };
  removal?: null | {
    id: string;
    root: string;
    usable: boolean;
    entries: { path: string; type: string; size: number; deleted: boolean; error?: string }[];
    remainingVerified?: boolean;
    remaining?: { path: string; type: string; size: number; error?: string }[];
  };
  progress: null | { done: number; total: number; deleted?: number; failed?: number };
  logs: { time: string; text: string; kind: string }[];
  history: Job[];
  terminal: TerminalStream;
  runtimeCleanup?: {
    job?: string;
    kept: string;
    removed: string[];
    keyGenerations?: string[];
    verified: boolean;
    remaining: { path: string; error: string }[];
  } | null;
};
let data: State | null = null;
let selectedStep = 'git-clean',
  pending = false,
  error = '',
  view = 'process';
let redraw: () => void,
  active: () => boolean,
  icon: (name: string) => string,
  escape: (value: string) => string;
let changeView: (view: 'config' | 'process') => void;
let poll: ReturnType<typeof setTimeout>;
let refreshInFlight: Promise<void> | undefined;
let removalConfirmation: { plan: string; target: string; root: string } | undefined;
let maintenancePlan: string | undefined;
let gitConfirmation: { review: string; skip: boolean } | undefined;
let runtimeKeyCleanupJob = '',
  runtimeKeyCleanupRequested = '',
  runtimeKeyCleanupComplete = false,
  runtimeKeyCleanupNotice = '';
function confirmDirtyGit(skip = false) {
  const step = data?.steps.find((step) => step.id === 'git-clean');
  if (!step?.review) throw new Error('Refresca la comprobación de Git.');
  gitConfirmation = { review: step.review, skip };
  const dialog = document.querySelector<HTMLDialogElement>('#modal')!;
  dialog.innerHTML = `<h2 id="modal-title">Git tiene cambios</h2><p>${escape(step.description)}</p><div class="dialog-actions"><button class="button quiet" data-close>Cancelar</button><button class="button primary" data-dinahosting-action="confirm" data-dinahosting-confirm-step="git-clean">Continuar sabiendo que la versión podría no ser trazable</button></div>`;
  dialog.showModal();
}
const target = () => data?.targets.find((t) => t.id === data?.selected);
const busy = () =>
  pending || data?.secretsBusy || data?.job?.status === 'running' || isPlanRunning();
const labels: Record<string, string> = {
  test: 'Test',
  install: 'Primera instalación',
  update: 'Actualización',
  uninstall: 'Desinstalación',
};
export function dinahostingContext() {
  return {
    id: target()?.id || '',
    branch: data?.checkout.branch || 'desconocida',
    name: target()?.name || 'Sin instalación',
    busy: busy(),
    failed: data?.job?.status === 'failed',
  };
}
export function refreshDinahosting(): Promise<void> {
  refreshInFlight ??= readDinahostingState().finally(() => {
    refreshInFlight = undefined;
  });
  return refreshInFlight;
}
async function cleanRuntimeKeys(next: State) {
  const names = obsoleteRuntimeKeyNames(next);
  if (!names.length) {
    runtimeKeyCleanupNotice = '';
    return;
  }
  const job = next.job?.id;
  if (!job || runtimeKeyCleanupJob === job) return;
  runtimeKeyCleanupComplete = false;
  try {
    const source = unifiedSource();
    if (source.unlocked()) {
      const stored = new Set(source.names());
      if (!names.some((name) => stored.has(name))) {
        runtimeKeyCleanupJob = job;
        runtimeKeyCleanupComplete = true;
        runtimeKeyCleanupNotice = '';
        return;
      }
    }
    if (runtimeKeyCleanupRequested !== job) {
      runtimeKeyCleanupNotice =
        'Puedes retirar del almacén unificado las claves de los runtimes eliminados.';
      return;
    }
    const response = await fetch('/api/dinahosting/clean-runtime-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': next.csrf },
      body: JSON.stringify({}),
    });
    const result = await response.json();
    if (!response.ok) {
      if (['VAULT_LOCKED', 'VAULT_DIRTY'].includes(result.code)) {
        runtimeKeyCleanupNotice =
          'Desbloquea el almacén unificado y guarda los cambios pendientes para retirar las claves obsoletas.';
        return;
      }
      throw new Error(result.error || 'No se pudieron retirar las claves obsoletas.');
    }
    const removed: number = result.removed || 0;
    await source.sync();
    runtimeKeyCleanupJob = job;
    runtimeKeyCleanupComplete = true;
    runtimeKeyCleanupNotice =
      removed === 1
        ? 'Se retiró 1 clave obsoleta del almacén unificado.'
        : removed
          ? `Se retiraron ${removed} claves obsoletas del almacén unificado.`
          : '';
  } catch {
    runtimeKeyCleanupJob = job;
    runtimeKeyCleanupNotice =
      'Queda pendiente retirar las claves del almacén unificado. Recarga su fichero y vuelve a retirar las claves.';
  }
}
async function readDinahostingState() {
  clearTimeout(poll);
  try {
    const response = await fetch('/api/dinahosting/state', { cache: 'no-store' });
    if (!response.ok) throw new Error();
    const next: State = await response.json();
    const changed = JSON.stringify(next) !== JSON.stringify(data) || Boolean(error);
    data = next;
    error = '';
    const previousNotice = runtimeKeyCleanupNotice;
    await cleanRuntimeKeys(next);
    if (!data.steps.some((s) => s.id === selectedStep)) selectedStep = data.steps[0]?.id || '';
    // Do not replace an open configuration form while the user types credentials.
    if (
      (changed || previousNotice !== runtimeKeyCleanupNotice) &&
      active() &&
      !document.querySelector('[data-deployment-form], [data-runtime-editor]')
    )
      redraw();
  } catch {
    error = 'No se puede conectar con el asistente Dinahosting.';
    if (active() && !document.querySelector('[data-deployment-form], [data-runtime-editor]'))
      redraw();
  } finally {
    poll = setTimeout(
      () => void refreshDinahosting(),
      data?.job?.status === 'running' ? 1000 : 5000,
    );
  }
}
async function post(path: string, body: Record<string, string>) {
  if (pending || !data) return false;
  pending = true;
  error = '';
  try {
    const response = await fetch(`/api/dinahosting/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': data.csrf },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo completar la operación.');
    if (path === 'run' && body.step === 'prune-runtime' && typeof result.job === 'string')
      runtimeKeyCleanupRequested = result.job;
    // Drain any poll begun before the mutation, then read the resulting server state.
    await refreshInFlight;
    await refreshDinahosting();
    return true;
  } catch (cause) {
    error = cause instanceof Error ? cause.message : 'Error de conexión.';
    return false;
  } finally {
    pending = false;
    if (active() && !document.querySelector('[data-deployment-form], [data-runtime-editor]'))
      redraw();
  }
}
const sequence = createPlanRunner({
  snapshot: () =>
    data
      ? {
          key: JSON.stringify([
            data.checkout.branch,
            data.process,
            data.selected,
            data.checkout.revision,
            data.checkout.fingerprint,
          ]),
          steps: data.steps,
          job: data.job,
          error: error || data.checkout.error || undefined,
        }
      : undefined,
  refresh: refreshDinahosting,
  execute: (step) => executeStep(step.id),
  pauseReason: (step) => {
    if (step.id === 'git-clean' && data?.steps.find((s) => s.id === step.id)?.manual) {
      confirmDirtyGit();
      return 'Git tiene cambios. Confirma si quieres continuar con una versión que podría no ser trazable.';
    }
    return data?.steps.find((s) => s.id === step.id)?.manual || step.id === 'remove'
      ? `Revisa y confirma «${step.title}» para continuar el plan.`
      : undefined;
  },
  select: (step) => {
    selectedStep = step.id;
  },
  changed: () => {
    if (active()) redraw();
  },
});
async function renewSftpAccess(id: string) {
  if (
    ![
      'connect',
      'compare',
      'maintenance',
      'upload',
      'passenger',
      'block-http',
      'inventory',
      'remove',
      'prune-runtime',
    ].includes(id)
  )
    return;
  if (hasUnsavedConfiguration())
    throw new Error('Guarda los borradores antes de renovar el acceso SFTP.');
  // Uninstall may already have removed private runtime YAML. A live SFTP session
  // is enough to enumerate the remaining entries; do not revalidate that runtime.
  if (data?.process === 'uninstall' && target()?.hasCredentials) return;
  if (!unifiedSource().unlocked()) {
    if (!target()?.hasCredentials)
      throw new Error(
        'Desbloquea el almacén unificado y repite el paso para renovar la sesión SFTP. Se conserva el progreso del plan.',
      );
    return;
  }
  pending = true;
  error = '';
  try {
    await renewDeploymentAccess();
    await refreshInFlight;
    await refreshDinahosting();
  } finally {
    pending = false;
    redraw();
  }
}
async function executeStep(id: string) {
  await renewSftpAccess(id);
  if (id === 'upload') {
    const plan = data?.comparison?.id;
    if (!plan) throw new Error('Compara el paquete y confirma mantenimiento antes de subir.');
    return post('run', { step: id, plan });
  }
  if (id === 'passenger') {
    const generation = data?.runtimeGeneration;
    if (!generation?.uploaded) throw new Error('Publica primero la generación del runtime.');
    return post('run', {
      step: id,
      generation: generation.generation,
    });
  }
  if (id === 'runtime') {
    if (hasUnsavedConfiguration())
      throw new Error('Guarda la configuración antes de generar el runtime.');
    pending = true;
    error = '';
    redraw();
    try {
      await prepareRuntime('dinahosting');
    } finally {
      pending = false;
      redraw();
    }
  }
  return post('run', { step: id });
}
const needsRemovalInventory = () =>
  data?.process === 'uninstall' &&
  !data.removal?.usable &&
  Boolean(data.steps.find((step) => step.id === 'inventory')?.completed) &&
  !data.steps.find((step) => step.id === 'remove')?.completed;
async function retryRemoval() {
  if (data?.process !== 'uninstall' || !target()) return;
  sequence.reset();
  removalConfirmation = undefined;
  selectedStep = 'inventory';
  error = '';
  redraw();
  try {
    await executeStep('inventory');
  } catch (cause) {
    error =
      cause instanceof Error ? cause.message : 'No se pudo volver a enumerar el contenido SFTP.';
    redraw();
  }
}
const action = (mode: string, label: string, glyph: string, disabled = false, primary = false) =>
  `<button type="button" class="button ${primary ? 'primary' : 'quiet'}" data-dinahosting-action="${mode}" ${busy() || disabled ? 'disabled' : ''}>${icon(glyph)}${label}</button>`;
function configView() {
  return (
    renderRuntimeConfiguration('dinahosting', Boolean(busy())) +
    `<div class="detail-actions">${target() ? action('probe', 'Consultar huella SSH', 'key') : ''}${target() ? action('forget', 'Olvidar credenciales de sesión', 'lock', !target()!.hasCredentials) : ''}</div>`
  );
}
function comparisonView() {
  const rows = data?.comparison?.entries;
  if (!rows) return '';
  const count = (action: string) => rows.filter((e) => e.action === action).length;
  const extraCount = count('extra');
  return `<section class="panel dh-comparison"><div class="panel-heading"><span>Plan de subida y revisión SFTP</span><span>${count('create')} nuevos · ${count('replace')} reemplazos · ${count('same')} iguales · ${extraCount} extra</span></div><div class="dh-file-list"><table class="history-table"><thead><tr><th>Archivo</th><th>Acción</th><th>Bytes</th></tr></thead><tbody>${rows.map((e) => `<tr><td><code>${escape(e.path)}</code></td><td><span class="badge ${e.action === 'same' ? 'ok' : 'warn'}">${e.action === 'extra' ? (e.type === 'link' ? 'Enlace extra · revisar' : 'Fichero extra · revisar') : { create: 'Crear', replace: 'Reemplazar', same: 'Sin cambios' }[e.action] || ''}</span></td><td>${e.size}</td></tr>`).join('')}</tbody></table></div>${extraCount ? `<p class="notice production" role="status">Se detectaron ${extraCount} ficheros o enlaces públicos fuera del paquete. La confirmación de Activar mantenimiento autoriza su eliminación después de verificar la subida.</p>` : '<p class="workflow-note">No se encontraron ficheros públicos fuera del paquete.</p>'}<p class="workflow-note">La comprobación solo enumera nombres y tamaños: no descarga ni borra extras. Excluye rutas ocultas/privadas (incluido .local), el directorio configurado de ficheros si está dentro de la carpeta de aplicación, datos, secretos, tmp/ de Passenger y carpetas comunes de usuario (uploads, photos, fotos, images, media, storage).</p></section>`;
}
function removalView() {
  const plan = data?.removal;
  if (!plan)
    return '<div class="notice">Ejecuta «Enumerar todo el contenido SFTP» para revisar la lista antes de borrar.</div>';
  const remaining = plan.remaining;
  const summary = remaining
    ? `<div class="notice ${remaining.length || !plan.remainingVerified ? 'production' : ''}" role="status"><strong>${plan.remainingVerified ? `Pendientes de borrar: ${remaining.length}` : 'No se pudo verificar el inventario final'}</strong><p>${plan.remainingVerified ? 'Listado consultado después del intento de borrado.' : 'Estas entradas no tienen eliminación confirmada; pueden quedar otros archivos. Vuelve a enumerar al recuperar la conexión.'}</p>${remaining.length ? `<ul>${remaining.map((entry) => `<li><code>${escape(entry.path)}${entry.type === 'directory' ? '/' : ''}</code> · ${escape(entry.error || 'Sin eliminación confirmada; revisar el inventario.')}</li>`).join('')}</ul>` : ''}</div>`
    : '';
  return `<section class="panel dh-comparison"><div class="panel-heading"><span>Inventario de borrado · ${plan.entries.length} entradas</span><span>${plan.entries.filter((entry) => entry.deleted).length} eliminadas</span></div><p class="workflow-note">${escape(target()?.host || '')}:${escape(target()?.port || '')} · ${escape(target()?.environment || '')} · <code>${escape(plan.root)}</code></p>${summary}<div class="dh-file-list"><table class="history-table"><thead><tr><th>Ruta relativa</th><th>Tipo</th><th>Bytes</th><th>Estado</th></tr></thead><tbody>${plan.entries.map((entry) => `<tr><td><code>${escape(entry.path)}${entry.type === 'directory' ? '/' : ''}</code></td><td>${{ directory: 'Carpeta', file: 'Fichero', link: 'Enlace' }[entry.type] || ''}</td><td>${entry.size}</td><td>${entry.deleted ? 'Eliminado' : `Pendiente${entry.error ? ' · ' + escape(entry.error) : ''}`}</td></tr>`).join('')}</tbody></table></div><p class="workflow-note">${plan.entries.length ? 'El borrado es irreversible e incluye datos, archivos ocultos y secretos remotos. Los enlaces se eliminan sin seguirlos. Si falla una entrada, se registra y se continúa con las demás; .htaccess se conserva mientras proteja contenido pendiente.' : 'El inventario inicial está vacío.'} La carpeta raíz se conserva. La base de datos y la aplicación del panel se retiran manualmente.</p>${needsRemovalInventory() ? `<div class="notice production"><p>El inventario anterior ya no permite borrar. Vuelve a enumerar los restos y revisa una lista nueva antes de confirmar.</p>${action('retry-removal', 'Volver a enumerar para reintentar', 'refresh')}</div>` : ''}</section>`;
}
function processView(profileError = deploymentError('dinahosting')) {
  if (!data) return '';
  const index = Math.max(
      0,
      data.steps.findIndex((s) => s.id === selectedStep),
    ),
    step = data.steps[index];
  if (!step) return '<div class="notice">No hay pasos disponibles para este proceso.</div>';
  const next = step.completed ? data.steps[index + 1] : undefined;
  const blocked = data.steps.slice(0, index).some((s) => !s.completed),
    count = data.steps.filter((s) => s.completed).length;
  return `<div class="overview"><div class="overview-cell"><div class="meta-label">Origen local</div><div class="meta-value">${escape(data.checkout.branch)}</div></div><div class="overview-cell"><div class="meta-label">Revisión actual</div><code>${escape(data.checkout.revision)}</code></div><div class="overview-cell"><div class="meta-label">${data.process === 'uninstall' ? 'Carpeta a vaciar' : 'Paquete verificado'}</div><code>${escape(data.process === 'uninstall' ? target()?.remoteDir || 'Pendiente' : data.built?.revision || 'Pendiente')}</code></div></div>
  <div class="process-toolbar"><h2 class="section-title">Plan de ejecución <span class="badge">${data.steps.length} pasos</span></h2><div class="segmented" aria-label="Proceso Dinahosting">${Object.entries(
    labels,
  )
    .map(
      ([value, label]) =>
        `<button class="${data?.process === value ? 'active' : ''}" data-dinahosting-process="${value}" ${busy() ? 'disabled' : ''}>${label}</button>`,
    )
    .join(
      '',
    )}</div><button type="button" class="button primary" data-dinahosting-action="${sequence.state().running ? 'stop-plan' : 'run-plan'}" ${!sequence.state().running && (busy() || !target() || Boolean(data.checkout.error) || data.checkout.branch === '(HEAD separado)' || (data.checkout.branch === 'main' ? 'main' : 'dev') !== target()?.environment || hasUnsavedConfiguration()) ? 'disabled' : ''}>${icon(sequence.state().running ? 'stop' : 'play')}${sequence.state().running ? 'Detener secuencia' : sequence.state().status === 'waiting' ? 'Continuar plan' : 'Ejecutar plan'}</button></div>
  ${sequence.state().message ? `<p class="notice ${sequence.state().status === 'failed' ? 'production' : ''}" role="${sequence.state().status === 'failed' ? 'alert' : 'status'}">${escape(sequence.state().message)}</p>` : ''}
  <section class="panel dh-session-access"><div class="panel-heading"><span>Acceso SFTP de esta sesión</span><span>${profileError ? 'REVISAR' : target() ? 'APLICADO' : 'PENDIENTE'}</span></div><p class="workflow-note">Aplica a esta sesión el acceso SFTP definido en la configuración y resuelve sus referencias desde el almacén unificado. No modifica el YAML ni guarda secretos. Si falta una entrada, corrígela en Secretos y vuelve a intentarlo.</p>${profileError ? `<p class="notice production" role="alert">${escape(profileError)}</p>` : ''}<div class="detail-actions">${action('apply-profile', target() ? 'Volver a aplicar acceso' : 'Aplicar acceso a esta sesión', 'refresh')}</div></section>
  <div class="plan-grid"><section class="panel"><div class="panel-heading"><span>${labels[data.process]}</span><span>${target() ? 'SFTP' : 'ACCESO SFTP PENDIENTE'}</span></div><div class="step-list">${data.steps.map((s, i) => `<button class="step ${i === index ? 'selected' : ''} ${s.completed?.skipped ? 'skipped' : s.completed ? 'done' : ''}" data-dinahosting-step="${s.id}"><span class="step-number">${s.completed?.skipped ? icon('chevron') : s.completed ? icon('check') : String(i + 1).padStart(2, '0')}</span><span class="step-text"><strong>${escape(s.title)}</strong><small>${s.completed ? (s.completed.skipped ? 'Omitido por el usuario' : s.completed.manual ? 'Confirmado por el usuario' : 'Completado') : s.manual ? 'Confirmación del usuario' : 'Comando / comprobación'}</small></span>${icon(s.manual ? 'external' : 'chevron')}</button>`).join('')}</div><div class="plan-foot"><p><span>Progreso</span><span>${count} / ${data.steps.length}</span></p><progress class="progress-track" value="${count}" max="${data.steps.length}" aria-label="Progreso Dinahosting"></progress><p>Se conserva en el servidor hasta reiniciarlo</p></div></section>
  <section class="panel"><div class="panel-heading"><span>Detalle del paso</span><span class="badge">${step.manual ? 'MANUAL' : 'AUTOMÁTICO'}</span></div><div class="detail-body"><div class="step-kicker">PASO ${String(index + 1).padStart(2, '0')} / ${data.steps.length}</div><h2>${escape(step.title)}</h2><p class="detail-description">${escape(step.description)}</p>${renderStepOperations(step.operations, escape)}${step.checks.map((check) => `<div class="check-row">${icon(step.completed && !step.completed.skipped ? 'check' : 'info')}${escape(check)}<span class="badge">${step.completed ? (step.completed.skipped ? 'omitido' : step.completed.manual ? 'manual' : 'correcto') : 'por comprobar'}</span></div>`).join('')}<div class="command-block"><div class="command-label">OPERACIÓN DEL ASISTENTE · REAL</div><code>${escape(step.command)}</code></div>${blocked ? '<div class="notice">Completa los pasos anteriores para habilitar este paso.</div>' : ''}${data.progress && busy() ? `<p role="status">${data.process === 'uninstall' ? 'Entradas procesadas' : 'Archivos'}: ${data.progress.done} / ${data.progress.total}${data.progress.deleted !== undefined ? ` · ${data.progress.deleted} eliminadas · ${data.progress.failed ?? 0} pendientes` : ''}</p>` : ''}<div class="detail-actions">${next ? `<button class="button primary" data-dinahosting-step="${next.id}" ${busy() ? 'disabled' : ''}>${icon('chevron')}Ir al siguiente paso</button>` : ''}${action(step.id === 'remove' && !data.removal?.usable ? 'retry-removal' : 'run', busy() ? 'Operación en curso…' : step.id === 'remove' && !data.removal?.usable ? 'Volver a enumerar para reintentar' : step.completed ? 'Repetir paso' : step.manual ? 'Revisar y confirmar' : 'Ejecutar este paso', step.manual ? 'check' : 'play', blocked || Boolean(data.checkout.error) || data.checkout.branch === '(HEAD separado)' || (data.checkout.branch === 'main' ? 'main' : 'dev') !== target()?.environment, !step.completed)}${action('skip', 'Saltar paso', 'chevron', Boolean(step.completed?.skipped))}</div></div></section></div>${data.process === 'uninstall' ? removalView() : ['compare', 'maintenance', 'upload'].includes(selectedStep) ? comparisonView() : ''}`;
}
export function renderDinahosting(nextView: string) {
  view = nextView;
  if (!data) return '<div class="notice">Consultando Dinahosting…</div>' + configView();
  const current = target();
  const profileError = deploymentError('dinahosting');
  const heading = `<header class="workspace-heading"><span class="field-label">DINAHOSTING · ENTORNO ${data.checkout.branch === 'main' ? 'MAIN' : 'DEV'}</span><div class="local-controls">${action('config', 'Configuración', 'settings')}${current ? `<a class="button quiet" href="${escape(current.url)}" target="_blank" rel="noopener noreferrer">${icon('external')}Abrir aplicación</a>` : ''}</div></header>${current ? `<div class="target-strip"><div class="target-identity">${icon('server')}<div><strong>${escape(current.name)} <span class="badge accent">${escape(current.environment)}</span></strong><code>${escape(current.host)}:${escape(current.port)}${escape(current.remoteDir)}</code></div></div><button class="button quiet branch-label" data-deployment-action="branch">${icon('branch')}${escape(data.checkout.branch)}</button></div>` : '<div class="notice" role="status">El acceso SFTP aún no está aplicado a esta sesión.</div>'}`;
  let content = '';
  if (view === 'config') content = configView();
  else if (view === 'history')
    content = `<h2 class="section-title">Historial Dinahosting de esta sesión</h2><section class="panel">${
      data.history.length
        ? `<table class="history-table"><thead><tr><th>Hora</th><th>Instalación / paso</th><th>Resultado</th></tr></thead><tbody>${[
            ...data.history,
          ]
            .reverse()
            .map(
              (j) =>
                `<tr><td>${escape(new Date(j.startedAt).toLocaleTimeString('es-ES'))}</td><td>${escape(j.target || '')} / ${escape(j.step)}</td><td>${j.status === 'skipped' ? 'Omitido' : escape(j.status)}${j.error ? `<small>${escape(j.error)}</small>` : ''}</td></tr>`,
            )
            .join('')}</tbody></table>`
        : '<div class="empty-state">Todavía no has ejecutado pasos.</div>'
    }</section>`;
  else {
    content = processView(profileError);
    const cleanup = data.runtimeCleanup;
    if (cleanup)
      content += `<section class="panel"><div class="panel-heading"><span>Limpieza de runtimes obsoletos</span><span>${cleanup.removed.length} eliminados · ${cleanup.remaining.length} pendientes</span></div><p>Generación conservada: <code>${escape(cleanup.kept)}</code></p>${runtimeKeyCleanupNotice ? `<p class="notice" role="status">${escape(runtimeKeyCleanupNotice)}</p>` : ''}${!runtimeKeyCleanupComplete && obsoleteRuntimeKeyNames(data).length ? action('cleanup-keys', 'Retirar claves obsoletas', 'trash') : ''}${!cleanup.verified ? '<p class="notice">No se pudo verificar el inventario final. Repite el paso al recuperar la conexión.</p>' : ''}<ul>${cleanup.remaining.map((entry) => `<li><code>${escape(entry.path)}</code> · ${escape(entry.error)}</li>`).join('')}</ul></section>`;
  }
  return (
    heading +
    (current && (data.checkout.branch === 'main' ? 'main' : 'dev') !== current.environment
      ? `<div class="notice production">El checkout está en ${escape(data.checkout.branch)}. Refresca la configuración del entorno actual para continuar.</div>`
      : '') +
    (error && view !== 'config' && error !== profileError
      ? `<div class="notice production" role="alert">${escape(error)}</div>`
      : '') +
    (data.checkout.error ? `<div class="notice">${escape(data.checkout.error)}</div>` : '') +
    content
  );
}
export function dinahostingConsole() {
  return '<div id="local-terminal" aria-label="Terminal Dinahosting"></div>';
}
export function mountDinahostingTerminal() {
  mountTerminal(data?.terminal);
}
export function clearDinahostingConsole() {
  clearTerminal(data?.terminal);
}
export async function dinahostingClick(button: HTMLButtonElement) {
  const d = button.dataset;
  if (d.dinahostingStep) {
    selectedStep = d.dinahostingStep;
    redraw();
    return true;
  }
  if (d.dinahostingProcess) {
    if (busy()) return true;
    sequence.reset();
    removalConfirmation = undefined;
    selectedStep = ['install', 'update'].includes(d.dinahostingProcess) ? 'git-clean' : 'prepare';
    await post('select', { process: d.dinahostingProcess });
    return true;
  }
  const mode = d.dinahostingAction;
  if (mode === 'stop-plan') {
    sequence.stop();
    return true;
  }
  if (mode === 'run-plan') {
    if (!busy() && target() && !hasUnsavedConfiguration()) {
      if (needsRemovalInventory()) {
        await retryRemoval();
        return true;
      }
      if (sequence.state().status === 'waiting') await sequence.resume();
      else await sequence.start();
    }
    return true;
  }
  if (mode === 'show-runtime-key') {
    const generation = data?.runtimeGeneration;
    if (!generation) return true;
    try {
      const name = `launcher.runtime.dinahosting.${target()?.environment}.${generation.generation}.password`;
      const output = document.querySelector<HTMLElement>('[data-runtime-key-value]');
      if (output) output.textContent = await unifiedSource().reveal(name);
    } catch (cause) {
      error = (cause as Error).message;
      redraw();
    }
    return true;
  }
  if (!mode) return false;
  if (busy()) return true;
  if (mode === 'retry-removal') {
    await retryRemoval();
    return true;
  }
  if (mode === 'skip') {
    const id = selectedStep;
    if (id === 'git-clean' && data?.steps.find((s) => s.id === id)?.manual) {
      confirmDirtyGit(true);
      return true;
    }
    removalConfirmation = undefined;
    if (await post('skip', { step: id })) {
      const index = data!.steps.findIndex((step) => step.id === id);
      selectedStep = data!.steps[index + 1]?.id || id;
      redraw();
      if (sequence.state().status === 'waiting') await sequence.resume();
      else sequence.reset();
    }
    return true;
  }
  if (mode === 'apply-profile') {
    if (hasUnsavedConfiguration()) {
      error = 'Guarda los borradores antes de aplicar la configuración de Dinahosting.';
      redraw();
      return true;
    }
    pending = true;
    redraw();
    try {
      await reapplyDeployment('dinahosting');
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'No se pudo aplicar Dinahosting.';
    } finally {
      pending = false;
      await refreshDinahosting();
      redraw();
    }
    return true;
  }
  if (mode === 'config') {
    changeView('config');
    return true;
  }
  if (mode === 'forget') {
    if (await post('forget', {})) {
      const input = document.querySelector<HTMLInputElement>('#dh-password');
      if (input) input.value = '';
    }

    return true;
  }
  if (mode === 'probe') {
    await post('run', { step: 'probe' });
    return true;
  }
  if (mode === 'cleanup-keys') {
    runtimeKeyCleanupRequested = data?.job?.id || '';
    runtimeKeyCleanupJob = '';
    await refreshDinahosting();
    return true;
  }
  if (mode === 'run') {
    const step = data!.steps.find((s) => s.id === selectedStep)!;
    if (step.id === 'git-clean' && step.manual) {
      confirmDirtyGit();
      return true;
    }
    if (!target()) {
      error =
        'Guarda los secretos necesarios y aplica la selección en Configuración antes de ejecutar el proceso.';
      redraw();
      return true;
    }
    if (step.id === 'runtime') {
      try {
        await executeStep('runtime');
      } catch (cause) {
        error =
          cause instanceof Error ? cause.message : 'No se pudo preparar el runtime Dinahosting.';
        redraw();
      }
      return true;
    }
    if (step.manual || step.id === 'remove') {
      removalConfirmation = undefined;
      maintenancePlan = step.id === 'maintenance' ? data?.comparison?.id : undefined;
      if (step.id === 'remove') {
        if (!data?.removal?.usable) {
          error = 'Vuelve a enumerar el contenido SFTP antes de confirmar el borrado.';
          redraw();
          return true;
        }
        removalConfirmation = {
          plan: data.removal.id,
          target: target()!.id,
          root: data.removal.root,
        };
      }
      const dialog = document.querySelector<HTMLDialogElement>('#modal')!;
      dialog.innerHTML = `<h2 id="modal-title">${escape(step.title)}</h2><p>${escape(step.description)}</p>${step.id === 'restart' && data!.runtimeGeneration ? `<p>El paso anterior ha actualizado y verificado .htaccess para esta generación. ${data!.process === 'install' ? 'Da de alta y arranca la aplicación desde el panel de Dinahosting.' : 'Reinicia la aplicación desde el panel de Dinahosting.'}</p><p>Runtime: <code>${escape(data!.runtimeGeneration.runtimeFile)}</code>. ${data!.process === 'install' ? 'Selecciona la raíz de la aplicación y start.cjs como entrada.' : 'Conserva el paquete y la generación anteriores para recuperación.'}</p>` : ''}${step.id === 'maintenance' ? `${target() && data!.built ? `<p><strong>${escape(target()!.name)}</strong> · ${escape(target()!.host)}${escape(target()!.remoteDir)}<br/>Rama ${escape(data!.checkout.branch)} · ${escape(data!.built.revision)}</p>` : ''}${comparisonView()}` : step.id === 'remove' ? removalView() : ''}<div class="dialog-actions"><button class="button quiet" data-close>Cancelar</button><button class="button primary" data-dinahosting-action="confirm">${step.id === 'remove' ? 'Confirmar y borrar todo el contenido SFTP' : step.id === 'maintenance' ? 'Confirmar mantenimiento y subir por SFTP' : step.id === 'restart' ? (data!.process === 'install' ? 'He dado de alta y arrancado la aplicación' : 'He reiniciado la aplicación') : 'He realizado estas tareas'}</button></div>`;
      dialog.showModal();
    } else {
      try {
        await executeStep(step.id);
      } catch (cause) {
        error = cause instanceof Error ? cause.message : 'No se pudo ejecutar el paso.';
        redraw();
      }
    }
    return true;
  }
  if (mode === 'confirm') {
    document.querySelector<HTMLDialogElement>('#modal')!.close();
    if (d.dinahostingConfirmStep === 'git-clean') {
      const reviewed = gitConfirmation;
      gitConfirmation = undefined;
      if (!reviewed) {
        error = 'Vuelve a revisar el estado de Git.';
        redraw();
        return true;
      }
      if (
        await post(reviewed.skip ? 'skip' : 'run', {
          step: 'git-clean',
          confirmation: 'confirmed',
          review: reviewed.review,
        })
      ) {
        if (reviewed.skip) selectedStep = data?.steps[1]?.id || 'git-clean';
        await sequence.resume();
      }
      return true;
    }
    const deletion = selectedStep === 'remove';
    const maintenance = selectedStep === 'maintenance';
    const reviewed = removalConfirmation;
    const reviewedPlan = maintenancePlan;
    const plan = deletion
      ? reviewed?.plan
      : maintenance
        ? reviewedPlan || data!.comparison?.id
        : undefined;
    removalConfirmation = undefined;
    maintenancePlan = undefined;
    try {
      await renewSftpAccess(selectedStep);
      if (
        deletion &&
        (!reviewed ||
          data?.process !== 'uninstall' ||
          target()?.id !== reviewed.target ||
          data.removal?.root !== reviewed.root ||
          data.removal?.id !== plan ||
          !data.removal.usable)
      )
        throw new Error(
          'Cambió el inventario de borrado. Vuelve a enumerar y revisar antes de confirmar.',
        );
      if (maintenance && (!plan || data!.comparison?.id !== plan))
        throw new Error('Cambió el plan de subida. Compara el paquete y confirma de nuevo.');
      const confirmed = await post('run', {
        step: selectedStep,
        confirmation: 'confirmed',
        ...(plan ? { plan } : {}),
      });
      if (confirmed) await sequence.resume();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'No se pudo ejecutar el paso.';
      redraw();
    }
    return true;
  }
  return true;
}
export function setupDinahosting(options: {
  redraw: () => void;
  active: () => boolean;
  icon: typeof icon;
  escape: typeof escape;
  changeView: typeof changeView;
}) {
  ({ redraw, active, icon, escape, changeView } = options);
  let timer: ReturnType<typeof setTimeout>;
  setupTerminal((cols, rows) => {
    clearTimeout(timer);
    timer = setTimeout(() => void post('resize', { cols: String(cols), rows: String(rows) }), 150);
  }, active);
  void refreshDinahosting();
}
