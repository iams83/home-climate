import { randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Bounded raw stream, including ANSI and carriage returns. No HTML conversion.
export function createTerminalJournal(limit = 512 * 1024) {
  const session = randomUUID();
  let entries = [],
    bytes = 0,
    sequence = 0;
  return {
    append(text) {
      // Bound individual entries without cutting strings received by xterm mid-surrogate.
      const characters = Array.from(String(text));
      const chunkSize = Math.min(16384, Math.max(1, Math.floor(limit / 4)));
      for (let offset = 0; offset < characters.length; offset += chunkSize) {
        const value = characters.slice(offset, offset + chunkSize).join('');
        entries.push({ id: ++sequence, text: value });
        bytes += Buffer.byteLength(value);
      }
      while (bytes > limit && entries.length > 1) bytes -= Buffer.byteLength(entries.shift().text);
    },
    snapshot() {
      return { session, sequence, entries: [...entries] };
    },
  };
}

export function terminalDimensions(cols, rows) {
  if (!/^\d{1,3}$/.test(cols) || !/^\d{1,3}$/.test(rows)) return null;
  const size = { cols: Number(cols), rows: Number(rows) };
  return size.cols >= 20 && size.cols <= 300 && size.rows >= 2 && size.rows <= 120 ? size : null;
}

// Only the controller's fixed public commands use a PTY. Private workers keep their pipes.
export async function runPtyCommand(
  file,
  args,
  { cwd, env, size, output, started, timeout = 30 * 60 * 1000 },
) {
  return new Promise((resolve, reject) => {
    // Isolate native PTY handles in a worker; Windows ConPTY workers must not keep
    // the assistant (or its test runner) alive after a command has finished.
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('./terminal-worker.mjs', import.meta.url))],
      {
        cwd,
        env,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      },
    );
    let timedOut = false,
      failed = false;
    child.resize = (cols, rows) => {
      if (child.connected) child.send({ type: 'resize', cols, rows }, () => {});
    };
    let fallbackTimer;
    const stopChild = () => {
      if (child.connected) child.send({ type: 'stop' }, () => {});
      else child.kill();
      if (process.platform === 'win32') {
        fallbackTimer = setTimeout(() => {
          if (child.exitCode !== null || child.killed) return;
          const killer = execFile(
            'taskkill',
            ['/pid', String(child.pid), '/T', '/F'],
            { env, windowsHide: true, timeout: 2000 },
            (error) => {
              if (error && child.exitCode === null && !child.killed) child.kill();
            },
          );
          killer.unref();
        }, 1500);
        fallbackTimer.unref();
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stopChild();
    }, timeout);
    child.on('message', (message) => {
      if (message?.type === 'data' && typeof message.text === 'string') output(message.text);
      if (message?.type === 'failed') failed = true;
    });
    child.once('error', () => {
      clearTimeout(timer);
      clearTimeout(fallbackTimer);
      reject(new Error('start'));
    });
    child.once('close', (exitCode) => {
      clearTimeout(timer);
      clearTimeout(fallbackTimer);
      if (timedOut) reject(new Error('timeout'));
      else if (failed) reject(new Error('start'));
      else if (exitCode !== 0) reject(new Error(`exit:${exitCode}`));
      else resolve('');
    });
    child.send({ type: 'start', file, args, cwd, env, size }, () => {});
    started(child);
  });
}
