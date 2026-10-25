import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSftpUri } from '../utils/deploy-assistant/sftp-uri.mjs';
import { validateProfile } from '../utils/deploy-assistant/deployment-runtime.mjs';

test('URI SFTP: decodifica credenciales/ruta sin alterar la contraseña y admite puerto e IPv6', () => {
  assert.deepEqual(
    parseSftpUri('sftp://us%40er:%20p%3A%2F%40%23%25%20@host.example.invalid:2222/app/dev%20files'),
    {
      host: 'host.example.invalid',
      port: '2222',
      remoteDir: '/app/dev files',
      username: 'us@er',
      password: ' p:/@#% ',
    },
  );
  assert.deepEqual(parseSftpUri('sftp://u:p@[::1]/app/dev/'), {
    host: '::1',
    port: '22',
    remoteDir: '/app/dev',
    username: 'u',
    password: 'p',
  });
});
test('URI SFTP: rechaza protocolo, credenciales incompletas, traversal y parámetros sin revelar la URI', () => {
  for (const uri of [
    'https://u:fictional-password@host/app',
    'sftp://host/app',
    'sftp://u@host/app',
    'sftp://u:p@host/',
    'sftp://u:p@host/app/../other',
    'sftp://u:p@host/app/%2e%2e/other',
    'sftp://u:p@host/app/%2F../other',
    'sftp://u:p@host/app//dev',
    'sftp://u:p@host/app//',
    'sftp://u:p@host/app?fingerprint=anything',
    'sftp://u:p@host/app#other',
    'sftp://u:p@host:0/app',
    'sftp://u:p@host:65536/app',
    'sftp://u:p@host/app%00',
    'sftp://u:p@host/app\\dev',
    'sftp://u:p@host/app dev',
    'sftp://u:p@host/app%20',
    'sftp://u:%ZZ@host/app',
  ]) {
    assert.throws(
      () => parseSftpUri(uri),
      (error) => error.message.includes('URI SFTP inválida') && !error.message.includes(uri),
    );
    assert.throws(() => validateProfile({ destination: 'dinahosting', 'sftp.uri': uri }), {
      status: 400,
    });
  }
});
