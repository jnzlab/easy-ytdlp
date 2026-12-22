import { StringDecoder } from 'node:string_decoder';
import { truncate } from './ui.js';

/** A key press: a name such as "up" or "enter", or typed text. */
export interface Key {
  name: string;
  /** What was typed, for the names "text", "space" and "paste". */
  text?: string;
}

const KEY_NAMES: Record<string, string> = {
  '\x1b[A': 'up',
  '\x1bOA': 'up',
  '\x1b[B': 'down',
  '\x1bOB': 'down',
  '\x1b[C': 'right',
  '\x1bOC': 'right',
  '\x1b[D': 'left',
  '\x1bOD': 'left',
  '\x1b[H': 'home',
  '\x1bOH': 'home',
  '\x1b[1~': 'home',
  '\x1b[F': 'end',
  '\x1bOF': 'end',
  '\x1b[4~': 'end',
  '\x1b[3~': 'delete',
  '\x1b[5~': 'pageup',
  '\x1b[6~': 'pagedown',
  '\x1b[Z': 'shift+tab',
  '\x1b': 'escape',
  '\t': 'tab',
  '\r': 'enter',
  '\n': 'enter',
  '\x7f': 'backspace',
  '\b': 'backspace',
  '\x03': 'ctrl+c',
  '\x15': 'ctrl+u',
};

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
const KEY_RE =
  /\x1b\[200~([\s\S]*?)\x1b\[201~|\x1b\[[0-9;?]*[@-~]|\x1bO[A-Z]|[\s\S]/gu;

/** Turn raw terminal input into key presses, holding back an unfinished paste. */
export function createKeyReader(): (chunk: string) => Key[] {
  let pending = '';
  return (chunk) => {
    pending += chunk;
    const paste = pending.lastIndexOf(PASTE_START);
    if (paste >= 0 && !pending.includes(PASTE_END, paste)) return [];

    const input = pending;
    pending = '';
    const keys: Key[] = [];
    for (const [token, pasted] of input.matchAll(KEY_RE)) {
      if (pasted !== undefined) keys.push({ name: 'paste', text: pasted });
      else if (token === ' ') keys.push({ name: 'space', text: ' ' });
      else if (KEY_NAMES[token]) keys.push({ name: KEY_NAMES[token] });
      else if (token >= ' ') keys.push({ name: 'text', text: token });
    }
    return keys;
  };
}

/** One line of editable text with a cursor. */
export class TextInput {
  private cursor: number;

  constructor(public value = '') {
    this.cursor = value.length;
  }

  set(value: string): void {
    this.value = value;
    this.cursor = value.length;
  }

  /** Apply a key; false when it isn't an editing key. */
  key(key: Key): boolean {
    const { value, cursor } = this;
    if (key.text !== undefined) {
      // A pasted line break separates links; it must not submit the first one.
      const text = key.text.replace(/\s+/g, ' ');
      this.value = value.slice(0, cursor) + text + value.slice(cursor);
      this.cursor += text.length;
      return true;
    }
    switch (key.name) {
      case 'left':
        this.cursor = Math.max(0, cursor - 1);
        return true;
      case 'right':
        this.cursor = Math.min(value.length, cursor + 1);
        return true;
      case 'home':
        this.cursor = 0;
        return true;
      case 'end':
        this.cursor = value.length;
        return true;
      case 'backspace':
        if (cursor === 0) return true;
        this.value = value.slice(0, cursor - 1) + value.slice(cursor);
        this.cursor -= 1;
        return true;
      case 'delete':
        this.value = value.slice(0, cursor) + value.slice(cursor + 1);
        return true;
      case 'ctrl+u':
        this.set('');
        return true;
      default:
        return false;
    }
  }

  /** The part around the cursor that fits, with the cursor drawn on it. */
  view(width: number, theme: Theme): string {
    const start = Math.max(0, this.cursor - width + 1);
    const shown = `${this.value} `.slice(start, start + width);
    const at = this.cursor - start;
    return shown.slice(0, at) + theme.cursor(shown[at] ?? ' ') + shown.slice(at + 1);
  }
}

type Style = (text: string) => string;

export interface Theme {
  bold: Style;
  dim: Style;
  accent: Style;
  bad: Style;
  /** The chosen option of a row. */
  chosen: Style;
  /** The chosen option of the row the user is on. */
  active: Style;
  cursor: Style;
}

/** Styles for a terminal with this many bits of colour (1 means none). */
export function createTheme(colorDepth: number): Theme {
  const style =
    (codes: string): Style =>
    (text) =>
      codes && text ? `\x1b[${codes}m${text}\x1b[0m` : text;
  const rich = colorDepth >= 8;
  const basic = colorDepth >= 4;
  return {
    bold: style('1'),
    dim: style('2'),
    accent: style(rich ? '38;5;111' : basic ? '94' : ''),
    bad: style(basic ? '31' : ''),
    chosen: style(rich ? '48;5;238;38;5;231' : '7'),
    active: style(rich ? '48;5;111;38;5;16;1' : '7;1'),
    cursor: style('7'),
  };
}

export const theme = createTheme(process.stdout.getColorDepth?.() ?? 1);

export interface Size {
  columns: number;
  rows: number;
}

/** Draws the whole screen, as lines no wider than the size it is given. */
export type View = (size: Size) => string[];

const SIGNALS: Record<string, number> = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

/**
 * Takes over the terminal, on its alternate screen so that whatever was there
 * before comes back afterwards.
 */
export class Screen {
  private isOpen = false;
  private view: View = () => [];
  private onKey?: (key: Key) => void;
  private readonly decoder = new StringDecoder('utf8');
  private readonly readKeys = createKeyReader();

  /** Runs on Ctrl+C or a request to terminate, once the terminal is restored. */
  onStop: (exitCode: number) => void = (exitCode) => process.exit(exitCode);

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    // Alternate screen, hidden cursor, marked pastes
    process.stdout.write('\x1b[?1049h\x1b[?25l\x1b[?2004h');
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', this.onData);
    process.stdout.on('resize', this.redraw);
    process.on('exit', this.close);
    for (const signal of Object.keys(SIGNALS)) process.on(signal, this.onSignal);
  }

  close = (): void => {
    if (!this.isOpen) return;
    this.isOpen = false;
    process.stdin.off('data', this.onData);
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stdout.off('resize', this.redraw);
    process.off('exit', this.close);
    for (const signal of Object.keys(SIGNALS)) process.off(signal, this.onSignal);
    process.stdout.write('\x1b[?2004l\x1b[?25h\x1b[?1049l');
  };

  /** Show a view and pass it the keys pressed. */
  show(view: View, onKey?: (key: Key) => void): void {
    this.open();
    this.view = view;
    this.onKey = onKey;
    this.redraw();
  }

  /** Show a view until `onKey` answers with something. */
  ask<T>(view: View, onKey: (key: Key) => T | undefined): Promise<T> {
    return new Promise((resolve) => {
      this.show(view, (key) => {
        const answer = onKey(key);
        if (answer === undefined) {
          this.redraw();
          return;
        }
        this.onKey = undefined;
        resolve(answer);
      });
    });
  }

  redraw = (): void => {
    if (!this.isOpen) return;
    const columns = process.stdout.columns || 80;
    const rows = process.stdout.rows || 24;
    const lines = this.view({
      columns: Math.max(20, Math.min(columns - 4, 100)),
      rows: rows - 1,
    });
    process.stdout.write(
      `\x1b[H${['', ...lines]
        .slice(0, rows)
        .map((line) => `  ${line}\x1b[K`)
        .join('\r\n')}\x1b[J`,
    );
  };

  private onData = (chunk: Buffer): void => {
    for (const key of this.readKeys(this.decoder.write(chunk))) {
      // Raw mode delivers Ctrl+C as a key instead of a signal.
      if (key.name === 'ctrl+c') this.onSignal('SIGINT');
      else this.onKey?.(key);
    }
  };

  private onSignal = (signal: string): void => {
    this.close();
    this.onStop(SIGNALS[signal] ?? 1);
  };
}

/** The lines every screen starts with. */
export function header(
  { columns }: Size,
  title: string,
  details: string[],
  t: Theme = theme,
): string[] {
  return [
    t.bold('easy-ytdlp'),
    '',
    t.bold(truncate(title, columns)),
    ...details.map((line) => t.dim(truncate(line, columns))),
    '',
    t.dim('─'.repeat(columns)),
  ];
}

/** Key hints, e.g. `esc quit`. */
export function hints(pairs: [string, string][], t: Theme = theme): string {
  return pairs.map(([key, what]) => `${t.bold(key)} ${t.dim(what)}`).join('   ');
}

export function printError(err: unknown): void {
  console.error(`${theme.bad('✗')} ${err instanceof Error ? err.message : String(err)}`);
}
