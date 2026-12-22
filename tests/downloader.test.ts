import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  fetchMetadata,
  runDownload,
} from '../src/downloader.js';
import type { YTDlpWrapInstance } from '../src/yt-dlp-wrap.js';
import { makeFakeYtDlp } from './fake-yt-dlp.js';

describe('runDownload', () => {
  it('collects filepaths from stdout and resolves on close', async () => {
    const { ytDlp, calls } = makeFakeYtDlp([
      { exit: 'close', code: 0, stdout: '/tmp/downloads/video.mp4' },
    ]);

    const result = await runDownload(ytDlp, [
      '--no-playlist',
      'https://example.com/v',
    ]);

    expect(result.filepaths).toEqual(['/tmp/downloads/video.mp4']);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('https://example.com/v');
    // --print silences yt-dlp's own post-processing lines
    expect(calls[0]!.some((arg) => arg.startsWith('postprocess:'))).toBe(true);
  });

  it('collects paths that contain the word "error"', async () => {
    const path = '/tmp/downloads/Trial and Error.mp4';
    const { ytDlp } = makeFakeYtDlp([
      { exit: 'close', stdout: `[download] 100% of 1.00MiB in 00:01\n${path}` },
    ]);

    const result = await runDownload(ytDlp, ['https://example.com/v']);
    expect(result.filepaths).toEqual([path]);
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

describe('Ctrl+C during a download', () => {
  it('stops yt-dlp and exits, leaving no signal handlers behind', async () => {
    const before = process.listenerCount('SIGINT');
    const kill = vi.fn();
    const emitter = Object.assign(new EventEmitter(), { ytDlpProcess: { kill } });
    const ytDlp = { exec: () => emitter } as unknown as YTDlpWrapInstance;
    const exit = vi.spyOn(process, 'exit').mockReturnValue(undefined as never);

    const download = runDownload(ytDlp, ['https://example.com/v']);
    const handler = process.listeners('SIGINT').at(-1) as (s: string) => void;
    handler('SIGINT');

    expect(kill).toHaveBeenCalledWith('SIGINT');
    expect(exit).toHaveBeenCalledWith(130);
    expect(process.listenerCount('SIGINT')).toBe(before);

    emitter.emit('close', 0);
    await download;
    exit.mockRestore();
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

    const result = await runDownload(ytDlp, ['https://example.com/list']);

    expect(result.filepaths).toEqual(['/out/one.mp4', '/out/three.mp4']);
    expect(result.error).toMatch(/unavailable/);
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
