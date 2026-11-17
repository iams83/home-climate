export type PlanStep = { id: string; title: string; completed: unknown };
let activeRunner: object | undefined;
export const isPlanRunning = () => activeRunner !== undefined;
type Snapshot = {
  key: string;
  steps: PlanStep[];
  job?: { step: string; status: string; error?: string | null } | null;
  error?: string;
};
export function createPlanRunner(options: {
  snapshot: () => Snapshot | undefined;
  refresh: () => Promise<void>;
  execute: (step: PlanStep) => Promise<boolean | { pause: string }>;
  pauseReason: (step: PlanStep) => string | undefined;
  select: (step: PlanStep) => void;
  changed: () => void;
  sleep?: () => Promise<void>;
}) {
  const owner = {};
  let status: 'idle' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped' = 'idle';
  let message = '',
    key = '',
    stopped = false;
  const sleep = options.sleep || (() => new Promise<void>((done) => setTimeout(done, 500)));
  const snapshot = () => {
    const state = options.snapshot();
    if (!state || state.error) throw new Error(state?.error || 'No se puede consultar el plan.');
    if (state.key !== key)
      throw new Error('Cambió el destino, la rama o el plan. Ejecuta el plan de nuevo.');
    return state;
  };
  async function run(resume = false) {
    if (status === 'running' || (resume && status !== 'waiting')) return;
    if (activeRunner && activeRunner !== owner) {
      status = 'failed';
      message = 'Ya hay otro plan en ejecución. Espera a que termine o detén su secuencia.';
      options.changed();
      return;
    }
    activeRunner = owner;
    if (!resume) key = options.snapshot()?.key || '';
    status = 'running';
    stopped = false;
    message = 'Ejecutando plan…';
    options.changed();
    try {
      while (!stopped) {
        await options.refresh();
        if (stopped) break;
        let state = snapshot();
        while (state.job?.status === 'running' && !stopped) {
          await sleep();
          await options.refresh();
          if (stopped) break;
          state = snapshot();
        }
        if (resume && state.job?.status === 'failed')
          throw new Error(
            state.job.error || 'Ha fallado la intervención necesaria para continuar.',
          );
        if (stopped) break;
        const step = state.steps.find((step) => !step.completed);
        if (!step) {
          status = 'done';
          const skipped = state.steps.filter(
            (step) =>
              step.completed &&
              typeof step.completed === 'object' &&
              'skipped' in step.completed &&
              step.completed.skipped,
          ).length;
          message = skipped
            ? `Plan finalizado con ${skipped} ${skipped === 1 ? 'paso omitido' : 'pasos omitidos'}.`
            : 'Plan completado.';
          break;
        }
        options.select(step);
        const reason = options.pauseReason(step);
        if (reason) {
          status = 'waiting';
          message = reason;
          break;
        }
        message = `Ejecutando: ${step.title}`;
        options.changed();
        const execution = await options.execute(step);
        if (stopped) break;
        if (typeof execution === 'object') {
          status = 'waiting';
          message = execution.pause;
          break;
        }
        if (!execution)
          throw new Error(options.snapshot()?.error || `No se pudo ejecutar: ${step.title}`);
        while (!stopped) {
          state = snapshot();
          if (state.job?.step === step.id && state.job.status === 'failed')
            throw new Error(state.job.error || `Ha fallado: ${step.title}`);
          if (state.steps.find((s) => s.id === step.id)?.completed) break;
          if (state.job?.step !== step.id || state.job.status !== 'running')
            throw new Error(`No se pudo confirmar el resultado: ${step.title}`);
          await sleep();
          await options.refresh();
        }
      }
      if (stopped) {
        status = 'stopped';
        message = 'Secuencia detenida. La operación en curso puede terminar.';
      }
    } catch (cause) {
      status = 'failed';
      message = cause instanceof Error ? cause.message : 'El plan ha fallado.';
    } finally {
      if (activeRunner === owner) activeRunner = undefined;
      options.changed();
    }
  }
  return {
    state: () => ({
      status,
      message,
      running: status === 'running',
      stopping: status === 'running' && stopped,
    }),
    start: () => run(),
    resume: () => run(true),
    stop: () => {
      stopped = true;
      message = 'Deteniendo secuencia tras la operación actual…';
      options.changed();
    },
    reset: () => {
      if (status !== 'running') {
        status = 'idle';
        message = '';
        options.changed();
      }
    },
  };
}
