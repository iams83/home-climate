import { defineConfig } from 'vite';
import {
  loadConfig,
  loadBuildConfig,
  loadRevision,
  loadProductMetadata,
} from '@web-template-project/config';
import { fileURLToPath } from 'node:url';
export default defineConfig(({ command }) => {
  const rootDir = fileURLToPath(new URL('../../', import.meta.url));
  const config = loadBuildConfig({ rootDir });
  const runtime = command === 'serve' ? loadConfig({ rootDir }) : undefined;
  const revision = process.env.APP_REVISION?.trim() || loadRevision(config.rootDir);
  const basePath = runtime?.app.basePath ?? config.app.basePath;
  const base = basePath === '/' ? '' : basePath;
  const escape = (value: string) =>
    value.replace(
      /[&<>"']/g,
      (character) =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
    );
  return {
    envDir: false,
    publicDir: loadProductMetadata(rootDir)
      ? fileURLToPath(new URL('../../product/frontend/public', import.meta.url))
      : false,
    base: base ? `${base}/` : './',
    plugins: [
      {
        name: 'product-entry',
        resolveId(id: string) {
          if (id === 'virtual:product-frontend') return '\0product-frontend';
        },
        load(id: string) {
          if (id === '\0product-frontend')
            return loadProductMetadata(rootDir)
              ? 'export {mountProduct} from ' +
                  JSON.stringify(
                    fileURLToPath(
                      new URL('../../product/frontend/src/index.ts', import.meta.url),
                    ).replaceAll('\\', '/'),
                  ) +
                  ';'
              : "export { mountProduct } from '@web-template-project/demo/frontend';";
        },
      },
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
    server: runtime
      ? {
          host: '127.0.0.1',
          port: 5173,
          proxy: {
            [runtime.app.apiBase]: {
              target: `http://${runtime.runtime.host}:${runtime.runtime.port}`,
              changeOrigin: false,
              ws: true,
              configure(proxy) {
                proxy.on('proxyReq', (request, incoming) => {
                  if (
                    ['http://localhost:5173', 'http://127.0.0.1:5173'].includes(
                      incoming.headers.origin ?? '',
                    )
                  )
                    request.setHeader('Origin', runtime.app.origin);
                });
                proxy.on('proxyReqWs', (request, incoming) => {
                  if (
                    ['http://localhost:5173', 'http://127.0.0.1:5173'].includes(
                      incoming.headers.origin ?? '',
                    )
                  )
                    request.setHeader('Origin', runtime.app.origin);
                });
              },
            },
          },
        }
      : undefined,
    build: { sourcemap: false },
  };
});
