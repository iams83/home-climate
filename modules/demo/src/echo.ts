import { WebSocket, WebSocketServer } from 'ws';
import type { ProductTransport } from '@web-template-project/extension-api/backend';
import { ProductHttpError } from '@web-template-project/extension-api/backend';

/** Session-only echo; no shared history or persisted messages. */
export function createDemoEcho() {
  const server = new WebSocketServer({
    noServer: true,
    maxPayload: 4096,
    perMessageDeflate: false,
  });
  const transport: ProductTransport = {
    path: '/echo',
    apiKeyScopes: ['demo:echo'],
    authorize(identity) {
      if (identity.machine || (!identity.principal && !identity.application))
        throw new ProductHttpError(403, 'AUTH_REQUIRED');
    },
    fetch: () => Response.json({ error: { code: 'WEBSOCKET_REQUIRED' } }, { status: 426 }),
    upgrade(request, socket, head, identity) {
      server.handleUpgrade(request, socket, head, (client) => {
        client.on('error', () => client.terminate());
        // Bound pending authorization even when a client sends several frames together.
        let pending = false;
        client.on('message', (data, binary) => {
          if (binary || pending) {
            client.close(1008, 'Send one text message at a time');
            return;
          }
          pending = true;
          client.pause();
          void (async () => {
            try {
              await identity.revalidate!();
              if (client.readyState === WebSocket.OPEN) client.send(data.toString());
            } catch {
              client.close(1008, 'Session expired');
            } finally {
              pending = false;
              client.resume();
            }
          })();
        });
      });
    },
  };
  return {
    transport,
    close: () => {
      for (const client of server.clients) client.terminate();
      server.close();
    },
  };
}
