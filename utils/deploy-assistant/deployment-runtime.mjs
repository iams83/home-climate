import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { LocalError, publicEnvironment } from './local-runtime.mjs';
import { parseSftpUri } from './sftp-uri.mjs';
import { sourceFingerprint } from '../../scripts/source-fingerprint.mjs';

const exec = promisify(execFile);
export const deploymentEnvironment = (branch) =>
  branch && branch !== '(HEAD separado)' ? (branch === 'main' ? 'main' : 'dev') : null;
export const profileFields = [
  'config.privatefile',
  'config.resourcesfile',
  'secrets.password',
  'sftp.uri',
  'sftp.fingerprint',
  'credentials.profile',
  'credentials.rolearn',
  'credentials.sessionname',
];
export function profileFieldsForDestination(destination) {
  if (!['local', 'dinahosting', 'aws'].includes(destination))
    throw new LocalError('Destino no disponible.', 400);
  return profileFields.filter(
    (key) =>
      key.startsWith('config.') ||
      (destination === 'aws'
        ? key.startsWith('credentials.')
        : key === 'secrets.password' || (destination === 'dinahosting' && key.startsWith('sftp.'))),
  );
}
export function validateProfile(body) {
  const allowed = profileFieldsForDestination(body.destination || 'local');
  if (Object.keys(body).some((key) => profileFields.includes(key) && !allowed.includes(key)))
    throw new LocalError('El campo no pertenece a este destino.', 400);
  const values = Object.fromEntries(
    Object.entries(body).filter(([key]) => profileFields.includes(key)),
  );
  if (
    Object.values(values).some(
      (v) => typeof v !== 'string' || Buffer.byteLength(v) > 1024 || /\x00/.test(v),
    )
  )
    throw new LocalError('Configuración inválida.', 400);
  if (values['sftp.uri']) {
    try {
      parseSftpUri(values['sftp.uri']);
    } catch {
      throw new LocalError(
        'URI SFTP inválida. Usa sftp://usuario:contraseña@host[:puerto]/carpeta y codifica los caracteres especiales con %.',
        400,
      );
    }
  }
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ''));
}
export function profileIdentity(profile) {
  const normalized = { ...profile };
  if (normalized['sftp.uri']) {
    const connection = parseSftpUri(normalized['sftp.uri']);
    normalized['sftp.uri'] = {
      ...connection,
      host: connection.host.toLowerCase(),
      port: Number(connection.port),
    };
  }
  if (normalized['sftp.fingerprint'])
    normalized['sftp.fingerprint'] = normalized['sftp.fingerprint'].trim().replace(/=$/, '');
  return Object.fromEntries(
    Object.keys(normalized)
      .sort()
      .filter((key) => normalized[key] !== '' && normalized[key] !== undefined)
      .map((key) => [key, normalized[key]]),
  );
}
export function sftpProfileChanges(previous, next) {
  const before = profileIdentity(previous),
    after = profileIdentity(next);
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
}
export function localProfileEnvironment(profile, root) {
  return {
    ...(profile['config.privatefile']
      ? { WEB_TEMPLATE_PRIVATE_CONFIG: profile['config.privatefile'] }
      : {}),
    ...(profile['config.resourcesfile']
      ? { WEB_TEMPLATE_RESOURCES_FILE: profile['config.resourcesfile'] }
      : {}),
  };
}
export function createGitManager({ root, env, guard = () => {} }) {
  const safeEnv = publicEnvironment(env);
  const git = async (...args) =>
    (
      await exec('git', args, {
        cwd: root,
        env: safeEnv,
        windowsHide: true,
        timeout: 15000,
        maxBuffer: 2 ** 20,
      })
    ).stdout.trimEnd();
  let changing = false;
  async function state() {
    try {
      const [branch, sha, status, branches] = await Promise.all([
        git('branch', '--show-current'),
        git('rev-parse', '--verify', 'HEAD'),
        git('status', '--porcelain', '--untracked-files=normal'),
        git('for-each-ref', '--format=%(refname:short)', 'refs/heads/'),
      ]);
      const lines = status ? status.split('\n') : [];
      return {
        branch: branch || '(HEAD separado)',
        environment: deploymentEnvironment(branch),
        branches: branches.split('\n').filter(Boolean),
        dirty: Boolean(status),
        changing,
        changes: {
          staged: lines.filter((line) => ![' ', '?'].includes(line[0])).length,
          unstaged: lines.filter((line) => ![' ', '?'].includes(line[1])).length,
          untracked: lines.filter((line) => line.startsWith('??')).length,
        },
        context: createHash('sha256')
          .update(JSON.stringify([branch, sha, status, sourceFingerprint(root)]))
          .digest('hex'),
      };
    } catch {
      throw new LocalError('No se pudo consultar Git. Comprueba el checkout.');
    }
  }
  function idle() {
    if (changing) throw new LocalError('Hay un cambio de rama en curso.');
  }
  async function check(context) {
    idle();
    const current = await state();
    if (!context || context !== current.context)
      throw new LocalError('El checkout cambió. Refresca antes de continuar.');
    if (!current.environment) throw new LocalError('Selecciona una rama Git antes de desplegar.');
    return current;
  }
  async function switchBranch(body) {
    idle();
    guard();
    const current = await state();
    if (body.confirmation !== 'confirmed' || body.context !== current.context)
      throw new LocalError('Confirma el cambio con el estado actual de Git.');
    if (!current.branches.includes(body.branch) || body.branch.startsWith('-'))
      throw new LocalError('Selecciona una rama local existente.', 400);
    changing = true;
    try {
      await git('switch', '--', body.branch);
      return await state();
    } catch {
      throw new LocalError(
        'Git no pudo cambiar de rama. Puede haber cambios incompatibles o una rama abierta en otro worktree. Resuélvelo desde tu terminal; se han conservado los cambios locales.',
      );
    } finally {
      changing = false;
    }
  }
  return { state, check, switchBranch, idle };
}
