import { randomUUID } from 'node:crypto';
import {
  DescribeSecretCommand,
  GetSecretValueCommand,
  PutSecretValueCommand,
  UpdateSecretVersionStageCommand,
} from '@aws-sdk/client-secrets-manager';

const validName = (name) => /^[A-Za-z0-9_.-]{1,256}$/.test(name) && name !== '__proto__';
const validVersion = (id) => typeof id === 'string' && /^[\x21-\x7e]{32,64}$/.test(id);
const current = 'AWSCURRENT';

export class AwsRuntimeSecretError extends Error {}

function dictionary(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.entries(value).some(
      ([name, entry]) => !validName(name) || typeof entry !== 'string' || !entry,
    )
  )
    throw new AwsRuntimeSecretError(
      'El contenido de Secrets Manager debe ser un diccionario JSON de nombres y valores de texto no vacíos.',
    );
  return value;
}

export function awsRuntimeRequirements(config, configApi, account, region) {
  const name = `${config.project.name}-${config.deployment.environment}-secrets`;
  const prefix = `arn:aws:secretsmanager:${region}:${account}:secret:${name}-`;
  const secretId = config.services.secrets.secretId;
  const ownsArn = (arn) =>
    typeof arn === 'string' &&
    arn.startsWith(prefix) &&
    /^[A-Za-z0-9]{6}$/.test(arn.slice(prefix.length));
  if (
    config.services.secrets.provider !== 'aws-secrets-manager' ||
    (secretId !== name && !ownsArn(secretId))
  )
    throw new AwsRuntimeSecretError(
      'El secreto AWS del runtime no pertenece al proyecto y entorno seleccionados.',
    );
  const names = configApi.collectSecretReferences(configApi.runtimeSnapshot(config).configuration);
  if (names.some((key) => !validName(key)))
    throw new AwsRuntimeSecretError('El runtime contiene un nombre de secreto inválido.');
  return { secretId, names, ownsArn };
}

async function request(client, command) {
  try {
    return await client.send(command, { abortSignal: AbortSignal.timeout(12000) });
  } catch (cause) {
    const hints = {
      AccessDeniedException: 'El perfil o rol carece del permiso necesario.',
      ResourceNotFoundException: 'Comprueba que Foundation creó el recurso.',
      CredentialsProviderError: 'Renueva la sesión del perfil AWS desde tu terminal privada.',
      TimeoutError: 'La consulta superó el plazo permitido.',
      AbortError: 'La consulta superó el plazo permitido.',
    };
    const operation = command.constructor.name.replace(/Command$/, '');
    throw new AwsRuntimeSecretError(
      `Secrets Manager · ${operation}. ${Object.hasOwn(hints, cause?.name) ? hints[cause.name] : 'Comprueba la sesión, los permisos y el estado del secreto antes de repetir.'}`,
    );
  }
}

async function describe(client, requirements) {
  const result = await request(
    client,
    new DescribeSecretCommand({ SecretId: requirements.secretId }),
  );
  if (!requirements.ownsArn(result.ARN) || result.DeletedDate)
    throw new AwsRuntimeSecretError(
      'El recurso de Secrets Manager devuelto no pertenece al despliegue o está pendiente de eliminación.',
    );
  const ids = Object.entries(result.VersionIdsToStages ?? {}).filter(([, stages]) =>
    stages.includes(current),
  );
  if (ids.length > 1 || (ids.length && !validVersion(ids[0][0])))
    throw new AwsRuntimeSecretError('Secrets Manager devolvió una versión vigente inválida.');
  return { arn: result.ARN, version: ids[0]?.[0] };
}

async function readCurrent(client, requirements) {
  const metadata = await describe(client, requirements);
  if (!metadata.version) return { ...metadata, values: {} };
  const result = await request(
    client,
    new GetSecretValueCommand({
      SecretId: metadata.arn,
      VersionId: metadata.version,
      VersionStage: current,
    }),
  );
  if (result.ARN !== metadata.arn || result.VersionId !== metadata.version)
    throw new AwsRuntimeSecretError(
      'Cambió la versión vigente de Secrets Manager. Vuelve a comprobarla.',
    );
  let values;
  try {
    values = JSON.parse(result.SecretString);
  } catch {
    throw new AwsRuntimeSecretError(
      'La versión vigente de Secrets Manager debe contener un diccionario JSON.',
    );
  }
  return { ...metadata, values: dictionary(values) };
}

export async function verifyAwsRuntimeSecrets(client, requirements) {
  const { version, values } = await readCurrent(client, requirements);
  const missing = requirements.names.filter(
    (key) => !Object.hasOwn(values, key) || values[key] === '-',
  );
  if (missing.length)
    throw new AwsRuntimeSecretError(
      `Faltan secretos del runtime en AWS: ${missing.join(', ')}. Prepara los secretos y reintenta Publish para el mismo SHA.`,
    );
  if (!version)
    throw new AwsRuntimeSecretError(
      'Secrets Manager aún no tiene una versión vigente. Prepara los secretos del runtime antes de Publish.',
    );
  return version;
}

export async function syncAwsRuntimeSecrets(
  client,
  requirements,
  submitted,
  { guard = async () => {} } = {},
) {
  if (!submitted || typeof submitted !== 'object' || Array.isArray(submitted))
    throw new AwsRuntimeSecretError('Se requiere el subconjunto de secretos del runtime.');
  const { names } = requirements;
  if (Object.keys(submitted).some((key) => !names.includes(key)))
    throw new AwsRuntimeSecretError(
      'La solicitud contiene entradas ajenas al runtime. Actualiza su selección de secretos.',
    );
  const missing = names.filter(
    (key) =>
      !Object.hasOwn(submitted, key) || typeof submitted[key] !== 'string' || !submitted[key],
  );
  if (missing.length)
    throw new AwsRuntimeSecretError(
      `Completa las entradas del almacén unificado: ${missing.join(', ')}.`,
    );
  const { arn, version, values } = await readCurrent(client, requirements);
  const next = { ...values },
    added = [],
    conflicts = [],
    unavailable = [];
  for (const key of names) {
    const local = submitted[key];
    if (local === '-') {
      if (!Object.hasOwn(values, key) || values[key] === '-') unavailable.push(key);
    } else if (!Object.hasOwn(values, key)) {
      next[key] = local;
      added.push(key);
    } else if (values[key] !== local) conflicts.push(key);
  }
  if (conflicts.length || unavailable.length)
    throw new AwsRuntimeSecretError(
      [
        conflicts.length &&
          `Valores distintos en AWS: ${conflicts.join(', ')}. Iguala esas entradas en el almacén unificado o pon «-» para usar el valor de AWS.`,
        unavailable.length &&
          `«-» requiere un valor válido en AWS: ${unavailable.join(', ')}. Introduce su valor en el almacén unificado.`,
      ]
        .filter(Boolean)
        .join(' '),
    );
  await guard();
  if (!added.length && version) {
    const latest = await describe(client, requirements);
    if (latest.arn !== arn || latest.version !== version)
      throw new AwsRuntimeSecretError(
        'Otra operación cambió AWSCURRENT. Vuelve a preparar los secretos.',
      );
    return { version, added };
  }
  const encoded = JSON.stringify(next);
  if (Buffer.byteLength(encoded) > 65536)
    throw new AwsRuntimeSecretError(
      'El diccionario combinado supera el límite de Secrets Manager de 64 KiB.',
    );
  const id = randomUUID(),
    label = `web-template-${id}`;
  let warning;
  try {
    await request(
      client,
      new PutSecretValueCommand({
        SecretId: arn,
        SecretString: encoded,
        ClientRequestToken: id,
        VersionStages: [label],
      }),
    );
    await guard();
    const latest = await describe(client, requirements);
    if (latest.arn !== arn)
      throw new AwsRuntimeSecretError(
        'Cambió el recurso de Secrets Manager. Vuelve a preparar los secretos.',
      );
    if (latest.version !== id) {
      if (latest.version !== version)
        throw new AwsRuntimeSecretError(
          'Otra operación cambió AWSCURRENT. Vuelve a preparar los secretos.',
        );
      try {
        await request(
          client,
          new UpdateSecretVersionStageCommand({
            SecretId: arn,
            VersionStage: current,
            MoveToVersionId: id,
            ...(version ? { RemoveFromVersionId: version } : {}),
          }),
        );
      } catch {
        const reconciled = await describe(client, requirements);
        if (reconciled.arn !== arn || reconciled.version !== id)
          throw new AwsRuntimeSecretError(
            'No se confirmó la promoción de AWSCURRENT. Vuelve a comprobar los secretos y la versión vigente.',
          );
      }
    }
  } finally {
    try {
      await request(
        client,
        new UpdateSecretVersionStageCommand({
          SecretId: arn,
          VersionStage: label,
          RemoveFromVersionId: id,
        }),
      );
    } catch {
      warning = 'AWS no confirmó la retirada de la etiqueta temporal de esta versión.';
    }
  }
  return { version: id, added, ...(warning ? { warning } : {}) };
}
