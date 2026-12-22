import { describe, expect, it } from 'vitest';
import { answersFromOptions } from '../src/options.js';

const URLS = ['https://example.com/v'];

describe('playlist options', () => {
  it('follows the link when --playlist is not given', () => {
    // A playlist link downloads in full and a video link just that video,
    // decided per URL, so mixing both in one run works.
    expect(answersFromOptions(URLS, {}).playlist).toEqual({ kind: 'auto' });
  });

  it('honours an explicit --playlist', () => {
    expect(answersFromOptions(URLS, { playlist: 'single' }).playlist).toEqual({
      kind: 'single',
    });
  });
});
