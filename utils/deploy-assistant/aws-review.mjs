import { mkdir, mkdtemp, lstat, readFile, readdir } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { LocalError, publicEnvironment, npmCli } from './local-runtime.mjs';
import { awsSelection, awsCliEnvironment } from './aws-access.mjs';
import { sourceFingerprint } from '../../scripts/source-fingerprint.mjs';
import { awsQueryError } from './aws-diagnostics.mjs';

// Only resource identity crosses into the browser; property values and raw CLI output stay local.
export function summarizeCdkDiff(output) {
  const plain = output.replace(/\x1b\[[0-9;]*m/g, '');
  const totals = [...plain.matchAll(/Number of stacks with differences:\s*([01])\b/g)];
  if (totals.length !== 1)
    throw new LocalError(
      'CDK no devolvió un resumen de diff reconocible. No se acredita la revisión.',
    );
  const changed = totals[0][1] === '1';
  const resources = [];
  for (const line of plain.split(/\r?\n/)) {
    const match = line.match(
      /^\[([+~-])\]\s+(AWS::[A-Za-z0-9]+::[A-Za-z0-9]+)\s+\S+\s+([A-Za-z][A-Za-z0-9]{0,254})(?:\s+(?:replace|may be replaced|requires replacement))?\s*$/,
    );
    if (match) resources.push({ action: match[1], type: match[2], id: match[3] });
  }
  if (!changed && resources.length)
    throw new LocalError('El diff de CDK es incoherente. Repite la revisión.');
  return { changed, resources };
}

async function jsonArtifact(directory, filename) {
  if (typeof filename !== 'string' || !/^[A-Za-z0-9_.-]+\.json$/.test(filename))
    throw new LocalError('El ensamblado CDK contiene una ruta de artefacto no válida.');
  const path = resolve(directory, filename);
  const rel = relative(directory, path);
  if (isAbsolute(rel) || rel.startsWith('..') || !/^[A-Za-z0-9_.-]+\.json$/.test(filename))
    throw new LocalError('El ensamblado CDK contiene una ruta de artefacto no válida.');
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024) throw new Error();
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    throw new LocalError('No se pudo validar el ensamblado CDK generado. Repite la revisión.');
  }
}

export function templateHash(value) {
  const canonical = (item) =>
    Array.isArray(item)
      ? item.map(canonical)
      : item && typeof item === 'object'
        ? Object.fromEntries(
            Object.keys(item)
              .sort()
              .map((key) => [key, canonical(item[key])]),
          )
        : item;
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
}

export async function assemblyFingerprint(root, assembly) {
  if (!/^\.generated\/(dev|main)\/aws\/review-[A-Za-z0-9_-]+$/.test(assembly))
    throw new LocalError('Ensamblado AWS no válido. Repite la revisión.');
  let directory = root;
  for (const part of assembly.split('/')) {
    directory = resolve(directory, part);
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new LocalError('El ensamblado AWS no puede contener enlaces.');
  }
  const hash = createHash('sha256');
  const names = (await readdir(directory)).sort();
  if (names.length > 100) throw new LocalError('El ensamblado AWS supera el límite de archivos.');
  for (const name of names) {
    if (name !== 'cdk.out' && !/^[A-Za-z0-9_.-]+\.json$/.test(name))
      throw new LocalError('El ensamblado AWS contiene un archivo no permitido.');
    const stat = await lstat(resolve(directory, name));
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024)
      throw new LocalError('El ensamblado AWS contiene un archivo no válido.');
    hash
      .update(name + '\0')
      .update(await readFile(resolve(directory, name)))
      .update('\0');
  }
  return hash.digest('hex');
}

export async function awsReviewScope({ effective, state, profile }) {
  const selected = await awsSelection({ effective, state, profile });
  const evaluated = await effective('aws', state);
  if (!evaluated.valid) throw new LocalError('La configuración AWS ya no es válida.');
  const project = selected.config.project.name;
  if (!/^[a-z][a-z0-9-]{0,26}$/.test(project) || !['dev', 'main'].includes(state.environment))
    throw new LocalError('Selecciona un proyecto y entorno AWS válidos.', 400);
  return {
    ...selected,
    project,
    tentative: evaluated.tentative,
    signature: templateHash([
      selected.signature,
      selected.config,
      evaluated.config,
      evaluated.tentative,
    ]),
  };
}

export async function readPlatformTemplate({ root, selected, environment, env, execute, signal }) {
  let output;
  try {
    output = await execute(
      'aws',
      [
        'cloudformation',
        'get-template',
        '--stack-name',
        `${selected.project}-${environment}-platform`,
        '--template-stage',
        'Original',
        '--query',
        'TemplateBody',
        '--profile',
        selected.name,
        '--region',
        selected.region,
        '--output',
        'json',
        '--no-cli-pager',
        '--no-cli-auto-prompt',
        '--cli-connect-timeout',
        '5',
        '--cli-read-timeout',
        '15',
      ],
      {
        cwd: root,
        env: awsCliEnvironment(env),
        windowsHide: true,
        timeout: 30000,
        maxBuffer: 8 * 1024 * 1024,
        signal,
      },
    );
  } catch (cause) {
    if (
      /ValidationError.*does not exist/is.test(
        typeof cause?.stderr === 'string' ? cause.stderr : '',
      )
    )
      return null;
    throw awsQueryError(cause, 'GetTemplate', 'No se pudo consultar la plantilla de platform.');
  }
  try {
    let body = JSON.parse(output.stdout);
    if (typeof body === 'string') body = JSON.parse(body);
    if (!body || typeof body !== 'object' || Array.isArray(body) || !body.Resources)
      throw new Error();
    return templateHash(body);
  } catch {
    throw new LocalError('CloudFormation no devolvió una plantilla platform válida.');
  }
}

export async function checkAwsReview({
  root,
  state,
  effective,
  profile,
  env,
  execute,
  identity,
  repository,
  guard = async () => {},
  signal,
}) {
  const scope = () => awsReviewScope({ effective, state, profile });
  const selected = await scope();
  const fingerprint = sourceFingerprint(root);
  const assertScope = async () => {
    if (signal?.aborted) throw new LocalError('La revisión AWS se ha cancelado.');
    await guard();
    if ((await scope()).signature !== selected.signature || sourceFingerprint(root) !== fingerprint)
      throw new LocalError(
        'Cambió el código, la configuración o el perfil durante la revisión. Repite el paso.',
      );
  };
  await assertScope();
  const { source } = await repository();
  await identity();
  await assertScope();
  const buildEnv = {
    ...publicEnvironment(env),
    WEB_TEMPLATE_ENVIRONMENT: state.environment,
    WEB_TEMPLATE_DESTINATION: 'local',
    APP_REVISION: source.workspaceRevision || source.revision,
    CI: 'true',
  };
  const npm = await npmCli(buildEnv);
  async function run(label, file, args, environment, timeout) {
    await assertScope();
    let result;
    try {
      result = await execute(file, args, {
        cwd: root,
        env: environment,
        windowsHide: true,
        timeout,
        maxBuffer: 8 * 1024 * 1024,
        signal,
      });
    } catch (cause) {
      if (signal?.aborted) throw new LocalError('La revisión AWS se ha cancelado.');
      if (cause?.killed || cause?.signal)
        throw new LocalError(
          `${label}: se superó el tiempo permitido. No se acredita la revisión; comprueba los procesos locales antes de reintentar.`,
        );
      throw new LocalError(
        `${label}: la ejecución ha fallado. Revisa esa comprobación desde tu terminal privada y repite el paso. La salida original no se publica.`,
      );
    }
    await assertScope();
    return result;
  }
  await run('npm run check', process.execPath, [npm, 'run', 'check'], buildEnv, 15 * 60 * 1000);

  const accessEnv = awsCliEnvironment(env);
  let certificate;
  try {
    const result = await execute(
      'aws',
      [
        'cloudformation',
        'describe-stacks',
        '--stack-name',
        `${selected.project}-${state.environment}-certificate`,
        '--profile',
        selected.name,
        '--region',
        'us-east-1',
        '--output',
        'json',
        '--query',
        'Stacks[0].Outputs[?OutputKey==`CertificateArn`].OutputValue | [0]',
        '--no-cli-pager',
        '--no-cli-auto-prompt',
        '--cli-connect-timeout',
        '3',
        '--cli-read-timeout',
        '5',
      ],
      {
        cwd: root,
        env: accessEnv,
        windowsHide: true,
        timeout: 10000,
        maxBuffer: 16 * 1024,
        signal,
      },
    );
    certificate = JSON.parse(result.stdout);
    if (
      typeof certificate !== 'string' ||
      !new RegExp(`^arn:aws:acm:us-east-1:${selected.account}:certificate/[a-f0-9-]{36}$`).test(
        certificate,
      )
    )
      throw new Error();
  } catch (cause) {
    if (
      !/ValidationError.*does not exist/is.test(
        typeof cause?.stderr === 'string' ? cause.stderr : '',
      )
    )
      throw new LocalError(
        'No se pudo comprobar el certificado existente. Revisa permisos CloudFormation, sesión y red. No se sustituye un fallo por un certificado provisional.',
      );
  }
  await assertScope();
  // Fresh output for this attempt; never adopt an assembly from an earlier failed run.
  let parent = root;
  for (const part of ['.generated', state.environment, 'aws']) {
    parent = resolve(parent, part);
    await mkdir(parent, { recursive: true });
    const stat = await lstat(parent);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new LocalError('La carpeta de síntesis debe ser un directorio local sin enlaces.');
  }
  const directory = await mkdtemp(resolve(parent, 'review-'));
  const values = profile();
  const synthEnv = {
    ...buildEnv,
    WEB_TEMPLATE_DESTINATION: 'aws',
    CDK_OUTDIR: directory,
    WEB_TEMPLATE_CDK_LAYER: 'all',
    ...(values['config.privatefile']
      ? { WEB_TEMPLATE_PRIVATE_CONFIG: values['config.privatefile'] }
      : {}),
    ...(values['config.resourcesfile']
      ? { WEB_TEMPLATE_RESOURCES_FILE: values['config.resourcesfile'] }
      : {}),
    ...(certificate ? { WEB_TEMPLATE_CERTIFICATE_ARN: certificate } : {}),
  };
  await run(
    'Síntesis CDK',
    process.execPath,
    [resolve(root, 'infra/dist/entry.js')],
    synthEnv,
    120000,
  );
  const manifest = await jsonArtifact(directory, 'manifest.json');
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest))
    throw new LocalError('El ensamblado CDK no contiene un manifiesto válido.');
  if (manifest.missing?.length)
    throw new LocalError(
      'La síntesis necesita consultas de contexto. Completa el contexto antes de revisar.',
    );
  const artifacts = Object.entries(manifest.artifacts || {}).filter(
    ([, item]) => item?.type === 'aws:cloudformation:stack',
  );
  const layers = ['platform', 'foundation', 'certificate', 'application'];
  if (artifacts.length !== layers.length)
    throw new LocalError('La síntesis no contiene los cuatro stacks esperados.');
  const stacks = [];
  const assembly = relative(root, directory).replace(/\\/g, '/');
  const assemblyHash = await assemblyFingerprint(root, assembly);
  const templateOptions = { root, selected, environment: state.environment, env, execute, signal };
  const platformBaseline = await readPlatformTemplate(templateOptions);
  for (const layer of layers) {
    const name = `${selected.project}-${state.environment}-${layer}`;
    const region = layer === 'certificate' ? 'us-east-1' : selected.region;
    const artifact = artifacts.find(([id]) => id === name)?.[1];
    if (
      !artifact ||
      artifact.environment !== `aws://${selected.account}/${region}` ||
      (artifact.properties?.stackName ?? name) !== name
    )
      throw new LocalError(
        'La síntesis no corresponde al proyecto, cuenta, entorno y regiones seleccionados.',
      );
    await jsonArtifact(directory, artifact.properties.templateFile);
    const output = await run(
      `Diff ${name}`,
      process.execPath,
      [
        resolve(root, 'node_modules/aws-cdk/bin/cdk'),
        'diff',
        name,
        '--app',
        directory,
        '--exclusively',
        '--method',
        'template',
        '--no-change-set',
        '--no-lookups',
        '--profile',
        selected.name,
        '--no-color',
        '--no-notices',
        '--ci',
        '--fail-on',
        'never',
      ],
      {
        ...accessEnv,
        CI: 'true',
        AWS_PROFILE: selected.name,
        AWS_REGION: region,
        AWS_DEFAULT_REGION: region,
      },
      120000,
    );
    const summary = summarizeCdkDiff((output.stdout || '') + '\n' + (output.stderr || ''));
    stacks.push({
      name,
      region,
      ...summary,
      tentative:
        layer === 'application' &&
        (Boolean(selected.tentative) || !certificate || Boolean(source.dirty)),
    });
  }
  await assertScope();
  const after = await repository();
  if (JSON.stringify(after.source) !== JSON.stringify(source))
    throw new LocalError('Cambió la rama remota durante la revisión. Repite el paso.');
  if ((await readPlatformTemplate(templateOptions)) !== platformBaseline)
    throw new LocalError('La plataforma cambió en AWS durante la revisión. Repite el paso.');
  await assertScope();
  if ((await assemblyFingerprint(root, assembly)) !== assemblyHash)
    throw new LocalError('El ensamblado cambió durante el diff. Repite la revisión.');
  const id = randomUUID();
  return {
    review: {
      id,
      project: selected.project,
      account: selected.account,
      region: selected.region,
      profile: selected.name,
      environment: state.environment,
      revision: source.revision,
      ...(source.dirty ? { workspaceRevision: source.workspaceRevision } : {}),
      assembly: relative(root, directory).replace(/\\/g, '/'),
      stacks,
    },
    record: {
      id,
      context: state.context,
      environment: state.environment,
      revision: source.revision,
      ...(source.dirty ? { workspaceRevision: source.workspaceRevision } : {}),
      assembly,
      fingerprint,
      signature: selected.signature,
      assemblyHash,
      templateHash: templateHash(
        await jsonArtifact(
          directory,
          artifacts.find(
            ([name]) => name === `${selected.project}-${state.environment}-platform`,
          )[1].properties.templateFile,
        ),
      ),
      platformBaseline,
    },
    messages: [
      'npm run check: correcto (aplicación, launcher, infraestructura y empaquetado).',
      ...(source.dirty
        ? [
            'Revisión local con cambios confirmados (-dirty). CodePipeline publicará el commit remoto, sin incluir esos cambios; application es provisional.',
          ]
        : []),
      `Síntesis de cuatro stacks completada para ${selected.project}/${state.environment}.`,
      ...stacks.map(
        (stack) =>
          `${stack.name} · ${stack.region}: ${stack.changed ? 'con cambios' : 'sin cambios'}${stack.tentative ? (source.dirty ? ' · revisión provisional de application (cambios locales confirmados)' : ' · revisión provisional de application (catálogo o certificado pendiente)') : ''}.`,
      ),
      'Diff de plantillas sin change sets, publicación de assets ni despliegues. Los reemplazos son orientativos; los valores de propiedades no se muestran.',
    ],
  };
}
