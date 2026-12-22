import { describe, expect, it } from 'vitest';
import { createKeyReader, createTheme, TextInput } from '../src/terminal.js';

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
