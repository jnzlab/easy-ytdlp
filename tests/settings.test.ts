import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildFlags } from '../src/builder.js';
import { presetsFromOptions } from '../src/options.js';
import { SettingsForm, type SettingsInput } from '../src/settings.js';
import { createTheme, readZones } from '../src/terminal.js';
import type { VideoMeta } from '../src/types.js';
import { textWidth } from '../src/ui.js';

const VIDEO = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const BARE = 'https://www.youtube.com/playlist?list=PL123';
const IN_LIST = `${VIDEO}&list=PL123`;

const format = (height: number, filesize?: number) => ({
  height,
  filesize,
  vcodec: 'av01',
  acodec: 'none',
});
const sound = { vcodec: 'none', acodec: 'opus', filesize: 3_000_000 };
const video: VideoMeta = {
  title: 'A video',
  uploader: 'Someone',
  duration: 213,
  formats: [
    sound,
    format(480, 10_000_000),
    format(1080, 31_000_000),
    format(2160, 240_000_000),
  ],
};
const playlist: VideoMeta = {
  _type: 'playlist',
  title: 'Some playlist',
  playlist_count: 4,
  entries: [
    { title: 'One', duration: 61, url: 'https://youtu.be/aaaaaaaaaaa' },
    { title: '[Private video]', url: 'https://youtu.be/bbbbbbbbbbb' },
    { title: 'Three', duration: 5, url: 'https://youtu.be/ccccccccccc' },
    { title: 'Four', duration: 9, url: 'https://youtu.be/ddddddddddd' },
  ],
};

// Marks instead of colours: [chosen], <chosen in the current row>
const plain = (text: string) => text;
const mark = (open: string, close: string) => (text: string) =>
  text.replace(/^ ?(.*?) ?$/, `${open}$1${close}`);
const theme = {
  ...createTheme(1),
  bold: plain,
  dim: plain,
  accent: plain,
  chosen: mark('[', ']'),
  active: mark('<', '>'),
  cursor: mark('{', '}'),
};

function open(url: string, meta: VideoMeta, more: Partial<SettingsInput> = {}) {
  const form = new SettingsForm({
    urls: [url],
    metas: [meta],
    outputDir: '/out',
    theme,
    ...more,
  });
  const draw = (rows = 40, columns = 76) => readZones(form.view({ rows, columns }));
  const screen = (rows?: number, columns?: number) => draw(rows, columns).lines;
  return {
    form,
    screen,
    /** Press keys by name; anything else is typed. */
    press(...names: string[]) {
      let result;
      for (const name of names) {
        const isName = /^(up|down|left|right|enter|escape|tab|shift\+tab|backspace|ctrl\+u|pagedown|end)$/;
        result = form.key(
          name === ' ' ? { name: 'space', text: ' ' } : isName.test(name) ? { name } : { name: 'text', text: name },
        );
      }
      return result;
    },
    /** Click on a text, in the line that also has `label` in it. */
    click(text: string, label = text, rows?: number) {
      const { lines, zones } = draw(rows);
      const line = lines.findIndex((l) => l.includes(text) && l.includes(label));
      const column = textWidth((lines[line] ?? '').slice(0, lines[line]?.indexOf(text)));
      const zone = zones.find((z) => z.line === line && z.from <= column && column < z.to);
      return form.key({ name: 'click', zone: zone?.id, at: zone && column - zone.from });
    },
    line: (label: string) => screen().find((line) => line.includes(label)) ?? '',
    button: () => screen().find((line) => line.includes('<enter')) ?? '',
  };
}

describe('settings for a video', () => {
  it('shows each resolution with its size, starting at 1080p', () => {
    const { screen, line, button, form } = open(VIDEO, video);

    expect(line('Quality')).toMatch(/2160p +<1080p> +480p/);
    expect(screen()[screen().indexOf(line('Quality')) + 1]).toMatch(/243 +34 +13 +MB/);
    expect(button()).toContain('Download 34 MB');
    expect(screen().join('\n')).toContain('Someone · 3:33 · youtube.com');
    expect(form.answers()).toMatchObject({
      mode: 'video',
      videoQuality: { height: 1080 },
      // Not "single": the settings are shared with any other links, and one of
      // those may be a playlist.
      playlist: { kind: 'auto' },
      outputDir: '/out',
    });
  });

  it('uses the best quality when that is chosen or nothing exceeds 1080p', () => {
    const { press, form, button } = open(VIDEO, video);
    press('left');
    expect(form.answers().videoQuality).toBe('best');
    expect(button()).toContain('Download 243 MB');

    const small = open(VIDEO, { formats: [sound, format(480, 1), format(720, 1)] });
    expect(small.form.answers().videoQuality).toBe('best');
  });

  it('leaves the sound out of the size of a video without sound', () => {
    const { press, button } = open(VIDEO, video);
    press('up', 'right', 'right');
    expect(button()).toContain('Download 31 MB');
  });

  it('adds up several links, only when every size is known', () => {
    const second = { title: 'B', formats: [sound, format(480, 7_000_000)] };
    const both = open(VIDEO, video, { urls: [VIDEO, BARE], metas: [video, second] });
    expect(both.button()).toContain('Download 44 MB');
    expect(both.screen().join('\n')).toContain('2 links');

    const unread = open(VIDEO, video, { urls: [VIDEO, BARE], metas: [video, {}] });
    expect(unread.button()).not.toContain('MB');
    expect(unread.screen().join('\n')).toContain('1 of them could not be read');
  });

  it('starts on Enter and quits on Escape', () => {
    const { press } = open(VIDEO, video);
    expect(press('enter')).toBe('start');
    expect(press('escape')).toBe('quit');
  });

  it('swaps the quality rows for sound formats', () => {
    const { press, form, screen } = open(VIDEO, video);
    press('up', 'right', 'down', 'right');
    expect(screen().join('\n')).toContain('Original, 3.0 MB');
    expect(form.answers()).toMatchObject({
      mode: 'audio',
      audioFormat: 'm4a',
      audioQuality: 'best',
      videoQuality: undefined,
      container: undefined,
    });
  });

  it('keeps file names and extras behind "more"', () => {
    const { press, form, line } = open(VIDEO, video);
    expect(line('File name')).toBe('');
    press('m', 'tab', 'tab', 'tab', 'tab', 'right', 'tab', ' ', 'right', 'right', ' ');
    expect(form.answers()).toMatchObject({
      filenamePreset: 'title-channel',
      embedThumbnail: true,
      embedMetadata: false,
      sponsorBlock: true,
    });
  });
});

describe('the folder', () => {
  it('is edited in place, and Enter only ends the typing', () => {
    const { press, form, line } = open(VIDEO, video, {
      outputDir: join(homedir(), 'Videos'),
    });
    press('tab', 'tab', 'tab');
    expect(line('Save to')).toContain('<~/Videos>');

    expect(press('/', 'm', 'enter')).toBeUndefined();
    expect(form.answers().outputDir).toBe(join(homedir(), 'Videos', 'm'));
    expect(press('enter')).toBe('start');
  });

  it('goes back to what it was on Escape, and cannot be empty', () => {
    const { press, form, screen } = open(VIDEO, video);
    press('tab', 'tab', 'tab', 'x');
    expect(press('escape')).toBeUndefined();
    expect(form.answers().outputDir).toBe('/out');

    press('ctrl+u', 'enter');
    expect(press('enter')).toBeUndefined();
    expect(screen().join('\n')).toContain('Type the folder to save to.');
  });
});

describe('settings for a playlist', () => {
  it('downloads the whole playlist by default', () => {
    // Regression: the default used to download only the first video.
    const { form, button } = open(BARE, playlist);
    expect(button()).toContain('Download 4 videos');
    expect(form.answers().playlist).toEqual({ kind: 'all' });
    expect(buildFlags(form.answers())).toContain('--yes-playlist');
  });

  it('downloads exactly the ticked videos, by their own links', () => {
    const { press, form, screen, button } = open(BARE, playlist);
    press('right');
    expect(press('enter')).toBeUndefined();
    expect(screen().join('\n')).toContain('Tick at least one video');

    press('down', ' ', 'down', 'down', ' ');
    expect(screen().join('\n')).toMatch(/■ +1 {2}One .*1:01/);
    // The private video is left out, but keeps its number.
    expect(screen().join('\n')).toMatch(/□ +3 {2}Three .*0:05/);
    expect(button()).toContain('Download 2 videos, 1:10');

    expect(press('enter')).toBe('start');
    const answers = form.answers();
    expect(answers.urls).toEqual([
      'https://youtu.be/aaaaaaaaaaa',
      'https://youtu.be/ddddddddddd',
    ]);
    expect(answers.playlist).toEqual({ kind: 'chosen', count: 2, total: 3 });
    expect(buildFlags(answers)).not.toContain('--playlist-items');
    expect(form.titles().get('https://youtu.be/ddddddddddd')).toBe('Four');
  });

  it('ticks all with "a", and leaves the list with Tab', () => {
    const { press, form, line } = open(BARE, playlist);
    press('right', 'down', 'a');
    expect(form.answers().urls).toHaveLength(3);
    press('a');
    expect(form.answers().urls).toHaveLength(0);
    press('tab', 'right');
    expect(line('Download ')).toContain('<Audio>');
  });

  it('takes a range typed as two numbers', () => {
    const { press, form, screen, button } = open(BARE, playlist);
    press('right', 'right', 'down', 'ctrl+u', '3', '-', '2', 'enter');
    expect(press('enter')).toBeUndefined();
    expect(screen().join('\n')).toContain('such as 2-5');

    press('backspace', '4', 'enter');
    expect(button()).toContain('Download videos 3-4');
    expect(press('enter')).toBe('start');
    expect(form.answers().playlist).toEqual({ kind: 'range', start: 3, stop: 4 });
  });

  it('shows no sizes, as its videos have not been opened', () => {
    const { line } = open(IN_LIST, video, { loadPlaylist: async () => playlist });
    expect(line('Quality')).toContain('2160p');

    const { press, line: after } = open(IN_LIST, video);
    press('up', 'right');
    expect(after('Quality')).toMatch(/Best +\[1080p\] +720p +480p/);
  });
});

describe('a video link that belongs to a playlist', () => {
  it('means just that video, and loads the playlist only when asked', async () => {
    const loadPlaylist = vi.fn(async () => playlist);
    const onChange = vi.fn();
    const { press, form, screen } = open(IN_LIST, video, { loadPlaylist, onChange });
    expect(form.answers().playlist).toEqual({ kind: 'single' });

    press('right');
    expect(form.answers().playlist).toEqual({ kind: 'all' });
    expect(loadPlaylist).not.toHaveBeenCalled();

    press('right');
    expect(screen().join('\n')).toContain('Opening the playlist…');
    await vi.waitFor(() => expect(onChange).toHaveBeenCalled());

    expect(loadPlaylist).toHaveBeenCalledWith(IN_LIST);
    press('down', 'down', ' ');
    expect(form.answers().urls).toEqual(['https://youtu.be/ccccccccccc']);
  });

  it('goes back to the video when the playlist cannot be opened', async () => {
    const onChange = vi.fn();
    const { press, form, screen } = open(IN_LIST, video, {
      onChange,
      loadPlaylist: async () => {
        throw new Error('offline');
      },
    });
    press('right', 'right');
    await vi.waitFor(() => expect(onChange).toHaveBeenCalled());

    expect(screen().join('\n')).toContain('Could not open the playlist: offline');
    expect(form.answers().playlist).toEqual({ kind: 'single' });
  });
});

describe('subtitles', () => {
  const withSubs: VideoMeta = { ...video, subtitles: { de: [], en: [], fr: [] } };

  it('offers what the video has, and where to put them', () => {
    const { press, form, line } = open(VIDEO, withSubs);
    expect(line('Add them')).toBe('');
    press('tab', 'tab', 'right');
    expect(form.answers().subtitles).toEqual({
      mode: 'embed',
      languages: ['en'],
      includeAutoGenerated: false,
    });
    expect(line('Add them')).toContain('[Inside the video]');

    press('right', 'right', 'down', ' ', 'down', 'down', ' ');
    expect(form.answers().subtitles.languages).toEqual(['de', 'fr']);
  });

  it('takes only the original of machine-translated captions', () => {
    const { press, form, screen } = open(VIDEO, {
      ...video,
      automatic_captions: { en: [], 'en-orig': [], fr: [] },
    });
    press('tab', 'tab', 'right', 'right');
    expect(screen().join('\n')).toContain('Original language');
    expect(form.answers().subtitles).toMatchObject({
      languages: ['.*-orig'],
      includeAutoGenerated: true,
    });
  });

  it('accepts either kind when nothing is known about the video', () => {
    const { form } = open(VIDEO, video, { given: { mode: 'subs-only' } });
    expect(form.answers().subtitles).toMatchObject({ mode: 'write', includeAutoGenerated: true });
  });
});

describe('the mouse', () => {
  it('picks an option with one click, by its name or its size', () => {
    const { click, line, button } = open(VIDEO, video);
    click('2160p');
    expect(line('Quality')).toContain('<2160p>');
    expect(button()).toContain('243 MB');
    click('13', '243');
    expect(line('Quality')).toContain('<480p>');
    click('MKV');
    expect(line('File type')).toContain('<MKV>');
    expect(line('Quality')).toContain('[480p]');
  });

  it('downloads with the button and quits with the hint', () => {
    const { click } = open(VIDEO, video);
    expect(click('Download 34 MB')).toBe('start');
    expect(click('esc quit')).toBe('quit');
  });

  it('does nothing when clicking beside things', () => {
    const { form, screen } = open(VIDEO, video);
    const before = screen();
    expect(form.key({ name: 'click' })).toBeUndefined();
    expect(screen()).toEqual(before);
  });

  it('opens what is under "more", and switches extras on and off', () => {
    const { click, form, screen } = open(VIDEO, video, { commandFor: () => 'yt-dlp …' });
    click('m more');
    const before = form.answers();
    click('Skip sponsors');
    expect(form.answers()).not.toEqual(before);
    click('Skip sponsors');
    expect(form.answers()).toEqual(before);

    click('c command');
    form.key({ name: 'wheeldown' });
    expect(screen().join('\n')).toContain('any key back');
    form.key({ name: 'click' });
    expect(screen().join('\n')).toContain('Quality');
  });

  it('puts the cursor where the folder is clicked', () => {
    const { click, press, line } = open(VIDEO, video);
    click('ut', 'Save to');
    press('X');
    expect(line('Save to')).toContain('/oX{u}t');
    click('/o', 'Save to');
    press('Y');
    expect(line('Save to')).toContain('Y{/}oXut');
    // Clicking elsewhere keeps what was typed
    click('MP4');
    expect(line('Save to')).toContain('Y/oXut');
  });

  it('ticks videos without moving the list', () => {
    const many: VideoMeta = {
      _type: 'playlist',
      title: 'Long',
      entries: Array.from({ length: 60 }, (_, i) => ({
        title: `Video ${i + 1}.`,
        duration: 60,
        url: `https://youtu.be/${String(i).padStart(11, 'a')}`,
      })),
    };
    const { click, form, screen, press } = open(BARE, many);
    const shown = () => screen(24).flatMap((l) => l.match(/Video \d+(?=\.)/) ?? []);
    click('Choose', 'Whole playlist', 24);
    click('Video 3.', 'Video 3.', 24);
    const before = shown();
    click('Video 1.', 'Video 1.', 24);
    click(`${before.at(-1)}.`, `${before.at(-1)}.`, 24);
    expect(shown()).toEqual(before);
    expect(form.answers().urls).toHaveLength(3);

    form.key({ name: 'wheeldown' });
    expect(shown()[0]).toBe('Video 4');
    form.key({ name: 'wheelup' });
    form.key({ name: 'wheelup' });
    expect(shown()).toEqual(before);
    for (let i = 0; i < 40; i++) form.key({ name: 'wheeldown' });
    expect(shown().at(-1)).toBe('Video 60');
    // The arrow keys carry on from there
    press('down');
    expect(shown().at(-1)).toBe('Video 60');
  });
});

describe('command-line options', () => {
  it('are filled in and can still be changed', () => {
    const { press, form } = open(BARE, playlist, {
      given: presetsFromOptions({
        mode: 'video',
        quality: '1440',
        container: 'mkv',
        subs: 'write',
        subLangs: 'en,es',
        playlistRange: '2:3',
        filename: 'title-date',
        embedMetadata: true,
      }),
    });
    expect(form.answers()).toMatchObject({
      videoQuality: { height: 1440 },
      container: 'mkv',
      subtitles: { mode: 'write', languages: ['en', 'es'], includeAutoGenerated: true },
      playlist: { kind: 'range', start: 2, stop: 3 },
      filenamePreset: 'title-date',
      embedMetadata: true,
    });
    press('left', 'left');
    expect(form.answers().playlist).toEqual({ kind: 'all' });
  });

  it('means the best quality when asking for more than there is', () => {
    const { form } = open(VIDEO, video, { given: { videoQuality: { height: 4320 } } });
    expect(form.answers().videoQuality).toBe('best');
  });
});

describe('settings for a photo', () => {
  const POST = 'https://www.instagram.com/p/DWvJ_gKDaHz/';
  const photo: VideoMeta = {
    extractor_key: 'Instagram',
    title: 'Photo by nasa',
    uploader: 'NASA',
    formats: [],
    thumbnails: [{ url: 'https://example.com/a.jpg' }],
  };

  it('asks nothing that only makes sense for a video', () => {
    const { screen, press, button, line, form } = open(POST, photo, { given: { mode: 'audio' } });
    expect(screen().join('\n')).toContain('NASA · 1 photo · instagram.com');
    expect(button()).toContain('Download 1 photo');
    expect(line('File name')).toContain('<Title>');
    expect(screen().join('\n')).not.toMatch(/Quality|Subtitles|Extras|Audio/);
    expect(form.answers().posts![POST]).toMatchObject([{ kind: 'photo', names: ['Photo by nasa'] }]);
    expect(press('enter')).toBe('start');
  });

  it('keeps the video settings when another link needs them', () => {
    const { line, form } = open(POST, photo, { urls: [POST, VIDEO], metas: [photo, video] });
    expect(line('Quality')).toContain('1080p');
    expect(form.answers().posts![POST]).toHaveLength(1);
    expect(form.answers().posts![VIDEO]).toBeUndefined();
  });
});

describe('settings for a post with several items', () => {
  const POST = 'https://www.instagram.com/p/DWrtIcnDAFU/';
  const base = { extractor_key: 'Instagram', title: 'Video by nasa' };
  const picture = { ...base, formats: [], thumbnails: [{}] };
  const clip = (height: number) => ({ ...base, formats: [format(height)] });
  const post = (...entries: VideoMeta[]): VideoMeta => ({
    _type: 'playlist',
    title: 'Post by nasa',
    uploader: 'NASA',
    entries,
  });
  const mixed = post(picture, clip(720), picture, clip(480));
  const parts = (form: SettingsForm) =>
    form.answers().posts![POST]!.map(({ kind, positions }) => [kind, positions]);

  it('lists everything right away, ticked', () => {
    const { screen, press, button, line, form } = open(POST, mixed);
    expect(screen().join('\n')).toContain('NASA · 2 photos, 2 videos · instagram.com');
    expect(line('Items')).toMatch(/▸ Items +■ < +1  Photo/);
    expect(line('2  Video')).toMatch(/■ .*720p/);
    expect(button()).toContain('Download 2 photos, 2 videos');
    expect(line('Quality')).toMatch(/720p.*480p/);
    expect(parts(form)).toEqual([
      ['photo', [1, 3]],
      ['video', [2, 4]],
    ]);
    expect(press('enter')).toBe('start');
  });

  it('gets only what stays ticked', () => {
    const { press, click, button, form, screen } = open(POST, mixed);
    press(' ', 'down', ' ');
    click('4  Video');
    expect(button()).toContain('Download 1 photo>');
    expect(parts(form)).toEqual([['photo', [3]]]);
    expect(form.answers().urls).toEqual([POST]);
    // The settings for videos stay put while nothing needs them
    expect(screen().join('\n')).toContain('720p');

    click('3  Photo');
    expect(press('enter')).toBeUndefined();
    expect(screen().join('\n')).toContain('Tick at least one');
    press('a');
    expect(button()).toContain('Download 2 photos, 2 videos');
  });

  it('starts with what the options ask for', () => {
    const ticked = (given: SettingsInput['given']) => parts(open(POST, mixed, { given }).form);
    expect(ticked({ mode: 'audio' })).toEqual([['video', [2, 4]]]);
    expect(ticked({ playlist: { kind: 'range', start: 3, stop: 4 } })).toEqual([
      ['photo', [3]],
      ['video', [4]],
    ]);
    expect(ticked({ playlist: { kind: 'single' } })).toEqual([['photo', [1]]]);
  });

  it('shows no video settings for photos alone', () => {
    const { screen, line, form } = open(POST, post(picture, picture));
    expect(line('Photos')).toContain('1  Photo');
    expect(screen().join('\n')).not.toMatch(/Quality|Subtitles/);
    expect(parts(form)).toEqual([['photo', undefined]]);
  });

  it('takes all of every post when there are several links', () => {
    const other = 'https://www.instagram.com/p/other/';
    const { screen, button, form } = open(POST, mixed, {
      urls: [POST, other],
      metas: [mixed, post(picture, picture)],
    });
    expect(screen().join('\n')).toContain('Post by nasa · 2 photos, 2 videos');
    expect(screen().join('\n')).not.toContain('■');
    expect(button()).toContain('Download 4 photos, 2 videos');
    expect(form.answers().posts![other]).toMatchObject([{ kind: 'photo', positions: undefined }]);
  });

  it('fits any window', () => {
    const { press, screen } = open(POST, post(...Array.from({ length: 10 }, () => [picture, clip(720)]).flat()));
    press('m');
    for (const [rows, columns] of [[12, 40], [23, 76], [50, 100]] as const) {
      for (let i = 0; i < 9; i++) {
        const lines = screen(rows, columns);
        expect(lines.length).toBeLessThanOrEqual(rows);
        expect(lines.filter((line) => textWidth(line) > columns)).toEqual([]);
        expect(lines.join('\n')).toMatch(/▸|<.*(?:Photo|Video)/);
        press('tab');
      }
      press(...Array.from({ length: 9 }, () => 'shift+tab'));
    }
  });
});

describe('the drawing', () => {
  it('fits any window', () => {
    const long: VideoMeta = {
      ...playlist,
      title: 'タイトル '.repeat(30),
      playlist_count: 60,
      entries: Array.from({ length: 60 }, (_, i) => ({
        title: `${'長いタイトル'.repeat(12)} ${i}`,
        duration: 5000,
        url: `https://example.com/${i}`,
      })),
    };
    for (const [rows, columns] of [[12, 40], [23, 76], [50, 100]] as const) {
      const { press, screen } = open(BARE, long);
      press('m', 'right', 'down', 'pagedown', ' ', 'end');
      for (let i = 0; i < 8; i++) {
        const lines = screen(rows, columns);
        expect(lines.length).toBeLessThanOrEqual(rows);
        expect(lines.filter((line) => textWidth(line) > columns)).toEqual([]);
        // The current row is always in view.
        expect(lines.join('\n')).toMatch(/▸|<.*長/);
        press('tab');
      }
    }
  });

  it('does not let a title control the terminal', () => {
    const { screen } = open(VIDEO, { ...video, title: 'Evil\x1b[2Jtitle' });
    expect(screen().join('\n')).not.toContain('\x1b');
  });

  it('shows the yt-dlp command on request', () => {
    const { press, screen } = open(VIDEO, video, {
      commandFor: (answers) => `yt-dlp ${answers.urls[0]}`,
    });
    press('m', 'c');
    expect(screen().join('\n')).toContain(`yt-dlp ${VIDEO}`);
    press('escape');
    expect(screen().join('\n')).toContain('Quality');
  });
});
