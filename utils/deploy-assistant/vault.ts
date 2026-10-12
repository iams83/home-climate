import { SecretVault } from './vault-model.mjs';
import { deploymentContext, savedRuntimePassword, rememberRuntimePassword } from './deployment.js';

type FileHandle = {
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }>;
};
type PickerOptions = {
  suggestedName?: string;
  types: { description: string; accept: Record<string, string[]> }[];
};
declare global {
  interface Window {
    scrypt: { scrypt: ConstructorParameters<typeof SecretVault>[0] };
    showSaveFilePicker?: (options: PickerOptions) => Promise<FileHandle>;
  }
}
function createVaultUI(source: 'general' | 'local' | 'dinahosting' = 'general', targetId = '') {
  const local = source !== 'general',
    remote = source === 'dinahosting';
  const scope = remote ? 'dinahosting:' + targetId : source;
  const endpoint = '/api/' + (remote ? 'dinahosting' : 'local');
  let backing: { path: string; version: string; reference: string; exists: boolean } | undefined;
  let csrf = '';
  let loadedEnvironment: 'dev' | 'main' = 'dev';
  let pendingPassword = '';
  let vault: SecretVault;
  let encoded = '',
    filename = '',
    selected = '',
    query = '',
    message = '';
  let handle: FileHandle | undefined;
  let pendingDownload: { revision: number; encoded: string } | undefined;
  let pendingDiscard: ((confirmed: boolean) => void) | undefined;
  let busy = false,
    revealed = false;
  let lastActivity = Date.now();
  let redraw: () => void, icon: (name: string) => string, escape: (text: string) => string;
  let active: () => boolean;
  let dialog: HTMLDialogElement;
  const picker: PickerOptions = {
    types: [
      { description: 'Sobre de secretos cifrado', accept: { 'application/json': ['.json'] } },
    ],
  };
  const action = (name: string, text: string, glyph: string, disabled = false, primary = false) =>
    `<button class="button ${primary ? 'primary' : 'quiet'}" data-vault-action="${name}" ${busy || disabled ? 'disabled' : ''}>${icon(glyph)}${text}</button>`;
  const errorText = (cause: unknown) =>
    cause instanceof Error && cause.name !== 'OperationError'
      ? cause.message
      : 'No se pudo completar la operación. Comprueba el fichero y los permisos.';
  const refresh = () => {
    if (active()) redraw();
  };
  const warnDiscard = async () => {
    if (!vault.dirty) return true;
    return new Promise<boolean>((resolve) => {
      pendingDiscard = resolve;
      show(
        'Cambios sin guardar',
        '<p>Si continúas, se descartarán los cambios que aún no has guardado en el fichero cifrado.</p>',
        'discard',
        'Descartar cambios',
      );
    });
  };
  const passwordField = (id: string, label: string) =>
    `<div class="form-field"><label for="${id}">${label}</label><input id="${id}" type="password" autocomplete="new-password" required maxlength="1024" /></div>`;
  const show = (title: string, content: string, mode: string, button: string) => {
    message = '';
    dialog.innerHTML = `<form id="vault-form" data-vault-scope="${scope}" data-vault-form="${mode}" autocomplete="off"><h2 id="modal-title">${title}</h2>${content}<p class="vault-form-error" role="alert"></p><div class="dialog-actions"><button class="button quiet" type="button" data-vault-action="cancel">Cancelar</button><button class="button primary" type="submit">${button}</button></div></form>`;
    dialog.showModal();
  };
  const formError = (text: string) => {
    const node = dialog.querySelector('.vault-form-error');
    if (node) node.textContent = text;
  };

  function vaultContext() {
    return {
      unlocked: vault?.unlocked || false,
      dirty: vault?.dirty || false,
      filename: filename || 'Sin fichero',
      busy,
    };
  }
  // Explicit browser-only integration. The caller chooses what to send for an SFTP session.
  function renderVaultSidebar() {
    return `<aside class="sidebar"><div class="sidebar-heading">GESTOR DE SECRETOS</div><div class="vault-sidebar"><span class="field-label">FICHERO LOCAL</span><strong>${escape(filename || 'Ningún fichero abierto')}</strong><span class="badge ${vault.unlocked ? 'ok' : ''}">${vault.unlocked ? 'DESBLOQUEADO' : 'BLOQUEADO'}</span>${action('open', 'Abrir fichero', 'folder')}${action('new', 'Nuevo fichero', 'plus')}<small>Formato compatible con la aplicación y su CLI de secretos.</small></div><div class="sidebar-note"><strong>${icon('lock')}En este navegador</strong>La contraseña y los valores permanecen en memoria. Bloqueo tras 10 minutos de inactividad cuando no hay cambios pendientes.</div></aside>`;
  }
  function renderVault() {
    const header = `<header class="workspace-heading"><div><span class="field-label">${remote ? 'SECRETOS DEL RUNTIME DINAHOSTING' : local ? 'SECRETOS DEL RUNTIME LOCAL' : 'GESTOR DE SECRETOS'}</span><h1 class="vault-title">${escape(filename || 'Secretos locales')}</h1></div><div class="local-controls">${vault.unlocked ? `${action('save', remote ? 'Subir fichero por SFTP' : local || handle ? 'Guardar fichero' : 'Guardar como…', 'file', false, true)}${action('save-as', 'Descargar copia', 'external')}${action('rekey', 'Cambiar contraseña', 'key')}${action('lock', 'Bloquear', 'lock')}` : filename && !local ? action('close', 'Cerrar fichero', 'stop') : ''}${local ? action('reload-local', remote ? 'Descargar por SFTP' : 'Recargar fichero', 'refresh') : ''}</div></header>`;
    const status = message ? `<div class="notice" role="status">${escape(message)}</div>` : '';
    const location =
      local && backing
        ? `<div class="notice"><code>${escape(backing.path)}</code><p>${remote ? 'Fichero privado de esta instalación. Debe coincidir con services.secrets.file o la raíz privada configurada en Passenger.' : 'Fichero configurado para la aplicación local, compartido entre ramas.'} La contraseña maestra de despliegue permanece en el navegador. La contraseña validada del runtime se recuerda en la configuración de despliegue; Local también la entrega al proceso de aplicación.</p></div>`
        : '';
    if (local && !backing)
      return `${header}${status}<div class="empty-state">${busy ? 'Consultando el fichero configurado…' : 'Recarga para consultar el fichero del perfil local.'}</div>`;
    if (!vault.unlocked)
      return `${header}${location}${status}<section class="vault-drop-zone" ${local ? '' : 'data-vault-drop'}><div class="vault-drop-icon">${icon(filename ? 'lock' : 'folder')}</div><h2>${local && !backing?.exists ? 'El fichero configurado aún no existe' : filename ? 'Fichero bloqueado' : 'Abre tu fichero de secretos'}</h2><p>${local ? (backing?.exists ? 'Introduce la contraseña para consultar y editar sus entradas.' : 'Crea el sobre cifrado en esta misma ruta.') : filename ? 'Introduce la contraseña para consultar y editar sus entradas.' : 'Arrastra aquí un fichero cifrado o selecciónalo desde tu equipo.'}</p><div class="detail-actions">${local ? (encoded ? action('unlock', 'Desbloquear', 'key', false, true) : action('new', 'Crear fichero', 'plus', false, true)) : (filename ? action('unlock', 'Desbloquear', 'key', false, true) : action('open', 'Abrir fichero', 'folder', false, true)) + action('new', 'Crear fichero', 'plus')}</div><small>AES-256-GCM · scrypt · contraseña de al menos 16 bytes</small></section><input id="vault-file" type="file" accept=".json,application/json" hidden />`;
    const names = vault.names(query);
    const detail =
      selected && vault.names().includes(selected)
        ? `<section class="panel"><div class="panel-heading"><span>Detalle del secreto</span><span class="badge">TEXTO</span></div><div class="detail-body"><h2>${escape(selected)}</h2><div class="command-label"><span>Valor del secreto</span><span>${revealed ? 'VISIBLE' : 'OCULTO'}</span></div><pre class="vault-value">${revealed ? escape(vault.value(selected)) : '••••••••••••••••'}</pre><div class="detail-actions">${action('reveal', revealed ? 'Ocultar valor' : 'Mostrar valor', 'eye')}${action('edit', 'Editar', 'settings')}${action('delete', 'Eliminar', 'trash')}</div><p class="workflow-note">Los cambios se aplican al fichero cuando lo guardas cifrado.</p></div></section>`
        : '<section class="panel"><div class="empty-state">Selecciona una entrada para ver su detalle o crea un secreto.</div></section>';
    return `${header}${location}${status}<div class="notice ${vault.dirty ? 'production' : ''}">${vault.dirty ? 'Cambios sin guardar. Guarda el fichero cifrado antes de cerrarlo.' : 'El fichero está desbloqueado. Los valores se muestran solo al solicitarlos.'}</div><div class="process-toolbar"><h2 class="section-title">Secretos <span class="badge">${vault.names().length}</span></h2>${action('add', 'Crear secreto', 'plus', false, true)}</div><div class="vault-grid"><section class="panel"><div class="vault-search"><label for="vault-search">Buscar por nombre</label><input id="vault-search" type="search" value="${escape(query)}" placeholder="Filtrar entradas…" autocomplete="off" /></div><div class="vault-list">${names.length ? names.map((name) => `<button class="vault-entry ${selected === name ? 'selected' : ''}" data-vault-entry="${escape(name)}" aria-pressed="${selected === name}">${icon('key')}<span>${escape(name)}</span>${icon('chevron')}</button>`).join('') : '<div class="empty-state">No hay entradas que mostrar.</div>'}</div></section>${detail}</div><input id="vault-file" type="file" accept=".json,application/json" hidden />`;
  }

  async function loadFile(file: File) {
    if (busy || !(await warnDiscard())) return;
    if (file.size > 128 * 1024) {
      message = 'El fichero supera el límite de 128 KiB.';
      refresh();
      return;
    }
    busy = true;
    try {
      const next = await file.text();
      // Keep only the selected encrypted file. Decryption happens after entering a password.
      vault.lock();
      encoded = next;
      filename = file.name;
      handle = undefined;
      selected = '';
      query = '';
      revealed = false;
      message = '';
      busy = false;
      refresh();
      unlockDialog();
    } catch {
      busy = false;
      message = 'No se pudo leer el fichero seleccionado.';
      refresh();
    }
  }
  function unlockDialog() {
    show(
      'Desbloquear fichero',
      `<p>${escape(filename)}</p>${passwordField('vault-password', 'Contraseña')}`,
      'unlock',
      'Desbloquear',
    );
  }
  async function save(downloadCopy: boolean) {
    if (busy || !vault.unlocked) return;
    busy = true;
    try {
      let destination = downloadCopy ? undefined : handle;
      // The picker must run within the user's click activation, before any crypto awaits.
      if (!local && !destination && !downloadCopy && window.showSaveFilePicker)
        destination = await window.showSaveFilePicker({
          ...picker,
          suggestedName: filename || 'secrets.enc.json',
        });
      const result = await vault.exportEncrypted();
      const blob = new Blob([result.encoded], { type: 'application/json' });
      if (local && !downloadCopy && backing) {
        const response = await fetch(endpoint + '/secrets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({
            encoded: result.encoded,
            version: backing.version,
            reference: backing.reference,
            ...(remote ? { target: targetId } : {}),
          }),
        });
        const saved = await response.json();
        if (!response.ok) throw new Error(saved.error || 'No se pudo guardar el fichero.');
        backing = { ...backing, version: saved.version, reference: saved.reference, exists: true };
        encoded = result.encoded;
        vault.markSaved(result.revision);
        if (pendingPassword) {
          await rememberRuntimePassword(
            remote ? 'dinahosting' : 'local',
            loadedEnvironment,
            backing.path,
            pendingPassword,
          );
          pendingPassword = '';
        }
        message = remote
          ? 'Fichero cifrado guardado por SFTP. Si cambiaste la contraseña, actualiza la clave en el panel y reinicia Passenger.'
          : 'Fichero cifrado guardado y contraseña del runtime recordada. Vuelve a arrancar la aplicación si has cambiado su contraseña.';
      } else if (destination) {
        const writer = await destination.createWritable();
        await writer.write(blob);
        await writer.close();
        handle = destination;
        filename = (await destination.getFile()).name;
        vault.markSaved(result.revision);
        encoded = result.encoded;
        message = 'Fichero cifrado guardado.';
      } else {
        const url = URL.createObjectURL(blob),
          link = document.createElement('a');
        link.href = url;
        link.download = filename || 'secrets.enc.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        // Downloads do not attest that the user saved/replaced the intended file.
        message =
          'Copia cifrada enviada a descargas. Confirma que se ha guardado para marcar tus cambios como guardados.';
        if (!local)
          show(
            'Confirmar guardado',
            '<p>Comprueba que la descarga cifrada ha terminado y colócala en el directorio privado que corresponda.</p>',
            'saved',
            'He guardado la copia cifrada',
          );
        if (!local) pendingDownload = result;
        else
          message =
            'Copia cifrada descargada. Guarda el fichero configurado para aplicar tus cambios al runtime.';
      }
    } catch (cause) {
      if (!(cause instanceof Error && cause.name === 'AbortError'))
        message = errorText(cause) + ' Tus cambios siguen en memoria.';
    } finally {
      busy = false;
      refresh();
    }
  }
  function lock() {
    if (!encoded && !local) {
      filename = '';
      handle = undefined;
    }
    vault.lock();
    pendingPassword = '';
    selected = '';
    revealed = false;
    query = '';
    message = 'Fichero bloqueado.';
    pendingDownload = undefined;
    if (dialog.querySelector<HTMLFormElement>('#vault-form')?.dataset.vaultScope === scope) {
      dialog.close();
      dialog.innerHTML = '';
    }
    refresh();
  }
  async function vaultClick(button: HTMLButtonElement) {
    const entry = button.dataset.vaultEntry;
    if (entry !== undefined) {
      selected = entry;
      revealed = false;
      refresh();
      return true;
    }
    const mode = button.dataset.vaultAction;
    if (!mode) return false;
    if (busy) return true;
    lastActivity = Date.now();
    switch (mode) {
      case 'reload-local':
        await loadConfigured();
        break;
      case 'cancel':
        dialog.close();
        dialog.innerHTML = '';
        pendingDownload = undefined;
        pendingDiscard?.(false);
        pendingDiscard = undefined;
        break;
      case 'open':
        document.querySelector<HTMLInputElement>('#vault-file')!.click();
        break;
      case 'new':
        if (await warnDiscard())
          show(
            'Crear fichero cifrado',
            `${local ? `<p>${escape(backing!.path)}</p>` : '<div class="form-field"><label for="vault-filename">Nombre del fichero</label><input id="vault-filename" value="secrets.enc.json" required maxlength="100" /></div>'}${passwordField('vault-password', 'Contraseña')}${passwordField('vault-repeat', 'Repite la contraseña')}`,
            'new',
            'Crear',
          );
        break;
      case 'unlock':
        unlockDialog();
        break;
      case 'save':
        await save(false);
        break;
      case 'save-as':
        await save(true);
        break;
      case 'lock':
        if (await warnDiscard()) lock();
        break;
      case 'close':
        if (await warnDiscard()) {
          lock();
          encoded = '';
          filename = '';
          handle = undefined;
          message = '';
          refresh();
        }
        break;
      case 'reveal':
        revealed = !revealed;
        refresh();
        break;
      case 'add':
      case 'edit':
        show(
          mode === 'add' ? 'Crear secreto' : 'Editar secreto',
          '<div class="form-field"><label for="vault-name">Nombre lógico</label><input id="vault-name" required maxlength="256" placeholder="servicio.nombre" autocomplete="off" /></div><div class="form-field"><label for="vault-value">Valor</label><textarea id="vault-value" required maxlength="65536" autocomplete="off" spellcheck="false"></textarea></div><button class="button quiet" type="button" data-vault-action="generate">Generar valor aleatorio</button>',
          mode,
          'Aplicar cambios',
        );
        if (mode === 'edit') {
          dialog.querySelector<HTMLInputElement>('#vault-name')!.value = selected;
          dialog.querySelector<HTMLTextAreaElement>('#vault-value')!.value = vault.value(selected);
        }
        break;
      case 'generate':
        dialog.querySelector<HTMLTextAreaElement>('#vault-value')!.value = Array.from(
          crypto.getRandomValues(new Uint8Array(32)),
          (byte) => byte.toString(16).padStart(2, '0'),
        ).join('');
        break;
      case 'delete':
        show(
          'Eliminar secreto',
          `<p>Se eliminará <strong>${escape(selected)}</strong> del fichero cuando guardes los cambios.</p>`,
          'delete',
          'Eliminar entrada',
        );
        break;
      case 'rekey':
        show(
          'Cambiar contraseña',
          `<p>La nueva contraseña se aplicará al guardar el fichero cifrado.</p>${passwordField('vault-password', 'Nueva contraseña')}${passwordField('vault-repeat', 'Repite la nueva contraseña')}`,
          'rekey',
          'Cambiar contraseña',
        );
        break;
    }
    return true;
  }
  function setupVault(options: {
    redraw: () => void;
    icon: typeof icon;
    escape: typeof escape;
    active: () => boolean;
  }) {
    ({ redraw, icon, escape, active } = options);
    vault = new SecretVault((...args) => window.scrypt.scrypt(...args));
    dialog = document.querySelector<HTMLDialogElement>('#modal')!;
    document.addEventListener('submit', async (event) => {
      const form = event.target as HTMLFormElement;
      if (form.id !== 'vault-form' || form.dataset.vaultScope !== scope) return;
      event.preventDefault();
      if (busy) return;
      const input = (id: string) =>
        form.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`)!.value;
      const mode = form.dataset.vaultForm;
      const password = ['unlock', 'new', 'rekey'].includes(mode || '')
        ? input('vault-password')
        : '';
      if (['new', 'rekey'].includes(mode || '') && password !== input('vault-repeat')) {
        formError('Las contraseñas no coinciden.');
        return;
      }
      busy = true;
      form
        .querySelectorAll<HTMLButtonElement>('button')
        .forEach((button) => (button.disabled = true));
      try {
        if (mode === 'unlock') {
          await vault.unlock(encoded, password);
          if (local && backing)
            await rememberRuntimePassword(
              remote ? 'dinahosting' : 'local',
              loadedEnvironment,
              backing.path,
              password,
            );
        }
        if (mode === 'new') {
          const name = local ? filename : input('vault-filename').trim();
          if (!local && !/^[a-zA-Z0-9_.-]+\.json$/i.test(name))
            throw new Error('Usa un nombre de fichero .json, sin carpetas.');
          await vault.create(password);
          filename = name;
          handle = undefined;
          encoded = '';
          selected = '';
          query = '';
          revealed = false;
          if (local) pendingPassword = password;
        }
        if (mode === 'rekey') {
          await vault.rekey(password);
          if (local) pendingPassword = password;
        }
        if (mode === 'add' || mode === 'edit') {
          const name = input('vault-name').trim();
          vault.put(name, input('vault-value'), mode === 'edit' ? selected : null);
          selected = name;
          revealed = false;
        }
        if (mode === 'delete') {
          vault.remove(selected);
          selected = '';
          revealed = false;
        }
        if (mode === 'saved' && pendingDownload) {
          vault.markSaved(pendingDownload.revision);
          encoded = pendingDownload.encoded;
          pendingDownload = undefined;
        }
        message = mode === 'saved' ? 'Guardado confirmado. Puedes bloquear el fichero.' : '';
        lastActivity = Date.now();
        dialog.close();
        dialog.innerHTML = '';
        if (mode === 'discard') {
          pendingDiscard?.(true);
          pendingDiscard = undefined;
        }
      } catch (cause) {
        formError(errorText(cause));
        form
          .querySelectorAll<HTMLInputElement>('input[type="password"]')
          .forEach((field) => (field.value = ''));
      } finally {
        busy = false;
        form
          .querySelectorAll<HTMLButtonElement>('button')
          .forEach((button) => (button.disabled = false));
        refresh();
      }
    });
    document.addEventListener('change', (event) => {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      if (active() && !local && input.id === 'vault-file' && input.files?.length === 1 && file)
        void loadFile(file);
    });
    document.addEventListener('input', (event) => {
      if (!active()) return;
      lastActivity = Date.now();
      const input = event.target as HTMLInputElement;
      if (input.id === 'vault-search') {
        const start = input.selectionStart;
        query = input.value;
        refresh();
        const next = document.querySelector<HTMLInputElement>('#vault-search')!;
        next.focus();
        if (start !== null) next.setSelectionRange(start, start);
      }
    });
    document.addEventListener('pointerdown', () => {
      if (active()) lastActivity = Date.now();
    });
    document.addEventListener('dragover', (event) => {
      if (!active() || local || !event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    });
    document.addEventListener('drop', (event) => {
      if (!active() || local || !event.dataTransfer?.files.length) return;
      event.preventDefault();
      if (event.dataTransfer.files.length !== 1) {
        message = 'Arrastra un solo fichero cifrado.';
        refresh();
        return;
      }
      const file = event.dataTransfer.files[0];
      if (!dialog.open && file) void loadFile(file);
    });
    dialog.addEventListener('cancel', (event) => {
      if (dialog.querySelector<HTMLFormElement>('#vault-form')?.dataset.vaultScope !== scope)
        return;
      if (busy) event.preventDefault();
      else {
        dialog.innerHTML = '';
        pendingDownload = undefined;
        pendingDiscard?.(false);
        pendingDiscard = undefined;
      }
    });
    window.addEventListener('beforeunload', (event) => {
      if (vault.dirty || busy) {
        event.preventDefault();
        event.returnValue = '';
      }
    });
    window.addEventListener('pagehide', () => {
      vault.lock();
      dialog.innerHTML = '';
    });
    setInterval(() => {
      if (vault.unlocked && !vault.dirty && !busy && Date.now() - lastActivity > 10 * 60 * 1000)
        lock();
    }, 30000);
  }
  async function loadConfigured() {
    if (!local || busy || !(await warnDiscard())) return;
    busy = true;
    message = '';
    refresh();
    try {
      loadedEnvironment = deploymentContext()?.environment || 'dev';
      const stateResponse = await fetch(endpoint + '/state', { cache: 'no-store' });
      if (!stateResponse.ok) throw new Error('No se pudo conectar con el asistente local.');
      csrf = (await stateResponse.json()).csrf;
      const response = await fetch(
        endpoint + '/secrets' + (remote ? '?target=' + encodeURIComponent(targetId) : ''),
        {
          cache: 'no-store',
          headers: { 'X-CSRF-Token': csrf },
        },
      );
      const result = await response.json();
      if (loadedEnvironment !== (deploymentContext()?.environment || 'dev'))
        throw new Error('La rama ha cambiado. Vuelve a abrir los secretos.');
      if (!response.ok)
        throw new Error(result.error || 'No se pudo cargar el fichero configurado.');
      vault.lock();
      backing = {
        path: result.path,
        version: result.version,
        reference: result.reference,
        exists: result.exists,
      };
      encoded = result.encoded;
      pendingPassword = '';
      filename = result.path.split(/[\\/]/).pop() || 'secrets.enc.json';
      selected = query = '';
      revealed = false;
      lastActivity = Date.now();
      const remembered = await savedRuntimePassword(
        remote ? 'dinahosting' : 'local',
        loadedEnvironment,
        backing.path,
      );
      if (remembered && result.exists) {
        try {
          await vault.unlock(encoded, remembered);
        } catch {
          message = 'La contraseña recordada no abre este fichero. Introduce la contraseña actual.';
        }
        if (vault.unlocked) {
          try {
            await rememberRuntimePassword(
              remote ? 'dinahosting' : 'local',
              loadedEnvironment,
              backing.path,
              remembered,
            );
          } catch (cause) {
            message = errorText(cause);
          }
        }
      }
    } catch (cause) {
      message = errorText(cause);
    } finally {
      busy = false;
      refresh();
    }
  }
  return {
    setupVault,
    vaultContext,
    renderVaultSidebar,
    renderVault,
    vaultClick,
    loadConfigured,
    ready: () => Boolean(backing),
    invalidate: () => {
      backing = undefined;
      pendingPassword = '';
      if (!vault.dirty) vault.lock();
      else
        message =
          'El contexto cambió. Descarga tus cambios cifrados antes de volver a abrir los secretos.';
    },
  };
}

const generalVault = createVaultUI();
const localVault = createVaultUI('local');
const remoteVaults = new Map<string, ReturnType<typeof createVaultUI>>();
let vaultOptions: Parameters<typeof setupVault>[0];
let remoteTarget = () => '';
let isRemoteVault = () => false;
function remoteVault(id = remoteTarget()) {
  let manager = remoteVaults.get(id);
  if (!manager) {
    manager = createVaultUI('dinahosting', id);
    manager.setupVault({ ...vaultOptions, active: () => isRemoteVault() && remoteTarget() === id });
    remoteVaults.set(id, manager);
  }
  return manager;
}
let isLocalVault = () => false;
export function setupVault(
  options: Parameters<typeof generalVault.setupVault>[0] & {
    localActive: () => boolean;
    remoteActive: () => boolean;
    remoteTarget: () => string;
  },
) {
  vaultOptions = options;
  isRemoteVault = options.remoteActive;
  remoteTarget = options.remoteTarget;
  isLocalVault = options.localActive;
  generalVault.setupVault(options);
  localVault.setupVault({ ...options, active: options.localActive });
}
export const vaultContext = () => generalVault.vaultContext();
export const renderVaultSidebar = () => generalVault.renderVaultSidebar();
export const renderVault = () => generalVault.renderVault();
export const renderLocalVault = () => localVault.renderVault();
export const openLocalVault = () =>
  localVault.ready() ? Promise.resolve() : localVault.loadConfigured();
export const vaultClick = (button: HTMLButtonElement) =>
  (isLocalVault() ? localVault : isRemoteVault() ? remoteVault() : generalVault).vaultClick(button);

export const renderDinahostingVault = () => remoteVault().renderVault();
export const openDinahostingVault = () => {
  const manager = remoteVault();
  return manager.ready() ? Promise.resolve() : manager.loadConfigured();
};
export const hasUnsavedRuntimeSecrets = () =>
  localVault.vaultContext().dirty || [...remoteVaults.values()].some((v) => v.vaultContext().dirty);
export function invalidateRuntimeVaults() {
  localVault.invalidate();
  for (const manager of remoteVaults.values()) manager.invalidate();
}
