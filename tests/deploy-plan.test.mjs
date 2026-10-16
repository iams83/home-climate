import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlanRunner } from './plan-runner.mjs';

function fixture(ids) {
  const state = {
    key: 'dev/install/local',
    steps: ids.map((id) => ({ id, title: id, completed: false })),
    job: null,
  };
  const calls = [],
    selected = [];
  const options = {
    snapshot: () => state,
    refresh: async () => {},
    execute: async (step) => {
      assert.notEqual(state.job?.status, 'running');
      calls.push(step.id);
      state.job = { step: step.id, status: 'running' };
      return true;
    },
    pauseReason: () => undefined,
    select: (step) => selected.push(step.id),
    changed: () => {},
    sleep: async () => {
      state.job.status = 'passed';
      state.steps.find((step) => step.id === state.job.step).completed = true;
    },
  };
  return { state, calls, selected, options };
}
test('plan: espera cada resultado, omite completados y genera runtime mediante la misma operación', async () => {
  const f = fixture(['prepare', 'build', 'runtime']);
  f.state.steps[0].completed = true;
  const runner = createPlanRunner(f.options);
  const run = runner.start();
  await runner.start();
  await run;
  assert.deepEqual(f.calls, ['build', 'runtime']);
  assert.equal(runner.state().status, 'done');
});
test('plan: continuar tras Saltar paso no ejecuta la tarea omitida y conserva ese resultado', async () => {
  const f = fixture(['manual', 'build']);
  f.options.pauseReason = (step) => (step.id === 'manual' ? 'Confirmación requerida' : undefined);
  const runner = createPlanRunner(f.options);
  await runner.start();
  assert.equal(runner.state().status, 'waiting');
  f.state.steps[0].completed = { skipped: true };
  f.state.job = { step: 'manual', status: 'skipped' };
  await runner.resume();
  assert.deepEqual(f.calls, ['build']);
  assert.equal(runner.state().status, 'done');
  assert.match(runner.state().message, /1 paso omitido/);
});
test('plan: tareas manuales y subida esperan confirmación, después continúan automáticamente', async () => {
  const f = fixture(['hosting', 'upload', 'smoke']);
  f.options.pauseReason = (step) => (step.id !== 'smoke' ? 'Confirmación requerida' : undefined);
  const runner = createPlanRunner(f.options);
  await runner.start();
  assert.equal(runner.state().status, 'waiting');
  assert.deepEqual(f.calls, []);
  f.state.steps[0].completed = true;
  await runner.resume();
  assert.equal(runner.state().status, 'waiting');
  assert.deepEqual(f.calls, []);
  f.state.steps[1].completed = true;
  await runner.resume();
  assert.deepEqual(f.calls, ['smoke']);
  assert.equal(runner.state().status, 'done');
});
test('plan: primer fallo, pérdida de conexión o cambio de contexto impiden los pasos siguientes', async () => {
  for (const mode of ['failed', 'disconnect', 'context']) {
    const f = fixture(['build', 'runtime']);
    f.options.sleep = async () => {
      if (mode === 'failed')
        f.state.job = { step: 'build', status: 'failed', error: 'Build fallido' };
      if (mode === 'disconnect') f.state.error = 'Sin conexión';
      if (mode === 'context') f.state.key = 'main/install/local';
    };
    const runner = createPlanRunner(f.options);
    await runner.start();
    assert.equal(runner.state().status, 'failed');
    assert.deepEqual(f.calls, ['build']);
  }
});
test('plan: detener no interrumpe la operación activa ni inicia otra', async () => {
  const f = fixture(['build', 'runtime']);
  let runner;
  const execute = f.options.execute;
  f.options.execute = async (step) => {
    const accepted = await execute(step);
    runner.stop();
    return accepted;
  };
  runner = createPlanRunner(f.options);
  await runner.start();
  assert.deepEqual(f.calls, ['build']);
  assert.equal(f.state.job.status, 'running');
  assert.equal(runner.state().status, 'stopped');
});
test('plan: confirmación fallida o contexto distinto al reanudar conserva el bloqueo', async () => {
  for (const mode of ['failed', 'context']) {
    const f = fixture(['upload', 'smoke']);
    f.options.pauseReason = () => 'Confirmación';
    const runner = createPlanRunner(f.options);
    await runner.start();
    if (mode === 'failed')
      f.state.job = { step: 'upload', status: 'failed', error: 'Subida fallida' };
    else f.state.key = 'main/install/dinahosting';
    await runner.resume();
    assert.equal(runner.state().status, 'failed');
    assert.deepEqual(f.calls, []);
  }
});
test('plan: Local y Dinahosting no pueden iniciar secuencias simultáneas', async () => {
  const first = fixture(['build']),
    second = fixture(['build']);
  let release;
  first.options.refresh = () =>
    new Promise((done) => {
      release = done;
    });
  const a = createPlanRunner(first.options),
    b = createPlanRunner(second.options);
  const running = a.start();
  await b.start();
  assert.equal(b.state().status, 'failed');
  assert.deepEqual(second.calls, []);
  a.stop();
  release();
  await running;
  assert.equal(a.state().status, 'stopped');
});
