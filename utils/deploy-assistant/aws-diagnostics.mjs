import { LocalError } from './local-runtime.mjs';

export const diagnosticCodes = new Set([
  'ACCESS_DENIED',
  'SESSION_EXPIRED',
  'NO_CREDENTIALS',
  'TIMEOUT',
  'NETWORK',
  'THROTTLED',
  'VALIDATION_ERROR',
  'CLI_NOT_FOUND',
  'COMMAND_FAILED',
]);
export const diagnosticOperations = new Set([
  'GetTemplate',
  'DescribeStacks',
  'DescribeStackEvents',
  'CdkDeploy',
  'GetParameter',
  'GetHostedZone',
]);

// Classify locally; raw AWS/CDK messages can contain property values and never cross this boundary.
export function awsDiagnostic(cause, operation) {
  if (!diagnosticOperations.has(operation)) throw new Error('Operación de diagnóstico no válida');
  const details = typeof cause?.stderr === 'string' ? cause.stderr : '';
  const code =
    cause?.code === 'ENOENT'
      ? 'CLI_NOT_FOUND'
      : cause?.killed || cause?.signal || /timed? out|timeout/i.test(details)
        ? 'TIMEOUT'
        : /AccessDenied|not authorized|UnauthorizedOperation/i.test(details)
          ? 'ACCESS_DENIED'
          : /ExpiredToken|InvalidClientTokenId|SSO.*(?:expired|invalid|token|session)|UnauthorizedException/i.test(
                details,
              )
            ? 'SESSION_EXPIRED'
            : /Unable to locate credentials|NoCredentials/i.test(details)
              ? 'NO_CREDENTIALS'
              : /Could not connect|SSL validation|certificate verify|EndpointConnection|Could not resolve|ConnectionError/i.test(
                    details,
                  )
                ? 'NETWORK'
                : /Throttl|TooManyRequests/i.test(details)
                  ? 'THROTTLED'
                  : /ValidationError|ValidationException/i.test(details)
                    ? 'VALIDATION_ERROR'
                    : 'COMMAND_FAILED';
  return {
    operation,
    code,
    ...(Number.isSafeInteger(cause?.code) ? { exitCode: cause.code } : {}),
  };
}

export function awsQueryError(cause, operation, label) {
  const diagnostic = awsDiagnostic(cause, operation);
  const hints = {
    ACCESS_DENIED: `Falta acceso a ${operation === 'GetParameter' ? 'ssm' : operation === 'GetHostedZone' ? 'route53' : 'cloudformation'}:${operation} con el perfil seleccionado.`,
    SESSION_EXPIRED:
      'La sesión AWS ha caducado o no es válida. Renuévala desde tu terminal privada.',
    NO_CREDENTIALS: 'El perfil seleccionado no tiene credenciales disponibles.',
    TIMEOUT: 'La consulta superó el tiempo permitido.',
    NETWORK: 'Revisa la conexión, proxy y certificados.',
    THROTTLED: 'AWS ha limitado temporalmente las consultas.',
    VALIDATION_ERROR: 'AWS ha rechazado la consulta al recurso indicado.',
    CLI_NOT_FOUND: 'No se encuentra AWS CLI. Revisa su instalación.',
    COMMAND_FAILED: 'Revisa el perfil, permisos y conexión desde tu terminal privada.',
  };
  const error = new LocalError(
    `${label} ${hints[diagnostic.code]} [${operation}: ${diagnostic.code}] Vuelve a consultar el estado; no repitas el despliegue.`,
  );
  error.diagnostic = diagnostic;
  return error;
}
