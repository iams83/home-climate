import { handle } from 'hono/aws-lambda';
import { createApplication } from './application.js';
let starting: Promise<ReturnType<typeof handle>> | undefined;
export const handler: ReturnType<typeof handle> = async (event, context) => {
  starting ??= createApplication({ appOptions: { serveFrontend: false } })
    .then((application) => handle(application.app))
    .catch((error) => {
      starting = undefined;
      throw error;
    });
  return (await starting)(event, context);
};
