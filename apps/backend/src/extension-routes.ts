import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type {
  RouteRegistry,
  RouteSpec,
  RequestContext,
  ApplicationPrincipal,
} from '@web-template-project/extension-api/backend';
import { HttpError } from './ports.js';
export type ExtensionRoute = {
  spec: RouteSpec;
  path: string;
  matches(path: string, method: string): boolean;
  run(context: RequestContext, input: unknown): Promise<unknown>;
};
export function routeRegistry(prefix: string, routes: ExtensionRoute[]): RouteRegistry {
  return {
    register(spec, handler) {
      if (
        !['get', 'post', 'put', 'patch', 'delete'].includes(spec.method) ||
        !['public', 'session', 'apiKey', 'sessionOrApiKey'].includes(spec.access) ||
        (['apiKey', 'sessionOrApiKey'].includes(spec.access) &&
          !Array.isArray(spec.apiKeyScopes)) ||
        (spec.apiKeyScopes !== undefined &&
          (!Array.isArray(spec.apiKeyScopes) ||
            spec.apiKeyScopes.some((s) => !/^[a-z][a-z0-9:_-]{0,95}$/.test(s)))) ||
        (spec.maxBodySize !== undefined &&
          (!Number.isSafeInteger(spec.maxBodySize) ||
            spec.maxBodySize < 1 ||
            spec.maxBodySize > 32 * 1024 * 1024)) ||
        (spec.access === 'public' && spec.method !== 'get') ||
        !spec.output ||
        !spec.description ||
        !/^\/(?:[a-zA-Z0-9_-]+|\{[a-zA-Z][a-zA-Z0-9_]*\})(?:\/(?:[a-zA-Z0-9_-]+|\{[a-zA-Z][a-zA-Z0-9_]*\}))*$/.test(
          spec.path,
        )
      )
        throw new Error('PRODUCT_ROUTE_INVALID');
      const path = prefix + spec.path;
      const segments = path.split('/');
      const pattern =
        '^' +
        segments
          .map((segment) =>
            /^\{[a-zA-Z][a-zA-Z0-9_]*\}$/.test(segment)
              ? '[^/]+'
              : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
          )
          .join('/') +
        '$';
      if (
        routes.some((route) => {
          const existing = route.path.split('/');
          return (
            route.spec.method === spec.method &&
            existing.length === segments.length &&
            existing.every(
              (segment, index) =>
                segment === segments[index] ||
                segment.startsWith('{') ||
                segments[index]!.startsWith('{'),
            )
          );
        })
      )
        throw new Error('PRODUCT_ROUTE_DUPLICATE');
      routes.push({
        spec,
        path,
        matches: (pathname, method) =>
          (method.toLowerCase() === spec.method || (method === 'HEAD' && spec.method === 'get')) &&
          new RegExp(pattern).test(pathname),
        async run(context, input) {
          const parsed = spec.input?.safeParse(input);
          if (parsed && !parsed.success) throw new HttpError(400, 'INVALID_REQUEST');
          return spec.output.parse(await handler({ ...context, input: parsed?.data as never }));
        },
      });
    },
  };
}
export function mountExtensionRoutes<
  V extends {
    session?: { identity: { issuer: string; subject: string } };
    application?: ApplicationPrincipal;
  },
>(
  app: OpenAPIHono<{ Variables: V }>,
  routes: ExtensionRoute[],
  ownerKey: (identity: { issuer: string; subject: string }) => string,
) {
  const errorSchema = z.object({ error: z.object({ code: z.string() }) });
  for (const route of routes) {
    const spec = createRoute({
      method: route.spec.method,
      path: route.path,
      ...(route.spec.access === 'public'
        ? {}
        : {
            security:
              route.spec.access === 'session'
                ? [{ session: [] }]
                : route.spec.access === 'apiKey'
                  ? [{ apiKey: [] }]
                  : [{ session: [] }, { apiKey: [] }],
          }),
      ...(route.spec.input
        ? {
            request: {
              body: {
                required: true,
                content: { 'application/json': { schema: route.spec.input } },
              },
            },
          }
        : {}),
      responses: {
        200: {
          description: route.spec.description,
          content: { 'application/json': { schema: route.spec.output } },
        },
        ...Object.fromEntries(
          [400, 401, 403, 409, 503].map((status) => [
            status,
            { description: 'Error', content: { 'application/json': { schema: errorSchema } } },
          ]),
        ),
      },
    });
    app.openapi(spec, async (c) => {
      const session = c.get('session');
      const application = c.get('application');
      if (
        (route.spec.access === 'session' && !session) ||
        (route.spec.access === 'apiKey' && !application) ||
        (route.spec.access === 'sessionOrApiKey' && !session && !application)
      )
        throw new HttpError(401, 'AUTH_REQUIRED');
      const identity = session?.identity;
      const value = await route.run(
        {
          request: c.req.raw,
          params: c.req.param(),
          query: c.req.query(),
          ...(identity ? { principal: { ...identity, ownerKey: ownerKey(identity) } } : {}),
          ...(application ? { application } : {}),
        },
        route.spec.input ? await c.req.json() : undefined,
      );
      return c.json(value, 200);
    });
  }
}
