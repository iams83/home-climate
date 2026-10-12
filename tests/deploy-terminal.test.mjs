import test from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import {
  createTerminalJournal,
  terminalDimensions,
  runPtyCommand,
} from '../utils/deploy-assistant/terminal-runtime.mjs';
import { publicEnvironment } from '../utils/deploy-assistant/local-runtime.mjs';

test('terminal: preserva ANSI, CR, Unicode y limita el historial con secuencias de replay', () => {
  const journal = createTerminalJournal(100);
  journal.append('\x1b[38;2;123;45;67mrojo\x1b[0m\rpaso 2 🐈\n');
  const first = journal.snapshot();
  assert.equal(
    first.entries.map((entry) => entry.text).join(''),
    '\x1b[38;2;123;45;67mrojo\x1b[0m\rpaso 2 🐈\n',
  );
  for (let i = 0; i < 20; i++) journal.append('registro-' + i);
  const retained = journal.snapshot();
  assert.equal(retained.session, first.session);
  assert.ok(retained.entries[0].id > 1);
  assert.equal(retained.entries.at(-1).id, retained.sequence);
  assert.ok(retained.entries.reduce((n, e) => n + Buffer.byteLength(e.text), 0) <= 100);
  assert.notEqual(createTerminalJournal().snapshot().session, first.session);
});

test('terminal: resize solo admite dimensiones acotadas, sin parámetros de comandos', () => {
  assert.deepEqual(terminalDimensions('120', '24'), { cols: 120, rows: 24 });
  for (const pair of [
    ['0', '10'],
    ['301', '10'],
    ['100', '121'],
    ['100', '1'],
    ['20;cmd', '24'],
    [undefined, '20'],
    ['1e2', '24'],
  ])
    assert.equal(terminalDimensions(...pair), null);
});

const installed = await access(
  new URL('../utils/deploy-assistant/node_modules/node-pty/package.json', import.meta.url),
).then(
  () => true,
  () => false,
);
const options = {
  skip: installed
    ? false
    : 'Instala dependencias del asistente con npm ci --prefix utils/deploy-assistant',
  timeout: 15000,
};
test('terminal: PTY real emite colores, TTY, Unicode y código de salida', options, async () => {
  let output = '';
  await runPtyCommand(
    process.execPath,
    [
      '-e',
      "console.log('TTY='+process.stdout.isTTY); process.stdout.write('\x1b[31mROJO\x1b[0m\\r\\n'); console.error('ERROR 🐈'); process.exit(0);",
    ],
    {
      cwd: process.cwd(),
      env: publicEnvironment(),
      size: { cols: 100, rows: 20 },
      output: (text) => (output += text),
      started: () => {},
      timeout: 5000,
    },
  );
  assert.match(output, /TTY=.*true/);
  assert.match(output, /\x1b\[31m/);
  assert.match(output, /ROJO/);
  assert.match(output, /ERROR/);
  assert.match(output, /🐈/);
  await assert.rejects(
    runPtyCommand(process.execPath, ['-e', 'process.exit(7)'], {
      cwd: process.cwd(),
      env: publicEnvironment(),
      size: { cols: 100, rows: 20 },
      output: () => {},
      started: () => {},
      timeout: 5000,
    }),
    /exit:7/,
  );
});

test('terminal: timeout cierra el proceso propio de la pseudoterminal', options, async () => {
  let child;
  await assert.rejects(
    runPtyCommand(process.execPath, ['-e', "console.log('esperando'); setInterval(()=>{},1000)"], {
      cwd: process.cwd(),
      env: publicEnvironment(),
      size: { cols: 100, rows: 20 },
      output: () => {},
      started: (owned) => (child = owned),
      timeout: 500,
    }),
    /timeout/,
  );
  assert.notEqual(child.exitCode, null);
});
