import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { loadConfig } from '@web-template-project/config';
import { createApplication } from './application.js';
import { FileSecrets, AwsSecrets, resolveRuntimeConfiguration } from './secrets.js';
import { createServices } from './runtime.js';
import { createAuthFailureReporter } from './auth-diagnostics.js';
import { createHealthFailureReporter } from './health-diagnostics.js';
import { createLanBridge } from './lan-bridge.js';
declare global {
  var PhusionPassenger: { configure(options: { autoInstall: boolean }): void } | undefined;
}
async function startupStage<T>(code: string, action: () => T | Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException)?.code === 'DESTINATION_DISABLED') throw cause;
    const occupied =
      code === 'LISTEN_FAILED' && (cause as NodeJS.ErrnoException)?.code === 'EADDRINUSE';
    throw Object.assign(new Error('Fallo de arranque', { cause }), {
      code: occupied ? 'EADDRINUSE' : code,
    });
  }
}
export async function startServer(
  options: { loadRuntimeKey?: () => Promise<{ keyEnv: string; password: string }> } = {},
) {
  let config = await startupStage('CONFIG_INVALID', () => loadConfig());
  const runtimeKey = await options.loadRuntimeKey?.();
  const source = config.services.secrets;
  if (runtimeKey && (source.provider !== 'file' || source.keyEnv !== runtimeKey.keyEnv))
    throw Object.assign(new Error('La clave no corresponde al proveedor configurado'), {
      code: 'STARTUP_KEY_INVALID',
    });
  const keyEnvironment = runtimeKey ? { [runtimeKey.keyEnv]: runtimeKey.password } : process.env;
  const secrets =
    source.provider === 'file'
      ? new FileSecrets(source.file, source.keyEnv, keyEnvironment)
      : new AwsSecrets(source.secretId);
  config = await startupStage(
    source.provider === 'file' && !keyEnvironment[source.keyEnv]
      ? 'SECRET_KEY_MISSING'
      : 'RUNTIME_SECRETS_INVALID',
    () => resolveRuntimeConfiguration(config, secrets),
  );
  const application = await startupStage('APPLICATION_INITIALIZATION_FAILED', () =>
    createApplication({
      config,
      services: createServices(config, { secrets }),
      appOptions: {
        reportAuthFailure: createAuthFailureReporter(
          config.deployment.destination === 'dinahosting' ? config.app.homeDir : undefined,
        ),
        reportHealthFailure: createHealthFailureReporter(
          config.deployment.destination === 'dinahosting' ? config.app.homeDir : undefined,
        ),
      },
    }),
  );
  const server = createServer(getRequestListener(application.app.fetch));
  let bridge: Awaited<ReturnType<typeof createLanBridge>> | undefined;
  try {
    await startupStage('LISTEN_FAILED', () =>
      globalThis.PhusionPassenger?.configure({ autoInstall: false }),
    );
    application.attachTransports(server);
    server.requestTimeout = 30000;
    server.headersTimeout = 15000;
    server.once('close', () => {
      void application.close().catch(() => console.error('APPLICATION_CLOSE_FAILED'));
    });
    await startupStage(
      'LISTEN_FAILED',
      () =>
        new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          if (globalThis.PhusionPassenger) server.listen('passenger', resolve);
          else server.listen(config.runtime.port, config.runtime.host, resolve);
        }),
    );
    let lanUrl: string | undefined;
    if (config.runtime.lanHost) {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('LAN_BRIDGE_ADDRESS_INVALID');
      bridge = await startupStage('LAN_BRIDGE_FAILED', () =>
        createLanBridge({
          host: config.runtime.lanHost!,
          port: config.runtime.port,
          targetHost: address.address,
          targetPort: address.port,
        }),
      );
      const url = new URL(config.app.publicUrl);
      url.hostname = config.runtime.lanHost;
      lanUrl = url.href.replace(/\/$/, '');
      const closeHttp = server.close.bind(server);
      const relay = bridge;
      server.close = (callback) => {
        void Promise.all([
          relay.close(),
          new Promise<void>((resolve, reject) =>
            closeHttp((error) => (error ? reject(error) : resolve())),
          ),
        ]).then(
          () => callback?.(),
          (error: Error) => callback?.(error),
        );
        return server;
      };
      console.log(`Acceso LAN disponible en ${lanUrl}`);
    }
    console.log(
      `Aplicación ${config.project.name} (${config.deployment.environment}/${config.deployment.destination}) iniciada`,
    );
    return Object.assign(server, { lanUrl });
  } catch (error) {
    await bridge?.close().catch(() => {});
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await application.close().catch(() => {});
    throw error;
  }
}
