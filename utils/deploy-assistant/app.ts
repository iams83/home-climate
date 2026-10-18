import {
  renderRuntimeConfiguration,
  setupConfiguration,
  configurationClick,
  mountConfiguration,
  invalidateConfiguration,
  hasUnsavedConfiguration,
} from './configuration.js';
import {
  setupLocal,
  refreshLocal,
  renderLocal,
  localContext,
  localConsole,
  clearLocalConsole,
  localClick,
  mountLocalTerminal,
  renderStepOperations,
} from './local.js';
import { detachTerminal } from './terminal.js';
import {
  setupDeployment,
  deploymentClick,
  deploymentContext,
  refreshDeployment,
  renderDeploymentConfiguration,
} from './deployment.js';
import {
  setupDinahosting,
  refreshDinahosting,
  renderDinahosting,
  dinahostingContext,
  dinahostingConsole,
  dinahostingClick,
  mountDinahostingTerminal,
  clearDinahostingConsole,
} from './dinahosting.js';
import {
  setupVault,
  renderVault,
  renderVaultSidebar,
  vaultContext,
  vaultClick,
  openLocalVault,
  openDinahostingVault,
  invalidateRuntimeVaults,
  hasUnsavedRuntimeSecrets,
} from './vault.js';

type Destination = 'local' | 'dinahosting' | 'aws';
type View = 'process' | 'config' | 'secrets' | 'history';
type Process = 'test' | 'install' | 'update' | 'remove';
type Step = {
  id?: string;
  implemented?: boolean;
  title: string;
  description: string;
  command: string;
  manual?: boolean;
  checks: string[];
  operations?: string[];
};
type Log = { time: string; text: string; kind: string };
const icons: Record<string, string> = {
  deploy: '<path d="m12 3 8 5-8 5-8-5 8-5Z"/><path d="m4 12 8 5 8-5M4 16l8 5 8-5"/>',
  folder: '<path d="M3 7h7l2-3h8a1 1 0 0 1 1 1v14H3V7Z"/>',
  branch:
    '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M6 7v10m12-10c0 6-12 2-12 8"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  down: '<path d="m5 9 7 7 7-7"/>',
  settings:
    '<path d="M4 7h16M4 17h16"/><circle cx="8" cy="7" r="3"/><circle cx="16" cy="17" r="3"/>',
  key: '<circle cx="8" cy="9" r="5"/><path d="m12 13 8 8m-4-4 3-3m-6 0 3-3"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  monitor: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  server:
    '<rect x="3" y="3" width="18" height="8" rx="2"/><rect x="3" y="13" width="18" height="8" rx="2"/><path d="M7 7h.01M7 17h.01M11 7h6m-6 10h6"/>',
  cloud: '<path d="M6 18a5 5 0 0 1 0-10 6 6 0 0 1 11-1 5.5 5.5 0 0 1 1 11H6Z"/>',
  play: '<path d="m8 4 12 8-12 8V4Z"/>',
  terminal: '<path d="m4 6 6 6-6 6m8 0h8"/>',
  more: '<circle cx="5" cy="12" r=".7"/><circle cx="12" cy="12" r=".7"/><circle cx="19" cy="12" r=".7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  file: '<path d="M5 3h9l5 5v13H5V3Zm9 0v5h5M8 13h8m-8 4h6"/>',
  external: '<path d="M14 3h7v7m0-7L10 14M10 3H3v18h18v-7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',
  refresh:
    '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5 7a8 8 0 0 1 13-2l2 3M4 16l2 3a8 8 0 0 0 13-2"/>',
  database:
    '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="1"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
};
const icon = (name: string) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name] || icons.file}</svg>`;
const escapeHtml = (value: string) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
const labels = { local: 'Local', dinahosting: 'Dinahosting', aws: 'AWS' };
const viewLabels = {
  process: 'Proceso',
  config: 'Configuración',
  secrets: 'Secretos',
  history: 'Historial',
};
const processLabels = {
  test: 'Test',
  install: 'Aprovisionamiento',
  update: 'Actualización',
  remove: 'Desmantelamiento',
};
const state = {
  section: (location.hash === '#secrets' ? 'secrets' : 'deployments') as 'deployments' | 'secrets',
  destination: 'local' as Destination,
  view: 'config' as View,
  process: 'install' as Process,
  branch: 'dev',
  step: 2,
  terminalOpen: true,
  running: false,
};
let awsError = '';
const awsSummaries = new Map<string, Record<string, string>>();
const awsIdentities = new Map<string, Record<string, string>>();
const awsSources = new Map<string, Record<string, string>>();
const completed = new Map<string, Set<number>>();
const skipped = new Map<string, Set<number>>();

const history: { target: string; step: string; time: string; skipped?: boolean; real?: boolean }[] =
  [];
let gitConfirmation: { context: string; csrf: string; key: string; skip: boolean } | undefined;
const logs: Log[] = [];
let executionId = 0;
let toastTimeout: ReturnType<typeof setTimeout>;
const app = document.querySelector<HTMLDivElement>('#app')!;
const modal = document.querySelector<HTMLDialogElement>('#modal')!;
let renderedView = '';

function target() {
  const env = deploymentContext()?.environment || 'dev';
  return {
    id: env,
    name: env === 'main' ? 'Producción' : 'Desarrollo',
    branch: env,
  };
}
function tone(branch: string) {
  return branch === 'main' ? 'main' : branch === 'dev' ? 'dev' : 'preview';
}
function runKey() {
  return `${state.destination}:${target().id}:${state.process}:${deploymentContext()?.context || ''}`;
}
function done() {
  const key = runKey();
  if (!completed.has(key)) completed.set(key, new Set());
  return completed.get(key)!;
}
function omitted() {
  const key = runKey();
  if (!skipped.has(key)) skipped.set(key, new Set());
  return skipped.get(key)!;
}
function steps(): Step[] {
  const item = (
    id: string,
    title: string,
    description: string,
    command: string,
    implemented = false,
    manual = false,
  ): Step => ({
    id,
    title,
    description,
    command,
    implemented,
    manual,
    checks: [],
    operations: [description],
  });
  const configuration = item(
    'configuration',
    'Validar la configuración AWS',
    'Componer las capas guardadas, validar referencias, secreto, dominio y entorno, y detectar marcadores de cuenta, DNS y repositorio. No necesita catálogo real ni consulta AWS.',
    'Validación compartida con CDK y el editor YAML',
    true,
  );
  const dependencies = item(
    'dependencies',
    'Comprobar herramientas locales',
    'Comprobar Node, npm, Git, AWS CLI v2, lockfile y dependencias instaladas. Solo consulta versiones locales; no abre una sesión AWS.',
    'Node · npm · Git --version · aws --version · CDK',
    true,
  );
  const identity = item(
    'identity',
    'Comprobar la identidad AWS',
    'Consultar STS con el perfil seleccionado y contrastar la cuenta esperada. Si la sesión ha caducado, guiar su renovación privada.',
    'AWS STS · GetCallerIdentity',
    true,
  );
  const bootstrap = item(
    'bootstrap',
    'Comprobar DNS y bootstrap CDK',
    'Verificar la zona Route 53 y el toolkit compartido en la región configurada y us-east-1. Indicar la preparación de cuenta necesaria si faltan.',
    'Route 53 · CDKToolkit regional y us-east-1',
  );
  const smoke = item(
    'smoke',
    'Comprobar la publicación',
    'Contrastar HTTPS, proyecto, entorno, SHA publicado y assets del frontend y backend en la URL real.',
    'Smoke de la revisión publicada',
  );
  const accept = item(
    'accept',
    'Aceptar el flujo funcional',
    'Comprobar manualmente los servicios habilitados, persistencia y recuperación. Los servicios desactivados quedan fuera de esta aceptación.',
    'Verificación funcional con servicios reales',
    false,
    true,
  );
  const base = [configuration, dependencies, identity];
  if (state.process === 'test')
    return [
      ...base,
      bootstrap,
      item(
        'published',
        'Identificar la revisión publicada',
        'Consultar la publicación existente y su SHA esperado sin iniciar builds ni pipelines.',
        'CloudFormation · CodePipeline · SHA publicado',
      ),
      smoke,
      accept,
    ];
  if (state.process === 'remove')
    return [
      ...base,
      item(
        'inventory',
        'Inventariar recursos y retención',
        'Enumerar recursos propios de este entorno y dependencias compartidas. Preparar un plan para conservar datos o eliminarlos.',
        'Inventario por proyecto, cuenta y entorno',
      ),
      item(
        'stop',
        'Detener las publicaciones',
        'Revisar y confirmar el inventario, desactivar disparadores y esperar las ejecuciones activas antes de retirar recursos.',
        'CodePipeline · Stop and wait',
        false,
        true,
      ),
      item(
        'remove-application',
        'Retirar la aplicación',
        'Retirar application y esperar la eliminación de distribución, API, Lambda y DNS propios.',
        'CloudFormation · application',
      ),
      item(
        'remove-foundation',
        'Retirar recursos y plataforma',
        'Retirar foundation, certificate y platform según el inventario aprobado, respetando recursos compartidos y la retención elegida.',
        'CloudFormation · foundation, certificate y platform',
      ),
      item(
        'verify-removal',
        'Verificar la retirada',
        'Enumerar recursos eliminados, conservados, pendientes y fallidos. No acreditar una retirada mientras haya operaciones activas.',
        'Reconciliar el inventario final',
      ),
    ];
  return [
    item(
      'git-clean',
      'Comprobar que Git está limpio',
      'Comprobar cambios preparados, sin preparar y no versionados. Si hay cambios, pedir consentimiento vigente antes de continuar.',
      'git status --porcelain --untracked-files=normal',
      true,
    ),
    ...base,
    item(
      'repository',
      'Comprobar la rama remota',
      'Verificar que el commit esperado está en la rama remota del entorno, sin confundir una rama auxiliar local con dev.',
      'Git remoto · rama y SHA esperados',
      true,
    ),
    bootstrap,
    item(
      'review',
      'Revisar pruebas, síntesis y cambios',
      'Ejecutar las suites, sintetizar los cuatro stacks y presentar su diff antes de modificar AWS.',
      'npm run check · npm run aws:synth · CDK diff',
    ),
    item(
      'platform',
      state.process === 'install' ? 'Crear la plataforma' : 'Revisar y actualizar la plataforma',
      'Crear o actualizar platform cuando corresponda. Esta operación modifica AWS y puede iniciar el pipeline.',
      'npm run aws:platform',
    ),
    item(
      'connection',
      'Autorizar la conexión GitHub',
      'Guiar la autorización externa de CodeConnections y esperar el estado AVAILABLE para el repositorio configurado.',
      'AWS Console · CodeConnections',
      false,
      true,
    ),
    item(
      'foundation',
      'Seguir el pipeline hasta Foundation',
      'Identificar la ejecución por SHA y seguir Source, Tools y Foundation hasta obtener recursos y certificado reales.',
      'CodePipeline · Source → Tools → Foundation',
    ),
    item(
      'catalog',
      'Recoger el catálogo automáticamente',
      'Obtener ResourceCatalog del stack foundation, comprobar pertenencia y asociarlo al entorno. El usuario no necesita copiarlo manualmente.',
      'CloudFormation · ResourceCatalog',
    ),
    item(
      'runtime',
      'Preparar los secretos del runtime',
      'Preparar una generación compatible de Secrets Manager, con referencias y versión fijadas, antes de autorizar Publish.',
      'Secrets Manager · generación y versión',
    ),
    item(
      'build',
      'Seguir la construcción de la aplicación',
      'Comprobar que la imagen Lambda, el frontend y build-metadata.json corresponden al mismo SHA.',
      'CodePipeline · Application',
    ),
    item(
      'publish',
      'Seguir la publicación',
      'Verificar la generación, desplegar application, sincronizar el frontend y esperar la invalidación de CloudFront.',
      'CodePipeline · Publish',
    ),
    smoke,
    accept,
  ];
}
function toast(message: string) {
  const el = document.querySelector<HTMLDivElement>('#toast')!;
  el.textContent = message;
  el.classList.add('visible');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => el.classList.remove('visible'), 4000);
}
function addLog(text: string, kind = '') {
  logs.push({ time: new Date().toLocaleTimeString('es-ES'), text, kind });
}
function navigate(destination: Destination, view: View = 'config') {
  executionId++;
  state.running = false;
  state.destination = destination;
  state.view = view;
  if (destination === 'aws') state.step = done().size < steps().length ? done().size : 0;
  render();
  if (destination === 'local') void refreshLocal();
  if (destination === 'local' && view === 'secrets') void openLocalVault();
  if (destination === 'dinahosting' && view === 'secrets') void openDinahostingVault();
  if (destination === 'dinahosting') void refreshDinahosting();
}
function renderSidebar() {
  return `<aside class="sidebar"><div class="sidebar-heading">DESPLIEGUES<button data-action="about" aria-label="Información del asistente">${icon('more')}</button></div>
    <nav class="destination-list" aria-label="Entornos de despliegue">${(['local', 'dinahosting', 'aws'] as Destination[]).map((d) => `<button class="nav-item destination-item ${state.destination === d ? 'active' : ''}" data-destination="${d}" aria-current="${state.destination === d ? 'page' : 'false'}">${icon({ local: 'monitor', dinahosting: 'server', aws: 'cloud' }[d])}<span>${labels[d]}</span>${state.destination === d ? icon('chevron') : ''}</button>`).join('')}</nav>
    <div class="section-label">DETALLES DEL DESPLIEGUE</div><nav aria-label="Vistas del despliegue">${(['config', 'process', 'history'] as View[]).map((v) => `<button class="nav-item ${state.view === v ? 'active' : ''}" data-view="${v}">${icon({ process: 'play', config: 'settings', secrets: 'key', history: 'clock' }[v])}${viewLabels[v]}${v === 'secrets' && state.destination === 'aws' ? '<span class="count">3</span>' : ''}</button>`).join('')}</nav>
    <div class="sidebar-note"><strong>${icon('info')}${state.destination === 'aws' ? 'Configuración AWS' : 'Asistente de despliegue'}</strong>${state.destination === 'aws' ? 'Git, configuración, herramientas, identidad STS y rama remota reales. Aprovisionamiento AWS en desarrollo.' : 'Local y Dinahosting ejecutan pasos reales. AWS incorpora comprobaciones previas.'}</div></aside>`;
}
function renderHeading() {
  const context = deploymentContext(),
    env = context?.environment || 'dev';
  return `<div class="target-strip"><div class="target-identity">${icon('cloud')}<div><strong>AWS · ${escapeHtml(env)}</strong><code>Comprobaciones previas · aprovisionamiento en desarrollo</code></div></div><button class="button quiet" data-deployment-action="branch" title="Cambiar rama Git">${icon('branch')}${escapeHtml(context?.branch || '…')} → ${escapeHtml(env)}</button></div>`;
}
function renderProcess() {
  const plan = steps();
  state.step = Math.max(0, Math.min(state.step, plan.length - 1));
  const current = plan[state.step];
  if (!current) return '<div class="notice">No hay pasos disponibles para este proceso.</div>';
  const completedSteps = done();
  const earlierPending = plan.some((_, index) => index < state.step && !completedSteps.has(index));
  const context = deploymentContext();
  const checked = completedSteps.has(state.step) && !omitted().has(state.step);
  const pending = !current.implemented;
  const summary = awsSummaries.get(runKey());
  const identity = awsIdentities.get(runKey());
  const source = awsSources.get(runKey());
  return `<div class="overview"><div class="overview-cell"><div class="meta-label">Rama y entorno</div><div class="meta-value">${escapeHtml(context?.branch || '…')} → ${escapeHtml(context?.environment || '…')}</div></div><div class="overview-cell"><div class="meta-label">Cuenta y región configuradas</div><div class="meta-value">${summary ? escapeHtml(summary.account + ' · ' + summary.region) : 'Pendientes de validar'}</div></div><div class="overview-cell"><div class="meta-label">Identidad AWS</div><div class="meta-value">${identity ? escapeHtml(identity.account + ' · perfil ' + identity.profile) : 'Pendiente de comprobar con STS'}</div></div></div>
    <div class="process-toolbar"><h2 class="section-title">Plan de ejecución <span class="badge">${plan.length} pasos</span></h2><div class="segmented" aria-label="Proceso">${(['install', 'update', 'test', 'remove'] as Process[]).map((p) => `<button data-process="${p}" aria-pressed="${state.process === p}" class="${state.process === p ? 'active' : ''}" ${state.running ? 'disabled' : ''}>${processLabels[p]}</button>`).join('')}</div></div>
    <div class="plan-grid"><section class="panel"><div class="panel-heading"><span>${processLabels[state.process]}</span><span>IMPLEMENTACIÓN POR PASOS</span></div><div class="step-list">${plan.map((s, i) => `<button class="step ${state.step === i ? 'selected' : ''} ${omitted().has(i) ? 'skipped' : completedSteps.has(i) ? 'done' : ''}" data-step="${i}" aria-current="${state.step === i ? 'step' : 'false'}"><span class="step-number">${omitted().has(i) ? icon('chevron') : completedSteps.has(i) ? icon('check') : String(i + 1).padStart(2, '0')}</span><span class="step-text"><strong>${escapeHtml(s.title)}</strong><small>${omitted().has(i) ? 'Omitido por el usuario' : completedSteps.has(i) ? 'Comprobado' : s.implemented ? 'Disponible · comprobación real' : 'Pendiente de implementación'}</small></span>${icon(state.step === i ? 'chevron' : s.manual ? 'external' : 'terminal')}</button>`).join('')}</div><div class="plan-foot"><p><span>Pasos comprobados u omitidos</span><span>${completedSteps.size} / ${plan.length}</span></p><progress class="progress-track" value="${completedSteps.size}" max="${plan.length}" aria-label="Pasos comprobados u omitidos"></progress><p>Las omisiones no acreditan la operación.</p></div></section>
    <section class="panel"><div class="panel-heading"><span>Detalle del paso</span><span class="badge ${pending ? 'warn' : 'accent'}">${pending ? 'PENDIENTE' : 'DISPONIBLE'}</span></div><div class="detail-body"><div class="step-kicker">PASO ${String(state.step + 1).padStart(2, '0')} / ${String(plan.length).padStart(2, '0')}</div><h2>${escapeHtml(current.title)}</h2><p class="detail-description">${escapeHtml(current.description)}</p>${renderStepOperations(current.operations, escapeHtml, pending ? 'Operación prevista, pendiente de implementación.' : undefined)}
    <div class="command-block"><div class="command-label"><span>Operación</span><span>${pending ? 'PENDIENTE DE IMPLEMENTACIÓN' : 'COMPROBACIÓN REAL'}</span></div><code>${escapeHtml(current.command)}</code></div>
    ${
      current.id === 'configuration' && summary
        ? `<dl>${Object.entries(summary)
            .map(
              ([label, value]) =>
                `<dt>${escapeHtml(label)}</dt><dd><code>${escapeHtml(value)}</code></dd>`,
            )
            .join('')}</dl>`
        : ''
    }
    ${
      current.id === 'identity'
        ? `<p class="notice">Elige el perfil en AWS → Configuración → Selección y acceso. STS solo comprueba la identidad; los permisos de despliegue se verificarán en pasos posteriores.</p>${
            identity
              ? `<dl>${Object.entries(identity)
                  .map(
                    ([label, value]) =>
                      `<dt>${escapeHtml(label)}</dt><dd><code>${escapeHtml(value)}</code></dd>`,
                  )
                  .join('')}</dl>`
              : ''
          }`
        : ''
    }
    ${awsError ? `<div class="notice production" role="alert">${escapeHtml(awsError)}</div>` : ''}
    ${
      current.id === 'repository'
        ? `<p class="notice">Comprueba origin y la rama ${escapeHtml(context?.environment || '')} con Git. El checkout debe estar limpio y el SHA remoto debe coincidir con HEAD. El acceso Git es independiente de la conexión GitHub de AWS.</p>${
            source
              ? `<dl>${Object.entries(source)
                  .map(
                    ([label, value]) =>
                      `<dt>${escapeHtml(label)}</dt><dd><code>${escapeHtml(value)}</code></dd>`,
                  )
                  .join('')}</dl>`
              : ''
          }`
        : ''
    }
    <div class="notice">${pending ? 'Este paso todavía no se ejecuta. Puedes consultar el recorrido o saltarlo para explorar los siguientes; saltar no crea recursos ni confirma resultados.' : earlierPending ? 'Completa u omite los pasos anteriores para continuar.' : checked ? 'Comprobación terminada correctamente.' : 'Ejecuta la comprobación para obtener un resultado real.'}</div>
    <div class="detail-actions">${completedSteps.has(state.step) && state.step < plan.length - 1 ? `<button class="button primary" data-step="${state.step + 1}" ${state.running ? 'disabled' : ''}>Ir al siguiente paso</button>` : ''}<button class="button primary" data-action="run" ${state.running || earlierPending || pending ? 'disabled' : ''}>${state.running ? 'Comprobando…' : pending ? 'Pendiente de implementación' : checked ? 'Repetir comprobación' : 'Ejecutar comprobación'}</button><button class="button quiet" data-action="skip" ${state.running || omitted().has(state.step) ? 'disabled' : ''}>Saltar paso</button><button class="button quiet" data-view="config">Configuración</button></div><div class="workflow-note">Git, configuración, herramientas locales, identidad STS y rama remota tienen comprobaciones reales. Los siguientes pasos se irán habilitando; todavía no se modifica AWS.</div></div></section></div>`;
}
function renderConfig() {
  return (
    '<p class="notice">Cuenta, región, DNS y repositorio se definen en YAML. Proceso comprueba configuración, herramientas, identidad AWS mediante STS y rama remota mediante Git. Selecciona el perfil CLI/SSO en Selección y acceso. El aprovisionamiento está pendiente de implementación.</p>' +
    renderRuntimeConfiguration('aws') +
    renderDeploymentConfiguration('aws')
  );
}
function renderSecrets() {
  const names =
    state.destination === 'aws'
      ? ['demo.signingKey', 'google.clientSecret', 'mysql.connection']
      : ['google.clientSecret', 'demo.signingKey', 'mysql.connection'];
  return `<h2 class="section-title">Referencias de secretos · ejemplo</h2><section class="panel"><div class="panel-heading"><span>Entradas ficticias del destino</span><span>MAQUETA</span></div>${names.map((name) => `<div class="secret-row">${icon('key')}<code>${name}</code><span class="badge">EJEMPLO</span></div>`).join('')}</section><div class="notice">Para abrir y editar un fichero local cifrado, utiliza el Gestor de secretos de la barra de actividad.</div>`;
}
function renderHistory() {
  return `<div class="process-toolbar"><h2 class="section-title">${icon('clock')}Historial de esta sesión</h2><button class="button quiet" data-action="reset">${icon('refresh')}Reiniciar comprobaciones</button></div><div class="panel">${history.length ? `<table class="history-table"><thead><tr><th>Hora</th><th>Destino / paso</th><th>Resultado</th></tr></thead><tbody>${history.map((h) => `<tr><td><code>${h.time}</code></td><td>${escapeHtml(h.target)}<br /><small>${escapeHtml(h.step)}</small></td><td><span class="badge ${h.skipped ? 'warn' : 'ok'}">${h.skipped ? (h.real ? 'Omitido · Git comprobado' : 'Omitido por el usuario') : h.real ? 'Comprobado' : 'Pendiente'}</span></td></tr>`).join('')}</tbody></table>` : '<div class="empty-state">Todavía no hay pasos registrados.<br />Ejecuta una comprobación para registrar su resultado.</div>'}</div>`;
}
function renderTerminal() {
  const real = state.destination !== 'aws';
  const output =
    state.destination === 'local'
      ? localConsole()
      : state.destination === 'dinahosting'
        ? dinahostingConsole()
        : logs
            .map(
              (l) =>
                '<div class="log-line"><span class="log-time">' +
                l.time +
                '</span><span class="log-text ' +
                l.kind +
                '">' +
                escapeHtml(l.text) +
                '</span></div>',
            )
            .join('');
  return (
    '<section class="terminal" aria-label="Consola del despliegue">' +
    (state.terminalOpen
      ? '<div class="terminal-resizer" role="separator" tabindex="0" aria-label="Redimensionar consola" aria-orientation="horizontal" aria-controls="deployment-console-output" title="Arrastra hacia arriba para ampliar la consola. También puedes usar las flechas arriba y abajo."></div>'
      : '') +
    '<div class="terminal-bar">' +
    '<span class="terminal-title">SALIDA</span>' +
    '<div class="terminal-tools"><span>' +
    (real ? labels[state.destination] + ' · ejecución real' : 'AWS · comprobaciones locales') +
    '</span><button data-action="clear" aria-label="Limpiar salida">' +
    icon('stop') +
    '</button><button data-action="terminal-toggle" aria-label="Plegar o desplegar consola">' +
    icon(state.terminalOpen ? 'down' : 'chevron') +
    '</button></div></div>' +
    (state.terminalOpen
      ? '<div id="deployment-console-output" class="terminal-output" role="log">' +
        output +
        '</div>'
      : '') +
    '</section>'
  );
}
function renderActivity() {
  return `<nav class="activity" aria-label="Secciones del asistente"><button title="Despliegues" aria-label="Despliegues" aria-current="${state.section === 'deployments' ? 'page' : 'false'}" data-action="deployments" class="${state.section === 'deployments' ? 'active' : ''}">${icon('deploy')}</button><button title="Gestor de secretos" aria-label="Gestor de secretos" aria-current="${state.section === 'secrets' ? 'page' : 'false'}" data-action="secrets-manager" class="${state.section === 'secrets' ? 'active' : ''}">${icon('key')}</button></nav>`;
}
function render() {
  const view =
    state.section === 'secrets' ? 'secrets' : `${state.destination}:${state.view}:${state.process}`;
  // innerHTML replaces the scrolling containers on every status/log update.
  // Restore only within the same view, after its content and size are ready.
  const positions =
    view === renderedView
      ? ['.sidebar', '.editor', '.vault-list'].map((selector) => {
          const element = document.querySelector<HTMLElement>(selector);
          return { selector, top: element?.scrollTop || 0, left: element?.scrollLeft || 0 };
        })
      : [];
  renderedView = view;
  const restoreScroll = () => {
    for (const { selector, top, left } of positions) {
      const element = document.querySelector<HTMLElement>(selector);
      if (element) {
        element.scrollTop = top;
        element.scrollLeft = left;
      }
    }
  };
  const focusResizer = document.activeElement?.classList.contains('terminal-resizer');
  detachTerminal();
  if (state.section === 'secrets') {
    const context = vaultContext();
    document.body.dataset.tone = 'secrets';
    app.innerHTML = `<div class="workbench">${renderActivity()}${renderVaultSidebar()}<main class="main"><div class="editor vault-editor">${renderVault()}</div></main><footer class="statusbar"><span>${icon('key')}Gestor de secretos</span><span>${context.busy ? 'Operación en curso' : context.unlocked ? 'Desbloqueado' : 'Bloqueado'}</span><span class="status-right">${context.dirty ? 'Cambios sin guardar' : 'Fichero local cifrado'}</span></footer></div>`;
    restoreScroll();
    return;
  }
  const previousOutput = document.querySelector<HTMLElement>('.terminal-output');
  const followOutput =
    !previousOutput ||
    previousOutput.scrollTop + previousOutput.clientHeight >= previousOutput.scrollHeight - 2;
  const previousScroll = previousOutput?.scrollTop || 0;
  const local = state.destination === 'local';
  const remote = state.destination === 'dinahosting';
  const real = local || remote;
  state.branch = deploymentContext()?.branch || '…';
  const t = target();
  const context = remote ? dinahostingContext() : localContext();
  document.body.dataset.tone = tone(deploymentContext()?.branch || context.branch);
  app.innerHTML = `<div class="workbench">
    ${renderActivity()}${renderSidebar()}
    <main class="main"><div class="editor">${local ? renderLocal(state.view) : remote ? renderDinahosting(state.view) : renderHeading() + { process: renderProcess, config: renderConfig, secrets: renderSecrets, history: renderHistory }[state.view]()}</div>${renderTerminal()}</main>
    <footer class="statusbar"><span>${icon('deploy')}</span>${real ? `<button data-deployment-action="branch" title="Cambiar rama Git">${icon('branch')}${escapeHtml(context.branch)} → ${context.branch === 'main' ? 'main' : 'dev'}</button>` : `<button data-deployment-action="branch" title="Cambiar rama Git">${icon('branch')}${escapeHtml(state.branch)} → ${escapeHtml(t.branch)}</button>`}<span ${local ? 'data-local-server-status' : ''}>${icon('check')}${local ? escapeHtml(localContext().status) : real && context.failed ? 'Operación fallida' : real ? (context.busy ? 'Operación en curso' : local && localContext().running ? 'En marcha' : 'Listo') : awsError ? 'Comprobación fallida' : state.running ? 'Comprobando…' : 'Comprobaciones locales'}</span><span class="hide-small">${labels[state.destination]}${remote ? ' · ' + escapeHtml(dinahostingContext().name) : local ? '' : ' · ' + escapeHtml(t.name)}</span><span class="status-right">${icon('lock')}${real ? 'Ejecución real' : 'AWS en desarrollo'}</span><span class="hide-small">TypeScript</span></footer></div>`;
  mountConfiguration();
  const output = document.querySelector<HTMLElement>('.terminal-output');
  if (output) output.scrollTop = followOutput ? output.scrollHeight : previousScroll;
  if (real && state.terminalOpen) {
    output?.classList.add('pty-output');
    output?.querySelector('.log-line')?.remove();
    if (remote) mountDinahostingTerminal();
    else mountLocalTerminal();
  }
  syncConsoleSize();
  if (focusResizer)
    document.querySelector<HTMLElement>('.terminal-resizer')?.focus({ preventScroll: true });
  restoreScroll();
}

let consoleHeight: number | undefined;
let consoleDrag: { pointer: number; y: number; height: number } | undefined;
function consoleBounds() {
  const main = document.querySelector<HTMLElement>('.main');
  const bar = document.querySelector<HTMLElement>('.terminal-bar');
  return {
    min: 64,
    max: Math.max(64, (main?.clientHeight || 0) - (bar?.offsetHeight || 36) - 100),
  };
}
function syncConsoleSize() {
  const output = document.querySelector<HTMLElement>('.terminal-output');
  const separator = document.querySelector<HTMLElement>('.terminal-resizer');
  if (!output || !separator) return;
  const { min, max } = consoleBounds();
  if (consoleHeight !== undefined) {
    consoleHeight = Math.max(min, Math.min(max, consoleHeight));
    app.style.setProperty('--console-output-height', `${consoleHeight}px`);
  }
  separator.setAttribute('aria-valuemin', String(min));
  separator.setAttribute('aria-valuemax', String(max));
  separator.setAttribute(
    'aria-valuenow',
    String(Math.round(output.getBoundingClientRect().height)),
  );
}
function resizeConsole(height: number) {
  consoleHeight = Math.round(height);
  syncConsoleSize();
}
function endConsoleDrag() {
  if (!consoleDrag) return;
  const pointer = consoleDrag.pointer;
  consoleDrag = undefined;
  document.body.classList.remove('resizing-console');
  if (document.body.hasPointerCapture(pointer)) document.body.releasePointerCapture(pointer);
}
document.addEventListener('pointerdown', (event) => {
  const separator = (event.target as Element).closest<HTMLElement>('.terminal-resizer');
  const output = document.querySelector<HTMLElement>('.terminal-output');
  if (!separator || !output || event.button !== 0) return;
  event.preventDefault();
  separator.focus({ preventScroll: true });
  consoleDrag = {
    pointer: event.pointerId,
    y: event.clientY,
    height: output.getBoundingClientRect().height,
  };
  // The body survives polling redraws, keeping the drag active while logs arrive.
  document.body.setPointerCapture(event.pointerId);
  document.body.classList.add('resizing-console');
});
document.addEventListener('pointermove', (event) => {
  if (consoleDrag?.pointer !== event.pointerId) return;
  resizeConsole(consoleDrag.height + consoleDrag.y - event.clientY);
});
for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
  document.addEventListener(name, (event) => {
    if (consoleDrag?.pointer === event.pointerId) endConsoleDrag();
  });
document.addEventListener('keydown', (event) => {
  if (!(event.target as Element).closest('.terminal-resizer')) return;
  const output = document.querySelector<HTMLElement>('.terminal-output');
  if (!output || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const { min, max } = consoleBounds();
  const height = output.getBoundingClientRect().height;
  resizeConsole(
    event.key === 'Home'
      ? min
      : event.key === 'End'
        ? max
        : height + (event.key === 'ArrowUp' ? 24 : -24),
  );
});
window.addEventListener('resize', syncConsoleSize);
window.addEventListener('blur', endConsoleDrag);
function showDialog(
  title: string,
  content: string,
  actions = '<button class="button primary" data-close>Cerrar</button>',
) {
  modal.innerHTML = `<h2 id="modal-title">${title}</h2>${content}<div class="dialog-actions">${actions}</div>`;
  modal.showModal();
}
async function checkScenarioGit(skip = false, reviewed?: typeof gitConfirmation) {
  if (state.running) return;
  const id = ++executionId;
  state.running = true;
  render();
  try {
    await refreshDeployment();
    if (id !== executionId) return;
    const context = deploymentContext();
    if (!context?.context || !context.csrf || typeof context.dirty !== 'boolean')
      throw new Error('No se pudo comprobar Git. Refresca el launcher y reintenta.');
    if (reviewed && (context.context !== reviewed.context || runKey() !== reviewed.key))
      throw new Error('Git cambió. Vuelve a comprobar y confirmar el estado actual.');
    if (context.dirty && !reviewed) {
      gitConfirmation = { context: context.context, csrf: context.csrf, key: runKey(), skip };
      showDialog(
        'Git tiene cambios',
        '<p>La versión del programa que se va a desplegar podría no ser trazable. ¿Quieres continuar?</p>',
        '<button class="button quiet" data-close>Cancelar</button><button class="button primary" data-action="confirm-git">Continuar sabiendo que la versión podría no ser trazable</button>',
      );
      return;
    }
    const response = await fetch('/api/deployment/git-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': context.csrf },
      body: JSON.stringify({
        context: context.context,
        ...(reviewed ? { confirmation: 'confirmed' } : {}),
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo comprobar Git.');
    if (
      id !== executionId ||
      runKey() !== `${state.destination}:${target().id}:${state.process}:${result.context}`
    )
      throw new Error('Git cambió. Repite la comprobación.');
    done().add(0);
    if (skip) omitted().add(0);
    else omitted().delete(0);
    history.unshift({
      target: `AWS / ${target().name}`,
      step: steps()[0]!.title,
      time: new Date().toLocaleTimeString('es-ES'),
      real: true,
      skipped: skip,
    });
    state.step = 1;
    toast(
      result.dirty ? 'Continuación con cambios Git confirmada.' : 'Git limpio. Puedes continuar.',
    );
  } catch (cause) {
    awsError = cause instanceof Error ? cause.message : 'No se pudo comprobar Git.';
    toast(awsError);
  } finally {
    if (id === executionId) {
      state.running = false;
      render();
    }
  }
}
function invalidateAwsFrom(index: number) {
  for (const value of [...done()]) if (value >= index) done().delete(value);
  for (const value of [...omitted()]) if (value >= index) omitted().delete(value);
  if (index <= steps().findIndex((step) => step.id === 'configuration'))
    awsSummaries.delete(runKey());
  if (index <= steps().findIndex((step) => step.id === 'identity')) awsIdentities.delete(runKey());
  if (index <= steps().findIndex((step) => step.id === 'repository')) awsSources.delete(runKey());
  awsError = '';
}
async function runAwsStep() {
  if (state.destination !== 'aws' || state.running) return;
  const plan = steps(),
    current = plan[state.step];
  if (!current) return;
  if (!current.implemented) {
    toast('Este paso está pendiente de implementación.');
    return;
  }
  if (hasUnsavedConfiguration()) {
    toast('Guarda o descarta los borradores YAML antes de ejecutar el proceso.');
    return;
  }
  if (current.id === 'git-clean') {
    invalidateAwsFrom(state.step);
    await checkScenarioGit();
    return;
  }
  const index = state.step;
  if (plan.some((_, i) => i < index && !done().has(i))) return;
  const key = runKey(),
    id = ++executionId;
  invalidateAwsFrom(index);
  state.running = true;
  render();
  try {
    await refreshDeployment();
    const context = deploymentContext();
    if (id !== executionId || key !== runKey() || !context?.context || !context.csrf)
      throw new Error('Cambió el contexto. Revisa el plan antes de continuar.');
    const response = await fetch('/api/aws/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': context.csrf },
      body: JSON.stringify({ context: context.context, step: current.id }),
    });
    const result = await response.json();
    if (id !== executionId || key !== runKey()) return;
    if (!response.ok) throw new Error(result.error || 'La comprobación AWS ha fallado.');
    if (result.context !== context.context || result.environment !== context.environment)
      throw new Error('Cambió el contexto de la comprobación. Vuelve a ejecutarla.');
    if (result.summary) awsSummaries.set(key, result.summary);
    if (result.identity) awsIdentities.set(key, result.identity);
    if (result.source) awsSources.set(key, result.source);
    for (const message of result.messages || []) addLog(message, 'success');
    done().add(index);
    history.unshift({
      target: 'AWS / ' + context.environment,
      step: current.title,
      time: new Date().toLocaleTimeString('es-ES'),
      real: true,
    });
    if (state.step < plan.length - 1) state.step++;
    toast('Comprobación completada.');
  } catch (cause) {
    if (id === executionId && key === runKey()) {
      awsError = cause instanceof Error ? cause.message : 'La comprobación ha fallado.';
      addLog(awsError, 'warn');
      toast(awsError);
    }
  } finally {
    if (id === executionId) {
      state.running = false;
      render();
    }
  }
}
async function skipScenarioStep() {
  if (state.destination !== 'aws' || state.running) return;
  const plan = steps(),
    current = plan[state.step];
  if (!current) return;
  invalidateAwsFrom(state.step);
  if (current.id === 'git-clean') {
    await checkScenarioGit(true);
    return;
  }
  done().add(state.step);
  omitted().add(state.step);
  const context = `${labels[state.destination]} / ${target().name}`;
  history.unshift({
    target: context,
    step: current.title,
    time: new Date().toLocaleTimeString('es-ES'),
    skipped: true,
  });
  addLog(`«${current.title}»: omitido por el usuario. La operación no se ha ejecutado.`, 'warn');
  if (state.step < plan.length - 1) state.step++;
  render();
}
document.addEventListener('click', async (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
  if (!button || button.disabled) return;
  if (await configurationClick(button)) return;
  if (await deploymentClick(button)) return;
  if (
    hasUnsavedConfiguration() &&
    (button.dataset.localRun || ['run', 'confirm'].includes(button.dataset.dinahostingAction || ''))
  ) {
    toast('Guarda o descarga y descarta los borradores YAML antes de ejecutar el proceso.');
    return;
  }
  if (button.dataset.action === 'secrets-manager') {
    state.section = 'secrets';
    location.hash = 'secrets';
    render();
    void openLocalVault();
    return;
  }
  if (button.dataset.action === 'deployments') {
    state.section = 'deployments';
    location.hash = 'deployments';
    navigate(state.destination);
    return;
  }
  if (await vaultClick(button)) return;
  if (
    state.section === 'deployments' &&
    state.destination === 'dinahosting' &&
    (await dinahostingClick(button))
  )
    return;
  if (
    state.section === 'deployments' &&
    state.destination === 'local' &&
    (await localClick(button))
  )
    return;
  const d = button.dataset;
  if (d.destination) return navigate(d.destination as Destination);
  if (d.view) {
    if (state.destination === 'aws' && d.view === 'process' && state.view === 'config') {
      completed.clear();
      skipped.clear();
      awsSummaries.clear();
      awsIdentities.clear();
      awsSources.clear();
      awsError = '';
      state.step = 0;
    }
    state.view = d.view === 'secrets' ? 'config' : (d.view as View);
    render();
    if (state.destination === 'local' && state.view === 'secrets') void openLocalVault();
    if (state.destination === 'dinahosting' && state.view === 'secrets')
      void openDinahostingVault();
    return;
  }
  if (d.process) {
    executionId++;
    state.running = false;
    if (!['install', 'update', 'test', 'remove'].includes(d.process)) return;
    awsError = '';
    state.process = d.process as Process;
    state.step = done().size < steps().length ? done().size : 0;
    render();
    return;
  }
  if (d.step) {
    if (state.running) return;
    awsError = '';
    state.step = Number(d.step);
    render();
    return;
  }
  if (d.close !== undefined) {
    modal.close();
    return;
  }
  switch (d.action) {
    case 'run':
      await runAwsStep();
      break;
    case 'skip':
      await skipScenarioStep();
      break;
    case 'confirm-git': {
      const reviewed = gitConfirmation;
      gitConfirmation = undefined;
      modal.close();
      if (reviewed) await checkScenarioGit(reviewed.skip, reviewed);
      break;
    }
    case 'terminal-toggle':
      state.terminalOpen = !state.terminalOpen;
      render();
      break;
    case 'clear':
      if (state.destination === 'local') clearLocalConsole();
      else if (state.destination === 'dinahosting') clearDinahostingConsole();
      else logs.length = 0;
      render();
      break;
    case 'about':
      showDialog(
        'Deploy Assistant',
        '<p>Asistente de despliegue, inspirado en el espacio de trabajo de VS Code.</p><p>Local: un checkout.<br />Local y Dinahosting: entorno inferido de Git.<br />AWS: configuración según Git y comprobaciones previas.</p><p>Local ejecuta comprobaciones y comandos reales, y controla su propio proceso Node. Dinahosting empaqueta, compara y sube por SFTP con comprobación de huella SSH. AWS comprueba Git, configuración y herramientas locales. El aprovisionamiento está en desarrollo. El gestor de secretos abre y edita ficheros cifrados en tu navegador.</p>',
      );
      break;
    case 'reset':
      executionId++;
      state.running = false;
      completed.clear();
      skipped.clear();
      history.length = 0;
      logs.length = 0;
      state.step = 0;
      awsSummaries.clear();
      awsIdentities.clear();
      awsSources.clear();
      awsError = '';
      addLog('Comprobaciones reiniciadas.', 'accent');
      render();
      toast('Comprobaciones reiniciadas.');
      break;
  }
});
window.addEventListener('hashchange', () => {
  const section = location.hash === '#secrets' ? 'secrets' : 'deployments';
  if (state.section === section) return;
  state.section = section;
  render();
});
setupVault({
  redraw: render,
  icon,
  escape: escapeHtml,
  active: () => state.section === 'secrets',
  remoteActive: () =>
    state.section === 'deployments' &&
    state.destination === 'dinahosting' &&
    state.view === 'secrets',
  remoteTarget: () => dinahostingContext().id,
  localActive: () =>
    state.section === 'deployments' && state.destination === 'local' && state.view === 'secrets',
});
render();

setupLocal({
  redraw: render,
  icon,
  escape: escapeHtml,
  isLocal: () => state.section === 'deployments' && state.destination === 'local',
});

setupDinahosting({
  redraw: render,
  icon,
  escape: escapeHtml,
  active: () => state.section === 'deployments' && state.destination === 'dinahosting',
  changeView: (view) => {
    state.view = view;
    render();
  },
});
setupConfiguration({ redraw: render, escape: escapeHtml });
setupDeployment({
  redraw: render,
  escape: escapeHtml,
  canSwitch: () =>
    !state.running &&
    !localContext().busy &&
    !localContext().running &&
    !dinahostingContext().busy &&
    !hasUnsavedRuntimeSecrets() &&
    !hasUnsavedConfiguration(),
  changed: (ready = true) => {
    completed.clear();
    skipped.clear();
    awsSummaries.clear();
    awsIdentities.clear();
    awsSources.clear();
    awsError = '';
    executionId++;
    state.running = false;
    document.querySelector('[data-deployment-form]')?.remove();
    invalidateRuntimeVaults();
    invalidateConfiguration();
    void Promise.all([refreshLocal(), refreshDinahosting()]).then(() => {
      if (state.destination === 'aws') render();
      if (!ready || state.section !== 'deployments' || state.view !== 'secrets') return;
      if (state.destination === 'local') void openLocalVault();
      if (state.destination === 'dinahosting') void openDinahostingVault();
    });
  },
});
