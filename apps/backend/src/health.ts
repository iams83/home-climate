import { collectSecretReferences, type Config } from '@web-template-project/config';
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
  const checks = {
    secrets: () => services.secrets.check([...names]),
    files: config.services.files.provider === 'none' ? undefined : () => services.files.check(),
    database:
      config.services.database.provider === 'none'
        ? undefined
        : () => services.repository.get({ partition: 'health', sort: 'database' }),
    auth: config.services.auth.provider === 'none' ? undefined : () => provider!.check(),
  };
  type Resource = keyof typeof checks;
  type HealthResult = { health: Health; diagnosticStatus?: string };
  type Attempt = { work: Promise<unknown>; timedOut: boolean };
  const attempts = new Map<Resource, Attempt>();
  let running: Promise<HealthResult> | undefined;
  let recent: { result: HealthResult; expiresAt: number } | undefined;

  async function probe(resource: Resource) {
    const action = checks[resource];
    if (!action) return { resource, status: 'DISABLED' as const };
    let attempt = attempts.get(resource);
    if (!attempt) {
      attempt = {
        work: Promise.resolve()
          .then<unknown>(action)
          .finally(() => attempts.delete(resource)),
        timedOut: false,
      };
      attempts.set(resource, attempt);
    }
    const active = attempt;
    const timeout = { code: 'ETIMEDOUT' };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (active.timedOut) throw timeout;
      await Promise.race([
        active.work,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            active.timedOut = true;
            reject(timeout);
          }, timeoutMs);
        }),
      ]);
      return { resource, status: 'OK' as const };
    } catch (cause) {
      return { resource, status: 'ERROR' as const, diagnostic: healthDiagnostic(resource, cause) };
    } finally {
      clearTimeout(timer);
    }
  }

  return () => {
    if (recent && recent.expiresAt > Date.now()) return Promise.resolve(recent.result);
    running ??= (async () => {
      const results = await Promise.all((Object.keys(checks) as Resource[]).map(probe));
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
      const result = { health, diagnosticStatus };
      recent = { result, expiresAt: Date.now() + 1000 };
      return result;
    })().finally(() => {
      running = undefined;
    });
    return running;
  };
}
