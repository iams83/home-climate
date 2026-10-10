import { handle } from 'hono/aws-lambda';
import { loadConfig } from '@web-template-project/config';
import { createApp } from './app.js';
let delegate: ReturnType<typeof handle> | undefined;
export const handler: ReturnType<typeof handle> = async (event, context) => {
  delegate ??= handle(createApp(loadConfig(), { serveFrontend: false }).app);
  return delegate(event, context);
};
