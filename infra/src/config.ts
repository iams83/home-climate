import { loadInfrastructure, type LoadOptions } from '@web-template-project/config';
export function infrastructureConfig(options: LoadOptions = {}) {
  const c = loadInfrastructure(options),
    aws = c.infrastructure.aws,
    stem = `${c.project.name}-${c.environment}`;
  const other = loadInfrastructure({
    ...options,
    environment: c.environment === 'dev' ? 'main' : 'dev',
    catalog: undefined,
    env: {
      ...(options.env ?? process.env),
      WEB_TEMPLATE_RESOURCES: undefined,
      WEB_TEMPLATE_RESOURCES_FILE: undefined,
    },
  });
  if (
    other.project.name !== c.project.name ||
    other.infrastructure.aws.accountId !== aws.accountId ||
    other.infrastructure.aws.region !== aws.region
  )
    throw new Error('dev y main deben compartir proyecto, cuenta AWS y región');
  if (stem.length > 32)
    throw new Error(
      'El prefijo proyecto-entorno supera 32 caracteres: elige un nombre Unix más corto.',
    );
  const rawApp = c.raw.app as { publicUrl: string; basePath: string };
  const publicUrl = new URL(rawApp.publicUrl);
  if (rawApp.basePath !== '/' || publicUrl.pathname !== '/' || publicUrl.protocol !== 'https:')
    throw new Error('El despliegue CloudFront inicial requiere HTTPS en la raíz del dominio.');
  if (
    publicUrl.hostname !==
    `${c.project.name}${c.environment === 'dev' ? '-dev' : ''}.${aws.dns.zoneName}`
  )
    throw new Error('publicUrl no coincide con el subdominio de proyecto y entorno configurado');
  const names = {
    stem,
    platform: `${stem}-platform`,
    foundation: `${stem}-foundation`,
    certificate: `${stem}-certificate`,
    application: `${stem}-application`,
    table: `${stem}-records`,
    files: `${stem}-files-${aws.accountId}`,
    web: `${stem}-web-${aws.accountId}`,
    artifacts: `${stem}-artifacts-${aws.accountId}`,
    secret: `${stem}-secrets`,
    tools: `${stem}-tools`,
    backend: `${stem}-backend`,
    hostname: publicUrl.hostname,
  };
  return { ...c, aws, names };
}
export type InfraConfig = ReturnType<typeof infrastructureConfig>;
export function roleArn(c: InfraConfig, layer: string, type: 'deploy' | 'execution') {
  return `arn:aws:iam::${c.aws.accountId}:role/${c.project.name}/${c.environment}/deployment/${c.names.stem}-${layer}-${type}`;
}
export function runtimeBoundaryArn(c: InfraConfig) {
  return `arn:aws:iam::${c.aws.accountId}:policy/${c.project.name}/${c.environment}/${c.names.stem}-runtime-boundary`;
}
