import { isAllowedBrowserOrigin } from './browser-origin.js';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import {
  ApiGatewayManagementApiClient,
  PostToConnectionCommand,
  DeleteConnectionCommand,
} from '@aws-sdk/client-apigatewaymanagementapi';
import type { Config } from '@web-template-project/config';
import type {
  ProductTransport,
  TransportIdentity,
  WebSocketConnection,
  WebSocketSender,
} from '@web-template-project/extension-api/backend';
import { identitySchema } from '@web-template-project/contracts';
import { resolveSecret } from './secrets.js';
import type { Services } from './runtime.js';
import { HttpError } from './ports.js';
import { createApiKeyAuthenticator } from './api-keys.js';

export type ApiGatewayWebSocketEvent = {
  requestContext: {
    routeKey: string;
    connectionId: string;
    domainName?: string;
    stage?: string;
    path?: string;
  };
  headers?: Record<string, string | undefined>;
  queryStringParameters?: Record<string, string | undefined>;
  body?: string;
  isBase64Encoded?: boolean;
};

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const equal = (a: string, b: string) => {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const maxWebSocketPayload = 4096;
type GatewayConnection = {
  prefix: string;
  sessionHash: string;
  identity: TransportIdentity;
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
  const wsConnections = new Map<
    string,
    { client: WebSocket; connection: WebSocketConnection; transport: ProductTransport }
  >();

  const entries = transports.map((transport) => ({
    transport,
    prefix: `${config.app.apiBase}/product${transport.path}`,
  }));
  const find = (path: string) =>
    entries.find(({ prefix }) => path === prefix || path.startsWith(prefix + '/'));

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
    return (await authenticateSession(request, transport, upgrade)).identity;
  }

  async function readSession(sessionHash: string) {
    const session = await services.repository.get<{
      identity: unknown;
      csrfToken: string;
      authenticatedAt?: number;
    }>({ partition: 'session', sort: sessionHash });
    if (!session?.expiresAt || session.expiresAt <= Date.now() / 1000)
      throw new HttpError(401, 'AUTH_REQUIRED');
    const parsed = identitySchema.safeParse(session.value.identity);
    if (!parsed.success || typeof session.value.csrfToken !== 'string')
      throw new HttpError(401, 'AUTH_REQUIRED');
    const { issuer, subject, email } = parsed.data;
    return {
      expiresAt: session.expiresAt,
      csrfToken: session.value.csrfToken,
      identity: {
        machine: false,
        principal: {
          issuer,
          subject,
          ...(email ? { email } : {}),
          ownerKey: hash(`${issuer}\0${subject}`),
          authenticatedAt: session.value.authenticatedAt,
        },
      },
    };
  }

  async function authenticateSession(
    request: Request,
    transport: ProductTransport,
    upgrade: boolean,
  ) {
    const name = `wts_${config.project.name}_${config.deployment.environment}`;
    const id = request.headers
      .get('cookie')
      ?.split(';')
      .map((x) => x.trim())
      .find((x) => x.startsWith(name + '='))
      ?.slice(name.length + 1);
    if (!id || !/^[a-zA-Z0-9_-]{43}$/.test(id) || config.services.auth.provider === 'none')
      throw new HttpError(401, 'AUTH_REQUIRED');
    const sessionHash = hash(id);
    const { identity, expiresAt, csrfToken } = await readSession(sessionHash);
    if (upgrade || !['GET', 'HEAD'].includes(request.method)) {
      if (
        !isAllowedBrowserOrigin(config, request.headers.get('origin')) ||
        (!upgrade && !equal(request.headers.get('x-csrf-token') ?? '', csrfToken))
      )
        throw new HttpError(403, 'CSRF_REJECTED');
    }
    await transport.authorize(identity);
    return { identity, sessionHash, expiresAt };
  }

  const localSender: WebSocketSender = {
    async send(targetId, data) {
      const entry = wsConnections.get(targetId);
      if (entry && entry.client.readyState === WebSocket.OPEN) {
        entry.client.send(data);
      }
    },
    async close(targetId, code = 1000, reason = '') {
      const entry = wsConnections.get(targetId);
      if (entry) {
        entry.client.close(code, reason);
      }
    },
  };

  return {
    entries,
    async fetch(request: Request) {
      const entry = find(new URL(request.url).pathname);
      if (!entry) throw new HttpError(404, 'API_NOT_FOUND');
      const identity = await authenticate(request, entry.transport);
      if (!entry.transport.fetch) {
        return Response.json({ error: { code: 'WEBSOCKET_REQUIRED' } }, { status: 426 });
      }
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
      const wsServer = new WebSocketServer({
        noServer: true,
        maxPayload: maxWebSocketPayload,
        perMessageDeflate: false,
      });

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
            const websocket = entry?.transport.websocket;
            if (!websocket || url.pathname !== entry.prefix + '/ws')
              throw new HttpError(404, 'API_NOT_FOUND');
            const identity = {
              ...(await authenticate(request, entry.transport, true)),
              revalidate: async () => {
                await authenticate(request, entry.transport, true);
              },
            };
            if (closed || socket.destroyed) return socket.destroy();

            wsServer.handleUpgrade(incoming, socket, head, (client) => {
              const connectionId = randomBytes(16).toString('hex');
              const connection: WebSocketConnection = { connectionId, identity };
              wsConnections.set(connectionId, { client, connection, transport: entry.transport });

              client.on('error', () => client.terminate());
              const connected = Promise.resolve()
                .then(() => websocket.onConnect?.(connection))
                .then(
                  () => true,
                  () => {
                    console.error('PRODUCT_WEBSOCKET_CONNECT_FAILED');
                    client.close(1011, 'Connection setup failed');
                    return false;
                  },
                );
              let pending = false;
              client.on('message', (data, isBinary) => {
                if (isBinary || pending) {
                  client.close(1008, 'Send one text message at a time');
                  return;
                }
                pending = true;
                void (async () => {
                  try {
                    if (!(await connected) || client.readyState !== WebSocket.OPEN) return;
                    client.pause();
                    await identity.revalidate!();
                    if (client.readyState === WebSocket.OPEN)
                      await websocket.onMessage?.(connection, data.toString(), localSender);
                  } catch {
                    client.close(1008, 'Session expired');
                  } finally {
                    pending = false;
                    client.resume();
                  }
                })();
              });

              client.once('close', () => {
                wsConnections.delete(connectionId);
                void connected
                  .then(() => websocket.onDisconnect?.(connection))
                  .catch(() => console.error('PRODUCT_WEBSOCKET_DISCONNECT_FAILED'));
              });

              const timer = setInterval(() => {
                void authenticate(request, entry.transport, true).catch(() => client.terminate());
              }, 15000);
              timer.unref();
              client.once('close', () => clearInterval(timer));
            });
          } catch {
            if (!socket.destroyed)
              socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          }
        })();
      });
    },

    async dispatchWebSocket(
      event: ApiGatewayWebSocketEvent,
    ): Promise<{ statusCode: number; body?: string }> {
      const { routeKey, connectionId } = event.requestContext;
      const connectionKey = { partition: 'ws_connection', sort: connectionId };
      if (routeKey === '$connect') {
        try {
          const pathname = event.queryStringParameters?.path;
          const entry = pathname && find(pathname);
          if (!entry || !entry.transport.websocket || pathname !== `${entry.prefix}/ws`)
            return { statusCode: 404, body: 'Not Found' };
          const headers = new Headers();
          for (const [k, v] of Object.entries(event.headers ?? {})) {
            if (v !== undefined) headers.set(k, v);
          }
          const request = new Request(new URL(pathname, config.app.origin), { headers });
          if (headers.has('x-api-key') || headers.has('authorization'))
            throw new HttpError(403, 'AUTH_REQUIRED');
          const { identity, sessionHash, expiresAt } = await authenticateSession(
            request,
            entry.transport,
            true,
          );
          const connection: WebSocketConnection = {
            connectionId,
            identity,
          };
          await entry.transport.websocket.onConnect?.(connection);
          await services.repository.put(
            connectionKey,
            { prefix: entry.prefix, identity, sessionHash } satisfies GatewayConnection,
            { expiresAt: Math.min(expiresAt, Math.floor(Date.now() / 1000) + 7200) },
          );
          return { statusCode: 200 };
        } catch (error) {
          const status = error instanceof HttpError ? error.status : 403;
          return { statusCode: status, body: 'Forbidden' };
        }
      }

      if (routeKey === '$disconnect') {
        const record = await services.repository.consume<GatewayConnection>(connectionKey);
        if (record) {
          const entry = entries.find((e) => e.prefix === record.value.prefix);
          if (entry?.transport.websocket) {
            await entry.transport.websocket.onDisconnect?.({
              connectionId,
              identity: record.value.identity,
            });
          }
        }
        return { statusCode: 200 };
      }

      if (routeKey === '$default') {
        const record = await services.repository.get<GatewayConnection>(connectionKey);
        if (!record) return { statusCode: 403, body: 'Forbidden' };
        const entry = entries.find((e) => e.prefix === record.value.prefix);
        if (!entry?.transport.websocket) return { statusCode: 404, body: 'Not Found' };
        const { domainName: domain, stage } = event.requestContext;
        if (!domain || !stage) return { statusCode: 400 };
        const endpoint = `https://${domain}/${stage}`;
        const mgmt = new ApiGatewayManagementApiClient({ endpoint });
        const sender: WebSocketSender = {
          async send(targetId, data) {
            await mgmt.send(
              new PostToConnectionCommand({
                ConnectionId: targetId,
                Data: Buffer.from(data),
              }),
            );
          },
          async close(targetId) {
            await mgmt.send(new DeleteConnectionCommand({ ConnectionId: targetId }));
          },
        };
        const body = event.body ?? '';
        const revalidate = async () => {
          const { identity } = await readSession(record.value.sessionHash);
          await entry.transport.authorize(identity);
          return identity;
        };
        let identity;
        try {
          identity = await revalidate();
        } catch (error) {
          if (!(error instanceof HttpError)) throw error;
          await sender.close(connectionId);
          return { statusCode: error.status };
        }
        if (event.isBase64Encoded || Buffer.byteLength(body) > maxWebSocketPayload) {
          await sender.close(connectionId);
          return { statusCode: 400 };
        }
        await entry.transport.websocket.onMessage?.(
          {
            connectionId,
            identity: {
              ...identity,
              revalidate: async () => {
                await revalidate();
              },
            },
          },
          body,
          sender,
        );
        return { statusCode: 200 };
      }

      return { statusCode: 400 };
    },

    close() {
      closed = true;
      for (const end of streams) end();
      for (const socket of sockets) socket.destroy();
      for (const { client } of wsConnections.values()) client.terminate();
      wsConnections.clear();
      credentials.clear();
    },
  };
}
