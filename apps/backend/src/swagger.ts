import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Config } from '@web-template-project/config';

const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

export function swaggerHtml(config: Config): string {
  const docs = escape(`${config.app.apiBase}/docs`);
  const home = escape(config.app.basePath === '/' ? '/' : `${config.app.basePath}/`);
  return `<!doctype html>
<html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${config.project.name} · Swagger UI</title><link rel="stylesheet" href="${docs}/swagger-ui.css"></head>
<body><nav><a href="${home}">Volver a la web</a> · <a href="${escape(config.app.apiBase)}/auth/login">Iniciar sesión</a></nav>
<div id="swagger-ui"></div><script src="${docs}/swagger-ui-bundle.js"></script><script src="${docs}/swagger-initializer.js"></script></body></html>`;
}

export function swaggerInitializer(config: Config): string {
  return `window.addEventListener('DOMContentLoaded', () => {
  const api = ${JSON.stringify(config.app.apiBase)};
  window.ui = SwaggerUIBundle({
    url: api + '/openapi.json',
    dom_id: '#swagger-ui',
    deepLinking: true,
    validatorUrl: null,
    withCredentials: true,
    persistAuthorization: false,
    requestInterceptor: async (request) => {
      const target = new URL(request.url, window.location.href);
      if (target.origin !== window.location.origin || !target.pathname.startsWith(api + '/'))
        throw new Error('Swagger solo ejecuta solicitudes a la API de esta web.');
      request.credentials = 'same-origin';
      const apiKey = Object.keys(request.headers || {}).some((name) => name.toLowerCase() === 'x-api-key');
      if (!apiKey && !['GET', 'HEAD', 'OPTIONS'].includes((request.method || 'GET').toUpperCase())) {
        const response = await fetch(api + '/auth/session', { credentials: 'same-origin', cache: 'no-store' });
        if (!response.ok) throw new Error('No se pudo consultar la sesión.');
        const session = await response.json();
        if (!session.authenticated) throw new Error('Inicia sesión en la web antes de ejecutar esta operación.');
        request.headers = request.headers || {};
        request.headers['X-CSRF-Token'] = session.csrfToken;
      }
      return request;
    }
  });
});`;
}

export async function swaggerAsset(root: string, file: 'swagger-ui.css' | 'swagger-ui-bundle.js') {
  const directory = existsSync(resolve(root, 'swagger-ui'))
    ? resolve(root, 'swagger-ui')
    : resolve(root, '.generated/swagger-ui');
  return readFile(resolve(directory, file));
}
