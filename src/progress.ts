import type { DownloadEvent } from './downloader.js';
import { formatDuration, formatSize } from './media.js';
import { countItems, type Job } from './post.js';
import { header, hints, theme as defaultTheme, type Size, type Theme } from './terminal.js';
import { spread, truncate } from './ui.js';

interface Item {
  title: string;
  status: 'waiting' | 'active' | 'done' | 'failed';
  /** Set once yt-dlp has started on it. */
  isKnown?: boolean;
  /** Size of everything to download for it: picture and sound together. */
  bytes?: number;
  /** Bytes of the streams that are finished, then of the current one. */
  finished: number;
  downloaded: number;
  streamBytes?: number;
  speed?: number;
  /** What happens after downloading, e.g. "Joining picture and sound…". */
  step?: string;
  /** Something was downloaded for it, rather than found in the folder. */
  isNew?: boolean;
  /** The file was there before, so nothing was downloaded. */
  isOld?: boolean;
}

/** Keeps track of a run of downloads, and draws it. */
export class DownloadProgress {
  /** One link can stand for many videos, which turn up one at a time. */
  private readonly links: { items: Item[]; at: number; expected: number }[];
  private current = 0;

  constructor(
    private readonly about: {
      jobs: Job[];
      titles?: Map<string, string>;
      /** Name of the whole, such as a playlist's title. */
      heading?: string;
      /** The settings in one line. */
      details: string;
    },
    private readonly theme: Theme = defaultTheme,
  ) {
    this.links = about.jobs.map(({ url, part }) => {
      const names = part?.names ?? [about.titles?.get(url) ?? url];
      return { items: names.map(newItem), at: 0, expected: names.length };
    });
  }

  /** What the current photo or video is called. */
  get title(): string {
    const link = this.links[this.current]!;
    return link.items[link.at]!.title;
  }

  /** Begin with a link, or begin again. */
  start(index: number): void {
    this.current = index;
    const link = this.links[index]!;
    link.at = 0;
    link.items = link.items.map((item) => newItem(item.title));
    link.items[0]!.status = 'active';
  }

  /** The current link is finished with. */
  end(ok: boolean): void {
    const link = this.links[this.current]!;
    for (const item of link.items) {
      if (item.status === 'active' || item.status === 'waiting') item.status = ok ? 'done' : 'failed';
    }
    link.expected = link.items.length;
  }

  handle(event: DownloadEvent): void {
    const link = this.links[this.current]!;
    let item = link.items[link.at]!;

    if (event.type === 'video') {
      if (item.isKnown) {
        if (item.status === 'active') item.status = 'done';
        link.at += 1;
        item = link.items[link.at] ??= newItem('');
      }
      item.status = 'active';
      item.isKnown = true;
      // The items of a post have been given names already.
      if (!this.about.jobs[this.current]!.part) item.title = event.title ?? item.title;
      item.bytes = event.bytes;
      link.expected = Math.max(link.items.length, event.count ?? 1);
      return;
    }
    // Subtitles are fetched before yt-dlp starts on the video itself, and would
    // fill the bar before it begins.
    if (!item.isKnown || item.status !== 'active') return;

    switch (event.type) {
      case 'progress':
        item.isNew = true;
        item.downloaded = event.downloaded;
        item.streamBytes = event.total;
        item.speed = event.speed;
        break;
      case 'stream-done':
        item.isNew ||= !event.isOld;
        item.finished += event.bytes || item.streamBytes || item.downloaded;
        item.downloaded = 0;
        item.streamBytes = undefined;
        break;
      case 'step':
        item.step = event.label;
        break;
      case 'saved':
        item.status = 'done';
        item.isOld = event.isOld ?? !item.isNew;
        item.bytes ??= event.bytes;
        break;
    }
  }

  view(size: Size): string[] {
    const t = this.theme;
    const { columns } = size;
    const items = this.links.flatMap((link) => link.items);
    const count = this.links.reduce((sum, link) => sum + link.expected, 0);
    const single = count === 1;

    const { heading, details, jobs } = this.about;
    const parts = jobs.flatMap((job) => job.part ?? []);
    const amount =
      parts.length === jobs.length
        ? countItems(parts.flatMap(({ kind, names }) => names.map(() => ({ kind }))))
        : `${count} ${parts.some((part) => part.kind === 'photo') ? 'files' : 'videos'}`;
    // One video picked from a playlist goes by its own name.
    const title =
      single && (items[0]!.isKnown || !heading)
        ? items[0]!.title
        : (heading ?? amount);
    const top = [
      ...header(size, title, [single || !heading ? details : `${amount} · ${details}`], t),
      '',
    ];

    const done = items.filter((item) => item.status === 'done').length;
    const failed = items.filter((item) => item.status === 'failed').length;
    const tally = t.chosen(` ${single ? 'Downloading' : `${done} of ${count} done`} `);
    const bottom = [
      '',
      t.dim('─'.repeat(columns)),
      '',
      spread(
        failed ? `${tally} ${t.bad(`${failed} failed`)}` : tally,
        hints([['ctrl+c', 'stop']], t),
        columns,
      ),
    ];

    const active = items.find((item) => item.status === 'active');

    const before = items.filter((i) => i.status === 'done' || i.status === 'failed');
    const after = items.filter((i) => i.status === 'waiting');
    // Videos of a playlist whose titles are not known yet
    const unnamed = count - items.length;
    const middle = active
      ? this.drawActive(active, columns, single)
      : unnamed
        ? [t.dim('  Getting the next video…')]
        : [];
    if (single) return [...top, ...middle, ...bottom];
    const room = size.rows - top.length - middle.length - bottom.length;

    const line = (item: Item) => this.drawItem(item, columns);
    const roomy = 2 * (before.length + after.length + (unnamed ? 1 : 0)) <= room;
    if (roomy) {
      const blocks = [
        ...before.map((item) => [line(item)]),
        ...(middle.length > 0 ? [middle] : []),
        ...after.map((item) => [line(item)]),
        ...(unnamed ? [[t.dim(`  and ${unnamed} more`)]] : []),
      ];
      return [
        ...top,
        ...blocks.flatMap((block, i) => (i === 0 ? block : ['', ...block])),
        ...bottom,
      ];
    }

    // Not everything fits: show what was finished last and what comes next.
    const space = Math.max(0, room - 3); // blank lines around, and "and N more"
    const showAfter = Math.min(after.length, Math.max(Math.ceil(space / 2), space - before.length));
    const showBefore = Math.min(before.length, space - showAfter);
    const more = after.length - showAfter + unnamed;
    return [
      ...top,
      ...before.slice(before.length - showBefore).map(line),
      ...(showBefore ? [''] : []),
      ...middle,
      ...(showAfter || more ? [''] : []),
      ...after.slice(0, showAfter).map(line),
      ...(more ? [t.dim(`  and ${more} more`)] : []),
      ...bottom,
    ];
  }

  private drawItem(item: Item, columns: number): string {
    const t = this.theme;
    const state = item.status === 'waiting' ? 'waiting' : item.status === 'failed' ? 'failed' : '';
    const right =
      state || (item.isOld ? 'already there' : item.bytes ? formatSize(item.bytes) : 'done');
    const title = truncate(item.title, columns - right.length - 4);
    if (item.status === 'waiting') return t.dim(spread(`  ${title}`, right, columns));
    const mark = item.status === 'failed' ? t.bad('✗') : t.accent('✓');
    return spread(`${mark} ${title}`, right, columns);
  }

  private drawActive(item: Item, columns: number, single: boolean): string[] {
    const t = this.theme;
    const got = item.finished + item.downloaded;
    // yt-dlp's total is an estimate for some sites, so never show more than all.
    const total = Math.max(got, item.bytes ?? 0, item.finished + (item.streamBytes ?? 0));
    const isMeasurable = Boolean(item.bytes ?? item.streamBytes);
    const share = item.step ? 1 : isMeasurable && total ? got / total : 0;

    const amount = item.step || !got ? '' : isMeasurable ? sizeOf(got, total) : formatSize(got);
    const wide = columns - 2;
    const filled = Math.round(share * wide);
    const bar = `  ${t.accent('█'.repeat(filled))}${t.dim('░'.repeat(wide - filled))}`;

    const left = item.speed && isMeasurable ? (total - got) / item.speed : undefined;
    const pace = item.step
      ? item.step
      : !got
        ? 'Starting…'
        : [
            single && amount,
            item.speed && `${formatSize(item.speed)}/s`,
            left !== undefined && (left < 60 ? `${Math.ceil(left)}s left` : `${formatDuration(left)} left`),
          ]
            .filter(Boolean)
            .join(' · ');
    const stats = spread(`  ${t.bold(`${Math.floor(share * 100)}%`)}`, t.dim(pace), columns);

    if (single) return [bar, '', stats];
    const name = truncate(item.title, columns - amount.length - 4);
    return [spread(`${t.accent('▸')} ${t.bold(name)}`, amount, columns), '', bar, '', stats];
  }
}

function newItem(title: string): Item {
  return { title, status: 'waiting', finished: 0, downloaded: 0 };
}

/** e.g. "19 of 31 MB", or "900 KB of 31 MB" */
function sizeOf(part: number, whole: number): string {
  const [value, unit] = formatSize(part).split(' ');
  const all = formatSize(whole);
  return unit === all.split(' ')[1] ? `${value} of ${all}` : `${value} ${unit} of ${all}`;
}
