import type { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';

declare global {
  interface Window {
    Terminal: typeof import('@xterm/xterm').Terminal;
    FitAddon: { FitAddon: typeof import('@xterm/addon-fit').FitAddon };
  }
}
export type TerminalStream = {
  session: string;
  sequence: number;
  entries: { id: number; text: string }[];
};
let terminal: Terminal | undefined;
let fit: FitAddon;
let host: HTMLDivElement;
let session = '',
  sequence = 0;
const resizeHandlers: { callback: (cols: number, rows: number) => void; active: () => boolean }[] =
  [];

export function setupTerminal(
  onResize: (cols: number, rows: number) => void,
  active: () => boolean = () => true,
) {
  resizeHandlers.push({ callback: onResize, active });
}

export function detachTerminal() {
  host?.remove();
}

function fitTerminal() {
  if (!terminal) return;
  const follow = terminal.buffer.active.viewportY === terminal.buffer.active.baseY;
  fit.fit();
  if (follow) terminal.scrollToBottom();
}

function sync(stream: TerminalStream) {
  if (!terminal) return;
  const first = stream.entries[0]?.id || stream.sequence + 1;
  if (session !== stream.session || sequence > stream.sequence || sequence + 1 < first) {
    // Queue the reset with the output, so buffered writes cannot reappear after clearing.
    terminal.write('\x1b[3J\x1bc');
    session = stream.session;
    sequence = first - 1;
  }
  for (const entry of stream.entries) {
    if (entry.id > sequence) {
      terminal.write(entry.text);
      sequence = entry.id;
    }
  }
}

export function mountTerminal(stream?: TerminalStream) {
  const mount = document.querySelector<HTMLElement>('#local-terminal');
  if (!mount) return;
  if (!terminal) {
    host = document.createElement('div');
    host.className = 'xterm-host';
    mount.append(host);
    terminal = new window.Terminal({
      fontFamily: "'Cascadia Code', Consolas, monospace",
      fontSize: 11,
      scrollback: 5000,
      disableStdin: true,
      cursorBlink: false,
      cursorInactiveStyle: 'none',
      screenReaderMode: true,
      // PTY control messages cannot open links or request changes to browser windows.
      linkHandler: { activate: () => {} },
      theme: {
        background: '#181e29',
        foreground: '#a9b8ce',
        black: '#202630',
        red: '#f17878',
        green: '#92c5a7',
        yellow: '#d5ba81',
        blue: '#78aaf5',
        magenta: '#c69aef',
        cyan: '#79c7d9',
        white: '#d4dbe7',
        brightBlack: '#64748b',
        brightRed: '#ff9393',
        brightGreen: '#b4e6bc',
        brightYellow: '#f4d68d',
        brightBlue: '#9ec3ff',
        brightMagenta: '#e0bcff',
        brightCyan: '#a0e4ed',
        brightWhite: '#ffffff',
      },
    });
    fit = new window.FitAddon.FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host);
    terminal.onResize(({ cols, rows }) => {
      for (const handler of resizeHandlers) if (handler.active()) handler.callback(cols, rows);
    });
    new ResizeObserver(() => {
      if (host.isConnected && host.clientWidth && host.clientHeight) fitTerminal();
    }).observe(host);
  } else mount.append(host);
  fitTerminal();
  if (stream) sync(stream);
}

export function clearTerminal(stream?: TerminalStream) {
  if (stream) {
    session = stream.session;
    sequence = stream.sequence;
  }
  terminal?.write('\x1b[3J\x1bc');
}
