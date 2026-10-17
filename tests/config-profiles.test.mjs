import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import {
  loadBuildConfig,
  loadConfig,
  loadAwsDeployment,
  publicConfig,
  secretNames,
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
        'capabilities',
        'demoEnabled',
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

test('guías: las entradas de HMAC de los ejemplos coinciden con los perfiles públicos', async () => {
  const rootDir = resolve(import.meta.dirname, '..');
  const guide = await readFile(resolve(rootDir, 'docs/desarrollo-local.md'), 'utf8');
  const example = JSON.parse(guide.match(/```json\s*([\s\S]*?)```/)[1]);
  const powershell = guide.match(/\$entradas = @\{([\s\S]*?)\n\}/)[1];
  const local = loadConfig({ rootDir, environment: 'dev', destination: 'local', env: {} });
  for (const name of [
    ...secretNames(local.services.auth.clientSecret),
    ...secretNames(local.demo.signingSecret),
  ]) {
    assert.ok(Object.hasOwn(example, name), `Falta ${name} en el JSON de entrada`);
    assert.ok(powershell.includes(`'${name}'`), `Falta ${name} en la entrada PowerShell`);
  }
  const remoteGuide = await readFile(resolve(rootDir, 'docs/dinahosting.md'), 'utf8');
  for (const environment of ['dev', 'main']) {
    const remote = loadConfig({ rootDir, environment, destination: 'dinahosting', env: {} });
    for (const name of secretNames(remote.demo.signingSecret))
      assert.ok(remoteGuide.includes('`' + name + '`'), `Falta ${name} en la tabla Dinahosting`);
  }
});
