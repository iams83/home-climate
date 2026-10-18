import { loadConfig, type Config } from '@web-template-project/config';
import type { ProductBackend } from '@web-template-project/extension-api/backend';
import { createApp } from './app.js';
import { createServices, type Services } from './runtime.js';
import { FileSecrets, AwsSecrets, resolveRuntimeConfiguration } from './secrets.js';
import { prepareProduct } from './product.js';
export async function createApplication(
  options: {
    config?: Config;
    runtimeKey?: { keyEnv: string; password: string };
    services?: Services;
    product?: ProductBackend;
    appOptions?: Parameters<typeof createApp>[1];
  } = {},
) {
  let config = options.config ?? loadConfig();
  const source = config.services.secrets;
  if (
    options.runtimeKey &&
    (source.provider !== 'file' || source.keyEnv !== options.runtimeKey.keyEnv)
  )
    throw Object.assign(new Error('La clave no corresponde al proveedor configurado'), {
      code: 'STARTUP_KEY_INVALID',
    });
  const secrets =
    options.services?.secrets ??
    (source.provider === 'file'
      ? new FileSecrets(
          source.file,
          source.keyEnv,
          options.runtimeKey
            ? { [options.runtimeKey.keyEnv]: options.runtimeKey.password }
            : process.env,
        )
      : new AwsSecrets(source.secretId));
  if (!options.services) config = await resolveRuntimeConfiguration(config, secrets);
  const services = options.services ?? createServices(config, { secrets });
  let product: Awaited<ReturnType<typeof prepareProduct>> | undefined;
  try {
    product = await prepareProduct(config, services, options.product);
    const app = createApp(config, {
      ...options.appOptions,
      services,
      routes: product.routes,
      transports: product.transports,
    });
    let closing: Promise<void> | undefined;
    return {
      ...app,
      config,
      close: () =>
        (closing ??= (async () => {
          try {
            app.closeTransports();
            await product!.close();
          } finally {
            await services.repository.close();
          }
        })()),
    };
  } catch (error) {
    await product?.close().catch(() => {});
    await services.repository.close().catch(() => {});
    throw error;
  }
}
