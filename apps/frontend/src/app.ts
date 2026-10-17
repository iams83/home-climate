import './browser-runtime.js';
import { PlatformClient } from '@web-template-project/extension-api/frontend';
import { mountProduct } from 'virtual:product-frontend';
class ApplicationHost extends HTMLElement {
  private unsubscribe?: () => void;
  disconnectedCallback() {
    this.unsubscribe?.();
  }
  async connectedCallback() {
    const apiBase = new URL(/* @vite-ignore */ '../api', import.meta.url).pathname;
    try {
      const response = await fetch(apiBase + '/config', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('CONFIG_UNAVAILABLE');
      const configuration = await response.json();
      if (typeof configuration.product?.title === 'string')
        document.title = configuration.product.title;
      if (!this.isConnected) return;
      const client = new PlatformClient(apiBase);
      const mount = () =>
        this.isConnected &&
        this.replaceChildren(
          mountProduct({
            client,
            publicConfiguration: configuration.product ?? {},
            project: configuration.project,
            basePath: configuration.basePath,
            capabilities: configuration.capabilities,
          }),
        );
      await client.refreshSession().catch(() => {});
      if (!this.isConnected) return;
      this.unsubscribe = client.subscribe(mount);
      mount();
    } catch {
      this.textContent = 'No se pudo iniciar la aplicación.';
    }
  }
}
customElements.define('application-host', ApplicationHost);
