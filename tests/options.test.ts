import { describe, expect, it } from 'vitest';
import { answersFromOptions, OptionError } from '../src/options.js';

const URLS = ['https://example.com/v'];

describe('playlist options', () => {
  it('follows the link when --playlist is not given', () => {
    // A playlist link downloads in full and a video link just that video,
    // decided per URL, so mixing both in one run works.
    expect(answersFromOptions(URLS, {}).playlist).toEqual({ kind: 'auto' });
  });

  it('takes --playlist-range on its own', () => {
    // Regression: it was ignored without `--playlist range`.
    const range = { kind: 'range', start: 2, stop: 3 };
    expect(answersFromOptions(URLS, { playlistRange: '2:3' }).playlist).toEqual(range);
    expect(
      answersFromOptions(URLS, { playlist: 'range', playlistRange: '2:3' }).playlist,
    ).toEqual(range);
  });

  it('rejects a range that contradicts --playlist or is malformed', () => {
    for (const options of [
      { playlist: 'single', playlistRange: '2:3' },
      { playlist: 'range' },
      { playlistRange: '3:2' },
      { playlistRange: '2' },
    ]) {
      expect(() => answersFromOptions(URLS, options)).toThrow(OptionError);
    }
  });

  it('honours an explicit --playlist', () => {
    expect(answersFromOptions(URLS, { playlist: 'single' }).playlist).toEqual({
      kind: 'single',
    });
  });
});
