import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { aws_iam as iam } from 'aws-cdk-lib';
import { loadProductMetadata, loadProductDefinition } from '@web-template-project/config';
import type {
  ProductInfrastructure,
  ProductInfrastructureContext,
} from '@web-template-project/extension-api/infra';
import type { InfraConfig } from './config.js';
export function productInfrastructure(c: InfraConfig): ProductInfrastructure {
  const metadata = loadProductMetadata(c.rootDir);
  if (!metadata) return {};
  loadProductDefinition(c.rootDir);
  return createRequire(import.meta.url)(resolve(c.rootDir, metadata.artifactDirectory, 'infra.cjs'))
    .infrastructure;
}
export function productContext(c: InfraConfig): ProductInfrastructureContext {
  return {
    project: c.project.name,
    environment: c.environment,
    account: c.aws.accountId,
    region: c.aws.region,
    stem: c.names.stem,
  };
}
export function productPermissions(
  c: InfraConfig,
  phase: 'runtime' | 'foundation' | 'application',
) {
  const permissions = productInfrastructure(c).permissions?.(productContext(c))?.[phase] ?? [];
  return permissions.map((permission) => {
    if (
      !permission.actions.length ||
      !permission.resources.length ||
      permission.actions.some((action) => !/^[a-z0-9-]+:[A-Za-z*]+$/.test(action))
    )
      throw new Error('PRODUCT_IAM_INVALID');
    for (const resource of permission.resources) {
      const match = resource.match(/^arn:aws:([^:]+):([^:]*):([^:]*):(.+)$/);
      if (
        !match ||
        (match[2] && match[2] !== c.aws.region) ||
        (match[3] && match[3] !== c.aws.accountId) ||
        !(
          match[4]!.startsWith(c.names.stem) ||
          match[4]!.includes('/' + c.names.stem) ||
          match[4]!.includes(`/${c.project.name}/${c.environment}/`)
        )
      )
        throw new Error('PRODUCT_IAM_OUTSIDE_PROJECT');
    }
    return new iam.PolicyStatement({
      actions: permission.actions,
      resources: permission.resources,
    });
  });
}
