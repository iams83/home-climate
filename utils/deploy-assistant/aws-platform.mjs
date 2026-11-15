import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, lstat, readFile, writeFile, rename } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { LocalError } from './local-runtime.mjs';
import { awsCliEnvironment } from './aws-access.mjs';
import { awsReviewScope, assemblyFingerprint, readPlatformTemplate } from './aws-review.mjs';
import { sourceFingerprint } from '../../scripts/source-fingerprint.mjs';
import {
  awsDiagnostic,
  awsQueryError,
  diagnosticCodes,
  diagnosticOperations,
} from './aws-diagnostics.mjs';

const exec = promisify(execFile);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const terminal = (job) => ['succeeded', 'failed'].includes(job.status);
const validDiagnostic = (value) =>
  value &&
  typeof value === 'object' &&
  Object.keys(value).every((key) => ['operation', 'code', 'exitCode'].includes(key)) &&
  diagnosticCodes.has(value.code) &&
  diagnosticOperations.has(value.operation) &&
  (value.exitCode === undefined || Number.isSafeInteger(value.exitCode));
const validEvent = (value) =>
  value &&
  typeof value === 'object' &&
  Object.keys(value).length === 4 &&
  ['time', 'resource', 'type', 'status'].every((key) => typeof value[key] === 'string') &&
  Number.isFinite(Date.parse(value.time)) &&
  /^[A-Za-z][A-Za-z0-9-]{0,254}$/.test(value.resource) &&
  /^(?:AWS|Custom)::[A-Za-z0-9]+(?:::[A-Za-z0-9]+)?$/.test(value.type) &&
  /^[A-Z][A-Z_]{2,63}$/.test(value.status);

// Public operation metadata only. No templates, command output or credentials are persisted here.
export function createAwsPlatformController({
  root,
  effective,
  profile,
  getReview,
  check,
  guard,
  env = process.env,
  execute = exec,
}) {
  let active,
    starting = false,
    closing = false;
  const refreshing = new Map(),
    pendingJobs = new Set();
  const selection = (state) => awsReviewScope({ effective, state, profile: () => profile(state) });
  async function location(selected, environment) {
    let directory = root;
    for (const part of ['.generated', environment, 'aws', 'platform']) {
      directory = resolve(directory, part);
      await mkdir(directory, { recursive: true });
      const stat = await lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink())
        throw new LocalError(
          'El registro público de plataforma debe estar en una carpeta sin enlaces.',
        );
    }
    return resolve(directory, `${selected.project}-${selected.account}-${selected.region}.json`);
  }
  async function load(file, selected, environment) {
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384) throw new Error();
      const job = JSON.parse(await readFile(file, 'utf8'));
      const allowed = [
        'id',
        'project',
        'environment',
        'account',
        'region',
        'revision',
        'workspaceRevision',
        'stack',
        'changeSet',
        'templateHash',
        'status',
        'cloudFormationStatus',
        'message',
        'startedAt',
        'updatedAt',
        'finishedAt',
        'stackId',
        'diagnostic',
        'deploymentDiagnostic',
        'eventDiagnostic',
        'events',
        'verifiedReview',
        'verifiedRevision',
        'verifiedAt',
      ];
      if (
        !job ||
        Object.keys(job).some((key) => !allowed.includes(key)) ||
        !uuid.test(job.id) ||
        job.project !== selected.project ||
        job.account !== selected.account ||
        job.region !== selected.region ||
        job.environment !== environment ||
        job.stack !== `${selected.project}-${environment}-platform` ||
        job.changeSet !== `deploy-assistant-${job.id}` ||
        !/^[a-f0-9]{40}$/.test(job.revision) ||
        (job.workspaceRevision !== undefined &&
          job.workspaceRevision !== job.revision + '-dirty') ||
        !/^[a-f0-9]{64}$/.test(job.templateHash) ||
        !['running', 'unknown', 'succeeded', 'failed'].includes(job.status) ||
        (job.verifiedReview !== undefined && !uuid.test(job.verifiedReview)) ||
        (job.verifiedRevision !== undefined &&
          !/^[a-f0-9]{40}(?:-dirty)?$/.test(job.verifiedRevision)) ||
        ['diagnostic', 'deploymentDiagnostic', 'eventDiagnostic'].some(
          (key) => job[key] !== undefined && !validDiagnostic(job[key]),
        ) ||
        (job.events !== undefined &&
          (!Array.isArray(job.events) || job.events.length > 12 || !job.events.every(validEvent)))
      )
        throw new Error();
      return job;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new LocalError(
        'No se pudo validar el registro de plataforma. No se repetirá el despliegue; revisa el registro desde tu terminal privada.',
      );
    }
  }
  async function save(file, job) {
    job.updatedAt = new Date().toISOString();
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporary, JSON.stringify(job), { flag: 'wx', mode: 0o600 });
      await rename(temporary, file);
    } catch {
      throw new LocalError(
        'No se pudo guardar el estado de plataforma. Consulta CloudFormation antes de repetir cualquier operación.',
      );
    }
  }
  function publicJob(job) {
    if (!job) return null;
    const { templateHash, ...value } = job;
    return value;
  }
  async function stackState(selected, environment) {
    const stack = `${selected.project}-${environment}-platform`;
    let result;
    try {
      result = await execute(
        'aws',
        [
          'cloudformation',
          'describe-stacks',
          '--stack-name',
          stack,
          '--query',
          'Stacks[0].{id:StackId,status:StackStatus,project:Tags[?Key==`Project`].Value|[0],environment:Tags[?Key==`Environment`].Value|[0]}',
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
          maxBuffer: 16384,
        },
      );
    } catch (cause) {
      if (
        /ValidationError.*does not exist/is.test(
          typeof cause?.stderr === 'string' ? cause.stderr : '',
        )
      )
        return null;
      throw awsQueryError(cause, 'DescribeStacks', 'No se pudo consultar CloudFormation.');
    }
    try {
      const value = JSON.parse(result.stdout);
      if (
        !value ||
        !new RegExp(
          `^arn:aws:cloudformation:${selected.region}:${selected.account}:stack/${stack}/[A-Za-z0-9-]+$`,
        ).test(value.id) ||
        !/^(?:CREATE|UPDATE|DELETE|ROLLBACK|UPDATE_ROLLBACK|IMPORT|IMPORT_ROLLBACK|REVIEW)_(?:IN_PROGRESS|COMPLETE|FAILED|COMPLETE_CLEANUP_IN_PROGRESS)$/.test(
          value.status,
        ) ||
        value.project !== selected.project ||
        value.environment !== environment
      )
        throw new Error();
      return { id: value.id, status: value.status };
    } catch {
      throw new LocalError(
        'CloudFormation devolvió un stack sin identidad válida del proyecto, cuenta, región y entorno. No se adopta ni se modifica.',
      );
    }
  }
  async function stackEvents(job, selected) {
    const result = await execute(
      'aws',
      [
        'cloudformation',
        'describe-stack-events',
        '--stack-name',
        job.stackId,
        '--max-items',
        '12',
        '--query',
        'StackEvents[].{time:Timestamp,resource:LogicalResourceId,type:ResourceType,status:ResourceStatus}',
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
        maxBuffer: 32768,
      },
    );
    const events = JSON.parse(result.stdout);
    if (!Array.isArray(events) || events.length > 12 || !events.every(validEvent))
      throw new LocalError('CloudFormation no devolvió eventos válidos.');
    return events;
  }
  async function observe(job, file, selected, live = false) {
    delete job.diagnostic;
    try {
      const stack = await stackState(selected, job.environment);
      job.cloudFormationStatus = stack?.status || 'NOT_FOUND';
      if (stack) job.stackId = stack.id;
      if (live) {
        job.message =
          'CDK está creando o actualizando la plataforma. Cerrar esta página no cancela CloudFormation.';
      } else if (stack?.status.includes('IN_PROGRESS') && stack.status !== 'REVIEW_IN_PROGRESS') {
        job.status = 'running';
        job.message =
          'CloudFormation sigue trabajando. Consulta este ID; no se enviará otro despliegue.';
      } else if (
        stack &&
        ['CREATE_COMPLETE', 'UPDATE_COMPLETE'].includes(stack.status) &&
        (await readPlatformTemplate({
          root,
          selected,
          environment: job.environment,
          env,
          execute,
        })) === job.templateHash
      ) {
        job.status = 'succeeded';
        job.message =
          'Plataforma verificada en CloudFormation con la plantilla revisada. El pipeline puede haberse iniciado; su seguimiento corresponde al siguiente paso.';
      } else if (stack?.status === 'REVIEW_IN_PROGRESS') {
        job.status = 'unknown';
        job.message =
          'El stack conserva un change set pendiente. Revisa en CloudFormation el change set indicado antes de recuperar la operación. No se repetirá automáticamente.';
      } else {
        job.status = 'failed';
        job.message =
          'No se acredita la plataforma: el stack falta, terminó con error/rollback o su plantilla no coincide. Revisa CloudFormation y realiza una nueva revisión antes de reintentar.';
      }
    } catch (error) {
      if (!live) job.status = 'unknown';
      job.message =
        error instanceof LocalError
          ? `CloudFormation: ${job.cloudFormationStatus}. ${['CREATE_COMPLETE', 'UPDATE_COMPLETE'].includes(job.cloudFormationStatus) ? 'La creación/actualización terminó; falta verificar la plantilla. ' : ''}${error.message}`
          : 'No se pudo comprobar el resultado AWS. Consulta este ID antes de repetir la operación.';
      if (error.diagnostic) job.diagnostic = error.diagnostic;
    }
    if (job.stackId) {
      try {
        job.events = await stackEvents(job, selected);
        delete job.eventDiagnostic;
      } catch (error) {
        job.eventDiagnostic = awsDiagnostic(error, 'DescribeStackEvents');
      }
    }
    if (terminal(job)) job.finishedAt = new Date().toISOString();
    if (terminal(job)) pendingJobs.delete(file);
    else pendingJobs.add(file);
    await save(file, job);
    return publicJob(job);
  }
  function refresh(job, file, selected, live = false) {
    if (!refreshing.has(file))
      refreshing.set(
        file,
        observe(job, file, selected, live).finally(() => refreshing.delete(file)),
      );
    return refreshing.get(file);
  }
  async function launch({ state, review, confirmation }) {
    if (closing) throw new LocalError('El launcher se está cerrando.');
    if (!uuid.test(review) || confirmation !== 'confirmed')
      throw new LocalError('Revisa los cambios de plataforma y confirma el despliegue.', 400);
    if (active?.job.id === review) return publicJob(active.job);
    if (starting || active)
      throw new LocalError('Espera a que termine la operación de plataforma.');
    starting = true;
    try {
      const selected = await selection(state);
      const file = await location(selected, state.environment);
      const previous = await load(file, selected, state.environment);
      if (previous?.id === review || previous?.verifiedReview === review)
        return publicJob(previous);
      if (previous && !terminal(previous))
        throw new LocalError(
          'Hay una operación AWS sin resolver. Consulta su estado antes de iniciar otra.',
        );
      const receipt = getReview(review);
      if (
        !receipt ||
        receipt.context !== state.context ||
        receipt.environment !== state.environment
      )
        throw new LocalError(
          'Falta una revisión AWS vigente. Ejecuta Revisar pruebas, síntesis y cambios; saltarlo no autoriza un despliegue.',
        );
      const assertReview = async () => {
        await guard(state.context);
        if (
          closing ||
          (await selection(state)).signature !== receipt.signature ||
          sourceFingerprint(root) !== receipt.fingerprint ||
          (await assemblyFingerprint(root, receipt.assembly)) !== receipt.assemblyHash
        )
          throw new LocalError(
            'Cambió el código, la configuración, el perfil o el ensamblado. Repite la revisión AWS.',
          );
      };
      await assertReview();
      await check('identity', state);
      const { source } = await check('repository', state);
      if (source.revision !== receipt.revision)
        throw new LocalError('Cambió el SHA remoto. Repite la revisión.');
      if (previous?.status === 'succeeded' && previous.templateHash === receipt.templateHash) {
        const current = await stackState(selected, state.environment);
        if (current && ['CREATE_COMPLETE', 'UPDATE_COMPLETE'].includes(current.status)) {
          const actual = await readPlatformTemplate({
            root,
            selected,
            environment: state.environment,
            env,
            execute,
          });
          if (actual !== receipt.platformBaseline)
            throw new LocalError(
              'La plataforma cambió en AWS desde el diff. Repite la revisión antes de desplegar.',
            );
          if (actual === receipt.templateHash) {
            await assertReview();
            previous.verifiedReview = review;
            previous.verifiedRevision = receipt.workspaceRevision || receipt.revision;
            previous.verifiedAt = new Date().toISOString();
            previous.cloudFormationStatus = current.status;
            previous.stackId = current.id;
            previous.message =
              'La plataforma existente coincide con la revisión actual. Verificación completada sin cambios en AWS ni otra ejecución de CDK.';
            await save(file, previous);
            return publicJob(previous);
          }
        }
      }
      await check('bootstrap', state);
      const before = await stackState(selected, state.environment);
      if (
        before &&
        !['CREATE_COMPLETE', 'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE'].includes(before.status)
      )
        throw new LocalError(
          `La plataforma está en ${before.status}. Espera o recupera el stack en CloudFormation antes de desplegar.`,
        );
      if (
        (await readPlatformTemplate({
          root,
          selected,
          environment: state.environment,
          env,
          execute,
        })) !== receipt.platformBaseline
      )
        throw new LocalError(
          'La plataforma cambió en AWS desde el diff. Repite la revisión antes de desplegar.',
        );
      await assertReview();
      const job = {
        id: review,
        project: selected.project,
        environment: state.environment,
        account: selected.account,
        region: selected.region,
        revision: receipt.revision,
        ...(receipt.workspaceRevision ? { workspaceRevision: receipt.workspaceRevision } : {}),
        stack: `${selected.project}-${state.environment}-platform`,
        changeSet: `deploy-assistant-${review}`,
        templateHash: receipt.templateHash,
        status: 'running',
        cloudFormationStatus: before?.status || 'NOT_FOUND',
        message: 'Despliegue CDK preparado. Se conserva este ID antes de modificar AWS.',
        startedAt: new Date().toISOString(),
      };
      await save(file, job);
      const abort = new AbortController();
      active = { job, file, selected, abort, executing: true };
      pendingJobs.add(file);
      active.promise = (async () => {
        try {
          await execute(
            process.execPath,
            [
              resolve(root, 'node_modules/aws-cdk/bin/cdk'),
              'deploy',
              job.stack,
              '--app',
              resolve(root, receipt.assembly),
              '--exclusively',
              '--method',
              'change-set',
              '--change-set-name',
              job.changeSet,
              '--require-approval',
              'never',
              '--no-lookups',
              '--profile',
              selected.name,
              '--no-color',
              '--no-notices',
              '--ci',
            ],
            {
              cwd: root,
              env: {
                ...awsCliEnvironment(env),
                AWS_PROFILE: selected.name,
                AWS_REGION: selected.region,
                AWS_DEFAULT_REGION: selected.region,
                CI: 'true',
              },
              windowsHide: true,
              timeout: 45 * 60 * 1000,
              maxBuffer: 8 * 1024 * 1024,
              signal: abort.signal,
            },
          );
        } catch (cause) {
          // CDK may have submitted work before an error/timeout. Reconcile the remote state, never retry here.
          job.deploymentDiagnostic = awsDiagnostic(cause, 'CdkDeploy');
        }
        active.executing = false;
        if (refreshing.has(file)) await refreshing.get(file);
        if (closing) {
          job.status = 'unknown';
          job.message =
            'El launcher se cerró. CloudFormation puede continuar; consulta este ID al reiniciar antes de repetir cualquier operación.';
          await save(file, job);
        } else await refresh(job, file, selected);
      })()
        .catch(() => {
          job.status = 'unknown';
          job.message =
            'No se pudo registrar el resultado. Consulta CloudFormation antes de repetir la operación.';
        })
        .finally(() => {
          active = undefined;
        });
      return publicJob(job);
    } finally {
      starting = false;
    }
  }
  async function snapshot(state) {
    const selected = await selection(state);
    const file = await location(selected, state.environment);
    const job = active?.file === file ? active.job : await load(file, selected, state.environment);
    if (!job || terminal(job)) return publicJob(job);
    if (active && active.file !== file)
      throw new LocalError('Hay un despliegue de plataforma en otro contexto.');
    return refresh(job, file, selected, Boolean(active?.executing));
  }
  return {
    launch,
    snapshot,
    activity: () => ({ busy: starting || Boolean(active) || pendingJobs.size > 0 }),
    async close() {
      closing = true;
      active?.abort.abort();
      await active?.promise;
      await Promise.allSettled([...refreshing.values()]);
    },
  };
}
