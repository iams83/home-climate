import { LocalError, publicEnvironment } from './local-runtime.mjs';

export async function awsSelection({ effective, state, profile }) {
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
    config: result.config,
    signature: JSON.stringify([account, region, Object.entries(selection).sort()]),
  };
}

export function awsCliEnvironment(env) {
  // Authentication stays in the CLI profile. Never inherit ambient keys or endpoint overrides.
  return {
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
}
