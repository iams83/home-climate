import { renderRuntimeConfiguration, hasUnsavedConfiguration } from './configuration.js';
import { prepareRuntime } from './runtime-export.js';
import { renderDeploymentConfiguration } from './deployment.js';
import { setupTerminal, mountTerminal, clearTerminal, type TerminalStream } from './terminal.js';
import { renderConfigurationPaths, type ConfigurationPaths } from './local.js';
import { renderDinahostingVault } from './vault.js';
import { unifiedSecret } from './secret-source.js';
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
  command: string;
  manual?: boolean;
  completed: null | { time: string; manual: boolean };
};
type State = {
  runtimeGeneration?: {
    generation: string;
    runtimeFile: string;
    keyEnv: string;
    uploaded: boolean;
  } | null;
  csrf: string;
  checkout: { branch: string; revision: string; error: string | null };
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
  comparison: null | { id: string; entries: { path: string; size: number; action: string }[] };
  progress: null | { done: number; total: number };
  logs: { time: string; text: string; kind: string }[];
  history: Job[];
  terminal: TerminalStream;
};
let data: State | null = null;
let selectedStep = 'prepare',
  pending = false,
  error = '',
  view = 'process';
let redraw: () => void,
  active: () => boolean,
  icon: (name: string) => string,
  escape: (value: string) => string;
let changeView: (view: 'config' | 'process') => void;
let poll: ReturnType<typeof setTimeout>;
const target = () => data?.targets.find((t) => t.id === data?.selected);
const busy = () => pending || data?.secretsBusy || data?.job?.status === 'running';
const labels: Record<string, string> = {
  test: 'Test',
  install: 'Primera instalación',
  update: 'Actualización',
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
export async function refreshDinahosting() {
  clearTimeout(poll);
  try {
    const response = await fetch('/api/dinahosting/state', { cache: 'no-store' });
    if (!response.ok) throw new Error();
    const next: State = await response.json();
    const changed = JSON.stringify(next) !== JSON.stringify(data) || Boolean(error);
    data = next;
    error = '';
    if (!data.steps.some((s) => s.id === selectedStep)) selectedStep = data.steps[0]?.id || '';
    // Do not replace an open configuration form while the user types credentials.
    if (
      changed &&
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
const action = (mode: string, label: string, glyph: string, disabled = false, primary = false) =>
  `<button type="button" class="button ${primary ? 'primary' : 'quiet'}" data-dinahosting-action="${mode}" ${busy() || disabled ? 'disabled' : ''}>${icon(glyph)}${label}</button>`;
function configView() {
  return (
    renderRuntimeConfiguration('dinahosting', Boolean(busy())) +
    renderDeploymentConfiguration('dinahosting', {}, Boolean(busy())) +
    `<div class="detail-actions">${target() ? action('probe', 'Consultar huella SSH', 'key') : ''}${target() ? action('forget', 'Olvidar credenciales de sesión', 'lock', !target()!.hasCredentials) : ''}</div>`
  );
}
function comparisonView() {
  const rows = data?.comparison?.entries;
  if (!rows) return '';
  const count = (action: string) => rows.filter((e) => e.action === action).length;
  return `<section class="panel dh-comparison"><div class="panel-heading"><span>Plan de subida</span><span>${count('create')} nuevos · ${count('replace')} reemplazos · ${count('same')} iguales</span></div><div class="dh-file-list"><table class="history-table"><thead><tr><th>Archivo</th><th>Acción</th><th>Bytes</th></tr></thead><tbody>${rows.map((e) => `<tr><td><code>${escape(e.path)}</code></td><td><span class="badge ${e.action === 'same' ? 'ok' : 'warn'}">${{ create: 'Crear', replace: 'Reemplazar', same: 'Conservar' }[e.action] || ''}</span></td><td>${e.size}</td></tr>`).join('')}</tbody></table></div><p class="workflow-note">No se borran archivos remotos. Los datos, secretos, .htaccess y tmp/ de Passenger permanecen fuera de la subida.</p></section>`;
}
function processView() {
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
  return `<div class="overview"><div class="overview-cell"><div class="meta-label">Origen local</div><div class="meta-value">${escape(data.checkout.branch)}</div></div><div class="overview-cell"><div class="meta-label">Revisión actual</div><code>${escape(data.checkout.revision)}</code></div><div class="overview-cell"><div class="meta-label">Paquete verificado</div><code>${escape(data.built?.revision || 'Pendiente')}</code></div></div>
  <div class="process-toolbar"><h2 class="section-title">Plan de ejecución <span class="badge">${data.steps.length} pasos</span></h2><div class="segmented" aria-label="Proceso Dinahosting">${Object.entries(
    labels,
  )
    .map(
      ([value, label]) =>
        `<button class="${data?.process === value ? 'active' : ''}" data-dinahosting-process="${value}" ${busy() ? 'disabled' : ''}>${label}</button>`,
    )
    .join('')}</div></div>
  <div class="plan-grid"><section class="panel"><div class="panel-heading"><span>${labels[data.process]}</span><span>${target() ? 'SFTP' : 'PENDIENTE DE CONFIGURACIÓN'}</span></div><div class="step-list">${data.steps.map((s, i) => `<button class="step ${i === index ? 'selected' : ''} ${s.completed ? 'done' : ''}" data-dinahosting-step="${s.id}"><span class="step-number">${s.completed ? icon('check') : String(i + 1).padStart(2, '0')}</span><span class="step-text"><strong>${escape(s.title)}</strong><small>${s.completed ? (s.completed.manual ? 'Confirmado por el usuario' : 'Completado') : s.manual ? 'Confirmación del usuario' : 'Comando / comprobación'}</small></span>${icon(s.manual ? 'external' : 'chevron')}</button>`).join('')}</div><div class="plan-foot"><p><span>Progreso</span><span>${count} / ${data.steps.length}</span></p><progress class="progress-track" value="${count}" max="${data.steps.length}" aria-label="Progreso Dinahosting"></progress><p>Se conserva en el servidor hasta reiniciarlo</p></div></section>
  <section class="panel"><div class="panel-heading"><span>Detalle del paso</span><span class="badge">${step.manual ? 'MANUAL' : 'AUTOMÁTICO'}</span></div><div class="detail-body"><div class="step-kicker">PASO ${String(index + 1).padStart(2, '0')} / ${data.steps.length}</div><h2>${escape(step.title)}</h2><p class="detail-description">${escape(step.description)}</p>${step.checks.map((check) => `<div class="check-row">${icon(step.completed ? 'check' : 'info')}${escape(check)}<span class="badge">${step.completed ? (step.completed.manual ? 'manual' : 'correcto') : 'por comprobar'}</span></div>`).join('')}<div class="command-block"><div class="command-label">OPERACIÓN DEL ASISTENTE · REAL</div><code>${escape(step.command)}</code></div>${blocked ? '<div class="notice">Completa los pasos anteriores para habilitar este paso.</div>' : ''}${data.progress && busy() ? `<p role="status">Archivos: ${data.progress.done} / ${data.progress.total}</p>` : ''}<div class="detail-actions">${next ? `<button class="button primary" data-dinahosting-step="${next.id}" ${busy() ? 'disabled' : ''}>${icon('chevron')}Ir al siguiente paso</button>` : ''}${action('run', busy() ? 'Operación en curso…' : step.completed ? 'Repetir paso' : step.manual ? 'Revisar y confirmar' : 'Ejecutar este paso', step.manual ? 'check' : 'play', blocked || Boolean(data.checkout.error) || data.checkout.branch === '(HEAD separado)' || (data.checkout.branch === 'main' ? 'main' : 'dev') !== target()?.environment, !step.completed)}${target() ? `<a class="button quiet" href="${escape(target()!.url)}" target="_blank" rel="noopener noreferrer">${icon('external')}Abrir aplicación</a>` : ''}</div></div></section></div>${['compare', 'maintenance', 'upload'].includes(selectedStep) ? comparisonView() : ''}`;
}
export function renderDinahosting(nextView: string) {
  view = nextView;
  if (!data) return '<div class="notice">Consultando Dinahosting…</div>' + configView();
  const current = target();
  const heading = `<header class="workspace-heading"><span class="field-label">DINAHOSTING · ENTORNO ${data.checkout.branch === 'main' ? 'MAIN' : 'DEV'}</span><div class="local-controls">${action('config', 'Configuración', 'settings')}</div></header>${current ? `<div class="target-strip"><div class="target-identity">${icon('server')}<div><strong>${escape(current.name)} <span class="badge accent">${escape(current.environment)}</span></strong><code>${escape(current.host)}:${escape(current.port)}${escape(current.remoteDir)}</code></div></div><button class="button quiet branch-label" data-deployment-action="branch">${icon('branch')}${escape(data.checkout.branch)}</button></div>` : '<div class="notice">Configura el destino del entorno inferido de Git para continuar.</div>'}`;
  let content = '';
  if (view === 'config' || view === 'secrets') content = configView();
  else if (view === 'history')
    content = `<h2 class="section-title">Historial Dinahosting de esta sesión</h2><section class="panel">${
      data.history.length
        ? `<table class="history-table"><thead><tr><th>Hora</th><th>Instalación / paso</th><th>Resultado</th></tr></thead><tbody>${[
            ...data.history,
          ]
            .reverse()
            .map(
              (j) =>
                `<tr><td>${escape(new Date(j.startedAt).toLocaleTimeString('es-ES'))}</td><td>${escape(j.target || '')} / ${escape(j.step)}</td><td>${escape(j.status)}${j.error ? `<small>${escape(j.error)}</small>` : ''}</td></tr>`,
            )
            .join('')}</tbody></table>`
        : '<div class="empty-state">Todavía no has ejecutado pasos.</div>'
    }</section>`;
  else content = processView();
  return (
    heading +
    (current && (data.checkout.branch === 'main' ? 'main' : 'dev') !== current.environment
      ? `<div class="notice production">El checkout está en ${escape(data.checkout.branch)}. Refresca la configuración del entorno actual para continuar.</div>`
      : '') +
    (error && view !== 'config'
      ? `<div class="notice production" role="alert">${escape(error)}</div>`
      : '') +
    (data.checkout.error ? `<div class="notice">${escape(data.checkout.error)}</div>` : '') +
    content
  );
}
export function dinahostingConsole(tab: string) {
  if (tab === 'output') return '<div id="local-terminal" aria-label="Terminal Dinahosting"></div>';
  const rows =
    tab === 'checks'
      ? data?.steps.map(
          (s) =>
            `${s.completed ? '✓' : '·'} ${s.title}: ${s.completed ? (s.completed.manual ? 'manual' : 'completado') : 'pendiente'}`,
        )
      : data?.history.map((j) => `${j.step}: ${j.status}`);
  return (
    rows
      ?.map((text) => `<div class="log-line"><span class="log-text">${escape(text)}</span></div>`)
      .join('') || '<div class="empty-state">Sin actividad.</div>'
  );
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
    selectedStep = 'prepare';
    await post('select', { process: d.dinahostingProcess });
    return true;
  }
  const mode = d.dinahostingAction;
  if (mode === 'show-runtime-key') {
    const generation = data?.runtimeGeneration;
    if (!generation) return true;
    try {
      const name = `launcher.runtime.dinahosting.${target()?.environment}.${generation.generation}.password`;
      const output = document.querySelector<HTMLElement>('[data-runtime-key-value]');
      if (output) output.textContent = unifiedSecret(name);
    } catch (cause) {
      error = (cause as Error).message;
      redraw();
    }
    return true;
  }
  if (!mode) return false;
  if (busy()) return true;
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
  if (mode === 'run') {
    const step = data!.steps.find((s) => s.id === selectedStep)!;
    if (!target()) {
      error =
        'Guarda los secretos necesarios y aplica la selección en Configuración antes de ejecutar el proceso.';
      redraw();
      return true;
    }
    if (step.id === 'runtime') {
      try {
        if (hasUnsavedConfiguration())
          throw new Error('Guarda la configuración antes de generar el runtime.');
        pending = true;
        error = '';
        redraw();
        await prepareRuntime('dinahosting');
        pending = false;
        await post('run', { step: 'runtime' });
      } catch (cause) {
        error =
          cause instanceof Error ? cause.message : 'No se pudo preparar el runtime Dinahosting.';
      } finally {
        pending = false;
        redraw();
      }
      return true;
    }
    if (step.manual || step.id === 'upload') {
      const dialog = document.querySelector<HTMLDialogElement>('#modal')!;
      dialog.innerHTML = `<h2 id="modal-title">${escape(step.title)}</h2><p>${escape(step.description)}</p>${step.id === 'restart' && data!.runtimeGeneration ? `<p><code>WEB_TEMPLATE_RUNTIME_CONFIG=${escape(data!.runtimeGeneration.runtimeFile)}</code><br/>${escape(data!.runtimeGeneration.keyEnv)}: <button class="button quiet" data-dinahosting-action="show-runtime-key">Mostrar contraseña de esta generación</button><code data-runtime-key-value></code></p><p>Configura ambas variables y reinicia. Conserva la ruta y contraseña anteriores para recuperación.</p>` : ''}${step.id === 'upload' ? `<p><strong>${escape(target()!.name)}</strong> · ${escape(target()!.host)}${escape(target()!.remoteDir)}<br/>Rama ${escape(data!.checkout.branch)} · ${escape(data!.built!.revision)}</p>` : ''}<div class="dialog-actions"><button class="button quiet" data-close>Cancelar</button><button class="button primary" data-dinahosting-action="confirm">${step.id === 'upload' ? 'Confirmar y subir por SFTP' : 'He realizado estas tareas'}</button></div>`;
      dialog.showModal();
    } else await post('run', { step: step.id });
    return true;
  }
  if (mode === 'confirm') {
    document.querySelector<HTMLDialogElement>('#modal')!.close();
    await post('run', {
      step: selectedStep,
      confirmation: 'confirmed',
      ...(selectedStep === 'upload' ? { plan: data!.comparison!.id } : {}),
    });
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
