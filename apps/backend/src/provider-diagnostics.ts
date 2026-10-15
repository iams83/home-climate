import { resolve } from 'node:path';
import { DiskFiles } from './files.js';

export type DiagnosticResult = 'file' | 'stderr' | 'write-failed';
export type FailureReporter = (
  diagnostic: string,
) => void | DiagnosticResult | Promise<void | DiagnosticResult>;

const codes = new Set([
  'ENOENT',
  'EACCES',
  'EPERM',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
  'ER_ACCESS_DENIED_ERROR',
  'ER_BAD_DB_ERROR',
  'ER_DBACCESS_DENIED_ERROR',
  'ER_TABLEACCESS_DENIED_ERROR',
  'ER_NO_SUCH_TABLE',
  'ER_GET_CONNECTION_TIMEOUT',
]);

export function isProviderDiagnostic(value: string, prefix: string, stages: readonly string[]) {
  const [actualPrefix, stage, code, ...rest] = value.split(' ');
  return (
    actualPrefix === prefix &&
    stage !== undefined &&
    stages.includes(stage) &&
    (code === undefined || codes.has(code)) &&
    rest.length === 0
  );
}

// Only predefined identifiers reach logs; exception messages, URIs and payloads do not.
export function providerErrorCode(cause: unknown): string {
  let code = '';
  const seen = new Set<unknown>();
  const pending: unknown[] = [cause];
  for (let count = 0; pending.length && count < 12; count++) {
    const error = pending.shift();
    if (!error || typeof error !== 'object' || seen.has(error)) continue;
    seen.add(error);
    try {
      const item = error as { code?: unknown; cause?: unknown; errors?: unknown };
      if (typeof item.code === 'string' && codes.has(item.code)) code = item.code;
      pending.push(item.cause);
      if (Array.isArray(item.errors)) pending.push(...item.errors.slice(0, 3));
    } catch {
      /* Untrusted exception metadata must not prevent the generic response. */
    }
  }
  return code;
}

// One bounded record per check, under the same HTTP protection as the private runtime.
export function createPrivateFailureReporter(
  homeDir: string | undefined,
  file: string,
  validate: (diagnostic: string) => boolean,
  writeFailure: string,
  output: (diagnostic: string) => void = console.error,
): FailureReporter {
  const files = homeDir ? new DiskFiles(resolve(homeDir, '.local')) : undefined;
  function report(diagnostic: string) {
    try {
      output(diagnostic);
    } catch {
      // A broken stderr must not change the API response or prevent the private record.
    }
  }
  return async (diagnostic: string) => {
    if (!validate(diagnostic)) return;
    report(diagnostic);
    if (!files) return 'stderr';
    try {
      await files.put(file, Buffer.from(`${new Date().toISOString()} ${diagnostic}\n`));
      return 'file';
    } catch {
      report(writeFailure);
      return 'write-failed';
    }
  };
}
