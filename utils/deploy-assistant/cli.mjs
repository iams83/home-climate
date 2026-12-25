#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFile, lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AssistantClient, CliError, apiRoutes } from './cli-client.mjs';

export const help = `Deploy Assistant CLI · JSON/NDJSON por stdout (sin contraseñas ni tokens)
  vault status
  status | watch [--job ID] [--after N --session ID]
  jobs | job ID [--wait]
  profile apply [--renew] | profile set --input JSON|- [--no-persist]
  config load|preview|save|connection|secrets|probe-sftp|probe-mysql [--input JSON|-]
  runtime prepare|activate
  process install|update|test|uninstall
  run PASO [--wait] [--confirmation confirmed|verified --review ID --plan ID --execution ID --retry --skip-remote]
  skip PASO [--confirmation confirmed --review ID]
  start [--force --wait] | stop [--wait]
  plan [install|update|test|uninstall] [--wait]
  branch NOMBRE --confirmation confirmed
  secrets list|generate NOMBRE|set NOMBRE --input -|remove NOMBRE|rename NOMBRE NUEVO
  api GET|POST /api/RUTA [--input JSON|-] | routes

Opciones: --url http://127.0.0.1:4317 --destination local|dinahosting|aws
  Opera sobre el almacén unificado abierto en memoria del servidor (TTL 4h) sin contraseñas ni tokens.
  secrets set recibe {"value":"..."} solo por stdin; ningún comando devuelve valores de secretos.
  --poll-ms 500 --timeout-ms 1800000 --json
  Ctrl+C detiene el cliente/secuencia; no cancela la operación del launcher.
Salidas: 0 correcto, 1 fallo, 2 uso, 3 intervención humana/resultado sin confirmar, 130 interrupción.
`;

async function readInput(stream, limit) {
  const chunks = [];
  let bytes = 0;
  try {
    for await (const chunk of stream) {
      const buffer = Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > limit) throw new CliError('Entrada demasiado grande.', 2);
      chunks.push(buffer);
    }
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    } catch {
      throw new CliError('Entrada UTF-8 inválida.', 2);
    }
  } finally {
    for (const chunk of chunks) chunk.fill(0);
  }
}

export async function runCli(
  args,
  { input = process.stdin, output = process.stdout, env = process.env, fetch, sleep, signal } = {},
) {
  let client;
  const write = (data) => output.write(JSON.stringify(data) + '\n');
  try {
    let parsed;
    try {
      parsed = parseArgs({
        args,
        allowPositionals: true,
        options: {
          help: { type: 'boolean', short: 'h' },
          json: { type: 'boolean' },
          url: { type: 'string' },
          destination: { type: 'string', default: 'local' },
          input: { type: 'string' },
          wait: { type: 'boolean' },
          force: { type: 'boolean' },
          renew: { type: 'boolean' },
          retry: { type: 'boolean' },
          'skip-remote': { type: 'boolean' },
          'no-persist': { type: 'boolean' },
          confirmation: { type: 'string' },
          review: { type: 'string' },
          plan: { type: 'string' },
          execution: { type: 'string' },
          job: { type: 'string' },
          after: { type: 'string', default: '0' },
          session: { type: 'string' },
          'poll-ms': { type: 'string', default: '500' },
          'timeout-ms': { type: 'string', default: '1800000' },
        },
      });
    } catch {
      throw new CliError(
        'Argumentos inválidos. Usa --help; el CLI opera sin contraseñas ni tokens.',
        2,
      );
    }
    const { values: v, positionals: p } = parsed;
    if (v.help || p.length === 0) {
      output.write(help);
      return 0;
    }
    const [command, action, name, newName] = p;
    const arity = {
      vault: [2],
      status: [1],
      watch: [1],
      jobs: [1],
      job: [2],
      profile: [2],
      config: [2],
      runtime: [2],
      process: [2],
      run: [2],
      skip: [2],
      start: [1],
      stop: [1],
      plan: [1, 2],
      branch: [2],
      secrets:
        action === 'rename' ? [4] : ['set', 'generate', 'remove'].includes(action) ? [3] : [2],
      api: [3],
      routes: [1],
    };
    if (!arity[command]?.includes(p.length))
      throw new CliError('Comando o número de argumentos inválido. Usa --help.', 2);

    client = new AssistantClient({
      url: v.url ?? env.DEPLOY_ASSISTANT_URL ?? 'http://127.0.0.1:4317',
      fetch,
      sleep,
      signal,
      pollMs: Number(v['poll-ms']),
      timeoutMs: Number(v['timeout-ms']),
      emit: write,
    });
    const destination = client.destination(v.destination);
    if (v.confirmation !== undefined && !['confirmed', 'verified'].includes(v.confirmation))
      throw new CliError('Confirmación inválida.', 2);
    if (!Number.isSafeInteger(Number(v.after)) || Number(v.after) < 0)
      throw new CliError('Cursor inválido.', 2);
    if (Number(v.after) > 0 && !v.session)
      throw new CliError('Reanuda el journal con --after y --session juntos.', 2);
    const options = Object.fromEntries(
      ['confirmation', 'review', 'plan', 'execution']
        .filter((k) => v[k] !== undefined)
        .map((k) => [k, v[k]]),
    );
    if (v.retry) options.retry = true;
    if (v['skip-remote']) options.skipRemote = true;
    if (Object.keys(options).length && !['run', 'skip', 'branch', 'plan'].includes(command))
      throw new CliError(
        'Las confirmaciones y parámetros de ejecución se aplican a run/skip/branch/plan.',
        2,
      );
    if (v.force && command !== 'start') throw new CliError('--force solo pertenece a start.', 2);
    if (v.renew && !(command === 'profile' && action === 'apply'))
      throw new CliError('--renew solo pertenece a profile apply.', 2);
    if (v['no-persist'] && !(command === 'profile' && action === 'set'))
      throw new CliError('--no-persist solo pertenece a profile set.', 2);

    let payload;
    if (v.input !== undefined) {
      if (!['api', 'config', 'secrets', 'profile'].includes(command))
        throw new CliError('--input no pertenece a este comando.', 2);
      if (v.input === '-') {
        if (input.isTTY) throw new CliError('Canaliza el JSON por stdin.', 2);
        payload = await readInput(input, 900 * 1024);
      } else {
        if (command === 'secrets')
          throw new CliError('Los valores de secretos solo se reciben por stdin.', 2);
        const path = resolve(v.input);
        if (
          !path.endsWith('.json') ||
          path
            .split(/[\\/]/)
            .some(
              (part) =>
                part.startsWith('.') || /secret|credential|password|^private(?:[.-]|$)/i.test(part),
            )
        )
          throw new CliError(
            'Usa un JSON público fuera de directorios privados; los secretos llegan por stdin.',
            2,
          );
        const stat = await lstat(path);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 900 * 1024)
          throw new CliError('Entrada pública inválida o demasiado grande.', 2);
        payload = await readFile(path, 'utf8');
      }
      try {
        payload = JSON.parse(payload);
      } catch {
        throw new CliError('Se requiere un objeto JSON válido.', 2);
      }
      if (!payload || Array.isArray(payload) || typeof payload !== 'object')
        throw new CliError('Se requiere un objeto JSON.', 2);
      const protect = (value) => {
        if (typeof value === 'string') client.protect(value);
        else if (value && typeof value === 'object') Object.values(value).forEach(protect);
      };
      if (command === 'secrets') protect(payload);
    }

    let result;
    if (command === 'routes') result = apiRoutes;
    else if (command === 'vault') {
      if (action !== 'status') throw new CliError('Usa vault status.', 2);
      result = await client.vaultStatus();
    } else if (command === 'status') result = await client.state(destination);
    else if (command === 'watch' || (command === 'job' && v.wait)) {
      await client.watch(destination, {
        job: command === 'job' ? action : v.job,
        after: Number(v.after),
        terminalSession: v.session,
      });
      return 0;
    } else if (command === 'jobs' || command === 'job') {
      const snapshot = await client.state(destination);
      const jobs = [...(snapshot.history ?? [])];
      if (snapshot.job && !jobs.some((j) => j.id === snapshot.job.id)) jobs.push(snapshot.job);
      result = command === 'jobs' ? { jobs } : jobs.find((j) => j.id === action);
      if (!result)
        throw new CliError(
          'Trabajo no encontrado; puede haber caducado o reiniciado el launcher.',
          3,
        );
    } else if (command === 'profile') {
      if (action === 'apply') result = await client.applyProfile(destination, { renew: v.renew });
      else if (action === 'set') {
        if (!payload) throw new CliError('Proporciona el JSON del perfil con --input.', 2);
        result = await client.setProfile(destination, payload, { persist: !v['no-persist'] });
      } else throw new CliError('Usa profile apply o profile set.', 2);
    } else if (command === 'config') {
      if (
        !['load', 'preview', 'save', 'connection', 'secrets', 'probe-sftp', 'probe-mysql'].includes(
          action,
        )
      )
        throw new CliError('Operación de configuración inválida.', 2);
      if (['preview', 'save'].includes(action) && !payload)
        throw new CliError('Proporciona el JSON de la operación con --input.', 2);
      result = await client.configuration(destination, action, payload);
    } else if (command === 'runtime') {
      if (action === 'prepare') result = await client.prepareRuntime(destination);
      else if (action === 'activate' && destination === 'local')
        result = await client.activateRuntime();
      else throw new CliError('Usa runtime prepare o runtime activate --destination local.', 2);
    } else if (command === 'process') result = await client.select(destination, action);
    else if (command === 'plan')
      result = await client.plan(destination, action, { ...options, wait: Boolean(v.wait) });
    else if (command === 'skip')
      result = await client.request('POST', `/api/${client.runnable(destination)}/skip`, {
        step: action,
        ...options,
      });
    else if (command === 'run' || command === 'start' || command === 'stop') {
      const step = command === 'run' ? action : command;
      if (destination === 'aws' && command === 'run') {
        result = await client.runAwsStep(step, { ...options, wait: Boolean(v.wait) });
      } else {
        result = await client.launch(destination, step, {
          ...options,
          ...(v.force ? { force: 'true' } : {}),
        });
        if (typeof result.job !== 'string' || !result.job)
          throw new CliError(
            'Respuesta sin ID de trabajo. Consulta status/jobs antes de repetir la orden.',
            3,
          );
        client.event('accepted', { destination, step, job: result.job });
        if (v.wait) {
          await client.watch(destination, {
            job: result.job,
            cleanupRuntimeKeys: step === 'prune-runtime',
          });
          return 0;
        }
      }
    } else if (command === 'branch') {
      await client.connect();
      result = await client.request('POST', '/api/deployment/branch', {
        branch: action,
        context: client.context.context,
        ...options,
      });
    } else if (command === 'secrets') {
      if (!['list', 'set', 'generate', 'remove', 'rename'].includes(action))
        throw new CliError('Operación de secretos inválida.', 2);
      if (action === 'set' && (!payload || v.input !== '-' || typeof payload.value !== 'string'))
        throw new CliError('secrets set necesita --input - con {"value":"..."} por stdin.', 2);
      result = await client.secrets(action, {
        name,
        newName,
        value: payload?.value,
      });
    } else if (command === 'api') {
      const method = action,
        path = name;
      if (method === 'GET' && payload) throw new CliError('GET no admite cuerpo.', 2);
      if (method === 'POST' && !payload)
        throw new CliError('POST necesita --input con un objeto JSON.', 2);
      result = await client.request(method, path, payload);
    }
    client.event('result', result);
    return 0;
  } catch (cause) {
    const code = signal?.aborted ? 130 : cause instanceof CliError ? cause.exitCode : 1;
    const message = signal?.aborted
      ? 'Cliente detenido; las operaciones enviadas siguen en el launcher.'
      : cause instanceof CliError
        ? cause.message
        : 'No se pudo completar la operación. Revisa entrada, almacén y estado del launcher.';
    write({
      type: 'error',
      error: client?.safe({ message, ...cause.detail }) ?? { message },
      exitCode: code,
    });
    return code;
  } finally {
    client?.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    process.exitCode = await runCli(process.argv.slice(2), { signal: controller.signal });
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}
