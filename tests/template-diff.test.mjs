import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compareTemplateDirectories,
  runTemplateDiff,
} from '../utils/template-diff/compare.mjs';

async function createFakeTemplate(baseDir, name) {
  const root = join(baseDir, name);
  await mkdir(join(root, 'apps/backend/src'), { recursive: true });
  await mkdir(join(root, 'packages/config/src'), { recursive: true });
  await mkdir(join(root, 'utils/deploy-assistant'), { recursive: true });
  await mkdir(join(root, 'config'), { recursive: true });
  await writeFile(join(root, 'package.json'), '{"name":"web-template-project"}\n');
  await writeFile(join(root, 'AGENTS.md'), '# Guia\n');
  await writeFile(join(root, 'apps/backend/src/server.ts'), 'export const ok = true;\n');
  await writeFile(join(root, 'packages/config/src/index.ts'), 'export const v = 1;\n');
  await writeFile(join(root, 'utils/deploy-assistant/server.mjs'), 'export const port = 4317;\n');
  await writeFile(join(root, 'config/base.yaml'), 'schemaVersion: 1\n');
  return root;
}

function captureStream() {
  let content = '';
  return {
    stream: {
      write(chunk) {
        content += String(chunk);
      },
    },
    read: () => content,
  };
}

test('template-diff: carpetas idénticas devuelven equal=true y excluyen product, dist, node_modules y secretos', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'template-diff-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const a = await createFakeTemplate(base, 'web-template');
  const b = await createFakeTemplate(base, 'fork');

  // Diferencias en ámbitos excluidos no deben aparecer.
  await writeFile(join(b, 'README.md'), '# Fork README\n');
  await writeFile(join(b, 'LICENSE'), 'Apache License 2.0\n');
  await mkdir(join(b, 'product/backend/src'), { recursive: true });
  await writeFile(join(b, 'product/backend/src/index.ts'), 'export const forkOnly = 1;\n');
  await mkdir(join(b, 'apps/backend/dist'), { recursive: true });
  await writeFile(join(b, 'apps/backend/dist/server.js'), '// compiled\n');
  await mkdir(join(b, 'utils/deploy-assistant/node_modules/pkg'), { recursive: true });
  await writeFile(join(b, 'utils/deploy-assistant/node_modules/pkg/index.js'), '// dep\n');
  await mkdir(join(b, '.local/local'), { recursive: true });
  await writeFile(join(b, '.local/local/secrets.enc.json'), '{"secret":"never"}\n');
  await writeFile(join(b, 'apps/backend/src/.env'), 'SECRET=1\n');
  await writeFile(join(b, 'apps/backend/src/local.enc.json'), '{}');
  // config/ excluida por defecto
  await writeFile(join(b, 'config/base.yaml'), 'schemaVersion: 1\nproject:\n  name: fork\n');
  // CRLF vs LF normalizado por defecto
  await writeFile(join(b, 'AGENTS.md'), '# Guia\r\n');

  const report = await compareTemplateDirectories(a, b);
  assert.equal(report.equal, true);
  assert.deepEqual(report.differences, []);

  // Con --strict-eol sí detecta CRLF vs LF
  const strict = await compareTemplateDirectories(a, b, { strictEol: true });
  assert.equal(strict.equal, false);
  assert.deepEqual(strict.differences, [{ area: 'root', path: 'AGENTS.md', status: 'modified' }]);

  // Con --include-config sí detecta config/
  const withConfig = await compareTemplateDirectories(a, b, { includeConfig: true });
  assert.equal(withConfig.equal, false);
  assert.deepEqual(withConfig.differences, [
    { area: 'config', path: 'config/base.yaml', status: 'modified' },
  ]);
});

test('template-diff: detecta ficheros modificados, solo en A y solo en B, y soporta --only, --json y --patch', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'template-diff-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const a = await createFakeTemplate(base, 'web-template');
  const b = await createFakeTemplate(base, 'fork');

  await writeFile(join(a, 'utils/deploy-assistant/only-a.mjs'), 'export const a = 1;\n');
  await writeFile(join(b, 'utils/deploy-assistant/only-b.mjs'), 'export const b = 2;\n');
  await writeFile(join(b, 'utils/deploy-assistant/server.mjs'), 'export const port = 4318;\n');
  await writeFile(join(b, 'apps/backend/src/server.ts'), 'export const ok = false;\n');

  const out = captureStream();
  const err = captureStream();
  const code = await runTemplateDiff([a, b, '--only', 'utils', '--json', '--patch'], {
    stdout: out.stream,
    stderr: err.stream,
  });
  assert.equal(code, 1);
  assert.equal(err.read(), '');
  const parsed = JSON.parse(out.read());
  assert.equal(parsed.equal, false);
  assert.deepEqual(
    parsed.differences.map(({ area, path, status }) => ({ area, path, status })),
    [
      { area: 'utils', path: 'utils/deploy-assistant/only-a.mjs', status: 'only_left' },
      { area: 'utils', path: 'utils/deploy-assistant/only-b.mjs', status: 'only_right' },
      { area: 'utils', path: 'utils/deploy-assistant/server.mjs', status: 'modified' },
    ],
  );
  const modified = parsed.differences.find((d) => d.status === 'modified');
  assert.match(modified.patch, /-export const port = 4317;/);
  assert.match(modified.patch, /\+export const port = 4318;/);
});

test('template-diff: ignora enlaces simbólicos y rechaza carpetas inválidas con código 2', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'template-diff-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const a = await createFakeTemplate(base, 'web-template');
  const b = await createFakeTemplate(base, 'fork');
  const outside = join(base, 'outside.txt');
  await writeFile(outside, 'private\n');
  try {
    await symlink(outside, join(b, 'apps/backend/src/link.ts'));
  } catch {
    // Windows sin privilegios de symlink: continúa probando validación de carpetas.
  }

  const report = await compareTemplateDirectories(a, b);
  assert.equal(report.equal, true);

  const notTemplate = join(base, 'empty-dir');
  await mkdir(notTemplate, { recursive: true });
  const out = captureStream();
  const err = captureStream();
  const code = await runTemplateDiff([a, notTemplate], {
    stdout: out.stream,
    stderr: err.stream,
  });
  assert.equal(code, 2);
  assert.match(err.read(), /no parece un proyecto basado en web-template/);
});
