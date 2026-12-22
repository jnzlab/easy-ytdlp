import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoMeta } from '../src/types.js';

// Every prompt answers with its default, i.e. the user pressing Enter through
// the whole wizard (including "Customize advanced options?" → No).
vi.mock('@clack/prompts', () => ({
  select: vi.fn(
    async (opts: { initialValue?: unknown; options: { value: unknown }[] }) =>
      opts.initialValue ?? opts.options[0]!.value,
  ),
  text: vi.fn(async (opts: { initialValue?: string }) => opts.initialValue ?? ''),
  confirm: vi.fn(async (opts: { initialValue?: boolean }) => opts.initialValue ?? false),
  multiselect: vi.fn(
    async (opts: { initialValues?: unknown[] }) => opts.initialValues ?? [],
  ),
  isCancel: vi.fn(() => false),
  cancel: vi.fn(),
  spinner: vi.fn(() => ({ start: vi.fn(), stop: vi.fn(), message: vi.fn() })),
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('../src/preferences.js', () => ({
  loadPreferences: vi.fn(async () => ({ outputDir: '/out' })),
  savePreferences: vi.fn(async () => {}),
}));
vi.mock('../src/ui.js', async (original) => ({
  ...(await original<typeof import('../src/ui.js')>()),
  showNote: vi.fn(),
}));

const p = await import('@clack/prompts');
const { askQuestions } = await import('../src/questions.js');
const { buildFlags } = await import('../src/builder.js');
const { presetsFromOptions } = await import('../src/options.js');
const { savePreferences } = await import('../src/preferences.js');

const BARE = 'https://www.youtube.com/playlist?list=PL123';
const IN_LIST = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123';
const VIDEO = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

const playlistMeta: VideoMeta = {
  _type: 'playlist',
  title: 'Some playlist',
  playlist_count: 8,
};

function promptMessages(): string[] {
  return vi.mocked(p.select).mock.calls.map(([opts]) => String(opts.message));
}

describe('askQuestions playlist scope', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('downloads the whole playlist for a bare playlist link with all defaults', async () => {
    // Regression: the scope question lived under "Customize advanced
    // options?", so declining it pinned the download to `--playlist-items 1`.
    const answers = await askQuestions(BARE, playlistMeta);

    expect(promptMessages()).toContain(
      'This is a playlist (8 videos). What should we download?',
    );
    expect(answers.playlist).toEqual({ kind: 'all' });

    const flags = buildFlags(answers);
    expect(flags).toContain('--yes-playlist');
    expect(flags).not.toContain('--playlist-items');
  });

  it('defaults to just the video for a watch link that carries a list', async () => {
    const answers = await askQuestions(IN_LIST, {});

    expect(promptMessages()).toContain(
      'This video is part of a playlist. What should we download?',
    );
    expect(answers.playlist).toEqual({ kind: 'single' });
    expect(buildFlags(answers)).toContain('--no-playlist');
  });

  it('does not ask about playlists for a plain video', async () => {
    const answers = await askQuestions(VIDEO, {});

    expect(promptMessages().some((m) => /playlist/i.test(m))).toBe(false);
    // Not "single": these settings are shared with any other URLs in the run,
    // and one of those may be a playlist.
    expect(answers.playlist).toEqual({ kind: 'auto' });
  });
});

describe('choosing videos from a playlist', () => {
  const list: VideoMeta = {
    _type: 'playlist',
    title: 'Some playlist',
    playlist_count: 4,
    entries: [
      { title: 'One', duration: 61, url: 'https://youtu.be/aaaaaaaaaaa' },
      { title: '[Private video]', url: 'https://youtu.be/bbbbbbbbbbb' },
      { title: 'Three', duration: 5, url: 'https://youtu.be/ccccccccccc' },
      { title: 'Four', url: 'https://youtu.be/ddddddddddd' },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('downloads exactly the ticked videos, by their own links', async () => {
    vi.mocked(p.select).mockResolvedValueOnce('choose');
    vi.mocked(p.multiselect).mockResolvedValueOnce(['1', '4']);

    const answers = await askQuestions(BARE, list);

    const { options } = vi.mocked(p.multiselect).mock.calls[0]![0];
    expect(options.map((o) => (o as { label: string }).label)).toEqual([
      '1. One · 1m 1s',
      '3. Three · 5s',
      '4. Four',
    ]);
    expect(answers.urls).toEqual([
      'https://youtu.be/aaaaaaaaaaa',
      'https://youtu.be/ddddddddddd',
    ]);
    expect(answers.playlist).toEqual({ kind: 'chosen', count: 2, total: 3 });
    expect(buildFlags(answers)).not.toContain('--playlist-items');
  });

  it('lists the playlist behind a video link only when asked to', async () => {
    const fetchMeta = vi.fn(async () => list);
    await askQuestions(IN_LIST, {}, {}, { fetchMeta });
    expect(fetchMeta).not.toHaveBeenCalled();

    vi.mocked(p.select).mockResolvedValueOnce('choose');
    vi.mocked(p.multiselect).mockResolvedValueOnce(['3']);
    const answers = await askQuestions(IN_LIST, {}, {}, { fetchMeta });

    expect(fetchMeta).toHaveBeenCalledWith(IN_LIST, { wholePlaylist: true });
    expect(answers.urls).toEqual(['https://youtu.be/ccccccccccc']);
  });

  it('asks again when the playlist cannot be loaded', async () => {
    vi.mocked(p.select).mockResolvedValueOnce('choose');
    const answers = await askQuestions(IN_LIST, {}, {}, {
      fetchMeta: async () => {
        throw new Error('offline');
      },
    });

    expect(p.log.error).toHaveBeenCalledWith('offline');
    expect(answers.playlist).toEqual({ kind: 'single' });
  });
});

describe('sizes in the quality question', () => {
  const VIDEO = 'https://youtu.be/aaaaaaaaaaa';
  const format = (height: number, filesize?: number) => ({
    height,
    filesize,
    vcodec: 'av01',
    acodec: 'none',
  });
  const audio = { vcodec: 'none', acodec: 'opus', filesize: 3_000_000 };
  const meta: VideoMeta = {
    formats: [audio, format(720, 17_000_000), format(2160, 240_000_000)],
  };
  const labels = () =>
    vi
      .mocked(p.select)
      .mock.calls.find(([o]) => o.message.startsWith('Video quality?'))![0]
      .options.map((o) => (o as { label: string }).label);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists each resolution with its size', async () => {
    const answers = await askQuestions(VIDEO, meta);
    expect(labels()).toEqual(['2160p  243 MB  (best)', '720p    20 MB']);
    expect(answers.videoQuality).toBe('best');

    vi.mocked(p.select).mockResolvedValueOnce('video').mockResolvedValueOnce('720');
    expect((await askQuestions(VIDEO, meta)).videoQuality).toEqual({ height: 720 });
  });

  it('adds up several videos, and only when all sizes are known', async () => {
    const small: VideoMeta = { formats: [audio, format(720, 7_000_000)] };
    await askQuestions(VIDEO, meta, {}, { all: [meta, small] });
    expect(labels()).toEqual(['2160p  253 MB  (best)', '720p    30 MB']);

    vi.clearAllMocks();
    await askQuestions(VIDEO, meta, {}, { all: [meta, {}] });
    expect(labels()).toEqual(['2160p  (best)', '720p']);
  });

  it('shows no sizes for a playlist, whose other videos are unknown', async () => {
    await askQuestions(IN_LIST, meta, { playlist: { kind: 'all' } });
    expect(labels()).toContain('Up to 1080p');
  });
});

describe('askQuestions with command-line options', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('skips the questions the options answer', async () => {
    // Regression: every option except --show-command was ignored without --yes.
    const given = presetsFromOptions({
      mode: 'audio',
      audioFormat: 'opus',
      output: '/music',
      playlistRange: '2:3',
      embedMetadata: true,
    });
    const answers = await askQuestions(BARE, playlistMeta, given);

    expect(answers).toMatchObject({
      mode: 'audio',
      audioFormat: 'opus',
      outputDir: '/music',
      playlist: { kind: 'range', start: 2, stop: 3 },
      embedMetadata: true,
    });
    // Only what was left open is asked.
    expect(promptMessages()).toEqual(['Audio quality?']);
    expect(p.text).not.toHaveBeenCalled();
    // A one-off --output does not replace the remembered folder.
    expect(savePreferences).not.toHaveBeenCalled();
  });

  it('keeps the given options when customizing the rest', async () => {
    vi.mocked(p.confirm).mockResolvedValueOnce(true); // customize: yes
    const given = presetsFromOptions({
      quality: '720',
      container: 'mkv',
      subs: 'embed',
      subLangs: 'en',
      sponsorblock: true,
    });
    const answers = await askQuestions(VIDEO, {}, given);

    expect(answers).toMatchObject({
      videoQuality: '720',
      container: 'mkv',
      subtitles: { mode: 'embed', languages: ['en'], includeAutoGenerated: true },
      sponsorBlock: true,
    });
    expect(promptMessages()).toEqual([
      'What do you want to download?',
      'Filename style?',
    ]);
  });
});
