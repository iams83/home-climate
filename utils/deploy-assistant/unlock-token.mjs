// Shared by the browser and CLI. The complete token never goes to the launcher.
export const maxUnlockTokenAge = 7 * 24 * 60 * 60 * 1000;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const rsa = { name: 'RSA-OAEP', hash: 'SHA-256' };
const to64 = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
const from64 = (value) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error();
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
    c.charCodeAt(0),
  );
  if (to64(bytes) !== value) throw new Error();
  return bytes;
};
export const tokenExpiry = (time) =>
  new Date(time).toISOString().replace(/[-:]/g, '').replace('.000', '');
export function parseUnlockToken(token, now = Date.now()) {
  try {
    if (typeof token !== 'string' || token.length > 12000) throw new Error();
    const [version, publicKey, expiresAt, wrappedKey, nonce, ciphertext, ...extra] =
      token.split('.');
    if (version !== 'da1' || extra.length || !/^\d{8}T\d{6}Z$/.test(expiresAt)) throw new Error();
    const iso = expiresAt.replace(
      /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/,
      '$1-$2-$3T$4:$5:$6Z',
    );
    const expires = Date.parse(iso);
    if (!Number.isFinite(expires) || tokenExpiry(expires) !== expiresAt || expires <= now)
      throw new Error();
    if (
      from64(publicKey).length !== 422 ||
      from64(wrappedKey).length !== 384 ||
      from64(nonce).length !== 12
    )
      throw new Error();
    const size = from64(ciphertext).length;
    if (size < 17 || size > 7200) throw new Error();
    return {
      publicKey,
      expiresAt,
      wrappedKey,
      nonce,
      ciphertext,
      header: `${version}.${publicKey}.${expiresAt}`,
    };
  } catch {
    throw new Error('Token inválido o caducado. Crea otro desde el almacén de la web.');
  }
}
export async function sealUnlockToken(publicKey, expiresAt, password, binding) {
  const recipient = await crypto.subtle.importKey('spki', from64(publicKey), rsa, false, [
    'encrypt',
  ]);
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key));
  const plain = encoder.encode(JSON.stringify({ password, binding }));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const header = `da1.${publicKey}.${expiresAt}`;
  try {
    const wrapped = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, recipient, raw);
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: encoder.encode(header) },
      key,
      plain,
    );
    const token = `${header}.${to64(wrapped)}.${to64(nonce)}.${to64(ciphertext)}`;
    parseUnlockToken(token);
    return token;
  } finally {
    raw.fill(0);
    plain.fill(0);
  }
}
export async function openUnlockToken(token, privateKey, binding) {
  let raw, plain;
  try {
    const parsed = parseUnlockToken(token);
    const recipient = await crypto.subtle.importKey('pkcs8', from64(privateKey), rsa, false, [
      'decrypt',
    ]);
    raw = new Uint8Array(
      await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, recipient, from64(parsed.wrappedKey)),
    );
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
    plain = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: from64(parsed.nonce),
          additionalData: encoder.encode(parsed.header),
        },
        key,
        from64(parsed.ciphertext),
      ),
    );
    const payload = JSON.parse(decoder.decode(plain));
    if (
      payload.binding !== binding ||
      typeof payload.password !== 'string' ||
      encoder.encode(payload.password).length < 16 ||
      encoder.encode(payload.password).length > 1024
    )
      throw new Error();
    return payload.password;
  } catch {
    throw new Error('No se pudo abrir el token. Crea otro desde el almacén de la web.');
  } finally {
    raw?.fill(0);
    plain?.fill(0);
  }
}
