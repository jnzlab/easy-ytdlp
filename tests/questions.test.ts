import { describe, expect, it } from 'vitest';
import {
  availableResolutions,
  downloadSize,
  formatSize,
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

describe('downloadSize', () => {
  // As yt-dlp lists them: worst first
  const meta: VideoMeta = {
    duration: 80,
    formats: [
      { vcodec: 'none', acodec: 'none', height: 90 },
      { vcodec: 'none', acodec: 'mp4a', filesize: 900 },
      { vcodec: 'none', acodec: 'opus', filesize: 1000 },
      { vcodec: 'avc1', acodec: 'mp4a', height: 360, filesize_approx: 5000 },
      { vcodec: 'avc1', acodec: 'none', height: 720, filesize: 9000 },
      { vcodec: 'av01', acodec: 'none', height: 720, filesize: 7000 },
      { vcodec: 'av01', acodec: 'none', height: 1080, tbr: 2 },
    ],
  };

  it('adds the best audio to the best video within the cap', () => {
    expect(downloadSize(meta, { cap: 720 })).toBe(8000);
    expect(downloadSize(meta, { cap: 1000 })).toBe(8000);
    // No size given: bitrate times duration
    expect(downloadSize(meta, {})).toBe(20_000 + 1000);
  });

  it('adds no audio when there already is some, or none is wanted', () => {
    expect(downloadSize(meta, { cap: 360 })).toBe(5000);
    expect(downloadSize(meta, { cap: 720, audio: false })).toBe(7000);
    expect(downloadSize(meta, { video: false })).toBe(1000);
  });

  it('is undefined when any part is unknown', () => {
    expect(downloadSize({}, {})).toBeUndefined();
    expect(
      downloadSize({ formats: [{ vcodec: 'av01', acodec: 'none', height: 720 }] }, {}),
    ).toBeUndefined();
  });

  it('prints sizes the way file managers do', () => {
    expect([9_119_316, 243_768_398, 1_340_000_000, 52_000].map(formatSize)).toEqual([
      '9.1 MB',
      '244 MB',
      '1.3 GB',
      '52 KB',
    ]);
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
