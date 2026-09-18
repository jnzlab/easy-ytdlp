import { describe, expect, it } from 'vitest';
import { availableSubtitleLangs } from '../src/questions.js';
import type { VideoMeta } from '../src/types.js';

describe('availableSubtitleLangs', () => {
  it('prefers manual subtitle tracks and reports them as manual', () => {
    const meta: VideoMeta = {
      subtitles: { en: [], es: [] },
      automatic_captions: { en: [], fr: [], de: [] },
    };
    expect(availableSubtitleLangs(meta)).toEqual({
      langs: ['en', 'es'],
      automatic: false,
    });
  });

  it('falls back to automatic captions and flags them as such', () => {
    const meta: VideoMeta = {
      subtitles: {},
      automatic_captions: { en: [], fr: [] },
    };
    // `automatic: true` is what makes the builder pass --write-auto-subs;
    // without it these languages resolve to no subtitle files at all.
    expect(availableSubtitleLangs(meta)).toEqual({
      langs: ['en', 'fr'],
      automatic: true,
    });
  });

  it('never offers live_chat as a subtitle language', () => {
    expect(
      availableSubtitleLangs({ subtitles: { en: [], live_chat: [] } }).langs,
    ).toEqual(['en']);
    expect(
      availableSubtitleLangs({ automatic_captions: { live_chat: [] } }).langs,
    ).toEqual([]);
  });

  it('handles metadata with no subtitle information', () => {
    expect(availableSubtitleLangs({})).toEqual({ langs: [], automatic: true });
  });
});
