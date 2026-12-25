import { unifiedSource } from './secret-source.js';
import { deploymentContext, reapplyDeployment } from './deployment.js';

export async function prepareRuntime(destination: string) {
  const context = deploymentContext();
  if (context?.configurationVersion !== 8)
    throw new Error('Reinicia el launcher y recarga la web para generar el runtime.');
  const source = unifiedSource();
  if (!context || !source.unlocked())
    throw new Error('Desbloquea el almacén unificado antes de generar el runtime.');
  if (source.dirty()) throw new Error('Guarda el almacén unificado antes de generar el runtime.');
  const request = async () => {
    const response = await fetch('/api/configuration/runtime-prepare', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': context.csrf },
      body: JSON.stringify({ destination, context: context.context }),
    });
    const result = await response.json();
    if (!response.ok) {
      throw Object.assign(
        new Error(
          `Preparar el runtime (HTTP ${response.status}): ${result.error || 'No se pudo completar la solicitud.'}`,
        ),
        { code: result.code },
      );
    }
    return result;
  };
  const staged = await request().catch(async (cause) => {
    if (destination !== 'dinahosting' || cause.code !== 'SFTP_ACCESS_NOT_APPLIED') throw cause;
    await reapplyDeployment('dinahosting');
    return request();
  });
  await source.sync();
  return {
    passwordName: staged.passwordName,
    runtimeFile: staged.runtimeFile,
    keyEnv: staged.keyEnv,
    count: staged.count,
  };
}

export async function activateLocalRuntime(
  generation: { generation: string; keyReady: boolean; passwordName: string } | null | undefined,
) {
  const context = deploymentContext();
  if (!context || !unifiedSource().unlocked())
    throw new Error('Desbloquea el almacén unificado para abrir esta generación del runtime.');
  if (!generation) throw new Error('Genera primero los ficheros del runtime local.');
  const response = await fetch('/api/configuration/runtime-activate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': context.csrf },
    body: JSON.stringify({
      destination: 'local',
      context: context.context,
      reference: generation.generation,
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'No se pudo abrir la generación del runtime.');
}
