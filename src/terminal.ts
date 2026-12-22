import { StringDecoder } from 'node:string_decoder';
import { textWidth, truncate } from './ui.js';

/**
 * A key press: a name such as "up" or "enter", or typed text. The mouse counts
 * as keys too: "click", "wheelup", "wheeldown" and "move".
 */
export interface Key {
  name: string;
  /** What was typed, for the names "text", "space" and "paste". */
  text?: string;
  /** Where the mouse is, in cells from the top left of the terminal. */
  x?: number;
  y?: number;
  /** The clickable text under the mouse, and how far into it. */
  zone?: number;
  at?: number;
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
  /\x1b\[200~([\s\S]*?)\x1b\[201~|\x1b\[<(\d+;\d+;\d+[Mm])|\x1b\[[0-9;?]*[@-~]|\x1bO[A-Z]|[\s\S]/gu;

/** The start of an escape sequence whose rest has yet to arrive. */
const UNFINISHED_RE = /\x1b(?:\[[<0-9;?]*)?$/;

/** Understand a mouse report such as "0;12;5M": button, column, row, pressed. */
function readMouse(report: string): Key | undefined {
  const [button = 0, x = 1, y = 1] = report.slice(0, -1).split(';').map(Number);
  // Shift, Alt and Ctrl are bits in the button number.
  const name = { 0: 'click', 35: 'move', 64: 'wheelup', 65: 'wheeldown' }[button & ~28];
  const isRelease = report.endsWith('m');
  return name && !isRelease ? { name, x: x - 1, y: y - 1 } : undefined;
}

/** Turn raw terminal input into key presses, holding back unfinished ones. */
export function createKeyReader(): (chunk: string) => Key[] {
  let pending = '';
  return (chunk) => {
    pending += chunk;
    const paste = pending.lastIndexOf(PASTE_START);
    if (paste >= 0 && !pending.includes(PASTE_END, paste)) return [];

    // Mouse reports come in bursts that can be cut anywhere. Read as it is, half
    // a report would start with a press of Escape. A lone Escape is the key.
    const cut = UNFINISHED_RE.exec(pending)?.[0] ?? '';
    const isKey = cut === '\x1b' && !pending.includes('\x1b[<');
    const input = isKey ? pending : pending.slice(0, pending.length - cut.length);
    pending = isKey ? '' : cut;

    const keys: Key[] = [];
    for (const [token, pasted, mouse] of input.matchAll(KEY_RE)) {
      if (mouse) {
        const key = readMouse(mouse);
        if (key) keys.push(key);
      } else if (pasted !== undefined) keys.push({ name: 'paste', text: pasted });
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
  /** First character shown when last drawn. */
  start = 0;

  constructor(public value = '') {
    this.cursor = value.length;
  }

  set(value: string): void {
    this.value = value;
    this.cursor = value.length;
  }

  moveTo(index: number): void {
    this.cursor = Math.max(0, Math.min(this.value.length, index));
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
    const start = (this.start = Math.max(0, this.cursor - width + 1));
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
  /** What the mouse is on. Takes text that already has its colours. */
  hover: Style;
  cursor: Style;
}

/** Styles for a terminal with this many bits of colour (1 means none). */
export function createTheme(colorDepth: number): Theme {
  const style =
    (codes: string): Style =>
    (text) =>
      codes && text && colorDepth > 0 ? `\x1b[${codes}m${text}\x1b[0m` : text;
  const rich = colorDepth >= 8;
  const basic = colorDepth >= 4;
  const active = rich ? '48;5;111;38;5;16;1' : '7;1';
  const hover = style(rich ? '48;5;25;38;5;231' : basic ? '44;97' : '7');
  // Lighter, so that a click shows even though the mouse is still there.
  const hoverActive = style(rich ? '48;5;153;38;5;16;1' : basic ? '104;30;1' : active);
  return {
    bold: style('1'),
    dim: style('2'),
    accent: style(rich ? '38;5;111' : basic ? '94' : ''),
    bad: style(basic ? '31' : ''),
    chosen: style(rich ? '48;5;238;38;5;231' : '7'),
    active: style(active),
    hover: (text) =>
      (text.includes(`\x1b[${active}m`) ? hoverActive : hover)(
        text.replace(/\x1b\[[0-9;]*m/g, ''),
      ),
    cursor: style('7'),
  };
}

/** Plain text when the output goes to a file or another program. */
export const theme = createTheme(
  process.stdout.isTTY ? process.stdout.getColorDepth() : 0,
);

export interface Size {
  columns: number;
  rows: number;
}

/** Draws the whole screen, as lines no wider than the size it is given. */
export type View = (size: Size) => string[];

/** Text on the screen that can be clicked. */
interface Zone {
  /** Texts that do the same thing share a number. */
  id: number;
  line: number;
  from: number;
  to: number;
}

/**
 * Mark text as clickable. Clicks on it carry this number as their `zone`.
 * `plain` text is not highlighted under the mouse.
 */
export function clickable(text: string, id: number, plain = false): string {
  return `\x1b[${id + 1}${plain ? ';1' : ''}z${text}\x1b[0z`;
}

const CLICKABLE_RE = /\x1b\[([1-9]\d*)(;1)?z([\s\S]*?)\x1b\[0z/g;

/**
 * Take the marks out of a drawing and list where they were. Highlights the
 * clickable text under the mouse.
 */
export function readZones(
  drawing: string[],
  mouse?: { line: number; column: number },
  t: Theme = theme,
): { lines: string[]; zones: Zone[] } {
  const zones: Zone[] = drawing.flatMap((text, line) =>
    [...text.matchAll(CLICKABLE_RE)].map(({ 1: id, 3: inner = '', index }) => {
      const from = textWidth(text.slice(0, index));
      return { id: Number(id) - 1, line, from, to: from + textWidth(inner) };
    }),
  );
  const under = zones.find((zone) => isIn(zone, mouse))?.id;
  const lines = drawing.map((text) =>
    text.replace(CLICKABLE_RE, (_, id: string, plain: string | undefined, inner: string) =>
      Number(id) - 1 === under && !plain ? t.hover(inner) : inner,
    ),
  );
  return { lines, zones };
}

function isIn(zone: Zone, mouse?: { line: number; column: number }): boolean {
  return (
    mouse !== undefined &&
    mouse.line === zone.line &&
    mouse.column >= zone.from &&
    mouse.column < zone.to
  );
}

/** Report clicks, the wheel and movement, with positions in decimal. */
const MOUSE_ON = '\x1b[?1003h\x1b[?1006h';
const MOUSE_OFF = '\x1b[?1006l\x1b[?1003l';

/** Space left free to the left of and above every view. */
const MARGIN = { left: 2, top: 1 };

const SIGNALS: Record<string, number> = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

/**
 * Takes over the terminal, on its alternate screen so that whatever was there
 * before comes back afterwards.
 */
export class Screen {
  private isOpen = false;
  private view: View = () => [];
  private onKey?: (key: Key) => void;
  private usesMouse = false;
  private mouse?: { line: number; column: number };
  private zones: Zone[] = [];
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
    this.setMouse(false);
    this.isOpen = false;
    process.stdin.off('data', this.onData);
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stdout.off('resize', this.redraw);
    process.off('exit', this.close);
    for (const signal of Object.keys(SIGNALS)) process.off(signal, this.onSignal);
    process.stdout.write('\x1b[?2004l\x1b[?25h\x1b[?1049l');
  };

  /**
   * Take the mouse, or give it back. While a program has it, terminals no longer
   * select text or paste with it, so it is only taken where it is of use.
   */
  private setMouse(on: boolean): void {
    if (on === this.usesMouse) return;
    this.usesMouse = on;
    this.mouse = undefined;
    process.stdout.write(on ? MOUSE_ON : MOUSE_OFF);
  }

  /** Show a view and pass it the keys pressed. */
  show(view: View, onKey?: (key: Key) => void, { mouse = false } = {}): void {
    this.open();
    this.setMouse(mouse);
    this.view = view;
    this.onKey = onKey;
    this.redraw();
  }

  /** Show a view until `onKey` answers with something. */
  ask<T>(
    view: View,
    onKey: (key: Key) => T | undefined,
    options: { mouse?: boolean } = {},
  ): Promise<T> {
    return new Promise((resolve) => {
      const handle = (key: Key) => {
        const answer = onKey(key);
        if (answer === undefined) {
          this.redraw();
          return;
        }
        this.onKey = undefined;
        if (!this.usesMouse) {
          resolve(answer);
          return;
        }
        // Read the last mouse reports here, or they end up typed into the shell.
        this.setMouse(false);
        setTimeout(() => resolve(answer), 50);
      };
      this.show(view, handle, options);
    });
  }

  redraw = (): void => {
    if (!this.isOpen) return;
    const columns = process.stdout.columns || 80;
    const rows = process.stdout.rows || 24;
    const drawing = this.view({
      columns: Math.max(20, Math.min(columns - 2 * MARGIN.left, 100)),
      rows: rows - MARGIN.top,
    });
    const { lines, zones } = readZones(drawing, this.mouse);
    this.zones = zones;
    process.stdout.write(
      `\x1b[H${[...Array<string>(MARGIN.top).fill(''), ...lines]
        .slice(0, rows)
        .map((line) => `${' '.repeat(MARGIN.left)}${line}\x1b[K`)
        .join('\r\n')}\x1b[J`,
    );
  };

  private onData = (chunk: Buffer): void => {
    for (const key of this.readKeys(this.decoder.write(chunk))) {
      // Raw mode delivers Ctrl+C as a key instead of a signal.
      if (key.name === 'ctrl+c') this.onSignal('SIGINT');
      else if (key.x !== undefined) this.onMouse(key);
      else this.onKey?.(key);
    }
  };

  private onMouse(key: Key): void {
    if (!this.usesMouse) return;
    const before = this.zones.find((zone) => isIn(zone, this.mouse));
    const column = key.x! - MARGIN.left;
    this.mouse = { line: key.y! - MARGIN.top, column };
    const zone = this.zones.find((z) => isIn(z, this.mouse));

    if (key.name !== 'move') {
      this.onKey?.({ ...key, zone: zone?.id, at: zone && column - zone.from });
    } else if (zone !== before) {
      this.redraw();
    }
  }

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

/** Key hints, e.g. `esc quit`. `mark` can make them clickable. */
export function hints(
  pairs: [string, string][],
  t: Theme = theme,
  mark: (text: string, key: string) => string = (text) => text,
): string {
  return pairs
    .map(([key, what]) => mark(`${t.bold(key)} ${t.dim(what)}`, key))
    .join('   ');
}

export function printError(err: unknown): void {
  console.error(`${theme.bad('✗')} ${err instanceof Error ? err.message : String(err)}`);
}
