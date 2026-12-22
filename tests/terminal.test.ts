import { describe, expect, it } from 'vitest';
import {
  clickable,
  createKeyReader,
  createTheme,
  readZones,
  TextInput,
} from '../src/terminal.js';

describe('createKeyReader', () => {
  it('names keys and passes typed text through', () => {
    const names = createKeyReader()('\x1b[A\x1bOB\r é\x7f\x1b').map((k) => k.text ?? k.name);
    expect(names).toEqual(['up', 'down', 'enter', ' ', 'é', 'backspace', 'escape']);
  });

  it('ignores keys it does not know', () => {
    expect(createKeyReader()('\x1b[15~\x01')).toEqual([]);
  });

  it('keeps a paste in one piece, however it arrives', () => {
    const read = createKeyReader();
    expect(read('\x1b[200~https://a.b\nhttps')).toEqual([]);
    expect(read('://c.d\x1b[201~\r')).toEqual([
      { name: 'paste', text: 'https://a.b\nhttps://c.d' },
      { name: 'enter' },
    ]);
  });
});

describe('mouse reports', () => {
  it('are read as clicks, wheel turns and movement', () => {
    expect(createKeyReader()('\x1b[<0;12;5M\x1b[<0;12;5m\x1b[<65;1;1M\x1b[<35;3;2M')).toEqual([
      { name: 'click', x: 11, y: 4 },
      { name: 'wheeldown', x: 0, y: 0 },
      { name: 'move', x: 2, y: 1 },
    ]);
  });

  it('ignores the other buttons and dragging', () => {
    expect(createKeyReader()('\x1b[<2;1;1M\x1b[<1;1;1M\x1b[<32;1;1M')).toEqual([]);
  });

  it('survive being cut anywhere, without a stray Escape', () => {
    const report = '\x1b[<35;10;5M\x1b[<0;12;5M';
    for (let at = report.indexOf('M') + 1; at <= report.length; at++) {
      const read = createKeyReader();
      const names = [...read(report.slice(0, at)), ...read(report.slice(at))].map((k) => k.name);
      expect(names).toEqual(['move', 'click']);
    }
  });
});

describe('readZones', () => {
  it('finds clickable text by its place on the screen', () => {
    const { lines, zones } = readZones(['', `長い ${clickable('\x1b[1mab\x1b[0m', 0)} ${clickable('c', 7)}`]);
    expect(lines).toEqual(['', '長い \x1b[1mab\x1b[0m c']);
    expect(zones).toEqual([
      { id: 0, line: 1, from: 5, to: 7 },
      { id: 7, line: 1, from: 8, to: 9 },
    ]);
  });

  it('highlights what the mouse is on, with everything that belongs to it', () => {
    const theme = createTheme(8);
    const at = (column: number, drawing: string[]) =>
      readZones(drawing, { line: 0, column }, theme).lines;
    const drawing = [`${clickable(theme.bold('ab'), 0)} ${clickable('c', 1)}`, clickable('size', 0)];

    expect(at(1, drawing)).toEqual([`${theme.hover('ab')} c`, theme.hover('size')]);
    expect(at(2, drawing)).toEqual([`${theme.bold('ab')} c`, 'size']);
    expect(at(0, [clickable('typing', 0, true)])).toEqual(['typing']);
  });

  it('has no codes at all without a terminal', () => {
    const { bold, dim, bad, active } = createTheme(0);
    expect([bold, dim, bad, active].map((style) => style('a')).join('')).toBe('aaaa');
  });

  it('keeps what is selected apart from the rest under the mouse', () => {
    for (const depth of [4, 8]) {
      const theme = createTheme(depth);
      const looks = [theme.active('a'), theme.hover('a'), theme.hover(theme.active('a'))];
      expect(new Set(looks).size).toBe(3);
      expect(theme.hover(theme.chosen('a'))).toBe(theme.hover('a'));
    }
  });
});

describe('TextInput', () => {
  const cursor = { ...createTheme(1), cursor: (char: string) => `|${char}` };

  it('edits at the cursor', () => {
    const input = new TextInput('/tmp');
    for (const name of ['left', 'backspace', 'end']) input.key({ name });
    input.key({ name: 'paste', text: 's\nx' });
    expect(input.value).toBe('/tps x');
    expect(input.key({ name: 'up' })).toBe(false);
  });

  it('shows the part around the cursor', () => {
    const input = new TextInput('0123456789');
    expect(input.view(5, cursor)).toBe('6789| ');
    input.key({ name: 'home' });
    expect(input.view(5, cursor)).toBe('|01234');
  });
});
