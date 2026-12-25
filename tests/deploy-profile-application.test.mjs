import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

test('destinos: Local ocupado no bloquea Dinahosting main; reintentos conservan destinos ya aplicados', async () => {
  const source = await readFile(
    new URL('../utils/deploy-assistant/deployment.ts', import.meta.url),
    'utf8',
  );
  const ui = {};
  const calls = [];
  let sourceChanged;
  let missing = false;
  let unlocked = true;
  let connectionConfigured = true;
  let changed = 0;
  let localBlocked = true;
  const context = {
    environment: 'main',
    branch: 'main',
    context: 'fixture-main',
    csrf: 'fixture',
    configurationVersion: 8,
    vault: { exists: true, unlocked: true, dirty: false, expiresAt: null, count: 1 },
  };
  runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      exports: ui,
      URL,
      require: () => ({
        onSourceChanged: (callback) => {
          sourceChanged = callback;
        },
        unifiedSource: () => ({
          unlocked: () => unlocked,
          names: () => [],
          sync: async () => {},
          open: async () => sourceChanged(),
        }),
      }),
      document: { querySelector: () => null, addEventListener: () => {} },
      setInterval: () => {},
      fetch: async (url, options = {}) => {
        const body = options.body && JSON.parse(options.body);
        calls.push({ url, body });
        if (url.endsWith('/state'))
          return {
            ok: true,
            json: async () => ({ ...context, vault: { ...context.vault, unlocked } }),
          };
        if (url.endsWith('/profile/apply')) {
          if (localBlocked && body.destination === 'local')
            return {
              ok: false,
              status: 409,
              json: async () => ({ error: 'Local está encendido' }),
            };
          if (body.destination === 'dinahosting' && missing)
            return {
              ok: false,
              status: 409,
              json: async () => ({
                error:
                  'Faltan en Secretos estas entradas del acceso SFTP: «dinahosting.main.sftp.user».',
                code: 'MISSING_SECRETS',
              }),
            };
          return {
            ok: true,
            json: async () => ({
              ok: true,
              configured: body.destination !== 'dinahosting' || connectionConfigured,
            }),
          };
        }
        return { ok: true, json: async () => ({ ok: true }) };
      },
    },
  );
  ui.setupDeployment({
    redraw: () => {},
    changed: () => {
      changed++;
    },
    canSwitch: () => true,
    escape: (v) => v,
  });
  await new Promise((done) => setImmediate(done));
  await ui.refreshDeployment();
  const profiles = (destination) =>
    calls.filter(
      (call) => call.url.endsWith('/profile/apply') && call.body.destination === destination,
    );
  assert.equal(ui.deploymentError('local'), 'Local está encendido');
  assert.equal(ui.deploymentError('dinahosting'), '');
  assert.equal(profiles('dinahosting').length, 1);
  assert.equal(profiles('aws').length, 1);
  await ui.refreshDeployment();
  assert.equal(
    profiles('dinahosting').length,
    1,
    'Reintentar Local no borra el progreso de Dinahosting',
  );
  assert.equal(profiles('aws').length, 1);
  missing = true;
  await assert.rejects(ui.reapplyDeployment('dinahosting'), /dinahosting\.main\.sftp\.user/);
  assert.match(ui.deploymentError('dinahosting'), /dinahosting\.main\.sftp\.user/);
  missing = false;
  await ui.reapplyDeployment('dinahosting');
  assert.equal(ui.deploymentError('dinahosting'), '');
  const count = profiles('dinahosting').length;
  localBlocked = false;
  await ui.refreshDeployment();
  assert.equal(ui.deploymentError('local'), '');
  assert.equal(profiles('dinahosting').length, count);
  context.csrf = 'fixture-restarted-launcher';
  assert.equal(await ui.refreshDeployment(), false, 'Reiniciar el launcher no cambia la rama');
  assert.equal(
    profiles('dinahosting').length,
    count + 1,
    'Una sesión nueva del launcher recupera SFTP sin cambiar el YAML',
  );
  await ui.refreshDeployment();
  assert.equal(profiles('dinahosting').length, count + 1, 'Los sondeos no reinician el progreso');
  unlocked = false;
  sourceChanged();
  await ui.refreshDeployment();
  await assert.rejects(ui.reapplyDeployment('dinahosting'), /Desbloquea el almacén unificado/);
  assert.equal(
    profiles('dinahosting').length,
    count + 1,
    'Bloquear el almacén no envía un perfil vacío ni borra el destino durante el plan',
  );
  unlocked = true;
  sourceChanged();
  await new Promise((done) => setImmediate(done));
  await ui.refreshDeployment();
  assert.equal(profiles('dinahosting').length, count + 2);
  const beforeRenewal = changed;
  const profilesBeforeRenewal = profiles('dinahosting').length;
  await ui.renewDeploymentAccess();
  assert.equal(profiles('dinahosting').at(-1).body.renew, 'true');
  assert.equal(
    changed,
    beforeRenewal,
    'Renovar no invalida las vistas ni la configuración preparada',
  );
  missing = true;
  await assert.rejects(ui.renewDeploymentAccess(), /dinahosting\.main\.sftp\.user/);
  assert.match(ui.deploymentError('dinahosting'), /dinahosting\.main\.sftp\.user/);
  assert.equal(
    profiles('dinahosting').length,
    profilesBeforeRenewal + 2,
    'Una renovación incompleta no borra el acceso de sesión',
  );
  missing = false;
  connectionConfigured = false;
  await assert.rejects(ui.reapplyDeployment('dinahosting'), /infrastructure\.provider: sftp_copy/);
  assert.match(ui.deploymentError('dinahosting'), /infrastructure\.sftp\.url/);
});
