import { unifiedSource, unifiedSecret, onSourceChanged } from './secret-source.js';
import { resolvePreviewSecrets } from './configuration-preview.js';
type Destination = 'local' | 'dinahosting' | 'aws';
type GitState = {
  branch: string;
  environment: 'dev' | 'main' | null;
  context: string;
  csrf: string;
  file: string;
  root: string;
  configurationVersion?: number;
  enabledDestinations?: Destination[];
  branches: string[];
  dirty: boolean;
  changes: { staged: number; unstaged: number; untracked: number };
};
let state: GitState | undefined;
let transient: Record<string, string> = {};
const pendingApplications = new Set<Destination>();
const applicationErrors = new Map<string, string>();
let busy = false,
  message = '',
  needsApply = false;
let redraw = () => {},
  changed: (ready?: boolean) => void = () => {},
  canSwitch = () => true;
let escape = (s: string) => s;
const dialog = () => document.querySelector<HTMLDialogElement>('#modal')!;
const environment = () => state?.environment || 'dev';
const prefix = (destination: Destination, env = environment()) =>
  `deployment.${destination}.${env}.`;
export const deploymentContext = () => state;
export const deploymentError = (destination: Destination) =>
  applicationErrors.get(prefix(destination)) || '';
function scheduleApplications() {
  pendingApplications.clear();
  for (const destination of state?.enabledDestinations ?? ['local', 'dinahosting', 'aws'])
    pendingApplications.add(destination);
  needsApply = pendingApplications.size > 0;
}
export function deploymentProfile(destination: Destination, env = environment()) {
  const source = unifiedSource();
  const base = prefix(destination, env);
  const values = source.unlocked()
    ? {
        ...transient,
        ...Object.fromEntries(
          source
            .names()
            .filter((name) => name.startsWith(base))
            .map((name) => [name, source.value(name)]),
        ),
      }
    : transient;
  const profile = Object.fromEntries(
    Object.entries(values)
      .filter(([name]) => name.startsWith(base) && name !== base + 'label')
      .filter(([name]) => destination === 'aws' || name !== base + 'config.resourcesfile')
      .map(([name, value]) => [name.slice(base.length), value]),
  );
  return profile;
}
export async function deploymentRequest(path: string, body?: Record<string, string>) {
  const response = await fetch('/api/deployment/' + path, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: {
      'X-CSRF-Token': state?.csrf || '',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(result.error || 'No se pudo completar la solicitud.'), {
      status: response.status,
    });
  return result;
}
const request = deploymentRequest;
const transportProfile = (destination: Destination, values: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(values).filter(
      ([key]) =>
        key === 'config.privatefile' ||
        (destination === 'aws' &&
          [
            'config.resourcesfile',
            'credentials.profile',
            'credentials.rolearn',
            'credentials.sessionname',
          ].includes(key)) ||
        (destination === 'dinahosting' && ['sftp.uri', 'sftp.fingerprint'].includes(key)),
    ),
  );
async function apply(destination: Destination, renew = false) {
  if (!state?.environment) return;
  if (destination === 'dinahosting' && !unifiedSource().unlocked())
    throw new Error(
      'Desbloquea el almacén unificado para aplicar el acceso SFTP. Se conservan la sesión y el progreso existentes.',
    );
  const context = state;
  const values = { ...deploymentProfile(destination, context.environment!) };
  // Connection credentials come exclusively from the selected YAML.
  delete values['sftp.uri'];
  delete values['sftp.fingerprint'];
  let resolutionError = '';
  if (destination === 'dinahosting') {
    const response = await fetch('/api/configuration/connection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': state.csrf },
      body: JSON.stringify({ destination, context: context.context }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo cargar el acceso de despliegue.');
    if (result.connection?.provider === 'sftp_copy') {
      const resolved = resolvePreviewSecrets(result.connection.sftp, unifiedSecret);
      if (resolved.errors.length) {
        delete values['sftp.uri'];
        const missing = Array.from(
          new Set(
            resolved.errors.flatMap((entry) =>
              Array.from(entry.matchAll(/secret\.([a-zA-Z0-9_.-]+)/g), (match) =>
                match[1]!.replace(/\.$/, ''),
              ),
            ),
          ),
        );
        const fingerprint = result.connection.sftp.fingerprint;
        const fingerprintSecret =
          typeof fingerprint === 'string'
            ? /^\$\{secret\.([^}]+)\}$/.exec(fingerprint)?.[1]
            : undefined;
        resolutionError = fingerprintSecret && missing.includes(fingerprintSecret)
          ? `Falta «${fingerprintSecret}» en Secretos. En Configuración consulta la huella SFTP, contrástala con tu proveedor, guárdala con ese nombre en el almacén unificado y vuelve a aplicar el acceso.`
          : missing.length
            ? `Faltan en Secretos estas entradas del acceso SFTP: ${missing.map((name) => `«${name}»`).join(', ')}. Desbloquea el almacén unificado, créalas o corrígelas y vuelve a aplicar el acceso.`
            : resolved.errors.join(' ');
      } else {
        const connection = resolved.value as {
          url: string;
          password?: string;
          fingerprint?: string;
        };
        let url: URL;
        try {
          url = new URL(connection.url);
        } catch {
          throw new Error('infrastructure.sftp.url: la URL SFTP no es válida.');
        }
        if (connection.password !== undefined)
          url.password = encodeURIComponent(connection.password);
        values['sftp.uri'] = url.toString();
        values['sftp.fingerprint'] = connection.fingerprint || '';
      }
    }
  }
  if (state.context !== context.context)
    throw new Error('Cambió el contexto durante la selección. Reaplica la configuración.');
  if (destination === 'dinahosting' && !unifiedSource().unlocked())
    throw new Error('El almacén se ha bloqueado. Desbloquéalo para aplicar el acceso SFTP.');
  if (renew && resolutionError) throw new Error(resolutionError);
  const applied = await request('profile', {
    destination,
    context: context.context,
    ...transportProfile(destination, values),
    ...(renew ? { renew: 'true' } : {}),
  });
  if (resolutionError) throw new Error(resolutionError);
  if (destination === 'dinahosting' && applied.configured === false)
    throw new Error(
      'Falta el acceso SFTP: define infrastructure.provider: sftp_copy e infrastructure.sftp.url en el montaje de Dinahosting.',
    );
  applicationErrors.delete(prefix(destination));
}
export async function renewDeploymentAccess() {
  if (busy) throw new Error('Espera a que termine la aplicación de destinos.');
  busy = true;
  try {
    await apply('dinahosting', true);
  } catch (cause) {
    const problem = cause instanceof Error ? cause.message : 'No se pudo renovar el acceso SFTP.';
    applicationErrors.set(prefix('dinahosting'), problem);
    throw new Error(problem);
  } finally {
    busy = false;
  }
}
async function applyAll() {
  busy = true;
  let applied = false;
  try {
    for (const destination of [...pendingApplications]) {
      try {
        await apply(destination);
        pendingApplications.delete(destination);
        applied = true;
      } catch (cause) {
        applicationErrors.set(
          prefix(destination),
          cause instanceof Error ? cause.message : 'No se pudo aplicar el destino.',
        );
      }
    }
    needsApply = pendingApplications.size > 0;
    if (applied) changed();
  } finally {
    busy = false;
  }
}
export async function reapplyDeployment(destination: Destination) {
  if (busy) throw new Error('Espera a que termine la aplicación de destinos.');
  busy = true;
  try {
    await apply(destination);
    pendingApplications.delete(destination);
    needsApply = pendingApplications.size > 0;
    changed();
  } catch (cause) {
    const problem = cause instanceof Error ? cause.message : 'No se pudo aplicar el destino.';
    applicationErrors.set(prefix(destination), problem);
    pendingApplications.add(destination);
    needsApply = true;
    throw new Error(problem);
  } finally {
    busy = false;
  }
}
export async function updateDeploymentProfile(
  destination: Destination,
  updates: Record<string, string>,
  remove: string[] = [],
) {
  const source = unifiedSource();
  for (const key of new Set([...Object.keys(updates), ...remove])) {
    const name = prefix(destination) + key;
    if (remove.includes(key) || !updates[key]) {
      if (source.unlocked() && source.names().includes(name)) source.remove(name);
      delete transient[name];
    } else if (source.unlocked()) source.put(name, updates[key]);
    else transient[name] = updates[key];
  }
  try {
    await apply(destination);
  } catch (cause) {
    applicationErrors.set(
      prefix(destination),
      cause instanceof Error ? cause.message : 'No se pudo aplicar el destino.',
    );
    throw cause;
  }
  pendingApplications.delete(destination);
  needsApply = pendingApplications.size > 0;
  if (source.unlocked()) await source.save();
  changed();
}
export async function refreshDeployment() {
  try {
    const next: GitState = await request('state');
    const switched = state && next.branch !== state.branch;
    const sessionChanged = state && next.root === state.root && next.csrf !== state.csrf;
    const availabilityChanged =
      state && next.enabledDestinations?.join(',') !== state.enabledDestinations?.join(',');
    state = next;
    if (switched || sessionChanged || availabilityChanged) {
      scheduleApplications();
      changed(false);
    }
    if (needsApply && !busy) await applyAll();
    if (!document.querySelector('[data-deployment-form], [data-runtime-editor]')) redraw();
    return Boolean(switched);
  } catch (cause) {
    message = cause instanceof Error ? cause.message : 'No se pudo consultar Git.';
  }
}
export function renderDeploymentConfiguration(destination: Destination, disabled = false) {
  const values = { ...deploymentProfile(destination) };
  if (destination === 'aws' && !values['credentials.profile'])
    values['credentials.profile'] = 'default';
  const fields = [
    ['config.privatefile', 'YAML privado'],
    ...(destination === 'aws'
      ? [
          ['config.resourcesfile', 'Catálogo de recursos'],
          ['credentials.profile', 'Perfil AWS CLI / SSO'],
        ]
      : []),
  ];
  const help =
    destination === 'aws'
      ? 'Selecciona un perfil existente en AWS CLI (default si lo dejas vacío). Configura o renueva su acceso desde tu terminal privada. Los roles y sus sesiones se configuran en ese perfil; aquí solo se guarda su nombre, sin claves ni tokens.'
      : 'Configura el acceso SFTP en el bloque infrastructure.sftp del YAML (infrastructure.provider: sftp_copy) mediante referencias al almacén unificado. ';
  return `<section class="panel"><div class="panel-heading"><span>Selección y acceso · ${escape(destination)}</span><span>${unifiedSource().unlocked() ? 'Almacén unificado desbloqueado' : 'Almacén unificado bloqueado'}</span></div><p class="workflow-note">${help}</p><form data-deployment-form="${destination}" autocomplete="off"><input type="hidden" name="context" value="${escape(state?.context || '')}" /><div class="form-grid">${fields.map(([name = '', label]) => `<div class="form-field"><label>${label}</label><input name="${name}" type="text" value="${escape(values[name] || '')}" maxlength="${name === 'credentials.profile' ? '128' : '1024'}" ${disabled ? 'disabled' : ''} /></div>`).join('')}</div><button class="button quiet" type="submit" ${disabled || busy ? 'disabled' : ''}>Guardar y aplicar selección</button><a class="button quiet" href="#secrets">Abrir almacén unificado</a><p class="vault-form-error" role="status">${escape(message)}</p></form></section>`;
}
export async function deploymentClick(button: HTMLButtonElement) {
  const action = button.dataset.deploymentAction;
  if (!action) return false;
  if (action === 'unlock') {
    await unifiedSource().open();
    return true;
  }
  if (action !== 'branch') return false;
  try {
    await refreshDeployment();
    if (!state || !canSwitch())
      throw new Error(
        'Detén las operaciones y guarda los cambios pendientes antes de cambiar de rama.',
      );
    dialog().innerHTML = `<h2>Cambiar rama Git</h2><p>Rama actual: ${escape(state.branch)}. Git conservará los cambios compatibles y rechazará conflictos.</p>${state.dirty ? `<p>${state.changes.staged} cambios preparados, ${state.changes.unstaged} sin preparar y ${state.changes.untracked} no versionados.</p>` : ''}<form id="deployment-branch"><input type="hidden" name="context" value="${escape(state.context)}" /><select name="branch">${state.branches.map((branch) => `<option value="${escape(branch)}" ${branch === state?.branch ? 'selected' : ''}>${escape(branch)} → ${branch === 'main' ? 'main' : 'dev'}</option>`).join('')}</select><p class="vault-form-error" role="alert"></p><div class="dialog-actions"><button type="button" data-close>Cancelar</button><button type="submit">Confirmar cambio de rama</button></div></form>`;
    dialog().showModal();
  } catch (cause) {
    message = (cause as Error).message;
    redraw();
  }
  return true;
}
export function setupDeployment(options: {
  redraw: () => void;
  changed: (ready?: boolean) => void;
  canSwitch: () => boolean;
  escape: (s: string) => string;
}) {
  ({ redraw, changed, canSwitch, escape } = options);
  onSourceChanged(() => {
    if (unifiedSource().unlocked()) scheduleApplications();
  });
  document.addEventListener('submit', async (event) => {
    const form = event.target as HTMLFormElement;
    if (form.id !== 'deployment-branch' && !form.dataset.deploymentForm) return;
    event.preventDefault();
    if (busy) return;
    busy = true;
    try {
      if (form.id === 'deployment-branch') {
        if (!canSwitch()) throw new Error('Hay operaciones o cambios pendientes.');
        await request('branch', {
          ...(Object.fromEntries(new FormData(form)) as Record<string, string>),
          confirmation: 'confirmed',
        });
        dialog().close();
        dialog().innerHTML = '';
        await refreshDeployment();
      } else {
        const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
        if (values.context !== state?.context) throw new Error('El contexto cambió. Recarga.');
        delete values.context;
        await updateDeploymentProfile(form.dataset.deploymentForm as Destination, values);
        form.remove();
        message = 'Selección aplicada.';
      }
    } catch (cause) {
      const node = form.querySelector('.vault-form-error');
      if (node) node.textContent = (cause as Error).message;
    } finally {
      busy = false;
      redraw();
    }
  });
  void refreshDeployment()
    .then(() => unifiedSource().open())
    .catch((cause) => {
      message = cause.message;
      redraw();
    });
  setInterval(() => {
    if (!busy) void refreshDeployment();
  }, 5000);
}
