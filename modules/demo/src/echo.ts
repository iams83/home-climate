import type { ProductTransport } from '@web-template-project/extension-api/backend';
import { ProductHttpError } from '@web-template-project/extension-api/backend';

/** Session-only echo; no shared history or persisted messages. */
export function createDemoEcho() {
  const transport: ProductTransport = {
    path: '/echo',
    apiKeyScopes: ['demo:echo'],
    authorize(identity) {
      if (identity.machine || (!identity.principal && !identity.application))
        throw new ProductHttpError(403, 'AUTH_REQUIRED');
    },
    fetch: () => Response.json({ error: { code: 'WEBSOCKET_REQUIRED' } }, { status: 426 }),
    websocket: {
      async onMessage(connection, data, sender) {
        if (data.length > 4096) {
          await sender.close(connection.connectionId, 1009, 'Message too large');
          return;
        }
        await sender.send(connection.connectionId, data);
      },
    },
  };
  return {
    transport,
    close: () => {},
  };
}
