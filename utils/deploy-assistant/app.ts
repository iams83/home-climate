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
import { createPlanRunner, isPlanRunning } from './plan-runner.js';
import { unifiedSource } from './secret-source.js';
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
  openUnifiedVault,
  hasUnsavedRuntimeSecrets,
} from './vault.js';

type Destination = 'local' | 'dinahosting' | 'aws';
const allDestinations: Destination[] = ['local', 'dinahosting', 'aws'];
const availableDestinations = () => {
  const context = deploymentContext();
  return context ? (context.enabledDestinations ?? allDestinations) : [];
};
type View = 'process' | 'config' | 'history';
type Process = 'test' | 'install' | 'update' | 'remove';
type Step = {
  id: string;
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
const awsSources = new Map<string, Record<string, string | boolean>>();
const awsPrerequisites = new Map<string, Record<string, string>>();
const awsPipelineExecutions = new Map<string, string>();
const awsPipelineSteps = new Set([
  'connection',
  'foundation',
  'catalog',
  'runtime',
  'build',
  'publish',
  'smoke',
]);
let awsPipelinePending: { key: string; index: number; message: string; retry?: string } | undefined;
type AwsReview = {
  id: string;
  project: string;
  account: string;
  region: string;
  profile: string;
  environment: string;
  revision: string;
  workspaceRevision?: string;
  assembly: string;
  stacks: {
    name: string;
    region: string;
    changed: boolean;
    tentative: boolean;
    resources: { action: string; type: string; id: string }[];
  }[];
};
const awsReviews = new Map<string, AwsReview>();
type AwsPlatformJob = {
  id: string;
  revision: string;
  workspaceRevision?: string;
  stack: string;
  account: string;
  region: string;
  changeSet: string;
  stackId?: string;
  cloudFormationStatus: string;
  status: 'running' | 'succeeded' | 'failed' | 'unknown';
  message: string;
  diagnostic?: { operation: string; code: string; exitCode?: number };
  deploymentDiagnostic?: { operation: string; code: string; exitCode?: number };
  eventDiagnostic?: { operation: string; code: string; exitCode?: number };
  events?: { time: string; resource: string; type: string; status: string }[];
  verifiedReview?: string;
  verifiedRevision?: string;
  verifiedAt?: string;
};
const awsPlatforms = new Map<string, AwsPlatformJob>();
const awsPlatformAttempts = new Map<
  string,
  { review: string; status: 'rejected' | 'unknown'; message: string }
>();
let platformConfirmation: { key: string; review: string; resumePlan: boolean } | undefined;
let awsAcceptance: { key: string; index: number; execution: string } | undefined;
let platformTimer: ReturnType<typeof setTimeout> | undefined;
let awsGitConfirmation:
  { key: string; index: number; review: string; skip: boolean; resumePlan: boolean } | undefined;
const completed = new Map<string, Set<number>>();
const skipped = new Map<string, Set<number>>();

const history: { target: string; step: string; time: string; skipped?: boolean; real?: boolean }[] =
  [];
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
    true,
  );
  const smoke = item(
    'smoke',
    'Comprobar la publicación',
    'Contrastar HTTPS, proyecto, entorno, SHA publicado y assets del frontend y backend en la URL real.',
    'Smoke de la revisión publicada',
    state.process === 'install' || state.process === 'update',
  );
  const accept = item(
    'accept',
    'Aceptar el flujo funcional',
    'Comprobar manualmente los servicios habilitados, persistencia y recuperación. Los servicios desactivados quedan fuera de esta aceptación.',
    'Verificación funcional con servicios reales',
    state.process === 'install' || state.process === 'update',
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
      'repository',
      'Comprobar Git y rama remota',
      'Comprobar el estado Git y pedir confirmación si hay cambios locales. Verificar que origin corresponde al repositorio del YAML y que HEAD coincide con la rama remota del entorno.',
      'Git remoto · rama y SHA esperados',
      true,
    ),
    ...base,
    bootstrap,
    item(
      'review',
      'Revisar pruebas, síntesis y cambios',
      'Ejecutar las suites, sintetizar los cuatro stacks y presentar su diff antes de modificar AWS.',
      'npm run check · CDK synth · CDK diff --method template',
      true,
    ),
    item(
      'platform',
      state.process === 'install' ? 'Crear la plataforma' : 'Revisar y actualizar la plataforma',
      'Crear o actualizar platform cuando corresponda. Esta operación modifica AWS y puede iniciar el pipeline.',
      'CDK deploy · plataforma del proyecto y entorno revisados',
      true,
    ),
    item(
      'connection',
      'Comprobar la conexión GitHub',
      'Verificar que la ejecución del SHA revisado completó Source. Si falta autorización, complétala en CodeConnections y vuelve a consultar.',
      'CodePipeline · Source',
      true,
    ),
    item(
      'foundation',
      'Seguir el pipeline hasta Foundation',
      'Identificar la ejecución por SHA y seguir Source, Tools y Foundation hasta obtener recursos y certificado reales.',
      'CodePipeline · Source → Tools → Foundation',
      true,
    ),
    item(
      'catalog',
      'Recoger el catálogo automáticamente',
      'Obtener ResourceCatalog del stack foundation, comprobar pertenencia y asociarlo al entorno. El usuario no necesita copiarlo manualmente.',
      'CloudFormation · ResourceCatalog',
      true,
    ),
    item(
      'runtime',
      'Preparar los secretos del runtime',
      'Añadir al secreto AWS las entradas necesarias para este SHA. Usa «-» en el almacén unificado para reutilizar el valor de AWS.',
      'Secrets Manager · combinar y verificar la versión',
      true,
    ),
    item(
      'build',
      'Seguir la construcción de la aplicación',
      'Comprobar que la imagen Lambda, el frontend y build-metadata.json corresponden al mismo SHA.',
      'CodePipeline · Application',
      true,
    ),
    item(
      'publish',
      'Seguir la publicación',
      'Verificar la generación, desplegar application, sincronizar el frontend y esperar la invalidación de CloudFront.',
      'CodePipeline · Publish',
      true,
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
  leaveAwsPlan();
  executionId++;
  state.running = false;
  state.destination = destination;
  state.view = 'config';
  if (destination === 'aws') state.step = done().size < steps().length ? done().size : 0;
  showDeploymentView(view);
  if (destination === 'local') void refreshLocal();
  if (destination === 'dinahosting') void refreshDinahosting();
}
function showDeploymentView(view: View) {
  if (state.destination === 'aws' && view !== 'process') leaveAwsPlan();
  if (state.destination === 'aws' && view === 'process' && state.view === 'config') {
    completed.clear();
    skipped.clear();
    awsSummaries.clear();
    awsIdentities.clear();
    awsSources.clear();
    awsPrerequisites.clear();
    awsReviews.clear();
    awsPlatformAttempts.clear();
    awsPipelineExecutions.clear();
    awsPipelinePending = undefined;
    awsError = '';
    state.step = 0;
  }
  state.view = view;
  render();
}
function renderSidebar() {
  const enabled = availableDestinations();
  const destinations = enabled.map((destination) => {
    const views = (['config', 'process', 'history'] as const).map((view) => {
      const active = destination === state.destination && view === state.view;
      return `<li><button class="nav-item${active ? ' active' : ''}" data-destination="${destination}" data-view="${view}" ${active ? 'aria-current="page"' : ''}>${icon({ process: 'play', config: 'settings', history: 'clock' }[view])}<span>${viewLabels[view]}</span></button></li>`;
    });
    return `<li class="destination-group"><h2 class="destination-heading">${icon({ local: 'monitor', dinahosting: 'server', aws: 'cloud' }[destination])}${labels[destination]}</h2><ul class="destination-views" role="list">${views.join('')}</ul></li>`;
  });
  return `<aside class="sidebar"><div class="sidebar-heading">DESPLIEGUES<button data-action="about" aria-label="Información del asistente">${icon('more')}</button></div>
    <nav class="destination-list" aria-label="Destinos de despliegue"><ul role="list">${destinations.join('')}</ul></nav>
    ${enabled.length ? `<div class="sidebar-note"><strong>${icon('info')}${state.destination === 'aws' ? 'Configuración AWS' : 'Asistente de despliegue'}</strong>${state.destination === 'aws' ? 'Revisa y despliega la plataforma, prepara los secretos y sigue CodePipeline por revisión.' : 'Selecciona un destino para configurar sus perfiles y ejecutar el plan de despliegue.'}</div>` : ''}</aside>`;
}
function renderHeading() {
  const context = deploymentContext(),
    env = context?.environment || 'dev';
  return `<div class="target-strip"><div class="target-identity">${icon('cloud')}<div><strong>AWS · ${escapeHtml(env)}</strong><code>Comprobaciones previas y despliegue de plataforma</code></div></div><button class="button quiet" data-deployment-action="branch" title="Cambiar rama Git">${icon('branch')}${escapeHtml(context?.branch || '…')} → ${escapeHtml(env)}</button></div>`;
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
  const prerequisites = awsPrerequisites.get(runKey());
  const review = awsReviews.get(runKey());
  const platform = awsPlatforms.get(runKey());
  const platformAttempt = awsPlatformAttempts.get(runKey());
  const sequence = awsPlan.state();
  const busy = state.running || isPlanRunning();
  const pipelinePending =
    awsPipelinePending?.key === runKey() && awsPipelinePending.index === state.step
      ? awsPipelinePending
      : undefined;
  return `<div class="overview"><div class="overview-cell"><div class="meta-label">Rama y entorno</div><div class="meta-value">${escapeHtml(context?.branch || '…')} → ${escapeHtml(context?.environment || '…')}</div></div><div class="overview-cell"><div class="meta-label">Cuenta y región configuradas</div><div class="meta-value">${summary ? escapeHtml(summary.account + ' · ' + summary.region) : 'Pendientes de validar'}</div></div><div class="overview-cell"><div class="meta-label">Identidad AWS</div><div class="meta-value">${identity ? escapeHtml(identity.account + ' · perfil ' + identity.profile) : 'Pendiente de comprobar con STS'}</div></div></div>
    <div class="process-toolbar"><h2 class="section-title">Plan de ejecución <span class="badge">${plan.length} pasos</span></h2><div class="segmented" aria-label="Proceso">${(['install', 'update', 'test', 'remove'] as Process[]).map((p) => `<button data-process="${p}" aria-pressed="${state.process === p}" class="${state.process === p ? 'active' : ''}" ${busy ? 'disabled' : ''}>${processLabels[p]}</button>`).join('')}</div><button type="button" class="button primary" data-action="${sequence.running ? 'stop-aws-plan' : 'run-aws-plan'}" ${!sequence.running && (busy || !context?.environment || hasUnsavedConfiguration()) ? 'disabled' : ''}>${icon(sequence.running ? 'stop' : 'play')}${sequence.running ? 'Detener secuencia' : sequence.status === 'waiting' ? 'Continuar plan' : 'Ejecutar plan'}</button></div>
    ${sequence.message ? `<p class="notice ${sequence.status === 'failed' ? 'production' : ''}" role="${sequence.status === 'failed' ? 'alert' : 'status'}">${escapeHtml(sequence.message)}</p>` : ''}
    <div class="plan-grid"><section class="panel"><div class="panel-heading"><span>${processLabels[state.process]}</span><span>IMPLEMENTACIÓN POR PASOS</span></div><div class="step-list">${plan.map((s, i) => `<button class="step ${state.step === i ? 'selected' : ''} ${omitted().has(i) ? 'skipped' : completedSteps.has(i) ? 'done' : ''}" data-step="${i}" aria-current="${state.step === i ? 'step' : 'false'}"><span class="step-number">${omitted().has(i) ? icon('chevron') : completedSteps.has(i) ? icon('check') : String(i + 1).padStart(2, '0')}</span><span class="step-text"><strong>${escapeHtml(s.title)}</strong><small>${omitted().has(i) ? 'Omitido por el usuario' : completedSteps.has(i) ? 'Comprobado' : s.implemented ? (s.id === 'platform' ? 'Disponible · modifica AWS' : 'Disponible · comprobación real') : 'Pendiente de implementación'}</small></span>${icon(state.step === i ? 'chevron' : s.manual ? 'external' : 'terminal')}</button>`).join('')}</div><div class="plan-foot"><p><span>Pasos comprobados u omitidos</span><span>${completedSteps.size} / ${plan.length}</span></p><progress class="progress-track" value="${completedSteps.size}" max="${plan.length}" aria-label="Pasos comprobados u omitidos"></progress><p>Las omisiones no acreditan la operación.</p></div></section>
    <section class="panel"><div class="panel-heading"><span>Detalle del paso</span><span class="badge ${pending ? 'warn' : 'accent'}">${pending ? 'PENDIENTE' : 'DISPONIBLE'}</span></div><div class="detail-body"><div class="step-kicker">PASO ${String(state.step + 1).padStart(2, '0')} / ${String(plan.length).padStart(2, '0')}</div><h2>${escapeHtml(current.title)}</h2><p class="detail-description">${escapeHtml(current.description)}</p>${renderStepOperations(current.operations, escapeHtml, pending ? 'Operación prevista, pendiente de implementación.' : undefined)}
    <div class="command-block"><div class="command-label"><span>Operación</span><span>${pending ? 'PENDIENTE DE IMPLEMENTACIÓN' : ['platform', 'runtime'].includes(current.id) ? 'MODIFICA AWS' : 'COMPROBACIÓN REAL'}</span></div><code>${escapeHtml(current.command)}</code></div>
    ${pipelinePending && pipelinePending.message !== sequence.message ? `<p class="notice" role="status">${escapeHtml(pipelinePending.message)}</p>` : ''}
    ${pipelinePending?.retry ? `<div class="detail-actions"><button type="button" class="button quiet" data-action="retry-aws-publish" ${busy ? 'disabled' : ''}>Reintentar Publish</button><code>${escapeHtml(pipelinePending.retry)}</code></div>` : ''}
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
                      `<dt>${escapeHtml(label)}</dt><dd><code>${escapeHtml(String(value))}</code></dd>`,
                  )
                  .join('')}</dl>`
              : ''
          }`
        : ''
    }
    ${awsError && awsError !== sequence.message && !(current.id === 'platform' && platformAttempt) ? `<div class="notice production" role="alert">${escapeHtml(awsError)}</div>` : ''}
    ${
      current.id === 'repository'
        ? `<p class="notice">Comprueba origin y la rama ${escapeHtml(context?.environment || '')} con Git. Si hay cambios locales, confirma la continuación. El SHA remoto debe coincidir con HEAD. El acceso Git es independiente de la conexión GitHub de AWS.</p>${
            source
              ? `<dl>${Object.entries(source)
                  .map(
                    ([label, value]) =>
                      `<dt>${escapeHtml(label)}</dt><dd><code>${escapeHtml(String(value))}</code></dd>`,
                  )
                  .join('')}</dl>`
              : ''
          }`
        : ''
    }
    ${
      current.id === 'bootstrap'
        ? `<p class="notice">Consulta la zona pública de Route 53, CDKToolkit y su versión en la región configurada y us-east-1 con el perfil seleccionado. Si falta bootstrap, indica cómo prepararlo como administración de cuenta. Solo lectura; la delegación del registrador y los permisos de despliegue quedan pendientes.</p>${
            prerequisites
              ? `<dl>${Object.entries(prerequisites)
                  .map(
                    ([label, value]) =>
                      `<dt>${escapeHtml(label)}</dt><dd><code>${escapeHtml(value)}</code></dd>`,
                  )
                  .join('')}</dl>`
              : ''
          }`
        : ''
    }
    ${current.id === 'review' ? `<p class="notice">Ejecuta las suites completas, sintetiza los cuatro stacks y compara sus plantillas con AWS. Puede tardar varios minutos. Los valores de propiedades quedan fuera del resumen. No crea change sets ni despliega; application puede ser provisional hasta disponer de catálogo y certificado reales.</p>${review ? `<p>Revisión: <code>${escapeHtml(review.workspaceRevision || review.revision)}</code></p><p>Ensamblado local: <code>${escapeHtml(review.assembly)}</code></p>${review.stacks.map((stack) => `<section><h3>${escapeHtml(stack.name)}</h3><p>${escapeHtml(stack.region)} · ${stack.changed ? 'Con cambios' : 'Sin cambios'}${stack.tentative ? (review.workspaceRevision ? ' · Provisional: cambios locales confirmados' : ' · Provisional: catálogo o certificado pendiente') : ''}</p>${stack.resources.length ? `<ul>${stack.resources.map((resource) => `<li><code>${escapeHtml(resource.action)} ${escapeHtml(resource.type)} ${escapeHtml(resource.id)}</code></li>`).join('')}</ul>` : stack.changed ? '<p>Cambios en parámetros, salidas u otras secciones de la plantilla.</p>' : ''}</section>`).join('')}` : ''}` : ''}
    ${
      current.id === 'platform'
        ? `<p class="notice">Despliega solo la plataforma de la revisión confirmada. Puede iniciar CodePipeline. Cerrar la página no cancela AWS; consulta el estado antes de repetir una operación.</p>${platformAttempt ? `<div class="notice production" role="alert"><strong>${platformAttempt.status === 'rejected' ? 'Nuevo despliegue no iniciado: falló una comprobación previa.' : 'No se ha confirmado el envío del intento actual.'}</strong><p>${escapeHtml(platformAttempt.message)}</p><p>Revisión del intento: <code>${escapeHtml(platformAttempt.review)}</code></p></div>` : ''}${
            platform
              ? `${review && platform.id !== review.id && platform.verifiedReview !== review.id ? '<h3>Último trabajo registrado · revisión anterior</h3>' : '<h3>Resultado de la plataforma</h3>'}<dl><dt>Trabajo</dt><dd><code>${escapeHtml(platform.id)}</code></dd><dt>Stack</dt><dd><code>${escapeHtml(platform.stack)}</code></dd><dt>CloudFormation</dt><dd>${escapeHtml(platform.cloudFormationStatus)}</dd><dt>Change set</dt><dd><code>${escapeHtml(platform.changeSet)}</code></dd><dt>Revisión desplegada</dt><dd><code>${escapeHtml(platform.workspaceRevision || platform.revision)}</code></dd>${platform.verifiedRevision ? `<dt>Última revisión verificada sin cambios</dt><dd><code>${escapeHtml(platform.verifiedRevision)}</code></dd>` : ''}</dl><p class="notice" role="status">${escapeHtml(platform.message)}</p>${[
                  platform.diagnostic,
                  platform.deploymentDiagnostic,
                  platform.eventDiagnostic,
                ]
                  .filter(Boolean)
                  .map(
                    (diagnostic) =>
                      `<p class="notice production">${escapeHtml(diagnostic!.operation)}: ${escapeHtml(diagnostic!.code)}${diagnostic!.exitCode !== undefined ? ` · código de salida ${diagnostic!.exitCode}` : ''}</p>`,
                  )
                  .join(
                    '',
                  )}${platform.events?.length ? `<h3>Eventos recientes de CloudFormation</h3><ul>${platform.events.map((event) => `<li><code>${escapeHtml(new Date(event.time).toLocaleTimeString('es-ES'))} · ${escapeHtml(event.resource)} · ${escapeHtml(event.status)}</code></li>`).join('')}</ul>` : ''}`
              : ''
          }<button class="button quiet" data-action="platform-state">Consultar estado de plataforma</button>`
        : ''
    }
    <div class="notice">${pending ? 'Este paso todavía no se ejecuta. Puedes consultar el recorrido o saltarlo para explorar los siguientes; saltar no crea recursos ni confirma resultados.' : earlierPending ? 'Completa u omite los pasos anteriores para continuar.' : checked ? 'Operación terminada correctamente.' : current.id === 'platform' ? 'Requiere una revisión vigente y confirmación de los cambios.' : 'Ejecuta la comprobación para obtener un resultado real.'}</div>
    <div class="detail-actions">${completedSteps.has(state.step) && state.step < plan.length - 1 ? `<button class="button primary" data-step="${state.step + 1}" ${busy ? 'disabled' : ''}>Ir al siguiente paso</button>` : ''}<button class="button primary" data-action="run" ${busy || earlierPending || pending ? 'disabled' : ''}>${state.running ? (current.id === 'platform' ? 'Desplegando…' : 'Comprobando…') : pending ? 'Pendiente de implementación' : current.id === 'platform' ? 'Revisar y desplegar plataforma' : current.id === 'runtime' ? 'Preparar los secretos del runtime' : current.id === 'accept' ? 'Revisar y confirmar la aceptación' : checked ? 'Repetir comprobación' : 'Ejecutar comprobación'}</button><button class="button quiet" data-action="skip" ${busy || omitted().has(state.step) ? 'disabled' : ''}>Saltar paso</button><button class="button quiet" data-view="config">Configuración</button></div></div></section></div>`;
}
function renderConfig() {
  return (
    '<p class="notice">Cuenta, región, DNS y repositorio se definen en YAML. Selecciona el perfil CLI/SSO en Selección y acceso. En Proceso puedes revisar y desplegar la plataforma, preparar los secretos y seguir CodePipeline por revisión.</p>' +
    renderRuntimeConfiguration('aws') +
    renderDeploymentConfiguration('aws')
  );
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
  const enabled = availableDestinations();
  if (enabled[0] && !enabled.includes(state.destination)) {
    state.destination = enabled[0];
    state.view = 'config';
  }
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
  const deployment = deploymentContext();
  const stopLocal =
    deployment && !enabled.includes('local') && localContext().running
      ? `<button class="button quiet" data-local-control="stop" data-disabled-local-stop ${localContext().busy ? 'disabled' : ''}>${icon('monitor')}Detener servidor local</button>`
      : '';
  if (!enabled.length) {
    app.innerHTML = `<div class="workbench">${renderActivity()}${renderSidebar()}<main class="main"><div class="editor"><div class="notice" role="status">${deployment ? 'No hay destinos de despliegue habilitados.' : 'Consultando destinos de despliegue…'}</div>${stopLocal}</div></main><footer class="statusbar">${deployment ? `<button data-deployment-action="branch">${icon('branch')}${escapeHtml(deployment.branch)}</button>` : ''}</footer></div>`;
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
    <main class="main"><div class="editor">${stopLocal}${local ? renderLocal(state.view) : remote ? renderDinahosting(state.view) : renderHeading() + { process: renderProcess, config: renderConfig, history: renderHistory }[state.view]()}</div>${renderTerminal()}</main>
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
function invalidateAwsFrom(index: number) {
  awsPipelinePending = undefined;
  if (index <= steps().findIndex((step) => step.id === 'connection'))
    awsPipelineExecutions.delete(runKey());
  for (const value of [...done()]) if (value >= index) done().delete(value);
  for (const value of [...omitted()]) if (value >= index) omitted().delete(value);
  if (index <= steps().findIndex((step) => step.id === 'configuration'))
    awsSummaries.delete(runKey());
  if (index <= steps().findIndex((step) => step.id === 'identity')) awsIdentities.delete(runKey());
  if (index <= steps().findIndex((step) => step.id === 'repository')) awsSources.delete(runKey());
  if (index <= steps().findIndex((step) => step.id === 'bootstrap'))
    awsPrerequisites.delete(runKey());
  if (index <= steps().findIndex((step) => step.id === 'review')) {
    awsReviews.delete(runKey());
    awsPlatformAttempts.delete(runKey());
  }
  awsError = '';
}
function confirmAwsGit(
  result: { code?: string; review?: string; error?: string },
  skip = false,
  resumePlan = false,
) {
  if (
    steps()[state.step]?.id !== 'repository' ||
    result.code !== 'GIT_CONFIRMATION_REQUIRED' ||
    !result.review ||
    !/^[a-f0-9]{64}$/.test(result.review)
  )
    return false;
  awsGitConfirmation = {
    key: runKey(),
    index: state.step,
    review: result.review,
    skip,
    resumePlan,
  };
  showDialog(
    'Continuar con cambios en Git',
    `<p>${escapeHtml(result.error || 'Git tiene cambios. La versión que se va a desplegar podría no ser trazable. ¿Quieres continuar?')}</p><p>CodePipeline publicará el commit de la rama remota, sin incluir los cambios locales.</p>`,
    '<button class="button quiet" data-close>Cancelar</button><button class="button primary" data-action="confirm-aws-git">Continuar con estos cambios</button>',
  );
  return true;
}
async function runAwsStep(
  gitProof: Record<string, string> = {},
  resumePlan = false,
  retry?: string,
) {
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
  const index = state.step;
  if (plan.some((_, i) => i < index && !done().has(i))) return;
  if (current.id === 'accept') {
    const execution = awsPipelineExecutions.get(runKey());
    const smokeIndex = plan.findIndex(({ id }) => id === 'smoke');
    if (!execution || !done().has(smokeIndex) || omitted().has(smokeIndex)) {
      toast('Completa el smoke público de esta ejecución antes de confirmar la aceptación.');
      return;
    }
    awsAcceptance = { key: runKey(), index, execution };
    showDialog(
      current.title,
      `<p>${escapeHtml(current.description)}</p><p>Confirma solo después de hacer estas comprobaciones en la aplicación publicada. Ejecución: <code>${escapeHtml(execution)}</code>.</p>`,
      '<button class="button quiet" data-close>Cancelar</button><button class="button primary" data-action="confirm-aws-acceptance">He comprobado el flujo funcional</button>',
    );
    return;
  }
  if (current.id === 'platform') {
    const key = runKey();
    const job = await refreshAwsPlatform();
    if (key !== runKey() || state.destination !== 'aws' || (resumePlan && awsPlan.state().stopping))
      return;
    if (job && ['running', 'unknown'].includes(job.status)) return;
    const review = awsReviews.get(runKey());
    if (!review) {
      toast(
        'Ejecuta Revisar pruebas, síntesis y cambios antes de desplegar; saltarlo no autoriza cambios.',
      );
      return;
    }
    if (job?.id === review.id || job?.verifiedReview === review.id) return;
    const attempt = awsPlatformAttempts.get(key);
    if (attempt?.review === review.id && attempt.status === 'unknown') {
      toast(
        'El envío anterior no está resuelto. Consulta su estado antes de iniciar otro intento.',
      );
      return;
    }
    platformConfirmation = { key: runKey(), review: review.id, resumePlan };
    showDialog(
      'Desplegar la plataforma AWS',
      `<p>Cuenta <strong>${escapeHtml(review.account)}</strong> · ${escapeHtml(review.region)} · ${escapeHtml(review.environment)} · perfil ${escapeHtml(review.profile)}.</p><p>Proyecto: <code>${escapeHtml(review.project)}</code><br />Revisión: <code>${escapeHtml(review.workspaceRevision || review.revision)}</code></p>${review.workspaceRevision ? '<p>Se han aceptado cambios locales. CodePipeline publicará el commit remoto, sin incluirlos.</p>' : ''}<p>Se creará o actualizará solo la plataforma revisada, incluidos sus roles y pipeline. Puede iniciar una publicación. Los recursos compartidos de DNS y bootstrap no se modifican.</p>`,
      '<button class="button quiet" data-close>Cancelar</button><button class="button primary" data-action="confirm-platform">Confirmar despliegue</button>',
    );
    return;
  }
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
    if (resumePlan && awsPlan.state().stopping) return;
    const pipeline = awsPipelineSteps.has(current.id);
    const request = async (data: Record<string, unknown> = {}) => {
      const response = await fetch(pipeline ? '/api/aws/pipeline' : '/api/aws/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': context.csrf },
        body: JSON.stringify({ context: context.context, step: current.id, ...data }),
      });
      return { response, result: await response.json() };
    };
    let { response, result } = await request(
      pipeline
        ? {
            execution: retry || awsPipelineExecutions.get(key),
            ...(current.id === 'runtime'
              ? { operation: 'inspect' }
              : retry
                ? { operation: 'retry' }
                : {}),
          }
        : gitProof,
    );
    if (current.id === 'runtime' && response.ok && !result.waiting) {
      if (
        id !== executionId ||
        key !== runKey() ||
        result.context !== context.context ||
        result.environment !== context.environment
      )
        return;
      const names: string[] = result.names;
      const values: Record<string, string> = Object.create(null);
      if (names.length) {
        const vault = unifiedSource();
        if (!vault.unlocked() || vault.dirty())
          throw new Error(
            'Desbloquea el almacén unificado y guarda los cambios antes de preparar los secretos AWS.',
          );
        const available = new Set(vault.names());
        const missing = names.filter((name) => !available.has(name));
        if (missing.length)
          throw new Error(
            `Completa las entradas del almacén unificado: ${missing.join(', ')}. Usa «-» cuando el valor ya esté en AWS.`,
          );
        for (const name of names) values[name] = vault.value(name);
      }
      ({ response, result } = await request({
        operation: 'sync',
        execution: result.execution,
        values,
      }));
    }
    if (id !== executionId || key !== runKey()) return;
    if (!response.ok) {
      if (resumePlan && awsPlan.state().stopping) return;
      if (confirmAwsGit(result, false, resumePlan)) return;
      throw new Error(result.error || 'La comprobación AWS ha fallado.');
    }
    if (result.context !== context.context || result.environment !== context.environment)
      throw new Error('Cambió el contexto de la comprobación. Vuelve a ejecutarla.');
    if (pipeline && result.execution) awsPipelineExecutions.set(key, result.execution);
    if (result.waiting) {
      awsPipelinePending = {
        key,
        index,
        message: result.waiting,
        ...(result.retry ? { retry: result.execution } : {}),
      };
      addLog(result.waiting, 'warn');
      return;
    }
    if (result.summary) awsSummaries.set(key, result.summary);
    if (result.identity) awsIdentities.set(key, result.identity);
    if (result.source) awsSources.set(key, result.source);
    if (result.prerequisites) awsPrerequisites.set(key, result.prerequisites);
    if (result.review) awsReviews.set(key, result.review);
    for (const message of result.messages || []) addLog(message, 'success');
    done().add(index);
    history.unshift({
      target: 'AWS / ' + context.environment,
      step: current.title,
      time: new Date().toLocaleTimeString('es-ES'),
      real: true,
    });
    if (current.id !== 'review' && state.step < plan.length - 1) state.step++;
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
const awsPlan = createPlanRunner({
  snapshot: () => {
    const key = runKey();
    const platform = awsPlatforms.get(key);
    const review = awsReviews.get(key)?.id;
    const matchesReview =
      review && (platform?.id === review || platform?.verifiedReview === review);
    return {
      key: `${state.section}:${state.view}:${key}`,
      steps: steps().map(({ id, title }, index) => ({
        id,
        title,
        completed: done().has(index) && { skipped: omitted().has(index) },
      })),
      job:
        matchesReview && platform
          ? {
              step: 'platform',
              status: platform.status === 'unknown' ? 'failed' : platform.status,
              error: platform.message,
            }
          : undefined,
      error: awsError || undefined,
    };
  },
  refresh: async () => {
    await refreshDeployment();
  },
  select: (step) => {
    state.step = steps().findIndex(({ id }) => id === step.id);
  },
  pauseReason: (step) => {
    if (!steps()[state.step]?.implemented)
      return `«${step.title}» está pendiente de implementación.`;
    if (step.id === 'runtime')
      return 'Ejecuta Preparar los secretos del runtime para confirmar la copia a Secrets Manager.';
    if (step.id === 'accept')
      return 'Comprueba los servicios habilitados y confirma la aceptación funcional.';
    if (step.id === 'platform' && !awsReviews.has(runKey()))
      return 'Ejecuta Revisar pruebas, síntesis y cambios antes de desplegar la plataforma.';
  },
  execute: async (step) => {
    const index = state.step;
    await runAwsStep({}, true);
    if (done().has(index)) return true;
    if (awsPipelinePending?.key === runKey() && awsPipelinePending.index === index)
      return { pause: awsPipelinePending.message };
    if (step.id === 'repository' && awsGitConfirmation?.key === runKey() && modal.open)
      return { pause: 'Confirma si quieres continuar con cambios locales en Git.' };
    if (step.id === 'platform' && !awsError)
      return {
        pause:
          platformConfirmation?.key === runKey() && modal.open
            ? 'Revisa y confirma el despliegue de la plataforma.'
            : 'Consulta el estado de la plataforma antes de continuar.',
      };
    return false;
  },
  changed: () => {
    if (state.section === 'deployments' && state.destination === 'aws' && state.view === 'process')
      render();
  },
});
function dismissAwsConfirmation() {
  if (!awsGitConfirmation && !platformConfirmation && !awsAcceptance) return;
  awsGitConfirmation = undefined;
  platformConfirmation = undefined;
  awsAcceptance = undefined;
  awsPlan.reset();
  render();
}
function leaveAwsPlan() {
  if (awsPlan.state().running) awsPlan.stop();
  else awsPlan.reset();
  if (awsGitConfirmation || platformConfirmation || awsAcceptance) {
    awsGitConfirmation = undefined;
    platformConfirmation = undefined;
    awsAcceptance = undefined;
    modal.close();
  }
}
async function refreshAwsPlatform(): Promise<AwsPlatformJob | null | undefined> {
  const key = runKey(),
    context = deploymentContext();
  if (state.destination !== 'aws' || !context?.context) return;
  try {
    const response = await fetch(
      '/api/aws/platform/state?context=' + encodeURIComponent(context.context),
      {
        cache: 'no-store',
        headers: { 'X-CSRF-Token': context.csrf },
      },
    );
    const result = await response.json();
    if (key !== runKey()) return;
    if (!response.ok) throw new Error(result.error || 'No se pudo consultar la plataforma.');
    if (result.context !== context.context || result.environment !== context.environment)
      throw new Error('Cambió el contexto. Vuelve a consultar el estado de plataforma.');
    const job: AwsPlatformJob | null = result.job;
    if (job) {
      const previous = awsPlatforms.get(key);
      awsPlatforms.set(key, job);
      const reviewId = awsReviews.get(key)?.id;
      const matchesReview = Boolean(
        reviewId && (reviewId === job.id || reviewId === job.verifiedReview),
      );
      if (matchesReview) awsPlatformAttempts.delete(key);
      if (!awsPlatformAttempts.has(key)) awsError = '';
      if (
        previous?.status !== job.status ||
        previous?.message !== job.message ||
        previous?.cloudFormationStatus !== job.cloudFormationStatus
      )
        addLog(
          `CloudFormation ${job.cloudFormationStatus}: ${job.message}`,
          job.status === 'succeeded' ? 'success' : job.status === 'running' ? '' : 'warn',
        );
      for (const field of ['diagnostic', 'deploymentDiagnostic', 'eventDiagnostic'] as const) {
        const diagnostic = job[field];
        if (diagnostic && JSON.stringify(diagnostic) !== JSON.stringify(previous?.[field]))
          addLog(
            `${diagnostic.operation}: ${diagnostic.code}${diagnostic.exitCode !== undefined ? ' · código de salida ' + diagnostic.exitCode : ''}`,
            'warn',
          );
      }
      const knownEvents = new Set(previous?.events?.map((entry) => JSON.stringify(entry)));
      for (const event of [...(job.events || [])].reverse())
        if (!knownEvents.has(JSON.stringify(event)))
          addLog(
            `${new Date(event.time).toLocaleTimeString('es-ES')} · ${event.resource} · ${event.type} · ${event.status}`,
            /FAILED|ROLLBACK/.test(event.status) ? 'warn' : '',
          );
      if (job.status === 'succeeded' && matchesReview) {
        const index = steps().findIndex((step) => step.id === 'platform');
        done().add(index);
        omitted().delete(index);
      }
      state.running = job.status === 'running';
      clearTimeout(platformTimer);
      if (job.status === 'running')
        platformTimer = setTimeout(() => {
          if (key === runKey()) void refreshAwsPlatform();
        }, 3000);
    }
    render();
    return job;
  } catch (cause) {
    if (key === runKey()) {
      state.running = false;
      awsError =
        cause instanceof Error
          ? cause.message
          : 'No se pudo consultar AWS. Consulta el estado antes de repetir.';
      render();
    }
    // A failed state query never authorizes a fresh deployment.
    return { status: 'unknown' } as AwsPlatformJob;
  }
}
async function deployAwsPlatform() {
  const confirmation = platformConfirmation,
    context = deploymentContext();
  platformConfirmation = undefined;
  modal.close();
  if (
    !confirmation ||
    confirmation.key !== runKey() ||
    !context ||
    state.running ||
    hasUnsavedConfiguration() ||
    awsReviews.get(runKey())?.id !== confirmation.review
  )
    return;
  const key = runKey();
  state.running = true;
  awsError = '';
  render();
  try {
    const response = await fetch('/api/aws/platform', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': context.csrf },
      body: JSON.stringify({
        context: context.context,
        review: confirmation.review,
        confirmation: 'confirmed',
      }),
    });
    const result = await response.json();
    if (key !== runKey()) return;
    if (!response.ok)
      throw Object.assign(
        new Error(
          result.error || 'No se pudo iniciar la plataforma. Consulta su estado antes de repetir.',
        ),
        { operationStarted: result.operationStarted },
      );
    if (result.context !== context.context || result.environment !== context.environment)
      throw new Error('Cambió el contexto. Consulta el estado de plataforma.');
    awsPlatforms.set(key, result.job);
    awsPlatformAttempts.delete(key);
    await refreshAwsPlatform();
    return confirmation.resumePlan;
  } catch (cause) {
    if (key === runKey()) {
      state.running = false;
      awsError =
        cause instanceof Error
          ? cause.message
          : 'Se perdió la respuesta. Consulta el estado antes de repetir.';
      awsPlatformAttempts.set(key, {
        review: confirmation.review,
        status:
          cause &&
          typeof cause === 'object' &&
          'operationStarted' in cause &&
          cause.operationStarted === false
            ? 'rejected'
            : 'unknown',
        message: awsError,
      });
      addLog(`Intento de plataforma ${confirmation.review}: ${awsError}`, 'warn');
      render();
    }
  }
}
async function skipScenarioStep(gitProof: Record<string, string> = {}) {
  if (state.destination !== 'aws' || state.running) return;
  const plan = steps(),
    current = plan[state.step];
  if (!current) return;
  invalidateAwsFrom(state.step);
  if (current.id === 'repository') {
    const key = runKey(),
      id = ++executionId;
    state.running = true;
    render();
    try {
      await refreshDeployment();
      const context = deploymentContext();
      if (key !== runKey() || id !== executionId || !context) return;
      const response = await fetch('/api/aws/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': context.csrf },
        body: JSON.stringify({
          context: context.context,
          step: 'repository',
          skip: 'true',
          ...gitProof,
        }),
      });
      const result = await response.json();
      if (key !== runKey() || id !== executionId) return;
      if (!response.ok) {
        if (confirmAwsGit(result, true)) return;
        throw new Error(
          result.error || 'No se pudo comprobar Git antes de omitir la consulta remota.',
        );
      }
      if (result.context !== context.context || result.environment !== context.environment)
        throw new Error('Cambió el contexto Git. Repite la comprobación.');
      for (const message of result.messages || []) addLog(message, 'warn');
    } catch (cause) {
      awsError = cause instanceof Error ? cause.message : 'No se pudo comprobar Git.';
      addLog(awsError, 'warn');
      return;
    } finally {
      if (id === executionId) {
        state.running = false;
        render();
      }
    }
  }
  done().add(state.step);
  omitted().add(state.step);
  const context = `${labels[state.destination]} / ${target().name}`;
  history.unshift({
    target: context,
    step: current.title,
    time: new Date().toLocaleTimeString('es-ES'),
    skipped: true,
    real: current.id === 'repository',
  });
  addLog(`«${current.title}»: omitido por el usuario. La operación no se ha ejecutado.`, 'warn');
  if (state.step < plan.length - 1) state.step++;
  render();
}
modal.addEventListener('cancel', dismissAwsConfirmation);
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
    leaveAwsPlan();
    state.section = 'secrets';
    location.hash = 'secrets';
    render();
    void openUnifiedVault();
    return;
  }
  if (button.dataset.action === 'deployments') {
    state.section = 'deployments';
    location.hash = 'deployments';
    if (availableDestinations().includes(state.destination)) navigate(state.destination);
    else render();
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
    (state.destination === 'local' || button.dataset.localControl === 'stop') &&
    (await localClick(button))
  )
    return;
  const d = button.dataset;
  if (d.view) {
    const destination = d.destination ?? state.destination;
    if (
      !availableDestinations().includes(destination as Destination) ||
      !Object.hasOwn(viewLabels, d.view)
    )
      return;
    const view = d.view as View;
    if (destination === state.destination) return showDeploymentView(view);
    return navigate(destination as Destination, view);
  }
  if (d.process) {
    if (state.running || isPlanRunning()) return;
    leaveAwsPlan();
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
    if (state.running || isPlanRunning()) return;
    awsError = '';
    state.step = Number(d.step);
    render();
    return;
  }
  if (d.close !== undefined) {
    modal.close();
    dismissAwsConfirmation();
    return;
  }
  switch (d.action) {
    case 'confirm-aws-git': {
      const confirmation = awsGitConfirmation;
      awsGitConfirmation = undefined;
      modal.close();
      if (!confirmation || confirmation.key !== runKey() || confirmation.index !== state.step)
        break;
      const proof = { confirmation: 'confirmed', review: confirmation.review };
      if (confirmation.skip) await skipScenarioStep(proof);
      else {
        await runAwsStep(proof, confirmation.resumePlan);
        if (confirmation.resumePlan && done().has(confirmation.index)) await awsPlan.resume();
      }
      break;
    }
    case 'confirm-platform':
      if (await deployAwsPlatform()) void awsPlan.resume();
      break;
    case 'confirm-aws-acceptance': {
      const acceptance = awsAcceptance;
      awsAcceptance = undefined;
      modal.close();
      if (
        !acceptance ||
        acceptance.key !== runKey() ||
        acceptance.index !== state.step ||
        awsPipelineExecutions.get(runKey()) !== acceptance.execution
      )
        break;
      done().add(acceptance.index);
      omitted().delete(acceptance.index);
      history.unshift({
        target: 'AWS / ' + target().id,
        step: 'Aceptación funcional confirmada por el usuario',
        time: new Date().toLocaleTimeString('es-ES'),
        real: true,
      });
      addLog('Aceptación funcional confirmada por el usuario.', 'success');
      await awsPlan.resume();
      render();
      break;
    }
    case 'platform-state':
      await refreshAwsPlatform();
      break;
    case 'run':
      if (!isPlanRunning()) {
        const index = state.step;
        const prepareSecrets = steps()[index]?.id === 'runtime';
        await runAwsStep();
        if (prepareSecrets && done().has(index)) await awsPlan.resume();
      }
      break;
    case 'retry-aws-publish':
      if (
        !isPlanRunning() &&
        !state.running &&
        steps()[state.step]?.id === 'publish' &&
        awsPipelinePending?.key === runKey() &&
        awsPipelinePending.index === state.step &&
        awsPipelinePending.retry
      )
        await runAwsStep({}, false, awsPipelinePending.retry);
      break;
    case 'skip':
      if (!isPlanRunning()) await skipScenarioStep();
      break;
    case 'run-aws-plan':
      if (
        state.destination === 'aws' &&
        state.view === 'process' &&
        !state.running &&
        !hasUnsavedConfiguration()
      ) {
        awsError = '';
        await awsPlan.start();
      }
      break;
    case 'stop-aws-plan':
      awsPlan.stop();
      break;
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
        '<p>Asistente de despliegue, inspirado en el espacio de trabajo de VS Code.</p><p>Local: un checkout.<br />Local y Dinahosting: entorno inferido de Git.<br />AWS: configuración según Git y comprobaciones previas.</p><p>Local ejecuta comprobaciones y comandos reales, y controla su propio proceso Node. Dinahosting empaqueta, compara y sube por SFTP con comprobación de huella SSH. AWS comprueba configuración, herramientas, identidad STS, Git/rama remota, zona DNS, bootstrap CDK y revisión de cambios. El aprovisionamiento está en desarrollo. El gestor de secretos abre y edita ficheros cifrados en tu navegador.</p>',
      );
      break;
    case 'reset':
      leaveAwsPlan();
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
      awsPrerequisites.clear();
      awsReviews.clear();
      awsPlatformAttempts.clear();
      awsPipelineExecutions.clear();
      awsPipelinePending = undefined;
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
  leaveAwsPlan();
  state.section = section;
  render();
});
setupVault({
  redraw: render,
  icon,
  escape: escapeHtml,
  active: () => state.section === 'secrets',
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
    !isPlanRunning() &&
    !localContext().busy &&
    !localContext().running &&
    !dinahostingContext().busy &&
    !hasUnsavedRuntimeSecrets() &&
    !hasUnsavedConfiguration(),
  changed: () => {
    leaveAwsPlan();
    completed.clear();
    skipped.clear();
    awsSummaries.clear();
    awsIdentities.clear();
    awsSources.clear();
    awsPrerequisites.clear();
    awsReviews.clear();
    awsPlatformAttempts.clear();
    awsPipelineExecutions.clear();
    awsPipelinePending = undefined;
    awsError = '';
    executionId++;
    state.running = false;
    document.querySelector('[data-deployment-form]')?.remove();
    invalidateConfiguration();
    void Promise.all([refreshLocal(), refreshDinahosting()]).then(() => {
      if (state.destination === 'aws') render();
    });
  },
});
