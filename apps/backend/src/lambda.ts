import { handle } from 'hono/aws-lambda';
import { createApplication } from './application.js';
import type { ApiGatewayWebSocketEvent } from './product-transports.js';

let appPromise: ReturnType<typeof createApplication> | undefined;
let httpHandler: ReturnType<typeof handle> | undefined;

export const handler = async (event: any, context: any) => {
  appPromise ??= createApplication({ appOptions: { serveFrontend: false } }).catch((error) => {
    appPromise = undefined;
    throw error;
  });
  const application = await appPromise;

  if (event?.requestContext?.connectionId) {
    return application.dispatchWebSocket(event as ApiGatewayWebSocketEvent);
  }

  httpHandler ??= handle(application.app);
  return httpHandler(event, context);
};
