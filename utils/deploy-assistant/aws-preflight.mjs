import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { LocalError, npmCli, publicEnvironment } from './local-runtime.mjs';
import { checkAwsRepository } from './aws-repository.mjs';

const exec = promisify(execFile);

async function checkIdentity({ root, state, effective, profile, env, execute }) {
  async function scope() {
    const result = await effective('aws', state);
    if (!result.valid)
      throw new LocalError(result.errors.join(' ') || 'La configuración AWS no es válida.', 400);
    const { accountId: account, region } = result.config.infrastructure.aws;
    if (!/^\d{12}$/.test(account) || account === '000000000000')
      throw new LocalError('Configura infrastructure.aws.accountId antes de comprobar STS.', 400);
    if (!/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region))
      throw new LocalError('Configura una región AWS válida antes de comprobar STS.', 400);
    const selection = { ...profile() };
    const name = selection['credentials.profile'] || 'default';
    if (!/^[A-Za-z0-9][A-Za-z0-9_.@+=,-]{0,127}$/.test(name))
      throw new LocalError(
        'Perfil AWS CLI inválido. Usa un nombre de hasta 128 caracteres sin espacios ni caracteres de control.',
        400,
      );
    if (selection['credentials.rolearn'] || selection['credentials.sessionname'])
      throw new LocalError(
        'Configura el rol y su sesión en el perfil AWS CLI y vacía los campos heredados de rol/sesión en Configuración. El launcher no los aplica por separado.',
        400,
      );
    return {
      account,
      region,
      name,
      signature: JSON.stringify([account, region, Object.entries(selection).sort()]),
    };
  }
  const selected = await scope();
  // CLI owns profile/SSO authentication; only the public STS projection crosses this boundary.
  // Never forward ambient keys, endpoint overrides, debug flags or private runtime variables.
  const identityEnv = {
    ...publicEnvironment(env),
    ...Object.fromEntries(
      Object.entries(env).filter(([key]) =>
        /^(AWS_CONFIG_FILE|AWS_SHARED_CREDENTIALS_FILE|AWS_CA_BUNDLE|HTTPS_PROXY|HTTP_PROXY|NO_PROXY)$/i.test(
          key,
        ),
      ),
    ),
    AWS_PAGER: '',
    AWS_CLI_AUTO_PROMPT: 'off',
    AWS_EC2_METADATA_DISABLED: 'true',
    AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true',
    AWS_MAX_ATTEMPTS: '1',
  };
  let output;
  try {
    output = await execute(
      'aws',
      [
        'sts',
        'get-caller-identity',
        '--profile',
        selected.name,
        '--region',
        selected.region,
        '--output',
        'json',
        '--query',
        '{Account:Account,Arn:Arn}',
        '--no-cli-pager',
        '--no-cli-auto-prompt',
        '--cli-connect-timeout',
        '3',
        '--cli-read-timeout',
        '5',
      ],
      { cwd: root, env: identityEnv, windowsHide: true, timeout: 10000, maxBuffer: 16 * 1024 },
    );
  } catch (cause) {
    const details = typeof cause?.stderr === 'string' ? cause.stderr : '';
    const login = `aws sso login --profile "${selected.name}"`;
    if (cause?.code === 'ENOENT')
      throw new LocalError('No se encuentra AWS CLI. Instálalo y reinicia el launcher.', 400);
    if (cause?.killed || cause?.signal)
      throw new LocalError(
        'La consulta STS superó el tiempo permitido. Revisa la conexión y reintenta.',
      );
    if (
      /SSO.*(expired|invalid|token|session)|Token.*(expired|refresh)|UnauthorizedException/i.test(
        details,
      )
    )
      throw new LocalError(
        `La sesión SSO no está disponible o ha caducado. Ejecuta ${login} desde tu terminal privada y reintenta.`,
      );
    if (/config profile.*(could not be found|not found)/i.test(details))
      throw new LocalError(
        'No existe el perfil AWS CLI seleccionado. Configúralo desde tu terminal privada o selecciona otro perfil.',
        400,
      );
    if (
      /Unable to locate credentials|NoCredentials|ExpiredToken|InvalidClientTokenId|UnrecognizedClient/i.test(
        details,
      )
    )
      throw new LocalError(
        `No hay credenciales AWS válidas para el perfil seleccionado. Renueva el acceso desde tu terminal privada; si usas SSO, ejecuta ${login}.`,
      );
    if (
      /Could not connect|Connect timeout|Read timeout|SSL validation|certificate verify|EndpointConnection/i.test(
        details,
      )
    )
      throw new LocalError(
        'No se pudo conectar con STS. Revisa red, proxy y certificados desde tu terminal privada y reintenta.',
      );
    throw new LocalError(
      `No se pudo comprobar la identidad AWS. Revisa el perfil y su sesión desde tu terminal privada; si usas SSO, ejecuta ${login}.`,
    );
  }
  let identity;
  try {
    const value = JSON.parse(output.stdout);
    if (
      typeof value.Account !== 'string' ||
      !/^\d{12}$/.test(value.Account) ||
      typeof value.Arn !== 'string' ||
      !new RegExp(
        `^arn:aws:(?:iam|sts)::${value.Account}:(?:root|user/[A-Za-z0-9+=,.@_/-]+|assumed-role/[A-Za-z0-9+=,.@_/-]+|federated-user/[A-Za-z0-9+=,.@_/-]+)$`,
      ).test(value.Arn)
    )
      throw new Error();
    identity = {
      account: value.Account,
      arn: value.Arn,
      profile: selected.name,
      region: selected.region,
    };
  } catch {
    throw new LocalError(
      'STS no devolvió una identidad válida. Revisa el perfil desde tu terminal privada.',
    );
  }
  if ((await scope()).signature !== selected.signature)
    throw new LocalError(
      'Cambió la cuenta, región o selección de acceso durante la consulta STS. Repite la comprobación.',
    );
  if (identity.account !== selected.account)
    throw new LocalError(
      'La cuenta devuelta por STS no coincide con infrastructure.aws.accountId. Selecciona el perfil de la cuenta configurada o corrige el YAML.',
    );
  return {
    identity,
    messages: [
      `Identidad AWS comprobada: cuenta ${identity.account}, perfil ${identity.profile}, región ${identity.region}.`,
      `Principal: ${identity.arn}`,
      'STS acredita la identidad; no comprueba permisos de despliegue, DNS, bootstrap ni recursos.',
    ],
  };
}

export async function checkAwsPrerequisite({
  step,
  root,
  state,
  effective,
  env = process.env,
  execute = exec,
  profile = () => ({}),
}) {
  if (!['configuration', 'dependencies', 'identity', 'repository'].includes(step))
    throw new LocalError('Este paso AWS está pendiente de implementación.', 400);
  if (step === 'identity') return checkIdentity({ root, state, effective, profile, env, execute });
  if (step === 'repository') return checkAwsRepository({ root, state, effective, env, execute });
  if (step === 'configuration') {
    const result = await effective('aws', state);
    if (!result.valid)
      throw new LocalError(result.errors.join(' ') || 'La configuración AWS no es válida.', 400);
    const c = result.config;
    const aws = c.infrastructure.aws;
    const pending = [];
    if (aws.accountId === '000000000000') pending.push('infrastructure.aws.accountId');
    for (const [field, value] of [
      ['dns.hostedZoneId', aws.dns.hostedZoneId],
      ['dns.zoneName', aws.dns.zoneName],
      ['repository.owner', aws.repository.owner],
      ['repository.name', aws.repository.name],
    ])
      if (value.startsWith('REPLACE_')) pending.push(`infrastructure.aws.${field}`);
    if (pending.length)
      throw new LocalError(`Completa la configuración AWS: ${pending.join(', ')}.`, 400);
    return {
      summary: {
        project: c.project.name,
        environment: state.environment,
        account: aws.accountId,
        region: aws.region,
        url: c.app.publicUrl,
        repository: `${aws.repository.owner}/${aws.repository.name}`,
      },
      messages: [
        'Configuración AWS válida para preparar el despliegue.',
        result.tentative
          ? 'Sin catálogo real: las referencias a recursos se han comprobado de forma tentativa. Foundation generará el catálogo.'
          : 'Catálogo seleccionado válido para el proyecto y entorno.',
        'No se han comprobado identidad, permisos ni recursos en AWS.',
      ],
    };
  }
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 16))
    throw new LocalError('Se necesita Node >= 22.16. Instálalo y reinicia el launcher.', 400);
  for (const path of [
    'package-lock.json',
    'node_modules/typescript/package.json',
    'node_modules/aws-cdk/bin/cdk',
    'utils/deploy-assistant/node_modules/node-pty/package.json',
  ])
    try {
      await access(resolve(root, path));
    } catch {
      throw new LocalError(
        'Faltan dependencias locales. Ejecuta npm ci y npm ci --prefix utils/deploy-assistant desde la raíz.',
        400,
      );
    }
  const safeEnv = publicEnvironment(env);
  await npmCli(safeEnv);
  const versions = [];
  for (const [command, pattern, label] of [
    ['git', /^git version (\d+\.\d+\.\d+)/, 'Git'],
    ['aws', /^aws-cli\/(2\.\d+\.\d+)/, 'AWS CLI v2'],
  ]) {
    try {
      const result = await execute(command, ['--version'], {
        cwd: root,
        env: safeEnv,
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 16 * 1024,
      });
      const version = (result.stdout || result.stderr || '').trim().match(pattern)?.[1];
      if (!version) throw new Error();
      versions.push(`${label}: ${version}`);
    } catch {
      throw new LocalError(
        `No se pudo comprobar ${label}. Instálalo o revisa PATH y reinicia el launcher.`,
        400,
      );
    }
  }
  return {
    messages: [
      `Node: ${process.versions.node}; npm, lockfile y dependencias locales disponibles.`,
      ...versions,
      'Solo se han consultado versiones locales. La identidad AWS se comprobará en otro paso.',
    ],
  };
}
