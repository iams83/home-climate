import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { configurationPaths } from './config-paths.mjs';
try {
  const root = process.argv[2];
  const { loadConfig, loadLayers, collectSecretReferences } = await import(
    pathToFileURL(resolve(root, 'packages/config/dist/index.js')).href
  );
  const options = {
    rootDir: resolve(root, 'release/node'),
    env: { WEB_TEMPLATE_DESTINATION: 'dinahosting' },
  };
  const c = loadConfig(options);
  const layers = loadLayers(options);
  if (c.runtime.mode !== 'passenger') throw new Error();
  process.stdout.write(
    JSON.stringify({
      project: c.project.name,
      environment: c.deployment.environment,
      paths: configurationPaths(c, { portable: true, sourceServices: layers.raw.services }),
      providers: {
        auth: c.services.auth.provider,
        database: c.services.database.provider,
        files: c.services.files.provider,
        secrets: c.services.secrets.provider,
      },
      requiredSecrets: collectSecretReferences({
        services: c.services,
        product: c.product?.secrets,
        demo: c.demo?.enabled === false ? undefined : c.demo,
      }),
    }),
  );
} catch {
  process.stdout.write(
    JSON.stringify({
      error:
        'No se pudo validar el perfil público Passenger del paquete. Revisa build y configuración versionada.',
    }),
  );
  process.exitCode = 1;
}
