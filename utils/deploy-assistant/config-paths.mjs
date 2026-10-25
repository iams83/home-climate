import { existsSync } from 'node:fs';
import { resolve, relative, sep, posix } from 'node:path';

// Only filenames and directory references leave the worker, never configuration contents.
export function configurationPaths(config, { env = {}, portable = false, sourceServices } = {}) {
  const root = config.rootDir;
  const path = (value) => {
    const absolute = resolve(root, value);
    return portable ? relative(root, absolute).split(sep).join('/') || '.' : absolute;
  };
  const storagePath = (value, source) => {
    // Preserve explicit absolute hosting paths even when the bundle was checked on Windows.
    if (portable && typeof source === 'string' && posix.isAbsolute(source))
      return posix.normalize(
        value
          .replace(/^[a-z]:/i, '')
          .split(sep)
          .join('/'),
      );
    const storageRoot = config.app.homeDir ?? root;
    return portable
      ? relative(storageRoot, resolve(storageRoot, value)).split(sep).join('/') || '.'
      : resolve(storageRoot, value);
  };
  const sources = [
    ['YAML base', 'config/base.yaml'],
    ['YAML de entorno', `config/environments/${config.deployment.environment}.yaml`],
    ['YAML de destino', `config/destinations/${config.deployment.destination}.yaml`],
  ];
  const mount = `config/deployments/${config.deployment.environment}/${config.deployment.destination}.yaml`;
  if (existsSync(resolve(root, mount))) sources.push(['YAML de montaje', mount]);
  if (config.product) {
    const layers = sources.flatMap(([label, file]) => [
      [label, file],
      [label + ' del producto', file.replace(/^config\//, 'product/config/')],
    ]);
    sources.splice(
      0,
      sources.length,
      ...layers.filter(([, file]) => existsSync(resolve(root, file))),
    );
  }
  if (env.WEB_TEMPLATE_PRIVATE_CONFIG)
    sources.push(['YAML privado', resolve(env.WEB_TEMPLATE_PRIVATE_CONFIG)]);
  if (
    config.deployment.destination === 'aws' &&
    env.WEB_TEMPLATE_RESOURCES_FILE &&
    !env.WEB_TEMPLATE_RESOURCES
  )
    sources.push(['Catálogo de recursos', resolve(env.WEB_TEMPLATE_RESOURCES_FILE)]);
  return {
    root: portable ? '.' : root,
    configurationFiles: sources.map(([label, file]) => ({ label, path: path(file) })),
    privateDirectory: storagePath(config.privateDir, env.WEB_TEMPLATE_PRIVATE_DIR),
    secretFile:
      config.services.secrets.provider === 'file'
        ? storagePath(config.services.secrets.file, sourceServices?.secrets?.file)
        : null,
    databaseFile:
      config.services.database.provider === 'sqlite'
        ? storagePath(config.services.database.file, sourceServices?.database?.file)
        : null,
    filesDirectory:
      config.services.files.provider === 'local'
        ? storagePath(config.services.files.directory, sourceServices?.files?.directory)
        : null,
  };
}

// The public bundle uses paths relative to its root; SFTP uses POSIX regardless of the local OS.
export function remoteConfigurationPaths(paths, root) {
  const path = (value) => (value === null ? null : posix.resolve(root, value));
  return {
    root,
    configurationFiles: paths.configurationFiles.map((file) => ({
      ...file,
      path: path(file.path),
    })),
    privateDirectory: path(paths.privateDirectory),
    secretFile: path(paths.secretFile),
    databaseFile: path(paths.databaseFile),
    filesDirectory: path(paths.filesDirectory),
  };
}
