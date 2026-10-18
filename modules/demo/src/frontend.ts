import type { ProductFrontendContext } from '@web-template-project/extension-api/frontend';
import { ApiError } from '@web-template-project/extension-api/frontend';
import { LitElement, unsafeCSS, html } from 'lit';
import {
  helloSchema,
  healthSchema,
  type Health,
  type Hello,
  type SessionInfo,
} from '@web-template-project/contracts';
import markup from './app.html?raw';
import styles from './app.css?raw';
import { externalTemplate } from './external-template.js';
const view = externalTemplate(markup);
type ResourceState = 'pending' | 'loading' | 'ready' | 'error' | 'conflict';
class TemplateApp extends LitElement {
  context!: ProductFrontendContext;
  static styles = unsafeCSS(styles);
  static properties = {
    hello: { state: true },
    health: { state: true },
    healthChecking: { state: true },
    healthUnavailable: { state: true },
    session: { state: true },
    note: { state: true },
    file: { state: true },
    noteState: { state: true },
    noteConflict: { state: true },
    fileState: { state: true },
    notice: { state: true },
    proof: { state: true },
    busy: { state: true },
    echoState: { state: true },
    echoMessage: { state: true },
    echoResponse: { state: true },
    echoPending: { state: true },
  };
  // Lit owns these accessors. Emitted class fields would shadow its setters.
  declare private hello?: Hello;
  declare private health?: Health;
  declare private healthChecking: boolean;
  declare private healthUnavailable: boolean;
  declare private session: SessionInfo;
  declare private note: string;
  declare private file: string;
  declare private noteState: ResourceState;
  declare private noteConflict?: { text: string; revision: number };
  declare private fileState: ResourceState;
  declare private notice: string;
  declare private proof: string;
  declare private busy: boolean;
  declare private echoState: 'disconnected' | 'connecting' | 'connected';
  declare private echoMessage: string;
  declare private echoResponse: string;
  declare private echoPending: boolean;
  private echoSocket?: WebSocket;
  private echoTimer?: ReturnType<typeof setTimeout>;
  private unsubscribe?: () => void;
  private revision = 0;
  private get capabilities() {
    return this.context.capabilities ?? { database: true, files: true, auth: true };
  }
  constructor() {
    super();
    this.healthChecking = true;
    this.healthUnavailable = false;
    this.session = { authenticated: false };
    this.note = '';
    this.file = '';
    this.noteState = 'pending';
    this.fileState = 'pending';
    this.notice = 'Conectando con el backend…';
    this.proof = '';
    this.busy = false;
    this.echoState = 'disconnected';
    this.echoMessage = '';
    this.echoResponse = '';
    this.echoPending = false;
  }
  private get api() {
    return this.context.client.apiBase.replace(/\/$/, '') + '/';
  }
  connectedCallback() {
    super.connectedCallback();
    this.unsubscribe = this.context.client.subscribe(() => {
      if (!this.context.client.state.authenticated) this.clearSession();
    });
    void this.load();
  }
  disconnectedCallback() {
    this.unsubscribe?.();
    this.stopEcho();
    super.disconnectedCallback();
  }
  private stopEcho() {
    const socket = this.echoSocket;
    this.echoSocket = undefined;
    clearTimeout(this.echoTimer);
    socket?.close();
    this.echoState = 'disconnected';
    this.echoPending = false;
  }
  private connectEcho() {
    if (
      !this.isConnected ||
      !this.session.authenticated ||
      !this.hello ||
      this.hello.destination === 'aws' ||
      !this.capabilities.auth
    )
      return;
    this.stopEcho();
    this.echoResponse = '';
    this.echoState = 'connecting';
    const url = new URL(this.api + 'product/echo/ws', globalThis.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    try {
      const socket = new WebSocket(url);
      this.echoSocket = socket;
      this.echoTimer = setTimeout(() => this.stopEcho(), 10000);
      socket.onopen = () => {
        if (this.echoSocket !== socket) return;
        clearTimeout(this.echoTimer);
        this.echoState = 'connected';
      };
      socket.onmessage = (event) => {
        if (
          this.echoSocket !== socket ||
          !this.session.authenticated ||
          !this.echoPending ||
          typeof event.data !== 'string'
        )
          return;
        clearTimeout(this.echoTimer);
        this.echoResponse = event.data;
        this.echoPending = false;
      };
      socket.onclose = socket.onerror = () => {
        if (this.echoSocket === socket) this.stopEcho();
      };
    } catch {
      this.stopEcho();
    }
  }
  private sendEcho(event: Event) {
    event.preventDefault();
    if (
      this.echoSocket?.readyState !== WebSocket.OPEN ||
      !this.session.authenticated ||
      this.echoPending ||
      !this.echoMessage.trim() ||
      this.echoMessage.length > 1000
    )
      return;
    try {
      this.echoSocket.send(this.echoMessage);
      this.echoPending = true;
      this.echoTimer = setTimeout(() => this.stopEcho(), 10000);
    } catch {
      this.stopEcho();
    }
  }
  private async request(path: string, method = 'GET', body?: unknown): Promise<any> {
    try {
      return await this.context.client.request(path, { method, body });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        this.clearSession();
        throw new ApiError(401, 'La sesión ha caducado. Inicia sesión de nuevo.');
      }
      throw error;
    }
  }
  private clearSession() {
    this.stopEcho();
    this.echoMessage = '';
    this.echoResponse = '';
    this.session = { authenticated: false };
    this.note = '';
    this.file = '';
    this.revision = 0;
    this.noteState = 'pending';
    this.fileState = 'pending';
    this.noteConflict = undefined;
    this.proof = '';
  }
  private async load() {
    await Promise.all([this.loadHealth(), this.loadApplication()]);
  }
  private async loadHealth() {
    this.healthChecking = true;
    try {
      const response = await fetch(this.api + 'health', {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      const health = healthSchema.parse(await response.json());
      if (response.status !== (health.ok ? 200 : 503)) throw new Error('Estado HTTP incoherente');
      this.health = health;
      this.healthUnavailable = false;
    } catch {
      this.health = undefined;
      this.healthUnavailable = true;
    } finally {
      this.healthChecking = false;
    }
  }
  private async loadApplication() {
    try {
      this.hello = helloSchema.parse(await this.request('hello'));
      this.session = this.context.client.state;
      this.connectEcho();
      if (this.session.authenticated) {
        const session = this.session;
        const loaded = await Promise.all([
          ...(this.capabilities.database ? [this.loadDemo('note')] : []),
          ...(this.capabilities.files ? [this.loadDemo('file')] : []),
        ]);
        if (this.session !== session) return;
        if (loaded.some((ready) => !ready)) {
          this.notice = 'Hay datos sin cargar. Reintenta su lectura antes de modificarlos.';
          return;
        }
      }
      this.notice = 'Comunicación lista.';
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        this.clearSession();
        this.notice = 'La sesión ha caducado. Inicia sesión de nuevo.';
        return;
      }
      this.notice = `No se pudo completar la operación: ${error instanceof Error ? error.message : 'Error'}`;
    }
  }
  private async loadDemo(resource: 'note' | 'file') {
    if (!(resource === 'note' ? this.capabilities.database : this.capabilities.files)) return true;
    const state = resource === 'note' ? 'noteState' : 'fileState';
    const session = this.session;
    if (this.busy || !session.authenticated || this[state] === 'loading') return false;
    this[state] = 'loading';
    try {
      const value = await this.request(`product/${resource}`);
      if (this.session !== session) return false;
      if (
        typeof value.text !== 'string' ||
        (resource === 'note' && (!Number.isSafeInteger(value.revision) || value.revision < 0))
      )
        throw new Error('Respuesta inválida');
      if (resource === 'note') {
        this.note = value.text;
        this.revision = value.revision;
      } else this.file = value.text;
      this[state] = 'ready';
      if (
        (!this.capabilities.database || this.noteState === 'ready') &&
        (!this.capabilities.files || this.fileState === 'ready')
      )
        this.notice = 'Comunicación lista.';
      return true;
    } catch (error) {
      if (this.session === session) this[state] = 'error';
      else if (error instanceof ApiError && error.status === 401) this.notice = error.message;
      return false;
    }
  }
  private async demoAction(resource: 'note' | 'file', fn: () => Promise<void>) {
    if (
      !this.session.authenticated ||
      (resource === 'note' ? this.noteState : this.fileState) !== 'ready'
    )
      return;
    await this.action(fn);
  }
  private async action(fn: () => Promise<void>) {
    if (this.busy || !this.session.authenticated) return;
    this.busy = true;
    try {
      await fn();
      this.notice = 'Operación completada.';
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        this.clearSession();
        this.notice = 'La sesión ha caducado. Inicia sesión de nuevo.';
        return;
      }
      this.notice = `No se pudo completar la operación: ${error instanceof Error ? error.message : 'Error'}`;
    } finally {
      this.busy = false;
    }
  }
  private async reloadNoteConflict() {
    if (this.noteState !== 'conflict') return;
    await this.action(async () => {
      const value = await this.request('product/note');
      if (
        typeof value.text !== 'string' ||
        !Number.isSafeInteger(value.revision) ||
        value.revision < 0
      )
        throw new Error('Respuesta inválida');
      this.noteConflict = { text: value.text, revision: value.revision };
    });
  }
  private resolveNoteConflict(useRemote: boolean) {
    if (this.busy || !this.session.authenticated || !this.noteConflict) return;
    if (useRemote) this.note = this.noteConflict.text;
    this.revision = this.noteConflict.revision;
    this.noteConflict = undefined;
    this.noteState = 'ready';
    this.notice = useRemote
      ? 'Versión actual cargada.'
      : 'Tu texto se conserva. Revisa la edición y pulsa Guardar dato para publicarla.';
  }
  render() {
    return view({
      project: this.hello?.project ?? this.context.project,
      authHidden: !this.capabilities.auth,
      noteHidden: !this.capabilities.database,
      fileHidden: !this.capabilities.files,
      status: this.hello ? 'Backend conectado' : 'Conectando',
      hello: this.hello?.message ?? 'Esperando respuesta…',
      deployment: this.hello
        ? `${this.hello.environment} · ${this.hello.destination} · revisión ${this.hello.revision}`
        : '',
      healthFailed: this.healthUnavailable || this.health?.ok === false,
      healthSummary: this.healthChecking
        ? 'Comprobando recursos…'
        : this.healthUnavailable
          ? 'No se pudo comprobar el estado de los recursos.'
          : this.health?.ok
            ? 'Todos los recursos están disponibles.'
            : 'Hay recursos con errores.',
      healthItems: this.health
        ? Object.entries(this.health.resources).map(
            ([resource, status]) => html`
              <li>
                <span
                  >${({ secrets: 'Secretos', files: 'Ficheros', database: 'Base de datos', auth: 'Identidad' } as Record<string, string>)[resource]}</span
                >
                <strong class=${status === 'ERROR' ? 'resource-error' : 'resource-ok'}
                  >${status === 'DISABLED' ? 'Desactivado' : status}</strong
                >
              </li>
            `,
          )
        : [],
      healthChecking: this.healthChecking,
      refreshHealth: () => void this.loadHealth(),
      docs: this.api + 'docs',
      schema: this.api + 'openapi.json',
      identity: this.session.identity
        ? `${this.session.identity.name ?? this.session.identity.subject} · ${this.session.identity.issuer}`
        : 'Sin sesión. Configura Google o Cognito para probar las operaciones privadas.',
      login: this.api + 'auth/login',
      authenticated: this.session.authenticated,
      anonymous: !this.session.authenticated,
      busy: this.busy,
      echoMessage: this.echoMessage,
      echoResponse: this.echoResponse,
      echoStatus:
        this.hello?.destination === 'aws'
          ? 'Esta prueba requiere el servidor Node de Local o Dinahosting.'
          : this.echoState === 'connecting'
            ? 'Conectando…'
            : this.echoState === 'connected'
              ? this.echoPending
                ? 'Esperando respuesta…'
                : 'Conectado'
              : 'Desconectado. Puedes volver a conectar.',
      echoDisabled: this.echoState !== 'connected' || !this.session.authenticated,
      echoSendDisabled:
        this.echoState !== 'connected' ||
        this.echoPending ||
        !this.echoMessage.trim() ||
        this.echoMessage.length > 1000,
      echoRetryHidden:
        this.echoState !== 'disconnected' || !this.hello || this.hello.destination === 'aws',
      echoInput: (event: Event) => {
        this.echoMessage = (event.target as HTMLInputElement).value;
      },
      sendEcho: (event: Event) => this.sendEcho(event),
      reconnectEcho: () => this.connectEcho(),
      noteDisabled: this.busy || this.noteState !== 'ready',
      fileDisabled: this.busy || this.fileState !== 'ready',
      noteStatus:
        this.noteState === 'conflict'
          ? 'La nota cambió en otra pestaña. Tu texto se conserva; consulta la versión actual antes de decidir.'
          : this.noteState === 'ready'
            ? ''
            : this.noteState === 'error'
              ? 'No se pudo cargar la nota. Reintenta antes de editarla.'
              : 'Cargando nota…',
      fileStatus:
        this.fileState === 'ready'
          ? ''
          : this.fileState === 'error'
            ? 'No se pudo cargar el fichero. Reintenta antes de editarlo.'
            : 'Cargando fichero…',
      noteRetryHidden: this.noteState !== 'error',
      fileRetryHidden: this.fileState !== 'error',
      retryNote: () => void this.loadDemo('note'),
      noteConflictHidden: this.noteState !== 'conflict',
      noteRemoteHidden: !this.noteConflict,
      noteRemote: this.noteConflict?.text ?? '',
      reloadNoteConflict: () => void this.reloadNoteConflict(),
      useRemoteNote: () => this.resolveNoteConflict(true),
      keepNoteDraft: () => this.resolveNoteConflict(false),
      retryFile: () => void this.loadDemo('file'),
      note: this.note,
      file: this.file,
      notice: this.notice,
      proof: this.proof,
      noteInput: (e: Event) => {
        this.note = (e.target as HTMLTextAreaElement).value;
      },
      fileInput: (e: Event) => {
        this.file = (e.target as HTMLTextAreaElement).value;
      },
      saveNote: () =>
        void this.demoAction('note', async () => {
          try {
            const result = await this.request('product/note', 'PUT', {
              text: this.note,
              expectedRevision: this.revision,
            });
            this.revision = result.revision;
          } catch (error) {
            if (error instanceof ApiError && error.status === 409) {
              this.noteState = 'conflict';
              this.noteConflict = undefined;
            }
            throw error;
          }
        }),
      saveFile: () =>
        void this.demoAction('file', async () => {
          await this.request('product/file', 'PUT', { text: this.file });
        }),
      deleteFile: () =>
        void this.demoAction('file', async () => {
          await this.request('product/file', 'DELETE');
          this.file = '';
        }),
      proveSecret: () =>
        void this.action(async () => {
          const r = await this.request('product/secret', 'POST');
          this.proof = `Prueba: ${r.proof}`;
        }),
      logout: () =>
        void this.action(async () => {
          await this.context.client.logout();
          this.clearSession();
        }),
    });
  }
}
customElements.define('product-demo', TemplateApp);
export function mountProduct(context: ProductFrontendContext) {
  const element = document.createElement('product-demo') as TemplateApp;
  element.context = context;
  return element;
}
