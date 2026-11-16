export function obsoleteRuntimeKeyNames(snapshot) {
  const { job, process, runtimeCleanup, runtimeGeneration, selected, targets } = snapshot ?? {};
  if (
    process !== 'update' ||
    job?.step !== 'prune-runtime' ||
    !['passed', 'failed'].includes(job.status) ||
    !runtimeCleanup?.verified ||
    !job.id ||
    runtimeCleanup.job !== job.id ||
    !runtimeGeneration?.generation
  )
    return [];
  const environment = targets?.find((target) => target.id === selected)?.environment;
  if (!['dev', 'main'].includes(environment)) return [];
  return (runtimeCleanup.keyGenerations ?? [])
    .filter((name) => name !== runtimeGeneration.generation)
    .map((name) => `launcher.runtime.dinahosting.${environment}.${name}.password`);
}
