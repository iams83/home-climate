import { LocalError } from './local-runtime.mjs';
import { awsSelection, awsCliEnvironment } from './aws-access.mjs';
import { awsQueryError } from './aws-diagnostics.mjs';

// DefaultStackSynthesizer used by infra/src/entry.ts; regression compares its manifest.
export const minimumBootstrapVersion = 6;
const parameterName = '/cdk-bootstrap/hnb659fds/version';
const readyStatuses = new Set(['CREATE_COMPLETE', 'UPDATE_COMPLETE', 'IMPORT_COMPLETE']);
const normalizeZone = (value) =>
  typeof value === 'string' ? value.replace(/^\/hostedzone\//, '') : undefined;
const normalizeDomain = (value) =>
  typeof value === 'string' ? value.toLowerCase().replace(/\.$/, '') : undefined;

export async function checkAwsBootstrap({
  root,
  state,
  effective,
  profile,
  env,
  execute,
  identity,
}) {
  async function scope() {
    const selected = await awsSelection({ effective, state, profile });
    const { dns } = selected.config.infrastructure.aws;
    const zoneId = normalizeZone(dns.hostedZoneId);
    const zoneName = normalizeDomain(dns.zoneName);
    if (
      !/^Z[A-Z0-9]{1,31}$/.test(zoneId) ||
      !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(zoneName)
    )
      throw new LocalError(
        'Completa infrastructure.aws.dns.hostedZoneId y zoneName antes de comprobar DNS.',
        400,
      );
    return {
      ...selected,
      zoneId,
      zoneName,
      signature: JSON.stringify([
        selected.signature,
        state.environment,
        selected.config.project.name,
        selected.config.app.publicUrl,
        zoneId,
        zoneName,
      ]),
    };
  }
  const selected = await scope();
  const assertScope = async () => {
    if ((await scope()).signature !== selected.signature)
      throw new LocalError(
        'Cambió la configuración DNS, cuenta, región o perfil durante la consulta. Repite la comprobación.',
      );
  };
  // Verify account independently of any prior browser receipt, including direct HTTP requests.
  await identity();
  await assertScope();
  const safeEnv = awsCliEnvironment(env);
  const preparation = (region) =>
    `Solicita a la administración de cuenta preparar o actualizar el toolkit estándar: npx cdk bootstrap aws://${selected.account}/${region} --profile "${selected.name}". El launcher no ejecuta este comando.`;

  async function query(service, operation, region, args, projection) {
    await assertScope();
    let result;
    const label = service === 'route53' ? 'Route 53' : `bootstrap CDK en ${region}`;
    try {
      result = await execute(
        'aws',
        [
          service,
          operation,
          ...args,
          '--profile',
          selected.name,
          '--region',
          region,
          '--output',
          'json',
          '--query',
          projection,
          '--no-cli-pager',
          '--no-cli-auto-prompt',
          '--cli-connect-timeout',
          '5',
          '--cli-read-timeout',
          '15',
        ],
        { cwd: root, env: safeEnv, windowsHide: true, timeout: 30000, maxBuffer: 16 * 1024 },
      );
    } catch (cause) {
      const details = typeof cause?.stderr === 'string' ? cause.stderr : '';
      if (cause?.code === 'ENOENT')
        throw new LocalError('No se encuentra AWS CLI. Instálalo y reinicia el launcher.', 400);
      if (cause?.killed || cause?.signal)
        throw new LocalError(
          `La consulta de ${label} superó el tiempo permitido. Revisa la conexión y reintenta.`,
        );
      if (/AccessDenied|UnauthorizedOperation|not authorized/i.test(details))
        throw new LocalError(
          `Faltan permisos para comprobar ${label}. Se necesitan route53:GetHostedZone sobre la zona configurada, cloudformation:DescribeStacks sobre CDKToolkit y ssm:GetParameter sobre ${parameterName} en ambas regiones. No se ha acreditado que falten recursos.`,
        );
      if (
        /SSO.*(expired|invalid|token|session)|ExpiredToken|InvalidClientTokenId|Unable to locate credentials|Token.*(expired|refresh)/i.test(
          details,
        )
      )
        throw new LocalError(
          `El acceso AWS ha caducado o no está disponible. Renueva el perfil desde tu terminal privada; si usas SSO: aws sso login --profile "${selected.name}".`,
        );
      if (service === 'route53' && /NoSuchHostedZone/i.test(details))
        throw new LocalError(
          'No existe la zona Route 53 configurada. Revisa el ID, el dominio y la cuenta; el launcher no crea zonas DNS.',
        );
      if (
        (service === 'ssm' && /ParameterNotFound/i.test(details)) ||
        (service === 'cloudformation' && /ValidationError.*does not exist/is.test(details))
      )
        throw new LocalError(
          `Falta el bootstrap CDK estándar en ${region}. ${preparation(region)}`,
        );
      throw awsQueryError(
        cause,
        service === 'ssm'
          ? 'GetParameter'
          : service === 'route53'
            ? 'GetHostedZone'
            : 'DescribeStacks',
        `No se pudo consultar ${label}.`,
      );
    }
    await assertScope();
    try {
      return JSON.parse(result.stdout);
    } catch {
      throw new LocalError(
        `${label} no devolvió una respuesta JSON válida. Repite la comprobación.`,
      );
    }
  }

  const zone = await query(
    'route53',
    'get-hosted-zone',
    selected.region,
    ['--id', selected.zoneId],
    '{id:HostedZone.Id,name:HostedZone.Name,private:HostedZone.Config.PrivateZone,nameServers:DelegationSet.NameServers}',
  );
  if (
    !zone ||
    normalizeZone(zone.id) !== selected.zoneId ||
    normalizeDomain(zone.name) !== selected.zoneName
  )
    throw new LocalError(
      'La zona devuelta por Route 53 no coincide con hostedZoneId y zoneName del YAML. Revisa la configuración.',
    );
  if (zone.private !== false)
    throw new LocalError(
      'Se necesita una zona Route 53 pública para CloudFront y la validación DNS del certificado. La zona configurada es privada o no acredita su tipo.',
    );
  if (
    !Array.isArray(zone.nameServers) ||
    !zone.nameServers.length ||
    zone.nameServers.length > 8 ||
    !zone.nameServers.every(
      (name) => typeof name === 'string' && /^(?:[a-z0-9-]+\.)+[a-z]{2,63}\.?$/i.test(name),
    )
  )
    throw new LocalError(
      'Route 53 no devolvió servidores DNS válidos para la zona pública. Repite la comprobación.',
    );

  const toolkits = [];
  for (const region of new Set([selected.region, 'us-east-1'])) {
    const stack = await query(
      'cloudformation',
      'describe-stacks',
      region,
      ['--stack-name', 'CDKToolkit'],
      'Stacks[0].{id:StackId,status:StackStatus}',
    );
    if (
      !stack ||
      typeof stack.id !== 'string' ||
      !stack.id.startsWith(
        `arn:aws:cloudformation:${region}:${selected.account}:stack/CDKToolkit/`,
      ) ||
      !/^[a-zA-Z0-9-]+$/.test(stack.id.split('/').at(-1))
    )
      throw new LocalError(
        `CloudFormation no devolvió el CDKToolkit esperado en ${region}. ${preparation(region)}`,
      );
    if (!readyStatuses.has(stack.status))
      throw new LocalError(
        `CDKToolkit no está listo en ${region}. Espera a que termine o revisa su recuperación en CloudFormation antes de reintentar.`,
      );
    const parameter = await query(
      'ssm',
      'get-parameter',
      region,
      ['--name', parameterName, '--no-with-decryption'],
      '{name:Parameter.Name,type:Parameter.Type,value:Parameter.Value,arn:Parameter.ARN}',
    );
    if (
      !parameter ||
      parameter.name !== parameterName ||
      parameter.type !== 'String' ||
      parameter.arn !== `arn:aws:ssm:${region}:${selected.account}:parameter${parameterName}` ||
      typeof parameter.value !== 'string' ||
      !/^[1-9][0-9]{0,8}$/.test(parameter.value)
    )
      throw new LocalError(
        `El parámetro público de versión bootstrap no es válido en ${region}. ${preparation(region)}`,
      );
    const version = Number(parameter.value);
    if (version < minimumBootstrapVersion)
      throw new LocalError(
        `Bootstrap CDK antiguo en ${region}: versión ${version}; se requiere al menos ${minimumBootstrapVersion}. ${preparation(region)}`,
      );
    toolkits.push({ region, version });
  }
  await assertScope();
  return {
    prerequisites: {
      zone: selected.zoneName,
      hostedZoneId: selected.zoneId,
      nameServers: zone.nameServers.join(', '),
      toolkits: toolkits.map(({ region, version }) => `${region}: versión ${version}`).join(' · '),
    },
    messages: [
      `Zona Route 53 pública comprobada: ${selected.zoneName} (${selected.zoneId}).`,
      ...toolkits.map(
        ({ region, version }) =>
          `CDKToolkit listo en ${region}; bootstrap hnb659fds versión ${version} (mínimo ${minimumBootstrapVersion}).`,
      ),
      'Solo lectura. No se crean ni actualizan recursos compartidos. No acredita delegación DNS del registrador, permisos de despliegue ni integridad de todos los recursos del toolkit.',
    ],
  };
}
