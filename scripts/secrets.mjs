import { readFile, mkdir, writeFile, rename, lstat } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { encryptSecrets, decryptSecrets } from '../apps/backend/dist/secrets.js';
const [mode, pathArg] = process.argv.slice(2);
if (!['create', 'update', 'rekey'].includes(mode) || !pathArg) {
  console.error(
    'Uso: npm run secrets -- create|update|rekey <ruta-privada>; JSON por stdin, clave en WEB_TEMPLATE_SECRETS_KEY; rekey utiliza WEB_TEMPLATE_NEW_SECRETS_KEY.',
  );
  process.exit(1);
}
try {
  const path = resolve(pathArg),
    directory = dirname(path),
    key = process.env.WEB_TEMPLATE_SECRETS_KEY;
  if (!key) throw new Error();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if ((await lstat(directory)).isSymbolicLink()) throw new Error();
  if (mode === 'create') {
    const chunks = [];
    for await (const chunk of process.stdin) {
      chunks.push(chunk);
      if (chunks.reduce((n, c) => n + c.length, 0) > 65536) throw new Error();
    }
    await writeFile(path, encryptSecrets(JSON.parse(Buffer.concat(chunks).toString('utf8')), key), {
      flag: 'wx',
      mode: 0o600,
    });
  } else {
    if ((await lstat(path)).isSymbolicLink()) throw new Error();
    let values = decryptSecrets(await readFile(path, 'utf8'), key);
    if (mode === 'update') {
      const chunks = [];
      for await (const chunk of process.stdin) chunks.push(chunk);
      values = { ...values, ...JSON.parse(Buffer.concat(chunks).toString('utf8')) };
    }
    const nextKey = mode === 'rekey' ? process.env.WEB_TEMPLATE_NEW_SECRETS_KEY : key;
    if (!nextKey) throw new Error();
    const temp = resolve(directory, `.${randomUUID()}.tmp`);
    await writeFile(temp, encryptSecrets(values, nextKey), { flag: 'wx', mode: 0o600 });
    await rename(temp, path);
  }
  console.log('Sobre de secretos actualizado.');
} catch {
  console.error('No se pudo actualizar el sobre. Comprueba ruta privada, permisos, JSON y claves.');
  process.exitCode = 1;
}
