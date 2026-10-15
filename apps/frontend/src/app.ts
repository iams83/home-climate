import { LitElement, unsafeCSS, html } from 'lit';
import {
  helloSchema,
  healthSchema,
  type Health,
  sessionSchema,
  type Hello,
  type SessionInfo,
} from '@web-template-project/contracts';
import markup from './app.html?raw';
import styles from './app.css?raw';
import { externalTemplate } from './external-template.js';
const view = externalTemplate(markup);
class TemplateApp extends LitElement {
  static styles = unsafeCSS(styles);
  static properties = {
    hello: { state: true },
    health: { state: true },
    healthChecking: { state: true },
    healthUnavailable: { state: true },
    session: { state: true },
    note: { state: true },
    file: { state: true },
    notice: { state: true },
    proof: { state: true },
    busy: { state: true },
  };
  private hello?: Hello;
  private health?: Health;
  private healthChecking = true;
  private healthUnavailable = false;
  private session: SessionInfo = { authenticated: false };
  private note = '';
  private file = '';
  private notice = 'Conectando con el backend…';
  private proof = '';
  private busy = false;
  private revision = 0;
  // El JS compilado está bajo <base>/assets/. Funciona en raíz y subcarpeta.
  private api = new URL(/* @vite-ignore */ '../api/', import.meta.url).pathname;
  connectedCallback() {
    super.connectedCallback();
    void this.load();
  }
  private async request(path: string, method = 'GET', body?: unknown) {
    const response = await fetch(this.api + path, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(method !== 'GET' ? { 'X-CSRF-Token': this.session.csrfToken ?? '' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error?.code ?? `HTTP ${response.status}`);
    return value;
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
      this.session = sessionSchema.parse(await this.request('auth/session'));
      if (this.session.authenticated) {
        const [note, file] = await Promise.all([
          this.request('demo/note'),
          this.request('demo/file'),
        ]);
        this.note = note.text;
        this.revision = note.revision;
        this.file = file.text;
      }
      this.notice = 'Comunicación lista.';
    } catch (error) {
      this.notice = `No se pudo completar la operación: ${error instanceof Error ? error.message : 'Error'}`;
    }
  }
  private async action(fn: () => Promise<void>) {
    this.busy = true;
    try {
      await fn();
      this.notice = 'Operación completada.';
    } catch (error) {
      this.notice = `No se pudo completar la operación: ${error instanceof Error ? error.message : 'Error'}`;
    } finally {
      this.busy = false;
    }
  }
  render() {
    return view({
      project: this.hello?.project ?? 'web-template-project',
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
                  >${status}</strong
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
        void this.action(async () => {
          const result = await this.request('demo/note', 'PUT', {
            text: this.note,
            expectedRevision: this.revision,
          });
          this.revision = result.revision;
        }),
      saveFile: () =>
        void this.action(async () => {
          await this.request('demo/file', 'PUT', { text: this.file });
        }),
      deleteFile: () =>
        void this.action(async () => {
          await this.request('demo/file', 'DELETE');
          this.file = '';
        }),
      proveSecret: () =>
        void this.action(async () => {
          const r = await this.request('demo/secret', 'POST');
          this.proof = `Prueba: ${r.proof}`;
        }),
      logout: () =>
        void this.action(async () => {
          await this.request('auth/logout', 'POST');
          this.session = { authenticated: false };
          this.note = '';
          this.file = '';
          this.proof = '';
        }),
    });
  }
}
customElements.define('template-app', TemplateApp);
