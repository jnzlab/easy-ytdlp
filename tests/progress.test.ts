import { describe, expect, it } from 'vitest';
import type { DownloadEvent } from '../src/downloader.js';
import { DownloadProgress } from '../src/progress.js';
import { createTheme } from '../src/terminal.js';
import { textWidth } from '../src/ui.js';

const plain = (text: string) => text;
const theme = { ...createTheme(1), bold: plain, dim: plain, accent: plain, bad: plain, chosen: plain };
const MB = 1_000_000;

function run(urls: string[], heading?: string) {
  const titles = new Map(urls.map((url) => [url, `Title ${url}`]));
  const progress = new DownloadProgress({ jobs: urls.map((url) => ({ url })), titles, heading, details: '1080p · to ~/x' }, theme);
  return {
    progress,
    send: (...events: DownloadEvent[]) => events.forEach((event) => progress.handle(event)),
    screen: (rows = 40, columns = 76) => progress.view({ rows, columns }),
    text: () => progress.view({ rows: 40, columns: 76 }).join('\n'),
  };
}

describe('DownloadProgress', () => {
  it('counts picture and sound as one download', () => {
    const { progress, send, text } = run(['a']);
    progress.start(0);
    expect(text()).toContain('Starting…');

    // Subtitles come first and are not part of the video's size
    send({ type: 'progress', downloaded: 4000, total: 4000 });
    expect(text()).toContain('Starting…');

    send({ type: 'video', title: 'A video', bytes: 34 * MB });
    send({ type: 'progress', downloaded: 17 * MB, total: 31 * MB, speed: 4.2 * MB });
    expect(text()).toMatch(/50% +17 of 34 MB · 4\.2 MB\/s · 5s left/);

    send({ type: 'stream-done', bytes: 31 * MB });
    send({ type: 'progress', downloaded: 1 * MB, total: 3 * MB, speed: MB / 100 });
    expect(text()).toMatch(/94% +32 of 34 MB · 10 KB\/s · 3:20 left/);

    send({ type: 'stream-done', bytes: 3 * MB }, { type: 'step', label: 'Joining…' });
    expect(text()).toMatch(/100% +Joining…/);
  });

  it('keeps the total sensible when the size was underestimated or unknown', () => {
    const { progress, send, text } = run(['a']);
    progress.start(0);
    send({ type: 'video', bytes: 10 * MB }, { type: 'progress', downloaded: 12 * MB });
    expect(text()).toContain('12 of 12 MB');

    const unknown = run(['a']);
    unknown.progress.start(0);
    unknown.send({ type: 'video' }, { type: 'progress', downloaded: 12 * MB, speed: MB });
    expect(unknown.text()).toMatch(/0% +12 MB · 1\.0 MB\/s/);
  });

  it('shows several links with what is done and what is next', () => {
    const { progress, send, text } = run(['a', 'b', 'c', 'd'], 'A playlist');
    progress.start(0);
    send({ type: 'video', bytes: 5 * MB }, { type: 'stream-done' , bytes: 5 * MB });
    send({ type: 'saved', path: '/x' });
    progress.end(true);
    progress.start(1);
    progress.end(false);
    progress.start(2);
    send({ type: 'video', title: 'Real title', bytes: 9 * MB });

    expect(text()).toContain('A playlist\n4 videos · 1080p · to ~/x');
    expect(text()).toMatch(/✓ Title a +5\.0 MB/);
    expect(text()).toMatch(/✗ Title b +failed/);
    expect(text()).toContain('▸ Real title');
    expect(text()).toMatch(/Title d +waiting/);
    expect(text()).toContain('1 of 4 done  1 failed');
  });

  it('names a single video picked from a playlist', () => {
    const { progress, send, text } = run(['a'], 'A playlist');
    progress.start(0);
    send({ type: 'video', title: 'The one picked' });
    expect(text()).toContain('The one picked');
    expect(text()).not.toContain('A playlist');
  });

  it('says how many videos there are once', () => {
    const { text } = run(['a', 'b']);
    expect(text().match(/2 videos/g)).toHaveLength(1);
  });

  it('follows a playlist whose videos turn up one by one', () => {
    const { progress, send, text } = run(['list']);
    progress.start(0);
    send({ type: 'video', title: 'One', count: 3 }, { type: 'saved', path: '/1' });
    expect(text()).toContain('Getting the next video…');
    send({ type: 'video', title: 'Two', count: 3 });
    expect(text()).not.toContain('Getting the next video…');
    expect(text()).toMatch(/✓ One +already there/);
    expect(text()).toContain('▸ Two');
    expect(text()).toContain('and 1 more');
    expect(text()).toContain('1 of 3 done');
  });

  it('tells a file found in the folder from a new one', () => {
    const { progress, send, text } = run(['a', 'b']);
    for (const [i, isOld] of [true, false].entries()) {
      progress.start(i);
      send({ type: 'video' }, { type: 'stream-done', bytes: MB, isOld }, { type: 'saved', path: '/x' });
      progress.end(true);
    }
    expect(text()).toMatch(/Title a +already there[^]*Title b +(?!already)/);
  });

  it('fits any window, and always shows the current video', () => {
    const urls = Array.from({ length: 60 }, (_, i) => `${'長い'.repeat(40)}${i}`);
    for (const at of [0, 30, 59]) {
      const { progress, send, screen } = run(urls);
      for (let i = 0; i <= at; i++) {
        progress.start(i);
        send({ type: 'video', title: `Video ${i}`, bytes: MB });
        if (i < at) progress.end(true);
      }
      for (const [rows, columns] of [[20, 40], [23, 76], [50, 100]] as const) {
        const lines = screen(rows, columns);
        expect(lines.length).toBeLessThanOrEqual(rows);
        expect(lines.filter((line) => textWidth(line) > columns)).toEqual([]);
        expect(lines.join('\n')).toContain(`▸ Video ${at}`);
        if (at < 59) expect(lines.join('\n')).toMatch(/and \d+ more/);
      }
    }
  });
});
