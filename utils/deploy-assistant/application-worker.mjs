// Own the runtime directly so stopping it never targets somebody else's npm process.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

try {
  const root = process.argv[2];
  let url;
  if (process.argv[3] === '--force') {
    // Preparation can be bypassed; the runtime still has to be a local Node server.
    const { loadConfig } = await import(
      pathToFileURL(resolve(root, 'packages/config/dist/index.js')).href
    );
    const config = loadConfig({ rootDir: root, destination: 'local' });
    const publicUrl = new URL(config.app.publicUrl);
    if (
      config.runtime.mode !== 'node' ||
      !['localhost', '127.0.0.1', '::1'].includes(config.runtime.host) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(publicUrl.hostname) ||
      publicUrl.protocol !== 'http:' ||
      Number(publicUrl.port || 80) !== config.runtime.port
    )
      throw new Error('Invalid local runtime');
    url = config.app.publicUrl;
  }
  const { startServer } = await import(
    pathToFileURL(resolve(root, 'apps/backend/dist/server.js')).href
  );
  const server = await startServer();
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('message', (message) => {
    if (message === 'stop') stop();
  });
  process.on('disconnect', stop);
  process.send?.({ ready: true, lanUrl: server.lanUrl, ...(url ? { url } : {}) });
} catch (error) {
  process.send?.({
    failed: true,
    occupied: error?.code === 'EADDRINUSE',
    lanFailed: error?.code === 'LAN_BRIDGE_FAILED',
  });
  process.exitCode = 1;
  process.disconnect?.();
}
