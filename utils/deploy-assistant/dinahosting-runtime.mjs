import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve, posix } from 'node:path';
import { access, readFile } from 'node:fs/promises';
import { digest } from './yaml-files.mjs';
import { LocalError, publicEnvironment, gitCheckout, npmCli } from './local-runtime.mjs';
import { createTerminalJournal, runPtyCommand, terminalDimensions } from './terminal-runtime.mjs';
import {
  validateTarget,
  packageManifest,
  defaultSftp,
  connectOptions,
  comparePackage,
  removeExtraFiles,
  uploadPackage,
  probeFingerprint,
} from './sftp-runtime.mjs';
import { smoke } from '../../scripts/smoke.mjs';
import { downloadSecrets, uploadSecrets, remoteSecretReference } from './sftp-secrets.mjs';
import { remoteConfigurationPaths } from './config-paths.mjs';
import { deploymentEnvironment } from './deployment-runtime.mjs';
import { stepOperations } from './step-operations.mjs';
import { readRemoteYaml, saveRemoteYaml } from './yaml-files.mjs';
import { validateEnvelope } from './local-secrets.mjs';
import {
  configurePassenger,
  verifyProtectedPaths,
  blockDirectoryHttp,
  verifyDirectoryHttpBlock,
} from './passenger-runtime.mjs';
import { pruneRuntimeDirectories } from './runtime-pruning.mjs';
import { inventoryRemoval, removeInventory, removalRoot } from './sftp-removal.mjs';
import {
  gitCleanStep,
  gitCleanReview,
  needsGitConfirmation,
  dirtyGitWarning,
} from './git-clean-check.mjs';
const exec = promisify(execFile);
const definitions = {
  'git-clean': gitCleanStep,
  prepare: {
    title: 'Comprobar checkout y destino',
    description:
      'Usa el checkout actual: main selecciona producción y cualquier otra rama selecciona dev. Comprueba las rutas y la conexión del entorno inferido.',
    checks: ['Node ≥ 22.16', 'Entorno inferido de Git', 'Carpeta absoluta y URL HTTPS'],
    command: 'Git · configuración de instalación',
  },
  dependencies: {
    title: 'Instalar dependencias locales',
    description:
      'Instala las dependencias de la aplicación con npm ci; el hosting no necesita npm install.',
    checks: ['Lockfile versionado', 'Sin procesos locales activos'],
    command: 'npm ci',
  },
  build: {
    title: 'Construir y verificar el paquete',
    description:
      'Construye release/node con su entorno y revisión y ejecuta las pruebas de empaquetado. Excluye las credenciales y configuración privada del proceso.',
    checks: ['Perfil Dinahosting', 'Pruebas de release', 'Bundle completo'],
    command: 'npm run test:release',
  },
  config: {
    title: 'Validar el perfil público',
    description:
      'Revisa el YAML versionado del paquete y sus proveedores. Los valores privados se configuran en el hosting y no se incluyen en el paquete.',
    checks: ['Passenger', 'Proyecto y entorno del paquete'],
    command: 'loadConfig · paquete Node/Passenger',
  },
  runtime: {
    title: 'Generar runtime Dinahosting',
    description:
      'Genera el resultado efectivo con referencias y un sobre cifrado con los secretos que necesita el servidor. Guarda una contraseña nueva en el almacén unificado; la publicación se realiza en el paso de subida.',
    checks: [
      'YAML y almacén guardados',
      'Todas las referencias disponibles',
      'Generación del entorno actual',
    ],
    command: 'Navegador · configuración efectiva y subconjunto cifrado',
  },
  connect: {
    title: 'Comprobar conexión SFTP',
    description:
      'Autentica con la conexión de esta sesión y verifica la huella SSH indicada. Comprueba la carpeta de destino sin cambiar archivos.',
    checks: ['Huella SSH verificada', 'Credenciales de esta sesión'],
    command: 'SFTP · conectar y comprobar ruta',
  },
  compare: {
    title: 'Comparar el paquete con el servidor',
    description:
      'Compara SHA-256 por contenido y enumera ficheros/enlaces públicos que no forman parte del bundle. La limpieza de extras se realiza después de verificar la subida.',
    checks: ['Paquete de la revisión actual', 'Extras públicos inventariados sin leer contenido'],
    command: 'SFTP · comparar contenido',
  },
  maintenance: {
    title: 'Activar mantenimiento',
    description:
      'Antes de detener el sitio, confirma Node compatible y Passenger, HTTPS, base propia con InnoDB, OAuth, rutas y variables privadas. Prepara copias recuperables del paquete, la base de datos, los ficheros de usuario y las generaciones anteriores. Después detén Passenger o activa mantenimiento desde el panel. La publicación del paquete no es atómica; mantén el sitio detenido si hay errores hasta completar o recuperar la versión anterior.',
    checks: [
      'Node, Passenger, HTTPS, base, OAuth y rutas verificados',
      'Variables privadas preparadas; copias de paquete, base y datos conservadas',
      'Sitio detenido o en mantenimiento; plan de archivos revisado y subida/limpieza autorizadas',
    ],
    command: 'Panel Dinahosting · comprobar hosting y copias · detener aplicación / mantenimiento',
    manual: true,
  },
  upload: {
    title: 'Subir el paquete por SFTP',
    description:
      'Envía y verifica primero los archivos nuevos o modificados de release/node autorizados en Activar mantenimiento. Después vuelve a comprobar y elimina los ficheros/enlaces públicos extra autorizados. Finalmente publica el runtime y su sobre cifrado en la generación preparada.',
    checks: ['Mantenimiento y limpieza autorizados', 'Plan vigente', 'Paquete copiado y verificado', 'Extras eliminados y verificados'],
    command: 'SFTP · put y SHA-256 · revalidar extras · delete y verificar',
  },
  passenger: {
    title: 'Configurar Passenger automáticamente',
    description:
      'Actualiza el bloque gestionado de .htaccess con las variables del runtime y reglas que bloquean el código y configuración físicos antes de servirlos por Apache. Conserva las directivas del hosting, protege .local y verifica la escritura antes de permitir el reinicio.',
    checks: [
      'Generación publicada y vigente',
      'Almacén unificado desbloqueado',
      'Configuración remota verificada',
    ],
    command: 'SFTP · .htaccess · reemplazo atómico y verificación',
  },
  restart: {
    title: 'Reiniciar Passenger',
    description:
      'Las variables ya se han actualizado automáticamente en el paso anterior. Reinicia la aplicación existente desde Dinahosting → Servidor → Otras aplicaciones y confirma para continuar.',
    checks: [
      'start.cjs y raíz correctos',
      'Variables privadas persistentes',
      'Reinicio del paquete completo',
    ],
    command: 'Panel → Ruby & Node → reiniciar',
    manual: true,
  },
  smoke: {
    title: 'Comprobar la publicación',
    description:
      'Comprueba la URL, la revisión exacta de frontend/backend, sus assets y el acceso de lectura a la base de datos sin iniciar sesión en Google. Rechaza redirecciones y archivos de código/configuración públicamente accesibles.',
    checks: [
      'HTTPS',
      'Identidad del paquete',
      'Recursos disponibles sin login',
      'Fuentes/configuración no públicas',
    ],
    command: 'smoke · URL y revisión seleccionadas',
  },
  accept: {
    title: 'Aceptar el flujo funcional',
    description:
      'Comprueba las funciones habilitadas de la aplicación y sus permisos; reinicia desde el panel y verifica persistencia, sesión/logout si hay login y separación entre instalaciones. Sigue el checklist propio del producto. Esta evidencia se registra como manual.',
    checks: ['Flujo autenticado real', 'Persistencia tras reiniciar', 'Instalaciones aisladas'],
    command: 'Navegador · login → datos → reinicio',
    manual: true,
  },
  retire: {
    title: 'Detener Passenger y conservar las copias',
    description:
      'Detén la aplicación Passenger desde el panel antes de borrar. Conserva fuera de la carpeta SFTP las copias que necesites del paquete, datos, base de datos y generaciones de secretos. Se eliminará todo el contenido de esta carpeta, incluidos archivos ocultos y datos privados.',
    checks: [
      'Passenger detenido',
      'Carpeta exclusiva de esta instalación',
      'Copias conservadas fuera del destino',
    ],
    command: 'Panel Dinahosting · detener aplicación y revisar copias',
    manual: true,
  },
  inventory: {
    title: 'Enumerar todo el contenido SFTP',
    description:
      'Lista los ficheros, enlaces y subcarpetas de la carpeta seleccionada, incluidos .local y archivos ocultos. Solo consulta nombres y metadatos, sin leer contenidos. Revisa el inventario completo antes de confirmar el borrado.',
    checks: [
      'Destino y entorno correctos',
      'Inventario completo sin descargar archivos',
      'Enlaces sin seguir su destino',
    ],
    command: 'SFTP · list · lstat',
  },
  'block-http': {
    title: 'Bloquear acceso HTTP',
    description:
      'Reemplaza completamente el .htaccess raíz por reglas de denegación de acceso a toda la carpeta. Verifica contenido y permisos 0644. Después se enumera el inventario que incluirá este archivo; el bloqueo se conserva hasta terminar el borrado.',
    checks: [
      'Passenger detenido y copias confirmadas',
      'Carpeta exclusiva del destino',
      'Escritura y permisos verificados',
    ],
    command: 'SFTP · reemplazar .htaccess · Require all denied · RewriteRule [F,END]',
  },
  'prune-runtime': {
    title: 'Eliminar runtimes obsoletos',
    description:
      'Tras aceptar la publicación, conserva el runtime que usa Passenger y limpia los anteriores. El cliente retira del almacén las claves de las generaciones cuya eliminación verifica el inventario final.',
    checks: [
      'Generación publicada y seleccionada por Passenger',
      'Reinicio, smoke y aceptación completados',
      'Generación vigente conservada',
    ],
    command: 'SFTP · .local/runtime · conservar generación publicada · eliminar las demás carpetas',
  },
  remove: {
    title: 'Borrar el contenido SFTP',
    description:
      'Borra las entradas del inventario confirmado, una a una, con las carpetas después de sus hijos. Si falla una entrada, registra el motivo y continúa con las demás. Al terminar consulta y muestra los restos; conserva .htaccess mientras proteja contenido pendiente. La carpeta raíz se conserva. Para reintentar, vuelve a enumerar y confirma una lista nueva.',
    checks: [
      'Inventario revisado y confirmado',
      'Passenger sigue detenido',
      'Borrado irreversible y secuencial',
    ],
    command: 'SFTP · delete por fichero/enlace · rmdir no recursivo por carpeta',
  },
  cleanup: {
    title: 'Retirar los recursos del panel',
    description:
      'El contenido SFTP ya está eliminado. Puedes borrar la aplicación Node/Passenger y su carpeta vacía desde Dinahosting; eliminar la base de datos y el usuario SQL exclusivos de esta instalación; retirar el subdominio, DNS/TLS y accesos SFTP exclusivos si ya no se usan; y quitar el retorno OAuth de este entorno en Google. Conserva los recursos compartidos con otras instalaciones. Revisa las copias y retira manualmente los datos en rutas externas y las entradas locales del almacén que ya no necesites.',
    checks: [
      'Aplicación Passenger retirada',
      'Base de datos y usuario exclusivos retirados',
      'Dominios, OAuth y accesos exclusivos revisados',
      'Rutas externas y secretos locales revisados',
    ],
    command: 'Panel Dinahosting · base de datos · Google · almacén local',
    manual: true,
  },
};
const registration = {
  ...definitions.restart,
  title: 'Dar de alta a la aplicación en Dinahosting',
  description:
    'Con el paquete y el runtime ya publicados, crea la aplicación Node en Dinahosting → Servidor → Otras aplicaciones / Ruby & Node. Selecciona Node compatible, la raíz indicada por app.homeDir y start.cjs como entrada. Arranca la aplicación y confirma el alta para continuar con la comprobación de la publicación.',
  checks: [
    'Aplicación creada en el panel',
    'Node, raíz y start.cjs configurados',
    'Aplicación arrancada',
  ],
  command: 'Panel → Ruby & Node → crear aplicación Node → arrancar',
};
const plans = {
  install: [
    'git-clean',
    'prepare',
    'dependencies',
    'build',
    'config',
    'runtime',
    'connect',
    'compare',
    'maintenance',
    'upload',
    'passenger',
    'restart',
    'smoke',
    'accept',
  ],
  update: [
    'git-clean',
    'prepare',
    'build',
    'config',
    'runtime',
    'connect',
    'compare',
    'maintenance',
    'upload',
    'passenger',
    'restart',
    'smoke',
    'accept',
    'prune-runtime',
  ],
  test: ['prepare', 'build', 'config', 'connect', 'compare', 'smoke', 'accept'],
  uninstall: ['prepare', 'retire', 'connect', 'block-http', 'inventory', 'remove', 'cleanup'],
};
export function createDinahostingController({
  root,
  env = process.env,
  checkout = gitCheckout,
  runner,
  sftpFactory = defaultSftp,
  manifestReader = packageManifest,
  configReader,
  verifyRuntime,
  onRemoval = () => {},
  smokeCheck = smoke,
  guard = () => {},
  allowHttp = false,
  branchManaged = false,
} = {}) {
  const safeEnv = publicEnvironment(env),
    targets = new Map(),
    terminal = createTerminalJournal();
  const processSteps = () =>
    plans[processKind].filter((id) => !['runtime', 'passenger'].includes(id) || branchManaged);
  let selected = '',
    secretsBusy = false,
    processKind = 'install',
    job = null,
    completed = new Map(),
    info = null,
    artifact = null,
    config = null,
    comparison = null,
    removal = null,
    runtimeCleanup = null;
  let logs = [],
    history = [],
    closing = false,
    currentChild = null,
    currentSftp = null,
    size = { cols: 120, rows: 24 },
    progress = null;
  const log = (text, kind = '') => {
    logs.push({ time: new Date().toLocaleTimeString('es-ES'), text, kind });
    if (logs.length > 300) logs.shift();
    terminal.append(
      `\r\n\x1b[${kind === 'warn' ? '33' : kind === 'success' ? '32' : '36'}m${text}\x1b[0m\r\n`,
    );
  };
  const active = () => secretsBusy || job?.status === 'running';
  const definition = (id) =>
    id === 'restart' && processKind === 'install' ? registration : definitions[id];
  const requireIdle = () => {
    if (closing || active()) throw new LocalError('Espera a que termine la operación.');
  };
  const target = () => {
    const t = targets.get(selected);
    if (!t) throw new LocalError('Configura y selecciona una instalación Dinahosting.');
    return t;
  };
  const comparisonTarget = (profile) => {
    const filesDirectory = config?.paths?.filesDirectory;
    if (typeof filesDirectory !== 'string' || !filesDirectory) return profile;
    const absolute = posix.resolve(profile.remoteDir, filesDirectory);
    return absolute === profile.remoteDir || absolute.startsWith(profile.remoteDir + '/')
      ? { ...profile, protectedDirectories: [absolute] }
      : profile;
  };
  const reset = () => {
    completed.clear();
    artifact = config = comparison = removal = runtimeCleanup = job = progress = null;
  };
  async function refresh() {
    try {
      const next = await checkout(root, safeEnv);
      if (info && gitCleanReview(next) !== gitCleanReview(info)) {
        const runningJob = active() ? job : null;
        reset();
        for (const target of targets.values()) delete target.runtime;
        job = runningJob;
        log('El checkout ha cambiado. Repite el proceso desde el inicio.', 'warn');
      }
      info = { ...next, error: null, root, node: process.versions.node };
      if (branchManaged && !active())
        selected = targets.has(deploymentEnvironment(info.branch))
          ? deploymentEnvironment(info.branch)
          : '';
    } catch {
      info = {
        ...info,
        branch: info?.branch || 'desconocida',
        revision: info?.revision || '',
        error: 'No se pudo consultar Git. Comprueba el checkout y Git en PATH.',
        root,
        node: process.versions.node,
      };
    }
  }
  function configure(body) {
    requireIdle();
    const { configurationReady, fileSecrets, ...connection } = body;
    const publicTarget = validateTarget(connection, { allowHttp });
    const old = targets.get(publicTarget.id);
    if (!old && targets.size >= 20)
      throw new LocalError('El máximo es de 20 instalaciones por sesión.');
    const username = body.username || (branchManaged ? '' : old?.credentials?.username) || '',
      password = body.password || (branchManaged ? '' : old?.credentials?.password) || '';
    if (
      typeof username !== 'string' ||
      typeof password !== 'string' ||
      username.length > 128 ||
      /[\x00-\x1f\x7f]/.test(username) ||
      Buffer.byteLength(password) > 1024
    )
      throw new LocalError('Credenciales SFTP inválidas.');
    // Credentials are never returned by snapshots. A changed host/user invalidates the old password.
    const changedHost =
      old && (old.public.host !== publicTarget.host || old.public.port !== publicTarget.port);
    const changedUser = old && body.username && body.username !== old.credentials?.username;
    const credentials =
      username && password && ((!changedHost && !changedUser) || body.password)
        ? { username, password, expires: Date.now() + 30 * 60 * 1000 }
        : null;
    if (
      old &&
      JSON.stringify(old.public) === JSON.stringify(publicTarget) &&
      (!old.credentials ||
        (old.credentials.username === credentials?.username &&
          old.credentials.password === credentials?.password)) &&
      old.configurationReady === (configurationReady !== false) &&
      old.fileSecrets === (fileSecrets !== false)
    ) {
      old.credentials = credentials;
      selected = publicTarget.id;
      return;
    }
    targets.set(publicTarget.id, { public: publicTarget, credentials });
    targets.get(publicTarget.id).configurationReady = body.configurationReady !== false;
    targets.get(publicTarget.id).fileSecrets = body.fileSecrets !== false;
    selected = publicTarget.id;
    reset();
  }
  function select(body) {
    requireIdle();
    if (body.process !== undefined && !Object.hasOwn(plans, body.process))
      throw new LocalError('Proceso desconocido.', 400);
    if (body.id !== undefined && !targets.has(body.id))
      throw new LocalError('Instalación desconocida.', 400);
    if (
      (body.process !== undefined && body.process !== processKind) ||
      (body.id !== undefined && body.id !== selected)
    ) {
      processKind = body.process || processKind;
      selected = body.id || selected;
      reset();
    }
  }
  function forget(environment) {
    requireIdle();
    const current = environment ? targets.get(environment) : target();
    if (!current) return;
    current.credentials = null;
    if (environment && environment !== selected) return;
    for (const id of [
      'connect',
      'compare',
      'maintenance',
      'upload',
      'passenger',
      'restart',
      'smoke',
      'accept',
    ])
      completed.delete(id);
    comparison = null;
    removal = null;
    for (const id of ['inventory', 'remove', 'cleanup']) completed.delete(id);
  }
  function renewAccess(body) {
    requireIdle();
    const current = target();
    if (
      body.environment !== current.public.environment ||
      body.host?.toLowerCase() !== current.public.host.toLowerCase() ||
      Number(body.port) !== Number(current.public.port) ||
      body.remoteDir !== current.public.remoteDir ||
      body.fingerprint?.trim().replace(/=$/, '') !== current.public.fingerprint
    )
      throw new LocalError(
        'Cambió el acceso SFTP. Aplica el acceso y revisa el plan de nuevo.',
        409,
      );
    if (
      typeof body.username !== 'string' ||
      !body.username ||
      body.username.length > 128 ||
      /[\x00-\x1f\x7f]/.test(body.username) ||
      typeof body.password !== 'string' ||
      !body.password ||
      Buffer.byteLength(body.password) > 1024 ||
      /\x00/.test(body.password)
    )
      throw new LocalError('Credenciales SFTP inválidas.', 400);
    current.credentials = {
      username: body.username,
      password: body.password,
      expires: Date.now() + 30 * 60 * 1000,
    };
  }
  function clear(environment) {
    requireIdle();
    targets.delete(environment);
    if (selected === environment) {
      selected = '';
      reset();
    }
  }
  function stageRuntime(body) {
    requireIdle();
    runtimeCleanup = null;
    const current = target();
    if (body.environment !== current.public.environment || body.destination !== 'dinahosting')
      throw new LocalError('La generación pertenece a otro destino.', 409);
    validateEnvelope(body.encoded);
    const prefix = current.public.remoteDir.replace(/\/$/, '') + '/.local/runtime/';
    if (
      !body.runtimeFile.startsWith(prefix) ||
      !body.secretFile.startsWith(prefix) ||
      body.runtimeFile.includes('/../') ||
      body.secretFile.includes('/../')
    )
      throw new LocalError('Ruta de generación inválida.', 400);
    current.runtime = { ...body, uploaded: false, passengerConfigured: false };
    log(
      `Preparados en memoria: ${body.runtimeFile} y ${body.secretFile}. Contraseña de generación guardada cifrada en el almacén por el navegador; archivos remotos pendientes de subida.`,
    );
    for (const id of [
      'runtime',
      'upload',
      'passenger',
      'restart',
      'smoke',
      'accept',
    ])
      completed.delete(id);
  }
  async function killChild() {
    if (!currentChild) return;
    if (process.platform === 'win32')
      await exec('taskkill', ['/pid', String(currentChild.pid), '/T', '/F'], {
        env: safeEnv,
        windowsHide: true,
      }).catch(() => {});
    else if (currentChild.connected) currentChild.send({ type: 'stop' }, () => {});
    else currentChild.kill();
  }
  async function run(file, args, options) {
    if (runner) return runner(file, args, options);
    try {
      await runPtyCommand(file, args, {
        cwd: root,
        env: options.env,
        size,
        output: (t) => terminal.append(t),
        started: (child) => {
          currentChild = child;
          if (closing) void killChild();
        },
      });
    } catch {
      throw new LocalError(
        'El comando local falló. Revisa su salida, corrige el problema y repite el paso.',
      );
    } finally {
      currentChild = null;
    }
  }
  async function withSftp(operation) {
    const t = target();
    if (!t.credentials || Date.now() >= t.credentials.expires) {
      t.credentials = null;
      throw new LocalError(
        'La sesión SFTP ha caducado o no tiene acceso. Desbloquea el almacén unificado y repite el paso para renovarla.',
      );
    }
    const client = await sftpFactory();
    currentSftp = client;
    const timeout = setTimeout(
      () => {
        client.client?.destroy?.();
        void client.end().catch(() => {});
      },
      30 * 60 * 1000,
    );
    let fingerprintError;
    try {
      await client.connect(
        connectOptions(t.public, t.credentials, (error) => {
          fingerprintError = error;
        }),
      );
      return await operation(client, t.public);
    } catch (error) {
      if (fingerprintError) throw fingerprintError;
      if (error instanceof LocalError) throw error;
      throw new LocalError(
        'La operación SFTP falló. Comprueba huella SSH, acceso, ruta, permisos y conexión. Mantén el sitio detenido si la operación no terminó.',
      );
    } finally {
      clearTimeout(timeout);
      await client.end().catch(() => {});
      if (currentSftp === client) currentSftp = null;
    }
  }
  async function manifest() {
    if (
      info.fingerprint !== undefined &&
      (
        await readFile(resolve(root, '.generated/SOURCE_FINGERPRINT'), 'utf8').catch(() => '')
      ).trim() !== info.fingerprint
    )
      throw new LocalError('Las fuentes no corresponden al build. Vuelve a construir.');
    return manifestReader(root, {
      environment: target().public.environment,
      revision: info.revision,
    });
  }
  async function perform(id, body) {
    await refresh();
    for (const operation of stepOperations('dinahosting', id, processKind))
      log(`Previsto: ${operation}`);
    const t = target().public;
    if (id !== 'probe' && processKind !== 'uninstall' && !target().configurationReady)
      throw new LocalError(
        'Carga y valida todas las capas en Configuración antes de ejecutar el proceso.',
      );
    if (branchManaged && (info.error || deploymentEnvironment(info.branch) !== t.environment))
      throw new LocalError('El checkout cambió. Aplica la configuración del entorno actual.');
    if (id === 'probe') {
      const value = await probeFingerprint(t, sftpFactory);
      log(
        `Huella presentada por el servidor: ${value}. Compárala por un canal de confianza antes de guardarla.`,
      );
      return;
    }
    const [major, minor] = process.versions.node.split('.').map(Number);
    if (
      major < 22 ||
      (major === 22 && minor < 16) ||
      info.error ||
      (branchManaged
        ? deploymentEnvironment(info.branch) !== t.environment
        : info.branch !== t.branch)
    )
      throw new LocalError(
        'Comprueba Node y Git: la rama del checkout debe coincidir con la instalación seleccionada.',
      );
    if (processSteps().includes('git-clean') && id !== 'git-clean' && !completed.has('git-clean'))
      throw new LocalError('Completa primero la comprobación de Git.');
    if (id === 'git-clean') {
      if (needsGitConfirmation(info, body)) throw new LocalError(dirtyGitWarning);
      log(
        info.dirty
          ? 'Usuario: continuar con cambios Git; la versión podría no ser trazable.'
          : 'Git limpio. Se puede continuar.',
        'success',
      );
      return;
    }
    if (id === 'prepare') {
      log(`Node ${process.versions.node} · rama ${info.branch} · revisión ${info.revision}`);
      log(
        `Raíz local: ${root}. Destino ${t.environment}: ${t.host}:${t.port}${t.remoteDir}. URL: ${t.url}`,
      );
      return;
    }
    if (processKind === 'uninstall') {
      if (id === 'retire' || id === 'cleanup') {
        if (body.confirmation !== 'confirmed')
          throw new LocalError('Revisa las tareas manuales y confirma antes de continuar.');
        log(`Usuario: ${definitions[id].title}, confirmado manualmente.`, 'success');
        return;
      }
      removalRoot(t.remoteDir);
      for (const other of targets.values())
        if (
          other.public.id !== t.id &&
          other.public.host.toLowerCase() === t.host.toLowerCase() &&
          other.public.port === t.port &&
          (other.public.remoteDir === t.remoteDir ||
            other.public.remoteDir.startsWith(t.remoteDir + '/') ||
            t.remoteDir.startsWith(other.public.remoteDir + '/'))
        )
          throw new LocalError(
            'La carpeta SFTP se solapa con otra instalación configurada. Se bloquea la desinstalación.',
          );
      if (id === 'connect') {
        log(`SFTP ${t.host}:${t.port}: verificar huella SSH y existencia de ${t.remoteDir}.`);
        await withSftp(async (client) => {
          // The inventory step will also verify all ancestors without following links.
          if ((await client.exists(t.remoteDir)) !== 'd')
            throw new LocalError(
              'La carpeta SFTP de la aplicación debe existir y ser un directorio.',
            );
        });
        log(`Conexión de retirada comprobada: ${t.remoteDir}.`, 'success');
        return;
      }
      if (id === 'block-http') {
        if (!completed.has('retire') || completed.get('retire').skipped)
          throw new LocalError('Confirma Passenger detenido y las copias antes de bloquear HTTP.');
        await withSftp((client) => blockDirectoryHttp(client, t));
        log(
          `Reemplazado y verificado ${t.remoteDir}/.htaccess · bloqueo HTTP completo · 0644.`,
          'success',
        );
        return;
      }
      if (id === 'inventory') {
        const entries = await withSftp((client) => inventoryRemoval(client, t.remoteDir));
        removal = {
          id: randomUUID(),
          root: t.remoteDir,
          entries,
          removed: new Set(),
          failures: new Map(),
          usable: true,
        };
        log(
          `Inventario preparado: ${entries.length} entradas en ${t.remoteDir}. Revisa la lista completa antes de confirmar.`,
        );
        return;
      }
      if (id === 'remove') {
        if (
          !removal?.usable ||
          removal.root !== t.remoteDir ||
          body.plan !== removal.id ||
          body.confirmation !== 'confirmed'
        )
          throw new LocalError('Enumera el contenido y confirma el inventario de borrado vigente.');
        const reviewed = removal;
        reviewed.usable = false;
        // Any attempted removal requires a fresh generation before publishing again.
        delete target().runtime;
        onRemoval();
        try {
          await withSftp(async (client) => {
            await verifyDirectoryHttpBlock(client, t);
            return removeInventory(
              client,
              t.remoteDir,
              reviewed.entries,
              (done, total, entry, failure) => {
                if (failure) reviewed.failures.set(entry.path, failure);
                else reviewed.removed.add(entry.path);
                progress = {
                  done,
                  total,
                  deleted: reviewed.removed.size,
                  failed: reviewed.failures.size,
                };
                log(
                  failure
                    ? `No eliminado ${done}/${total}: ${failure} Se continúa con las demás entradas.`
                    : `Eliminado ${done}/${total}: ${entry.path}${entry.type === 'directory' ? '/' : ''}`,
                  failure ? 'warn' : '',
                );
              },
            );
          });
          reviewed.remaining = [];
          reviewed.remainingVerified = true;
          for (const entry of reviewed.entries) reviewed.removed.add(entry.path);
          if (progress) {
            progress.deleted = reviewed.removed.size;
            progress.failed = 0;
          }
        } catch (cause) {
          reviewed.remaining =
            cause.remaining ??
            reviewed.entries.filter((entry) => !reviewed.removed.has(entry.path));
          reviewed.remainingVerified = cause.remainingVerified === true;
          if (reviewed.remainingVerified) {
            const pending = new Set(reviewed.remaining.map((entry) => entry.path));
            for (const entry of reviewed.entries)
              if (!pending.has(entry.path)) reviewed.removed.add(entry.path);
            if (progress) {
              progress.deleted = reviewed.removed.size;
              progress.failed = reviewed.entries.length - reviewed.removed.size;
            }
          }
          log(
            `Borrado finalizado: ${reviewed.removed.size} eliminadas; ${reviewed.remaining.length} pendientes${reviewed.remainingVerified ? ' verificadas' : ' de comprobar'}.`,
            'warn',
          );
          for (const entry of reviewed.remaining)
            log(
              `Pendiente de borrar: ${entry.path}${entry.type === 'directory' ? '/' : ''} · ${reviewed.failures.get(entry.path) || 'Sin eliminación confirmada; revisar el inventario.'}`,
              'warn',
            );
          throw cause;
        }
        log(
          `Contenido SFTP eliminado y carpeta vacía verificada: ${t.remoteDir}. Retira ahora los recursos exclusivos desde el panel.`,
          'success',
        );
        return;
      }
      throw new LocalError('Paso desconocido.', 400);
    }
    const childEnv = {
      ...safeEnv,
      WEB_TEMPLATE_ROOT: root,
      WEB_TEMPLATE_DESTINATION: 'dinahosting',
      WEB_TEMPLATE_ENVIRONMENT: t.environment,
      APP_REVISION: info.revision,
    };
    if (id === 'dependencies') {
      log(
        `Ejecutando npm ci en ${root}; reinstalación local de node_modules desde package-lock.json.`,
      );
      await run(process.execPath, [await npmCli(safeEnv), 'ci'], { env: childEnv });
      log('npm ci terminó con código 0.', 'success');
      return;
    }
    if (id === 'build') {
      await access(resolve(root, 'node_modules/typescript/bin/tsc'));
      await run(process.execPath, [await npmCli(safeEnv), 'run', 'test:release'], {
        env: childEnv,
      });
      await refresh();
      artifact = await manifest();
      log(
        `Paquete: ${artifact.project} · ${artifact.environment} · ${artifact.revision} · ${artifact.files.length} ficheros.`,
      );
      for (const file of artifact.files)
        log(
          `Archivo del paquete local: ${resolve(root, 'release/node', file.path)} · ${file.size} bytes · SHA-256 ${file.hash}`,
        );
      return;
    }
    const current = await manifest();
    if (!artifact || current.digest !== artifact.digest)
      throw new LocalError(
        'El paquete local cambió. Repite construcción, validación y comparación.',
      );
    if (id === 'prune-runtime') {
      const generated = target().runtime;
      if (
        !generated?.uploaded ||
        !generated.passengerConfigured ||
        ['restart', 'smoke', 'accept'].some(
          (step) => !completed.has(step) || completed.get(step).skipped,
        )
      )
        throw new LocalError(
          'Completa publicación, reinicio, smoke y aceptación sin omisiones antes de limpiar runtimes.',
        );
      await verifyRuntime?.(generated.generation);
      runtimeCleanup = await withSftp((client) =>
        pruneRuntimeDirectories(client, t, generated, log, runtimeCleanup?.keyGenerations),
      );
      runtimeCleanup.job = job.id;
      log(
        `Limpieza de runtimes: ${runtimeCleanup.removed.length} carpetas eliminadas; ${runtimeCleanup.remaining.length} pendientes. Generación conservada: ${runtimeCleanup.kept}.`,
      );
      if (!runtimeCleanup.verified || runtimeCleanup.remaining.length)
        throw new LocalError(
          'La limpieza de runtimes está incompleta. Revisa las carpetas pendientes y repite el paso.',
        );
      return;
    }
    if (definitions[id]?.manual) {
      if (body.confirmation !== 'confirmed')
        throw new LocalError('Revisa las tareas manuales y confirma antes de continuar.');
      if (id === 'maintenance') {
        if (
          !comparison ||
          comparison.digest !== current.digest ||
          !completed.has('compare') ||
          completed.get('compare')?.skipped ||
          (body.plan !== undefined && comparison.id !== body.plan)
        )
          throw new LocalError('Compara el paquete antes de confirmar mantenimiento y subida.');
        comparison.authorized = true;
      }
      if (id === 'restart' && branchManaged && !target().runtime?.uploaded)
        throw new LocalError(
          'Publica la configuración y el sobre del runtime antes de activar Passenger.',
        );
      if (id === 'restart' && branchManaged && !target().runtime?.passengerConfigured)
        throw new LocalError('Configura Passenger automáticamente antes de activar la aplicación.');
      if (id === 'restart' && target().runtime) await verifyRuntime?.(target().runtime.generation);
      log(`Usuario: ${definition(id).title}, confirmado manualmente.`, 'success');
      return;
    }
    if (id === 'config') {
      config = configReader
        ? await configReader()
        : JSON.parse(
            (
              await exec(
                process.execPath,
                [resolve(import.meta.dirname, 'dinahosting-config-worker.mjs'), root],
                { env: safeEnv, timeout: 15000, maxBuffer: 65536 },
              )
            ).stdout,
          );
      if (
        config.error ||
        config.project !== artifact.project ||
        config.environment !== artifact.environment
      )
        throw new LocalError(
          'El perfil público Passenger no corresponde al paquete. Revisa la configuración versionada.',
        );
      log(
        `Perfil Passenger válido: ${config.project} · ${config.environment}. Identidad contrastada con release/node.`,
        'success',
      );
      return;
    }
    if (id === 'runtime') {
      if (!target().runtime)
        throw new LocalError(
          'Genera la configuración y los secretos del runtime desde el almacén unificado desbloqueado.',
        );
      await verifyRuntime?.(target().runtime.generation);
      log(
        `Generación preparada en memoria: ${target().runtime.runtimeFile} y ${target().runtime.secretFile}. Pendiente de subida SFTP.`,
      );
      log(
        'Runtime preparado para publicar. El YAML conserva las referencias y el sobre contiene solo los secretos del servidor.',
        'success',
      );
      return;
    }
    if (id === 'connect') {
      log(
        `Conectando por SFTP a ${t.host}:${t.port}; verificar huella SSH fijada y carpeta ${t.remoteDir}.`,
      );
      await withSftp(async (client, profile) => {
        const result = await client.exists(profile.remoteDir);
        if (result && result !== 'd')
          throw new LocalError('La carpeta de aplicación debe ser un directorio y no un enlace.');
      });
      log(`Conexión y tipo de destino comprobados: ${t.remoteDir}.`, 'success');
      return;
    }
    if (id === 'compare') {
      log(
        `Comparando ${current.files.length} archivos de ${resolve(root, 'release/node')} con ${t.remoteDir} mediante SHA-256.`,
      );
      comparison = {
        id: randomUUID(),
        digest: current.digest,
        entries: await withSftp((client, profile) =>
          comparePackage(client, comparisonTarget(profile), current, (done, total) => {
            progress = { done, total };
          }),
        ),
      };
      const actions = { create: 'CREAR', replace: 'REEMPLAZAR', same: 'SIN CAMBIOS' };
      for (const entry of comparison.entries)
        if (entry.action !== 'extra')
          log(
            `${actions[entry.action]}: ${resolve(root, 'release/node', entry.path)} → ${t.remoteDir}/${entry.path} · ${entry.size} bytes`,
          );
      const extras = comparison.entries.filter((entry) => entry.action === 'extra').length;
      if (extras)
        log(
          `Revisión SFTP: ${extras} ficheros o enlaces públicos extra detectados. La limpieza se hará tras verificar la subida, según la autorización de Activar mantenimiento.`,
          'warn',
        );
      log(
        `Plan de comparación preparado: ${current.files.length} archivos del paquete y ${extras} extras; sin escrituras remotas.`,
        'success',
      );
      return;
    }
    if (id === 'upload') {
      if (target().runtime) target().runtime.passengerConfigured = false;
      if (branchManaged && !target().runtime)
        throw new LocalError('Genera el runtime desde Configuración antes de subir.');
      if (target().runtime) await verifyRuntime?.(target().runtime.generation);
      if (
        !comparison ||
        !comparison.authorized ||
        (body.plan !== undefined && comparison.id !== body.plan) ||
        comparison.digest !== current.digest ||
        !completed.has('compare') ||
        completed.get('compare')?.skipped ||
        !completed.has('maintenance') ||
        completed.get('maintenance')?.skipped
      )
        throw new LocalError('Confirma mantenimiento y revisa el plan de subida vigente.');
      const reviewed = comparison.entries;
      const count = await withSftp(async (client, profile) => {
        const remote = comparisonTarget(profile);
        const copied = await uploadPackage(client, remote, current, reviewed, (done, total, path) => {
          progress = { done, total };
          log(
            `Copiado y verificado ${done}/${total}: ${resolve(root, 'release/node', path)} → ${t.remoteDir}/${path} · SHA-256 correcto`,
          );
        });
        log('Paquete verificado. Revalidando la lista de extras autorizada en Activar mantenimiento.');
        let deleted = 0;
        let failed = 0;
        const result = await removeExtraFiles(client, remote, current, reviewed, (done, total, entry, failure) => {
          if (failure) failed++;
          else deleted++;
          progress = { done, total, deleted, failed };
          if (failure) log(failure, 'warn');
          else log(`Extra eliminado y verificado: ${entry.path}`, 'success');
        });
        comparison.entries = result.entries;
        const remaining = result.entries.filter((entry) => entry.action === 'extra');
        const initialExtras = reviewed.filter((entry) => entry.action === 'extra').length;
        if (remaining.length)
          throw new LocalError(`Quedan ${remaining.length} extras públicos sin eliminar. Mantén el sitio en mantenimiento y revisa una comparación nueva.`);
        log(`Limpieza SFTP completada: ${initialExtras} extras eliminados; no quedan extras públicos detectados.`, 'success');
        return copied;
      });
      log(
        `Copia del paquete completada: ${count} ficheros copiados/verificados. Continúa la publicación del runtime si hay una generación preparada.`,
        'success',
      );
      const generated = target().runtime;
      if (generated) {
        await withSftp(async (client, profile) => {
          const secretsTarget = { ...profile, secretFile: generated.secretFile };
          log(
            `Comprobando/publicando sobre cifrado de generación: ${generated.secretFile} (permiso de creación 0600).`,
          );
          const existing = await downloadSecrets(client, secretsTarget);
          if (existing.exists && existing.version !== digest(Buffer.from(generated.encoded)))
            throw new LocalError('El sobre de esta generación cambió. Genera un runtime nuevo.');
          if (!existing.exists)
            await uploadSecrets(client, secretsTarget, {
              encoded: generated.encoded,
              version: 'missing',
              reference: remoteSecretReference(secretsTarget),
            });
          log(
            `Sobre remoto ${existing.exists ? 'existente comprobado' : 'creado y verificado'}: ${generated.secretFile}`,
          );
          const configuration = await readRemoteYaml(client, generated.runtimeFile);
          if (configuration.exists && configuration.version !== digest(Buffer.from(generated.yaml)))
            throw new LocalError(
              'La configuración de esta generación cambió. Genera un runtime nuevo.',
            );
          if (!configuration.exists)
            await saveRemoteYaml(client, generated.runtimeFile, generated.yaml, 'missing');
          log(
            `YAML remoto ${configuration.exists ? 'existente comprobado' : 'creado y verificado'}: ${generated.runtimeFile}${configuration.exists ? '' : ' (permiso de creación 0600)'}.`,
          );
        });
        generated.uploaded = true;
        log(
          'Configuración efectiva y subconjunto cifrado publicados en una generación nueva. La instalación anterior se conserva.',
          'success',
        );
      }
      return;
    }
    if (id === 'passenger') {
      const generated = target().runtime;
      if (!generated?.uploaded || body.generation !== generated.generation)
        throw new LocalError('La generación cambió o todavía no está publicada. Recarga el plan.');
      generated.passengerConfigured = false;
      await verifyRuntime?.(generated.generation);
      try {
        await withSftp(async (client, profile) => {
          const envelope = await downloadSecrets(client, {
            ...profile,
            secretFile: generated.secretFile,
          });
          const configuration = await readRemoteYaml(client, generated.runtimeFile);
          if (
            envelope.version !== digest(Buffer.from(generated.encoded)) ||
            configuration.version !== digest(Buffer.from(generated.yaml))
          )
            throw new LocalError(
              'La generación remota cambió o está incompleta. Repite la subida antes de configurar Passenger.',
            );
          await configurePassenger(client, profile, generated, body.password);
          for (const path of [
            '.local/.htaccess',
            generated.runtimeFile
              .slice(profile.remoteDir.length + 1)
              .replace(/runtime\.yaml$/, 'passenger-key.json'),
            '.htaccess',
          ])
            log(
              `Archivo Passenger escrito y verificado: ${profile.remoteDir}/${path} · ${path.endsWith('.json') ? '0600' : '0644'}`,
            );
          log(`Ruta de runtime configurada para Passenger: ${generated.serverRuntimeFile}`);
        });
        generated.passengerConfigured = true;
      } finally {
        delete body.password;
      }
      log(
        'Variables Passenger y protección de .local actualizadas y verificadas. Reinicia la aplicación desde el panel.',
        'success',
      );
      return;
    }
    if (id === 'smoke') {
      const origin = new URL(t.url).origin;
      const checkedFetch = async (url, options) => {
        if (new URL(url).origin !== origin)
          throw new LocalError('Smoke fuera del origen seleccionado.');
        log(`HTTP GET ${new URL(url).pathname} · sin redirecciones`);
        const response = await fetch(url, { ...options, redirect: 'error' });
        log(`HTTP ${response.status}: ${new URL(url).pathname}`);
        return response;
      };
      await smokeCheck(
        t.url,
        {
          project: artifact.project,
          environment: artifact.environment,
          revision: artifact.revision,
        },
        checkedFetch,
      );
      if (smokeCheck === smoke) {
        const protectedPaths = [
          '.local/diagnostics/auth.log',
          '.local/diagnostics/health.log',
          '.local/diagnostics/database.log',
          'config/base.yaml',
          'apps/backend/dist/server.js',
          'start.cjs',
          'package.json',
          'REVISION',
          'ENVIRONMENT',
          'APPLICATION',
          '_product/backend.cjs',
          '_product/definition.cjs',
          'product/config/base.yaml',
          'swagger-ui/swagger-ui-bundle.js',
          '.htaccess',
        ];
        const generated = target().runtime;
        if (generated)
          protectedPaths.push(
            generated.runtimeFile.slice(t.remoteDir.length + 1),
            generated.secretFile.slice(t.remoteDir.length + 1),
            generated.runtimeFile
              .slice(t.remoteDir.length + 1)
              .replace(/runtime\.yaml$/, 'passenger-key.json'),
          );
        await verifyProtectedPaths(checkedFetch, t.url, protectedPaths);
      }
      log(
        'Smoke de la revisión publicada y recursos correctos. Login y escrituras requieren aceptación manual.',
        'success',
      );
      return;
    }
    throw new LocalError('Paso desconocido.', 400);
  }
  function launch(id, body = {}) {
    requireIdle();
    guard(id);
    target();
    const plan = processSteps();
    if (id !== 'probe' && !plan.includes(id)) throw new LocalError('Paso desconocido.', 400);
    if (id !== 'passenger' && (body.password !== undefined || body.generation !== undefined))
      throw new LocalError('La clave y generación solo se admiten al configurar Passenger.', 400);
    if (id !== 'probe' && plan.slice(0, plan.indexOf(id)).some((step) => !completed.has(step)))
      throw new LocalError('Completa primero los pasos anteriores.');
    if (id !== 'probe') for (const step of plan.slice(plan.indexOf(id))) completed.delete(step);
    if (['prepare', 'dependencies', 'build'].includes(id)) {
      artifact = config = comparison = null;
    } else if (['config', 'connect', 'compare'].includes(id)) comparison = null;
    if (processKind === 'uninstall' && ['prepare', 'retire', 'connect', 'inventory'].includes(id))
      removal = null;
    if (processKind === 'update' && id !== 'prune-runtime') runtimeCleanup = null;
    job = {
      id: randomUUID(),
      step: id,
      status: 'running',
      startedAt: new Date().toISOString(),
      error: null,
    };
    const currentJob = job;
    progress = null;
    log(id === 'probe' ? 'Consultando huella SSH sin autenticar…' : `${definition(id).title}…`);
    void perform(id, body)
      .then(
        () => {
          if (closing) return;
          currentJob.status = 'passed';
          if (id !== 'probe')
            completed.set(id, {
              time: new Date().toLocaleTimeString('es-ES'),
              manual: Boolean(definitions[id].manual || (id === 'git-clean' && info.dirty)),
              ...(id === 'git-clean' && body.confirmation
                ? { confirmation: body.confirmation }
                : {}),
            });
          log('Operación completada.', 'success');
        },
        (error) => {
          currentJob.status = 'failed';
          currentJob.error =
            error instanceof LocalError
              ? error.message
              : 'La operación falló. Revisa el paquete, configuración y disponibilidad del destino.';
          log(currentJob.error, 'warn');
        },
      )
      .finally(() => {
        delete body.password;
        currentJob.finishedAt = new Date().toISOString();
        history.push({ ...currentJob, process: processKind, target: selected });
        if (history.length > 100) history.shift();
      });
    return currentJob.id;
  }
  async function snapshot() {
    if (!active()) await refresh();
    for (const t of targets.values())
      if (t.credentials && Date.now() >= t.credentials.expires) t.credentials = null;
    const list = [...targets.values()].map((t) => ({
      ...t.public,
      hasCredentials: Boolean(t.credentials),
      configurationReady: t.configurationReady,
      fileSecrets: t.fileSecrets,
    }));
    return {
      checkout: info,
      process: processKind,
      targets: list,
      selected,
      config: config
        ? {
            ...config,
            paths: config.paths
              ? remoteConfigurationPaths(config.paths, target().public.remoteDir)
              : undefined,
          }
        : null,
      built: artifact
        ? {
            project: artifact.project,
            environment: artifact.environment,
            revision: artifact.revision,
            files: artifact.files.length,
          }
        : null,
      comparison: comparison
        ? {
            id: comparison.id,
            entries: comparison.entries.map(
              ({ previous, modified, mode, uid, gid, ...entry }) => entry,
            ),
          }
        : null,
      removal: removal
        ? {
            id: removal.id,
            root: removal.root,
            usable: removal.usable,
            entries: removal.entries.map(({ path, type, size }) => ({
              path,
              type,
              size,
              deleted: removal.removed.has(path),
              error: removal.failures.get(path),
            })),
            remainingVerified: removal.remainingVerified,
            remaining: removal.remaining?.map(({ path, type, size }) => ({
              path,
              type,
              size,
              error: removal.failures.get(path),
            })),
          }
        : null,
      progress,
      runtimeCleanup,
      job: job && { ...job },
      secretsBusy,
      runtimeGeneration: targets.get(selected)?.runtime
        ? {
            generation: targets.get(selected).runtime.generation,
            runtimeFile: targets.get(selected).runtime.serverRuntimeFile,
            keyEnv: targets.get(selected).runtime.keyEnv,
            uploaded: targets.get(selected).runtime.uploaded,
            passengerConfigured: targets.get(selected).runtime.passengerConfigured,
          }
        : null,
      steps: processSteps().map((id) => ({
        id,
        ...definition(id),
        operations: stepOperations('dinahosting', id, processKind),
        ...(id === 'git-clean'
          ? { manual: Boolean(info?.dirty), review: gitCleanReview(info) }
          : {}),
        ...(id === 'cleanup' && completed.get('remove')?.skipped
          ? {
              description:
                'El borrado SFTP se ha omitido: la carpeta puede conservar archivos y datos. Revisa y retira manualmente ese contenido antes de cerrar la desinstalación. ' +
                definitions.cleanup.description.replace(
                  'El contenido SFTP ya está eliminado. ',
                  '',
                ),
            }
          : {}),
        completed: completed.get(id) || null,
      })),
      logs: [...logs],
      history: [...history],
      terminal: terminal.snapshot(),
    };
  }
  async function skip(id, body = {}) {
    requireIdle();
    guard('skip');
    await refresh();
    requireIdle();
    if (!processSteps().includes(id)) throw new LocalError('Paso desconocido.', 400);
    if (id === 'git-clean') {
      if (info?.error) throw new LocalError(info.error);
      if (needsGitConfirmation(info, body)) throw new LocalError(dirtyGitWarning);
    }
    completed.set(id, {
      time: new Date().toLocaleTimeString('es-ES'),
      manual: id === 'git-clean' && info.dirty,
      skipped: true,
      ...(id === 'git-clean' && body.confirmation ? { confirmation: body.confirmation } : {}),
    });
    const now = new Date().toISOString();
    job = {
      id: randomUUID(),
      step: id,
      status: 'skipped',
      error: null,
      startedAt: now,
      finishedAt: now,
    };
    if (id === 'remove' && removal) removal.usable = false;
    history.push({ ...job, process: processKind, target: selected });
    if (history.length > 100) history.shift();
    log(
      id === 'git-clean'
        ? info.dirty
          ? 'Git comprobado: el usuario confirma continuar con una versión que podría no ser trazable.'
          : 'Git comprobado: limpio.'
        : `${definition(id).title}: omitido por el usuario, sin ejecutar ni verificar.`,
      'warn',
    );
    return job.id;
  }
  const resize = (cols, rows) => {
    const dimensions = terminalDimensions(cols, rows);
    if (!dimensions) throw new LocalError('Tamaño de terminal inválido.', 400);
    size = dimensions;
    currentChild?.resize?.(size.cols, size.rows);
  };
  async function close() {
    closing = true;
    for (const t of targets.values()) t.credentials = null;
    await killChild();
    currentSftp?.client?.destroy?.();
    await currentSftp?.end().catch(() => {});
  }
  async function secrets(body, write = false) {
    requireIdle();
    guard('secrets');
    if (branchManaged) await refresh();
    const profile = target().public;
    if (!target().configurationReady)
      throw new LocalError(
        'Carga y valida las capas en Configuración antes de abrir los secretos.',
        409,
      );
    if (target().fileSecrets === false)
      throw new LocalError(
        'El runtime no utiliza secretos en fichero. Usa el proveedor configurado.',
        409,
      );
    if (body.target !== profile.id)
      throw new LocalError('La instalación seleccionada ha cambiado. Vuelve a abrir sus secretos.');
    secretsBusy = true;
    try {
      return await withSftp(async (client) => {
        if (write) {
          const saved = await uploadSecrets(client, profile, body);
          for (const step of ['restart', 'smoke', 'accept']) completed.delete(step);
          log(
            'Sobre cifrado remoto guardado por SFTP. Revisa la clave del runtime y reinicia Passenger si cambió la contraseña.',
            'success',
          );
          return saved;
        }
        return {
          ...(await downloadSecrets(client, profile)),
          target: profile.id,
          reference: remoteSecretReference(profile),
        };
      });
    } finally {
      secretsBusy = false;
    }
  }
  async function configurationFiles({ target: id, files }) {
    requireIdle();
    guard('configuration');
    if (branchManaged) await refresh();
    if (target().public.id !== id)
      throw new LocalError('El destino cambió. Recarga la configuración.');
    secretsBusy = true;
    try {
      return await withSftp(async (client) => {
        const result = [];
        for (const file of files)
          result.push(
            file.content === undefined
              ? await readRemoteYaml(client, file.path)
              : await saveRemoteYaml(client, file.path, file.content, file.version),
          );
        return result;
      });
    } finally {
      secretsBusy = false;
    }
  }
  function runtimeConfiguration({ url, secretFile, fileSecrets = true }) {
    // Public YAML can be inspected before any SFTP installation is configured.
    if (!targets.has(selected)) return;
    requireIdle();
    const t = target();
    const next = validateTarget({ ...t.public, url, secretFile }, { allowHttp });
    if (next.url !== t.public.url || next.secretFile !== t.public.secretFile) reset();
    t.public = next;
    t.configurationReady = true;
    t.fileSecrets = fileSecrets;
  }
  function configurationPending() {
    requireIdle();
    if (targets.has(selected)) targets.get(selected).configurationReady = false;
  }
  return {
    invalidateRuntime() {
      requireIdle();
      for (const target of targets.values()) delete target.runtime;
      for (const id of ['runtime', 'upload', 'restart', 'smoke', 'accept']) completed.delete(id);
    },
    stageRuntime,
    configurationFiles,
    runtimeConfiguration,
    configurationPending,
    secrets,
    configure,
    renewAccess,
    select,
    forget,
    clear,
    launch,
    skip,
    snapshot,
    resize,
    close,
    activity: () => ({ busy: active() }),
  };
}
