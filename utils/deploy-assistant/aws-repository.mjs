import { LocalError, publicEnvironment } from './local-runtime.mjs';

function githubRepository(value) {
  if (typeof value !== 'string' || /[\s\x00-\x1f\x7f]/.test(value)) return;
  let path;
  if (value.startsWith('git@github.com:')) path = value.slice('git@github.com:'.length);
  else {
    let url;
    try {
      url = new URL(value);
    } catch {
      return;
    }
    if (url.search || url.hash || url.password) return;
    const https =
      url.protocol === 'https:' && url.hostname === 'github.com' && !url.port && !url.username;
    const ssh =
      url.protocol === 'ssh:' &&
      url.username === 'git' &&
      ((url.hostname === 'github.com' && ['', '22'].includes(url.port)) ||
        (url.hostname === 'ssh.github.com' && url.port === '443'));
    if (!https && !ssh) return;
    path = url.pathname.slice(1);
  }
  const parts = path
    .replace(/\/$/, '')
    .replace(/\.git$/i, '')
    .split('/');
  if (
    parts.length !== 2 ||
    !/^[A-Za-z0-9-]+$/.test(parts[0]) ||
    !/^[A-Za-z0-9_.-]+$/.test(parts[1]) ||
    ['.', '..'].includes(parts[1])
  )
    return;
  return parts.join('/').toLowerCase();
}

export async function checkAwsRepository({ root, state, effective, env, execute }) {
  if (!['main', 'dev'].includes(state.environment))
    throw new LocalError(
      'Selecciona una rama Git con entorno main o dev antes de consultar el remoto.',
      400,
    );
  const gitEnv = {
    ...publicEnvironment(env),
    ...Object.fromEntries(
      Object.entries(env).filter(([key]) =>
        /^(SSH_AUTH_SOCK|HTTPS_PROXY|HTTP_PROXY|NO_PROXY|GIT_SSL_CAINFO)$/i.test(key),
      ),
    ),
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    SSH_ASKPASS_REQUIRE: 'never',
  };
  const settings = { cwd: root, env: gitEnv, windowsHide: true, maxBuffer: 16 * 1024 };
  async function local() {
    try {
      const [origin, revision, branch, status] = await Promise.all(
        [
          ['remote', 'get-url', 'origin'],
          ['rev-parse', '--verify', 'HEAD'],
          ['branch', '--show-current'],
          ['status', '--porcelain', '--untracked-files=normal'],
        ].map(async (args) =>
          (await execute('git', args, { ...settings, timeout: 3000 })).stdout.trim(),
        ),
      );
      if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error();
      return { origin, revision, branch, dirty: Boolean(status) };
    } catch {
      throw new LocalError(
        'No se pudo consultar Git local. Comprueba que el checkout tiene un commit y el remoto origin configurado.',
      );
    }
  }
  async function scope() {
    const result = await effective('aws', state);
    if (!result.valid)
      throw new LocalError(result.errors.join(' ') || 'La configuración AWS no es válida.', 400);
    const { owner, name } = result.config.infrastructure.aws.repository;
    if (
      !/^[A-Za-z0-9-]+$/.test(owner) ||
      !/^[A-Za-z0-9_.-]+$/.test(name) ||
      ['.', '..'].includes(name) ||
      owner.startsWith('REPLACE_') ||
      name.startsWith('REPLACE_')
    )
      throw new LocalError(
        'Completa infrastructure.aws.repository.owner y name con el repositorio GitHub que publicará el pipeline.',
        400,
      );
    return `${owner}/${name}`;
  }
  const [before, repository] = await Promise.all([local(), scope()]);
  if (!before.branch)
    throw new LocalError(
      'Selecciona una rama local antes de comprobar la rama remota; HEAD está separado.',
    );
  if ((before.branch === 'main' ? 'main' : 'dev') !== state.environment)
    throw new LocalError(
      'La rama local no corresponde al entorno seleccionado. Refresca el launcher.',
    );
  if (before.dirty)
    throw new LocalError(
      'Hay cambios locales sin guardar en un commit. Confírmalos en Git y sube el commit a la rama remota del entorno antes de repetir esta comprobación.',
    );
  if (githubRepository(before.origin) !== repository.toLowerCase())
    throw new LocalError(
      'El remoto origin no coincide con el repositorio GitHub del YAML o usa una URL no admitida. Usa HTTPS sin credenciales en la URL, git@github.com:propietario/repositorio.git o SSH de GitHub, y revisa owner/name.',
    );
  const reference = `refs/heads/${state.environment}`;
  let output;
  try {
    output = await execute(
      'git',
      [
        '-c',
        'core.askPass=',
        '-c',
        'credential.interactive=false',
        '-c',
        'core.sshCommand=ssh -o BatchMode=yes -o ConnectTimeout=5 -o StrictHostKeyChecking=yes',
        'ls-remote',
        '--exit-code',
        '--refs',
        '--quiet',
        'origin',
        reference,
      ],
      { ...settings, timeout: 10000 },
    );
  } catch (cause) {
    const details = typeof cause?.stderr === 'string' ? cause.stderr : '';
    if (cause?.code === 2)
      throw new LocalError(
        `No existe la rama remota ${state.environment} en el repositorio configurado. Créala y sube el commit desde tu terminal antes de reintentar.`,
      );
    if (cause?.killed || cause?.signal)
      throw new LocalError(
        'La consulta de la rama remota superó el tiempo permitido. Revisa el acceso Git y la red y reintenta.',
      );
    if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(details))
      throw new LocalError(
        'No se pudo verificar la clave SSH del servidor GitHub. Contrástala y configura el acceso desde tu terminal privada; el launcher no acepta claves nuevas automáticamente.',
      );
    if (
      /Authentication failed|Permission denied|could not read Username|Repository not found|Could not read from remote repository|terminal prompts disabled/i.test(
        details,
      )
    )
      throw new LocalError(
        'No se pudo autenticar o acceder al repositorio GitHub. Configura el acceso SSH o HTTPS desde tu terminal privada y reintenta; no se pedirán credenciales en el launcher.',
      );
    throw new LocalError(
      'No se pudo consultar la rama remota. Revisa Git, la conexión y el acceso al repositorio desde tu terminal privada y reintenta.',
    );
  }
  const lines = typeof output?.stdout === 'string' ? output.stdout.trim().split(/\r?\n/) : [];
  const match =
    lines.length === 1 && lines[0].match(/^([a-f0-9]{40})\t(refs\/heads\/(?:main|dev))$/);
  if (!match || match[2] !== reference)
    throw new LocalError(
      'Git no devolvió un SHA válido para la rama remota esperada. Repite la comprobación.',
    );
  const [after, currentRepository] = await Promise.all([local(), scope()]);
  if (JSON.stringify(after) !== JSON.stringify(before) || currentRepository !== repository)
    throw new LocalError(
      'Cambió el checkout, origin o repositorio configurado durante la consulta. Repite la comprobación.',
    );
  if (match[1] !== before.revision)
    throw new LocalError(
      'El SHA de la rama remota no coincide con HEAD local. Revisa y sincroniza los commits desde tu terminal; el launcher no hace push, pull ni cambia de revisión.',
    );
  return {
    source: {
      repository,
      branch: state.environment,
      revision: before.revision,
      localBranch: before.branch,
    },
    messages: [
      `Rama remota comprobada: ${repository} · ${state.environment}.`,
      `SHA remoto y HEAD local coinciden: ${before.revision}.`,
      'Checkout limpio. La consulta no descarga ni publica cambios y no acredita la autorización de CodeConnections.',
    ],
  };
}
