import { SecretVault } from './vault-model.mjs';
import { legacySftpFields, migrateSftpProfile } from './sftp-uri.mjs';

type Destination = 'local' | 'dinahosting' | 'aws';
type GitState = {
  branch: string;
  environment: 'dev' | 'main' | null;
  context: string;
  csrf: string;
  file: string;
  root: string;
  configurationVersion?: number;
  branches: string[];
  dirty: boolean;
  changes: { staged: number; unstaged: number; untracked: number };
};
let state: GitState | undefined;
let store: { encoded: string; version: string; reference: string; exists: boolean } | undefined;
let vault: SecretVault;
let transient: Record<string, string> = {};
let busy = false,
  message = '',
  started = false;
let needsApply = false;
let redraw = () => {},
  changed: (ready?: boolean) => void = () => {},
  canSwitch = () => true;
let escape = (s: string) => s;
const dialog = () => document.querySelector<HTMLDialogElement>('#modal')!;
const environment = () => state?.environment || 'dev';
const putVault = (name: string, value: string) => {
  const exists = vault.names().includes(name);
  if (!exists || vault.value(name) !== value) vault.put(name, value, exists ? name : null);
};
export const deploymentContext = () => state;
const prefix = (destination: Destination, env = environment()) =>
  `deployment.${destination}.${env}.`;
export function deploymentProfile(destination: Destination, env = environment()) {
  const values = vault?.unlocked
    ? Object.fromEntries(vault.names().map((name) => [name, vault.value(name)]))
    : transient;
  const base = prefix(destination, env);
  const profile = Object.fromEntries(
    Object.entries(values)
      .filter(([name]) => name.startsWith(base) && name !== base + 'label')
      .map(([name, value]) => [name.slice(base.length), value]),
  );
  return destination === 'dinahosting' ? migrateSftpProfile(profile) : profile;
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
export const runtimeKeys = [
  'app.publicurl',
  'app.basepath',
  'runtime.host',
  'runtime.port',
  'secrets.filepath',
  'database.filepath',
  'files.directorypath',
  'paths.privatedir',
];
export function legacyRuntimeValues(destination: Destination) {
  return Object.fromEntries(
    Object.entries(deploymentProfile(destination)).filter(
      ([key, value]) => runtimeKeys.includes(key) && value,
    ),
  );
}
export async function updateDeploymentProfile(
  destination: Destination,
  updates: Record<string, string>,
  remove: string[] = [],
) {
  const values = { ...deploymentProfile(destination), ...updates };
  remove.forEach((key) => delete values[key]);
  await request('profile', {
    destination,
    context: state?.context || '',
    ...transportProfile(destination, values),
  });
  for (const key of new Set([...Object.keys(updates), ...remove])) {
    const name = prefix(destination) + key,
      value = values[key];
    if (vault.unlocked) {
      if (value) putVault(name, value);
      else if (vault.names().includes(name)) vault.remove(name);
    } else if (value) transient[name] = value;
    else delete transient[name];
  }
  if (vault.unlocked) await persist();
  changed();
}
async function persist() {
  if (!vault.unlocked || !vault.dirty || !store) return;
  const exported = await vault.exportEncrypted();
  const saved = await request('secrets', {
    encoded: exported.encoded,
    version: store.version,
    reference: store.reference,
  });
  store = { ...store, ...saved, encoded: exported.encoded, exists: true };
  vault.markSaved(exported.revision);
}
async function apply(destination: Destination) {
  if (!state?.environment) return;
  const values = deploymentProfile(destination);
  await request('profile', {
    destination,
    context: state.context,
    ...transportProfile(destination, values),
  });
}
const transportProfile = (destination: Destination, values: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(values).filter(
      ([key]) =>
        !runtimeKeys.includes(key) &&
        key !== 'label' &&
        key !== 'secrets.passwordreference' &&
        !legacySftpFields.includes(key) &&
        (destination === 'local' || key !== 'secrets.password'),
    ),
  );
async function applyAll() {
  needsApply = true;
  try {
    await apply('local');
    await apply('dinahosting');
    await apply('aws');
    needsApply = false;
    changed();
  } catch (cause) {
    // Retry after an active operation releases its profile; never silently retain the old environment.
    if (cause instanceof Error && 'status' in cause && cause.status === 400) needsApply = false;
    throw cause;
  }
}
export async function refreshDeployment() {
  try {
    const next: GitState = await request('state');
    const switched = state && next.branch !== state.branch;
    state = next;
    if (switched) {
      needsApply = true;
      changed(false);
    }
    if (needsApply) {
      await applyAll();
    }
    if (!document.querySelector('[data-deployment-form], [data-runtime-editor]')) redraw();
    return switched;
  } catch (cause) {
    message = cause instanceof Error ? cause.message : 'No se pudo consultar Git.';
  }
}
function passwordDialog() {
  const creating = !store?.exists;
  dialog().innerHTML = `<h2 id="modal-title">${creating ? 'Crear configuración de despliegue' : 'Desbloquear configuración de despliegue'}</h2><p><code>${escape(state?.file || '')}</code></p><p>${creating ? 'Crea una contraseña de al menos 16 bytes para guardar la configuración cifrada.' : 'Introduce la contraseña del fichero de despliegue.'} Puedes continuar con valores predeterminados y configuración temporal.</p><form id="deployment-unlock" autocomplete="off"><div class="form-field"><label for="deployment-password">Contraseña del fichero de despliegue</label><input id="deployment-password" type="password" required maxlength="1024" autocomplete="new-password" /></div>${creating ? '<div class="form-field"><label for="deployment-repeat">Repetir contraseña</label><input id="deployment-repeat" type="password" required maxlength="1024" autocomplete="new-password" /></div>' : ''}<p class="vault-form-error" role="alert"></p><div class="dialog-actions"><button class="button quiet" type="button" data-deployment-action="skip">Continuar sin contraseña</button><button class="button primary" type="submit">${creating ? 'Crear y guardar' : 'Desbloquear'}</button></div></form>`;
  if (!dialog().open) dialog().showModal();
}
const commonFields: [string, string, string][] = [
  [
    'secrets.password',
    'Contraseña de secretos del runtime',
    'Se recuerda después de desbloquear el fichero',
  ],
];
export function renderDeploymentConfiguration(
  destination: Destination,
  defaults: Record<string, string> = {},
  disabled = false,
  providers: Record<string, string> = {
    database: destination === 'local' ? 'nedb' : 'mysql',
    files: 'local',
    secrets: 'file',
  },
) {
  const values = deploymentProfile(destination);
  const fields: [string, string, string][] = [
    ...((destination === 'aws'
      ? [
          ['credentials.profile', 'Perfil de credenciales AWS · tentativo', 'default'],
          [
            'credentials.rolearn',
            'Rol de despliegue opcional · tentativo',
            'ARN del rol autorizado',
          ],
          [
            'credentials.sessionname',
            'Nombre de sesión del rol · tentativo',
            `deploy-assistant-${environment()}`,
          ],
        ]
      : destination === 'dinahosting'
        ? [
            ['sftp.uri', 'URI SFTP', 'sftp://usuario:contraseña@host:22/ruta/app'],
            ['sftp.fingerprint', 'Huella SSH verificada', 'SHA256:…'],
          ]
        : []) as [string, string, string][]),
    ...(destination === 'aws' ? [] : commonFields),
  ].filter(
    ([name]) =>
      !(name === 'database.filepath' && providers.database !== 'nedb') &&
      !(name === 'files.directorypath' && providers.files !== 'local') &&
      !(name.startsWith('secrets.') && providers.secrets !== 'file'),
  ) as [string, string, string][];
  return `<section class="panel"><div class="panel-heading"><span>Acceso y despliegue · ${escape(destination)} · ${escape(environment())}</span><span>${vault?.unlocked ? 'Fichero cifrado desbloqueado' : 'Configuración temporal'}</span></div><form data-deployment-form="${destination}" autocomplete="off"><input type="hidden" name="context" value="${escape(state?.context || '')}" /><div class="form-grid"><div class="form-field"><label>Fichero de configuración del despliegue</label><code>${escape(state?.file || '.local/deployment.enc.json')}</code></div>${fields.map(([name, label, placeholder]) => `<div class="form-field"><label for="deployment-${name}">${escape(label)}</label><input id="deployment-${name}" name="${name}" type="${name.endsWith('.password') || name === 'sftp.uri' ? 'password' : 'text'}" value="${escape(values[name] ?? '')}" placeholder="${escape(defaults[name] || placeholder)}" maxlength="1024" ${disabled ? 'disabled' : ''} autocomplete="new-password" /><small><code>${escape(prefix(destination) + name)}</code></small></div>`).join('')}</div>${destination === 'dinahosting' && legacySftpFields.some((key) => key in values) ? '<p class="notice">La conexión anterior está incompleta y se ha conservado. Completa la URI SFTP y guarda para sustituir sus campos.</p>' : ''}${destination === 'dinahosting' ? '<p class="workflow-note">URI: sftp://usuario:contraseña@host[:puerto]/carpeta. Codifica @, :, /, #, %, espacios y otros caracteres especiales de las credenciales con % (por ejemplo, @ → %40). La huella SSH se verifica por separado.</p><button type="button" class="button quiet" data-deployment-action="sftp-visibility">Mostrar URI</button>' : ''}${destination === 'aws' ? '<p class="notice">Campos tentativos de acceso: se guardan cifrados para preparar el asistente, pero todavía no se utilizan para iniciar sesión, asumir roles o desplegar.</p>' : ''}<p class="workflow-note">Rama ${escape(state?.branch || '…')} → entorno ${escape(environment())}. Estos valores ayudan al asistente a publicar y abrir los secretos. Los proveedores, URLs y rutas del runtime se definen en las capas YAML de arriba.</p><div class="detail-actions"><button class="button primary" type="submit" ${busy || disabled || !state?.environment ? 'disabled' : ''}>${vault?.unlocked ? 'Guardar y aplicar' : 'Aplicar temporalmente'}</button><button type="button" class="button quiet" data-deployment-action="unlock" ${busy ? 'disabled' : ''}>${vault?.unlocked ? 'Guardar configuración pendiente' : 'Desbloquear / crear fichero'}</button></div><p class="vault-form-error" data-deployment-message role="status">${escape(message)}</p></form></section>`;
}
export async function rememberRuntimePassword(
  destination: Destination,
  env: 'dev' | 'main',
  path: string,
  password: string,
) {
  const values = deploymentProfile(destination, env);
  values['secrets.password'] = password;
  const passwordReference = Array.from(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(path.replace(/\\/g, '/'))),
    ),
  )
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  values['secrets.passwordreference'] = passwordReference;
  const put = (name: string, value: string) =>
    vault.unlocked ? putVault(name, value) : (transient[name] = value);
  for (const [key, value] of Object.entries(values)) put(prefix(destination, env) + key, value);
  if (destination === 'local') {
    const other = env === 'dev' ? 'main' : 'dev';
    const otherProfile = deploymentProfile('local', other);
    const otherPath =
      otherProfile['secrets.filepath'] || `${state?.root}/.local/local/secrets.enc.json`;
    if (
      otherProfile['secrets.passwordreference'] === passwordReference ||
      (!otherProfile['secrets.passwordreference'] &&
        otherPath.replace(/\\/g, '/') === path.replace(/\\/g, '/'))
    ) {
      put(prefix('local', other) + 'secrets.password', password);
      put(prefix('local', other) + 'secrets.passwordreference', passwordReference);
    }
  }
  if (vault.unlocked) await persist();
  if (env === state?.environment && destination === 'local')
    await request('runtime-key', { context: state.context, password });
  message = vault.unlocked
    ? 'Contraseña del runtime guardada en la configuración cifrada.'
    : 'Contraseña recordada en esta sesión. Desbloquea el fichero de despliegue para conservarla.';
}
export async function savedRuntimePassword(
  destination: Destination,
  env: 'dev' | 'main',
  path: string,
) {
  const profile = deploymentProfile(destination, env);
  const configured = profile['secrets.filepath'];
  if (profile['secrets.passwordreference']) {
    const reference = Array.from(
      new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(path.replace(/\\/g, '/'))),
      ),
    )
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
    return profile['secrets.passwordreference'] === reference
      ? profile['secrets.password'] || ''
      : '';
  }
  return !configured || configured.replace(/\\/g, '/') === path.replace(/\\/g, '/')
    ? profile['secrets.password'] || ''
    : '';
}
export async function deploymentClick(button: HTMLButtonElement) {
  const action = button.dataset.deploymentAction;
  if (!action) return false;
  if (busy) return true;
  if (action === 'sftp-visibility') {
    const input = button.closest('form')?.querySelector<HTMLInputElement>('[name="sftp.uri"]');
    if (input) {
      input.type = input.type === 'password' ? 'text' : 'password';
      button.textContent = input.type === 'password' ? 'Mostrar URI' : 'Ocultar URI';
    }
    return true;
  }
  try {
    if (action === 'skip') {
      dialog().close();
      dialog().innerHTML = '';
      message = 'Configuración temporal: los cambios no se guardan en disco.';
      await applyAll();
    }
    if (action === 'unlock') {
      if (vault.unlocked) {
        await persist();
        message = 'Configuración cifrada guardada.';
      } else {
        store = await request('secrets');
        passwordDialog();
      }
    }
    if (action === 'branch') {
      await refreshDeployment();
      if (!state || !canSwitch())
        throw new Error(
          'Detén la aplicación y espera a que terminen las operaciones. Guarda los cambios del editor de secretos antes de cambiar de rama.',
        );
      dialog().innerHTML = `<h2 id="modal-title">Cambiar rama Git</h2><p>Rama actual: <strong>${escape(state.branch)}</strong>. main utiliza producción; cualquier otra rama utiliza dev.</p>${state.dirty ? `<div class="notice production">La rama tiene cambios locales: ${state.changes.staged} preparados, ${state.changes.unstaged} sin preparar y ${state.changes.untracked} no versionados. Git conservará los cambios compatibles y rechazará el cambio si existe un conflicto. No se hará stash ni se descartarán archivos.</div>` : '<p>El checkout está limpio.</p>'}<form id="deployment-branch"><input type="hidden" name="context" value="${escape(state.context)}" /><div class="form-field"><label for="git-branch">Rama local de destino</label><select id="git-branch" name="branch">${state.branches.map((branch) => `<option ${branch === state?.branch ? 'selected' : ''} value="${escape(branch)}">${escape(branch)} → ${branch === 'main' ? 'main' : 'dev'}</option>`).join('')}</select></div><p>¿Confirmas el cambio real de rama en este repositorio?</p><p class="vault-form-error" role="alert"></p><div class="dialog-actions"><button type="button" class="button quiet" data-close>Cancelar</button><button type="submit" class="button primary">Confirmar cambio de rama</button></div></form>`;
      dialog().showModal();
    }
  } catch (cause) {
    message = cause instanceof Error ? cause.message : 'No se pudo completar la solicitud.';
  }
  redraw();
  return true;
}
export function setupDeployment(options: {
  redraw: () => void;
  changed: (ready?: boolean) => void;
  canSwitch: () => boolean;
  escape: (s: string) => string;
}) {
  ({ redraw, changed, canSwitch, escape } = options);
  vault = new SecretVault((...args) => window.scrypt.scrypt(...args));
  document.addEventListener('submit', async (event) => {
    const form = event.target as HTMLFormElement;
    if (
      !['deployment-unlock', 'deployment-branch'].includes(form.id) &&
      !form.dataset.deploymentForm
    )
      return;
    event.preventDefault();
    if (busy) return;
    busy = true;
    form.querySelectorAll<HTMLButtonElement>('button').forEach((b) => (b.disabled = true));
    try {
      if (form.id === 'deployment-unlock') {
        const password = form.querySelector<HTMLInputElement>('#deployment-password')!.value;
        if (store?.exists) await vault.unlock(store.encoded, password);
        else {
          if (password !== form.querySelector<HTMLInputElement>('#deployment-repeat')!.value)
            throw new Error('Las contraseñas no coinciden.');
          await vault.create(password);
        }
        for (const [name, value] of Object.entries(transient))
          if (!/^deployment\.(local|dinahosting|aws)\.(dev|main)\.label$/.test(name))
            putVault(name, value);
        transient = {};
        for (const name of vault.names())
          if (/^deployment\.(local|dinahosting|aws)\.(dev|main)\.label$/.test(name))
            vault.remove(name);
        for (const env of ['dev', 'main'] as const) {
          const base = prefix('dinahosting', env);
          const values = deploymentProfile('dinahosting', env);
          if (values['sftp.uri'] && !legacySftpFields.some((key) => key in values)) {
            putVault(base + 'sftp.uri', values['sftp.uri']);
            for (const key of legacySftpFields)
              if (vault.names().includes(base + key)) vault.remove(base + key);
          }
        }
        if (vault.dirty) await persist();
        dialog().close();
        dialog().innerHTML = '';
        await applyAll();
        message = 'Configuración de despliegue desbloqueada.';
      } else if (form.id === 'deployment-branch') {
        if (!canSwitch()) throw new Error('Hay operaciones o cambios en secretos pendientes.');
        await request('branch', {
          ...(Object.fromEntries(new FormData(form)) as Record<string, string>),
          confirmation: 'confirmed',
        });
        dialog().close();
        dialog().innerHTML = '';
        await refreshDeployment();
        message = 'Rama Git cambiada. Repite el proceso de despliegue desde el principio.';
      } else {
        if (!canSwitch())
          throw new Error(
            'Detén las operaciones y guarda o descarta los borradores antes de cambiar la configuración de despliegue.',
          );
        const destination = form.dataset.deploymentForm as Destination;
        const submitted = Object.fromEntries(new FormData(form)) as Record<string, string>;
        const context = submitted.context;
        if (!context) throw new Error('Falta el contexto de despliegue. Recarga la configuración.');
        delete submitted.context;
        const values = { ...deploymentProfile(destination), ...submitted };
        await request('profile', {
          destination,
          context,
          ...transportProfile(destination, values),
        });
        for (const [key, value] of Object.entries(values)) {
          const name = prefix(destination) + key;
          if (vault.unlocked) {
            if (value) putVault(name, value);
            else if (vault.names().includes(name)) vault.remove(name);
          } else if (value !== undefined) transient[name] = value;
        }
        if (destination === 'dinahosting' && submitted['sftp.uri'] !== undefined) {
          for (const key of legacySftpFields) {
            const name = prefix(destination) + key;
            if (vault.unlocked && vault.names().includes(name)) vault.remove(name);
            delete transient[name];
          }
        }
        if (vault.unlocked) await persist();
        message = vault.unlocked
          ? 'Configuración guardada y aplicada.'
          : 'Configuración aplicada solo para esta sesión.';
        form.remove();
        changed();
      }
    } catch (cause) {
      message = cause instanceof Error ? cause.message : 'No se pudo guardar la configuración.';
      const node = form.querySelector('.vault-form-error');
      if (node) node.textContent = message;
    } finally {
      busy = false;
      form.querySelectorAll<HTMLButtonElement>('button').forEach((b) => (b.disabled = false));
      if (!form.isConnected || form.id.startsWith('deployment-')) redraw();
    }
  });
  dialog().addEventListener('cancel', (event) => {
    if (busy && dialog().querySelector('#deployment-unlock, #deployment-branch'))
      event.preventDefault();
    else if (dialog().querySelector('#deployment-unlock')) {
      event.preventDefault();
      dialog().querySelector<HTMLButtonElement>('[data-deployment-action="skip"]')!.click();
    }
  });
  window.addEventListener('beforeunload', (event) => {
    if (vault.dirty || busy) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  void (async () => {
    await refreshDeployment();
    if (!state) return;
    store = await request('secrets');
    started = true;
    passwordDialog();
  })().catch((cause) => {
    message = cause instanceof Error ? cause.message : 'No se pudo abrir la configuración.';
    redraw();
  });
  setInterval(() => {
    if (started && !busy) void refreshDeployment();
  }, 5000);
}
