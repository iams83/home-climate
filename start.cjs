'use strict';
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { readFile, stat } = require('node:fs/promises');
process.env.WEB_TEMPLATE_ROOT ||= __dirname;
const diagnostics = {
  DESTINATION_DISABLED:
    'El destino seleccionado está deshabilitado en la configuración del proyecto.',
  CONFIG_INVALID:
    'Configuración inválida o incompatible con el paquete. Revisa destino, entorno y ruta del runtime.',
  SECRET_KEY_MISSING:
    'Falta la variable keyEnv del sobre de secretos. Configura la contraseña de esta generación en Passenger.',
  RUNTIME_SECRETS_INVALID:
    'No se pudieron resolver los secretos del runtime. Revisa fichero, permisos, contraseña y referencias de la generación.',
  APPLICATION_INITIALIZATION_FAILED:
    'No se pudieron inicializar los proveedores. Revisa la configuración de servicios y la revisión del paquete.',
  LISTEN_FAILED:
    'No se pudo abrir el socket o puerto. Revisa permisos y la configuración de Passenger.',
  EADDRINUSE: 'El puerto o socket está ocupado. Revisa el proceso que lo utiliza.',
  LAN_BRIDGE_FAILED:
    'No se pudo abrir el puente LAN. Revisa runtime.lanHost, la interfaz y el puerto configurados.',
  STARTUP_KEY_INVALID:
    'No se pudo leer la clave privada del runtime. Repite Configurar Passenger automáticamente y comprueba los permisos del archivo de clave.',
};
module.exports = Promise.resolve()
  .then(async () => {
    const [major, minor] = process.versions.node.split('.').map(Number);
    if (major < 22 || (major === 22 && minor < 16)) {
      throw Object.assign(new Error(), { code: 'NODE_UNSUPPORTED' });
    }
    if (
      globalThis.PhusionPassenger &&
      (!process.env.WEB_TEMPLATE_DESTINATION || !process.env.WEB_TEMPLATE_RUNTIME_CONFIG)
    ) {
      throw Object.assign(new Error(), { code: 'PASSENGER_CONFIGURATION_MISSING' });
    }
    const loadRuntimeKey = async () => {
      try {
        const file = process.env.WEB_TEMPLATE_SECRETS_KEY_FILE;
        const info = await stat(file);
        if (!info.isFile() || info.size > 4096) throw new Error();
        const key = JSON.parse(await readFile(file, 'utf8'));
        if (
          !key ||
          Object.keys(key).sort().join(',') !== 'keyEnv,password' ||
          typeof key.keyEnv !== 'string' ||
          !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key.keyEnv) ||
          [
            'WEB_TEMPLATE_ROOT',
            'WEB_TEMPLATE_DESTINATION',
            'WEB_TEMPLATE_RUNTIME_CONFIG',
            'WEB_TEMPLATE_SECRETS_KEY_FILE',
            'WEB_TEMPLATE_ENVIRONMENT',
            'APP_REVISION',
            'NODE_OPTIONS',
            'PATH',
            'LD_PRELOAD',
          ].includes(key.keyEnv.toUpperCase()) ||
          typeof key.password !== 'string' ||
          Buffer.byteLength(key.password) < 16 ||
          Buffer.byteLength(key.password) > 1024 ||
          /[\x00-\x1f\x7f]/.test(key.password)
        )
          throw new Error();
        return key;
      } catch {
        throw Object.assign(new Error(), { code: 'STARTUP_KEY_INVALID' });
      }
    };
    const { startServer } = await import(
      pathToFileURL(join(__dirname, 'apps/backend/dist/server.js')).href
    );
    return startServer(process.env.WEB_TEMPLATE_SECRETS_KEY_FILE ? { loadRuntimeKey } : undefined);
  })
  .catch((error) => {
    const message =
      error?.code === 'NODE_UNSUPPORTED'
        ? 'El paquete requiere Node 22.16 o superior.'
        : error?.code === 'PASSENGER_CONFIGURATION_MISSING'
          ? 'Faltan WEB_TEMPLATE_DESTINATION y/o WEB_TEMPLATE_RUNTIME_CONFIG en Passenger. Sigue el paso Configurar y reiniciar Passenger del launcher.'
          : Object.hasOwn(diagnostics, error?.code)
            ? diagnostics[error.code]
            : 'No se pudo cargar el servidor. Comprueba que el paquete esté completo y que Node sea compatible.';
    console.error(`No se pudo iniciar la aplicación. ${message}`);
    process.exitCode = 1;
    // Passenger mantiene su propio bucle activo cuando falla antes de escuchar.
    if (globalThis.PhusionPassenger) process.exit(1);
  });
