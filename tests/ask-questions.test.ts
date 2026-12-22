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
  multiselect: vi.fn(async () => []),
  isCancel: vi.fn(() => false),
  cancel: vi.fn(),
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('../src/preferences.js', () => ({
  loadPreferences: vi.fn(async () => ({ outputDir: '/out' })),
  savePreferences: vi.fn(async () => {}),
}));
vi.mock('../src/ui.js', () => ({ showNote: vi.fn() }));

const p = await import('@clack/prompts');
const { askQuestions } = await import('../src/questions.js');
const { buildFlags } = await import('../src/builder.js');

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
