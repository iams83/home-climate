import { loadAwsDeployment, type LoadOptions } from '@web-template-project/config';
export function infrastructureConfig(options: LoadOptions = {}) {
  const c = loadAwsDeployment(options),
    aws = c.infrastructure.aws,
    stem = `${c.project.name}-${c.environment}`;
  const rawApp = c.raw.app as { publicUrl: string; basePath: string };
  const publicUrl = new URL(rawApp.publicUrl);
  const names = {
    stem,
    platform: `${stem}-platform`,
    foundation: `${stem}-foundation`,
    certificate: `${stem}-certificate`,
    application: `${stem}-application`,
    table: `${stem}-documents-v2`,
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
export function awsRuntimeConfiguration(c: InfraConfig) {
  return {
    deployment: { environment: c.environment, destination: 'aws' },
    configuration: Object.fromEntries(
      Object.entries(c.raw).filter(([key]) => !['infrastructure', 'deployment'].includes(key)),
    ),
  };
}
export function roleArn(c: InfraConfig, layer: string, type: 'deploy' | 'execution') {
  return `arn:aws:iam::${c.aws.accountId}:role/${c.project.name}/${c.environment}/deployment/${c.names.stem}-${layer}-${type}`;
}
export function runtimeBoundaryArn(c: InfraConfig) {
  return `arn:aws:iam::${c.aws.accountId}:policy/${c.project.name}/${c.environment}/${c.names.stem}-runtime-boundary`;
}
