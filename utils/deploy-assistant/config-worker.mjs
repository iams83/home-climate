// The assistant receives only this projection, never the private YAML or secret values.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { configurationPaths } from './config-paths.mjs';

try {
  const root = process.argv[2];
  const { loadConfig, secretNames, collectSecretReferences } = await import(
    pathToFileURL(resolve(root, 'packages/config/dist/index.js')).href
  );
  const c = loadConfig({ rootDir: root, destination: 'local' });
  if (process.argv[3] === 'secret-key') {
    process.stdout.write(
      JSON.stringify({
        keyEnv: c.services.secrets.provider === 'file' ? c.services.secrets.keyEnv : null,
      }),
    );
    process.exit(0);
  }
  if (process.argv[3] === 'secret-file') {
    process.stdout.write(
      JSON.stringify({
        path:
          c.services.secrets.provider === 'file' ? resolve(root, c.services.secrets.file) : null,
      }),
    );
    process.exit(0);
  }
  const url = new URL(c.app.publicUrl);
  if (
    c.runtime.mode !== 'node' ||
    !['127.0.0.1', 'localhost', '::1'].includes(c.runtime.host) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.protocol !== 'http:' ||
    Number(url.port || 80) !== c.runtime.port
  )
    throw new Error('LOCAL_ONLY');
  process.stdout.write(
    JSON.stringify({
      project: c.project.name,
      environment: c.deployment.environment,
      url: c.app.publicUrl,
      host: c.runtime.host,
      port: c.runtime.port,
      basePath: c.app.basePath,
      apiBase: c.app.apiBase,
      paths: configurationPaths(c, { env: process.env }),
      providers: {
        auth: c.services.auth.provider,
        database: c.services.database.provider,
        files: c.services.files.provider,
        secrets: c.services.secrets.provider,
      },
      authConfigured: c.services.auth.provider === 'none' || Boolean(c.services.auth.clientId),
      requiredSecrets: [
        ...collectSecretReferences(c.product?.secrets),
        ...(c.demo?.enabled === false
          ? []
          : secretNames(c.demo?.signingSecret || 'demo.signingKey')),
        ...(c.services.auth.provider === 'google' ? secretNames(c.services.auth.clientSecret) : []),
        ...(c.services.database.provider === 'mysql'
          ? secretNames(c.services.database.connectionSecret)
          : []),
      ],
    }),
  );
} catch (error) {
  // Parser/provider errors can contain private input. Do not forward them.
  process.stdout.write(
    JSON.stringify({
      error:
        error?.message === 'LOCAL_ONLY'
          ? 'El perfil debe usar Node y una URL HTTP de loopback con el puerto del runtime.'
          : 'No se pudo validar el perfil local. Revisa el build y el YAML seleccionado desde tu terminal privada.',
    }),
  );
  process.exitCode = 1;
}
