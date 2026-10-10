import { defineConfig } from 'vite';
import { loadConfig } from '@web-template-project/config';
import { fileURLToPath } from 'node:url';
const config = loadConfig({ rootDir: fileURLToPath(new URL('../../', import.meta.url)) });
const base = config.app.basePath === '/' ? '' : config.app.basePath;
export default defineConfig({
  base: base ? `${base}/` : './',
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      [config.apiBase]: {
        target: `http://${config.runtime.host}:${config.runtime.port}`,
        changeOrigin: false,
        configure(proxy) {
          proxy.on('proxyReq', (request, incoming) => {
            if (
              ['http://localhost:5173', 'http://127.0.0.1:5173'].includes(
                incoming.headers.origin ?? '',
              )
            )
              request.setHeader('Origin', config.origin);
          });
        },
      },
    },
  },
  build: { sourcemap: false },
});
