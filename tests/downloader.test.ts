import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  fetchMetadata,
  parseReport,
  runDownload,
  type DownloadEvent,
} from '../src/downloader.js';
import type { YTDlpWrapInstance } from '../src/yt-dlp-wrap.js';
import { makeFakeYtDlp } from './fake-yt-dlp.js';

describe('runDownload', () => {
  it('passes on what yt-dlp reports, in order', async () => {
    const { ytDlp, calls } = makeFakeYtDlp([
      {
        exit: 'close',
        stdout: [
          '[youtube] x: Downloading webpage',
          'easy-ytdlp:video {"title": "Trial and Error", "filesize_approx": 30}',
          'easy-ytdlp:progress {"status": "downloading", "downloaded_bytes": 5, "total_bytes": 20, "speed": 2.5}',
          'easy-ytdlp:progress {"status": "finished", "downloaded_bytes": 20, "total_bytes": 20}',
          'easy-ytdlp:progress {"status": "finished", "total_bytes": 20}',
          '/tmp/downloads/Trial and Error.mp4',
        ].join('\n'),
      },
    ]);
    const events: DownloadEvent[] = [];
    await runDownload(ytDlp, ['https://example.com/v'], {
      onEvent: (event) => events.push(event),
    });

    expect(events).toEqual([
      { type: 'video', title: 'Trial and Error', bytes: 30 },
      { type: 'progress', downloaded: 5, total: 20, speed: 2.5 },
      { type: 'stream-done', bytes: 20, isOld: false },
      // Found in the folder
      { type: 'stream-done', bytes: 20, isOld: true },
      { type: 'saved', path: '/tmp/downloads/Trial and Error.mp4' },
    ]);
    expect(calls[0]!.at(-1)).toBe('https://example.com/v');
  });

  it('names the steps after downloading when they start', () => {
    expect(parseReport('easy-ytdlp:step Merger started')).toEqual({
      type: 'step',
      label: 'Joining picture and sound…',
    });
    expect(parseReport('easy-ytdlp:step Merger finished')).toBeNull();
    expect(parseReport('easy-ytdlp:step MoveFiles started')).toBeNull();
  });

  it('rejects with a humanized error when yt-dlp fails', async () => {
    const { ytDlp } = makeFakeYtDlp([
      {
        exit: 'error',
        errorMessage:
          'Error code: 1\n\nStderr:\nERROR: HTTP Error 403: Forbidden',
      },
    ]);

    await expect(
      runDownload(ytDlp, ['https://example.com/v']),
    ).rejects.toThrow(/^The site refused the download/);
  });

  it('rejects when yt-dlp exits with a non-zero code', async () => {
    const { ytDlp } = makeFakeYtDlp([
      { exit: 'close', code: 1, stderr: 'ERROR: Unsupported URL' },
    ]);

    await expect(
      runDownload(ytDlp, ['https://example.com/v']),
    ).rejects.toThrow(/not supported/);
  });
});

describe('stopping a download', () => {
  it('stops yt-dlp', async () => {
    const kill = vi.fn();
    const emitter = Object.assign(new EventEmitter(), { ytDlpProcess: { kill } });
    const ytDlp = { exec: () => emitter } as unknown as YTDlpWrapInstance;
    const abort = new AbortController();

    const download = runDownload(ytDlp, ['https://example.com/v'], { signal: abort.signal });
    abort.abort();
    expect(kill).toHaveBeenCalledWith('SIGINT');

    emitter.emit('close', 0);
    await download;
  });
});

describe('error messages', () => {
  const explain = async (stderr: string, url = 'https://example.com/v') => {
    const { ytDlp } = makeFakeYtDlp([
      { exit: 'error', stderr, errorMessage: `\nError code: 1\n\nStderr:\n${stderr}` },
    ]);
    return runDownload(ytDlp, [url], { url }).then(
      () => '',
      (err: Error) => err.message,
    );
  };

  it('does not mistake "geo" in a name for a region block', async () => {
    const notFound = 'ERROR: [generic] george-orwell: HTTP Error 404: Not Found';
    expect(await explain(notFound)).toBe(notFound);
    expect(
      await explain(
        'ERROR: [youtube] x: The uploader has not made this video available in your country',
        'https://youtu.be/dQw4w9WgXcQ',
      ),
    ).toMatch(/geo-restricted/);
  });

  it('blames ffmpeg only when it is what failed', async () => {
    const warning = 'WARNING: ffmpeg not found. The downloaded format may not be the best available';
    expect(
      await explain(`${warning}\nERROR: [generic] x: HTTP Error 404: Not Found`),
    ).not.toMatch(/Install ffmpeg/);
    expect(
      await explain('ERROR: Postprocessing: ffprobe and ffmpeg not found. Please install'),
    ).toMatch(/Install ffmpeg/);
    expect(await explain('ERROR: Postprocessing: Conversion failed!')).toMatch(
      /could not process/,
    );
    const silent = await explain(
      'easy-ytdlp:step ExtractAudio started\nERROR: Postprocessing: WARNING: unable to obtain file audio codec with ffprobe',
    );
    expect(silent).toMatch(/has no sound/);
    expect(await explain('easy-ytdlp:step X started\nERROR: Postprocessing: x')).not.toContain('easy-ytdlp:');
  });

  it('points at the JS runtime for a 403 from YouTube', async () => {
    expect(
      await explain(
        'ERROR: unable to download video data: HTTP Error 403: Forbidden',
        'https://youtu.be/dQw4w9WgXcQ',
      ),
    ).toMatch(/JavaScript runtime/);
  });
});

describe('Instagram errors', () => {
  const explain = async (errorMessage: string) => {
    const { ytDlp } = makeFakeYtDlp([{ exit: 'error', errorMessage }]);
    const url = 'https://www.instagram.com/p/DWvJ_gKDaHz/';
    return runDownload(ytDlp, [url], { url }).then(
      () => '',
      (err: Error) => err.message,
    );
  };

  it('says when there is nothing but photos', async () => {
    for (const reason of ['There is no video in this post', 'No video formats found!']) {
      expect(await explain(`ERROR: [Instagram] x: ${reason}`)).toMatch(/only has photos/);
    }
  });

  it('explains a post that is limited to some people', async () => {
    const message = await explain(
      "ERROR: [Instagram] x: This content isn't available to everyone: It can't be seen by certain audiences.",
    );
    expect(message).toMatch(/only shows this post to people who are logged in/);
    expect(message).toMatch(/may open in your browser/);
  });

  it('explains a post that is not shown to visitors', async () => {
    for (const reason of [
      'Instagram sent an empty media response. Check if this post is accessible in your browser without being logged-in.',
      'The webpage request was redirected to the login page. You have exceeded the rate-limit for accessing posts anonymously',
    ]) {
      const message = await explain(`ERROR: [Instagram] x: ${reason}`);
      expect(message).toMatch(/private, age-restricted or removed/);
      expect(message).toMatch(/try again/);
    }
  });
});

describe('runDownload with a partly failed playlist', () => {
  it('keeps the files that were saved and reports the error', async () => {
    // yt-dlp skips a dead playlist entry, saves the rest, and exits 1.
    const { ytDlp } = makeFakeYtDlp([
      {
        exit: 'error',
        stdout: '/out/one.mp4\n/out/three.mp4',
        errorMessage: 'Error code: 1\n\nStderr:\nERROR: [youtube] x: Video unavailable',
      },
    ]);

    const saved: string[] = [];
    await expect(
      runDownload(ytDlp, ['https://example.com/list'], {
        onEvent: (event) => event.type === 'saved' && saved.push(event.path),
      }),
    ).rejects.toThrow(/unavailable/);
    expect(saved).toEqual(['/out/one.mp4', '/out/three.mp4']);
  });
});

describe('fetchMetadata', () => {
  it('returns video metadata as-is', async () => {
    const { ytDlp, calls } = makeFakeYtDlp([
      { exit: 'close', meta: { _type: 'video', id: 'x', title: 'T' } },
    ]);

    const meta = await fetchMetadata(
      ytDlp,
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123',
    );

    expect(meta).toEqual({ _type: 'video', id: 'x', title: 'T' });
    // A video link inside a playlist must describe the video, not the list.
    expect(calls[0]).toContain('--no-playlist');

    await fetchMetadata(ytDlp, 'https://youtu.be/x?list=PL1', { wholePlaylist: true });
    expect(calls[1]).toContain('--yes-playlist');
    expect(calls[1]).not.toContain('-I');

    // A YouTube Mix never ends, so only its start is listed
    await fetchMetadata(ytDlp, 'https://youtu.be/x?list=RDx', { wholePlaylist: true });
    expect(calls[2]!.join(' ')).toContain('-I 1:100');
  });

  it('never lets a missing pre-merged format abort the metadata fetch', async () => {
    const { ytDlp, calls } = makeFakeYtDlp([{ exit: 'close' }]);

    await fetchMetadata(ytDlp, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

    expect(calls[0]).toContain('--ignore-no-formats-error');
    // The URL must stay last so flags aren't parsed as extra URLs.
    expect(calls[0]!.at(-1)).toMatch(/^https:/);
  });

  it('gives the reason when there is no video behind the link', async () => {
    const { ytDlp, calls } = makeFakeYtDlp([
      { exit: 'close', meta: { title: 'youtube video #x', formats: [] } },
      { exit: 'error', errorMessage: 'ERROR: [youtube] x: This video is unavailable' },
    ]);

    await expect(fetchMetadata(ytDlp, 'https://youtu.be/x')).rejects.toThrow(
      /^This video is unavailable/,
    );
    expect(calls[1]).not.toContain('--ignore-no-formats-error');
  });

  it('takes a photo for what it is', async () => {
    const { ytDlp, calls } = makeFakeYtDlp([
      {
        exit: 'close',
        meta: {
          _type: 'video',
          extractor_key: 'Instagram',
          title: 'Video by nasa',
          channel: 'nasa',
          formats: [],
          thumbnails: [{ url: 'https://example.com/a.jpg' }],
        },
      },
    ]);
    const meta = await fetchMetadata(ytDlp, 'https://www.instagram.com/p/DWvJ_gKDaHz/');
    expect(meta.title).toBe('Photo by nasa');
    // Asking again without the photo's own flags would only fail.
    expect(calls).toHaveLength(1);
  });

  it('describes a playlist from any site without extracting every entry', async () => {
    // Regression: only YouTube `list=` links were recognized, so a feed or
    // channel was fetched in full and shown as "Unknown title".
    const { ytDlp, calls } = makeFakeYtDlp([
      {
        exit: 'close',
        meta: {
          _type: 'playlist',
          title: 'My Feed',
          playlist_count: 3,
          entries: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
        },
      },
    ]);

    const meta = await fetchMetadata(ytDlp, 'https://example.com/feed.xml');

    expect(calls[0]).toContain('--flat-playlist');
    expect(meta.title).toBe('My Feed');
    expect(meta.playlist_count).toBe(3);
  });

  it('counts the videos of a channel, not its tabs', async () => {
    const { ytDlp } = makeFakeYtDlp([
      {
        exit: 'close',
        meta: {
          _type: 'playlist',
          playlist_count: 2,
          entries: [
            { _type: 'playlist', entries: [{ id: 'a' }, { id: 'b' }] },
            { _type: 'playlist', entries: [{ id: 'c' }] },
          ],
        },
      },
    ]);

    const meta = await fetchMetadata(ytDlp, 'https://www.youtube.com/@channel');
    expect(meta.playlist_count).toBe(3);
  });

  it('handles an empty playlist', async () => {
    const { ytDlp } = makeFakeYtDlp([
      { exit: 'close', meta: { _type: 'playlist', entries: [] } },
    ]);

    const meta = await fetchMetadata(ytDlp, 'https://example.com/empty');
    expect(meta.playlist_count).toBe(0);
  });

  it('rejects with a humanized error on failure', async () => {
    const { ytDlp } = makeFakeYtDlp([
      { exit: 'error', errorMessage: 'Error code: 1\n\nStderr:\nERROR: Unsupported URL' },
    ]);

    await expect(
      fetchMetadata(ytDlp, 'https://example.com/v'),
    ).rejects.toThrow(/not supported/);
  });
});
