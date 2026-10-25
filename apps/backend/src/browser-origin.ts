import type { Config } from '@web-template-project/config';

/** Exact allowlist shared by session writes and browser WebSocket handshakes. */
export function isAllowedBrowserOrigin(config: Config, origin: string | null | undefined) {
  if (typeof origin !== 'string') return false;
  if (origin === config.app.origin || config.app.additionalOrigins.includes(origin)) return true;
  if (config.deployment.destination === 'local' && config.runtime.lanHost) {
    const lan = new URL(config.app.publicUrl);
    lan.hostname = config.runtime.lanHost;
    return origin === lan.origin;
  }
  return false;
}
