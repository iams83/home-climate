import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import {
  loadBuildConfig,
  loadConfig,
  loadAwsDeployment,
  publicConfig,
} from '../packages/config/dist/index.js';

// Validate the versioned public installation as well as the isolated protocol fixtures.
// Loading configuration does not open providers, secret envelopes or private profiles.
test('perfiles versionados: configuración válida y dominio AWS derivado del proyecto y la zona', () => {
  const rootDir = resolve(import.meta.dirname, '..');
  for (const environment of ['dev', 'main']) {
    const options = { rootDir, environment, env: {} };
    const { project } = loadBuildConfig(options);
    const aws = loadAwsDeployment(options);
    assert.equal(
      new URL(aws.raw.app.publicUrl).hostname,
      `${project.name}${environment === 'dev' ? '-dev' : ''}.${aws.infrastructure.aws.dns.zoneName}`,
    );
    const catalog = {
      project: project.name,
      environment,
      destination: 'aws',
      resources: {
        database: { table: 'fixture-table' },
        files: { bucket: 'fixture-bucket' },
        secrets: { application: 'fixture-secret' },
        auth: { issuer: 'https://identity.example.invalid/pool', clientId: 'fixture-client' },
      },
    };
    for (const destination of ['local', 'dinahosting', 'aws']) {
      const config = loadConfig({
        ...options,
        destination,
        ...(destination === 'aws' ? { catalog } : {}),
      });
      assert.deepEqual(Object.keys(publicConfig(config)).sort(), [
        'apiBase',
        'authProvider',
        'basePath',
        'destination',
        'environment',
        'project',
      ]);
      assert.equal(config.project.name, project.name);
      assert.equal(config.deployment.environment, environment);
      assert.equal(config.deployment.destination, destination);
    }
  }
});
