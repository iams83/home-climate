import { isAllowedBrowserOrigin } from './browser-origin.js';
import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { matchedRoutes } from 'hono/route';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import type { Context } from 'hono';
import {
  publicConfig,
  loadRevision,
  serviceCapabilities,
  productContentSecurityPolicy,
  type Config,
} from '@web-template-project/config';
import {
  helloSchema,
  healthSchema,
  identitySchema,
  sessionSchema,
  type Identity,
} from '@web-template-project/contracts';
import { createServices, type Services } from './runtime.js';
import { resolveSecret } from './secrets.js';
import { ConflictError, HttpError, type DocumentKey } from './ports.js';
import { OidcProvider, type IdentityProvider, type LoginTransaction } from './oidc.js';
import { AuthProviderError } from './auth-errors.js';
import type { FailureReporter } from './provider-diagnostics.js';
import { createHealthCheck } from './health.js';
import { registerDemo } from '@web-template-project/demo/backend';
import { createDemoEcho } from '@web-template-project/demo/echo';
import {
  isProductHttpError,
  DocumentRequestMismatchError,
  DocumentCommitUnknownError,
} from '@web-template-project/extension-api/backend';
import { mountExtensionRoutes, routeRegistry, type ExtensionRoute } from './extension-routes.js';
import { swaggerHtml, swaggerInitializer, swaggerAsset } from './swagger.js';
import type {
  ProductTransport,
  ApplicationPrincipal,
} from '@web-template-project/extension-api/backend';
import { productTransports } from './product-transports.js';
import { createApiKeyAuthenticator } from './api-keys.js';

type Session = { identity: Identity; csrfToken: string; authenticatedAt?: number };
type Variables = {
  session?: Session;
  sessionKey?: DocumentKey;
  application?: ApplicationPrincipal;
};
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const equal = (a: string, b: string) => {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const errorSchema = z.object({ error: z.object({ code: z.string() }) });
const json = <T extends z.ZodType>(schema: T) => ({ 'application/json': { schema } });
const errors = {
  400: { description: 'Solicitud inválida', content: json(errorSchema) },
  401: { description: 'Sesión requerida', content: json(errorSchema) },
  403: { description: 'Operación no autorizada', content: json(errorSchema) },
  409: { description: 'Conflicto de revisión', content: json(errorSchema) },
  503: { description: 'Proveedor no disponible o no configurado', content: json(errorSchema) },
};
function required(c: Context<{ Variables: Variables }>) {
  const s = c.get('session');
  if (!s) throw new HttpError(401, 'AUTH_REQUIRED');
  return s;
}
export function createApp(
  config: Config,
  options: {
    services?: Services;
    identityProvider?: IdentityProvider;
    serveFrontend?: boolean;
    frontendDir?: string;
    revision?: string;
    routes?: ExtensionRoute[];
    transports?: ProductTransport[];
    reportAuthFailure?: FailureReporter;
    reportHealthFailure?: FailureReporter;
  } = {},
) {
  const revision = options.revision ?? loadRevision(config.rootDir);
  const services = options.services ?? createServices(config);
  const provider =
    config.services.auth.provider === 'none'
      ? undefined
      : (options.identityProvider ?? new OidcProvider(config.services.auth, services.secrets));
  const checkHealth = createHealthCheck(
    config,
    services,
    provider,
    revision,
    options.reportHealthFailure,
  );
  const api = config.app.apiBase,
    base = config.app.basePath === '/' ? '' : config.app.basePath;
  const productCsp = productContentSecurityPolicy(config.rootDir);
  const scriptSources = ["'self'", ...(productCsp.scriptSrc ?? [])].join(' ');
  const frameSources = ["'self'", ...(productCsp.frameSrc ?? [])].join(' ');
  const cookieName = `wts_${config.project.name}_${config.deployment.environment}`,
    stateCookie = `wto_${config.project.name}_${config.deployment.environment}`;
  const cookieOptions = {
    httpOnly: true,
    secure: config.app.origin.startsWith('https://'),
    sameSite: 'Lax' as const,
    path: base || '/',
  };
  const callbackPath = `${api}/auth/callback`,
    redirectUri = config.app.origin + callbackPath;
  const app = new OpenAPIHono<{ Variables: Variables }>({
    defaultHook: (result) => {
      if (!result.success)
        return Response.json({ error: { code: 'INVALID_REQUEST' } }, { status: 400 });
    },
  });
  const routes = [...(options.routes ?? [])];
  const authenticateApiKey = createApiKeyAuthenticator(config, services.secrets);
  app.openAPIRegistry.registerComponent('securitySchemes', 'session', {
    type: 'apiKey',
    in: 'cookie',
    name: cookieName,
  });
  app.openAPIRegistry.registerComponent('securitySchemes', 'apiKey', {
    type: 'apiKey',
    in: 'header',
    name: 'X-API-Key',
  });
  if (config.demo.enabled)
    registerDemo(routeRegistry(`${api}/product`, routes), {
      documents: services.repository,
      files: services.files,
      signingSecret: () => resolveSecret(config.demo.signingSecret, services.secrets),
      project: config.project.name,
      environment: config.deployment.environment,
      capabilities: serviceCapabilities(config.services),
    });
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'same-origin');
    c.header(
      'Content-Security-Policy',
      `default-src 'self'; style-src 'self' 'unsafe-inline'; script-src ${scriptSources}; frame-src ${frameSources}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`,
    );
  });
  app.use(`${api}/*`, async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!matchedRoutes(c).some(({ path }) => path.startsWith(`${api}/`) && path !== `${api}/*`))
      return c.json({ error: { code: 'API_NOT_FOUND' } }, 404);
    await next();
  });
  app.use(`${api}/*`, async (c, next) => {
    const route = routes.find((candidate) => candidate.matches(c.req.path, c.req.method));
    return bodyLimit({
      maxSize: route?.spec.maxBodySize ?? 65536,
      onError: (context) => context.json({ error: { code: 'BODY_TOO_LARGE' } }, 413),
    })(c, next);
  });
  const demoEcho =
    config.demo.enabled && provider
      ? createDemoEcho()
      : undefined;
  const transportRuntime = productTransports(config, services, [
    ...(options.transports ?? []),
    ...(demoEcho ? [demoEcho.transport] : []),
  ]);
  const transportPrefixes = new Set<string>();
  const productPrefix = `${api}/product/`;
  for (const { prefix } of transportRuntime.entries) {
    if (transportPrefixes.has(prefix)) throw new Error('PRODUCT_TRANSPORT_INVALID');
    transportPrefixes.add(prefix);
    const segment = prefix.slice(productPrefix.length);
    if (
      routes.some(({ path }) => {
        const [first] = path.slice(productPrefix.length).split('/');
        return first === segment || first?.startsWith('{');
      })
    )
      throw new Error('PRODUCT_TRANSPORT_ROUTE_CONFLICT');
    const handle = async (c: Context) => transportRuntime.fetch(c.req.raw);
    app.all(prefix, handle);
    app.all(prefix + '/*', handle);
  }
  app.use(`${api}/*`, async (c, next) => {
    const route = routes.find((route) => route.matches(c.req.path, c.req.method));
    if (c.req.header('X-API-Key') !== undefined) {
      if (c.req.header('Authorization') !== undefined)
        throw new HttpError(400, 'AMBIGUOUS_CREDENTIALS');
      if (!route || !['apiKey', 'sessionOrApiKey'].includes(route.spec.access))
        throw new HttpError(403, 'API_KEY_NOT_ALLOWED');
      c.set('application', await authenticateApiKey(c.req.raw, route.spec.apiKeyScopes ?? []));
      await next();
      return;
    }
    if (route?.spec.access === 'apiKey') throw new HttpError(401, 'API_KEY_REQUIRED');
    if (route?.spec.access === 'public') {
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.req.method)) {
        const origin = c.req.header('Origin');
        if (origin !== undefined && !isAllowedBrowserOrigin(config, origin))
          throw new HttpError(403, 'ORIGIN_REJECTED');
      }
      await next();
      return;
    }
    const usesSession =
      [`${api}/auth/session`, callbackPath, `${api}/auth/logout`].includes(c.req.path) ||
      route?.spec.access === 'session' ||
      route?.spec.access === 'sessionOrApiKey';
    const id = getCookie(c, cookieName);
    if (provider && usesSession && id && /^[a-zA-Z0-9_-]{43}$/.test(id)) {
      const key = { partition: 'session', sort: hash(id) };
      const found = await services.repository.get<Session>(key);
      if (found && found.expiresAt && found.expiresAt > Date.now() / 1000) {
        const identity = identitySchema.safeParse(found.value.identity);
        if (identity.success && typeof found.value.csrfToken === 'string') {
          c.set('session', found.value);
          c.set('sessionKey', key);
        }
      }
    }
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.req.method)) {
      const session = required(c);
      if (
        !isAllowedBrowserOrigin(config, c.req.header('Origin')) ||
        !equal(c.req.header('X-CSRF-Token') ?? '', session.csrfToken)
      )
        throw new HttpError(403, 'CSRF_REJECTED');
    }
    await next();
  });
  app.openapi(
    createRoute({
      method: 'get',
      path: `${api}/hello`,
      responses: {
        200: { description: 'Comunicación pública frontend-backend', content: json(helloSchema) },
      },
    }),
    (c) =>
      c.json({
        message: 'Hola desde Node',
        project: config.project.name,
        environment: config.deployment.environment,
        destination: config.deployment.destination,
        revision,
      }),
  );
  app.openapi(
    createRoute({
      method: 'get',
      path: `${api}/health`,
      responses: {
        200: {
          description: 'Todos los recursos configurados disponibles',
          content: json(healthSchema),
        },
        503: {
          description: 'Uno o varios recursos no disponibles; estados sin datos privados',
          content: json(healthSchema),
        },
      },
    }),
    async (c) => {
      const { health, diagnosticStatus } = await checkHealth();
      if (diagnosticStatus) c.header('X-Health-Diagnostics', diagnosticStatus);
      return c.json(health, health.ok ? 200 : 503);
    },
  );
  app.get(`${api}/config`, (c) => c.json(publicConfig(config)));
  app.openapi(
    createRoute({
      method: 'get',
      path: `${api}/auth/session`,
      responses: {
        200: { description: 'Identidad y token CSRF de sesión', content: json(sessionSchema) },
        ...errors,
      },
    }),
    (c) => {
      const s = c.get('session');
      return c.json(
        s
          ? { authenticated: true, identity: s.identity, csrfToken: s.csrfToken }
          : { authenticated: false },
        200,
      );
    },
  );
  if (provider) {
    app.openapi(
      createRoute({
        method: 'get',
        path: `${api}/auth/login`,
        responses: { 302: { description: 'Redirección OIDC' }, ...errors },
      }),
      async (c) => {
        const transaction: LoginTransaction = { state: token(), nonce: token(), verifier: token() };
        const url = await provider.authorization(transaction, redirectUri).catch((cause) => {
          throw cause instanceof AuthProviderError
            ? cause
            : new AuthProviderError('AUTH_AUTHORIZATION_UNAVAILABLE', cause);
        });
        await services.repository
          .put({ partition: 'oauth', sort: hash(transaction.state) }, transaction, {
            expiresAt: Math.floor(Date.now() / 1000) + 600,
          })
          .catch((cause) => {
            throw new AuthProviderError('AUTH_STATE_STORAGE_UNAVAILABLE', cause);
          });
        setCookie(c, stateCookie, transaction.state, {
          ...cookieOptions,
          path: `${api}/auth`,
          maxAge: 600,
        });
        return c.redirect(url, 302);
      },
    );
    app.openapi(
      createRoute({
        method: 'get',
        path: callbackPath,
        responses: { 302: { description: 'Sesión creada y retorno a aplicación' }, ...errors },
      }),
      async (c) => {
        const state = c.req.query('state') ?? '',
          saved = getCookie(c, stateCookie) ?? '';
        deleteCookie(c, stateCookie, { ...cookieOptions, path: `${api}/auth` });
        if (!/^[a-zA-Z0-9_-]{43}$/.test(state) || !equal(state, saved))
          throw new HttpError(400, 'INVALID_OAUTH_STATE');
        const t = await services.repository.consume<LoginTransaction>({
          partition: 'oauth',
          sort: hash(state),
        });
        if (!t?.expiresAt || t.expiresAt <= Date.now() / 1000)
          throw new HttpError(400, 'EXPIRED_OAUTH_STATE');
        if (!c.req.query('code') && !c.req.query('error'))
          throw new AuthProviderError('AUTH_CALLBACK_CODE_MISSING');
        let identity: Identity;
        try {
          identity = identitySchema.parse(
            await provider.callback(
              new URL(`${redirectUri}${new URL(c.req.url).search}`),
              t.value,
              redirectUri,
            ),
          );
        } catch (error) {
          if (error instanceof AuthProviderError) throw error;
          throw AuthProviderError.fromCallback(error);
        }
        const previous = c.get('sessionKey');
        if (previous) await services.repository.delete(previous);
        const id = token(),
          session: Session = { identity, csrfToken: token(), authenticatedAt: Date.now() };
        await services.repository.put({ partition: 'session', sort: hash(id) }, session, {
          expiresAt: Math.floor(Date.now() / 1000) + config.app.sessionSeconds,
        });
        setCookie(c, cookieName, id, { ...cookieOptions, maxAge: config.app.sessionSeconds });
        return c.redirect(`${base}/`, 302);
      },
    );
    app.openapi(
      createRoute({
        method: 'post',
        path: `${api}/auth/logout`,
        responses: {
          200: {
            description: 'Sesión invalidada',
            content: json(z.object({ ok: z.literal(true) })),
          },
          ...errors,
        },
      }),
      async (c) => {
        required(c);
        await services.repository.delete(c.get('sessionKey')!);
        deleteCookie(c, cookieName, cookieOptions);
        return c.json({ ok: true as const }, 200);
      },
    );
  }
  mountExtensionRoutes(app, routes, (identity) => hash(`${identity.issuer}\0${identity.subject}`));
  app.doc(`${api}/openapi.json`, {
    openapi: '3.1.0',
    info: { title: `${config.project.name} API`, version: '0.1.0' },
    servers: [{ url: '/' }],
  });
  app.get(`${api}/docs`, (c) => c.html(swaggerHtml(config)));
  app.get(`${api}/docs/`, (c) => c.html(swaggerHtml(config)));
  app.get(`${api}/docs/swagger-initializer.js`, (c) =>
    c.body(swaggerInitializer(config), 200, { 'Content-Type': 'text/javascript; charset=utf-8' }),
  );
  for (const file of ['swagger-ui.css', 'swagger-ui-bundle.js'] as const)
    app.get(`${api}/docs/${file}`, async (c) =>
      c.body(await swaggerAsset(config.rootDir, file), 200, {
        'Content-Type': file.endsWith('.css')
          ? 'text/css; charset=utf-8'
          : 'text/javascript; charset=utf-8',
      }),
    );
  // Las rutas de documentación son HTML explícito; los errores /api siguen siendo JSON.
  app.all(api, (c) => c.json({ error: { code: 'API_NOT_FOUND' } }, 404));
  app.all(`${api}/*`, (c) => c.json({ error: { code: 'API_NOT_FOUND' } }, 404));
  if (options.serveFrontend !== false)
    app.get('*', async (c) => {
      const pathname = new URL(c.req.url).pathname;
      if (base && pathname !== base && !pathname.startsWith(`${base}/`)) return c.notFound();
      if (base && pathname === base) return c.redirect(`${base}/`, 308);
      let relative: string;
      try {
        relative = decodeURIComponent(pathname.slice(base.length));
      } catch {
        return c.notFound();
      }
      if (
        relative.includes('\\') ||
        relative.split('/').some((p) => p === '..' || p.startsWith('.'))
      )
        return c.notFound();
      const directory = resolve(
        options.frontendDir ?? resolve(config.rootDir, 'apps/frontend/dist'),
      );
      try {
        const actualRoot = await realpath(directory);
        let file = resolve(directory, `.${relative}`);
        if (!(file === directory || file.startsWith(directory + sep))) return c.notFound();
        try {
          if (!(await stat(file)).isFile()) file = resolve(directory, 'index.html');
        } catch {
          if (extname(relative)) return c.notFound();
          file = resolve(directory, 'index.html');
        }
        const actual = await realpath(file);
        if (!actual.startsWith(actualRoot + sep)) return c.notFound();
        const mime: Record<string, string> = {
          '.html': 'text/html; charset=utf-8',
          '.js': 'text/javascript; charset=utf-8',
          '.css': 'text/css; charset=utf-8',
          '.svg': 'image/svg+xml',
          '.json': 'application/json',
        };
        let body = await readFile(file);
        if (extname(file) === '.html') {
          const href = `${base}/`.replace(
            /[&<>"']/g,
            (character) =>
              ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
          );
          const html = Buffer.from(body).toString('utf8');
          body = Buffer.from(
            /<base\s[^>]*>/i.test(html)
              ? html.replace(/<base\s[^>]*>/i, () => `<base href="${href}">`)
              : html.replace(/<head\b[^>]*>/i, (head) => `${head}<base href="${href}">`),
          );
        }
        return new Response(body, {
          headers: {
            'Content-Type': mime[extname(file)] ?? 'application/octet-stream',
            'Cache-Control': extname(file) === '.html' ? 'no-cache' : 'public, max-age=3600',
          },
        });
      } catch {
        return c.text('Compila primero el frontend con npm run build.', 503);
      }
    });
  app.onError(async (error, c) => {
    if (error instanceof DocumentRequestMismatchError)
      return c.json({ error: { code: 'DOCUMENT_REQUEST_MISMATCH' } }, 409);
    if (error instanceof DocumentCommitUnknownError)
      return c.json({ error: { code: 'DOCUMENT_COMMIT_UNKNOWN' } }, 503);
    if (isProductHttpError(error)) return c.json({ error: { code: error.code } }, error.status);
    if (error instanceof HttpError) return c.json({ error: { code: error.code } }, error.status);
    if (error instanceof HTTPException && error.status >= 400 && error.status < 500)
      return c.json({ error: { code: 'INVALID_REQUEST' } }, error.status);
    if (error instanceof ConflictError)
      return c.json({ error: { code: 'REVISION_CONFLICT' } }, 409);
    const authFailure =
      error instanceof AuthProviderError
        ? error
        : c.req.method === 'GET' && c.req.path === `${api}/auth/login`
          ? new AuthProviderError('AUTH_LOGIN_UNAVAILABLE', error)
          : undefined;
    if (authFailure) {
      try {
        const result = options.reportAuthFailure
          ? await options.reportAuthFailure(authFailure.diagnostic())
          : console.error(authFailure.diagnostic());
        if (c.req.method === 'GET' && c.req.path === `${api}/auth/login`)
          c.header(
            'X-Auth-Diagnostics',
            result === 'file' || result === 'write-failed' ? result : 'stderr',
          );
      } catch {
        // Diagnostics must never replace the generic provider response.
        if (c.req.method === 'GET' && c.req.path === `${api}/auth/login`)
          c.header('X-Auth-Diagnostics', 'reporter-failed');
      }
      if (authFailure.invalidCallback)
        return c.json({ error: { code: 'INVALID_OIDC_CALLBACK' } }, 400);
    }
    return c.json({ error: { code: 'PROVIDER_UNAVAILABLE' } }, 503);
  });
  return {
    app,
    services,
    attachTransports: transportRuntime.attach,
    dispatchWebSocket: transportRuntime.dispatchWebSocket,
    closeTransports: () => {
      transportRuntime.close();
      demoEcho?.close();
    },
    close: async () => {
      transportRuntime.close();
      demoEcho?.close();
      await services.repository.close();
    },
  };
}
