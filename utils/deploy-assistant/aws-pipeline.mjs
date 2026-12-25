import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { fromIni } from '@aws-sdk/credential-provider-ini';
import { LocalError, publicEnvironment } from './local-runtime.mjs';
import { awsCliEnvironment, awsSelection } from './aws-access.mjs';
import { checkAwsPrerequisite } from './aws-preflight.mjs';
import * as configApi from './configuration-library.mjs';
import {
  awsRuntimeRequirements,
  AwsRuntimeSecretError,
  syncAwsRuntimeSecrets,
  verifyAwsRuntimeSecrets,
} from '../../scripts/aws-runtime-secrets.mjs';
import { smoke } from '../../scripts/smoke.mjs';

const exec = promisify(execFile);
const stageFor = {
  connection: 'Source',
  foundation: 'Foundation',
  build: 'Application',
  publish: 'Publish',
  smoke: 'Publish',
};
const executionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function clientFor(selection, access) {
  const { name: profile, region } = selection;
  const clientConfig = { region, ignoreConfiguredEndpointUrls: true };
  return new SecretsManagerClient({
    ...clientConfig,
    credentials: fromIni({
      profile,
      clientConfig,
      filepath: access.AWS_SHARED_CREDENTIALS_FILE,
      configFilepath: access.AWS_CONFIG_FILE,
    }),
    maxAttempts: 2,
  });
}

export async function checkAwsPipeline({
  root,
  state,
  effective,
  profile,
  gitApproval,
  guard,
  body,
  resolveRuntimeSecrets,
  env = process.env,
  execute = exec,
  secretsClient = clientFor,
  checkPublic = smoke,
}) {
  const { step, operation } = body;
  if (!Object.hasOwn(stageFor, step) && !['catalog', 'runtime'].includes(step))
    throw new LocalError('Paso de pipeline desconocido.', 400);
  const selected = await awsSelection({ effective, state, profile });
  const versioned = configApi.loadAwsDeployment({
    rootDir: root,
    environment: state.environment,
    env: {},
  });
  if (
    versioned.project.name !== selected.config.project.name ||
    versioned.infrastructure.aws.accountId !== selected.account ||
    versioned.infrastructure.aws.region !== selected.region
  )
    throw new LocalError(
      'La cuenta, región o proyecto del perfil no coinciden con la configuración versionada de CodePipeline.',
    );
  const args = { root, state, effective, profile, gitApproval, env, execute };
  const { source } = await checkAwsPrerequisite({ ...args, step: 'repository' });
  await checkAwsPrerequisite({ ...args, step: 'identity' });
  const access = awsCliEnvironment(env);
  const name = `${selected.config.project.name}-${state.environment}`;
  const revision = source.revision;
  const assertScope = async () => {
    await guard();
    if ((await awsSelection({ effective, state, profile })).signature !== selected.signature)
      throw new LocalError('Cambió el perfil, la cuenta o la región AWS. Repite la comprobación.');
  };
  const aws = async (service, command, parameters) => {
    try {
      const result = await execute(
        'aws',
        [
          service,
          command,
          ...parameters,
          '--profile',
          selected.name,
          '--region',
          selected.region,
          '--output',
          'json',
          '--no-cli-pager',
          '--no-cli-auto-prompt',
          '--cli-connect-timeout',
          '4',
          '--cli-read-timeout',
          '8',
        ],
        { cwd: root, env: access, windowsHide: true, maxBuffer: 128 * 1024, timeout: 15000 },
      );
      return JSON.parse(result.stdout);
    } catch {
      throw new LocalError(
        `AWS · ${service} ${command}. Comprueba la sesión, los permisos y el estado antes de repetir.`,
      );
    }
  };
  await assertScope();
  const executions = await aws('codepipeline', 'list-pipeline-executions', [
    '--pipeline-name',
    name,
    '--max-items',
    '25',
    '--query',
    'pipelineExecutionSummaries[].{id:pipelineExecutionId,revision:sourceRevisions[0].revisionId,status:status}',
  ]);
  if (!Array.isArray(executions))
    throw new LocalError('CodePipeline no devolvió un inventario válido.');
  const execution = executions.find((item) => item.revision === revision);
  if (!execution)
    return {
      waiting: `CodePipeline aún no ha identificado la revisión ${revision}. Comprueba la conexión GitHub y vuelve a consultar.`,
    };
  if (!executionId.test(execution.id))
    throw new LocalError('CodePipeline devolvió un identificador de ejecución inválido.');
  if (body.execution && body.execution !== execution.id)
    throw new LocalError(
      'Cambió la ejecución de CodePipeline. Revisa el estado antes de continuar.',
    );
  const actions = await aws('codepipeline', 'list-action-executions', [
    '--pipeline-name',
    name,
    '--filter',
    `pipelineExecutionId=${execution.id}`,
    '--query',
    'actionExecutionDetails[].{stage:stageName,status:status,time:startTime}',
  ]);
  if (!Array.isArray(actions))
    throw new LocalError('CodePipeline no devolvió estados de etapas válidos.');
  const status = (stage) =>
    actions
      .filter((item) => item.stage === stage)
      .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))[0]?.status;
  const summary = { execution: execution.id, revision };
  const waitFor = (stage) => {
    const value = status(stage);
    if (value === 'Succeeded') return;
    if (
      value === 'Failed' ||
      ['Failed', 'Stopped', 'Superseded', 'Cancelled'].includes(execution.status)
    )
      throw new LocalError(
        `La ejecución ${execution.id} se detuvo antes de completar ${stage}. Consulta CodePipeline para revisar su estado.`,
      );
    return {
      ...summary,
      waiting: `La ejecución ${execution.id} aún no ha completado ${stage}. Vuelve a consultar el plan.`,
    };
  };
  if (step === 'publish' && status('Publish') === 'Failed' && operation !== 'retry')
    return {
      ...summary,
      retry: true,
      waiting: 'Publish falló. Revisa la ejecución y confirma el reintento para este SHA.',
    };
  if (!['catalog', 'runtime', 'smoke'].includes(step) && operation !== 'retry') {
    const pending = waitFor(stageFor[step]);
    if (pending) return pending;
    await assertScope();
    return {
      ...summary,
      messages: [`CodePipeline · ${stageFor[step]} completado para ${revision} (${execution.id}).`],
    };
  }
  if (step === 'smoke') {
    const pending = waitFor('Publish');
    if (pending) return pending;
    try {
      await checkPublic(versioned.raw.app.publicUrl, {
        project: selected.config.project.name,
        environment: state.environment,
        revision,
      });
    } catch {
      throw new LocalError(
        'El smoke público falló. Comprueba la revisión, health y los recursos publicados.',
      );
    }
    await assertScope();
    return { ...summary, messages: [`Smoke público correcto para ${revision}.`] };
  }
  const pending = waitFor('Foundation');
  if (pending) return pending;
  const output = await aws('cloudformation', 'describe-stacks', [
    '--stack-name',
    `${name}-foundation`,
    '--query',
    "Stacks[0].Outputs[?OutputKey=='ResourceCatalog'].OutputValue | [0]",
  ]);
  let requirements;
  try {
    const catalog = JSON.parse(output);
    // Only the versioned pipeline configuration determines what goes into Secrets Manager.
    const runtime = configApi.loadConfig({
      rootDir: root,
      destination: 'aws',
      environment: state.environment,
      catalog,
      env: {},
    });
    if (runtime.project.name !== selected.config.project.name) throw new Error();
    requirements = awsRuntimeRequirements(runtime, configApi, selected.account, selected.region);
  } catch {
    throw new LocalError(
      'El catálogo de Foundation no coincide con el runtime AWS versionado del proyecto y entorno.',
    );
  }
  if (step === 'catalog') {
    await assertScope();
    return { ...summary, messages: [`ResourceCatalog validado para ${name}.`] };
  }
  if (source.dirty) {
    // The runtime layers, product definitions and config loader must match HEAD.
    const git = async (parameters) =>
      (
        await execute('git', parameters, {
          cwd: root,
          env: publicEnvironment(env),
          maxBuffer: 16 * 1024,
          timeout: 5000,
          windowsHide: true,
        })
      ).stdout.trim();
    const changes = await git([
      'status',
      '--porcelain',
      '--untracked-files=normal',
      '--',
      'config',
      'product',
      'packages/config',
    ]);
    if (changes)
      throw new LocalError(
        'La configuración del runtime o el producto tienen cambios locales. Publica esos cambios antes de preparar el runtime de CodePipeline.',
      );
  }
  await assertScope();
  if (operation === 'retry' && !body.execution)
    throw new LocalError('Identifica la ejecución revisada antes de continuar.', 400);
  const client = secretsClient(selected, access);
  try {
    if (step === 'runtime') {
      const values = resolveRuntimeSecrets ? await resolveRuntimeSecrets(requirements.names) : {};
      const result = await syncAwsRuntimeSecrets(client, requirements, values, {
        guard: assertScope,
      });
      return {
        ...summary,
        ...result,
        messages: [
          `Secretos preparados en AWS para ${revision}: versión ${result.version}.`,
          ...(result.added.length ? [`Entradas añadidas: ${result.added.join(', ')}.`] : []),
          ...(result.warning ? [result.warning] : []),
        ],
      };
    }
    if (
      executions[0]?.id !== execution.id ||
      status('Publish') !== 'Failed' ||
      status('Application') !== 'Succeeded'
    )
      throw new LocalError(
        'Publish solo puede reintentarse en la última ejecución fallida del SHA revisado con Application completada.',
      );
    await verifyAwsRuntimeSecrets(client, requirements);
    await assertScope();
    const retried = await aws('codepipeline', 'retry-stage-execution', [
      '--pipeline-name',
      name,
      '--stage-name',
      'Publish',
      '--pipeline-execution-id',
      execution.id,
      '--retry-mode',
      'FAILED_ACTIONS',
      '--query',
      'pipelineExecutionId',
    ]);
    if (retried !== execution.id)
      throw new LocalError(
        'No se confirmó el reintento de Publish. Consulta la ejecución antes de repetir.',
      );
    return {
      ...summary,
      waiting: `Reintento de Publish enviado para ${execution.id}. Consulta su resultado con el plan.`,
    };
  } catch (cause) {
    if (cause instanceof AwsRuntimeSecretError) throw new LocalError(cause.message);
    throw cause;
  } finally {
    client.destroy();
  }
}
