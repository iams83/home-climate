import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { migrateSftpProfile, legacySftpFields } from '../utils/deploy-assistant/sftp-uri.mjs';

test('destinos: Local ocupado no bloquea Dinahosting main; reintentos conservan destinos ya aplicados', async () => {
  const source = await readFile(
    new URL('../utils/deploy-assistant/deployment.ts', import.meta.url),
    'utf8',
  );
  const ui = {},
    calls = [];
  let sourceChanged,
    missing = false,
    unlocked = true,
    lockOnConnection = false,
    connectionConfigured = true,
    changed = 0,
    localBlocked = true;
  const context = { environment: 'main', branch: 'main', context: 'fixture-main', csrf: 'fixture' };
  runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      exports: ui,
      URL,
      require: () => ({
        migrateSftpProfile,
        legacySftpFields,
        onSourceChanged: (callback) => {
          sourceChanged = callback;
        },
        unifiedSource: () => ({
          unlocked: () => unlocked,
          names: () => [],
          open: async () => sourceChanged(),
        }),
        resolvePreviewSecrets: (connection) => ({
          value: connection,
          errors: missing ? ['Secreto no disponible: dinahosting.main.sftp.user'] : [],
        }),
      }),
      document: { querySelector: () => null, addEventListener: () => {} },
      setInterval: () => {},
      fetch: async (url, options = {}) => {
        const body = options.body && JSON.parse(options.body);
        calls.push({ url, body });
        if (url.endsWith('/connection') && lockOnConnection) {
          lockOnConnection = false;
          unlocked = false;
          missing = true;
        }
        const failed = localBlocked && url.endsWith('/profile') && body?.destination === 'local';
        return {
          ok: !failed,
          json: async () =>
            failed
              ? { error: 'Local está encendido' }
              : url.endsWith('/state')
                ? { ...context }
                : url.endsWith('/connection')
                  ? {
                      connection: connectionConfigured
                        ? {
                            environment: 'main',
                            destination: 'dinahosting',
                            provider: 'sftp_copy',
                            url: 'sftp://fixture-user@example.invalid/app-main',
                            password: 'fixture-password',
                            fingerprint: 'fixture-fingerprint',
                          }
                        : null,
                    }
                  : {
                      configured: body?.destination !== 'dinahosting' || Boolean(body['sftp.uri']),
                    },
        };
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
    calls.filter((call) => call.url.endsWith('/profile') && call.body.destination === destination);
  assert.equal(ui.deploymentError('local'), 'Local está encendido');
  assert.equal(ui.deploymentError('dinahosting'), '');
  assert.equal(profiles('dinahosting').length, 1);
  assert.match(profiles('dinahosting')[0].body['sftp.uri'], /app-main/);
  assert.equal(profiles('aws').length, 1);
  await ui.refreshDeployment();
  assert.equal(
    profiles('dinahosting').length,
    1,
    'Reintentar Local no borra el progreso de Dinahosting',
  );
  assert.equal(profiles('aws').length, 1);
  missing = true;
  await assert.rejects(ui.reapplyDeployment('dinahosting'), /dinahosting.main.sftp.user/);
  assert.equal(
    profiles('dinahosting').at(-1).body['sftp.uri'],
    undefined,
    'Un acceso incompleto no reutiliza credenciales anteriores',
  );
  assert.match(ui.deploymentError('dinahosting'), /dinahosting.main.sftp.user/);
  assert.doesNotMatch(ui.deploymentError('dinahosting'), /fixture-password/);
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
    'Una sesión nueva del launcher recupera SFTP sin cambiar el YAML ni desbloquear de nuevo',
  );
  assert.match(profiles('dinahosting').at(-1).body['sftp.uri'], /app-main/);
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
  await ui.refreshDeployment();
  assert.equal(profiles('dinahosting').length, count + 2);
  lockOnConnection = true;
  await assert.rejects(ui.reapplyDeployment('dinahosting'), /almacén se ha bloqueado/);
  assert.equal(
    profiles('dinahosting').length,
    count + 2,
    'Un bloqueo durante la consulta no envía un perfil incompleto',
  );
  unlocked = true;
  missing = false;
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
  await assert.rejects(ui.renewDeploymentAccess(), /dinahosting.main.sftp.user/);
  assert.match(ui.deploymentError('dinahosting'), /dinahosting.main.sftp.user/);
  assert.equal(
    profiles('dinahosting').length,
    profilesBeforeRenewal + 1,
    'Una renovación incompleta no borra el acceso de sesión',
  );
  missing = false;
  connectionConfigured = false;
  await assert.rejects(ui.reapplyDeployment('dinahosting'), /deployment.provider: sftp_copy/);
  assert.match(ui.deploymentError('dinahosting'), /deployment.url/);
});
