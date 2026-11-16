const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const aad = encoder.encode('web-template-secret-envelope-v1');
const limit = 65536;
const envelopeLimit = 128 * 1024;
const namePattern = /^[a-zA-Z0-9_.-]+$/;
export const validSecretName = (name) =>
  typeof name === 'string' &&
  name.length > 0 &&
  name.length <= 256 &&
  namePattern.test(name) &&
  name !== '__proto__';
export function validateSecretValues(values) {
  if (!values || typeof values !== 'object' || Array.isArray(values))
    throw new Error('Se requiere un diccionario de nombres y valores.');
  if (Object.keys(values).length > 1000 || encoder.encode(JSON.stringify(values)).length > limit)
    throw new Error('El contenido supera el límite de 64 KiB o 1000 entradas.');
  for (const [name, value] of Object.entries(values)) {
    if (!validSecretName(name))
      throw new Error(
        'El nombre admite letras, números, punto, guion y guion bajo (hasta 256 caracteres); __proto__ está reservado.',
      );
    if (typeof value !== 'string' || !value.length)
      throw new Error('Cada entrada necesita un valor de texto no vacío.');
  }
  return Object.assign(Object.create(null), values);
}
const from64 = (text) => {
  if (
    typeof text !== 'string' ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)
  )
    throw new Error();
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
};
const to64 = (bytes) => {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};
function parseEnvelope(encoded) {
  if (typeof encoded !== 'string' || encoder.encode(encoded).length > envelopeLimit)
    throw new Error();
  const e = JSON.parse(encoded);
  const keys = ['version', 'algorithm', 'kdf', 'salt', 'iv', 'tag', 'ciphertext'];
  if (
    !e ||
    Object.keys(e).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(e, key)) ||
    e.version !== 1 ||
    e.algorithm !== 'aes-256-gcm' ||
    e.kdf !== 'scrypt'
  )
    throw new Error();
  const salt = from64(e.salt),
    iv = from64(e.iv),
    tag = from64(e.tag),
    ciphertext = from64(e.ciphertext);
  if (
    salt.length !== 16 ||
    iv.length !== 12 ||
    tag.length !== 16 ||
    ciphertext.length > limit ||
    !ciphertext.length
  )
    throw new Error();
  return { salt, iv, tag, ciphertext };
}
export class SecretVault {
  #key = null;
  #salt = null;
  #values = Object.create(null);
  #revision = 0;
  #saved = 0;
  #scrypt;
  constructor(scrypt) {
    this.#scrypt = scrypt;
  }
  get unlocked() {
    return Boolean(this.#key);
  }
  get dirty() {
    return this.unlocked && this.#revision !== this.#saved;
  }
  get revision() {
    return this.#revision;
  }
  #require() {
    if (!this.unlocked) throw new Error('Desbloquea el fichero primero.');
  }
  async #derive(password, salt) {
    const bytes = encoder.encode(password);
    if (bytes.length < 16 || bytes.length > 1024) {
      bytes.fill(0);
      throw new Error('La contraseña debe tener entre 16 y 1024 bytes UTF-8.');
    }
    let raw;
    try {
      // Match Node's default scrypt exactly. Do not normalize password bytes.
      raw = await this.#scrypt(bytes, salt, 16384, 8, 1, 32);
      return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    } finally {
      bytes.fill(0);
      raw?.fill(0);
    }
  }
  async unlock(encoded, password) {
    let plain;
    try {
      const e = parseEnvelope(encoded);
      const key = await this.#derive(password, e.salt);
      const combined = new Uint8Array(e.ciphertext.length + 16);
      combined.set(e.ciphertext);
      combined.set(e.tag, e.ciphertext.length);
      plain = new Uint8Array(
        await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: e.iv, additionalData: aad, tagLength: 128 },
          key,
          combined,
        ),
      );
      const values = validateSecretValues(JSON.parse(decoder.decode(plain)));
      this.lock();
      this.#key = key;
      this.#salt = e.salt;
      this.#values = values;
    } catch {
      throw new Error(
        'No se pudo abrir el fichero. Comprueba la contraseña y que sea un sobre cifrado compatible.',
      );
    } finally {
      plain?.fill(0);
    }
  }
  async create(password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await this.#derive(password, salt);
    this.lock();
    this.#key = key;
    this.#salt = salt;
    this.#revision++;
  }
  async rekey(password) {
    this.#require();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await this.#derive(password, salt);
    this.#key = key;
    this.#salt = salt;
    this.#revision++;
  }
  names(query = '') {
    this.#require();
    return Object.keys(this.#values)
      .sort()
      .filter((name) => name.toLowerCase().includes(query.toLowerCase()));
  }
  value(name) {
    this.#require();
    if (!Object.hasOwn(this.#values, name)) throw new Error('Entrada no encontrada.');
    return this.#values[name];
  }
  put(name, value, previous = null) {
    this.#require();
    if ((previous === null || previous !== name) && Object.hasOwn(this.#values, name))
      throw new Error('Ya existe una entrada con ese nombre.');
    if (previous !== null && !Object.hasOwn(this.#values, previous))
      throw new Error('Entrada no encontrada.');
    const next = Object.assign(Object.create(null), this.#values);
    if (previous !== null) delete next[previous];
    Object.defineProperty(next, name, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    this.#values = validateSecretValues(next);
    this.#revision++;
  }
  remove(name) {
    this.value(name);
    delete this.#values[name];
    this.#revision++;
  }
  async exportEncrypted() {
    this.#require();
    const revision = this.#revision;
    return { revision, encoded: await this.#encrypt(this.#values) };
  }
  async removeSaved(names, persist) {
    this.#require();
    if (this.dirty)
      throw new Error('Guarda los cambios del almacén unificado antes de limpiar claves.');
    const values = { ...this.#values };
    const removed = new Map();
    for (const name of names) {
      if (!Object.hasOwn(values, name)) continue;
      removed.set(name, values[name]);
      delete values[name];
    }
    if (!removed.size) return 0;
    const key = this.#key;
    const revision = this.#revision;
    await persist(await this.#encrypt(values));
    if (this.#key === key) {
      for (const [name, value] of removed)
        if (this.#values[name] === value) delete this.#values[name];
      if (this.#revision === revision) this.#saved = revision + 1;
      this.#revision++;
    }
    return removed.size;
  }
  async #encrypt(values) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const salt = this.#salt;
    const plain = encoder.encode(JSON.stringify(values));
    let encrypted;
    try {
      encrypted = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
          this.#key,
          plain,
        ),
      );
    } finally {
      plain.fill(0);
    }
    return (
      JSON.stringify(
        {
          version: 1,
          algorithm: 'aes-256-gcm',
          kdf: 'scrypt',
          salt: to64(salt),
          iv: to64(iv),
          tag: to64(encrypted.slice(-16)),
          ciphertext: to64(encrypted.slice(0, -16)),
        },
        null,
        2,
      ) + '\n'
    );
  }
  markSaved(revision) {
    this.#require();
    this.#saved = revision;
  }
  lock() {
    this.#key = null;
    this.#salt = null;
    this.#values = Object.create(null);
    this.#revision = 0;
    this.#saved = 0;
  }
}
