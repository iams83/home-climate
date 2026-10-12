import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { SecretVault, validateSecretValues } from '../utils/deploy-assistant/vault-model.mjs';
import { encryptSecrets, decryptSecrets } from '../apps/backend/dist/secrets.js';

const password = 'fixture-password-á-e\u0301-16-bytes';
const nextPassword = 'fixture-replacement-password-16';
let scrypt;
try {
  scrypt = createRequire(new URL('../utils/deploy-assistant/vault-model.mjs', import.meta.url))(
    'scrypt-js',
  ).scrypt;
} catch {
  /* optional tool dependencies */
}
const options = {
  skip: scrypt
    ? false
    : 'Instala las dependencias del asistente para verificar la compatibilidad del gestor',
};
const fixture = {
  'demo.signingKey': 'fixture-HMAC-value',
  'google.clientSecret': 'fixture-OAuth-value',
  'sftp.password': 'fixture-SFTP-value',
};

test(
  'gestor: abre sobres de la CLI y exporta sobres que lee el backend, sin normalizar contraseñas',
  options,
  async () => {
    const vault = new SecretVault(scrypt);
    await vault.unlock(encryptSecrets(fixture, password), password);
    assert.equal(vault.unlocked, true);
    assert.equal(vault.dirty, false);
    assert.deepEqual(vault.names(), Object.keys(fixture).sort());
    assert.equal(vault.value('google.clientSecret'), fixture['google.clientSecret']);
    vault.put('local.path', 'C:\\fixture\\folder');
    const first = await vault.exportEncrypted(),
      second = await vault.exportEncrypted();
    assert.deepEqual(decryptSecrets(first.encoded, password), {
      ...fixture,
      'local.path': 'C:\\fixture\\folder',
    });
    assert.notEqual(JSON.parse(first.encoded).iv, JSON.parse(second.encoded).iv);
    assert.ok(!first.encoded.includes('fixture-HMAC-value'));
    vault.markSaved(first.revision);
    assert.equal(vault.dirty, false);
  },
);

test(
  'gestor: contraseña incorrecta, fichero manipulado y formatos desconocidos no revelan datos',
  options,
  async () => {
    const vault = new SecretVault(scrypt);
    const encoded = encryptSecrets(fixture, password);
    const changed = JSON.parse(encoded);
    changed.tag = Buffer.alloc(16).toString('base64');
    for (const [file, key] of [
      [encoded, nextPassword],
      [JSON.stringify(changed), password],
      ['{}', password],
      [JSON.stringify(fixture), password],
      [encoded.replace('aes-256-gcm', 'aes-128-cbc'), password],
    ]) {
      await assert.rejects(vault.unlock(file, key), (error) => {
        assert.match(error.message, /No se pudo abrir/);
        assert.ok(!error.message.includes('fixture-HMAC-value'));
        return true;
      });
      assert.equal(vault.unlocked, false);
    }
  },
);

test(
  'gestor: crear, editar, renombrar, filtrar y borrar; claves especiales sin contaminación de prototipo',
  options,
  async () => {
    const vault = new SecretVault(scrypt);
    await vault.create(password);
    assert.equal(vault.dirty, true);
    vault.put('servicio.old', '<script>fixture</script>\nsegunda línea');
    vault.put('servicio.new', 'fixture-renamed', 'servicio.old');
    assert.deepEqual(vault.names('NEW'), ['servicio.new']);
    assert.throws(() => vault.put('servicio.new', 'fixture-duplicate'), /Ya existe/);
    assert.throws(() => vault.put('nombre invalido', 'fixture-value'), /nombre/);
    assert.throws(() => vault.put('vacío', ''), /nombre/);
    assert.throws(() => vault.put('empty', ''), /no vacío/);
    assert.throws(() => vault.put('__proto__', 'fixture-proto'), /reservado/);
    vault.put('constructor', 'fixture-constructor');
    const result = decryptSecrets((await vault.exportEncrypted()).encoded, password);
    assert.equal(Object.hasOwn(result, '__proto__'), false);
    assert.equal(result.constructor, 'fixture-constructor');
    assert.equal({}.polluted, undefined);
    vault.remove('servicio.new');
    assert.throws(() => vault.value('servicio.new'), /no encontrada/);
  },
);

test(
  'gestor: cambiar contraseña, guardar revisión exacta y bloquear descarta acceso al texto',
  options,
  async () => {
    const vault = new SecretVault(scrypt);
    await vault.unlock(encryptSecrets(fixture, password), password);
    await vault.rekey(nextPassword);
    assert.equal(vault.dirty, true);
    const result = await vault.exportEncrypted();
    assert.throws(() => decryptSecrets(result.encoded, password), /No se pudo descifrar/);
    assert.deepEqual(decryptSecrets(result.encoded, nextPassword), fixture);
    vault.put('later.change', 'fixture-later');
    vault.markSaved(result.revision);
    assert.equal(vault.dirty, true);
    vault.lock();
    assert.equal(vault.unlocked, false);
    assert.equal(vault.dirty, false);
    assert.throws(() => vault.names(), /Desbloquea/);
    assert.throws(() => vault.value('demo.signingKey'), /Desbloquea/);
    await assert.rejects(vault.exportEncrypted(), /Desbloquea/);
  },
);

test(
  'gestor: límites de contenido y claves; rechaza arrays y valores que no sean texto',
  options,
  async () => {
    assert.throws(() => validateSecretValues([]), /diccionario/);
    assert.throws(() => validateSecretValues({ key: { nested: 'fixture' } }), /texto/);
    assert.throws(() => validateSecretValues({ key: 'x'.repeat(65536) }), /64 KiB/);
    assert.throws(() => validateSecretValues({ ['x'.repeat(257)]: 'fixture' }), /nombre/);
    const vault = new SecretVault(scrypt);
    await assert.rejects(vault.create('short'), /16 y 1024/);
    await assert.rejects(vault.create('x'.repeat(1025)), /16 y 1024/);
    await assert.rejects(vault.unlock('x'.repeat(131073), password), /No se pudo abrir/);
  },
);
