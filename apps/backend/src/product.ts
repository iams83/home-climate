import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { Config } from '@web-template-project/config';
import { loadProductMetadata, serviceCapabilities } from '@web-template-project/config';
import type {
  ProductBackend,
  ProductBackendContext,
  ProductTransport,
  DocumentKey,
  DocumentQuery,
} from '@web-template-project/extension-api/backend';
import type { Services } from './runtime.js';
import { resolveSecret } from './secrets.js';
import { routeRegistry, type ExtensionRoute } from './extension-routes.js';
import { validateKey, validateTransaction } from './document-repository.js';
export async function prepareProduct(
  config: Config,
  services: Services,
  override?: ProductBackend,
) {
  const routes: ExtensionRoute[] = [];
  const transports: ProductTransport[] = [];
  const disposers: (() => void | Promise<void>)[] = [];
  let disposed = false;
  const close = async () => {
    if (disposed) return;
    disposed = true;
    const failures: unknown[] = [];
    for (const dispose of disposers.reverse())
      try {
        await dispose();
      } catch (e) {
        failures.push(e);
      }
    if (failures.length) throw new AggregateError(failures, 'PRODUCT_DISPOSE_FAILED');
  };
  try {
    const metadata = loadProductMetadata(config.rootDir);
    if (!metadata && !override) return { routes, transports, close };
    const factory =
      override ??
      (createRequire(import.meta.url)(
        resolve(config.rootDir, metadata!.artifactDirectory, 'backend.cjs'),
      ).createProductBackend as ProductBackend);
    if (typeof factory !== 'function') throw new Error('PRODUCT_BACKEND_INVALID');
    const namespace = `product:${config.project.name}:${config.deployment.environment}:`;
    const documentKey = (key: DocumentKey) => {
      validateKey(key);
      return { ...key, partition: namespace + key.partition };
    };
    const filesPrefix = `product/${config.project.name}/${config.deployment.environment}/`;
    const fileKey = (key: string) => {
      if (
        !/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(key) ||
        key.split('/').some((p) => p === '.' || p === '..')
      )
        throw new Error('PRODUCT_FILE_KEY_INVALID');
      return filesPrefix + key;
    };
    const context: ProductBackendContext = {
      runtime: {
        rootDir: config.rootDir,
        homeDir: config.app.homeDir ?? config.rootDir,
        apiBase: config.app.apiBase,
        origin: config.app.origin,
        destination: config.deployment.destination,
      },
      capabilities: serviceCapabilities(config.services),
      routes: routeRegistry(`${config.app.apiBase}/product`, routes),
      documents: {
        get: (key) => services.repository.get(documentKey(key)),
        put: (key, value, options) => services.repository.put(documentKey(key), value, options),
        consume: (key) => services.repository.consume(documentKey(key)),
        delete: (key) => services.repository.delete(documentKey(key)),
        query: async <T>(query: DocumentQuery) => {
          validateKey({ partition: query.partition, sort: 'query' });
          const page = await services.repository.query<T>({
            ...query,
            partition: namespace + query.partition,
          });
          return {
            ...page,
            items: page.items.map((item) => ({
              ...item,
              key: { ...item.key, partition: item.key.partition.slice(namespace.length) },
            })),
          };
        },
        transact: (transaction) => {
          validateTransaction(transaction);
          return services.repository.transact({
            requestId: createHash('sha256')
              .update(namespace)
              .update('\0')
              .update(transaction.requestId)
              .digest('hex'),
            operations: transaction.operations.map((operation) => ({
              ...operation,
              key: documentKey(operation.key),
            })),
          });
        },
      },
      files: {
        check: () => services.files.check(),
        get: (key) => services.files.get(fileKey(key)),
        put: (key, data) => services.files.put(fileKey(key), data),
        delete: (key) => services.files.delete(fileKey(key)),
      },
      secrets: {
        get: (alias) => {
          const reference = config.product?.secrets[alias];
          if (!reference || !Object.hasOwn(config.product!.secrets, alias))
            throw new Error('PRODUCT_SECRET_UNDECLARED');
          return resolveSecret(reference, services.secrets);
        },
      },
      configuration: { public: config.product?.public ?? {}, server: config.product?.server ?? {} },
      environment: config.deployment.environment,
      project: config.project.name,
      onDispose: (dispose) => {
        disposers.push(dispose);
      },
    };
    const result = await factory(context);
    if (result?.dispose) disposers.push(result.dispose);
    for (const transport of result?.transports ?? []) {
      if (
        !/^\/[a-z][a-z0-9-]*$/.test(transport.path) ||
        transports.some((t) => t.path === transport.path)
      )
        throw new Error('PRODUCT_TRANSPORT_INVALID');
      if (
        transport.apiKeyScopes !== undefined &&
        (!Array.isArray(transport.apiKeyScopes) ||
          transport.apiKeyScopes.some((s) => !/^[a-z][a-z0-9:_-]{0,95}$/.test(s)))
      )
        throw new Error('PRODUCT_TRANSPORT_INVALID');
      if (transport.secretAlias !== undefined && !config.product?.secrets[transport.secretAlias])
        throw new Error('PRODUCT_SECRET_UNDECLARED');
      if (config.deployment.destination === 'aws' && !transport.websocket)
        throw new Error('PRODUCT_TRANSPORT_REQUIRES_NODE');
      transports.push(transport);
    }
    return { routes, transports, close };
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}
