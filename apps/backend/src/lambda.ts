import { handle } from 'hono/aws-lambda';
import { loadConfig } from '@web-template-project/config';
import { createApp } from './app.js';
import { AwsSecrets, FileSecrets, resolveRuntimeConfiguration } from './secrets.js';
let delegate: ReturnType<typeof handle> | undefined;
let starting: Promise<ReturnType<typeof handle>> | undefined;
export const handler: ReturnType<typeof handle> = async (event, context) => {
  starting ??= (async () => {
    const config = loadConfig();
    const source = config.services.secrets;
    const resolved = await resolveRuntimeConfiguration(
      config,
      source.provider === 'file'
        ? new FileSecrets(source.file, source.keyEnv)
        : new AwsSecrets(source.secretId),
    );
    return handle(createApp(resolved, { serveFrontend: false }).app);
  })().catch((error) => {
    starting = undefined;
    throw error;
  });
  delegate ??= await starting;
  return delegate(event, context);
};
