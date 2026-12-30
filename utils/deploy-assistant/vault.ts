import { SecretVault } from './vault-model.mjs';
import { setUnifiedSource, sourceChanged, unifiedSource } from './secret-source.js';
import { deploymentContext, refreshDeployment } from './deployment.js';

type FileHandle = {
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }>;
};
type PickerOptions = {
  suggestedName?: string;
  types: { description: string; accept: Record<string, string[]> }[];
};
type SecretRequirement = { name: string; usages: { destination: string; environment: string }[] };
type SecretInventory = { references?: SecretRequirement[]; referenceWarnings?: string[] };
type SecretNode = { name?: string; children: Map<string, SecretNode> };
type ServerVaultState = {
  exists: boolean;
  path: string;
  reference: string;
  version: string;
  unlocked: boolean;
  dirty: boolean;
  unlockedAt: string | null;
  expiresAt: string | null;
  ttlMs: number;
  count: number;
  names: string[];
  webAuthorized: boolean;
};

const unusedSecretLabel = 'No necesaria para el despliegue';
declare global {
  interface Window {
    scrypt: { scrypt: ConstructorParameters<typeof SecretVault>[0] };
    showSaveFilePicker?: (options: PickerOptions) => Promise<FileHandle>;
  }
}

function createVaultUI(source: 'general' | 'local' = 'general', targetId = '') {
  const local = source === 'local';
  const scope = source + ':' + targetId;
  let serverState: ServerVaultState | undefined;
  let generation = 0;
  let csrf = '';
  let loadedEnvironment: 'dev' | 'main' = 'dev';
  let vault: SecretVault;
  let encoded = '',
    filename = '',
    selected = '',
    query = '',
    message = '',
    revealedValue = '';
  let handle: FileHandle | undefined;
  let pendingDownload: { revision: number; encoded: string } | undefined;
  let pendingDiscard: ((confirmed: boolean) => void) | undefined;
  let pendingCopy: string[] = [];
  let pendingDeletion: string[] = [];
  let requirements = new Map<string, SecretRequirement['usages']>(),
    referencesComplete = false,
    referenceWarnings: string[] = [];
  let pendingRequired = '';
  const collapsedBranches = new Set<string>();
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

  const isUnlocked = () => (local ? Boolean(serverState?.unlocked) : Boolean(vault?.unlocked));
  const isWebAuthorized = () =>
    local ? Boolean(serverState?.webAuthorized) : Boolean(vault?.unlocked);
  const isDirty = () => (local ? Boolean(serverState?.dirty) : Boolean(vault?.dirty));
  const entryNames = () =>
    local ? (serverState?.names ?? []) : vault?.unlocked ? vault.names() : [];

  const action = (name: string, text: string, glyph: string, disabled = false, primary = false) =>
    `<button class="button ${primary ? 'primary' : 'quiet'}" data-vault-action="${name}" ${busy || disabled ? 'disabled' : ''}>${icon(glyph)}${text}</button>`;
  const errorText = (cause: unknown) =>
    cause instanceof Error && cause.name !== 'OperationError'
      ? cause.message
      : 'No se pudo completar la operación. Comprueba el fichero y los permisos.';
  const refresh = () => {
    if (active() || source === 'local') redraw();
  };
  const currentCsrf = () => csrf || deploymentContext()?.csrf || '';

  async function vaultApi(path: string, body?: Record<string, unknown>) {
    let token = currentCsrf();
    if (!token) {
      await refreshDeployment();
      token = currentCsrf();
    }
    const response = await fetch('/api/vault/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      cache: 'no-store',
      headers: {
        'X-CSRF-Token': token,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const result = await response.json();
    if (!response.ok)
      throw Object.assign(new Error(result.error || 'No se pudo completar la operación.'), {
        status: response.status,
        code: result.code,
      });
    return result;
  }

  function applyServerState(next: ServerVaultState) {
    const changed =
      !serverState ||
      serverState.unlocked !== next.unlocked ||
      serverState.dirty !== next.dirty ||
      serverState.webAuthorized !== next.webAuthorized ||
      serverState.expiresAt !== next.expiresAt ||
      serverState.exists !== next.exists ||
      serverState.names.join('\0') !== next.names.join('\0');
    serverState = next;
    filename = next.path
      ? next.path.split(/[\\/]/).pop() || 'secrets.enc.json'
      : 'secrets.enc.json';
    if (
      !next.unlocked ||
      !next.webAuthorized ||
      (selected && !next.names.includes(selected) && !requirements.has(selected))
    ) {
      revealed = false;
      revealedValue = '';
      if (!next.unlocked) {
        selected = '';
        query = '';
        collapsedBranches.clear();
      }
    }
    if (changed) sourceChanged();
  }

  async function syncServerState() {
    if (!local) return;
    const next: ServerVaultState = await vaultApi('state');
    applyServerState(next);
    refresh();
  }

  const warnDiscard = async () => {
    if (!isDirty()) return true;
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
      unlocked: isUnlocked(),
      dirty: isDirty(),
      filename: filename || 'Sin fichero',
      busy,
      path: serverState?.path || '',
      expiresAt: serverState?.expiresAt || null,
      closed: !filename && !encoded && !isUnlocked() && !busy,
    };
  }
  function requestedBy(name: string) {
    const labels: Record<string, string> = {
      local: 'Local',
      dinahosting: 'Dinahosting',
      aws: 'AWS',
    };
    return (
      requirements
        .get(name)
        ?.map((usage) => `${labels[usage.destination] || usage.destination} · ${usage.environment}`)
        .join(', ') || ''
    );
  }
  function missingRequirement(name: string) {
    return local && requirements.has(name) && !entryNames().includes(name);
  }
  function unusedSecret(name: string) {
    return (
      local &&
      referencesComplete &&
      /^(?:dinahosting|aws|local)\./.test(name) &&
      !requirements.has(name)
    );
  }
  function setReferences(metadata: SecretInventory) {
    requirements = new Map(metadata.references?.map(({ name, usages }) => [name, usages]));
    referenceWarnings = metadata.referenceWarnings ?? [];
    referencesComplete = Boolean(metadata.references && !referenceWarnings.length);
  }
  function renderEntries(storedNames = new Set(entryNames())) {
    const names = new Set([...storedNames, ...requirements.keys()]);
    const filter = query.toLowerCase();
    const tree = new Map<string, SecretNode>();
    for (const name of names) {
      if (!name.toLowerCase().includes(filter)) continue;
      let children = tree;
      const segments = name.split('.');
      for (const [index, segment] of segments.entries()) {
        let node = children.get(segment);
        if (!node) {
          node = { children: new Map() };
          children.set(segment, node);
        }
        if (index === segments.length - 1) node.name = name;
        children = node.children;
      }
    }
    const renderNodes = (nodes: Map<string, SecretNode>, prefix: string, depth: number): string => {
      const indent = `style="--vault-indent: ${Math.min(depth, 6) * 30}px"`;
      return [...nodes]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([segment, node]) => {
          const label = escape(segment || '(vacío)');
          const path = prefix + segment;
          const escapedPath = escape(path);
          const missing = node.name !== undefined && !storedNames.has(node.name);
          const unused = node.name !== undefined && !missing && unusedSecret(node.name);
          const entryStatus = missing ? 'No introducido todavía' : unused ? unusedSecretLabel : '';
          const entry =
            node.name === undefined
              ? ''
              : `<button class="vault-entry ${selected === node.name ? 'selected' : ''} ${missing ? 'missing' : ''}" ${indent} data-vault-entry="${escapedPath}" title="${escapedPath}" aria-pressed="${selected === node.name}" aria-keyshortcuts="Shift+F10">${icon('key')}<span class="vault-entry-label">${label}${entryStatus ? `<small>${entryStatus}</small>` : ''}</span>${icon('chevron')}</button>`;
          const branch = node.children.size
            ? `<details class="vault-branch" data-vault-branch="${escapedPath}" ${filter || !collapsedBranches.has(path) ? 'open' : ''}><summary class="vault-entry" ${indent} title="${escapedPath}" aria-keyshortcuts="Shift+F10">${icon('folder')}<span>${label}</span>${icon('chevron')}</summary>${renderNodes(node.children, path + '.', depth + 1)}</details>`
            : '';
          return entry + branch;
        })
        .join('');
    };
    return tree.size
      ? renderNodes(tree, '', 0)
      : '<div class="empty-state">No hay entradas que mostrar.</div>';
  }
  function confirmDeletion(path: string, names: string[], folder = false) {
    if (!names.length) return;
    pendingDeletion = names;
    show(
      folder ? 'Eliminar carpeta' : 'Eliminar secreto',
      folder
        ? `<p>Se eliminarán las siguientes entradas de <strong>${escape(path || '(vacío)')}</strong>, incluidas las de sus subcarpetas.</p><ul class="vault-delete-list">${names.map((name) => `<li><code>${escape(name)}</code></li>`).join('')}</ul><p>El borrado se aplica al fichero cuando guardas los cambios.</p>`
        : `<p>Se eliminará <strong>${escape(path)}</strong> del fichero cuando guardes los cambios.</p>`,
      'delete',
      folder ? 'Eliminar carpeta' : 'Eliminar entrada',
    );
  }
  function openTreeMenu(event: MouseEvent | KeyboardEvent) {
    if (!active() || !isUnlocked() || (local && !isWebAuthorized()) || busy || dialog.open) return;
    const row = (event.target as Element | null)?.closest<HTMLElement>(
      '.vault-list [data-vault-entry], .vault-list .vault-branch > summary',
    );
    if (!row) return;
    const branch = row.matches('summary') ? (row.parentElement as HTMLDetailsElement) : null;
    const path = branch?.dataset.vaultBranch ?? row.dataset.vaultEntry!;
    const names = entryNames().filter((name) =>
      branch ? name.startsWith(path + '.') : name === path,
    );
    const menu = document.querySelector<HTMLElement>('#vault-tree-menu')!;
    event.preventDefault();
    lastActivity = Date.now();
    if (menu.matches(':popover-open')) menu.hidePopover();
    menu.innerHTML = `${branch ? `<button type="button" data-tree-action="toggle">${icon(branch.open ? 'chevron' : 'down')}${branch.open ? 'Plegar carpeta' : 'Desplegar carpeta'}</button>` : ''}<button type="button" data-tree-action="delete" ${names.length ? '' : 'disabled'}>${icon('trash')}${branch ? 'Eliminar carpeta' : 'Eliminar clave'}</button>`;
    menu.onclick = (click) => {
      const button = (click.target as Element).closest<HTMLButtonElement>('[data-tree-action]');
      if (!button || button.disabled) return;
      click.stopPropagation();
      menu.hidePopover();
      if (!row.isConnected || !active() || !isUnlocked() || busy) return;
      if (button.dataset.treeAction === 'delete') confirmDeletion(path, names, Boolean(branch));
      else if (branch) branch.open = !branch.open;
    };
    row.focus({ preventScroll: true });
    menu.showPopover();
    const bounds = row.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    const x = 'clientX' in event ? event.clientX : bounds.left;
    const y = 'clientY' in event ? event.clientY : bounds.bottom;
    menu.style.left = `${Math.max(4, Math.min(x, clientWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, clientHeight - menu.offsetHeight - 4))}px`;
    (menu.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? menu).focus();
  }

  function renderVault() {
    const unlocked = isUnlocked();
    const webAuth = isWebAuthorized();
    const dirty = isDirty();
    const expiresLabel = serverState?.expiresAt
      ? new Date(serverState.expiresAt).toLocaleTimeString('es-ES', {
          hour: '2-digit',
          minute: '2-digit',
        })
      : '';
    const header = `<header class="workspace-heading"><div><span class="field-label">${local ? 'ALMACÉN UNIFICADO' : 'GESTOR DE SECRETOS'}</span><h1 class="vault-title">${escape(filename || 'Secretos locales')}</h1></div><div class="local-controls">${unlocked && webAuth ? `${action('save', local || handle ? 'Guardar fichero' : 'Guardar como…', 'file', false, true)}${action('save-as', 'Descargar copia', 'external')}${action('rekey', 'Cambiar contraseña', 'key')}${action('lock', 'Bloquear', 'lock')}` : unlocked && local ? action('unlock', 'Abrir en este navegador', 'key', false, true) + action('lock', 'Bloquear', 'lock') : ''}${local ? action('refresh-references', 'Actualizar referencias', 'refresh') + action('reload-local', 'Recargar fichero', 'refresh') : action('close', 'Cerrar fichero', 'stop')}</div></header>`;
    const status =
      (message ? `<div class="notice" role="status">${escape(message)}</div>` : '') +
      (!local && unlocked
        ? `<div class="detail-actions">${action('copy-selected', 'Copiar entrada al unificado', 'key', !selected)}${action('copy-all', 'Copiar todas al unificado', 'key')}</div>`
        : '');
    const location =
      local && serverState
        ? `<div class="notice"><code>${escape(serverState.path)}</code><p>Fuente de secretos para todo el sistema, compartida entre ramas y destinos. La sesión abierta permanece solo en la memoria del servidor durante 4 horas (nunca en disco) para reconectar sin reintroducir la contraseña y permitir que los agentes operen despliegues sin acceder a los valores.</p></div>`
        : '';
    if (local && !serverState)
      return `${header}${status}<div class="empty-state">${busy ? 'Consultando el fichero configurado…' : 'Recarga para consultar el fichero configurado.'}</div><input id="vault-file" type="file" accept=".json,application/json" hidden />`;
    if (!unlocked)
      return `${header}${location}${status}<section class="vault-drop-zone" ${local ? '' : 'data-vault-drop'}><div class="vault-drop-icon">${icon(filename ? 'lock' : 'folder')}</div><h2>${local && !serverState?.exists ? 'El fichero configurado aún no existe' : filename ? 'Fichero bloqueado' : 'Abre tu fichero de secretos'}</h2><p>${local ? (serverState?.exists ? 'Introduce la contraseña una vez para abrir la sesión en memoria del servidor (4 horas).' : 'Crea una contraseña nueva para empezar de cero en esta misma ruta.') : filename ? 'Introduce la contraseña para consultar y editar sus entradas.' : 'Arrastra aquí un fichero cifrado o selecciónalo desde tu equipo.'}</p>${local && serverState?.exists ? recoveryHelp() : ''}<div class="detail-actions">${local ? (serverState?.exists ? action('unlock', 'Desbloquear', 'key', false, true) : action('new', 'Crear fichero', 'plus', false, true)) : (filename ? action('unlock', 'Desbloquear', 'key', false, true) : action('open', 'Abrir fichero', 'folder', false, true)) + action('new', 'Crear fichero', 'plus')}</div><small>AES-256-GCM · scrypt · contraseña de al menos 16 bytes</small></section><input id="vault-file" type="file" accept=".json,application/json" hidden />`;
    if (local && !webAuth)
      return `${header}${location}${status}<section class="vault-drop-zone"><div class="vault-drop-icon">${icon('key')}</div><h2>Almacén abierto en el servidor</h2><p>La sesión operativa está activa en memoria${expiresLabel ? ` hasta las ${escape(expiresLabel)}` : ''}. Los despliegues y el CLI funcionan sin contraseña. Para ver o editar valores desde este navegador, vuelve a confirmar la contraseña.</p><div class="detail-actions">${action('unlock', 'Abrir en este navegador', 'key', false, true)}${action('lock', 'Bloquear en el servidor', 'lock')}</div></section><input id="vault-file" type="file" accept=".json,application/json" hidden />`;
    const storedNames = new Set(entryNames());
    const missingCount = [...requirements.keys()].filter((name) => !storedNames.has(name)).length;
    const shownValue = local
      ? revealedValue
      : selected && storedNames.has(selected)
        ? vault.value(selected)
        : '';
    const detail =
      selected && storedNames.has(selected)
        ? `<section class="panel"><div class="panel-heading"><span>Detalle del secreto</span><span class="badge">${unusedSecret(selected) ? unusedSecretLabel : 'TEXTO'}</span></div><div class="detail-body"><h2>${escape(selected)}</h2><div class="command-label"><span>Valor del secreto</span><span>${revealed ? 'VISIBLE' : 'OCULTO'}</span></div><pre class="vault-value">${revealed ? escape(shownValue) : '••••••••••••••••'}</pre><div class="detail-actions">${action('reveal', revealed ? 'Ocultar valor' : 'Mostrar valor', 'eye')}${action('edit', 'Editar', 'settings')}${action('delete', 'Eliminar', 'trash')}</div><p class="workflow-note">Los cambios se aplican al fichero cuando lo guardas cifrado.</p></div></section>`
        : selected && missingRequirement(selected)
          ? `<section class="panel"><div class="panel-heading"><span>Secreto solicitado</span><span class="badge warn">No introducido todavía</span></div><div class="detail-body"><h2>${escape(selected)}</h2><p>Solicitado por ${escape(requestedBy(selected))}.</p><p>Introduce un valor para crear esta entrada en el almacén unificado.</p><div class="detail-actions">${action('create-required', 'Introducir valor', 'plus', false, true)}</div><p class="workflow-note">Después guarda el fichero cifrado para conservarlo.</p></div></section>`
          : '<section class="panel"><div class="empty-state">Selecciona una entrada para ver su detalle o crea un secreto.</div></section>';
    return `${header}${location}${status}${local && referenceWarnings.length ? `<div class="notice" role="status">${referenceWarnings.map(escape).join('<br>')}</div>` : ''}<div class="notice ${dirty ? 'production' : ''}">${dirty ? 'Cambios sin guardar. Guarda el fichero cifrado antes de continuar con despliegues.' : local ? `Sesión abierta en el servidor${expiresLabel ? ` hasta las ${escape(expiresLabel)}` : ''}. Los valores se muestran solo al solicitarlos.` : 'El fichero está desbloqueado. Los valores se muestran solo al solicitarlos.'}</div><div class="process-toolbar"><h2 class="section-title">Secretos <span class="badge">${storedNames.size}</span>${missingCount ? `<span class="badge warn">${missingCount} sin introducir</span>` : ''}</h2>${action('add', 'Crear secreto', 'plus', false, true)}</div><div class="vault-grid"><section class="panel"><div class="vault-search"><label for="vault-search">Buscar por nombre</label><input id="vault-search" type="search" value="${escape(query)}" placeholder="Filtrar entradas…" autocomplete="off" /></div><div class="vault-list">${renderEntries(storedNames)}</div><div id="vault-tree-menu" popover="auto" role="group" aria-label="Acciones del árbol de secretos" tabindex="-1"></div></section>${detail}</div><input id="vault-file" type="file" accept=".json,application/json" hidden />`;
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
      vault.lock();
      collapsedBranches.clear();
      encoded = next;
      filename = file.name;
      handle = undefined;
      selected = '';
      query = '';
      revealed = false;
      revealedValue = '';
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
      `<p>${escape(filename)}</p>${passwordField('vault-password', 'Contraseña')}${local && serverState?.exists ? recoveryHelp() : ''}`,
      'unlock',
      'Desbloquear',
    );
  }
  function recoveryHelp() {
    return `<p>Si no conoces la contraseña, puedes borrar manualmente este fichero: <code>${escape(serverState!.path)}</code>. Perderás todos sus secretos y las contraseñas de los runtimes generados. Después pulsa Recargar fichero; cuando ya no exista, podrás crear una contraseña nueva y empezar de cero. Tendrás que añadir de nuevo los secretos y generar otro runtime.</p>`;
  }
  async function copyEntries(names: string[]) {
    const destination = unifiedSource();
    for (const name of names)
      await destination.put(name, vault.value(name), { overwrite: true, persist: false });
    message = `${names.length} entradas copiadas. Guarda el almacén unificado para conservarlas.`;
  }
  async function copyToUnified(all: boolean) {
    try {
      const destination = unifiedSource();
      if (!vault.unlocked || !destination.unlocked() || !destination.webAuthorized())
        throw new Error('Desbloquea ambos ficheros en este navegador antes de copiar.');
      const names = all ? vault.names() : selected ? [selected] : [];
      const conflicts = names.filter((name: string) => destination.names().includes(name));
      if (conflicts.length) {
        pendingCopy = names;
        show(
          'Revisar conflictos de nombres',
          `<p>Se sustituirán estas entradas del almacén unificado:</p><ul>${conflicts.map((name) => `<li><code>${escape(name)}</code></li>`).join('')}</ul><p>Para conservar ambas, cancela y renombra las entradas del fichero de origen antes de copiarlas.</p>`,
          'copy',
          'Sustituir y copiar',
        );
      } else await copyEntries(names);
    } catch (cause) {
      message = errorText(cause);
    }
    refresh();
  }
  async function save(downloadCopy: boolean) {
    if (busy || !isUnlocked()) return;
    busy = true;
    try {
      if (local) {
        if (downloadCopy) {
          const exported = await vaultApi('export', {});
          const blob = new Blob([exported.encoded], { type: 'application/json' });
          const url = URL.createObjectURL(blob),
            link = document.createElement('a');
          link.href = url;
          link.download = exported.filename || 'secrets.enc.json';
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 30000);
          message =
            'Copia cifrada descargada. Guarda el fichero configurado para aplicar tus cambios al runtime.';
        } else {
          const next: ServerVaultState = await vaultApi('save', {});
          applyServerState(next);
          message =
            'Almacén unificado guardado. Genera otro runtime para aplicar cambios en los secretos del servidor.';
        }
        return;
      }
      let destination = downloadCopy ? undefined : handle;
      if (!destination && !downloadCopy && window.showSaveFilePicker)
        destination = await window.showSaveFilePicker({
          ...picker,
          suggestedName: filename || 'secrets.enc.json',
        });
      const result = await vault.exportEncrypted();
      const blob = new Blob([result.encoded], { type: 'application/json' });
      if (destination) {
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
        message =
          'Copia cifrada enviada a descargas. Confirma que se ha guardado para marcar tus cambios como guardados.';
        show(
          'Confirmar guardado',
          '<p>Comprueba que la descarga cifrada ha terminado y colócala en el directorio privado que corresponda.</p>',
          'saved',
          'He guardado la copia cifrada',
        );
        pendingDownload = result;
      }
    } catch (cause) {
      if (!(cause instanceof Error && cause.name === 'AbortError'))
        message = errorText(cause) + ' Tus cambios siguen en memoria.';
    } finally {
      busy = false;
      refresh();
    }
  }
  async function lock() {
    if (local) {
      busy = true;
      try {
        const next: ServerVaultState = await vaultApi('lock', {});
        applyServerState(next);
        message = 'Almacén bloqueado en el servidor.';
      } catch (cause) {
        message = errorText(cause);
      } finally {
        busy = false;
      }
    } else {
      if (!encoded) {
        filename = '';
        handle = undefined;
      }
      vault.lock();
      message = 'Fichero bloqueado.';
    }
    collapsedBranches.clear();
    selected = '';
    revealed = false;
    revealedValue = '';
    query = '';
    pendingDownload = undefined;
    pendingDeletion = [];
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
      revealedValue = '';
      refresh();
      return true;
    }
    const mode = button.dataset.vaultAction;
    if (!mode) return false;
    if (busy) return true;
    lastActivity = Date.now();
    switch (mode) {
      case 'reload-local':
        await loadConfigured(true);
        break;
      case 'refresh-references':
        await refreshReferences();
        break;
      case 'cancel':
        pendingCopy = [];
        pendingDeletion = [];
        pendingRequired = '';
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
        if (local && (!serverState || serverState.exists)) {
          message =
            'El fichero ya existe. Desbloquéalo con su contraseña o bórralo manualmente y pulsa Recargar fichero para empezar de cero.';
          refresh();
          break;
        }
        if (await warnDiscard())
          show(
            'Crear fichero cifrado',
            `${local ? `<p>${escape(serverState!.path)}</p>` : '<div class="form-field"><label for="vault-filename">Nombre del fichero</label><input id="vault-filename" value="secrets.enc.json" required maxlength="100" /></div>'}${passwordField('vault-password', 'Contraseña')}${passwordField('vault-repeat', 'Repite la contraseña')}`,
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
        if (await warnDiscard()) await lock();
        break;
      case 'close':
        if (await warnDiscard()) {
          await lock();
          encoded = '';
          filename = '';
          handle = undefined;
          message = '';
          refresh();
        }
        break;
      case 'reveal':
        if (revealed) {
          revealed = false;
          revealedValue = '';
          refresh();
          break;
        }
        if (local) {
          busy = true;
          try {
            const result = await vaultApi('reveal', { name: selected });
            revealedValue = result.value;
            revealed = true;
          } catch (cause) {
            message = errorText(cause);
          } finally {
            busy = false;
          }
        } else {
          revealed = true;
        }
        refresh();
        break;
      case 'create-required':
        if (!isUnlocked() || !missingRequirement(selected)) break;
        pendingRequired = selected;
        show(
          'Introducir valor del secreto',
          `<p><code>${escape(selected)}</code></p><p>Solicitado por ${escape(requestedBy(selected))}.</p><div class="form-field"><label for="vault-value">Valor del secreto</label><textarea id="vault-value" required maxlength="65536" autocomplete="off" spellcheck="false"></textarea></div><button class="button quiet" type="button" data-vault-action="generate">Generar valor aleatorio</button>`,
          'create-required',
          'Crear secreto',
        );
        break;
      case 'add':
      case 'edit': {
        let initialValue = '';
        if (mode === 'edit') {
          if (local) {
            busy = true;
            try {
              initialValue = (await vaultApi('reveal', { name: selected })).value;
            } catch (cause) {
              message = errorText(cause);
              refresh();
              break;
            } finally {
              busy = false;
            }
          } else {
            initialValue = vault.value(selected);
          }
        }
        show(
          mode === 'add' ? 'Crear secreto' : 'Editar secreto',
          '<div class="form-field"><label for="vault-name">Nombre lógico</label><input id="vault-name" required maxlength="256" placeholder="servicio.nombre" autocomplete="off" /></div><div class="form-field"><label for="vault-value">Valor</label><textarea id="vault-value" required maxlength="65536" autocomplete="off" spellcheck="false"></textarea></div><button class="button quiet" type="button" data-vault-action="generate">Generar valor aleatorio</button>',
          mode,
          'Aplicar cambios',
        );
        if (mode === 'edit') {
          dialog.querySelector<HTMLInputElement>('#vault-name')!.value = selected;
          dialog.querySelector<HTMLTextAreaElement>('#vault-value')!.value = initialValue;
        }
        break;
      }
      case 'generate':
        dialog.querySelector<HTMLTextAreaElement>('#vault-value')!.value = Array.from(
          crypto.getRandomValues(new Uint8Array(32)),
          (byte) => byte.toString(16).padStart(2, '0'),
        ).join('');
        break;
      case 'delete':
        if (isUnlocked() && entryNames().includes(selected)) confirmDeletion(selected, [selected]);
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
    if (!local) vault = new SecretVault((...args) => window.scrypt.scrypt(...args));
    dialog = document.querySelector<HTMLDialogElement>('#modal')!;
    document.addEventListener('submit', async (event) => {
      const form = event.target as HTMLFormElement;
      if (form.id !== 'vault-form' || form.dataset.vaultScope !== scope) return;
      event.preventDefault();
      if (busy) return;
      const input = (id: string) =>
        form.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`#${id}`)!
          .value;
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
          if (local) {
            const next: ServerVaultState = await vaultApi('unlock', { password });
            applyServerState(next);
          } else {
            await vault.unlock(encoded, password);
          }
        }
        if (mode === 'new') {
          if (local) {
            if (!serverState || serverState.exists)
              throw new Error(
                'Recarga el fichero y comprueba que ya no existe antes de crear uno nuevo.',
              );
            const next: ServerVaultState = await vaultApi('create', { password });
            applyServerState(next);
          } else {
            const name = input('vault-filename').trim();
            if (!/^[a-zA-Z0-9_.-]+\.json$/i.test(name))
              throw new Error('Usa un nombre de fichero .json, sin carpetas.');
            await vault.create(password);
            filename = name;
            handle = undefined;
            encoded = '';
          }
          selected = '';
          query = '';
          revealed = false;
          revealedValue = '';
        }
        if (mode === 'rekey') {
          if (local) {
            const next: ServerVaultState = await vaultApi('rekey', { password });
            applyServerState(next);
          } else {
            await vault.rekey(password);
          }
        }
        if (mode === 'add' || mode === 'edit') {
          const name = input('vault-name').trim();
          const value = input('vault-value');
          if (local) {
            const res = await vaultApi('entries', {
              action: 'put',
              name,
              value,
              ...(mode === 'edit' ? { previous: selected } : {}),
            });
            applyServerState(res.state);
          } else {
            vault.put(name, value, mode === 'edit' ? selected : null);
          }
          selected = name;
          revealed = false;
          revealedValue = '';
        }
        if (mode === 'create-required') {
          if (!isUnlocked() || !missingRequirement(pendingRequired))
            throw new Error('La entrada ha cambiado. Selecciona el secreto de nuevo.');
          const value = input('vault-value');
          if (local) {
            const res = await vaultApi('entries', {
              action: 'put',
              name: pendingRequired,
              value,
            });
            applyServerState(res.state);
          } else {
            vault.put(pendingRequired, value, null);
          }
          selected = pendingRequired;
          pendingRequired = '';
          revealed = false;
          revealedValue = '';
        }
        if (mode === 'delete') {
          const storedNames = new Set(entryNames());
          if (!pendingDeletion.length || pendingDeletion.some((name) => !storedNames.has(name)))
            throw new Error('Las entradas han cambiado. Abre de nuevo la confirmación de borrado.');
          if (local) {
            const res = await vaultApi('entries', {
              action: 'remove',
              names: pendingDeletion,
            });
            applyServerState(res.state);
          } else {
            for (const name of pendingDeletion) vault.remove(name);
          }
          if (pendingDeletion.includes(selected)) {
            selected = '';
            revealed = false;
            revealedValue = '';
          }
          pendingDeletion = [];
        }
        if (mode === 'saved' && pendingDownload) {
          vault.markSaved(pendingDownload.revision);
          encoded = pendingDownload.encoded;
          pendingDownload = undefined;
        }
        if (mode === 'copy') {
          await copyEntries(pendingCopy);
          pendingCopy = [];
        }
        if (mode === 'discard' && local && isDirty()) {
          const next: ServerVaultState = await vaultApi('discard', {});
          applyServerState(next);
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
      if (active() && input.id === 'vault-file' && input.files?.length === 1 && file)
        void openAdditionalFile(file);
    });
    document.addEventListener('input', (event) => {
      if (!active()) return;
      lastActivity = Date.now();
      const input = event.target as HTMLInputElement;
      if (input.id === 'vault-search') {
        document.querySelector<HTMLElement>('#vault-tree-menu:popover-open')?.hidePopover();
        query = input.value;
        const list = document.querySelector<HTMLElement>('.vault-list')!;
        list.innerHTML = renderEntries();
        list.scrollTop = 0;
      }
    });
    document.addEventListener('contextmenu', openTreeMenu);
    document.addEventListener('keydown', (event) => {
      if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu')
        openTreeMenu(event);
    });
    document.addEventListener(
      'toggle',
      (event) => {
        if (!active() || query) return;
        const branch = event.target as HTMLDetailsElement;
        const path = branch.dataset.vaultBranch;
        if (path === undefined || !branch.isConnected) return;
        if (branch.open) collapsedBranches.delete(path);
        else collapsedBranches.add(path);
      },
      true,
    );
    document.addEventListener('pointerdown', () => {
      if (active()) lastActivity = Date.now();
    });
    document.addEventListener('dragover', (event) => {
      if (!active() || !event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    });
    document.addEventListener('drop', (event) => {
      if (!active() || !event.dataTransfer?.files.length) return;
      event.preventDefault();
      if (event.dataTransfer.files.length !== 1) {
        message = 'Arrastra un solo fichero cifrado.';
        refresh();
        return;
      }
      const file = event.dataTransfer.files[0];
      if (!dialog.open && file) void openAdditionalFile(file);
    });
    dialog.addEventListener('cancel', (event) => {
      if (dialog.querySelector<HTMLFormElement>('#vault-form')?.dataset.vaultScope !== scope)
        return;
      if (busy) event.preventDefault();
      else {
        dialog.innerHTML = '';
        pendingDownload = undefined;
        pendingDeletion = [];
        pendingDiscard?.(false);
        pendingDiscard = undefined;
      }
    });
    window.addEventListener('beforeunload', (event) => {
      if (isDirty() || busy) {
        event.preventDefault();
        event.returnValue = '';
      }
    });
    if (!local) {
      window.addEventListener('pagehide', () => {
        vault.lock();
        collapsedBranches.clear();
        pendingDeletion = [];
        dialog.innerHTML = '';
      });
      setInterval(() => {
        if (vault.unlocked && !vault.dirty && !busy && Date.now() - lastActivity > 10 * 60 * 1000)
          void lock();
      }, 30000);
    }
  }
  async function refreshReferences() {
    if (!local || busy) return;
    busy = true;
    const requestGeneration = ++generation;
    refresh();
    try {
      await refreshDeployment();
      const context = deploymentContext();
      if (!context || context.configurationVersion !== 8)
        throw new Error(
          'Reinicia el launcher y recarga la web para consultar las referencias de secretos.',
        );
      csrf = context.csrf;
      const response = await fetch('/api/configuration/secrets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': context.csrf },
        body: JSON.stringify({ destination: 'local', context: context.context }),
      });
      const metadata = await response.json();
      if (generation !== requestGeneration || context.context !== deploymentContext()?.context)
        return;
      if (!response.ok)
        throw new Error(metadata.error || 'No se pudieron consultar las referencias de secretos.');
      setReferences(metadata);
      await syncServerState();
      message = 'Referencias de configuración actualizadas.';
    } catch (cause) {
      if (generation === requestGeneration) message = errorText(cause);
    } finally {
      busy = false;
      refresh();
    }
  }
  async function loadConfigured(force = false) {
    if (!local || busy) return;
    if (force && isDirty() && !(await warnDiscard())) {
      await refreshReferences();
      return;
    }
    busy = true;
    message = '';
    const requestGeneration = ++generation;
    refresh();
    try {
      await refreshDeployment();
      const context = deploymentContext();
      if (!context?.environment || context.configurationVersion !== 8)
        throw new Error(
          'Reinicia el asistente y recarga la web para consultar el proveedor de secretos.',
        );
      csrf = context.csrf;
      loadedEnvironment = deploymentContext()?.environment || 'dev';
      const metadataResponse = await fetch('/api/configuration/secrets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': context.csrf },
        body: JSON.stringify({ destination: 'local', context: context.context }),
      });
      const metadata = await metadataResponse.json();
      const currentRequest = () =>
        requestGeneration === generation && context.context === deploymentContext()?.context;
      if (!currentRequest()) return;
      if (!metadataResponse.ok)
        throw new Error(metadata.error || 'No se pudo consultar el proveedor configurado.');
      setReferences(metadata);
      if (metadata.provider !== 'file' || !metadata.configured)
        throw new Error('El almacén unificado local no está disponible. Reinicia el asistente.');
      const next: ServerVaultState = force ? await vaultApi('reload', {}) : await vaultApi('state');
      if (!currentRequest()) return;
      if (loadedEnvironment !== (deploymentContext()?.environment || 'dev'))
        throw new Error('La rama ha cambiado. Vuelve a abrir los secretos.');
      applyServerState(next);
      lastActivity = Date.now();
    } catch (cause) {
      if (requestGeneration === generation) message = errorText(cause);
    } finally {
      busy = false;
      refresh();
    }
  }
  return {
    setupVault,
    vaultContext,
    renderVault,
    vaultClick,
    loadConfigured,
    loadFile,
    copyToUnified,
    source: () => ({
      unlocked: () => isUnlocked(),
      webAuthorized: () => isWebAuthorized(),
      dirty: () => isDirty(),
      expiresAt: () => serverState?.expiresAt || null,
      names: () => entryNames(),
      reveal: async (name: string) => {
        const result = await vaultApi('reveal', { name });
        return result.value;
      },
      put: async (
        name: string,
        value: string,
        options?: { previous?: string | null; overwrite?: boolean; persist?: boolean },
      ) => {
        const res = await vaultApi('entries', {
          action: 'put',
          name,
          value,
          ...(options?.previous ? { previous: options.previous } : {}),
          ...(options?.overwrite ? { overwrite: 'true' } : {}),
          ...(options?.persist ? { persist: 'true' } : {}),
        });
        applyServerState(res.state);
        refresh();
      },
      remove: async (names: string[], options?: { persist?: boolean }) => {
        const res = await vaultApi('entries', {
          action: 'remove',
          names,
          ...(options?.persist ? { persist: 'true' } : {}),
        });
        applyServerState(res.state);
        refresh();
      },
      save: async () => {
        await save(false);
        if (isDirty())
          throw new Error('No se pudo guardar el almacén unificado. Revisa el gestor de secretos.');
      },
      sync: () => syncServerState(),
      open: async () => {
        await loadConfigured();
        if (serverState?.exists && !serverState.unlocked && !message) unlockDialog();
      },
    }),
  };
}

const localVault = createVaultUI('local');
const documents = new Map<string, ReturnType<typeof createVaultUI>>([['unified', localVault]]);
let currentDocument = 'unified';
let documentNumber = 0;
let vaultOptions: Parameters<typeof setupVault>[0];
function selectedDocument() {
  return documents.get(currentDocument)!;
}
function additionalDocument() {
  const id = 'file-' + ++documentNumber;
  const manager = createVaultUI('general', id);
  documents.set(id, manager);
  manager.setupVault({
    ...vaultOptions,
    active: () => vaultOptions.active() && currentDocument === id,
  });
  currentDocument = id;
  return manager;
}
async function openAdditionalFile(file: File) {
  const manager = additionalDocument();
  await manager.loadFile(file);
}
export function setupVault(options: Parameters<typeof localVault.setupVault>[0]) {
  vaultOptions = options;
  localVault.setupVault({
    ...options,
    active: () => options.active() && currentDocument === 'unified',
  });
  setUnifiedSource(localVault.source());
}
export const vaultContext = () => selectedDocument().vaultContext();
export const renderVaultSidebar = () =>
  `<aside class="sidebar"><div class="sidebar-heading">FICHEROS DE SECRETOS</div><div class="vault-sidebar">${[
    ...documents,
  ]
    .map(([id, manager]) => {
      const context = manager.vaultContext();
      return `<button class="vault-entry ${id === currentDocument ? 'selected' : ''}" data-vault-document="${id}"><span>${id === 'unified' ? 'Almacén unificado · fuente del sistema' : vaultOptions.escape(context.filename)}</span><small>${context.unlocked ? 'Desbloqueado' : 'Bloqueado'}${context.dirty ? ' · cambios pendientes' : ''}</small></button>`;
    })
    .join(
      '',
    )}<button class="button quiet" data-vault-action="open-extra">Abrir fichero…</button><button class="button quiet" data-vault-action="new-extra">Nuevo fichero…</button><p>Los ficheros adicionales conservan su propia sesión. Solo el almacén unificado alimenta el sistema.</p></div></aside>`;
export const renderVault = () => selectedDocument().renderVault();
export const openUnifiedVault = () => unifiedSource().open();
export async function vaultClick(button: HTMLButtonElement) {
  const id = button.dataset.vaultDocument;
  if (id && documents.has(id)) {
    currentDocument = id;
    vaultOptions.redraw();
    return true;
  }
  const action = button.dataset.vaultAction;
  if (action === 'open-extra') {
    document.querySelector<HTMLInputElement>('#vault-file')?.click();
    return true;
  }
  if (action === 'new-extra') {
    const manager = additionalDocument();
    vaultOptions.redraw();
    await manager.vaultClick({ dataset: { vaultAction: 'new' } } as unknown as HTMLButtonElement);
    return true;
  }
  if (action === 'copy-selected' || action === 'copy-all') {
    await selectedDocument().copyToUnified(action === 'copy-all');
    return true;
  }
  const current = currentDocument;
  const handled = await selectedDocument().vaultClick(button);
  if (action === 'close' && current !== 'unified' && selectedDocument().vaultContext().closed) {
    documents.delete(current);
    currentDocument = 'unified';
    vaultOptions.redraw();
  }
  return handled;
}

export const hasUnsavedRuntimeSecrets = () =>
  [...documents.values()].some((v) => v.vaultContext().dirty || v.vaultContext().busy);
