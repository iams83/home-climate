import {
  createPrivateFailureReporter,
  isProviderDiagnostic,
  providerErrorCode,
} from './provider-diagnostics.js';

const stages = {
  secrets: 'HEALTH_SECRETS_UNAVAILABLE',
  files: 'HEALTH_FILES_UNAVAILABLE',
  database: 'HEALTH_DATABASE_UNAVAILABLE',
  auth: 'HEALTH_AUTH_UNAVAILABLE',
} as const;

export function healthDiagnostic(resource: keyof typeof stages, cause: unknown) {
  const code = providerErrorCode(cause);
  return `[health/check] ${stages[resource]}${code ? ' ' + code : ''}`;
}

export function createHealthFailureReporter(
  homeDir?: string,
  output: (diagnostic: string) => void = console.error,
) {
  return createPrivateFailureReporter(
    homeDir,
    'diagnostics/health.log',
    (value) => {
      const lines = value.split('\n');
      return (
        lines.length <= 4 &&
        lines.every((line) => isProviderDiagnostic(line, '[health/check]', Object.values(stages)))
      );
    },
    '[health/check] HEALTH_DIAGNOSTIC_WRITE_FAILED',
    output,
  );
}
