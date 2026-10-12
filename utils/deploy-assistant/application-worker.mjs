// Own the runtime directly so stopping it never targets somebody else's npm process.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

try {
  const root = process.argv[2];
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
  process.send?.({ ready: true });
} catch {
  process.send?.({ failed: true });
  process.exitCode = 1;
  process.disconnect?.();
}
