import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { createHash, randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import type { Context } from 'hono';
import { publicConfig, loadRevision, type Config } from '@web-template-project/config';
import {
  helloSchema,
  healthSchema,
  identitySchema,
  sessionSchema,
  fileSchema,
  noteSchema,
  type Identity,
} from '@web-template-project/contracts';
import { createServices, type Services } from './runtime.js';
import { resolveSecret } from './secrets.js';
import { ConflictError, HttpError } from './ports.js';
import { OidcProvider, type IdentityProvider, type LoginTransaction } from './oidc.js';
import { AuthProviderError } from './auth-errors.js';
import type { FailureReporter } from './provider-diagnostics.js';
import { createHealthCheck } from './health.js';
import { swaggerHtml, swaggerInitializer, swaggerAsset } from './swagger.js';

type Session = { identity: Identity; csrfToken: string };
type Variables = { session?: Session; sessionKey?: string };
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
    reportAuthFailure?: FailureReporter;
    reportHealthFailure?: FailureReporter;
  } = {},
) {
  const revision = options.revision ?? loadRevision(config.rootDir);
  const services = options.services ?? createServices(config);
  const provider =
    options.identityProvider ?? new OidcProvider(config.services.auth, services.secrets);
  const checkHealth = createHealthCheck(
    config,
    services,
    provider,
    revision,
    options.reportHealthFailure,
  );
  const api = config.app.apiBase,
    base = config.app.basePath === '/' ? '' : config.app.basePath;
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
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'same-origin');
    c.header(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    );
  });
  app.use(`${api}/*`, async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  app.use(
    `${api}/*`,
    bodyLimit({
      maxSize: 65536,
      onError: (c) => c.json({ error: { code: 'BODY_TOO_LARGE' } }, 413),
    }),
  );
  app.use(`${api}/*`, async (c, next) => {
    const usesSession =
      [`${api}/auth/session`, callbackPath, `${api}/auth/logout`].includes(c.req.path) ||
      c.req.path.startsWith(`${api}/demo/`);
    const id = getCookie(c, cookieName);
    if (usesSession && id && /^[a-zA-Z0-9_-]{43}$/.test(id)) {
      const key = `session:${hash(id)}`;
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
        c.req.header('Origin') !== config.app.origin ||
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
        .put(`oauth:${hash(transaction.state)}`, transaction, {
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
      const t = await services.repository.consume<LoginTransaction>(`oauth:${hash(state)}`);
      if (!t?.expiresAt || t.expiresAt <= Date.now() / 1000)
        throw new HttpError(400, 'EXPIRED_OAUTH_STATE');
      let identity: Identity;
      try {
        identity = identitySchema.parse(
          await provider.callback(
            new URL(`${redirectUri}${new URL(c.req.url).search}`),
            t.value,
            redirectUri,
          ),
        );
      } catch {
        throw new HttpError(400, 'INVALID_OIDC_CALLBACK');
      }
      const previous = c.get('sessionKey');
      if (previous) await services.repository.delete(previous);
      const id = token(),
        session: Session = { identity, csrfToken: token() };
      await services.repository.put(`session:${hash(id)}`, session, {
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
        200: { description: 'Sesión invalidada', content: json(z.object({ ok: z.literal(true) })) },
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
  const owner = (c: Context<{ Variables: Variables }>) => {
    const id = required(c).identity;
    return hash(`${id.issuer}\0${id.subject}`);
  };
  app.openapi(
    createRoute({
      method: 'get',
      path: `${api}/demo/note`,
      responses: {
        200: {
          description: 'Dato aislado por usuario',
          content: json(noteSchema.extend({ revision: z.number() })),
        },
        ...errors,
      },
    }),
    async (c) => {
      const r = await services.repository.get<{ text: string }>(`note:${owner(c)}`);
      return c.json({ text: r?.value.text ?? '', revision: r?.revision ?? 0 }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: 'put',
      path: `${api}/demo/note`,
      request: {
        body: {
          required: true,
          content: json(noteSchema.extend({ expectedRevision: z.number().int().min(0) })),
        },
      },
      responses: {
        200: { description: 'Dato guardado', content: json(z.object({ revision: z.number() })) },
        ...errors,
      },
    }),
    async (c) => {
      const body = c.req.valid('json');
      const revision = await services.repository.put(
        `note:${owner(c)}`,
        { text: body.text },
        { expectedRevision: body.expectedRevision },
      );
      return c.json({ revision }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: 'get',
      path: `${api}/demo/file`,
      responses: {
        200: { description: 'Fichero de texto privado', content: json(fileSchema) },
        ...errors,
      },
    }),
    async (c) => {
      const bytes = await services.files.get(`${owner(c)}/demo.txt`);
      return c.json({ text: bytes ? Buffer.from(bytes).toString('utf8') : '' }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: 'put',
      path: `${api}/demo/file`,
      request: { body: { required: true, content: json(fileSchema) } },
      responses: {
        200: { description: 'Fichero guardado', content: json(z.object({ ok: z.literal(true) })) },
        ...errors,
      },
    }),
    async (c) => {
      await services.files.put(`${owner(c)}/demo.txt`, Buffer.from(c.req.valid('json').text));
      return c.json({ ok: true as const }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: 'delete',
      path: `${api}/demo/file`,
      responses: {
        200: { description: 'Fichero eliminado', content: json(z.object({ ok: z.literal(true) })) },
        ...errors,
      },
    }),
    async (c) => {
      await services.files.delete(`${owner(c)}/demo.txt`);
      return c.json({ ok: true as const }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: 'post',
      path: `${api}/demo/secret`,
      responses: {
        200: {
          description: 'Prueba de uso del secreto, sin devolverlo',
          content: json(
            z.object({ configured: z.literal(true), challenge: z.string(), proof: z.string() }),
          ),
        },
        ...errors,
      },
    }),
    async (c) => {
      const user = owner(c),
        challenge = token();
      const proof = createHmac(
        'sha256',
        await resolveSecret(config.demo.signingSecret, services.secrets),
      )
        .update(`${config.project.name}:${config.deployment.environment}:${user}:${challenge}`)
        .digest('hex');
      return c.json({ configured: true as const, challenge, proof }, 200);
    },
  );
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
    }
    return c.json({ error: { code: 'PROVIDER_UNAVAILABLE' } }, 503);
  });
  return { app, services, close: () => services.repository.close() };
}
