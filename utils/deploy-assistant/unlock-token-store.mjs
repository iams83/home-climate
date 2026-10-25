import { generateKeyPair, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { mkdir, lstat, readdir, unlink, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve } from 'node:path';
import { LocalError, publicEnvironment } from './local-runtime.mjs';
import { secretFileReference } from './local-secrets.mjs';
import { maxUnlockTokenAge, tokenExpiry } from './unlock-token.mjs';

const generate = promisify(generateKeyPair);
const execute = promisify(execFile);
const idFor = (key) => createHash('sha256').update(key).digest('hex');
const invalid = () =>
  new LocalError(
    'Token no disponible, revocado o caducado. Crea otro desde el almacén de la web.',
    403,
  );
const storageError = (phase, error) =>
  new LocalError(
    'No se pudo gestionar el registro privado del token.' +
      (phase ? ` Falló la ${phase}.` : '') +
      (/^(EACCES|EPERM|ENOENT|ENOTDIR|EEXIST|EISDIR|ELOOP|WINDOWS_[0-9A-F]{8})$/.test(error?.code)
        ? ` Código: ${error.code}.`
        : '') +
      ' Revisa sus permisos y vuelve a intentarlo.',
    500,
  );

// Only temporary decryption keys are stored here, never tokens or vault passwords.
export function createUnlockTokenStore({ root, store, now = Date.now }) {
  const directory = resolve(root, '.local/local/cli-tokens');
  const records = new Map();
  let ready,
    pending = Promise.resolve(),
    timer,
    closed = false;
  const pathFor = (id) => resolve(directory, `${id}.json`);
  async function initialize() {
    let phase = 'preparación del directorio privado';
    try {
      for (const path of [resolve(root, '.local'), resolve(root, '.local/local'), directory]) {
        await mkdir(path, { mode: 0o700 }).catch((e) => {
          if (e.code !== 'EEXIST') throw e;
        });
        const info = await lstat(path);
        if (!info.isDirectory() || info.isSymbolicLink())
          throw new Error('Directorio privado inválido.');
      }
      phase = 'protección de permisos' + (process.platform === 'win32' ? ' en Windows' : '');
      if (process.platform === 'win32') {
        const literal = directory.replaceAll("'", "''");
        // Owners can replace the DACL without WRITE_OWNER. Setting the same
        // owner again would need that extra right and can fail on inherited ACLs.
        const script = [
          "$ErrorActionPreference='Stop'; try {",
          '$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User;',
          `$owner=[System.IO.Directory]::GetAccessControl('${literal}').GetOwner([System.Security.Principal.SecurityIdentifier]);`,
          '$acl=[System.Security.AccessControl.DirectorySecurity]::new();',
          '$acl.SetAccessRuleProtection($true,$false);',
          'if ($owner.Value -ne $sid.Value) { $acl.SetOwner($sid) };',
          "$rule=[System.Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow');",
          '$acl.AddAccessRule($rule);',
          `[System.IO.Directory]::SetAccessControl('${literal}', $acl)`,
          "} catch { [Console]::Error.WriteLine('TOKEN_ACL_HRESULT:'+$_.Exception.GetBaseException().HResult.ToString('X8')); exit 1 }",
        ].join(' ');
        await execute(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-EncodedCommand',
            Buffer.from(script, 'utf16le').toString('base64'),
          ],
          { windowsHide: true, env: publicEnvironment(), timeout: 10000 },
        ).catch((error) => {
          const code = /^TOKEN_ACL_HRESULT:([0-9A-F]{8})\r?$/m.exec(error.stderr || '')?.[1];
          // Never forward PowerShell output, which can contain private paths.
          if (code) throw storageError(phase, { code: `WINDOWS_${code}` });
          throw error;
        });
      } else {
        const handle = await open(directory, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
        try {
          await handle.chmod(0o700);
        } finally {
          await handle.close();
        }
      }
      // A new launcher instance never adopts credentials left by another run.
      phase = 'limpieza de registros de una sesión anterior';
      for (const name of await readdir(directory))
        if (/^[a-f0-9]{64}\.json$/.test(name)) await unlink(resolve(directory, name));
    } catch (error) {
      if (error instanceof LocalError) throw error;
      throw storageError(phase, error);
    }
    timer = setInterval(() => {
      void serial(cleanExpired).catch(() => {});
    }, 1000);
    timer.unref();
  }
  const serial = (fn) => {
    const result = pending.then(async () => {
      if (closed) throw invalid();
      await (ready ??= initialize().catch((error) => {
        // A failed attempt grants no access. Retry the full initialization on
        // the next request, after the user has resolved the underlying problem.
        ready = undefined;
        throw error;
      }));
      return fn();
    });
    pending = result.catch(() => {});
    return result.catch((error) => {
      if (error instanceof LocalError) throw error;
      throw storageError();
    });
  };
  async function remove(id) {
    // Delete metadata only after unlink succeeds, so failed cleanups are retried.
    await unlink(pathFor(id)).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
    records.delete(id);
  }
  async function cleanExpired() {
    await removeAll(
      [...records]
        .filter(([, record]) => record.expires <= now() || record.revoked)
        .map(([id]) => id),
    );
  }
  async function removeAll(ids) {
    const results = await Promise.allSettled(ids.map(remove));
    if (results.some((result) => result.status === 'rejected')) throw storageError();
  }
  async function master() {
    const file = await store.load();
    if (!file.exists)
      throw new LocalError('Crea y guarda el almacén antes de crear un token.', 409);
    return { file, reference: secretFileReference(file.path), salt: JSON.parse(file.encoded).salt };
  }
  const bindingFor = ({ reference, salt }) => idFor(`${reference}:${salt}`);
  return {
    start: async () => {
      const info = await lstat(directory).catch((e) => {
        if (e.code !== 'ENOENT') throw e;
      });
      if (info) await serial(async () => {});
    },
    create: (body) =>
      serial(async () => {
        await cleanExpired();
        const expires = Date.parse(body.expiresAt);
        if (
          typeof body.expiresAt !== 'string' ||
          !Number.isFinite(expires) ||
          new Date(expires).toISOString() !== body.expiresAt ||
          expires <= now() ||
          expires > now() + maxUnlockTokenAge ||
          expires % 1000
        )
          throw new LocalError(
            'Elige una fecha futura de hasta siete días, con precisión de segundos.',
            400,
          );
        if (records.size >= 8)
          throw new LocalError('Revoca un token antes de crear otro (máximo ocho).', 409);
        const current = await master();
        if (body.reference !== current.reference || body.version !== current.file.version)
          throw new LocalError('El almacén ha cambiado. Recárgalo antes de crear el token.', 409);
        const { publicKey, privateKey } = await generate('rsa', {
          modulusLength: 3072,
          publicKeyEncoding: { type: 'spki', format: 'der' },
          privateKeyEncoding: { type: 'pkcs8', format: 'der' },
        });
        try {
          const publicValue = publicKey.toString('base64url'),
            id = idFor(publicValue);
          const record = {
            id,
            publicKey: publicValue,
            expires,
            expiresAt: tokenExpiry(expires),
            binding: bindingFor(current),
          };
          const writer = await open(pathFor(id), 'wx', 0o600);
          // A partial write must remain tracked for cleanup, never usable for unlock.
          records.set(id, { ...record, revoked: true });
          try {
            await writer.writeFile(
              JSON.stringify({ ...record, privateKey: privateKey.toString('base64url') }),
            );
          } finally {
            await writer.close();
          }
          records.set(id, record);
          return record;
        } finally {
          privateKey.fill(0);
        }
      }),
    list: () =>
      serial(async () => {
        await cleanExpired();
        const binding = bindingFor(await master());
        for (const [id, record] of records) if (record.binding !== binding) await remove(id);
        return {
          tokens: [...records.values()].map(({ id, expires }) => ({
            id,
            expiresAt: new Date(expires).toISOString(),
          })),
        };
      }),
    key: (body) =>
      serial(async () => {
        await cleanExpired();
        if (typeof body.publicKey !== 'string' || body.publicKey.length > 600) throw invalid();
        const id = idFor(body.publicKey),
          record = records.get(id);
        if (
          !record ||
          record.revoked ||
          record.expiresAt !== body.expiresAt ||
          record.binding !== bindingFor(await master())
        )
          throw invalid();
        const info = await lstat(pathFor(id));
        if (!info.isFile() || info.isSymbolicLink() || info.size > 8192) throw invalid();
        const reader = await open(pathFor(id), constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
        let bytes;
        try {
          bytes = await reader.readFile();
          const saved = JSON.parse(bytes.toString('utf8'));
          if (
            saved.id !== id ||
            saved.publicKey !== body.publicKey ||
            saved.expires !== record.expires ||
            saved.binding !== record.binding ||
            record.expires <= now()
          )
            throw invalid();
          return { privateKey: saved.privateKey, binding: record.binding };
        } finally {
          bytes?.fill(0);
          await reader.close();
        }
      }),
    revoke: (id) =>
      serial(async () => {
        if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))
          throw new LocalError('Identificador de token inválido.', 400);
        const record = records.get(id);
        if (record) {
          record.revoked = true;
          await remove(id);
        }
        return { revoked: true };
      }),
    close: async () => {
      closed = true;
      await pending;
      clearInterval(timer);
      for (const record of records.values()) record.revoked = true;
      await removeAll([...records.keys()]);
    },
  };
}
