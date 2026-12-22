import { describe, expect, it } from 'vitest';
import {
  availableResolutions,
  availableSubtitleLangs,
  defaultAutoCaptions,
  isPlaylistUrl,
  playlistEntries,
  playlistSize,
} from '../src/questions.js';
import type { VideoMeta } from '../src/types.js';

describe('availableResolutions', () => {
  it('lists each resolution once, best first, ignoring audio', () => {
    expect(
      availableResolutions({
        formats: [
          { width: 1280, height: 720, vcodec: 'vp9' },
          { width: 1920, height: 1080, vcodec: 'vp9' },
          { width: 1920, height: 1080, vcodec: 'av01' },
          { vcodec: 'none', acodec: 'opus' },
        ],
      }),
    ).toEqual([1080, 720]);
  });

  it('names vertical videos by their short side, like yt-dlp', () => {
    expect(
      availableResolutions({
        formats: [{ width: 1080, height: 1920, vcodec: 'vp9' }],
      }),
    ).toEqual([1080]);
  });
});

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

describe('defaultAutoCaptions', () => {
  it('skips machine translations where the original is marked', () => {
    expect(defaultAutoCaptions(['de', 'en', 'en-orig', 'fr'])).toEqual(['.*-orig']);
  });

  it('keeps everything on sites without translated captions', () => {
    expect(defaultAutoCaptions(['en', 'es'])).toEqual(['en', 'es']);
  });
});

describe('playlistEntries', () => {
  const channel: VideoMeta = {
    playlist_count: 2,
    entries: [
      { entries: [{ title: 'A', duration: 60, url: 'https://example.com/a' }] },
      { entries: [{ title: 'B', duration: 30, url: 'https://example.com/b' }] },
    ],
  };

  it('looks inside the tabs of a channel', () => {
    expect(playlistEntries(channel).map((e) => [e.index, e.title])).toEqual([
      [1, 'A'],
      [2, 'B'],
    ]);
  });

  it('adds up the running time when every video has one', () => {
    expect(playlistSize(channel)).toBe('2 videos · 1m 30s');
    expect(
      playlistSize({ playlist_count: 1, entries: [{ url: 'https://example.com/a' }] }),
    ).toBe('1 video');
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
