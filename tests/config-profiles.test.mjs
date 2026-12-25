import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { readFile, writeFile, copyFile } from 'node:fs/promises';
import { parse, stringify } from 'yaml';
import {
  loadBuildConfig,
  loadConfig,
  loadAwsDeployment,
  publicConfig,
  secretNames,
  loadEnabledDestinations,
} from '../packages/config/dist/index.js';
import { configurationFixture } from './config-fixture.mjs';
import { configurationFilesFor } from '../scripts/release-config.mjs';
import { createRuntimeConfiguration } from '../utils/deploy-assistant/runtime-configuration.mjs';
const sourceRoot = resolve(import.meta.dirname, '..');
const templateRoot = await configurationFixture({ after });
const templateDestinations = loadEnabledDestinations({ rootDir: sourceRoot, env: {} });
const baseConfig = parse(await readFile(resolve(sourceRoot, 'config/base.yaml'), 'utf8'));
for (const destination of ['local', 'dinahosting', 'aws'])
  if (!templateDestinations.includes(destination)) {
    baseConfig.destinations ??= {};
    baseConfig.destinations[destination] = {
      ...baseConfig.destinations[destination],
      enable: false,
    };
  }
await writeFile(resolve(templateRoot, 'config/base.yaml'), stringify(baseConfig));
for (const file of [
  ...configurationFilesFor(templateDestinations).filter((file) => file !== 'base.yaml'),
  ...['dev', 'main'].flatMap((environment) =>
    templateDestinations.map((destination) => `deployments/${environment}/${destination}.yaml`),
  ),
])
  await copyFile(resolve(sourceRoot, 'config', file), resolve(templateRoot, 'config', file));

// Validate the versioned public installation as well as the isolated protocol fixtures.
// Loading configuration does not open providers, secret envelopes or private profiles.
test('perfiles versionados: configuración válida y dominio AWS derivado del proyecto y la zona', () => {
  const rootDir = resolve(import.meta.dirname, '..');
  for (const environment of ['dev', 'main']) {
    const options = { rootDir, environment, env: {} };
    const { project } = loadBuildConfig(options);
    const destinations = loadEnabledDestinations(options);
    if (destinations.includes('aws')) {
      const aws = loadAwsDeployment(options);
      assert.equal(
        new URL(aws.raw.app.publicUrl).hostname,
        `${project.name}${environment === 'dev' ? '-dev' : ''}.${aws.infrastructure.aws.dns.zoneName}`,
      );
    }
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
    for (const destination of destinations) {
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
        ...(config.product ? ['product'] : []),
        'project',
      ]);
      assert.equal(config.project.name, project.name);
      assert.equal(config.deployment.environment, environment);
      assert.equal(config.deployment.destination, destination);
    }
  }
});

test('inventario versionado: una referencia HMAC común y Google directo acotado a AWS main', async () => {
  const editor = createRuntimeConfiguration({ root: templateRoot });
  const { references, referenceWarnings } = await editor.secretReferences({ branch: 'main' });
  const byName = new Map(references.map(({ name, usages }) => [name, usages]));
  assert.deepEqual(referenceWarnings, []);
  assert.deepEqual(
    byName.get('global.demo.signingKey'),
    ['dev', 'main'].flatMap((environment) =>
      templateDestinations.map((destination) => ({ destination, environment })),
    ),
  );
  if (!templateDestinations.includes('aws')) return;
  const main = [{ destination: 'aws', environment: 'main' }];
  const clientIdName = 'aws.main.google.clientId';
  const { raw } = loadAwsDeployment({ rootDir: templateRoot, environment: 'main', env: {} });
  const clientIdReferences = secretNames(raw.services.auth.clientId);
  assert.deepEqual(clientIdReferences, clientIdReferences.length ? [clientIdName] : []);
  assert.deepEqual(byName.get(clientIdName), clientIdReferences.length ? main : undefined);
  assert.deepEqual(byName.get('aws.main.google.clientSecret'), main);
  assert.equal(byName.has('aws.dev.google.clientId'), false);
  assert.equal(byName.has('aws.dev.google.clientSecret'), false);
});

test('guías: las entradas de HMAC de los ejemplos coinciden con los perfiles públicos habilitados', async () => {
  const rootDir = resolve(import.meta.dirname, '..');
  if (templateDestinations.includes('local')) {
    const guide = await readFile(resolve(rootDir, 'docs/desarrollo-local.md'), 'utf8');
    const example = JSON.parse(guide.match(/```json\s*([\s\S]*?)```/)[1]);
    const powershell = guide.match(/\$entradas = @\{([\s\S]*?)\n\}/)[1];
    const local = loadConfig({
      rootDir: templateRoot,
      environment: 'dev',
      destination: 'local',
      env: {},
    });
    for (const name of [
      ...secretNames(local.services.auth.clientSecret),
      ...secretNames(local.demo.signingSecret),
    ]) {
      assert.ok(Object.hasOwn(example, name), `Falta ${name} en el JSON de entrada`);
      assert.ok(powershell.includes(`'${name}'`), `Falta ${name} en la entrada PowerShell`);
    }
  }
  if (!templateDestinations.includes('dinahosting')) return;
  const remoteGuide = await readFile(resolve(rootDir, 'docs/dinahosting.md'), 'utf8');
  for (const environment of ['dev', 'main']) {
    const remote = loadConfig({
      rootDir: templateRoot,
      environment,
      destination: 'dinahosting',
      env: {},
    });
    for (const name of secretNames(remote.demo.signingSecret))
      assert.ok(remoteGuide.includes('`' + name + '`'), `Falta ${name} en la tabla Dinahosting`);
  }
});
