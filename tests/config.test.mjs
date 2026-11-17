import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  loadConfig,
  loadBuildConfig,
  loadEnabledDestinations,
  loadAwsDeployment,
  mergeLayers,
  publicConfig,
  secretNames,
  runtimeSnapshot,
  resolveReferences,
} from '../packages/config/dist/index.js';
import { mkdtemp, cp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { configurationFixture } from './config-fixture.mjs';
const root = await configurationFixture({ after });

test('destinos: habilitados por defecto, ligados a las capas base y sin sustituir el destino de runtime', () => {
  const options = { rootDir: root, env: {}, environment: 'dev' };
  const base = resolve(root, 'config/base.yaml');
  const productBase = resolve(root, 'product/config/base.yaml');
  const settings = (destinations) =>
    JSON.stringify({ schemaVersion: 1, project: { name: 'fixture' }, destinations });
  const onlyAws = {
    ...options,
    layerContents: {
      [base]: settings({ local: { enable: false }, dinahosting: { enable: false } }),
    },
  };
  assert.deepEqual(loadEnabledDestinations(options), ['local', 'dinahosting', 'aws']);
  assert.deepEqual(loadEnabledDestinations(onlyAws), ['aws']);
  assert.equal(loadBuildConfig(onlyAws).destination, 'aws');
  for (const environment of ['dev', 'main'])
    assert.throws(
      () =>
        loadConfig({
          ...onlyAws,
          environment,
          env: { WEB_TEMPLATE_RUNTIME_CONFIGURATION: 'unreadable snapshot' },
        }),
      { code: 'DESTINATION_DISABLED' },
    );
  assert.throws(() => loadBuildConfig({ ...onlyAws, destination: 'local' }), {
    code: 'DESTINATION_DISABLED',
  });
  const product = {
    ...onlyAws,
    productDefinition: { destinations: ['aws', 'local'] },
    layerContents: {
      ...onlyAws.layerContents,
      [productBase]: settings({ local: { enable: true } }),
    },
  };
  assert.deepEqual(loadEnabledDestinations(product), ['local', 'aws']);
  assert.deepEqual(
    loadEnabledDestinations({ ...product, productDefinition: { destinations: ['aws'] } }),
    ['aws'],
  );
  const allDisabled = {
    ...options,
    layerContents: {
      [base]: settings(
        Object.fromEntries(
          ['local', 'dinahosting', 'aws'].map((name) => [name, { enable: false }]),
        ),
      ),
    },
  };
  assert.throws(() => loadBuildConfig(allDisabled), { code: 'DESTINATION_DISABLED' });
  assert.throws(() => loadAwsDeployment(allDisabled), { code: 'DESTINATION_DISABLED' });
  assert.throws(
    () =>
      loadEnabledDestinations({
        ...options,
        layerContents: { [base]: settings({ aws: { enable: 'false' } }) },
      }),
    /destinations\.aws\.enable/,
  );
  assert.throws(
    () =>
      loadConfig({
        ...options,
        layerContents: {
          [resolve(root, 'config/environments/dev.yaml')]: settings({ local: { enable: false } }),
        },
      }),
    /solo se declara en las capas base/,
  );
  assert.equal(
    Object.hasOwn(runtimeSnapshot(loadConfig(options)).configuration, 'destinations'),
    false,
  );
});

test('browser origins are exact, retained in runtime snapshots and private to the backend', () => {
  const load = (additionalOrigins, destination = 'local') =>
    loadConfig({
      rootDir: root,
      environment: 'dev',
      destination,
      env: {},
      layerContents: {
        [resolve(root, 'config/environments/dev.yaml')]: JSON.stringify({
          app: { additionalOrigins },
        }),
      },
    });
  const allowed = ['http://192.168.0.1:3000', 'https://panel.example.test'];
  const config = load(allowed);
  assert.deepEqual(config.app.additionalOrigins, allowed);
  assert.equal(config.app.origin, 'http://localhost:3000');
  const snapshot = runtimeSnapshot(config);
  assert.deepEqual(snapshot.configuration.app.additionalOrigins, allowed);
  assert.deepEqual(
    loadConfig({
      rootDir: root,
      environment: 'dev',
      destination: 'local',
      env: { WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(snapshot) },
    }).app.additionalOrigins,
    allowed,
  );
  assert.doesNotMatch(JSON.stringify(publicConfig(config)), /additionalOrigins|192\.168/);
  for (const origin of [
    '*',
    'null',
    '//192.168.0.1:3000',
    'ws://192.168.0.1:3000',
    'http://192.168.0.1:3000/',
    'https://panel.example.test/path',
    'https://panel.example.test?query',
    'https://panel.example.test#fragment',
    'https://user:password@panel.example.test',
    'https://*.example.test',
  ])
    assert.throws(() => load([origin]), /additionalOrigins/);
  assert.throws(() => load(allowed, 'dinahosting'), /HTTPS/);
  assert.deepEqual(load(['https://panel.example.test'], 'dinahosting').app.additionalOrigins, [
    'https://panel.example.test',
  ]);
});

test('SFTP: infraestructura anidada, referencias privadas y contexto deployment sin acceso de publicación', () => {
  const mount = resolve(root, 'config/deployments/dev/dinahosting.yaml');
  const infrastructure = {
    provider: 'sftp_copy',
    sftp: {
      url: 'sftp://${secret.publish.user}@example.invalid/${config.project.name}',
      password: '${secret.publish.password}',
      fingerprint: '${secret.publish.fingerprint}',
    },
  };
  const options = { rootDir: root, environment: 'dev', destination: 'dinahosting', env: {} };
  const load = (patch) =>
    loadConfig({
      ...options,
      layerContents: {
        [mount]: JSON.stringify({
          app: { publicUrl: 'https://example.invalid/demo', homeDir: '/srv/demo' },
          ...patch,
        }),
      },
    });
  const config = load({ infrastructure });
  assert.deepEqual(config.infrastructure, {
    ...infrastructure,
    sftp: {
      ...infrastructure.sftp,
      url: 'sftp://${secret.publish.user}@example.invalid/web-template-project',
    },
  });
  assert.deepEqual(config.deployment, { environment: 'dev', destination: 'dinahosting' });
  assert.equal(runtimeSnapshot(config).configuration.infrastructure, undefined);
  assert.doesNotMatch(JSON.stringify(publicConfig(config)), /publish\.|sftp_copy|infrastructure/);
  for (const patch of [
    {
      deployment: {
        provider: 'sftp_copy',
        url: 'sftp://fixture@example.invalid/app',
        password: 'fixture-password',
        fingerprint: 'fixture-fingerprint',
      },
    },
    { infrastructure: { provider: 'sftp_copy' } },
    { infrastructure: { sftp: infrastructure.sftp } },
    { infrastructure: { provider: 'sftp_copy', sftp: { password: '${secret.publish.password}' } } },
    { infrastructure: { ...infrastructure, password: 'fixture-password' } },
  ])
    assert.throws(() => load(patch), /Configuración inválida/);
  for (const field of [
    'infrastructure.provider',
    'infrastructure.aws.region',
    'deployment.environment',
  ])
    assert.throws(
      () => resolveReferences('${secret.publish.password}', {}, false, field),
      /Referencia de secreto no admitida/,
    );
  assert.deepEqual(mergeLayers({ provider: 'other', aws: {} }, infrastructure), infrastructure);
});

test('contexto y URLs calculadas: una ubicación canónica, referencias y snapshot estricto', () => {
  const privateFile = resolve(root, 'fixture-context-tree.yaml');
  const options = { rootDir: root, environment: 'dev', destination: 'local', env: {} };
  const c = loadConfig({
    ...options,
    privateFile,
    layerContents: {
      [privateFile]:
        'app:\n  publicUrl: http://localhost:4100/demo\nservices:\n  auth:\n    clientId: ${deployment.environment}-${deployment.destination}-${config.deployment.environment}-${config.app.origin}${config.app.apiBase}\n',
    },
  });
  assert.deepEqual(c.deployment, { environment: 'dev', destination: 'local' });
  assert.equal(c.app.origin, 'http://localhost:4100');
  assert.equal(c.app.apiBase, '/demo/api');
  assert.equal(c.services.auth.clientId, 'dev-local-dev-http://localhost:4100/demo/api');
  for (const field of ['environment', 'destination', 'deploymentId', 'origin', 'apiBase'])
    assert.equal(Object.hasOwn(c, field), false);
  const snapshot = runtimeSnapshot(c);
  assert.equal(snapshot.environment, undefined);
  assert.equal(snapshot.destination, undefined);
  assert.deepEqual(snapshot.deployment, c.deployment);
  const reload = (s) =>
    loadConfig({ ...options, env: { WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(s) } });
  assert.deepEqual(reload(snapshot).deployment, c.deployment);
  const old = structuredClone(snapshot);
  old.environment = old.deployment.environment;
  old.destination = old.deployment.destination;
  delete old.deployment;
  delete old.configuration.app.origin;
  delete old.configuration.app.apiBase;
  assert.throws(() => reload(old), /metadatos inválidos/);
  for (const field of ['origin', 'apiBase']) {
    const altered = structuredClone(snapshot);
    altered.configuration.app[field] = 'http://fixture.invalid';
    assert.throws(() => reload(altered), new RegExp(`app.${field}: el snapshot no coincide`));
  }
  const altered = structuredClone(snapshot);
  altered.deployment.environment = 'main';
  assert.throws(() => reload(altered), /otro entorno\/destino/);
  assert.throws(
    () =>
      loadConfig({
        ...options,
        layerContents: {
          [resolve(root, 'config/deployments/dev/local.yaml')]: 'deployment: null\n',
        },
      }),
    /deployment: invalid_type/,
  );
  altered.deployment.environment = 'dev';
  altered.environment = 'main';
  assert.throws(() => reload(altered), /metadatos inválidos/);
  for (const field of ['origin', 'apiBase'])
    assert.throws(
      () =>
        resolveReferences('${config.app.' + field + '}', {
          config: {
            app: { publicUrl: 'http://localhost/${config.app.' + field + '}', apiPath: '/api' },
          },
        }),
      /Referencia circular/,
    );
});

test('contexto y URLs calculadas: sobrescrituras prohibidas en las cinco capas de todos los destinos', () => {
  const privateFile = resolve(root, 'fixture-context-readonly.yaml');
  for (const destination of ['local', 'dinahosting', 'aws'])
    for (const path of [
      'config/base.yaml',
      'config/environments/dev.yaml',
      `config/destinations/${destination}.yaml`,
      `config/deployments/dev/${destination}.yaml`,
      'fixture-context-readonly.yaml',
    ])
      for (const [section, field] of [
        ['deployment', 'environment'],
        ['deployment', 'destination'],
        ['app', 'origin'],
        ['app', 'apiBase'],
      ])
        assert.throws(
          () =>
            loadConfig({
              rootDir: root,
              environment: 'dev',
              destination,
              privateFile,
              env: {},
              layerContents: {
                [resolve(root, path)]: `${section}:\n  ${field}: null\n`,
                ...(resolve(root, path) !== privateFile ? { [privateFile]: '{}\n' } : {}),
              },
            }),
          new RegExp(`${section}.${field}: solo lectura`),
        );
});

test('AWS: resuelve referencias de configuración al validar dominio y callbacks de CDK', () => {
  const privateFile = resolve(root, 'fixture-aws-graph.yaml');
  const options = { rootDir: root, environment: 'dev', env: {} };
  const baseline = loadAwsDeployment(options);
  const c = loadAwsDeployment({
    ...options,
    privateFile,
    layerContents: {
      [privateFile]:
        'app:\n  publicUrl: https://${config.project.name}-dev.${config.infrastructure.aws.dns.zoneName}\ninfrastructure:\n  aws:\n    cognitoCallbacks:\n      - ${config.app.publicUrl}/api/auth/callback\n',
    },
  });
  assert.equal(c.raw.app.publicUrl, baseline.raw.app.publicUrl);
  assert.deepEqual(c.infrastructure.aws.cognitoCallbacks, [
    baseline.raw.app.publicUrl + '/api/auth/callback',
  ]);
});

test('AWS: el secreto debe coincidir con el recurso y los permisos CDK en dev/main', () => {
  for (const environment of ['dev', 'main']) {
    const expectedName = `web-template-project-${environment}-secrets`;
    const arn = `arn:aws:secretsmanager:eu-west-1:000000000000:secret:${expectedName}-Ab12Cd`;
    const privateFile = resolve(root, 'fixture-aws-secret-id.yaml');
    const options = { rootDir: root, environment, env: {}, privateFile };
    const load = (secretId, extra = {}) =>
      loadAwsDeployment({
        ...options,
        ...extra,
        layerContents: {
          [privateFile]: `services:\n  secrets:\n    secretId: '${secretId}'\n`,
        },
      });
    for (const secretId of [
      '${resources.secrets.application}',
      '${project.name}-${deployment.environment}-secrets',
      '${config.project.name}-${deployment.environment}-secrets',
      expectedName,
      arn,
    ]) {
      assert.doesNotThrow(() => load(secretId));
      assert.doesNotThrow(() =>
        load(secretId, {
          catalog: {
            project: 'web-template-project',
            environment,
            destination: 'aws',
            resources: { secrets: { application: 'tentative-preview-secrets' } },
          },
        }),
      );
    }
    for (const secretId of [
      'web-template-project/main/config',
      `web-template-project-${environment === 'dev' ? 'main' : 'dev'}-secrets`,
      'another-project-dev-secrets',
      arn.replace('eu-west-1', 'us-east-1'),
      arn.replace('000000000000', '111122223333'),
      arn.slice(0, -1),
      arn + 'extra',
    ])
      assert.throws(
        () => load(secretId),
        (error) => {
          assert.match(error.message, /services\.secrets\.secretId:.*permisos CDK/);
          assert.ok(error.message.includes('${resources.secrets.application}'));
          assert.ok(!error.message.includes(secretId));
          return true;
        },
      );
  }
});

test('entorno: solo deployment.environment, sin alias plano incluso en snapshots', () => {
  assert.throws(
    () => resolveReferences('${environment}', { environment: 'dev' }),
    /Referencia no permitida: environment/,
  );
  for (const environment of ['dev', 'main']) {
    const options = { rootDir: root, environment, env: {} };
    const config = loadConfig(options);
    const snapshot = runtimeSnapshot(config);
    snapshot.configuration.services.auth.clientId = '${environment}';
    assert.throws(
      () =>
        loadConfig({
          ...options,
          env: { WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(snapshot) },
        }),
      /Referencia no permitida: environment/,
    );
  }
});

test('config.*: cadenas, valores finales, números y booleanos conservan sus tipos', () => {
  const config = {
    a: '${config.b}/files',
    b: '${config.c}',
    c: '${deployment.environment}',
    n: 3000,
    bool: false,
  };
  const context = { config, deployment: { environment: 'dev' } };
  assert.equal(resolveReferences('${config.a}', context), 'dev/files');
  assert.equal(resolveReferences('${config.n}', context), 3000);
  assert.equal(resolveReferences('${config.bool}', context), false);
  assert.equal(resolveReferences('${config.app.basePath}', { config: { app: {} } }), '/');
  assert.throws(
    () =>
      resolveReferences('${config.app.basePath}', {
        config: { app: { publicUrl: 'http://localhost/${config.app.basePath}' } },
      }),
    /Referencia circular/,
  );
  assert.equal(
    resolveReferences('port=${config.n}; flag=${config.bool}', context),
    'port=3000; flag=false',
  );
  const privateFile = resolve(root, 'fixture-graph.yaml');
  const c = loadConfig({
    rootDir: root,
    environment: 'dev',
    env: {},
    privateFile,
    layerContents: {
      [privateFile]:
        'runtime:\n  port: 4100\napp:\n  publicUrl: http://localhost:${config.runtime.port}/demo\nservices:\n  files:\n    directory: ${config.app.basePath}/files\n  auth:\n    clientId: file\n  secrets:\n    provider: ${config.services.auth.clientId}\n    keyEnv: FIXTURE_KEY\n',
    },
  });
  assert.equal(c.app.apiBase, '/demo/api');
  assert.equal(c.services.files.directory, resolve('/demo/files'));
  assert.equal(c.services.secrets.provider, 'file');
  assert.equal(c.services.secrets.file, resolve(root, '.local/dev/local/secrets.enc.json'));
});

test('config.*: ciclos, campos ausentes, mapas y claves reservadas fallan sin mostrar valores', () => {
  for (const [config, expression, pattern] of [
    [{ a: '${config.b}', b: '${config.a}' }, '${config.a}', /Referencia circular/],
    [{ a: '${config.a}' }, '${config.a}', /Referencia circular/],
    [{ a: 'fixture-value' }, '${config.missing}', /Referencia sin resolver: config.missing/],
    [{ a: { private: 'fixture-private' } }, '${config.a}', /Referencia no escalar/],
    [{}, '${config.__proto__.x}', /Referencia no permitida/],
  ])
    assert.throws(
      () => resolveReferences(expression, { config }),
      (error) =>
        pattern.test(error.message) && !/fixture-value|fixture-private/.test(error.message),
    );
  const expansion = { v0: 'abcdefgh' };
  for (let n = 1; n < 20; n++)
    expansion['v' + n] = '${config.v' + (n - 1) + '}${config.v' + (n - 1) + '}';
  assert.throws(
    () => resolveReferences('${config.v19}', { config: expansion }),
    /demasiado compleja/,
  );
});

test('config.*: las referencias indirectas a secretos siguen prohibidas en campos públicos y proveedores', () => {
  const config = {
    services: {
      auth: {
        clientId: '${config.services.auth.clientSecret}',
        clientSecret: '${secret.fixture.password}',
      },
    },
  };
  const context = { config };
  assert.equal(
    resolveReferences(config, context).services.auth.clientId,
    '${secret.fixture.password}',
  );
  for (const field of [
    'app.publicUrl',
    'app.homeDir',
    'project.name',
    'services.secrets.file',
    'services.auth.provider',
  ])
    assert.throws(
      () => resolveReferences('${config.services.auth.clientId}', context, false, field),
      (error) =>
        /Referencia de secreto no admitida/.test(error.message) &&
        !error.message.includes('password'),
    );
});

test('deployment.id: pendiente solo en editor, UUID fijado en snapshot y ausente del frontend', () => {
  const deploymentId = '6c38a2ee-f0b0-4ea0-b6d9-662aefb77700';
  const options = {
    rootDir: root,
    environment: 'dev',
    env: {},
    layerContents: {
      [resolve(root, 'config/deployments/dev/local.yaml')]:
        'app:\n  publicUrl: http://localhost:3000\nservices:\n  files:\n    directory: .local/runtime/${deployment.id}/files\n',
    },
  };
  assert.throws(() => loadConfig(options), /Referencia sin resolver: deployment.id/);
  const pending = loadConfig({ ...options, pendingDeployment: true });
  assert.equal(pending.deployment.id, '${deployment.id}');
  assert.ok(pending.services.files.directory.includes('${deployment.id}'));
  assert.throws(
    () =>
      resolveReferences(
        'sftp://fixture.example/${deployment.id}',
        { pendingDeployment: true },
        false,
        'infrastructure.sftp.url',
      ),
    /acceso de publicación/,
  );
  const c = loadConfig({ ...options, deploymentId });
  const snapshot = runtimeSnapshot(c);
  assert.deepEqual(snapshot.deployment, {
    environment: 'dev',
    destination: 'local',
    id: deploymentId,
  });
  assert.equal(snapshot.configuration.deployment, undefined);
  const loaded = loadConfig({
    rootDir: root,
    environment: 'dev',
    env: { WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(snapshot) },
  });
  assert.equal(loaded.deployment.id, deploymentId);
  assert.equal(loaded.services.files.directory, c.services.files.directory);
  assert.ok(!JSON.stringify(publicConfig(loaded)).includes(deploymentId));
  snapshot.deployment.id = 'invalid-id';
  assert.throws(
    () =>
      loadConfig({
        rootDir: root,
        environment: 'dev',
        env: { WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(snapshot) },
      }),
    /deployment.id: metadatos inválidos/,
  );
});

test('Dinahosting: IDs de ocho caracteres en el snapshot; rechaza formatos de otros destinos', () => {
  for (const deploymentId of ['Ab12Cd34']) {
    const config = loadConfig({
      rootDir: root,
      environment: 'dev',
      destination: 'dinahosting',
      env: {},
      deploymentId,
    });
    const snapshot = runtimeSnapshot(config);
    const loaded = loadConfig({
      rootDir: root,
      environment: 'dev',
      destination: 'dinahosting',
      env: { WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(snapshot) },
    });
    assert.equal(loaded.deployment.id, deploymentId);
  }
  assert.throws(
    () =>
      loadConfig({
        rootDir: root,
        environment: 'dev',
        destination: 'local',
        env: {},
        deploymentId: 'Ab12Cd34',
      }),
    /identificador inválido/,
  );
  for (const deploymentId of [
    '../abcde',
    'short',
    'abc_defg',
    '123456789',
    '6c38a2ee-f0b0-4ea0-b6d9-662aefb77700',
  ])
    assert.throws(
      () =>
        loadConfig({
          rootDir: root,
          environment: 'dev',
          destination: 'dinahosting',
          env: {},
          deploymentId,
        }),
      /identificador inválido/,
    );
});

test('deployment.id: se rechaza su declaración en las cinco capas de todos los destinos', () => {
  const privateFile = resolve(root, 'fixture-readonly-id.yaml');
  for (const destination of ['local', 'dinahosting', 'aws'])
    for (const path of [
      'config/base.yaml',
      'config/environments/dev.yaml',
      `config/destinations/${destination}.yaml`,
      `config/deployments/dev/${destination}.yaml`,
      'fixture-readonly-id.yaml',
    ])
      assert.throws(
        () =>
          loadConfig({
            rootDir: root,
            environment: 'dev',
            destination,
            env: {},
            privateFile,
            layerContents: {
              [resolve(root, path)]: 'deployment:\n  id: null\n',
              ...(resolve(root, path) !== privateFile ? { [privateFile]: '{}\n' } : {}),
            },
          }),
        /deployment.id: solo lectura/,
      );
});

test('basePath se deriva de publicUrl y es de solo lectura en todas las capas y destinos', () => {
  for (const destination of ['local', 'dinahosting', 'aws']) {
    const privateFile = resolve(root, 'fixture-basepath.yaml');
    for (const path of [
      resolve(root, 'config/base.yaml'),
      resolve(root, 'config/environments/dev.yaml'),
      resolve(root, `config/destinations/${destination}.yaml`),
      resolve(root, `config/deployments/dev/${destination}.yaml`),
      privateFile,
    ])
      for (const value of ['/', '/wrong', 'null'])
        assert.throws(
          () =>
            loadConfig({
              rootDir: root,
              destination,
              environment: 'dev',
              privateFile,
              env: {},
              layerContents: {
                [path]: `app:\n  basePath: ${value}\n`,
                ...(path !== privateFile ? { [privateFile]: '{}\n' } : {}),
              },
            }),
          /app.basePath: solo lectura/,
        );
  }
  for (const [url, basePath] of [
    ['http://localhost:3000', '/'],
    ['http://localhost:3000/nested/app/', '/nested/app'],
  ]) {
    const c = loadConfig({
      rootDir: root,
      environment: 'dev',
      env: {},
      layerContents: {
        [resolve(root, 'config/deployments/dev/local.yaml')]: `app:\n  publicUrl: ${url}\n`,
      },
    });
    assert.equal(c.app.basePath, basePath);
    assert.equal(c.app.apiBase, (basePath === '/' ? '' : basePath) + '/api');
    const snapshot = runtimeSnapshot(c);
    snapshot.configuration.app.basePath = '/wrong';
    assert.throws(
      () =>
        loadConfig({
          rootDir: root,
          environment: 'dev',
          env: {
            WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(snapshot),
          },
        }),
      /app.basePath: el snapshot no coincide/,
    );
  }
});

test('Dinahosting exige homeDir absoluto en despliegue; compilación no carga el montaje', () => {
  const deployment = resolve(root, 'config/deployments/dev/dinahosting.yaml');
  const options = { rootDir: root, destination: 'dinahosting', environment: 'dev', env: {} };
  for (const home of ['', 'relative/app', '/srv/../app']) {
    const layers = {
      [deployment]: `app:\n  publicUrl: https://fixture.example\n${home ? `  homeDir: ${home}\n` : ''}`,
    };
    assert.throws(() => loadConfig({ ...options, layerContents: layers }), /app.homeDir/);
    assert.equal(loadBuildConfig({ ...options, layerContents: layers }).app.basePath, '/');
  }
  for (const path of ['base.yaml', 'environments/dev.yaml', 'destinations/dinahosting.yaml'])
    assert.throws(
      () =>
        loadConfig({
          ...options,
          layerContents: {
            [resolve(root, 'config', path)]: 'app:\n  homeDir: /srv/app\n',
          },
        }),
      /app.homeDir: solo se permite/,
    );
  const c = loadConfig({
    ...options,
    previewRoot: '/sftp/app',
    layerContents: {
      [deployment]:
        'app:\n  publicUrl: https://fixture.example\n  homeDir: /passenger/app\nservices:\n  database:\n    provider: sqlite\n    file: .local/database.db\n',
    },
  });
  assert.equal(c.services.database.file, '/passenger/app/.local/database.db');
  assert.equal(c.services.files.directory, '/passenger/app/.local/files');
  assert.equal(runtimeSnapshot(c).configuration.services.database.file, '.local/database.db');
  assert.equal(publicConfig(c).homeDir, undefined);
});

for (const destination of ['local', 'dinahosting'])
  test(`${destination}: file es calculado; rechaza su declaración en cualquier capa y admite snapshots`, () => {
    const privateFile = resolve(root, 'fixture-readonly.yaml');
    for (const environment of ['dev', 'main']) {
      const options = { rootDir: root, environment, destination, env: {} };
      const c = loadConfig(options);
      assert.equal(
        c.services.secrets.file,
        destination === 'dinahosting'
          ? resolve(c.app.homeDir, '.local/secrets.enc.json')
          : resolve(root, `.local/${environment}/local/secrets.enc.json`),
      );
      for (const path of [
        resolve(root, 'config/base.yaml'),
        resolve(root, `config/environments/${environment}.yaml`),
        resolve(root, `config/destinations/${destination}.yaml`),
        resolve(root, `config/deployments/${environment}/${destination}.yaml`),
        privateFile,
      ])
        for (const value of [
          'forbidden-path.enc.json',
          'null',
          JSON.stringify(c.services.secrets.file),
        ])
          assert.throws(
            () =>
              loadConfig({
                ...options,
                privateFile,
                layerContents: {
                  [path]: `services:\n  secrets:\n    file: ${value}\n`,
                  ...(path !== privateFile ? { [privateFile]: '{}\n' } : {}),
                },
              }),
            (error) =>
              /services.secrets.file: solo lectura en (Local|Dinahosting)/.test(error.message) &&
              !error.message.includes('forbidden-path'),
          );
      const snapshot = runtimeSnapshot(c);
      snapshot.configuration.services.secrets.file = 'generated/fixture.enc.json';
      const runtime = loadConfig({
        ...options,
        env: { WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(snapshot) },
      });
      assert.equal(
        runtime.services.secrets.file,
        resolve(c.app.homeDir ?? root, 'generated/fixture.enc.json'),
      );
      const inherited = loadConfig({
        ...options,
        env: { WEB_TEMPLATE_UNIFIED_SECRETS_FILE: 'ignored.enc.json' },
      });
      assert.equal(inherited.services.secrets.file, c.services.secrets.file);
    }
  });

test('referencias secret: configuración sin descifrar, proyección pública y nombres lógicos', () => {
  const privateFile = resolve(root, 'fixture-reference.yaml');
  const options = {
    rootDir: root,
    privateFile,
    environment: 'dev',
    env: {},
    layerContents: {
      [privateFile]:
        'services:\n  auth:\n    clientSecret: ${secret.google.clientSecret}\n  database:\n    provider: mysql\n    connectionSecret: mysql://${secret.mysql.user}:${secret.mysql.password}@localhost/fixture\n    database: fixture\n',
    },
  };
  const c = loadConfig(options);
  assert.equal(c.services.auth.clientSecret, '${secret.google.clientSecret}');
  assert.equal(
    c.services.database.connectionSecret,
    'mysql://${secret.mysql.user}:${secret.mysql.password}@localhost/fixture',
  );
  assert.deepEqual(secretNames(c.services.auth.clientSecret), ['google.clientSecret']);
  assert.deepEqual(secretNames(c.services.database.connectionSecret), [
    'mysql.user',
    'mysql.password',
  ]);
  assert.deepEqual(secretNames('mysql.connection'), []);
  assert.doesNotMatch(JSON.stringify(publicConfig(c)), /secret|mysql.user|mysql.password/);
  assert.throws(
    () =>
      loadConfig({
        ...options,
        layerContents: {
          [privateFile]: 'services:\n  auth:\n    clientSecret: ${unsupported.value}\n',
        },
      }),
    /Referencia no permitida/,
  );
  assert.equal(
    loadConfig({
      ...options,
      layerContents: {
        [privateFile]: 'services:\n  auth:\n    clientId: ${secret.google.clientId}\n',
      },
    }).services.auth.clientId,
    '${secret.google.clientId}',
  );
});

test('capas: entorno conserva su política, cada destino define proveedores y cada montaje su URL', () => {
  for (const environment of ['dev', 'main']) {
    const catalog = {
      project: 'web-template-project',
      environment,
      destination: 'aws',
      resources: {
        database: { table: 'fixture-table' },
        files: { bucket: 'fixture-bucket' },
        secrets: { application: 'fixture-secret' },
        auth: { issuer: 'https://identity.example.invalid/pool', clientId: 'fixture-client' },
      },
    };
    const configurations = ['local', 'dinahosting', 'aws'].map((destination) =>
      loadConfig({
        rootDir: root,
        environment,
        destination,
        env: {},
        ...(destination === 'aws' ? { catalog } : {}),
      }),
    );
    assert.deepEqual(
      configurations.map((c) => c.services.database.provider),
      ['sqlite', 'mysql', 'dynamodb'],
    );
    assert.deepEqual(
      configurations.map((c) => c.services.auth.provider),
      ['google', 'google', 'cognito'],
    );
    assert.deepEqual(
      configurations.map((c) => c.services.secrets.provider),
      ['file', 'file', 'aws-secrets-manager'],
    );
    assert.ok(configurations.every((c) => c.app.sessionSeconds === 28800));
    assert.ok(configurations.every((c) => c.app.apiBase === '/api'));
    assert.equal(configurations[0].app.publicUrl, 'http://localhost:3000');
    assert.equal(
      configurations[1].app.publicUrl,
      `https://web-template-project${environment === 'dev' ? '-dev' : ''}.example.com`,
    );
    assert.equal(
      configurations[2].app.publicUrl,
      `https://web-template-project${environment === 'dev' ? '-dev' : ''}.lavandadev.net`,
    );
    assert.equal(
      configurations[1].services.database.database,
      `web-template-project-${environment}`,
    );
    assert.equal(configurations[2].services.database.table, 'fixture-table');
  }
});
test('perfil local no necesita identificadores ni SDK AWS', () => {
  const c = loadConfig({ rootDir: root, env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' } });
  assert.equal(c.services.database.provider, 'sqlite');
  assert.equal(
    resolve(c.services.database.file),
    resolve(root, '.local/local/web-template-project-dev.db'),
  );
  const main = loadConfig({
    rootDir: root,
    environment: 'main',
    env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' },
  });
  assert.notEqual(c.services.database.file, main.services.database.file);
  assert.equal(c.privateDir, main.privateDir);
  assert.notEqual(c.services.secrets.file, main.services.secrets.file);
  assert.equal(c.services.files.directory, main.services.files.directory);
  assert.equal(c.services.secrets.file, resolve(root, '.local/dev/local/secrets.enc.json'));
  assert.equal(main.services.secrets.file, resolve(root, '.local/main/local/secrets.enc.json'));
  assert.notEqual(c.services.secrets.file, resolve(root, '.local/local/secrets.enc.json'));
  assert.equal(
    main.services.database.file,
    resolve(root, '.local/local/web-template-project-main.db'),
  );
  const dina = loadConfig({
    rootDir: root,
    destination: 'dinahosting',
    env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' },
  });
  assert.equal(dina.services.database.provider, 'mysql');
  assert.equal(dina.privateDir, resolve(dina.app.homeDir, '.local'));
  assert.equal(dina.services.secrets.file, resolve(dina.app.homeDir, '.local/secrets.enc.json'));
  assert.equal(dina.services.database.connectionSecret, '${secret.mysql.connection}');
  const dinaMain = loadConfig({
    rootDir: root,
    destination: 'dinahosting',
    environment: 'main',
    env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' },
  });
  assert.notEqual(dina.services.database.database, dinaMain.services.database.database);
  assert.notEqual(dina.privateDir, dinaMain.privateDir);
  assert.equal(c.app.apiBase, '/api');
  const p = JSON.stringify(publicConfig(c));
  assert.ok(!p.includes('connectionSecret'));
  assert.ok(!p.includes('privateDir'));
  assert.ok(!p.includes('keyEnv'));
});
test('file: resuelve rutas desde la aplicación y conserva la generación al heredar el almacén central', () => {
  const destination = resolve(root, 'config/destinations/dinahosting.yaml');
  const config = loadConfig({
    rootDir: root,
    environment: 'dev',
    destination: 'dinahosting',
    previewRoot: '/hosting/app',
    env: {},
    layerContents: {
      [resolve(root, 'config/deployments/dev/dinahosting.yaml')]:
        'app:\n  publicUrl: https://fixture.example/app/\n  homeDir: /passenger/app\n',
      [destination]: `runtime:\n  mode: passenger\nservices:\n  secrets:\n    provider: file\n    keyEnv: FIXTURE_KEY\n  files:\n    provider: local\n    directory: files\n  database:\n    provider: mysql\n    connectionSecret: \u0024{secret.mysql.connection}\n    database: fixture\n  auth:\n    provider: google\n    clientId: PUBLIC_FIXTURE_CLIENT\n    clientSecret: \u0024{secret.google.clientSecret}\n`,
    },
  });
  assert.equal(config.services.secrets.file, '/passenger/app/.local/secrets.enc.json');
  assert.equal(config.app.basePath, '/app');
  assert.equal(config.services.files.directory, '/passenger/app/files');
  const snapshot = runtimeSnapshot(config);
  assert.equal(snapshot.configuration.services.secrets.file, '.local/secrets.enc.json');
  snapshot.configuration.services.secrets.file = '.local/runtime/fixture/secrets.enc.json';
  const relocated = resolve(root, 'fixture-relocated-application');
  snapshot.configuration.app.homeDir = relocated;
  const loaded = loadConfig({
    rootDir: relocated,
    environment: 'dev',
    destination: 'dinahosting',
    env: { WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(snapshot) },
  });
  assert.equal(
    loaded.services.secrets.file,
    resolve(relocated, '.local/runtime/fixture/secrets.enc.json'),
  );
  snapshot.deployment.destination = 'local';
  delete snapshot.configuration.app.homeDir;
  const local = loadConfig({
    rootDir: relocated,
    environment: 'dev',
    env: {
      WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(snapshot),
      WEB_TEMPLATE_UNIFIED_SECRETS_FILE: resolve(root, '.local/local/secrets.enc.json'),
    },
  });
  assert.equal(local.services.secrets.file, loaded.services.secrets.file);
});
test('Dinahosting: snapshots file permanecen dentro del directorio de despliegue', () => {
  const c = loadConfig({ rootDir: root, environment: 'dev', destination: 'dinahosting', env: {} });
  const snapshot = runtimeSnapshot(c);
  assert.equal(snapshot.configuration.services.secrets.file, '.local/secrets.enc.json');
  for (const path of [
    '/private/fixture.enc.json',
    'C:/private/fixture.enc.json',
    'C:\\private\\fixture.enc.json',
    '../fixture.enc.json',
    '.local/../../fixture.enc.json',
    './fixture.enc.json',
    'file://fixture.enc.json',
  ]) {
    snapshot.configuration.services.secrets.file = path;
    assert.throws(
      () =>
        loadConfig({
          rootDir: root,
          environment: 'dev',
          destination: 'dinahosting',
          env: { WEB_TEMPLATE_RUNTIME_CONFIGURATION: JSON.stringify(snapshot) },
        }),
      /services.secrets.file: debe ser una ruta relativa/,
    );
  }
});

test('cambio de proveedor reemplaza parámetros; listas se reemplazan', () => {
  assert.deepEqual(
    mergeLayers(
      { x: { provider: 'mysql', database: 'db', secret: 's' }, items: [1, 2] },
      { x: { provider: 'dynamodb', table: 't' }, items: [3] },
    ),
    { x: { provider: 'dynamodb', table: 't' }, items: [3] },
  );
  assert.throws(() => mergeLayers({}, JSON.parse('{"__proto__":{"polluted":true}}')));
  assert.equal({}.polluted, undefined);
});
test('catálogo ligado al proyecto; referencias AWS y bloques limpios', () => {
  const catalog = {
    project: 'web-template-project',
    environment: 'dev',
    destination: 'aws',
    resources: {
      database: { table: 'demo-table' },
      files: { bucket: 'demo-bucket' },
      secrets: { application: 'demo-secret' },
      auth: { issuer: 'https://cognito-idp.eu-west-1.amazonaws.com/pool', clientId: 'client' },
    },
  };
  const c = loadConfig({
    rootDir: root,
    destination: 'aws',
    env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' },
    catalog,
  });
  assert.equal(c.services.database.table, 'demo-table');
  assert.equal('connectionSecret' in c.services.database, false);
  assert.throws(
    () =>
      loadConfig({
        rootDir: root,
        destination: 'aws',
        env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' },
        catalog: { ...catalog, environment: 'main' },
      }),
    /otro proyecto/,
  );
  assert.throws(
    () =>
      loadConfig({ rootDir: root, destination: 'aws', env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' } }),
    /sin resolver/,
  );
});

test('Local y Dinahosting rechazan catálogos antes de leer archivos o JSON', () => {
  for (const destination of ['local', 'dinahosting'])
    for (const selection of [
      { catalog: { resources: {} } },
      { env: { WEB_TEMPLATE_RESOURCES_FILE: '/never-read/secrets.enc.json' } },
      { env: { WEB_TEMPLATE_RESOURCES: 'invalid JSON' } },
    ])
      assert.throws(
        () =>
          loadConfig({
            rootDir: root,
            destination,
            environment: 'dev',
            ...selection,
            env: selection.env || {},
          }),
        /solo está disponible para AWS/,
      );
});
test('subcarpeta, capas privadas explícitas y errores sin revelar valores', async () => {
  const dir = await mkdtemp(resolve(tmpdir(), 'template-config-'));
  await cp(resolve(root, 'config'), resolve(dir, 'config'), { recursive: true });
  const privateFile = resolve(dir, 'private.yaml');
  await writeFile(privateFile, 'app:\n  publicUrl: http://localhost:3000/demo\n');
  const c = loadConfig({ rootDir: dir, privateFile, env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' } });
  assert.equal(c.app.apiBase, '/demo/api');
  await writeFile(privateFile, 'project:\n  name: another-project\n');
  const another = loadConfig({
    rootDir: dir,
    privateFile,
    env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' },
  });
  assert.equal(another.services.database.file, resolve(dir, '.local/local/another-project-dev.db'));
  assert.notEqual(another.services.database.file, c.services.database.file);
  await writeFile(
    privateFile,
    'services:\n  database:\n    provider: mysql\n    connectionSecret: ${secret.mysql.connection}\n    database: local-test\n',
  );
  const mysql = loadConfig({ rootDir: dir, privateFile, env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' } });
  assert.equal('file' in mysql.services.database, false);
  assert.deepEqual(mysql.services.database, {
    provider: 'mysql',
    connectionSecret: '${secret.mysql.connection}',
    database: 'local-test',
    connectionLimit: 5,
  });
  assert.ok(!JSON.stringify(publicConfig(mysql)).includes('mysql.connection'));
  await writeFile(privateFile, 'runtime:\n  mode: lambda\n');
  assert.throws(
    () => loadConfig({ rootDir: dir, privateFile, env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' } }),
    /SQLite.*Lambda/,
  );
  await writeFile(
    privateFile,
    'services:\n  auth:\n    clientSecret: top-secret\n    unknown: top-secret\n',
  );
  assert.throws(
    () => loadConfig({ rootDir: dir, privateFile, env: { WEB_TEMPLATE_ENVIRONMENT: 'dev' } }),
    (e) => !e.message.includes('top-secret'),
  );
});
