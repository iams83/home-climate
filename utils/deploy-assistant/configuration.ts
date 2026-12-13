import {
  deploymentContext,
  deploymentProfile,
  updateDeploymentProfile,
  refreshDeployment,
} from './deployment.js';
import { unifiedSecret } from './secret-source.js';
import { resolvePreviewSecrets, stringify } from './configuration-preview.js';

type Destination = 'local' | 'dinahosting' | 'aws';
type Source = {
  id: string;
  label: string;
  path: string;
  optional: boolean;
  selected: boolean;
  exists: boolean;
  available: boolean;
  location: string;
  content: string;
  version: string;
  error?: string;
};
type Result = {
  valid: boolean;
  partial?: boolean;
  yaml: string;
  sourceYaml?: string;
  sourceOrigins?: Record<string, string>;
  origins: Record<string, string>;
  errors: string[];
  tentative?: boolean;
  tentativeCatalog?: string;
  value?: unknown;
  saveValid?: boolean;
  secretSource?: { provider?: string; file?: string };
};
type Editor = {
  destination: Destination;
  environment: string;
  branch: string;
  reference: string;
  files: Source[];
  drafts: Record<string, string>;
  selected: string;
  result: Result;
  loading: boolean;
  saving: boolean;
  validating: boolean;
  error: string;
  notice: string;
  generation: number;
  includeMount: boolean;
  resolution: 'source' | 'variables' | 'secrets';
  probe: '' | 'mysql' | 'sftp';
  probeResult: { mysql: string; sftp: string };
};
const editors = new Map<string, Editor>();
let redraw = () => {},
  escape = (value: string) => value,
  started = false;
const key = (destination: Destination) =>
  destination + '.' + (deploymentContext()?.environment || 'dev');
const dirty = (editor: Editor) => Object.keys(editor.drafts).length > 0;
const current = (destination: Destination) => editors.get(key(destination));
export const hasUnsavedConfiguration = () =>
  [...editors.values()].some((editor) => dirty(editor) || editor.saving);
export function invalidateConfiguration() {
  for (const editor of editors.values()) {
    editor.generation++;
    editor.validating = false;
    if (dirty(editor))
      editor.error = 'Cambió el contexto. Conserva el borrador y recarga antes de guardar.';
    else {
      editor.reference = '';
      editor.error = '';
      editor.branch = deploymentContext()?.branch || '';
    }
  }
}
async function api(editor: Editor, action: string, body: Record<string, string> = {}) {
  const context = deploymentContext();
  if (context?.configurationVersion !== 7)
    throw new Error(
      'El servidor del launcher sigue usando una versión anterior. Reinícialo y recarga la web para cargar las capas de los tres destinos.',
    );
  if (editor.environment !== context?.environment || editor.branch !== context.branch)
    throw new Error('La rama cambió. Descarga el borrador y recarga.');
  const response = await fetch('/api/configuration/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': context.csrf },
    body: JSON.stringify({
      destination: editor.destination,
      context: context.context,
      environment: editor.environment,
      reference: editor.reference,
      ...body,
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'No se pudo completar la operación.');
  return result;
}
function make(destination: Destination): Editor {
  return {
    destination,
    environment: deploymentContext()?.environment || 'dev',
    branch: deploymentContext()?.branch || '',
    reference: '',
    files: [],
    drafts: {},
    selected: 'base',
    result: { valid: false, yaml: '', origins: {}, errors: [] },
    loading: false,
    saving: false,
    validating: false,
    error: '',
    notice: '',
    generation: 0,
    includeMount: true,
    resolution: 'variables',
    probe: '',
    probeResult: { mysql: '', sftp: '' },
  };
}
async function load(editor: Editor) {
  if (editor.loading) return;
  editor.loading = true;
  editor.error = '';
  try {
    await refreshDeployment();
    editor.branch = deploymentContext()?.branch || '';
    editor.environment = deploymentContext()?.environment || 'dev';
    // Refresh can reapply profiles and invalidate the editor. Track the load afterwards.
    const generation = ++editor.generation;
    const result = await api(editor, 'load');
    if (!Array.isArray(result.files) || !result.reference)
      throw new Error(
        'La respuesta de configuración está incompleta. Reinicia el launcher y recarga la web.',
      );
    if (generation !== editor.generation) return;
    editor.files = result.files;
    editor.reference = result.reference;
    editor.result = result;
    editor.drafts = {};
    await validate(editor);
  } catch (cause) {
    editor.error = (cause as Error).message;
  } finally {
    editor.loading = false;
    redraw();
  }
}
function resultHTML(editor: Editor) {
  const secrets =
    editor.resolution === 'secrets' && editor.result.value !== undefined
      ? resolvePreviewSecrets(editor.result.value, unifiedSecret)
      : null;
  const errors = [...editor.result.errors, ...(secrets?.errors || [])];
  const valid = editor.result.valid && !secrets?.errors.length;
  const yaml =
    editor.resolution === 'source'
      ? editor.result.sourceYaml || ''
      : secrets
        ? stringify(secrets.value)
        : editor.result.yaml;
  const fieldOrigins =
    editor.resolution === 'source' ? editor.result.sourceOrigins || {} : editor.result.origins;
  return `<div class="panel-heading"><span>Resultado efectivo · solo lectura</span><span class="badge ${valid && !editor.result.partial && !editor.validating ? 'accent' : ''}">${editor.validating ? 'VALIDANDO…' : valid ? (editor.result.partial ? 'VISTA PARCIAL' : editor.result.tentative ? 'VÁLIDO · TENTATIVO' : 'VÁLIDO') : 'POR CORREGIR'}</span></div><fieldset class="result-options"><legend>Opciones de la vista previa</legend><label><input type="checkbox" data-preview-option="includeMount" ${editor.includeMount ? 'checked' : ''} ${editor.loading || editor.saving ? 'disabled' : ''} /> Incluir montaje</label><label>Resolución <select data-preview-option="resolution" ${editor.loading || editor.saving ? 'disabled' : ''}><option value="source" ${editor.resolution === 'source' ? 'selected' : ''}>Fuente</option><option value="variables" ${editor.resolution === 'variables' ? 'selected' : ''}>Resolver variables</option><option value="secrets" ${editor.resolution === 'secrets' ? 'selected' : ''}>Resolver secretos</option></select></label></fieldset>${secrets ? `<p class="notice" role="status">${secrets.resolved ? `${secrets.resolved} referencias resueltas. Los valores se muestran en esta vista previa.` : 'No se han resuelto referencias a secretos.'}</p>` : ''}${editor.result.tentative ? '<p class="notice">Sin catálogo AWS seleccionado: los identificadores de recursos son tentativos, solo para esta vista previa. No se guardan ni acreditan recursos existentes.</p>' : ''}${errors.map((error) => `<p class="notice production" role="alert">${escape(error)}</p>`).join('')}<textarea class="yaml-editor yaml-result" aria-label="Resultado efectivo YAML" readonly spellcheck="false">${escape(yaml)}</textarea>${editor.result.tentativeCatalog ? `<details><summary>Catálogo tentativo utilizado · solo lectura</summary><pre>${escape(editor.result.tentativeCatalog)}</pre></details>` : ''}<details class="yaml-origins"><summary>Origen de los campos</summary><table class="history-table"><thead><tr><th>Campo</th><th>Capa que prevalece</th></tr></thead><tbody>${Object.entries(
    fieldOrigins,
  )
    .map(
      ([field, id]) =>
        `<tr><td><code>${escape(field)}</code></td><td>${escape(id === 'runtime' ? 'Calculado por el launcher' : id === 'derived' ? 'Calculado desde app.publicUrl' : editor.files.find((file) => file.id === id)?.label || id)}</td></tr>`,
    )
    .join('')}</tbody></table></details>`;
}
function connectionTools(editor: Editor, disabled: boolean) {
  const config = editor.result.value as any;
  const database = config?.services?.database;
  const infrastructure = config?.infrastructure;
  const sftpUrl =
    infrastructure?.provider === 'sftp_copy' && typeof infrastructure.sftp?.url === 'string'
      ? infrastructure.sftp.url
      : '';
  const sftp = editor.destination === 'dinahosting';
  const fingerprint = infrastructure?.sftp?.fingerprint;
  const fingerprintSecret =
    typeof fingerprint === 'string'
      ? /^\$\{secret\.([^}]+)\}$/.exec(fingerprint)?.[1]
      : undefined;
  let sftpHost = sftpUrl ? 'host configurado' : 'host desde infrastructure.sftp.url';
  if (sftpUrl) {
    try {
      sftpHost = new URL(sftpUrl).hostname || sftpHost;
    } catch {
      // The server reports invalid SFTP configuration without echoing its contents.
    }
  }
  if (database?.provider !== 'mysql' && !sftp) return '';
  const busy = disabled || editor.probe !== '';
  return `<section class="panel connection-tools"><div class="panel-heading"><span>Pruebas de conexión</span><span>Sin guardar cambios</span></div>${database?.provider === 'mysql' ? `<div class="detail-actions"><span>MySQL · ${/\$\{secret\./.test(database.database) ? 'base configurada' : escape(database.database)}</span><button class="button quiet" data-configuration-probe="mysql" ${busy || editor.validating || !editor.reference ? 'disabled' : ''}>${editor.probe === 'mysql' ? 'Probando MySQL…' : 'Probar conexión MySQL'}</button></div><p class="workflow-note" data-configuration-probe-result="mysql" role="status">${escape(editor.probeResult.mysql || 'Resuelve la referencia de conexión y la base desde el almacén unificado antes de probar.')}</p>` : ''}${sftp ? `<div class="detail-actions"><span>SFTP · ${escape(sftpHost)}</span><button class="button quiet" data-configuration-probe="sftp" ${busy || editor.validating || !editor.reference ? 'disabled' : ''}>${editor.probe === 'sftp' ? 'Consultando huella…' : 'Probar SFTP y obtener huella'}</button></div><p class="workflow-note" data-configuration-probe-result="sftp" role="status">${escape(editor.probeResult.sftp || 'Consulta la huella SSH del host configurado. No se envían credenciales SFTP.')}</p><p class="workflow-note">Contrasta la huella con tu proveedor. Guarda el valor en <code>infrastructure.sftp.fingerprint</code>${fingerprintSecret ? ` (entrada de Secretos <code>${escape(fingerprintSecret)}</code>)` : ''} y aplica el acceso desde Proceso.</p>` : ''}</section>`;
}
function paintResult(editor: Editor) {
  const panel = document.querySelector('[data-runtime-result]');
  const option = (document.activeElement as HTMLElement | null)?.dataset?.previewOption;
  if (panel) panel.innerHTML = resultHTML(editor);
  const probes = document.querySelector('[data-connection-tools]');
  if (probes) probes.innerHTML = connectionTools(editor, editor.loading || editor.saving);
  if (option)
    panel
      ?.querySelector<HTMLInputElement>(`[data-preview-option="${option}"]`)
      ?.focus({ preventScroll: true });
  const save = document.querySelector<HTMLButtonElement>('[data-configuration-action="save"]');
  if (save)
    save.disabled =
      editor.saving || editor.validating || !editor.result.saveValid || !dirty(editor);
  const badge = document.querySelector('[data-runtime-dirty]');
  if (badge) badge.textContent = dirty(editor) ? 'Borrador sin guardar' : 'Guardado';
}
async function validate(editor: Editor) {
  if (!editor.reference) {
    // A context refresh invalidates clean editors without necessarily rendering them again.
    // Reload their selection before sending a preview; never discard a draft to recover it.
    if (!dirty(editor)) await load(editor);
    return;
  }
  const generation = ++editor.generation;
  editor.validating = true;
  paintResult(editor);
  try {
    // Send all loaded remote layers as drafts: live validation never opens a new SFTP connection.
    const drafts = Object.fromEntries(
      editor.files
        .filter((file) => file.selected && file.available)
        .map((file) => [file.id, editor.drafts[file.id] ?? (file.exists ? file.content : '{}\n')]),
    );
    const result = await api(editor, 'preview', {
      drafts: JSON.stringify(drafts),
      includeMount: String(editor.includeMount),
    });
    if (generation === editor.generation) editor.result = result;
  } catch (cause) {
    if (generation === editor.generation)
      editor.result = { valid: false, yaml: '', origins: {}, errors: [(cause as Error).message] };
  } finally {
    if (generation === editor.generation) {
      editor.validating = false;
      paintResult(editor);
    }
  }
}
export function renderRuntimeConfiguration(destination: Destination, disabled = false) {
  let editor = current(destination);
  if (!editor) {
    editor = make(destination);
    editors.set(key(destination), editor);
  }
  const values = deploymentProfile(destination),
    file = editor.files.find((file) => file.id === editor.selected);
  return `<section class="runtime-configuration" data-runtime-editor="${destination}"><div class="process-toolbar"><h2 class="section-title">Configuración del runtime</h2><span class="badge">${escape(editor.environment)} · ${escape(editor.branch)}</span></div><p class="workflow-note">La aplicación carga estas capas en este orden. El resultado incluye los borradores; el selector permite ver la fuente o resolver sus referencias. Guardar aplica todos los borradores, con reemplazo por fichero y detección de conflictos. Validar no comprueba conexiones ni reinicia servicios.</p><form data-runtime-references="${destination}" autocomplete="off"><div class="form-grid"><div class="form-field"><label for="runtime-private">YAML privado ${destination === 'dinahosting' ? 'del hosting (SFTP)' : 'local'}</label><input id="runtime-private" name="config.privatefile" value="${escape(values['config.privatefile'] || '')}" placeholder="${destination === 'dinahosting' ? '/ruta/privada/private.yaml' : escape((deploymentContext()?.root || '') + (destination === 'local' ? '/.local/local/private.yaml' : `/.local/${editor.environment}/aws/private.yaml`))}" /></div>${destination === 'aws' ? `<div class="form-field"><label for="runtime-catalog">Catálogo de recursos AWS</label><input id="runtime-catalog" name="config.resourcesfile" value="${escape(values['config.resourcesfile'] || '')}" placeholder="Sin catálogo" /></div>` : ''}</div><button class="button quiet" type="submit" ${disabled ? 'disabled' : ''}>Aplicar selección de ficheros</button><p class="vault-form-error" role="status"></p></form>${editor.error ? `<div class="notice production" role="alert">${escape(editor.error)}</div>` : ''}${editor.notice ? `<p class="notice" role="status">${escape(editor.notice)}</p>` : ''}<div data-connection-tools>${connectionTools(editor, disabled)}</div><div class="yaml-file-list" aria-label="Capas de configuración">${editor.files.length ? editor.files.map((source, index) => `<button class="yaml-file ${source.id === editor!.selected ? 'active' : ''}" data-configuration-file="${escape(source.id)}"><span class="yaml-order">${index + 1}</span><span><strong>${escape(source.label)}</strong><code>${escape(source.path || 'Sin seleccionar')}</code></span><span class="badge">${source.location === 'sftp' ? 'SFTP' : 'LOCAL'} · ${!source.selected ? 'SIN SELECCIONAR' : !source.available ? 'NO DISPONIBLE' : source.exists ? 'EXISTE' : source.optional ? 'OPCIONAL AUSENTE' : 'FALTA'}</span></button>`).join('') : '<p class="notice">' + (editor.loading ? 'Leyendo las capas…' : 'Carga las capas para editar y validar.') + '</p>'}</div><div class="detail-actions"><button class="button quiet" data-configuration-action="reload" ${editor.loading || editor.saving ? 'disabled' : ''}>Recargar capas</button><button class="button quiet" data-configuration-action="download" ${!file ? 'disabled' : ''}>Descargar borrador</button><span data-runtime-dirty>${dirty(editor) ? 'Borrador sin guardar' : 'Guardado'}</span></div><div class="yaml-panels"><section class="panel"><div class="panel-heading"><span>${escape(file?.label || 'Editor YAML')} · ${file?.location === 'sftp' ? 'hosting' : 'checkout'}</span><span>Lectura / escritura</span></div>${file ? `<code class="yaml-path">${escape(file.path || 'Selecciona la ruta del YAML privado arriba')}</code>${file.error ? `<p class="notice">${escape(file.error)}</p>` : ''}<textarea class="yaml-editor" data-configuration-content aria-label="Contenido YAML ${escape(file.label)}" spellcheck="false" ${disabled || !file.selected || !file.available ? 'readonly' : ''}>${escape(editor.drafts[file.id] ?? (file.exists ? file.content : '{}\n'))}</textarea><div class="detail-actions"><button class="button primary" data-configuration-action="save" ${disabled || editor.saving || editor.validating || !editor.result.saveValid || !dirty(editor) ? 'disabled' : ''}>Guardar borradores</button></div>` : '<div class="empty-state">Selecciona una capa.</div>'}</section><section class="panel" data-runtime-result>${resultHTML(editor)}</section></div><p class="workflow-note">${destination === 'dinahosting' ? 'Después de guardar, ejecuta Instalación o Actualización desde Proceso para generar y publicar el runtime y configurar Passenger.' : destination === 'aws' ? 'Estas capas se editan en el checkout. Selecciona un catálogo local real para resolver los recursos existentes. Los valores tentativos solo sirven para revisar la mezcla; guardar YAML no publica cambios en AWS.' : 'Después de guardar, ejecuta Instalación o Actualización desde Proceso para generar el runtime, reconstruir y validar antes de encender el servidor.'}</p></section>`;
}
export function mountConfiguration() {
  const destination = document.querySelector<HTMLElement>('[data-runtime-editor]')?.dataset
    .runtimeEditor as Destination | undefined;
  if (!destination) return;
  const editor = current(destination)!;
  if (!editor.reference && !editor.loading && !editor.error && !dirty(editor)) void load(editor);
}
export async function configurationClick(button: HTMLButtonElement) {
  const region = document.querySelector<HTMLElement>('[data-runtime-editor]'),
    destination = region?.dataset.runtimeEditor as Destination | undefined;
  if (
    !destination ||
    (!button.dataset.configurationAction &&
      !button.dataset.configurationFile &&
      !button.dataset.configurationProbe)
  )
    return false;
  const editor = current(destination)!;
  if (editor.saving || editor.loading) return true;
  if (editor.probe) return true;
  if (button.dataset.configurationFile) {
    editor.selected = button.dataset.configurationFile;
    redraw();
    return true;
  }
  const action = button.dataset.configurationAction;
  try {
    if (button.dataset.configurationProbe) {
      const probe = button.dataset.configurationProbe;
      if (probe !== 'mysql' && probe !== 'sftp') return true;
      editor.probe = probe;
      editor.probeResult[probe] = '';
      redraw();
      try {
        const context = deploymentContext();
        if (!context) throw new Error('No hay un contexto de despliegue activo.');
        let body: Record<string, string> = { destination, context: context.context };
        if (probe === 'mysql') {
          const database = (editor.result.value as any)?.services?.database;
          if (database?.provider !== 'mysql')
            throw new Error('La configuración efectiva no usa MySQL.');
          const connection = resolvePreviewSecrets(database.connectionSecret, unifiedSecret);
          const name = resolvePreviewSecrets(database.database, unifiedSecret);
          const errors = [...connection.errors, ...name.errors];
          if (errors.length) throw new Error(errors.join(' '));
          if (typeof name.value !== 'string' || !name.value || /\$\{secret\./.test(name.value))
            throw new Error('La referencia de la base MySQL no se resolvió a un nombre válido.');
          body = {
            ...body,
            database: name.value,
            databaseSource: database.database,
            connectionUri: String(connection.value),
          };
        }
        const response = await fetch(`/api/configuration/probe-${probe}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': context.csrf },
          body: JSON.stringify(body),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'No se pudo completar la comprobación.');
        editor.probeResult[probe] =
          probe === 'mysql' ? 'Conexión MySQL correcta (SELECT 1).' : result.fingerprint;
      } catch (cause) {
        editor.probeResult[probe] = (cause as Error).message;
      } finally {
        editor.probe = '';
        redraw();
      }
      return true;
    }
    if (action === 'reload') {
      if (
        dirty(editor) &&
        !confirm('Hay borradores sin guardar. ¿Quieres descartarlos y recargar las capas?')
      )
        return true;
      editor.drafts = {};
      editor.branch = deploymentContext()?.branch || '';
      editor.environment = deploymentContext()?.environment || 'dev';
      await load(editor);
    } else if (action === 'download') {
      const file = editor.files.find((file) => file.id === editor.selected)!;
      const blob = new Blob([editor.drafts[file.id] ?? file.content], { type: 'text/yaml' }),
        url = URL.createObjectURL(blob),
        link = document.createElement('a');
      link.href = url;
      link.download = file.path.split(/[\\/]/).pop() || 'borrador.yaml';
      link.click();
      URL.revokeObjectURL(url);
    } else if (action === 'save') {
      editor.saving = true;
      const result = await api(editor, 'save', {
        drafts: JSON.stringify(editor.drafts),
        versions: JSON.stringify(
          Object.fromEntries(editor.files.map((file) => [file.id, file.version])),
        ),
      });
      for (const saved of result.saved) {
        Object.assign(
          editor.files.find((file) => file.id === saved.id)!,
          saved,
        );
        delete editor.drafts[saved.id];
      }
      if (result.error)
        throw new Error(
          'Guardado parcial: ' + result.error + ' Los borradores pendientes se conservan.',
        );
      await refreshDeployment();
      editor.notice =
        'Fichero guardado. Repite el proceso desde la comprobación inicial; reinicia el runtime para aplicar cambios.';
      if (!dirty(editor)) await load(editor);
      else await validate(editor);
    }
  } catch (cause) {
    editor.error = (cause as Error).message;
  } finally {
    editor.saving = false;
    redraw();
  }
  return true;
}
export function setupConfiguration(options: {
  redraw: () => void;
  escape: (value: string) => string;
}) {
  ({ redraw, escape } = options);
  if (started) return;
  started = true;
  let timer: ReturnType<typeof setTimeout>;
  document.addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement;
    const option = input.dataset?.previewOption;
    if (option !== 'includeMount' && option !== 'resolution') return;
    const destination = document.querySelector<HTMLElement>('[data-runtime-editor]')?.dataset
      .runtimeEditor as Destination | undefined;
    if (!destination) return;
    const editor = current(destination)!;
    if (editor.loading || editor.saving) return;
    if (option === 'includeMount') {
      editor.includeMount = input.checked;
      clearTimeout(timer);
      void validate(editor);
    } else if (['source', 'variables', 'secrets'].includes(input.value)) {
      editor.resolution = input.value as Editor['resolution'];
      paintResult(editor);
    }
  });
  document.addEventListener('input', (event) => {
    const area = event.target as HTMLTextAreaElement;
    if (!area.matches('[data-configuration-content]')) return;
    const destination = document.querySelector<HTMLElement>('[data-runtime-editor]')!.dataset
        .runtimeEditor as Destination,
      editor = current(destination)!,
      file = editor.files.find((file) => file.id === editor.selected)!;
    if (file.exists && area.value === file.content) delete editor.drafts[file.id];
    else editor.drafts[file.id] = area.value;
    editor.error = '';
    editor.validating = true;
    editor.generation++;
    paintResult(editor);
    clearTimeout(timer);
    timer = setTimeout(() => void validate(editor), 350);
  });
  document.addEventListener('submit', async (event) => {
    const form = event.target as HTMLFormElement;
    if (!form.dataset.runtimeReferences) return;
    event.preventDefault();
    const destination = form.dataset.runtimeReferences as Destination,
      editor = current(destination)!;
    try {
      if (hasUnsavedConfiguration())
        throw new Error('Guarda o descarga los borradores antes de cambiar las rutas.');
      await updateDeploymentProfile(
        destination,
        Object.fromEntries(new FormData(form)) as Record<string, string>,
      );
      editor.reference = '';
      editor.error = '';
      await load(editor);
    } catch (cause) {
      form.querySelector('.vault-form-error')!.textContent = (cause as Error).message;
    }
  });
  window.addEventListener('beforeunload', (event) => {
    if (hasUnsavedConfiguration()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
}
