import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const replacement = process.argv[2];
if (!replacement || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(replacement) || replacement.length > 32)
  throw new Error('Indica un nombre Unix de hasta 32 caracteres.');
const root = resolve(import.meta.dirname, '..');
const files = execFileSync(
  'git',
  ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  { cwd: root },
)
  .toString()
  .split('\0')
  .filter(Boolean);
const marker = ['web', 'template', 'project'].join('-');
let count = 0;
for (const file of new Set(files)) {
  if (file === 'scripts/fork-name.mjs') continue;
  const path = resolve(root, file),
    bytes = await readFile(path);
  if (bytes.includes(0)) continue;
  const text = bytes.toString('utf8');
  if (text.includes(marker)) {
    await writeFile(path, text.replaceAll(marker, replacement));
    count++;
  }
}
console.log(
  `Personalizados ${count} archivos. Revisa git diff y ejecuta npm install para renovar enlaces workspaces.`,
);
