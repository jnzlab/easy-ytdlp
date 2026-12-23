import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildFlags } from '../src/builder.js';
import { answersFromOptions } from '../src/options.js';
import { countItems, jobsFor, postItems, postParts, wantedItems } from '../src/post.js';
import { DownloadProgress } from '../src/progress.js';
import { checkPhoto, downloadAndReport } from '../src/run.js';
import { createTheme } from '../src/terminal.js';
import type { Answers, VideoMeta } from '../src/types.js';
import { makeFakeYtDlp } from './fake-yt-dlp.js';

const POST = 'https://www.instagram.com/p/DWrtIcnDAFU/';
const base = { extractor_key: 'Instagram', title: 'Video by nasa', channel: 'nasa' };
const photo: VideoMeta = {
  ...base,
  formats: [],
  thumbnails: [{ url: 'https://example.com/a.jpg' }],
};
const video: VideoMeta = {
  ...base,
  formats: [{ height: 1280, width: 720, vcodec: 'avc1', acodec: 'none' }],
  thumbnails: [{ url: 'https://example.com/b.jpg' }],
};
const post = (...entries: VideoMeta[]): VideoMeta => ({
  ...base,
  _type: 'playlist',
  title: 'Post by nasa',
  entries,
});

/** Answers of a `--yes` run for one post. */
function answersFor(meta: VideoMeta, options: Parameters<typeof answersFromOptions>[1] = {}): Answers {
  const answers = answersFromOptions([POST], { output: '/out', ...options });
  const items = postItems(meta);
  return { ...answers, posts: { [POST]: postParts(items, wantedItems(items, answers)) } };
}
const commands = (answers: Answers) =>
  jobsFor(answers).map(({ url, part }) => buildFlags({ ...answers, urls: [url] }, part).join(' '));

describe('postItems', () => {
  it('sees the photos and videos of a post', () => {
    expect(postItems(photo).map((item) => item.kind)).toEqual(['photo']);
    const items = postItems(post(photo, video, photo));
    expect(items.map((item) => [item.position, item.kind])).toEqual([
      [1, 'photo'],
      [2, 'video'],
      [3, 'photo'],
    ]);
    expect(countItems(items)).toBe('2 photos, 1 video');
  });

  it('leaves videos and playlists alone', () => {
    expect(postItems(video)).toEqual([]);
    expect(postItems({})).toEqual([]);
    expect(postItems({ _type: 'playlist', entries: [] })).toEqual([]);
    // Listed by link only, as for a YouTube playlist
    const listed = { _type: 'url', url: 'https://youtu.be/a', title: 'A' };
    expect(postItems({ _type: 'playlist', entries: [listed, listed] })).toEqual([]);
    // A video that is gone has no formats either
    expect(postItems({ extractor_key: 'Youtube', formats: [], thumbnails: [{}] })).toEqual([]);
  });

  it('keeps titles that tell items apart', () => {
    const items = postItems(post({ ...video, title: 'Launch #1' }, { ...video, title: 'Launch #2' }));
    expect(postParts(items, items)).toEqual([
      { kind: 'video', names: ['Launch #1', 'Launch #2'], positions: undefined, isNumbered: false },
    ]);
  });
});

describe('getting a post', () => {
  it('gets a photo in full size', () => {
    const [command, ...rest] = commands(answersFor({ ...photo, title: 'Photo by nasa' }));
    expect(rest).toEqual([]);
    expect(command).toContain('--ignore-no-formats-error --skip-download --write-thumbnail');
    expect(command).toContain('-o Photo by %(channel,uploader)s %(id)s.%(ext)s');
    expect(command).not.toMatch(/ -f | -I /);
  });

  it('takes a run each for photos and videos, and numbers the files', () => {
    const [photos, videos, ...rest] = commands(answersFor(post(photo, video, photo)));
    expect(rest).toEqual([]);
    expect(photos).toContain('-I 1,3');
    expect(photos).toContain('Photo by %(channel,uploader)s %(playlist_id)s-%(playlist_index)02d.');
    expect(videos).toContain('-I 2 ');
    expect(videos).toContain('-f bv*+ba/b');
    expect(videos).toContain('%(title)s %(playlist_id)s-%(playlist_index)02d%(height& [{}p]|)s.');
  });

  it('follows the options', () => {
    const mixed = post(photo, video, photo, video);
    expect(commands(answersFor(mixed, { mode: 'audio' }))).toEqual([
      expect.stringMatching(/^-x .*-I 2,4 /),
    ]);
    expect(commands(answersFor(mixed, { playlistRange: '3:9' }))).toEqual([
      expect.stringContaining('-I 3 '),
      expect.stringContaining('-I 4 '),
    ]);
    expect(commands(answersFor(mixed, { playlist: 'single' }))).toEqual([
      expect.stringMatching(/--write-thumbnail --no-overwrites -I 1 /),
    ]);
    expect(commands(answersFor(photo, { playlistRange: '3:9' }))[0]).toContain('--write-thumbnail');
    // Nothing to get: yt-dlp runs as usual and says why.
    expect(commands(answersFor(photo, { mode: 'audio' }))).toEqual([expect.stringMatching(/^-x /)]);
  });
});

describe('files of photos', () => {
  let folder = '';
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'easy-ytdlp-'));
  });
  afterEach(() => rmSync(folder, { recursive: true }));
  const save = (name: string, start: string) => {
    const path = join(folder, name);
    writeFileSync(path, Buffer.from(start.padEnd(100), 'latin1'));
    return path;
  };

  it('are named after what they really are', () => {
    const jpeg = '\xff\xd8\xff';
    expect(checkPhoto(save('a.b 1.heic', jpeg), Date.now()).path).toBe(join(folder, 'a.b 1.jpg'));
    expect(checkPhoto(save('2.jpg', 'RIFF1234WEBP'), Date.now()).path).toBe(join(folder, '2.webp'));
    expect(checkPhoto(save('3.jpg', jpeg), Date.now())).toEqual({
      type: 'saved',
      path: join(folder, '3.jpg'),
      bytes: 100,
      isOld: false,
    });
    expect(checkPhoto(save('4.heic', 'who knows'), Date.now()).path).toBe(join(folder, '4.heic'));
    expect(readdirSync(folder).sort()).toEqual(['2.webp', '3.jpg', '4.heic', 'a.b 1.jpg']);
  });

  it('are told apart from ones that were there before', () => {
    const path = save('old.jpg', '\xff\xd8\xff');
    utimesSync(path, 1e9, 1e9);
    expect(checkPhoto(path, Date.now()).isOld).toBe(true);
  });

  describe('when downloading', () => {
    let printed = '';
    beforeEach(() => {
      printed = '';
      for (const method of ['log', 'error'] as const) {
        vi.spyOn(console, method).mockImplementation((text: string) => void (printed += `${text}\n`));
      }
    });

    it('are listed next to the videos', async () => {
      const paths = [save('1.jpg', '\xff\xd8\xff'), save('3.jpg', '\xff\xd8\xff')];
      const { ytDlp } = makeFakeYtDlp([
        { exit: 'close', stdout: paths.map((path) => `easy-ytdlp:video {}\n${path}`).join('\n') },
        { exit: 'close', stdout: 'easy-ytdlp:video {}\neasy-ytdlp:progress {}\n/out/2.mp4' },
      ]);
      expect(await downloadAndReport(ytDlp, answersFor(post(photo, video, photo)))).toBe(true);
      expect(printed).toContain('Downloading Photo 1\nDownloading Photo 3\nDownloading Video 2');
      expect(printed).toContain('Saved 3 files to /out');
      expect(printed).not.toContain('already there');
    });

    it('are downloaded without visiting Instagram again', async () => {
      const path = save('1.jpg', '\xff\xd8\xff');
      const scenario = { exit: 'close' as const, stdout: `easy-ytdlp:video {}\n${path}` };
      const answers = answersFor(photo);
      const thumbnails = [{ id: '0', url: 'https://example.com/a.jpg' }];
      const meta = { ...photo, uploader: 'Egg 🥚', thumbnails, epoch: Date.now() / 1000 };
      const run = async (known: VideoMeta) => {
        const { ytDlp, calls, inputs } = makeFakeYtDlp([scenario]);
        await downloadAndReport(ytDlp, answers, { metas: new Map([[POST, known]]) });
        return { args: calls[0]!, input: inputs[0]! };
      };

      const { args, input } = await run({ ...meta, requested_downloads: [] } as VideoMeta);
      expect(args.slice(-2)).toEqual(['--load-info-json', '-']);
      expect(args).not.toContain(POST);
      expect(input).toMatch(/^[\x20-\x7e]+$/);
      expect(JSON.parse(input)).toEqual({
        ...meta,
        thumbnails: [{ url: 'https://example.com/a.jpg' }],
      });

      // Too long ago: the addresses of the files may have expired.
      const late = await run({ ...meta, epoch: meta.epoch - 5000 });
      expect(late.args).toContain(POST);
      expect(late.input).toBe('');
    });

    it('are tried again with the link when their addresses fail', async () => {
      const path = save('1.jpg', '\xff\xd8\xff');
      const { ytDlp, calls } = makeFakeYtDlp([
        { exit: 'close', stdout: 'easy-ytdlp:video {}\nNA' },
        { exit: 'close', stdout: `easy-ytdlp:video {}\n${path}` },
      ]);
      const metas = new Map([[POST, { ...photo, epoch: Date.now() / 1000 }]]);
      expect(await downloadAndReport(ytDlp, answersFor(photo), { metas })).toBe(true);
      expect(calls.map((args) => args.includes(POST))).toEqual([false, true]);
      expect(printed).toContain(`${path}`);
      expect(printed).not.toMatch(/could not|already there/);

      // Asking again would not change this.
      const none = makeFakeYtDlp([
        { exit: 'error', errorMessage: 'ERROR: [Instagram] x: There is no video in this post' },
      ]);
      const audio = answersFor(photo, { mode: 'audio' });
      expect(await downloadAndReport(none.ytDlp, audio, { metas })).toBe(false);
      expect(none.calls).toHaveLength(1);
      expect(printed).toContain('only has photos');
    });

    it('are missed when yt-dlp could not get them', async () => {
      const path = save('1.jpg', '\xff\xd8\xff');
      const { ytDlp } = makeFakeYtDlp([
        { exit: 'close', stdout: `easy-ytdlp:video {}\n${path}\neasy-ytdlp:video {}\nNA` },
      ]);
      expect(await downloadAndReport(ytDlp, answersFor(post(photo, photo)))).toBe(false);
      expect(printed).toContain('One photo could not be downloaded');
      expect(printed).toContain('Saved 1, but not everything');
    });

    it('say only once why the post could not be read', async () => {
      const { ytDlp } = makeFakeYtDlp([{ exit: 'error', errorMessage: 'ERROR: rate-limit' }]);
      expect(await downloadAndReport(ytDlp, answersFor(post(photo, video)))).toBe(false);
      expect(printed.match(/limiting your connection/g)).toHaveLength(1);
    });
  });
});

describe('progress of a post', () => {
  it('names every item from the start', () => {
    const plain = (text: string) => text;
    const theme = { ...createTheme(1), bold: plain, dim: plain, accent: plain, bad: plain, chosen: plain };
    const progress = new DownloadProgress(
      { jobs: jobsFor(answersFor(post(photo, video, photo))), heading: 'Post by nasa', details: 'x' },
      theme,
    );
    const text = () => progress.view({ rows: 40, columns: 76 }).join('\n');
    progress.start(0);
    expect(text()).toContain('2 photos, 1 video · x');
    expect(text()).toMatch(/▸ Photo 1[^]*Photo 3 +waiting[^]*Video 2 +waiting/);

    progress.handle({ type: 'video', title: 'Video by nasa', count: 2 });
    progress.handle({ type: 'saved', path: '/1.jpg', isOld: false, bytes: 90_000 });
    progress.handle({ type: 'video', title: 'Video by nasa', count: 2 });
    expect(text()).toMatch(/✓ Photo 1 +90 KB[^]*▸ Photo 3/);
    progress.end(false);
    progress.start(1);
    expect(text()).toMatch(/✗ Photo 3 +failed[^]*▸ Video 2/);
    expect(text()).toContain('1 of 3 done  1 failed');
  });
});
