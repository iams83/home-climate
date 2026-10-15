import { SecretVault } from './vault-model.mjs';
import { unifiedSource, unifiedSecret } from './secret-source.js';
import { deploymentContext, reapplyDeployment } from './deployment.js';
const exportsByContext = new Map<
  string,
  { passwordName: string; runtimeFile: string; keyEnv: string; count: number }
>();
export function preparedRuntime(destination: string) {
  return exportsByContext.get(destination + '.' + deploymentContext()?.context);
}
export function invalidatePreparedRuntime() {
  exportsByContext.clear();
}
export async function prepareRuntime(destination: string) {
  const context = deploymentContext();
  if (context?.configurationVersion !== 7)
    throw new Error('Reinicia el launcher y recarga la web para generar el runtime local.');
  const source = unifiedSource();
  if (!context || !source.unlocked())
    throw new Error('Desbloquea el almacén unificado antes de generar el runtime.');
  if (source.unlocked() && source.dirty())
    throw new Error('Guarda el almacén unificado antes de generar el runtime.');
  const request = async (operation: string, data: Record<string, string> = {}) => {
    const response = await fetch('/api/configuration/' + operation, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': context.csrf },
      body: JSON.stringify({ destination, context: context.context, ...data }),
    });
    const result = await response.json();
    if (!response.ok) {
      const phase =
        operation === 'runtime-template'
          ? 'Preparar la configuración del runtime'
          : 'Preparar el sobre cifrado del runtime';
      throw Object.assign(
        new Error(
          `${phase} (HTTP ${response.status}): ${result.error || 'No se pudo completar la solicitud.'}`,
        ),
        { code: result.code },
      );
    }
    return result;
  };
  const template = await request('runtime-template').catch(async (cause) => {
    if (destination !== 'dinahosting' || cause.code !== 'SFTP_ACCESS_NOT_APPLIED') throw cause;
    await reapplyDeployment('dinahosting');
    return request('runtime-template');
  });
  const values = new Map<string, string>();
  const missing: string[] = [];
  for (const name of template.names) {
    try {
      const value = unifiedSecret(name);
      if (typeof value !== 'string' || !value.length) throw new Error();
      values.set(name, value);
    } catch {
      missing.push(name);
    }
  }
  if (missing.length)
    throw new Error(
      `No se puede generar el runtime. Faltan secretos o no tienen valor: ${missing.join(', ')}. Añádelos y guarda el almacén unificado.`,
    );
  const password = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  const subset = new SecretVault((...args) => window.scrypt.scrypt(...args));
  const passwordName = `launcher.runtime.${destination}.${template.environment}.${template.generation}.password`;
  try {
    await subset.create(password);
    for (const [name, value] of values) subset.put(name, value);
    const exported = await subset.exportEncrypted();
    source.put(passwordName, password);
    await source.save();
    if (deploymentContext()?.context !== context.context)
      throw new Error('El contexto cambió durante la generación. Repite el proceso.');
    const staged = await request('runtime-stage', {
      reference: template.generation,
      encoded: exported.encoded,
      ...(destination === 'local' ? { password } : {}),
    });
    const result = {
      passwordName,
      runtimeFile: staged.runtimeFile,
      keyEnv: staged.keyEnv,
      count: staged.count,
    };
    exportsByContext.set(destination + '.' + context.context, result);
    return result;
  } finally {
    subset.lock();
  }
}
export async function activateLocalRuntime(
  generation: { generation: string; keyReady: boolean; passwordName: string } | null | undefined,
) {
  const context = deploymentContext();
  if (!context || !unifiedSource().unlocked())
    throw new Error('Desbloquea el almacén unificado para abrir esta generación del runtime.');
  if (!generation) throw new Error('Genera primero los ficheros del runtime local.');
  const response = await fetch('/api/configuration/runtime-key', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': context.csrf },
    body: JSON.stringify({
      destination: 'local',
      context: context.context,
      reference: generation.generation,
      password: unifiedSecret(generation.passwordName),
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'No se pudo abrir la generación del runtime.');
}
