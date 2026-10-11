import { defineConfig } from 'vite';
import { loadConfig, loadRevision } from '@web-template-project/config';
import { fileURLToPath } from 'node:url';
const config = loadConfig({ rootDir: fileURLToPath(new URL('../../', import.meta.url)) });
const revision = process.env.APP_REVISION?.trim() || loadRevision(config.rootDir);
const base = config.app.basePath === '/' ? '' : config.app.basePath;
const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
  );
export default defineConfig({
  base: base ? `${base}/` : './',
  plugins: [
    {
      name: 'public-build-identity',
      transformIndexHtml: {
        order: 'post',
        handler: (html) =>
          html.replace(
            /<head\b[^>]*>/i,
            (head) =>
              `${head}\n<base href="${escape(`${base}/`)}">\n` +
              Object.entries({
                project: config.project.name,
                environment: config.environment,
                revision,
              })
                .map(([name, value]) => `<meta name="app-${name}" content="${escape(value)}">`)
                .join('\n'),
          ),
      },
    },
  ],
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
