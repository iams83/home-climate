#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFile, lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { AssistantClient, CliError, apiRoutes } from './cli-client.mjs';

export const help = `Deploy Assistant CLI · JSON/NDJSON por stdout
  status | watch [--job ID] [--after N --session ID]
  jobs | job ID [--wait]
  profile apply [--renew]
  config load|preview|save [--input JSON|-]
  runtime prepare|activate
  process install|update|test|uninstall
  run PASO [--wait] [--confirmation confirmed|verified --review ID --plan ID]
  skip PASO [--confirmation confirmed --review ID]
  start [--force --wait] | stop [--wait]
  plan [install|update|test|uninstall]
  branch NOMBRE --confirmation confirmed
  secrets list|create|set NOMBRE|generate NOMBRE|remove NOMBRE|rename NOMBRE NUEVO|rekey
  api GET|POST /api/RUTA [--input JSON|-] | routes

Opciones: --url http://127.0.0.1:4317 --destination local|dinahosting|aws
  --password-stdin o --password-env NOMBRE (por defecto DEPLOY_ASSISTANT_PASSWORD)
  --token-stdin o --token-env NOMBRE (por defecto DEPLOY_ASSISTANT_TOKEN)
  Sin variable, solicita contraseña oculta si stdin es terminal. Nunca por argumento.
  secrets set/rekey reciben {"value":"..."}/{"password":"..."} solo por stdin.
  --poll-ms 500 --timeout-ms 1800000 --json
  Ctrl+C detiene el cliente/secuencia; no cancela la operación del launcher.
Salidas: 0 correcto, 1 fallo, 2 uso, 3 intervención/resultado sin confirmar, 130 interrupción.
AWS: configuración/Git; su proceso de publicación no está implementado en el launcher.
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

async function hiddenPassword(input, error, signal) {
  if (!input.isTTY || typeof input.setRawMode !== 'function')
    throw new CliError(
      'Proporciona la contraseña mediante --password-stdin o una variable privada.',
      2,
    );
  error.write('Contraseña del almacén (oculta): ');
  const wasRaw = input.isRaw;
  input.setRawMode(true);
  input.setEncoding('utf8');
  input.resume();
  return new Promise((done, reject) => {
    let value = '';
    const finish = (cause) => {
      input.off('data', receive);
      input.off('end', ended);
      signal?.removeEventListener('abort', abort);
      input.setRawMode(wasRaw);
      input.pause();
      error.write('\n');
      const result = value;
      value = '';
      if (cause) reject(cause);
      else done(result);
    };
    const abort = () => finish(new CliError('Interrumpido.', 130));
    const ended = () => finish(new CliError('Entrada privada cerrada.', 2));
    const receive = (chunk) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          finish();
          return;
        }
        if (char === '\u0003') {
          abort();
          return;
        }
        if (char === '\u007f' || char === '\b') value = Array.from(value).slice(0, -1).join('');
        else if (char >= ' ' && char !== '\u001b') value += char;
        if (Buffer.byteLength(value) > 1024) {
          finish(new CliError('Contraseña demasiado larga.', 2));
          return;
        }
      }
    };
    input.on('data', receive);
    input.once('end', ended);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}

export async function runCli(
  args,
  {
    input = process.stdin,
    output = process.stdout,
    error = process.stderr,
    env = process.env,
    fetch,
    sleep,
    signal,
  } = {},
) {
  let client, privatePassword, privateToken;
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
          'password-stdin': { type: 'boolean' },
          'password-env': { type: 'string' },
          'token-stdin': { type: 'boolean' },
          'token-env': { type: 'string' },
          input: { type: 'string' },
          wait: { type: 'boolean' },
          force: { type: 'boolean' },
          renew: { type: 'boolean' },
          confirmation: { type: 'string' },
          review: { type: 'string' },
          plan: { type: 'string' },
          job: { type: 'string' },
          after: { type: 'string', default: '0' },
          session: { type: 'string' },
          'poll-ms': { type: 'string', default: '500' },
          'timeout-ms': { type: 'string', default: '1800000' },
        },
      });
    } catch {
      throw new CliError(
        'Argumentos inválidos. Usa --help; no pases contraseñas por argumento.',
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
    if (v['password-stdin'] && (v['password-env'] || v.input === '-'))
      throw new CliError('--password-stdin no se combina con --password-env ni --input -.', 2);
    const passwordEnv = v['password-env'] ?? 'DEPLOY_ASSISTANT_PASSWORD';
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(passwordEnv))
      throw new CliError('Nombre de variable inválido.', 2);
    privatePassword = v['password-stdin'] ? undefined : env[passwordEnv];
    delete env[passwordEnv];
    const tokenEnv = v['token-env'] ?? 'DEPLOY_ASSISTANT_TOKEN';
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tokenEnv))
      throw new CliError('Nombre de variable inválido.', 2);
    privateToken = v['token-stdin'] ? undefined : env[tokenEnv];
    delete env[tokenEnv];
    const usingToken = Boolean(v['token-stdin'] || v['token-env'] || privateToken !== undefined);
    if (
      usingToken &&
      (v['password-stdin'] ||
        v['password-env'] ||
        privatePassword !== undefined ||
        (v['token-stdin'] && (v['token-env'] || v.input === '-')))
    )
      throw new CliError(
        'Elige un único canal privado: token o contraseña; stdin no se comparte con --input -.',
        2,
      );
    const privateValues = new Set([privatePassword, privateToken].filter(Boolean));
    const token = usingToken
      ? async () => {
          if (privateToken === undefined && v['token-stdin'])
            privateToken = (await readInput(input, 12002)).replace(/\r?\n$/, '');
          if (!privateToken)
            throw new CliError('Falta el token en el canal privado seleccionado.', 2);
          return privateToken;
        }
      : undefined;
    const password = async () => {
      if (privatePassword !== undefined) return privatePassword;
      if (v['password-stdin'])
        privatePassword = (await readInput(input, 1026)).replace(/\r?\n$/, '');
      else privatePassword = await hiddenPassword(input, error, signal);
      privateValues.add(privatePassword);
      return privatePassword;
    };
    client = new AssistantClient({
      url: v.url ?? env.DEPLOY_ASSISTANT_URL ?? 'http://127.0.0.1:4317',
      password,
      token,
      fetch,
      sleep,
      signal,
      pollMs: Number(v['poll-ms']),
      timeoutMs: Number(v['timeout-ms']),
      emit: write,
    });
    for (const secret of privateValues) client.protect(secret);
    const destination = client.destination(v.destination);
    if (v.confirmation !== undefined && !['confirmed', 'verified'].includes(v.confirmation))
      throw new CliError('Confirmación inválida.', 2);
    if (!Number.isSafeInteger(Number(v.after)) || Number(v.after) < 0)
      throw new CliError('Cursor inválido.', 2);
    if (Number(v.after) > 0 && !v.session)
      throw new CliError('Reanuda el journal con --after y --session juntos.', 2);
    const options = Object.fromEntries(
      ['confirmation', 'review', 'plan'].filter((k) => v[k] !== undefined).map((k) => [k, v[k]]),
    );
    // Prevent silently ignored authorization flags and accidental commands.
    if (Object.keys(options).length && !['run', 'skip', 'branch'].includes(command))
      throw new CliError(
        'Las confirmaciones se aplican a un paso concreto con run/skip/branch.',
        2,
      );
    if (v.force && command !== 'start') throw new CliError('--force solo pertenece a start.', 2);
    if (v.renew && !(command === 'profile' && action === 'apply'))
      throw new CliError('--renew solo pertenece a profile apply.', 2);
    let payload;
    if (v.input !== undefined) {
      if (!['api', 'config', 'secrets'].includes(command))
        throw new CliError('--input no pertenece a este comando.', 2);
      if (v.input === '-') {
        if (input.isTTY) throw new CliError('Canaliza el JSON privado por stdin.', 2);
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
      // Secret operations receive sensitive input; public configuration remains readable.
      if (command === 'secrets') protect(payload);
    }
    let result;
    if (command === 'routes') result = apiRoutes;
    else if (command === 'status') result = await client.state(destination);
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
      if (action !== 'apply') throw new CliError('Usa profile apply.', 2);
      result = await client.applyProfile(destination, { renew: v.renew });
    } else if (command === 'config') {
      if (!['load', 'preview', 'save'].includes(action))
        throw new CliError('Operación de configuración inválida.', 2);
      if (action !== 'load' && !payload)
        throw new CliError('Proporciona el JSON de la operación con --input.', 2);
      result = await client.configuration(destination, action, payload);
    } else if (command === 'runtime') {
      if (action === 'prepare') result = await client.prepareRuntime(destination);
      else if (action === 'activate' && destination === 'local')
        result = await client.activateRuntime(await client.state('local'));
      else throw new CliError('Usa runtime prepare o runtime activate --destination local.', 2);
    } else if (command === 'process') result = await client.select(destination, action);
    else if (command === 'plan') result = await client.plan(destination, action);
    else if (command === 'skip')
      result = await client.request('POST', `/api/${client.runnable(destination)}/skip`, {
        step: action,
        ...options,
      });
    else if (command === 'run' || command === 'start' || command === 'stop') {
      const step = command === 'run' ? action : command;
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
    } else if (command === 'branch') {
      await client.connect();
      result = await client.request('POST', '/api/deployment/branch', {
        branch: action,
        context: client.context.context,
        ...options,
      });
    } else if (command === 'secrets') {
      if (!['list', 'create', 'set', 'generate', 'remove', 'rename', 'rekey'].includes(action))
        throw new CliError('Operación de secretos inválida.', 2);
      if (['set', 'rekey'].includes(action) && (!payload || v.input !== '-'))
        throw new CliError('Esta operación necesita --input - con JSON privado.', 2);
      await client.unlock(action === 'create');
      if (action === 'list') result = { names: client.vault.names() };
      else {
        if (action === 'set' || action === 'generate') {
          const value = action === 'generate' ? randomBytes(32).toString('hex') : payload.value;
          client.protect(value);
          client.vault.put(name, value, client.vault.names().includes(name) ? name : null);
        } else if (action === 'remove') client.vault.remove(name);
        else if (action === 'rename') client.vault.put(newName, client.value(name), name);
        else if (action === 'rekey') await client.vault.rekey(client.protect(payload.password));
        await client.saveVault();
        result = { saved: true, ...(name ? { name: newName ?? name } : {}) };
      }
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
    privatePassword = undefined;
    privateToken = undefined;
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
