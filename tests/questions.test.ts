import { describe, expect, it } from 'vitest';
import {
  availableSubtitleLangs,
  defaultPlaylistKind,
  isPlaylistUrl,
} from '../src/questions.js';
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

describe('isPlaylistUrl', () => {
  const video = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  const inList = `${video}&list=PL123`;
  const bare = 'https://www.youtube.com/playlist?list=PL123';

  it('asks about scope for a bare playlist URL', () => {
    // Regression: this used to be gated behind "Customize advanced options?",
    // so accepting the defaults downloaded a single video from a playlist.
    expect(isPlaylistUrl(bare, { _type: 'playlist', playlist_count: 50 })).toBe(
      true,
    );
  });

  it('asks about scope for a video that carries a list parameter', () => {
    expect(isPlaylistUrl(inList, {})).toBe(true);
    expect(isPlaylistUrl(video, { playlist: 'Some playlist' })).toBe(true);
  });

  it('stays quiet for a plain video URL', () => {
    expect(isPlaylistUrl(video, {})).toBe(false);
  });

  it('does not throw on an unparseable URL', () => {
    expect(isPlaylistUrl('not a url', {})).toBe(false);
  });
});

describe('defaultPlaylistKind (--yes without --playlist)', () => {
  const video = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  const inList = `${video}&list=PL123`;
  const bare = 'https://www.youtube.com/playlist?list=PL123';

  it('takes the whole playlist for a bare playlist link', () => {
    // Regression: `--yes` used to default to "single", which pins a bare
    // playlist to `--playlist-items 1`.
    expect(defaultPlaylistKind([bare])).toBe('all');
  });

  it('still takes the whole playlist when plain videos are mixed in', () => {
    expect(defaultPlaylistKind([video, bare])).toBe('all');
  });

  it('keeps a video inside a playlist to just that video', () => {
    expect(defaultPlaylistKind([inList])).toBe('single');
    expect(defaultPlaylistKind([bare, inList])).toBe('single');
  });

  it('stays single for plain videos', () => {
    expect(defaultPlaylistKind([video])).toBe('single');
    expect(defaultPlaylistKind([])).toBe('single');
  });
});
