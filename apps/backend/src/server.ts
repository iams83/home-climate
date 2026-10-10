import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { loadConfig } from '@web-template-project/config';
import { createApp } from './app.js';
declare global {
  var PhusionPassenger: { configure(options: { autoInstall: boolean }): void } | undefined;
}
export async function startServer() {
  const config = loadConfig();
  const application = createApp(config);
  globalThis.PhusionPassenger?.configure({ autoInstall: false });
  const server = createServer(getRequestListener(application.app.fetch));
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  server.once('close', () => {
    void application.close();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    if (globalThis.PhusionPassenger) server.listen('passenger', resolve);
    else server.listen(config.runtime.port, config.runtime.host, resolve);
  });
  console.log(
    `Aplicación ${config.project.name} (${config.environment}/${config.destination}) iniciada`,
  );
  return server;
}
