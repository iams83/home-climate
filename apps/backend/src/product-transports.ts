import { isAllowedBrowserOrigin } from './browser-origin.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Config } from '@web-template-project/config';
import type {
  ProductTransport,
  TransportIdentity,
} from '@web-template-project/extension-api/backend';
import { identitySchema } from '@web-template-project/contracts';
import { resolveSecret } from './secrets.js';
import type { Services } from './runtime.js';
import { HttpError } from './ports.js';
import { createApiKeyAuthenticator } from './api-keys.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const equal = (a: string, b: string) => {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
export function productTransports(
  config: Config,
  services: Services,
  transports: ProductTransport[],
) {
  let closed = false;
  const authenticateApiKey = createApiKeyAuthenticator(config, services.secrets);
  const sockets = new Set<Duplex>();
  const streams = new Set<() => void>();
  const entries = transports.map((transport) => ({
    transport,
    prefix: `${config.app.apiBase}/product${transport.path}`,
  }));
  const find = (path: string) =>
    entries.find(({ prefix }) => path === prefix || path.startsWith(prefix + '/'));
  // Share concurrent reads and bound freshness to one second. File-backed
  // credentials use scrypt; decrypting on every device frame would stall Node.
  const credentials = new Map<
    ProductTransport,
    { value?: string; expiresAt: number; pending?: Promise<string> }
  >();
  function credential(transport: ProductTransport, reference: string): Promise<string> {
    let cached = credentials.get(transport);
    if (!cached) {
      cached = { expiresAt: 0 };
      credentials.set(transport, cached);
    }
    if (cached.value !== undefined && cached.expiresAt > Date.now())
      return Promise.resolve(cached.value);
    if (!cached.pending) {
      const entry = cached;
      entry.pending = resolveSecret(reference, services.secrets)
        .then((value) => {
          entry.value = value;
          entry.expiresAt = Date.now() + 1000;
          return value;
        })
        .catch((error) => {
          entry.value = undefined;
          entry.expiresAt = 0;
          throw error;
        })
        .finally(() => {
          entry.pending = undefined;
        });
      return entry.pending;
    }
    return cached.pending;
  }
  async function authenticate(
    request: Request,
    transport: ProductTransport,
    upgrade = false,
  ): Promise<TransportIdentity> {
    if (closed) throw new HttpError(503, 'TRANSPORT_CLOSED');
    if (request.headers.has('x-api-key')) {
      if (request.headers.has('authorization')) throw new HttpError(400, 'AMBIGUOUS_CREDENTIALS');
      if (transport.apiKeyScopes === undefined) throw new HttpError(403, 'API_KEY_NOT_ALLOWED');
      const identity = {
        machine: false,
        application:
          (await transport.authenticateApiKey?.(request)) ??
          (await authenticateApiKey(request, transport.apiKeyScopes)),
      };
      if (transport.apiKeyScopes.some((scope) => !identity.application.scopes.includes(scope)))
        throw new HttpError(403, 'API_KEY_SCOPE_REQUIRED');
      await transport.authorize(identity);
      return identity;
    }
    const authorization = request.headers.get('authorization');
    if (authorization) {
      const reference = transport.secretAlias && config.product?.secrets[transport.secretAlias];
      if (
        !reference ||
        request.headers.has('origin') ||
        !equal(authorization, 'Bearer ' + (await credential(transport, reference)))
      )
        throw new HttpError(403, 'TRANSPORT_TOKEN_REJECTED');
      const identity = { machine: true };
      await transport.authorize(identity);
      return identity;
    }
    const name = `wts_${config.project.name}_${config.deployment.environment}`;
    const id = request.headers
      .get('cookie')
      ?.split(';')
      .map((x) => x.trim())
      .find((x) => x.startsWith(name + '='))
      ?.slice(name.length + 1);
    if (!id || !/^[a-zA-Z0-9_-]{43}$/.test(id) || config.services.auth.provider === 'none')
      throw new HttpError(401, 'AUTH_REQUIRED');
    const session = await services.repository.get<{
      identity: unknown;
      csrfToken: string;
      authenticatedAt?: number;
    }>({
      partition: 'session',
      sort: hash(id),
    });
    if (!session?.expiresAt || session.expiresAt <= Date.now() / 1000)
      throw new HttpError(401, 'AUTH_REQUIRED');
    const parsed = identitySchema.safeParse(session.value.identity);
    if (!parsed.success || typeof session.value.csrfToken !== 'string')
      throw new HttpError(401, 'AUTH_REQUIRED');
    if (upgrade || !['GET', 'HEAD'].includes(request.method)) {
      if (
        !isAllowedBrowserOrigin(config, request.headers.get('origin')) ||
        (!upgrade && !equal(request.headers.get('x-csrf-token') ?? '', session.value.csrfToken))
      )
        throw new HttpError(403, 'CSRF_REJECTED');
    }
    const { issuer, subject } = parsed.data;
    const identity = {
      machine: false,
      principal: {
        issuer,
        subject,
        ownerKey: hash(`${issuer}\0${subject}`),
        authenticatedAt: session.value.authenticatedAt,
      },
    };
    await transport.authorize(identity);
    return identity;
  }
  return {
    entries,
    async fetch(request: Request) {
      const entry = find(new URL(request.url).pathname);
      if (!entry) throw new HttpError(404, 'API_NOT_FOUND');
      const identity = await authenticate(request, entry.transport);
      const response = await entry.transport.fetch(request, identity);
      if (!response.headers.get('content-type')?.startsWith('text/event-stream') || !response.body)
        return response;
      const reader = response.body.getReader();
      let done = false;
      let end: (() => void) | undefined;
      const timer = setInterval(() => {
        void authenticate(request, entry.transport).catch(() => end?.());
      }, 15000);
      timer.unref();
      const cleanup = () => {
        done = true;
        clearInterval(timer);
        if (end) streams.delete(end);
        request.signal.removeEventListener('abort', abort);
      };
      const abort = () => end?.();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          end = () => {
            if (done) return;
            cleanup();
            void reader.cancel().catch(() => {});
            controller.close();
          };
          request.signal.addEventListener('abort', abort, { once: true });
          streams.add(end);
          if (request.signal.aborted) end();
        },
        async pull(controller) {
          try {
            const value = await reader.read();
            if (done) return;
            if (value.done) {
              cleanup();
              controller.close();
            } else controller.enqueue(value.value);
          } catch (error) {
            if (!done) {
              cleanup();
              controller.error(error);
            }
          }
        },
        async cancel() {
          cleanup();
          await reader.cancel().catch(() => {});
        },
      });
      return new Response(body, { status: response.status, headers: response.headers });
    },
    attach(server: Server) {
      server.on('upgrade', (incoming, socket, head) => {
        socket.on('error', () => socket.destroy());
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
        void (async () => {
          try {
            const url = new URL(incoming.url ?? '/', config.app.origin);
            const entry = find(url.pathname);
            const headers = new Headers();
            for (const [name, value] of Object.entries(incoming.headers))
              if (value !== undefined)
                headers.set(name, Array.isArray(value) ? value.join('; ') : value);
            const request = new Request(url, { headers });
            if (!entry?.transport.upgrade || url.pathname !== entry.prefix + '/ws')
              throw new HttpError(404, 'API_NOT_FOUND');
            const identity = {
              ...(await authenticate(request, entry.transport, true)),
              revalidate: async () => {
                await authenticate(request, entry.transport, true);
              },
            };
            if (closed || socket.destroyed) return socket.destroy();
            entry.transport.upgrade(incoming, socket, head, identity);
            // Recheck persistent sessions and revocation for long-lived connections.
            const timer = setInterval(() => {
              void authenticate(request, entry.transport, true).catch(() => socket.destroy());
            }, 15000);
            timer.unref();
            socket.once('close', () => clearInterval(timer));
          } catch {
            if (!socket.destroyed)
              socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          }
        })();
      });
    },
    close() {
      closed = true;
      for (const end of streams) end();
      for (const socket of sockets) socket.destroy();
      credentials.clear();
    },
  };
}
