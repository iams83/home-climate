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
          unlocked: () => true,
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
        const failed = localBlocked && url.endsWith('/profile') && body?.destination === 'local';
        return {
          ok: !failed,
          json: async () =>
            failed
              ? { error: 'Local está encendido' }
              : url.endsWith('/state')
                ? context
                : url.endsWith('/connection')
                  ? {
                      connection: {
                        environment: 'main',
                        destination: 'dinahosting',
                        provider: 'sftp_copy',
                        url: 'sftp://fixture-user@example.invalid/app-main',
                        password: 'fixture-password',
                        fingerprint: 'fixture-fingerprint',
                      },
                    }
                  : {},
        };
      },
    },
  );
  ui.setupDeployment({
    redraw: () => {},
    changed: () => {},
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
});
