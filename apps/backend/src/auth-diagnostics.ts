import { isAuthDiagnostic } from './auth-errors.js';
import { createPrivateFailureReporter } from './provider-diagnostics.js';
export type { DiagnosticResult as AuthDiagnosticResult } from './provider-diagnostics.js';

// One bounded record, stored under the same HTTP protection as the private runtime.
export function createAuthFailureReporter(
  homeDir?: string,
  output: (diagnostic: string) => void = console.error,
) {
  return createPrivateFailureReporter(
    homeDir,
    'diagnostics/auth.log',
    isAuthDiagnostic,
    '[auth/login] AUTH_DIAGNOSTIC_WRITE_FAILED',
    output,
  );
}
