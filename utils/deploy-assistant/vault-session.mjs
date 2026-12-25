import { randomBytes, scrypt as deriveKey, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { basename } from 'node:path';
import { SecretVault } from './vault-model.mjs';
import { secretFileReference } from './local-secrets.mjs';
import { LocalError } from './local-runtime.mjs';

const scrypt = promisify(deriveKey);
export const DEFAULT_VAULT_TTL_MS = 4 * 60 * 60 * 1000;
export const VAULT_COOKIE_NAME = 'da_vault_ui';

const newVault = () =>
  new SecretVault(
    async (password, salt, N, r, p, length) =>
      new Uint8Array(await scrypt(password, salt, length, { N, r, p })),
  );

const equals = (a, b) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function parseCookie(header, name) {
  if (typeof header !== 'string' || !header) return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return undefined;
}

export const vaultCookieHeader = (sessionId) =>
  `${VAULT_COOKIE_NAME}=${sessionId}; HttpOnly; SameSite=Strict; Path=/api/`;

export const clearVaultCookieHeader = () =>
  `${VAULT_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/api/; Max-Age=0`;

function lockedError() {
  return Object.assign(
    new LocalError(
      'El almacén unificado está bloqueado o ha caducado. Desbloquéalo desde http://127.0.0.1:4317 y vuelve a intentarlo.',
      409,
    ),
    { code: 'VAULT_LOCKED' },
  );
}

function dirtyError() {
  return Object.assign(
    new LocalError('Guarda los cambios pendientes del almacén unificado antes de continuar.', 409),
    { code: 'VAULT_DIRTY' },
  );
}

function webSessionError() {
  return Object.assign(
    new LocalError(
      'Esta operación solo está disponible desde la sesión web donde se desbloqueó el almacén.',
      403,
    ),
    { code: 'WEB_SESSION_REQUIRED' },
  );
}

export function createVaultSession({ store, ttlMs = DEFAULT_VAULT_TTL_MS, now = Date.now }) {
  const vault = newVault();
  let backing;
  let unlockedAt = null;
  let expiresAt = null;
  let webSessionId = null;
  let savedSnapshot = null;
  let timer;
  let closed = false;
  let pending = Promise.resolve();

  const serial = (fn) => {
    const result = pending.then(async () => {
      if (closed) throw lockedError();
      return fn();
    });
    pending = result.catch(() => {});
    return result;
  };

  function clearSession() {
    clearTimeout(timer);
    timer = undefined;
    vault.lock();
    unlockedAt = null;
    expiresAt = null;
    webSessionId = null;
    savedSnapshot = null;
  }

  function checkExpiry() {
    if (vault.unlocked && expiresAt !== null && now() >= expiresAt) clearSession();
  }

  function scheduleExpiry() {
    clearTimeout(timer);
    timer = undefined;
    if (!vault.unlocked || expiresAt === null) return;
    const remaining = Math.max(1, Math.min(2147483647, expiresAt - now()));
    timer = setTimeout(() => {
      checkExpiry();
    }, remaining);
    timer.unref();
  }

  function captureSnapshot() {
    const entries = Object.create(null);
    for (const name of vault.names()) entries[name] = vault.value(name);
    savedSnapshot = entries;
  }

  function restoreSnapshot() {
    if (!vault.unlocked || !savedSnapshot) return;
    for (const name of vault.names()) vault.remove(name);
    for (const [name, value] of Object.entries(savedSnapshot)) vault.put(name, value, null);
    vault.markSaved(vault.revision);
  }

  async function loadBacking() {
    const file = await store.load();
    backing = {
      path: file.path,
      exists: file.exists,
      version: file.version,
      reference: secretFileReference(file.path),
    };
    return file;
  }

  async function persistEncoded(encoded) {
    if (!backing) await loadBacking();
    const saved = await store.save({
      encoded,
      version: backing.version,
      reference: backing.reference,
    });
    backing = {
      ...backing,
      exists: true,
      version: saved.version,
      reference: saved.reference ?? backing.reference,
    };
    return saved;
  }

  async function persistCurrent() {
    const exported = await vault.exportEncrypted();
    await persistEncoded(exported.encoded);
    vault.markSaved(exported.revision);
    captureSnapshot();
  }

  function isWebAuthorized(request) {
    checkExpiry();
    if (!vault.unlocked || !webSessionId || !request) return false;
    const cookie = parseCookie(request.headers?.cookie, VAULT_COOKIE_NAME);
    return Boolean(cookie && equals(cookie, webSessionId));
  }

  function requireUnlocked() {
    checkExpiry();
    if (!vault.unlocked) throw lockedError();
  }

  function requireSaved() {
    requireUnlocked();
    if (vault.dirty) throw dirtyError();
  }

  function requireWeb(request) {
    requireUnlocked();
    if (!isWebAuthorized(request)) throw webSessionError();
  }

  function buildStatus(webAuthorized = false) {
    checkExpiry();
    const unlocked = vault.unlocked;
    const names = unlocked ? vault.names() : [];
    return {
      exists: Boolean(backing?.exists),
      path: backing?.path || '',
      reference: backing?.reference || '',
      version: backing?.version || 'missing',
      unlocked,
      dirty: unlocked && vault.dirty,
      unlockedAt: unlocked && unlockedAt !== null ? new Date(unlockedAt).toISOString() : null,
      expiresAt: unlocked && expiresAt !== null ? new Date(expiresAt).toISOString() : null,
      ttlMs,
      count: names.length,
      names,
      webAuthorized: unlocked && webAuthorized,
    };
  }

  function quickState() {
    checkExpiry();
    const unlocked = vault.unlocked;
    return {
      exists: backing ? backing.exists : undefined,
      unlocked,
      dirty: unlocked && vault.dirty,
      unlockedAt: unlocked && unlockedAt !== null ? new Date(unlockedAt).toISOString() : null,
      expiresAt: unlocked && expiresAt !== null ? new Date(expiresAt).toISOString() : null,
      count: unlocked ? vault.names().length : 0,
    };
  }

  function resolveValue(value) {
    requireUnlocked();
    const missing = new Set();
    let resolved = 0;
    const walk = (item) => {
      if (typeof item === 'string') {
        return item.replace(/\$\{secret\.([a-zA-Z0-9_.-]+)\}/g, (match, name) => {
          if (vault.names().includes(name)) {
            resolved++;
            return vault.value(name);
          }
          missing.add(name);
          return match;
        });
      }
      if (Array.isArray(item)) return item.map(walk);
      if (item && typeof item === 'object') {
        return Object.fromEntries(Object.entries(item).map(([k, v]) => [k, walk(v)]));
      }
      return item;
    };
    const next = walk(value);
    return {
      value: next,
      resolved,
      missing: [...missing].sort(),
    };
  }

  return {
    quickState,
    isWebAuthorized,
    requireUnlocked,
    requireSaved,
    requireWeb,
    status: (request) =>
      serial(async () => {
        checkExpiry();
        if (!vault.unlocked || !backing) await loadBacking();
        return buildStatus(isWebAuthorized(request));
      }),
    unlock: (password) =>
      serial(async () => {
        if (typeof password !== 'string' || !password.length)
          throw new LocalError('Introduce la contraseña del almacén.', 400);
        const file = await loadBacking();
        if (!file.exists)
          throw new LocalError(
            'El almacén unificado aún no existe. Créalo primero desde Secretos.',
            409,
          );
        try {
          await vault.unlock(file.encoded, password);
        } catch (cause) {
          throw new LocalError(
            cause instanceof Error ? cause.message : 'Contraseña incorrecta.',
            403,
          );
        }
        unlockedAt = now();
        expiresAt = unlockedAt + ttlMs;
        webSessionId = randomBytes(32).toString('base64url');
        captureSnapshot();
        scheduleExpiry();
        return { state: buildStatus(true), webSessionId };
      }),
    create: (password) =>
      serial(async () => {
        if (typeof password !== 'string' || !password.length)
          throw new LocalError('Introduce la contraseña del almacén.', 400);
        const file = await loadBacking();
        if (file.exists)
          throw new LocalError(
            'El almacén unificado ya existe. Desbloquéalo con su contraseña o bórralo manualmente antes de crear uno nuevo.',
            409,
          );
        try {
          await vault.create(password);
        } catch (cause) {
          throw new LocalError(
            cause instanceof Error ? cause.message : 'Contraseña inválida.',
            400,
          );
        }
        try {
          await persistCurrent();
        } catch (cause) {
          clearSession();
          throw cause;
        }
        unlockedAt = now();
        expiresAt = unlockedAt + ttlMs;
        webSessionId = randomBytes(32).toString('base64url');
        scheduleExpiry();
        return { state: buildStatus(true), webSessionId };
      }),
    lock: () =>
      serial(async () => {
        clearSession();
        await loadBacking();
        return buildStatus(false);
      }),
    reload: () =>
      serial(async () => {
        clearSession();
        await loadBacking();
        return buildStatus(false);
      }),
    reveal: (request, name) =>
      serial(async () => {
        requireWeb(request);
        if (typeof name !== 'string' || !name)
          throw new LocalError('Nombre de secreto inválido.', 400);
        try {
          return { name, value: vault.value(name) };
        } catch {
          throw new LocalError('Entrada no encontrada.', 404);
        }
      }),
    exportEncrypted: (request) =>
      serial(async () => {
        requireWeb(request);
        const exported = await vault.exportEncrypted();
        return {
          encoded: exported.encoded,
          filename: backing?.path ? basename(backing.path) : 'secrets.enc.json',
        };
      }),
    rekey: (request, password, persist = false) =>
      serial(async () => {
        requireWeb(request);
        if (typeof password !== 'string' || !password.length)
          throw new LocalError('Introduce la nueva contraseña.', 400);
        try {
          await vault.rekey(password);
        } catch (cause) {
          throw new LocalError(
            cause instanceof Error ? cause.message : 'Contraseña inválida.',
            400,
          );
        }
        if (persist) await persistCurrent();
        return buildStatus(true);
      }),
    save: (request) =>
      serial(async () => {
        requireWeb(request);
        await persistCurrent();
        return buildStatus(true);
      }),
    discard: (request) =>
      serial(async () => {
        requireWeb(request);
        restoreSnapshot();
        return buildStatus(true);
      }),
    mutate: (request, body) =>
      serial(async () => {
        const web = isWebAuthorized(request);
        requireUnlocked();
        const { action } = body;
        if (!['put', 'generate', 'remove', 'rename'].includes(action))
          throw new LocalError('Operación de secretos inválida.', 400);
        // Agents/CLI must not interleave with unsaved web drafts and always persist atomically.
        if (!web && vault.dirty) throw dirtyError();
        const shouldPersist = !web || body.persist === 'true';
        const rollback = () => {
          if (!web) restoreSnapshot();
        };
        try {
          if (action === 'put') {
            if (typeof body.name !== 'string' || typeof body.value !== 'string')
              throw new LocalError('Se requieren nombre y valor del secreto.', 400);
            const previous =
              body.previous !== undefined
                ? body.previous || null
                : body.overwrite === 'true' && vault.names().includes(body.name)
                  ? body.name
                  : null;
            vault.put(body.name, body.value, previous);
          } else if (action === 'generate') {
            if (typeof body.name !== 'string' || !body.name)
              throw new LocalError('Se requiere el nombre del secreto.', 400);
            const value = randomBytes(32).toString('hex');
            const previous = vault.names().includes(body.name) ? body.name : null;
            vault.put(body.name, value, previous);
          } else if (action === 'remove') {
            const names = Array.isArray(body.names)
              ? body.names
              : typeof body.name === 'string' && body.name
                ? [body.name]
                : [];
            if (!names.length || names.some((n) => typeof n !== 'string' || !n))
              throw new LocalError('Indica al menos una entrada a eliminar.', 400);
            const stored = new Set(vault.names());
            if (names.some((n) => !stored.has(n)))
              throw new LocalError('Entrada no encontrada.', 404);
            for (const name of names) vault.remove(name);
          } else if (action === 'rename') {
            if (typeof body.name !== 'string' || typeof body.newName !== 'string')
              throw new LocalError('Indica el nombre actual y el nuevo nombre.', 400);
            const existing = vault.value(body.name);
            vault.put(body.newName, existing, body.name);
          }
        } catch (cause) {
          rollback();
          if (cause instanceof LocalError) throw cause;
          throw new LocalError(
            cause instanceof Error ? cause.message : 'No se pudo actualizar el almacén.',
            400,
          );
        }
        if (shouldPersist) {
          try {
            await persistCurrent();
          } catch (cause) {
            rollback();
            throw cause;
          }
        }
        return {
          saved: shouldPersist,
          state: buildStatus(web),
          ...(body.newName ? { name: body.newName } : body.name ? { name: body.name } : {}),
        };
      }),
    // Internal server-only methods (never exposed to CLI responses)
    getNames: () => {
      requireUnlocked();
      return vault.names();
    },
    hasValue: (name) => {
      requireUnlocked();
      return vault.names().includes(name);
    },
    getValue: (name) => {
      requireUnlocked();
      try {
        return vault.value(name);
      } catch {
        throw new LocalError(`Falta la entrada «${name}» en el almacén unificado.`, 409);
      }
    },
    getPrefixed: (prefix) => {
      requireUnlocked();
      const result = Object.create(null);
      for (const name of vault.names())
        if (name.startsWith(prefix)) result[name.slice(prefix.length)] = vault.value(name);
      return result;
    },
    resolveValue,
    putAndSave: (entries) =>
      serial(async () => {
        requireSaved();
        try {
          for (const [name, value] of Object.entries(entries)) {
            if (value === null || value === undefined || value === '') {
              if (vault.names().includes(name)) vault.remove(name);
            } else {
              const previous = vault.names().includes(name) ? name : null;
              vault.put(name, value, previous);
            }
          }
          await persistCurrent();
        } catch (cause) {
          restoreSnapshot();
          if (cause instanceof LocalError) throw cause;
          throw new LocalError(
            cause instanceof Error ? cause.message : 'No se pudo guardar el almacén unificado.',
            400,
          );
        }
        return buildStatus(false);
      }),
    removeSaved: (names) =>
      serial(async () => {
        if (!vault.unlocked || vault.dirty) return 0;
        const removed = await vault.removeSaved(names, persistEncoded);
        if (removed) captureSnapshot();
        return removed;
      }),
    close: async () => {
      closed = true;
      await pending;
      clearSession();
    },
  };
}
