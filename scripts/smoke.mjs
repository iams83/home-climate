import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function attributes(tag) {
  return Object.fromEntries(
    [...tag.matchAll(/([\w-]+)\s*=\s*["']([^"']*)["']/g)].map(([, name, value]) => [
      name.toLowerCase(),
      value.replace(
        /&(amp|lt|gt|quot|#39);/g,
        (_, entity) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[entity],
      ),
    ]),
  );
}

export function assertFrontendIdentity(html, expected) {
  const metadata = new Map(
    [...html.matchAll(/<meta\b[^>]*>/gi)].map(([tag]) => {
      const attrs = attributes(tag);
      return [attrs.name, attrs.content];
    }),
  );
  for (const key of ['project', 'environment', 'revision'])
    if (!expected[key] || metadata.get(`app-${key}`) !== expected[key])
      throw new Error(`Identidad frontend inesperada: ${key}`);
}

export function frontendAssets(html, pageUrl) {
  const baseTag = html.match(/<base\b[^>]*>/i)?.[0];
  const assetBase = new URL(baseTag ? attributes(baseTag).href : pageUrl.href, pageUrl);
  const assets = [
    ...[...html.matchAll(/<script\b[^>]*>/gi)]
      .map(([tag]) => attributes(tag).src)
      .filter(Boolean)
      .map((src) => [src, 'javascript']),
    ...[...html.matchAll(/<link\b[^>]*>/gi)]
      .map(([tag]) => attributes(tag))
      .filter((attrs) => attrs.rel === 'stylesheet' && attrs.href)
      .map((attrs) => [attrs.href, 'text/css']),
  ];
  if (!assets.some(([, type]) => type === 'javascript')) throw new Error('Frontend sin script');
  return assets.map(([path, type]) => {
    const url = new URL(path, assetBase);
    if (url.origin !== pageUrl.origin) throw new Error('Asset fuera del origen de la web');
    return { url, type };
  });
}

export async function smoke(origin, expected = {}, fetcher = fetch) {
  const base = origin.replace(/\/$/, '');
  const request = async (url, status) => {
    const response = await fetcher(url, { signal: AbortSignal.timeout(15000) });
    if (response.status !== status) throw new Error(`Smoke falló: ${url} HTTP ${response.status}`);
    return response;
  };
  const json = async (path, status = 200) => {
    const response = await request(base + path, status);
    if (!response.headers.get('content-type')?.includes('application/json'))
      throw new Error(`Respuesta no JSON: ${path}`);
    return response.json();
  };
  const hello = await json('/api/hello');
  for (const key of ['project', 'environment', 'revision']) {
    if (typeof hello[key] !== 'string' || !hello[key]) throw new Error(`Hello inválido: ${key}`);
    if (expected[key] !== undefined && hello[key] !== expected[key])
      throw new Error(`Identidad backend inesperada: ${key}`);
  }
  const health = await json('/api/health');
  if (health.ok !== true || health.revision !== hello.revision)
    throw new Error('Health no corresponde a la revisión del backend');
  for (const resource of ['secrets', 'files', 'database', 'auth'])
    if (
      !(resource === 'secrets' ? ['OK'] : ['OK', 'DISABLED']).includes(health.resources?.[resource])
    )
      throw new Error(`Recurso no disponible en health: ${resource}`);
  await json('/api/auth/session');
  await json('/api/unknown', 404);

  const page = await request(base + '/', 200);
  if (!page.headers.get('content-type')?.includes('text/html')) throw new Error('Frontend no HTML');
  const html = await page.text();
  assertFrontendIdentity(html, hello);
  for (const { url, type } of frontendAssets(html, new URL(base + '/'))) {
    const response = await request(url.href, 200);
    if (!response.headers.get('content-type')?.includes(type) || !(await response.text()).trim())
      throw new Error(`Asset inválido: ${url.pathname}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [origin, project, environment, revision, ...extra] = process.argv.slice(2);
  if (
    !origin ||
    extra.length ||
    ([project, environment, revision].some(Boolean) &&
      ![project, environment, revision].every(Boolean))
  )
    throw new Error('Uso: npm run smoke -- URL [proyecto entorno revisión]');
  await smoke(origin, project ? { project, environment, revision } : {});
  console.log(
    'Smoke público completado: identidad/revisión coherentes, recursos comprobados y assets disponibles. Login y escrituras requieren la comprobación autenticada del navegador.',
  );
}
