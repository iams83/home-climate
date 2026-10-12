let pty;
let started = false;
let stopping = false;
const send = (message, done) => {
  if (process.connected) process.send(message, done || (() => {}));
  else done?.();
};
const stop = () => {
  if (stopping) return;
  stopping = true;
  try {
    pty?.kill();
  } catch {
    /* already exited */
  }
  setTimeout(() => process.exit(1), 3000);
};
process.on('disconnect', stop);
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
process.on('message', async (message) => {
  if (message.type === 'stop') {
    stop();
    return;
  }
  if (message.type === 'resize') {
    try {
      pty?.resize(message.cols, message.rows);
    } catch {
      /* command exited while resizing */
    }
    return;
  }
  if (message.type !== 'start' || started || stopping) return;
  started = true;
  try {
    const { spawn } = await import('node-pty');
    if (stopping) return;
    pty = spawn(message.file, message.args, {
      cwd: message.cwd,
      env: { ...message.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
      name: 'xterm-256color',
      cols: message.size.cols,
      rows: message.size.rows,
      useConptyDll: process.platform === 'win32',
    });
    pty.onData((text) => send({ type: 'data', text }));
    pty.onExit(({ exitCode, signal }) =>
      send({ type: 'exit' }, () => process.exit(signal ? 1 : exitCode)),
    );
  } catch {
    send({ type: 'failed' }, () => process.exit(1));
  }
});
