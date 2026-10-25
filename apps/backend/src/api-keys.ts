import { createHash, timingSafeEqual } from 'node:crypto';
import type { Config } from '@web-template-project/config';
import type { ApplicationPrincipal } from '@web-template-project/extension-api/backend';
import type { SecretStore } from './ports.js';
import { HttpError } from './ports.js';
import { resolveSecret } from './secrets.js';

export function createApiKeyAuthenticator(config: Config, secrets: SecretStore) {
  const cache = new Map<string, { digest?: Buffer; until: number; pending?: Promise<Buffer> }>();
  const digest = (value: string) => createHash('sha256').update(value).digest();
  async function credential(id: string, reference: string) {
    let entry = cache.get(id);
    if (!entry) {
      entry = { until: 0 };
      cache.set(id, entry);
    }
    if (entry.digest && entry.until > Date.now()) return entry.digest;
    if (!entry.pending) {
      const current = entry;
      current.pending = resolveSecret(reference, secrets)
        .then((value) => {
          if (!/^[A-Za-z0-9_-]{32,256}$/.test(value)) throw new Error('API_KEY_SECRET_INVALID');
          current.digest = digest(value);
          current.until = Date.now() + 1000;
          return current.digest;
        })
        .catch(() => {
          current.digest = undefined;
          current.until = 0;
          throw new HttpError(503, 'API_KEY_PROVIDER_UNAVAILABLE');
        })
        .finally(() => {
          current.pending = undefined;
        });
    }
    return entry.pending!;
  }
  return async (
    request: Request,
    requiredScopes: readonly string[],
  ): Promise<ApplicationPrincipal> => {
    const value = request.headers.get('x-api-key');
    const match = value?.match(/^([a-z][a-z0-9_-]{0,63})\.([A-Za-z0-9_-]{32,256})$/);
    const settings = config.services.apiKeys;
    const client =
      match && settings?.provider === 'secrets'
        ? settings.clients.find((c) => c.id === match[1])
        : undefined;
    if (
      !client ||
      !client.enabled ||
      (client.expiresAt !== undefined && client.expiresAt <= Date.now() / 1000)
    )
      throw new HttpError(401, 'API_KEY_REJECTED');
    if (!timingSafeEqual(digest(match![2]!), await credential(client.id, client.secret)))
      throw new HttpError(401, 'API_KEY_REJECTED');
    if (requiredScopes.some((scope) => !client.scopes.includes(scope)))
      throw new HttpError(403, 'API_KEY_SCOPE_REQUIRED');
    return { clientId: client.id, scopes: [...client.scopes] };
  };
}
