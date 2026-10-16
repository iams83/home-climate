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
type Process = 'test' | 'install' | 'update';
type Step = {
  id?: string;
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
const processLabels = { test: 'Test', install: 'Aprovisionamiento', update: 'Actualización' };
const state = {
  section: (location.hash === '#secrets' ? 'secrets' : 'deployments') as 'deployments' | 'secrets',
  destination: 'local' as Destination,
  view: 'config' as View,
  process: 'install' as Process,
  branch: 'dev',
  step: 2,
  terminalTab: 'output',
  terminalOpen: true,
  running: false,
};
const completed = new Map<string, Set<number>>();
const skipped = new Map<string, Set<number>>();

const history: { target: string; step: string; time: string; skipped?: boolean; real?: boolean }[] =
  [];
let gitConfirmation: { context: string; csrf: string; key: string; skip: boolean } | undefined;
const logs: Log[] = [
  {
    time: '10:42:01',
    text: '[DEMO] Asistente listo. Escenario: Dinahosting / desarrollo.',
    kind: 'accent',
  },
  {
    time: '10:42:02',
    text: '[DEMO] Requisitos de ejemplo: Node 24 · Passenger · MariaDB.',
    kind: 'success',
  },
  {
    time: '10:42:03',
    text: '[DEMO] Configuración de ejemplo preparada. Siguiente: construir el paquete.',
    kind: '',
  },
];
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
    url: env === 'main' ? 'https://mi-proyecto.example' : 'https://mi-proyecto-dev.example',
    path: 'mi-proyecto-' + env + ' · eu-west-1',
    database: 'mi-proyecto-' + env + '-documents',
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
const awsOperations: Record<string, string[]> = {
  'Comprobar que Git está limpio': [
    'Consultar Git local: rama, revisión, cambios preparados, sin preparar y no versionados; exigir consentimiento vigente si hay cambios. Esta comprobación sí se ejecuta.',
  ],
  'Validar la configuración': [
    'Recorrido simulado: componer YAML público, montaje, YAML privado seleccionado y catálogo AWS; resolver referencias y comprobar esquema y pertenencia al proyecto/entorno.',
  ],
  'Ejecutar las pruebas': [
    'Recorrido simulado: comprobar TypeScript del launcher y ejecutar aplicación, infraestructura y release con identidad de build fija.',
    'Salidas previstas de esos comandos: packages/*/dist, apps/*/dist, infra/dist, .generated y release/node y release/aws. Las suites utilizan fixtures; no acreditan AWS real.',
  ],
  'Comprobar la publicación': [
    'Recorrido simulado: consultar hello, health, sesión pública y errores API; contrastar proyecto/entorno/revisión y descargar HTML, scripts y CSS del mismo origen.',
  ],
  'Aceptar el flujo funcional': [
    'Recorrido simulado: comprobar manualmente Cognito, nota, fichero, HMAC y persistencia, logout/nuevo login y separación dev/main.',
  ],
  'Comprobar la cuenta': [
    'Recorrido simulado: consultar STS con el perfil elegido; contrastar cuenta y región con YAML, zona Route 53 y toolkit CDK regional y de us-east-1.',
    'No se generan archivos ni se consultan credenciales AWS desde este escenario.',
  ],
  'Revisar pruebas y síntesis': [
    'Recorrido simulado: npm run check compila y prueba aplicación, infraestructura y paquetes Node/Lambda.',
    'npm run aws:synth generaría infra/dist y templates/manifest de cuatro stacks en .generated/<entorno>/aws/all. Revisar recursos, nombres, IAM y retención antes de desplegar.',
  ],
  'Crear la plataforma': [
    'Recorrido simulado: npm run aws:platform sintetizaría en .generated/<entorno>/aws/platform y desplegaría el stack platform mediante CloudFormation.',
    'Crearía los recursos de pipeline, proyectos CodeBuild, repositorios ECR y conexión Git propios del proyecto/entorno; una plataforma activa puede iniciar su pipeline.',
  ],
  'Preparar la actualización': [
    'Recorrido simulado: revisar cambios de plataforma, IAM y toolsVersion; seleccionar el commit y la rama remota dev/main que iniciarán la publicación.',
  ],
  'Autorizar la conexión Git': [
    'Recorrido simulado: autorizar el repositorio en CodeConnections y comprobar estado AVAILABLE y rama remota existente; tarea del panel AWS.',
  ],
  'Seguir el pipeline': [
    'Recorrido simulado: Source obtiene el commit; Tools construye/verifica herramientas y ECR; Foundation despliega datos, identidad y certificado y exporta ResourceCatalog.',
    'Application ejecuta check, construye imagen/backend y frontend y escribe build-metadata.json con el mismo SHA. Foundation guarda .generated/<entorno>/aws/resources.json.',
    'Publish contrasta metadata/outputs, despliega Lambda con catálogo y configuración, sincroniza release/node/apps/frontend/dist al bucket web con borrado de sobrantes, espera invalidación CloudFront y ejecuta smoke.',
  ],
  'Comprobar y aceptar': [
    'Recorrido simulado: comprobar DNS/TLS, identidad exacta y assets con smoke; aceptar manualmente Cognito, nota, fichero, HMAC, persistencia y aislamiento.',
  ],
};
function step(
  title: string,
  description: string,
  command: string,
  checks: string[],
  manual = false,
): Step {
  return { title, description, command, checks, manual, operations: awsOperations[title] };
}
function steps(): Step[] {
  const t = target();
  if (state.process === 'test')
    return [
      step(
        'Validar la configuración',
        'Revisa las capas del perfil y los campos obligatorios antes de continuar.',
        'npm run config:check',
        ['Perfil seleccionado', 'Rutas y referencias coherentes'],
      ),
      step(
        'Ejecutar las pruebas',
        'Verifica aplicación, infraestructura y empaquetado. Las simulaciones no acreditan un despliegue real.',
        'npm run check',
        ['Identidad de build fijada', 'Dependencias disponibles'],
      ),
      step(
        'Comprobar la publicación',
        'Contrasta proyecto, revisión y assets de frontend/backend en la URL seleccionada.',
        `npm run smoke -- ${t.url}`,
        ['URL de destino definida', 'Revisión esperada disponible'],
      ),
      step(
        'Aceptar el flujo funcional',
        'Abre la aplicación y comprueba login, nota, fichero, HMAC y persistencia tras reinicio.',
        'Login → nota → fichero → HMAC → reinicio',
        ['Login con el proveedor real', 'Datos recuperados tras reinicio'],
        true,
      ),
    ];
  if (state.destination === 'aws')
    return [
      {
        ...step(
          'Comprobar que Git está limpio',
          'Comprueba si hay cambios preparados, sin preparar o archivos no versionados. Si Git tiene cambios, la versión del programa que se va a desplegar podría no ser trazable. Confirma si quieres continuar.',
          'git status --porcelain --untracked-files=normal',
          ['Estado Git local actual', 'Confirmación si hay cambios'],
        ),
        id: 'git-clean',
      },
      step(
        'Comprobar la cuenta',
        'Comprueba la identidad del perfil AWS, región, zona DNS y toolkit en las dos regiones necesarias.',
        'aws sts get-caller-identity --profile mi-proyecto',
        ['Cuenta esperada: 000000000000 (ejemplo)', 'Toolkit regional y us-east-1'],
      ),
      step(
        'Revisar pruebas y síntesis',
        'Revisa los cuatro stacks de este entorno. Una síntesis no crea recursos ni acredita permisos efectivos.',
        'npm run check && npm run aws:synth',
        ['Configuración AWS versionada', 'Commit preparado para la rama de destino'],
      ),
      ...(state.process === 'install'
        ? [
            step(
              'Crear la plataforma',
              'Crea la plataforma del entorno. Esta operación puede iniciar el pipeline.',
              'npm run aws:platform',
              ['Cuenta y región confirmadas', 'Entorno seleccionado correctamente'],
            ),
          ]
        : [
            step(
              'Preparar la actualización',
              'Revisa si cambian plataforma, permisos o herramientas antes de publicar el commit.',
              'Revisar cambios de platform / IAM / toolsVersion',
              ['Commit destinado a esta rama', 'Plataforma compatible'],
              true,
            ),
          ]),
      step(
        'Autorizar la conexión Git',
        'Comprueba que CodeConnections tiene acceso al repositorio y estado AVAILABLE.',
        'AWS Console → CodeConnections → AVAILABLE',
        ['Repositorio autorizado', 'Rama de origen existente'],
        true,
      ),
      step(
        'Seguir el pipeline',
        'Sigue la ejecución y su SHA: Source → Tools → Foundation → Application → Publish.',
        `CodePipeline · mi-proyecto-${t.branch}`,
        ['Ejecución remota identificada', 'Imagen y frontend del mismo SHA'],
      ),
      step(
        'Comprobar y aceptar',
        'Comprueba DNS, HTTPS, smoke, Cognito, datos, ficheros y HMAC.',
        `npm run smoke -- ${t.url}`,
        ['Smoke de la revisión publicada', 'Flujo privado con servicios reales'],
        true,
      ),
    ];
  return [];
}
function toast(message: string) {
  const el = document.querySelector<HTMLDivElement>('#toast')!;
  el.textContent = message;
  el.classList.add('visible');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => el.classList.remove('visible'), 4000);
}
function addLog(text: string, kind = '') {
  logs.push({ time: new Date().toLocaleTimeString('es-ES'), text: `[DEMO] ${text}`, kind });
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
    <div class="sidebar-note"><strong>${icon('info')}${state.destination === 'aws' ? 'Configuración AWS' : 'Asistente de despliegue'}</strong>${state.destination === 'aws' ? 'Configuración editable. Proceso y secretos AWS simulados.' : 'Local y Dinahosting ejecutan pasos reales. AWS permite configurar; su proceso sigue simulado.'}</div></aside>`;
}
function renderHeading() {
  const context = deploymentContext(),
    env = context?.environment || 'dev';
  return `<div class="target-strip"><div class="target-identity">${icon('cloud')}<div><strong>AWS · ${escapeHtml(env)}</strong><code>Configuración local · proceso simulado</code></div></div><button class="button quiet" data-deployment-action="branch" title="Cambiar rama Git">${icon('branch')}${escapeHtml(context?.branch || '…')} → ${escapeHtml(env)}</button></div>`;
}
function renderProcess() {
  const t = target();
  const plan = steps();
  state.step = Math.min(state.step, plan.length - 1);
  const current = plan[state.step];
  if (!current) return '<div class="notice">No hay pasos disponibles para este proceso.</div>';
  const completedSteps = done();
  const mismatch = state.destination === 'dinahosting' && t.branch !== state.branch;
  const earlierPending = plan.some((_, index) => index < state.step && !completedSteps.has(index));
  const gitState = deploymentContext();
  const gitCheck = current.id === 'git-clean';
  const branchBadge =
    state.destination === 'aws'
      ? `<span class="badge accent">Pipeline ${escapeHtml(t.branch)}</span>`
      : mismatch
        ? '<span class="badge warn">No coincide</span>'
        : '<span class="badge ok">Coincide</span>';
  const checkRows = current.checks
    .map((c) => {
      const blocked = mismatch && c === 'Rama de origen coincide con el destino';
      return `<div class="check-row ${blocked ? 'pending' : ''}">${icon(blocked ? 'info' : 'check')}${blocked ? 'La rama de origen no coincide con el destino' : escapeHtml(c)} <span class="badge">${gitCheck ? 'Git local' : 'demo'}</span></div>`;
    })
    .join('');
  return `<div class="overview"><div class="overview-cell"><div class="meta-label">${icon('branch')}Origen local</div><div class="meta-value">${escapeHtml(gitState?.branch || state.branch)} ${branchBadge}</div></div><div class="overview-cell"><div class="meta-label">${icon('file')}${state.destination === 'aws' ? 'Estado del checkout local' : 'Revisión del paquete · ejemplo'}</div><div class="meta-value">${gitState ? (gitState.dirty ? 'Git con cambios' : 'Git limpio') : 'Git pendiente de comprobar'}</div></div><div class="overview-cell"><div class="meta-label">${icon('clock')}Última publicación · ejemplo</div><div class="meta-value">9f8e7d6 <span class="muted">ayer, 18:24</span></div></div></div>
    ${mismatch ? `<div class="notice production">La rama local <strong>${escapeHtml(state.branch)}</strong> no coincide con <strong>${escapeHtml(t.branch)}</strong>. <button class="button quiet" data-action="branch">Cambiar escenario de rama</button></div>` : ''}
    <div class="process-toolbar"><h2 class="section-title">Plan de ejecución <span class="badge">${plan.length} pasos</span></h2><div class="segmented" aria-label="Proceso">${(['test', 'install', 'update'] as Process[]).map((p) => `<button data-process="${p}" aria-pressed="${state.process === p}" class="${state.process === p ? 'active' : ''}">${processLabels[p]}</button>`).join('')}</div></div>
    <div class="plan-grid"><section class="panel"><div class="panel-heading"><span>${processLabels[state.process]}</span><span>ESCENARIO DEMO</span></div><div class="step-list">${plan.map((s, i) => `<button class="step ${state.step === i ? 'selected' : ''} ${omitted().has(i) ? 'skipped' : completedSteps.has(i) ? 'done' : ''}" data-step="${i}" aria-current="${state.step === i ? 'step' : 'false'}"><span class="step-number">${omitted().has(i) ? icon('chevron') : completedSteps.has(i) ? icon('check') : String(i + 1).padStart(2, '0')}</span><span class="step-text"><strong>${s.title}</strong><small>${omitted().has(i) ? (s.id === 'git-clean' ? 'Omitido · Git comprobado' : 'Omitido por el usuario · simulación') : completedSteps.has(i) ? (s.id === 'git-clean' ? 'Git comprobado' : 'Completado · simulado') : s.manual ? 'Tarea manual guiada' : 'Ejecución asistida'}</small></span>${icon(state.step === i ? 'chevron' : s.manual ? 'external' : 'terminal')}</button>`).join('')}</div><div class="plan-foot"><p><span>Progreso simulado</span><span>${completedSteps.size} / ${plan.length}</span></p><progress class="progress-track" value="${completedSteps.size}" max="${plan.length}" aria-label="Progreso simulado"></progress><p><span>Se conserva durante esta sesión</span></p></div></section>
    <section class="panel"><div class="panel-heading"><span>Detalle del paso</span><span class="badge ${current.manual ? 'warn' : 'accent'}">${current.manual ? 'MANUAL' : 'AUTOMÁTICO'}</span></div><div class="detail-body"><div class="step-kicker">PASO ${String(state.step + 1).padStart(2, '0')} / ${String(plan.length).padStart(2, '0')}</div><h2>${current.title}</h2><p class="detail-description">${current.description}</p>${renderStepOperations(current.operations, escapeHtml, gitCheck ? undefined : 'Recorrido simulado: estas operaciones no se ejecutan desde el launcher.')}${checkRows}
    <div class="command-block"><div class="command-label"><span>${current.manual ? 'Acción del usuario' : 'Comando / operación prevista'}</span><span>${current.id === 'git-clean' ? 'COMPROBACIÓN LOCAL REAL' : 'NO SE EJECUTA'}</span></div><code><span class="prompt">${current.manual ? '↗' : '$'}</span>${escapeHtml(current.command)}</code></div>
    ${t.branch === 'main' ? '<div class="notice production">Destino de producción. En la versión funcional se confirmará esta instalación antes de publicar.</div>' : ''}
    ${gitCheck ? '<div class="notice">Comprueba Git en el checkout local. Si tiene cambios, tendrás que confirmar antes de continuar.</div>' : earlierPending ? '<div class="notice">Completa los pasos anteriores del escenario para habilitar este paso.</div>' : current.manual ? '<div class="notice">En la versión funcional realizarás esta tarea en el panel o navegador y después confirmarás el resultado.</div>' : '<div class="notice">La maqueta muestra el recorrido. No inicia procesos, conexiones ni transferencias.</div>'}
    <div class="detail-actions">${completedSteps.has(state.step) && state.step < plan.length - 1 ? `<button class="button primary" data-step="${state.step + 1}" ${state.running ? 'disabled' : ''}>${icon('chevron')}Ir al siguiente paso</button>` : ''}<button class="button ${completedSteps.has(state.step) ? 'quiet' : 'primary'} ${state.running ? 'running' : ''}" data-action="run" ${state.running || earlierPending || mismatch ? 'disabled' : ''}>${icon(state.running ? 'refresh' : current.manual ? 'check' : 'play')}${gitCheck ? (state.running ? 'Comprobando Git…' : completedSteps.has(state.step) ? 'Repetir comprobación' : 'Comprobar Git y continuar') : state.running ? 'Simulando…' : completedSteps.has(state.step) ? 'Repetir simulación' : current.manual ? 'Simular confirmación' : 'Simular este paso'}</button><button class="button quiet" data-action="skip" ${state.running || omitted().has(state.step) ? 'disabled' : ''}>${icon('chevron')}Saltar paso</button><button class="button quiet" data-view="config">${icon('settings')}Configuración</button></div><div class="workflow-note">${icon('lock')}La comprobación de Git es local y real. Los demás pasos simulan AWS y no conectan al proveedor.</div></div></section></div>`;
}
function renderConfig() {
  return (
    '<p class="notice">Configuración editable y guardado cifrado reales. Los campos de acceso AWS son tentativos; el proceso sigue siendo una simulación y no conecta a AWS. Cuenta, región, DNS y repositorio se definen en YAML.</p>' +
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
  return `<div class="process-toolbar"><h2 class="section-title">${icon('clock')}Historial de esta sesión</h2><button class="button quiet" data-action="reset">${icon('refresh')}Reiniciar escenario</button></div><div class="panel">${history.length ? `<table class="history-table"><thead><tr><th>Hora</th><th>Destino / paso</th><th>Resultado</th></tr></thead><tbody>${history.map((h) => `<tr><td><code>${h.time}</code></td><td>${escapeHtml(h.target)}<br /><small>${escapeHtml(h.step)}</small></td><td><span class="badge ${h.skipped ? 'warn' : 'ok'}">${h.real ? (h.skipped ? 'Omitido · Git comprobado' : 'Git comprobado') : h.skipped ? 'Omitido · simulación' : 'Simulado'}</span></td></tr>`).join('')}</tbody></table>` : '<div class="empty-state">Todavía no hay pasos registrados.<br />Comprueba Git o simula un paso para registrar su resultado.</div>'}</div>`;
}
function renderTerminal() {
  const real = state.destination !== 'aws';
  const output =
    state.destination === 'local'
      ? localConsole(state.terminalTab)
      : state.destination === 'dinahosting'
        ? dinahostingConsole(state.terminalTab)
        : state.terminalTab === 'output'
          ? logs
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
              .join('')
          : '<div class="log-line">[DEMO] ' +
            history.length +
            ' pasos simulados. No acredita un despliegue.</div>';
  return (
    '<section class="terminal" aria-label="Consola del despliegue">' +
    (state.terminalOpen
      ? '<div class="terminal-resizer" role="separator" tabindex="0" aria-label="Redimensionar consola" aria-orientation="horizontal" aria-controls="deployment-console-output" title="Arrastra hacia arriba para ampliar la consola. También puedes usar las flechas arriba y abajo."></div>'
      : '') +
    '<div class="terminal-bar">' +
    ['output', 'checks', 'activity']
      .map(
        (tab, i) =>
          '<button class="terminal-tab ' +
          (state.terminalTab === tab ? 'active' : '') +
          '" data-terminal="' +
          tab +
          '">' +
          ['SALIDA', 'COMPROBACIONES', 'ACTIVIDAD'][i] +
          '</button>',
      )
      .join('') +
    '<div class="terminal-tools"><span>' +
    (real ? labels[state.destination] + ' · ejecución real' : 'mockup · sin procesos reales') +
    '</span><button data-action="clear" aria-label="Limpiar salida" ' +
    (state.terminalTab !== 'output' ? 'disabled' : '') +
    '>' +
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
    <footer class="statusbar"><span>${icon('deploy')}</span>${real ? `<button data-deployment-action="branch" title="Cambiar rama Git">${icon('branch')}${escapeHtml(context.branch)} → ${context.branch === 'main' ? 'main' : 'dev'}</button>` : `<button data-deployment-action="branch" title="Cambiar rama Git">${icon('branch')}${escapeHtml(state.branch)} → ${escapeHtml(t.branch)}</button>`}<span ${local ? 'data-local-server-status' : ''}>${icon('check')}${local ? escapeHtml(localContext().status) : real && context.failed ? 'Operación fallida' : real ? (context.busy ? 'Operación en curso' : local && localContext().running ? 'En marcha' : 'Listo') : '0 errores demo'}</span><span class="hide-small">${labels[state.destination]}${remote ? ' · ' + escapeHtml(dinahostingContext().name) : local ? '' : ' · ' + escapeHtml(t.name)}</span><span class="status-right">${icon('lock')}${real ? 'Ejecución real' : 'Maqueta'}</span><span class="hide-small">TypeScript</span></footer></div>`;
  mountConfiguration();
  const output = document.querySelector<HTMLElement>('.terminal-output');
  if (output) output.scrollTop = followOutput ? output.scrollHeight : previousScroll;
  if (real && state.terminalOpen && state.terminalTab === 'output') {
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
    toast(cause instanceof Error ? cause.message : 'No se pudo comprobar Git.');
  } finally {
    if (id === executionId) {
      state.running = false;
      render();
    }
  }
}
async function simulate() {
  if (state.destination === 'local') return;
  const plan = steps();
  const current = plan[state.step];
  if (!current) return;
  if (current.id === 'git-clean') {
    await checkScenarioGit();
    return;
  }
  const index = state.step;
  const completedSteps = done();
  const skippedSteps = omitted();
  if (
    state.running ||
    plan.some((_, i) => i < index && !completedSteps.has(i)) ||
    (state.destination === 'dinahosting' && state.branch !== target().branch)
  )
    return;
  const context = `${labels[state.destination]} / ${target().name}`;
  const id = ++executionId;
  state.running = true;
  addLog(`Simulando «${current.title}» en ${context}.`, 'accent');
  for (const operation of current.operations || []) addLog(`SIMULACIÓN · ${operation}`);
  render();
  setTimeout(() => {
    if (id !== executionId) return;
    completedSteps.add(index);
    skippedSteps.delete(index);
    state.running = false;
    addLog(
      `«${current.title}» completado en el escenario. No se ejecutó ninguna operación real.`,
      'success',
    );
    history.unshift({
      target: context,
      step: current.title,
      time: new Date().toLocaleTimeString('es-ES'),
    });

    render();
    toast('Paso simulado. No se ha ejecutado ningún comando real.');
  }, 850);
}
async function skipScenarioStep() {
  if (state.destination !== 'aws' || state.running) return;
  const plan = steps(),
    current = plan[state.step];
  if (!current) return;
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
  addLog(`«${current.title}»: omitido por el usuario en la simulación.`, 'warn');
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
    state.process = d.process as Process;
    state.step = done().size < steps().length ? done().size : 0;
    render();
    return;
  }
  if (d.step) {
    state.step = Number(d.step);
    render();
    return;
  }
  if (d.terminal) {
    state.terminalTab = d.terminal;
    render();
    return;
  }
  if (d.close !== undefined) {
    modal.close();
    return;
  }
  switch (d.action) {
    case 'run':
      await simulate();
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
        '<p>Asistente de despliegue, inspirado en el espacio de trabajo de VS Code.</p><p>Local: un checkout.<br />Local y Dinahosting: entorno inferido de Git.<br />AWS: configuración según Git y proceso simulado.</p><p>Local ejecuta comprobaciones y comandos reales, y controla su propio proceso Node. Dinahosting empaqueta, compara y sube por SFTP con comprobación de huella SSH. AWS sigue usando simulaciones. El gestor de secretos abre y edita ficheros cifrados en tu navegador.</p>',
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
      addLog('Escenario reiniciado.', 'accent');
      render();
      toast('Progreso simulado reiniciado.');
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
