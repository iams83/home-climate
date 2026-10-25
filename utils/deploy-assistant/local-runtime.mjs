import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, access, realpath } from 'node:fs/promises';
import { resolve, dirname, delimiter } from 'node:path';
import { createServer } from 'node:net';
import { randomUUID, createHash } from 'node:crypto';
import {
  gitCleanStep,
  gitCleanReview,
  needsGitConfirmation,
  dirtyGitWarning,
} from './git-clean-check.mjs';
import { smoke } from '../../scripts/smoke.mjs';
import { sourceFingerprint } from '../../scripts/source-fingerprint.mjs';
import { stepOperations } from './step-operations.mjs';
import { createTerminalJournal, terminalDimensions, runPtyCommand } from './terminal-runtime.mjs';
import { deploymentEnvironment, localProfileEnvironment } from './deployment-runtime.mjs';
import {
  saveLocalGeneration,
  loadLocalGeneration,
  verifyLocalGeneration,
} from './local-runtime-generation.mjs';

const exec = promisify(execFile);
const here = import.meta.dirname;
const exists = async (path) => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};
export class LocalError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}
// Build/test children have no ambient credentials, private catalogs or integration DB switches.
export function publicEnvironment(source = process.env) {
  const allowed =
    /^(path|pathext|systemroot|windir|comspec|temp|tmp|tmpdir|home|userprofile|appdata|localappdata|programfiles|programfiles\(x86\)|lang|lc_all|term|ci)$/i;
  return {
    ...Object.fromEntries(Object.entries(source).filter(([key]) => allowed.test(key))),
    ...(source.WEB_TEMPLATE_CORE_DEVELOPMENT === '1' ? { WEB_TEMPLATE_CORE_DEVELOPMENT: '1' } : {}),
  };
}
export async function npmCli(env) {
  const bases = [dirname(process.execPath), ...(env.PATH || env.Path || '').split(delimiter)];
  const candidates = bases.flatMap((base) => [
    resolve(base, 'node_modules/npm/bin/npm-cli.js'),
    resolve(base, '../lib/node_modules/npm/bin/npm-cli.js'),
  ]);
  for (const base of bases) {
    try {
      const executable = await realpath(
        resolve(base, process.platform === 'win32' ? 'npm.cmd' : 'npm'),
      );
      candidates.push(resolve(dirname(executable), 'npm-cli.js'));
    } catch {
      /* try the next known npm layout */
    }
  }
  for (const path of candidates) if (await exists(path)) return path;
  throw new LocalError('No se encuentra npm. Instala Node con npm y reinicia el asistente.');
}
export async function gitCheckout(root, env) {
  const git = async (...args) =>
    (
      await exec('git', args, {
        cwd: root,
        env,
        encoding: 'utf8',
        timeout: 10000,
        maxBuffer: 2 ** 20,
      })
    ).stdout.trim();
  try {
    const branch = await git('branch', '--show-current');
    const sha = await git('rev-parse', '--verify', 'HEAD');
    const status = await git('status', '--porcelain', '--untracked-files=normal');
    const dirty = Boolean(status);
    if (!/^[a-f0-9]{40,64}$/.test(sha)) throw new Error();
    return {
      branch: branch || '(HEAD separado)',
      sha,
      dirty,
      revision: sha + (dirty ? '-dirty' : ''),
      fingerprint: sourceFingerprint(root),
      statusFingerprint: createHash('sha256').update(status).digest('hex'),
    };
  } catch {
    throw new LocalError('No se pudo consultar Git. Usa un checkout con commits y Git en PATH.');
  }
}
const definitions = {
  'git-clean': gitCleanStep,
  prepare: {
    id: 'prepare',
    title: 'Comprobar el checkout',
    description:
      'Comprueba Node, Git, rama y dependencias. Se trabaja con el contenido actual, incluidos cambios sin commit.',
    command: 'node --version · git branch --show-current',
    checks: ['Node ≥ 22.16', 'Rama Git: main → main; otras → dev', 'Raíz del repositorio fija'],
  },
  dependencies: {
    id: 'dependencies',
    title: 'Instalar dependencias',
    description:
      'Ejecuta npm ci con el lockfile. Reinstala node_modules; no modifica los datos privados.',
    command: 'npm ci',
    checks: ['Lockfile disponible', 'Aplicación detenida'],
  },
  build: {
    id: 'build',
    title: 'Construir la aplicación',
    description:
      'Compila frontend y backend desde este checkout y guarda el entorno y la revisión Git.',
    command: 'npm run build',
    checks: ['Dependencias disponibles', 'Aplicación detenida'],
  },
  config: {
    id: 'config',
    title: 'Validar configuración local',
    description:
      'Valida el perfil compuesto y muestra solo su proyección pública. No abre el sobre de secretos.',
    command: 'loadConfig · destino local',
    checks: ['Build de la rama actual', 'URL y puerto de loopback'],
  },
  runtime: {
    id: 'runtime',
    title: 'Generar runtime local',
    description:
      'Comprueba que las variables estén resueltas y que todos los secretos referenciados existan en el almacén desbloqueado. Después guarda el resultado efectivo con referencias y un sobre cifrado propio para el servidor.',
    command:
      'runtime.yaml + secrets.enc.json → .local/<entorno>/local/deployments/${deployment.id}',
    checks: [
      'Configuración y almacén guardados',
      'Variables válidas y secretos referenciados disponibles',
      'Contraseña propia por generación',
      'Aplicación detenida',
    ],
  },
  tests: {
    id: 'tests',
    title: 'Ejecutar las pruebas',
    description:
      'Ejecuta las pruebas de aplicación y proveedores con sus datos de prueba; la integración SQL externa queda desactivada.',
    command: 'node scripts/test.mjs app',
    checks: ['Build verificado', 'Sin credenciales heredadas'],
  },
  start: {
    id: 'start',
    title: 'Arrancar el servidor manualmente',
    description:
      'Enciende Servidor local con el switch de la cabecera de esta página. El plan espera a que el proceso confirme el arranque y avanza automáticamente; no necesitas confirmar este paso. Si falla, revisa el error y vuelve a utilizar el switch.',
    command: 'Switch Servidor local → esperar confirmación de arranque',
    manual: true,
    checks: [
      'Encendido solicitado por el usuario',
      'Proceso propio listo con el runtime preparado',
    ],
  },
  smoke: {
    id: 'smoke',
    title: 'Comprobar la publicación',
    description:
      'Comprueba hello, health, recursos sin login, sesión pública, errores, identidad de frontend/backend y assets. No valida login, escrituras ni persistencia.',
    command: 'smoke(URL, proyecto, entorno, revisión)',
    checks: ['Proceso propio disponible', 'Identidad esperada del build'],
  },
  accept: {
    id: 'accept',
    title: 'Aceptar el flujo funcional',
    description:
      'Abre la aplicación y comprueba sus funciones habilitadas. Si hay login, verifica sesión y logout; si hay datos o ficheros, confirma persistencia tras detener y arrancar con los controles del asistente. La confirmación se registra como evidencia manual.',
    command: 'Funciones habilitadas → reinicio → comprobación',
    manual: true,
    checks: ['Smoke público correcto', 'Comprobación manual del usuario'],
  },
  stop: {
    id: 'stop',
    title: 'Detener la aplicación',
    description:
      'Detiene exclusivamente el proceso creado por el asistente antes de recompilar. Si otro proceso ocupa el puerto, debes detenerlo desde su terminal.',
    command: 'Parada del proceso propio',
    checks: ['No se detienen procesos ajenos'],
  },
};
const plans = {
  install: [
    'git-clean',
    'prepare',
    'dependencies',
    'build',
    'config',
    'runtime',
    'start',
    'smoke',
    'accept',
  ],
  update: ['git-clean', 'prepare', 'build', 'config', 'runtime', 'start', 'smoke', 'accept'],
  test: ['prepare', 'build', 'config', 'tests', 'runtime', 'start', 'smoke', 'accept'],
};

export function createLocalController({
  root,
  env = process.env,
  runner,
  checkout = gitCheckout,
  configReader,
  smokeCheck = smoke,
  requireRuntimeGeneration = true,
  verifyRuntime = async () => {},
} = {}) {
  const safeEnv = publicEnvironment(env);
  // Values stay in child-process memory; they are never included in API snapshots or logs.
  const profiles = new Map();
  const generations = new Map();
  const runtimePasswords = new Map();
  const startPermissions = new Set();
  const controllerPlans = Object.fromEntries(
    Object.entries(plans).map(([name, steps]) => [
      name,
      requireRuntimeGeneration ? steps : steps.filter((step) => step !== 'runtime'),
    ]),
  );
  async function generationFor(environment) {
    if (!generations.has(environment))
      generations.set(environment, await loadLocalGeneration(root, environment));
    return generations.get(environment);
  }
  let resetWhileRunning = false;
  const profile = () => profiles.get(deploymentEnvironment(info?.branch)) || {};
  const profileEnv = () => ({
    ...safeEnv,
    ...localProfileEnvironment(profile(), root),
  });
  let processKind = 'install',
    job = null,
    application = null,
    stopping = false,
    closing = false;
  let info = null,
    config = null,
    built = null;
  let refreshing = null;
  let buildRequired = false;
  let armed = null,
    applicationReady = false,
    applicationUrl = null,
    applicationLanUrl = null,
    applicationError = null,
    forced = false;
  let completed = new Map(),
    records = [],
    logs = [],
    currentChild = null;
  const terminal = createTerminalJournal();
  let terminalSize = { cols: 120, rows: 24 };
  const log = (text, kind = '') => {
    logs.push({
      time: new Date().toLocaleTimeString('es-ES'),
      text: String(text).slice(0, 4000),
      kind,
    });
    if (logs.length > 300) logs.shift();
    const color = { accent: '36', success: '32', warn: '33' }[kind] || '0';
    terminal.append(`\x1b[0m\r\n\x1b[${color}m${String(text).slice(0, 4000)}\x1b[0m\r\n`);
  };
  const run =
    runner ||
    (async (file, args, options = {}) => {
      if (options.output && !options.capture) {
        if (closing) throw new LocalError('El asistente se está deteniendo.');
        let owned;
        try {
          return await runPtyCommand(file, args, {
            cwd: root,
            env: options.env || safeEnv,
            size: terminalSize,
            output: (text) => terminal.append(text),
            started: (child) => {
              owned = child;
              currentChild = child;
              if (closing) void terminate(child);
            },
            timeout: options.timeout,
          });
        } catch (error) {
          throw new LocalError(
            error.message === 'timeout'
              ? 'El comando agotó su tiempo de ejecución.'
              : /^exit:\d+$/.test(error.message)
                ? `El comando terminó con código ${error.message.slice(5)}. Revisa la salida y vuelve a intentarlo.`
                : 'No se pudo iniciar la terminal. Ejecuta npm ci --prefix utils/deploy-assistant y comprueba Node y permisos.',
          );
        } finally {
          if (currentChild === owned) currentChild = null;
        }
      }
      return await new Promise((resolveRun, reject) => {
        if (closing) {
          reject(new LocalError('El asistente se está deteniendo.'));
          return;
        }
        const child = spawn(file, args, {
          cwd: root,
          env: options.env || safeEnv,
          shell: false,
          windowsHide: true,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        currentChild = child;
        let stdout = '';
        let timedOut = false;
        const timer = setTimeout(
          () => {
            timedOut = true;
            void terminate(child);
          },
          options.timeout || 30 * 60 * 1000,
        );
        const consume = (chunk) => {
          if (options.capture) {
            stdout += chunk;
            if (stdout.length > 65536) void terminate(child);
            return;
          }
        };
        child.stdout.on('data', consume);
        child.stderr.on('data', options.capture ? () => {} : consume);
        child.once('error', () => {
          clearTimeout(timer);
          currentChild = null;
          reject(new LocalError('No se pudo iniciar el comando. Comprueba Node, npm y permisos.'));
        });
        child.once('close', (code) => {
          clearTimeout(timer);
          if (currentChild === child) currentChild = null;
          if (code !== 0 || timedOut)
            reject(
              new LocalError(
                timedOut
                  ? 'El comando agotó su tiempo de ejecución.'
                  : `El comando terminó con código ${code ?? 'interrumpido'}. Revisa la salida y vuelve a intentarlo.`,
              ),
            );
          else resolveRun(stdout);
        });
      });
    });
  async function terminate(child) {
    if (!child || child.exitCode !== null || child.signalCode) return;
    if (process.platform === 'win32') {
      // PID is obtained from our own child, never from an HTTP argument or port scan.
      await exec('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        env: safeEnv,
        windowsHide: true,
      }).catch(() => {});
    } else {
      if (child.resize && child.connected) {
        child.send({ type: 'stop' }, () => {});
        return;
      }
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        child.kill('SIGTERM');
      }
    }
  }
  async function identity(verifyRevision = true) {
    const [environment, revision] = await Promise.all([
      readFile(resolve(root, '.generated/ENVIRONMENT'), 'utf8'),
      readFile(resolve(root, '.generated/REVISION'), 'utf8'),
    ]).catch(() => {
      throw new LocalError('Falta un build completo. Ejecuta Construir la aplicación.');
    });
    if (
      !['dev', 'main'].includes(environment.trim()) ||
      !revision.trim() ||
      (verifyRevision && !/^[a-f0-9]{40,64}(-dirty)?$/.test(revision.trim()))
    )
      throw new LocalError('Identidad compilada inválida. Recompila.');
    const fingerprint = await readFile(resolve(root, '.generated/SOURCE_FINGERPRINT'), 'utf8')
      .then((value) => value.trim())
      .catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
    return { environment: environment.trim(), revision: revision.trim(), fingerprint };
  }
  async function readCheckout() {
    let next;
    try {
      next = { ...(await checkout(root, safeEnv)), error: null };
    } catch (error) {
      next = {
        branch: info?.branch ?? 'desconocida',
        sha: info?.sha ?? '',
        dirty: info?.dirty ?? false,
        revision: info?.revision ?? '',
        fingerprint: info?.fingerprint,
        statusFingerprint: info?.statusFingerprint,
        error: error instanceof LocalError ? error.message : 'No se pudo consultar el checkout.',
      };
    }
    next.node = process.versions.node;
    next.dependencies = await exists(resolve(root, 'node_modules/typescript/bin/tsc'));
    next.root = root;
    if (!next.error && info && gitCleanReview(next) !== gitCleanReview(info)) {
      completed.clear();
      armed = null;
      built = null;
      buildRequired = true;
      if (!application) config = null;
      log('El checkout ha cambiado. Repite el proceso desde la comprobación inicial.', 'warn');
    }
    // Commit a complete snapshot; parallel requests share the same pending read.
    info = next;
  }
  function refresh() {
    return (refreshing ??= readCheckout().finally(() => {
      refreshing = null;
    }));
  }
  const requireBranch = () => {
    if (info?.error) throw new LocalError(info.error);
    const [major, minor] = process.versions.node.split('.').map(Number);
    if (major < 22 || (major === 22 && minor < 16))
      throw new LocalError('Necesitas Node 22.16 o superior.');
    if (!deploymentEnvironment(info.branch))
      throw new LocalError('Selecciona una rama Git antes de desplegar.');
  };
  const childEnv = () => ({
    ...profileEnv(),
    WEB_TEMPLATE_ROOT: root,
    WEB_TEMPLATE_DESTINATION: 'local',
    WEB_TEMPLATE_ENVIRONMENT: deploymentEnvironment(info.branch),
    APP_REVISION: info.revision,
  });
  async function validate() {
    if (buildRequired)
      throw new LocalError('Debes completar un build correcto antes de continuar.');
    const artifact = await identity();
    if (
      artifact.environment !== deploymentEnvironment(info.branch) ||
      artifact.revision !== info.revision ||
      (info.fingerprint !== undefined && artifact.fingerprint !== info.fingerprint)
    )
      throw new LocalError('El build no corresponde al checkout. Vuelve a construir.');
    const publicConfig = configReader
      ? await configReader()
      : JSON.parse(
          await run(process.execPath, [resolve(here, 'config-worker.mjs'), root], {
            env: childEnv(),
            capture: true,
            timeout: 15000,
          }),
        );
    if (publicConfig.error) throw new LocalError(publicConfig.error);
    config = publicConfig;
    built = artifact;
    return config;
  }
  function preparation() {
    if (!info || info.error || !deploymentEnvironment(info.branch))
      return {
        status: 'unknown',
        reason: 'Preparación sin verificar: no se pudo comprobar la rama.',
      };
    if (!info.dependencies)
      return { status: 'pending', reason: 'Preparación sin verificar: faltan dependencias.' };
    if (armed && !buildRequired && armed.branch === info.branch && armed.revision === info.revision)
      return { status: 'armed', reason: 'Sistema armado para lanzar el servidor.' };
    return {
      status: 'pending',
      reason:
        job?.status === 'failed' &&
        ['prepare', 'dependencies', 'build', 'config', 'runtime'].includes(job.step)
          ? 'La última comprobación falló. Revisa el error o fuerza el arranque.'
          : 'Preparación sin verificar. Completa instalación o actualización, o fuerza el arranque.',
    };
  }
  async function stop() {
    if (!application) {
      log('No hay un proceso propio que detener.');
      return;
    }
    stopping = true;
    const child = application;
    await new Promise((resolveStop) => {
      const timer = setTimeout(() => {
        void terminate(child);
      }, 5000);
      child.once('close', () => {
        clearTimeout(timer);
        resolveStop();
      });
      if (child.connected) child.send('stop', () => {});
      else void terminate(child);
    });
    if (application === child) application = null;
    applicationReady = false;
    applicationUrl = null;
    applicationLanUrl = null;
    if (resetWhileRunning) {
      config = null;
      resetWhileRunning = false;
    }
    stopping = false;
    completed.delete('start');
    completed.delete('smoke');
    completed.delete('accept');
    log('Aplicación detenida.');
  }
  async function start(force = false) {
    if (application) throw new LocalError('La aplicación ya está arrancada.');
    if (requireRuntimeGeneration) {
      const artifact = force ? await identity(false).catch(() => null) : null;
      const generation = await generationFor(
        artifact?.environment || deploymentEnvironment(info?.branch),
      );
      if (!generation || !startPermissions.delete(generation.generation))
        throw new LocalError('Desbloquea el almacén unificado y vuelve a pulsar Encender.');
    }
    applicationError = null;
    forced = force;
    let runtimeEnv;
    if (force) {
      // Preserve the available build identity, even when Git or preparation checks fail.
      const artifact = await identity(false).catch(() => null);
      const environment = artifact?.environment || deploymentEnvironment(info?.branch);
      runtimeEnv = {
        ...safeEnv,
        ...localProfileEnvironment(profiles.get(environment) || {}, root),
        WEB_TEMPLATE_ROOT: root,
        WEB_TEMPLATE_DESTINATION: 'local',
        ...(artifact
          ? { WEB_TEMPLATE_ENVIRONMENT: artifact.environment, APP_REVISION: artifact.revision }
          : {}),
      };
      log('Arranque forzado: se utiliza el build disponible sin acreditar su preparación.', 'warn');
    } else {
      if (preparation().status !== 'armed')
        throw new LocalError(
          'Preparación sin verificar. Completa el proceso o usa Forzar arranque.',
        );
      try {
        await validate();
      } catch (error) {
        armed = null;
        throw error;
      }
      runtimeEnv = { ...childEnv() };
    }
    if (!force)
      await new Promise((resolvePort, reject) => {
        const probe = createServer();
        probe.once('error', () =>
          reject(
            new LocalError(
              `El puerto ${config.port} está ocupado o no puede abrirse. No se ha detenido ningún proceso.`,
            ),
          ),
        );
        probe.listen(config.port, config.host, () => probe.close(resolvePort));
      });
    const runtimeProfile = profiles.get(runtimeEnv.WEB_TEMPLATE_ENVIRONMENT) || profile();
    if (requireRuntimeGeneration) {
      const environment =
        runtimeEnv.WEB_TEMPLATE_ENVIRONMENT || deploymentEnvironment(info?.branch);
      const generation = await generationFor(environment);
      if (!generation)
        throw new LocalError(
          'Genera la configuración y los secretos del runtime antes de arrancar.',
        );
      await verifyRuntime(generation);
      await verifyLocalGeneration(generation);
      const password = runtimePasswords.get(generation.generation);
      if (!password)
        throw new LocalError(
          'Desbloquea el almacén unificado para abrir esta generación del runtime.',
        );
      delete runtimeEnv.WEB_TEMPLATE_PRIVATE_CONFIG;
      delete runtimeEnv.WEB_TEMPLATE_RESOURCES_FILE;
      runtimeEnv.WEB_TEMPLATE_RUNTIME_CONFIG = generation.runtimeFile;
      runtimeEnv[generation.keyEnv] = password;
      log(
        `Arranque con runtime verificado: ${generation.runtimeFile} y sobre ${generation.secretFile}. Clave entregada en memoria.`,
      );
      if (config?.paths) {
        config.paths.configurationFiles = [
          { label: 'Resultado efectivo del runtime', path: generation.runtimeFile },
        ];
        config.paths.secretFile = generation.secretFile;
      }
    }
    if (!requireRuntimeGeneration && runtimeProfile['secrets.password']) {
      // Resolve the key variable privately; custom providers may name it differently.
      const result = JSON.parse(
        await run(process.execPath, [resolve(here, 'config-worker.mjs'), root, 'secret-key'], {
          env: { ...runtimeEnv },
          capture: true,
          timeout: 15000,
        }),
      );
      if (result.keyEnv) runtimeEnv[result.keyEnv] = runtimeProfile['secrets.password'];
    }
    if (closing) throw new LocalError('El asistente se está deteniendo.');
    const child = spawn(
      process.execPath,
      [resolve(here, 'application-worker.mjs'), root, ...(force ? ['--force'] : [])],
      {
        cwd: root,
        env: runtimeEnv,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      },
    );
    application = child;
    child.once('close', () => {
      if (application === child) application = null;
      applicationReady = false;
      applicationUrl = null;
      applicationLanUrl = null;
      completed.delete('start');
      completed.delete('smoke');
      completed.delete('accept');
      if (!stopping && !closing) {
        applicationError =
          'La aplicación se ha detenido. Revisa su configuración desde la terminal privada.';
        log(
          'La aplicación se ha detenido. Revisa su configuración desde la terminal privada.',
          'warn',
        );
      }
    });
    try {
      await new Promise((resolveReady, reject) => {
        const timer = setTimeout(() => {
          void terminate(child);
          reject(
            new LocalError(
              'La aplicación no ha confirmado el arranque. Revisa su configuración privada.',
            ),
          );
        }, 15000);
        const failed = () => {
          clearTimeout(timer);
          reject(
            new LocalError(
              'No se pudo arrancar la aplicación. Revisa el perfil y las credenciales desde tu terminal privada.',
            ),
          );
        };
        child.once('error', failed);
        child.once('exit', failed);
        child.on('message', (message) => {
          if (message?.ready) {
            clearTimeout(timer);
            applicationReady = true;
            applicationUrl = force ? message.url : config.url;
            applicationLanUrl = message.lanUrl || null;
            resolveReady();
          } else if (message?.failed) {
            if (message.lanFailed) {
              clearTimeout(timer);
              reject(
                new LocalError(
                  'No se pudo abrir el puente LAN configurado. Comprueba la IP y el puerto; no se ha detenido ningún proceso ajeno.',
                ),
              );
            } else if (message.occupied) {
              clearTimeout(timer);
              reject(new LocalError('El puerto está ocupado. No se ha detenido ningún proceso.'));
            } else failed();
          }
        });
      });
    } catch (error) {
      await stop();
      throw error;
    }
    log(`Aplicación disponible en ${applicationUrl}.`, 'success');
    if (applicationLanUrl) log(`Acceso LAN disponible en ${applicationLanUrl}.`, 'success');
  }
  async function perform(id, body) {
    for (const operation of stepOperations('local', id)) log(`Previsto: ${operation}`);
    if (id === 'stop') {
      await stop();
      return;
    }
    await refresh();
    if (closing) throw new LocalError('El asistente se está deteniendo.');
    if (!(id === 'start' && body.force === 'true')) requireBranch();
    if (
      controllerPlans[processKind].includes('git-clean') &&
      !['git-clean', 'start'].includes(id) &&
      !completed.has('git-clean')
    )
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
    if (['dependencies', 'build', 'tests'].includes(id) && application)
      throw new LocalError('Detén la aplicación propia antes de instalar, compilar o probar.');
    if (id === 'prepare') {
      log(`Node ${info.node} · ${info.branch} · ${info.revision}`);
      log(`Raíz de trabajo: ${root}. Comprobando package-lock.json y dependencias locales.`);
      if (!(await exists(resolve(root, 'package-lock.json'))))
        throw new LocalError('Falta package-lock.json.');
      if (processKind !== 'install' && !info.dependencies)
        throw new LocalError('Faltan dependencias. Usa Primera instalación para ejecutar npm ci.');
    } else if (id === 'dependencies' || id === 'build') {
      const cli = await npmCli(safeEnv);
      if (id === 'build' && !info.dependencies)
        throw new LocalError('Instala las dependencias antes de construir.');
      built = null;
      armed = null;
      config = null;
      buildRequired = true;
      for (const step of ['config', 'runtime', 'tests', 'start', 'smoke', 'accept'])
        completed.delete(step);
      if (profileEnv().WEB_TEMPLATE_PRIVATE_CONFIG)
        log(
          'La salida del proceso con perfil privado se omite; se mostrará el resultado y su código de salida.',
        );
      await run(process.execPath, [cli, ...(id === 'dependencies' ? ['ci'] : ['run', 'build'])], {
        env: { ...childEnv(), npm_execpath: cli },
        output: !profileEnv().WEB_TEMPLATE_PRIVATE_CONFIG,
      });
      log(`${id === 'dependencies' ? 'npm ci' : 'npm run build'} terminó con código 0.`, 'success');
      if (id === 'build') {
        await refresh();
        const artifact = await identity();
        if (
          artifact.environment !== deploymentEnvironment(info.branch) ||
          artifact.revision !== info.revision ||
          (info.fingerprint !== undefined && artifact.fingerprint !== info.fingerprint)
        )
          throw new LocalError('El checkout cambió durante el build. Vuelve a construir.');
        built = artifact;
        buildRequired = false;
        log(`Build verificado: ${built.environment} · ${built.revision}`, 'success');
        for (const path of [
          'packages/contracts/dist',
          'packages/config/dist',
          'apps/backend/dist',
          'apps/frontend/dist',
          '.generated/swagger-ui',
          '.generated/ENVIRONMENT',
          '.generated/REVISION',
          '.generated/SOURCE_FINGERPRINT',
        ])
          log(`Salida del build: ${resolve(root, path)}`);
      }
    } else if (id === 'config') {
      await validate();
      log(`Perfil ${config.project} / ${config.environment} / local válido.`, 'success');
      for (const file of config.paths?.configurationFiles || [])
        log(`Capa de configuración: ${file.label} → ${file.path}`);
    } else if (id === 'runtime') {
      await validate();
      const generation = await generationFor(config.environment);
      if (!generation) throw new LocalError('Genera primero los ficheros del runtime local.');
      await verifyRuntime(generation);
      await verifyLocalGeneration(generation);
      if (!runtimePasswords.has(generation.generation))
        throw new LocalError(
          'Falta la contraseña de esta generación. Desbloquea el almacén unificado.',
        );
      log(
        `Runtime generado: ${generation.runtimeFile} · ${generation.count} secretos referenciados.`,
        'success',
      );
      log(
        `Sobre cifrado verificado: ${generation.secretFile}. Huellas y selección de generación correctas.`,
      );
    } else if (id === 'tests') {
      await validate();
      await run(process.execPath, [resolve(root, 'scripts/test.mjs'), 'app'], {
        env: {
          ...safeEnv,
          WEB_TEMPLATE_DESTINATION: 'local',
          WEB_TEMPLATE_ENVIRONMENT: deploymentEnvironment(info.branch),
          APP_REVISION: built.revision,
        },
        output: true,
      });
    } else if (id === 'start') await start(body.force === 'true');
    else if (id === 'smoke') {
      if (!applicationReady)
        throw new LocalError('Arranca la aplicación desde el asistente antes del smoke.');
      await validate();
      const origins = new Set(
        [config.url, applicationLanUrl].filter(Boolean).map((url) => new URL(url).origin),
      );
      const fetcher = async (url, options) => {
        if (!origins.has(new URL(url).origin))
          throw new LocalError('El smoke solo consulta los orígenes locales configurados.');
        log(`HTTP GET ${new URL(url).pathname} · comprobación pública sin redirecciones`);
        const response = await fetch(url, { ...options, redirect: 'error' });
        log(`HTTP ${response.status}: ${new URL(url).pathname}`);
        return response;
      };
      await smokeCheck(
        config.url,
        { project: config.project, environment: built.environment, revision: built.revision },
        fetcher,
      );
      if (applicationLanUrl)
        await smokeCheck(
          applicationLanUrl,
          { project: config.project, environment: built.environment, revision: built.revision },
          fetcher,
        );
      log(
        'Smoke público correcto: recursos, identidad y assets coherentes. La aceptación funcional queda pendiente.',
        'success',
      );
    } else if (id === 'accept') {
      if (!applicationReady || !completed.has('smoke') || completed.get('smoke').skipped)
        throw new LocalError('Arranca el servidor y completa el smoke antes de aceptar el flujo.');
      if (!config?.authConfigured)
        throw new LocalError(
          'El flujo privado sigue pendiente. Prepara OAuth y los secretos, genera un runtime privado y vuelve a arrancar la aplicación.',
        );
      if (body.confirmation !== 'verified')
        throw new LocalError(
          'Confirma las funciones habilitadas y su persistencia después del reinicio.',
          400,
        );
      log(
        'Usuario: funciones habilitadas y persistencia confirmadas. Evidencia manual.',
        'success',
      );
    }
  }
  function launch(id, body = {}, control = false) {
    if (closing || job?.status === 'running')
      throw new LocalError('Hay una operación en curso. Espera a que termine.');
    const plan = controllerPlans[processKind];
    if (
      !control &&
      !['smoke', 'accept'].includes(id) &&
      (!plan.includes(id) || plan.slice(0, plan.indexOf(id)).some((s) => !completed.has(s)))
    )
      throw new LocalError('Completa los pasos anteriores del proceso.');
    if (control && !['stop', 'start'].includes(id))
      throw new LocalError('Control desconocido.', 400);
    if (!control && id === 'start')
      throw new LocalError('Enciende el servidor manualmente con el switch de la cabecera.');
    if (body.force !== undefined && (id !== 'start' || !control || body.force !== 'true'))
      throw new LocalError('Arranque forzado inválido.', 400);
    if (
      ['prepare', 'dependencies', 'build', 'config', 'runtime', 'tests'].includes(id) &&
      application
    )
      throw new LocalError('Apaga el servidor desde la cabecera para continuar.');
    if (id === 'start' && application) throw new LocalError('La aplicación ya está arrancada.');
    if (!control) {
      const following = ['smoke', 'accept'].includes(id)
        ? ['smoke', 'accept'].slice(id === 'smoke' ? 0 : 1)
        : [...plan.slice(plan.indexOf(id)), 'smoke', 'accept'];
      for (const next of following) completed.delete(next);
    }
    job = {
      id: randomUUID(),
      step: id,
      status: 'running',
      startedAt: new Date().toISOString(),
      error: null,
    };
    const active = job;
    log(`${definitions[id].title}…`, 'accent');
    void perform(id, body)
      .then(
        () => {
          if (closing) return;
          active.status = 'passed';
          completed.set(id, {
            time: new Date().toLocaleTimeString('es-ES'),
            manual: Boolean(definitions[id].manual || (id === 'git-clean' && info.dirty)),
            ...(body.confirmation ? { confirmation: body.confirmation } : {}),
          });
          if (
            id === (requireRuntimeGeneration ? 'runtime' : 'config') &&
            ['build', 'config'].every((step) => completed.has(step) && !completed.get(step).skipped)
          ) {
            armed = { branch: info.branch, revision: info.revision };
            log(
              'Sistema armado para lanzar el servidor. Puedes encenderlo desde la cabecera.',
              'success',
            );
          }
          log(`${definitions[id].title}: completado.`, 'success');
        },
        (error) => {
          if (['prepare', 'dependencies', 'build', 'config', 'runtime'].includes(id)) armed = null;
          active.status = 'failed';
          active.error =
            error instanceof LocalError
              ? error.message
              : 'La operación falló. Revisa configuración, permisos y disponibilidad local.';
          if (id === 'start') applicationError = active.error;
          log(active.error, 'warn');
        },
      )
      .finally(() => {
        active.finishedAt = new Date().toISOString();
        records.push({ ...active, process: processKind });
        if (records.length > 100) records.shift();
      });
    return active.id;
  }
  async function snapshot() {
    if (!info || !job || job.status !== 'running') await refresh();
    const environment = deploymentEnvironment(info?.branch);
    let generation = null,
      runtimeGenerationError = null;
    if (requireRuntimeGeneration && environment) {
      try {
        generation = await generationFor(environment);
      } catch {
        runtimeGenerationError =
          'No se pudo cargar la selección del runtime local. Genera el runtime de nuevo.';
      }
    }
    return {
      checkout: info,
      process: processKind,
      steps: controllerPlans[processKind].map((id) => ({
        ...definitions[id],
        operations: stepOperations('local', id),
        ...(id === 'git-clean'
          ? { manual: Boolean(info?.dirty), review: gitCleanReview(info) }
          : {}),
        completed: completed.get(id) || null,
      })),
      job: job && { ...job },
      application: {
        running: applicationReady,
        starting: job?.status === 'running' && job.step === 'start',
        stopping,
        forced,
        error: applicationError,
        url: applicationUrl,
        lanUrl: applicationLanUrl,
      },
      preparation: preparation(),
      verification: ['smoke', 'accept'].map((id) => ({
        ...definitions[id],
        operations: stepOperations('local', id),
        completed: completed.get(id) || null,
      })),
      config,
      built,
      logs: [...logs],
      terminal: terminal.snapshot(),
      history: [...records],
      runtimeGenerationError,
      runtimeGeneration: generation && {
        ...generation,
        signature: undefined,
        runtimeVersion: undefined,
        secretVersion: undefined,
        keyReady: runtimePasswords.has(generation.generation),
      },
    };
  }
  async function skip(id, body = {}) {
    const idle = () => {
      if (closing || job?.status === 'running')
        throw new LocalError('Espera a que termine la operación.');
    };
    idle();
    await refresh();
    idle();
    if (![...controllerPlans[processKind], 'smoke', 'accept'].includes(id))
      throw new LocalError('Paso desconocido.', 400);
    if (id === 'git-clean') {
      requireBranch();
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
    if (['build', 'config', 'runtime'].includes(id)) armed = null;
    records.push({ ...job, process: processKind });
    if (records.length > 100) records.shift();
    log(
      id === 'git-clean'
        ? info.dirty
          ? 'Git comprobado: el usuario confirma continuar con una versión que podría no ser trazable.'
          : 'Git comprobado: limpio.'
        : `${definitions[id].title}: omitido por el usuario, sin ejecutar ni verificar.`,
      'warn',
    );
    return job.id;
  }
  function select(process) {
    if (!Object.hasOwn(plans, process)) throw new LocalError('Proceso desconocido.', 400);
    if (job?.status === 'running') throw new LocalError('Espera a que termine la operación.');
    if (process === processKind) return;
    processKind = process;
    completed = new Map();
    job = null;
  }
  async function close() {
    closing = true;
    await terminate(currentChild);
    await stop();
    runtimePasswords.clear();
    startPermissions.clear();
  }
  function resize(cols, rows) {
    const size = terminalDimensions(cols, rows);
    if (!size) throw new LocalError('Tamaño de terminal inválido.', 400);
    terminalSize = size;
    try {
      currentChild?.resize?.(size.cols, size.rows);
    } catch {
      /* command exited */
    }
  }
  const activity = () => ({ busy: job?.status === 'running', running: Boolean(application) });
  async function secretFile() {
    await refresh();
    requireBranch();
    // Resolve from the same profile as the application, independently of build identity.
    // No password or inherited runtime credentials enter this worker.
    try {
      const result = await exec(
        process.execPath,
        [resolve(here, 'config-worker.mjs'), root, 'secret-file'],
        {
          cwd: root,
          env: childEnv(),
          windowsHide: true,
          timeout: 15000,
          maxBuffer: 65536,
        },
      );
      return JSON.parse(result.stdout).path;
    } catch {
      throw new LocalError(
        'No se pudo resolver el fichero configurado. Compila la aplicación y revisa el perfil local desde tu terminal privada.',
      );
    }
  }
  function configure(environment, values) {
    const resetting = !Object.values(values).some(Boolean);
    if (activity().busy || (activity().running && !resetting))
      throw new LocalError(
        'Detén la aplicación y espera a que termine la operación antes de aplicar la configuración.',
      );
    profiles.set(environment, values);
    completed.clear();
    armed = null;
    built = null;
    if (activity().running) resetWhileRunning = true;
    else config = null;
    buildRequired = true;
  }
  function setSecretPassword(environment, password) {
    profiles.set(environment, {
      ...(profiles.get(environment) || {}),
      'secrets.password': password,
    });
  }
  async function stageRuntime(template, encoded, signature, password) {
    if (activity().busy || activity().running)
      throw new LocalError(
        'Detén la aplicación y espera a que termine la operación antes de generar el runtime.',
      );
    const metadata = await saveLocalGeneration(root, template, encoded, signature);
    log(`Creado YAML del runtime: ${metadata.runtimeFile}`);
    log(
      `Creado sobre cifrado: ${metadata.secretFile} · ${metadata.count} entradas; contenido omitido.`,
    );
    log(
      `Actualizada selección por reemplazo atómico: ${resolve(root, '.local', template.environment, 'local', 'current-runtime.json')}`,
    );
    const previous = generations.get(template.environment);
    if (previous) runtimePasswords.delete(previous.generation);
    generations.set(template.environment, metadata);
    runtimePasswords.set(metadata.generation, password);
    startPermissions.clear();
    completed.delete('runtime');
    armed = null;
  }
  async function setRuntimePassword(environment, generation, password) {
    if (activity().busy || activity().running)
      throw new LocalError(
        'Espera a que termine la operación y detén la aplicación antes de abrir el runtime.',
      );
    startPermissions.clear();
    const current = await generationFor(environment);
    if (!current || current.generation !== generation)
      throw new LocalError('La generación seleccionada cambió. Recarga Local.');
    runtimePasswords.set(generation, password);
    startPermissions.add(generation);
  }
  return {
    async previewDeploymentId(environment, signature) {
      try {
        const generation = await generationFor(environment);
        return generation?.signature === signature ? generation.generation : undefined;
      } catch {
        return undefined;
      }
    },
    snapshot,
    select,
    launch,
    skip,
    resize,
    close,
    activity,
    secretFile,
    configure,
    setSecretPassword,
    stageRuntime,
    setRuntimePassword,
  };
}
