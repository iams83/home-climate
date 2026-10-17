import { collectSecretReferences, secretNames, type Config } from '@web-template-project/config';
import type { Health } from '@web-template-project/contracts';
import type { Services } from './runtime.js';
import type { IdentityProvider } from './oidc.js';
import type { FailureReporter } from './provider-diagnostics.js';
import { healthDiagnostic } from './health-diagnostics.js';

export function createHealthCheck(
  config: Config,
  services: Services,
  provider: IdentityProvider | undefined,
  revision: string,
  reportFailure: FailureReporter = console.error,
  timeoutMs = 12000,
) {
  const names = new Set(
    collectSecretReferences({
      services: config.services,
      ...(config.demo.enabled ? { demo: config.demo } : {}),
      product: config.product?.secrets,
    }),
  );
  if (config.demo.enabled)
    for (const name of secretNames(config.demo.signingSecret)) names.add(name);
  if (config.services.auth.provider === 'google')
    for (const name of secretNames(config.services.auth.clientSecret)) names.add(name);
  if (config.services.database.provider === 'mysql')
    for (const name of secretNames(config.services.database.connectionSecret)) names.add(name);
  const checks = {
    secrets: () => services.secrets.check([...names]),
    files: config.services.files.provider === 'none' ? undefined : () => services.files.check(),
    database:
      config.services.database.provider === 'none'
        ? undefined
        : () => services.repository.get('health:database'),
    auth: config.services.auth.provider === 'none' ? undefined : () => provider!.check(),
  };
  let running: Promise<{ health: Health; diagnosticStatus?: string }> | undefined;
  return () => {
    running ??= (async () => {
      const results = await Promise.all(
        Object.entries(checks).map(async ([resource, action]) => {
          if (!action) return { resource, status: 'DISABLED' as const };
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              Promise.resolve().then(async () => {
                await action();
              }),
              new Promise((_, reject) => {
                timer = setTimeout(() => reject({ code: 'ETIMEDOUT' }), timeoutMs);
              }),
            ]);
            return { resource, status: 'OK' as const };
          } catch (cause) {
            return {
              resource,
              status: 'ERROR' as const,
              diagnostic: healthDiagnostic(resource as keyof typeof checks, cause),
            };
          } finally {
            clearTimeout(timer);
          }
        }),
      );
      const health: Health = {
        ok: results.every((result) => result.status !== 'ERROR'),
        revision,
        resources: Object.fromEntries(
          results.map(({ resource, status }) => [resource, status]),
        ) as Health['resources'],
      };
      const diagnostics = results.flatMap((result) =>
        result.diagnostic ? [result.diagnostic] : [],
      );
      let diagnosticStatus: string | undefined;
      if (diagnostics.length) {
        try {
          const result = await reportFailure(diagnostics.join('\n'));
          diagnosticStatus = result === 'file' || result === 'write-failed' ? result : 'stderr';
        } catch {
          diagnosticStatus = 'reporter-failed';
        }
      }
      return { health, diagnosticStatus };
    })().finally(() => {
      running = undefined;
    });
    return running;
  };
}
