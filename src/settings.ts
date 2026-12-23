import {
  availableResolutions,
  availableSubtitleLangs,
  defaultAutoCaptions,
  formatDuration,
  formatSize,
  fullPath,
  isPlaylistUrl,
  isUpright,
  ORIGINAL_CAPTIONS,
  playlistEntries,
  playlistSize,
  shortPath,
  totalSize,
  type PlaylistEntry,
} from './media.js';
import type { Presets } from './options.js';
import {
  countItems,
  KIND_LABELS,
  postItems,
  postParts,
  wantedItems,
  type PostItem,
} from './post.js';
import {
  clickable,
  header,
  hints,
  TextInput,
  theme as defaultTheme,
  type Key,
  type Size,
  type Theme,
} from './terminal.js';
import type {
  Answers,
  AudioFormat,
  AudioQuality,
  ContainerPref,
  FilenamePreset,
  MediaMode,
  PlaylistMode,
  SubtitleMode,
  VideoMeta,
} from './types.js';
import { spread, textWidth, truncate, wrapText } from './ui.js';

export interface SettingsInput {
  /** Every pasted link. */
  urls: string[];
  /** Metadata of each link, `{}` where it could not be read. */
  metas: VideoMeta[];
  outputDir: string;
  /** Choices already made with command-line options. */
  given?: Presets;
  /** List the playlist a video link belongs to. */
  loadPlaylist?: (url: string) => Promise<VideoMeta>;
  /** Called when something changed without a key press. */
  onChange?: () => void;
  /** The yt-dlp command for these answers, for display. */
  commandFor?: (answers: Answers) => string;
  theme?: Theme;
}

type Option = { value: string; label: string; note?: string };

type ChoiceId =
  | 'playlist'
  | 'mode'
  | 'quality'
  | 'audioFormat'
  | 'audioQuality'
  | 'container'
  | 'subtitles'
  | 'subtitleFiles'
  | 'filename';
type ListId = 'videos' | 'languages';
type TextId = 'range' | 'outputDir';

type Row =
  | { kind: 'choice'; id: ChoiceId; label: string; options: Option[]; unit?: string }
  | { kind: 'toggles'; id: 'extras'; label: string; options: Option[] }
  /** A list without a label belongs to the row above it. */
  | {
      kind: 'list';
      id: ListId;
      label?: string;
      items: { value: string; label: string; right: string }[];
    }
  | { kind: 'text'; id: TextId; label: string };

/** What pressing the key named in a hint does, so that clicking it does too. */
const HINT_KEYS: Record<string, Key> = {
  esc: { name: 'escape' },
  tab: { name: 'tab' },
  space: { name: 'space', text: ' ' },
  a: { name: 'text', text: 'a' },
  m: { name: 'text', text: 'm' },
  c: { name: 'text', text: 'c' },
};

/** Lines a list moves with each step of the mouse wheel. */
const WHEEL_STEP = 3;

type Outcome = 'start' | 'quit' | undefined;

const LABEL_WIDTH = 13;
const DEFAULT_RESOLUTION = 1080;

const SOUND_FORMATS: Option[] = [
  { value: 'mp3', label: 'MP3' },
  { value: 'm4a', label: 'M4A' },
  { value: 'opus', label: 'Opus' },
  { value: 'flac', label: 'FLAC' },
  { value: 'wav', label: 'WAV' },
];

const RANGE_RE = /^\s*(\d+)\s*(?:[-–:]\s*(\d+)\s*)?$/;

/** All download settings on one screen, driven by keys and drawn as text. */
export class SettingsForm {
  private readonly theme: Theme;
  private readonly given: Presets;
  /** The first link that could be read; playlist and subtitle choices are about it. */
  private readonly url: string;
  private readonly meta: VideoMeta;
  /** What the links that are posts hold, such as Instagram's. */
  private readonly posts = new Map<string, PostItem[]>();
  /** The items of the post to choose from. Of several links, everything is taken. */
  private readonly listed: PostItem[];

  private readonly values: Partial<Record<ChoiceId, string>>;
  private readonly ticked: Record<ListId | 'extras', Set<string>>;
  private readonly cursor = { videos: 0, languages: 0, extras: 0 };
  private readonly text: Record<TextId, TextInput>;

  private focus: string;
  /** Set while typing: what to go back to on Escape. */
  private before?: string;
  private showMore: boolean;
  private showCommand = false;
  private notice = '';
  /** What clicking each clickable text does, as last drawn. */
  private clicks: ((at: number) => Outcome | void)[] = [];
  /** The part of the list in view. There is never more than one list. */
  private listTop = 0;
  private listVisible = 1;

  private list?: VideoMeta;
  private isLoading = false;
  private entries: PlaylistEntry[] = [];

  constructor(private readonly input: SettingsInput) {
    const given = (this.given = input.given ?? {});
    this.theme = input.theme ?? defaultTheme;

    const primary = Math.max(
      0,
      input.metas.findIndex((meta) => Object.keys(meta).length > 0),
    );
    this.url = input.urls[primary]!;
    this.meta = input.metas[primary] ?? {};
    input.urls.forEach((url, i) => {
      const items = postItems(input.metas[i] ?? {});
      if (items.length > 0) this.posts.set(url, items);
    });
    if (this.isPlaylist && this.meta._type === 'playlist') this.setList(this.meta);
    const items = this.posts.get(this.url) ?? [];
    this.listed = input.urls.length === 1 && items.length > 1 ? items : [];

    const { playlist, videoQuality, subtitleMode } = given;
    this.values = {
      playlist: playlist?.kind === 'auto' ? undefined : playlist?.kind,
      mode: given.mode,
      quality:
        typeof videoQuality === 'object' ? String(videoQuality.height) : videoQuality,
      audioFormat: given.audioFormat,
      audioQuality: given.audioQuality,
      container: given.container,
      subtitles:
        subtitleMode === 'none'
          ? 'none'
          : given.subtitleLanguages
            ? 'given'
            : subtitleMode && 'all',
      subtitleFiles: subtitleMode === 'none' ? undefined : subtitleMode,
      filename: given.filenamePreset,
    };
    this.ticked = {
      videos: new Set(wantedItems(this.listed, given).map((item) => String(item.position))),
      languages: new Set(),
      extras: new Set([
        ...(given.embedThumbnail ? ['thumbnail'] : []),
        ...(given.embedMetadata ? ['metadata'] : []),
        ...(given.sponsorBlock ? ['sponsorblock'] : []),
      ]),
    };
    this.showMore = this.ticked.extras.size > 0 || given.filenamePreset != null;
    this.text = {
      range: new TextInput(
        playlist?.kind === 'range'
          ? `${playlist.start}-${playlist.stop}`
          : `1-${this.list?.playlist_count || 10}`,
      ),
      outputDir: new TextInput(shortPath(input.outputDir)),
    };
    this.focus = this.isPlaylist
      ? 'playlist'
      : this.listed.length > 0
        ? 'videos'
        : this.hasVideos
          ? 'quality'
          : 'filename';
  }

  // ---- What is being downloaded -------------------------------------------

  private get isPlaylist(): boolean {
    return !this.posts.has(this.url) && isPlaylistUrl(this.url, this.meta);
  }

  /** Whether there is anything besides photos. */
  private get hasVideos(): boolean {
    return this.input.urls.some(
      (url) => this.posts.get(url)?.some((item) => item.kind === 'video') ?? true,
    );
  }

  /** The items to get from a link that is a post. */
  private chosenItems(url: string): PostItem[] {
    if (this.listed.length > 0) {
      return this.listed.filter((item) => this.ticked.videos.has(String(item.position)));
    }
    return wantedItems(this.posts.get(url) ?? [], { ...this.given, mode: this.mode() });
  }

  private setList(list: VideoMeta): void {
    this.list = list;
    this.entries = playlistEntries(list);
  }

  private scope(): PlaylistMode['kind'] | 'choose' {
    if (!this.isPlaylist) return this.given.playlist?.kind ?? 'auto';
    return this.value('playlist') as 'single' | 'all' | 'choose' | 'range';
  }

  /** Metadata of the videos to download, where it is known: not for playlists. */
  private videos(): VideoMeta[] {
    const scope = this.scope();
    if (this.isPlaylist && scope !== 'single') return [];
    return this.input.urls.flatMap((url, i) => {
      const items = this.posts.get(url);
      if (!items) return this.input.metas[i]!;
      const chosen = this.chosenItems(url).filter((item) => item.kind === 'video');
      // With no video ticked, keep offering the qualities there are.
      return (chosen.length > 0 ? chosen : items.filter((item) => item.kind === 'video')).map(
        (item) => item.meta,
      );
    });
  }

  private async load(): Promise<void> {
    if (this.list || this.isLoading || !this.input.loadPlaylist) return;
    this.isLoading = true;
    try {
      this.setList(await this.input.loadPlaylist(this.url));
      if (this.entries.length === 0) throw new Error('it has no videos to download.');
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.notice = `Could not open the playlist: ${reason.split('\n')[0]}`;
      this.values.playlist = undefined;
    }
    this.isLoading = false;
    this.input.onChange?.();
  }

  // ---- Rows ----------------------------------------------------------------

  private playlistOptions(): Option[] {
    const bare = this.meta._type === 'playlist';
    const canChoose = bare ? this.entries.length > 0 : this.input.loadPlaylist;
    return [
      ...(bare && this.given.playlist?.kind !== 'single'
        ? []
        : [{ value: 'single', label: bare ? 'First video' : 'Just this video' }]),
      { value: 'all', label: 'Whole playlist' },
      ...(canChoose ? [{ value: 'choose', label: 'Choose' }] : []),
      { value: 'range', label: 'Range' },
    ];
  }

  private qualityOptions(): Option[] {
    const known = [...new Set(this.videos().flatMap(availableResolutions))];
    const wanted = this.given.videoQuality;
    const extra = Number(typeof wanted === 'object' ? wanted.height : wanted);
    const heights = known.length > 0 ? known : [1080, 720, 480];
    if (extra && !heights.includes(extra) && (known.length === 0 || extra < Math.max(...known))) {
      heights.push(extra);
    }
    heights.sort((a, b) => b - a);

    if (known.length === 0) {
      return [
        { value: 'best', label: 'Best' },
        ...heights.map((h) => ({ value: String(h), label: `${h}p` })),
      ];
    }
    return heights.map((height, i) => {
      const cap = i === 0 ? Infinity : height;
      const size = this.size({ cap, audio: this.mode() === 'video' });
      return {
        value: i === 0 ? 'best' : String(height),
        label: `${height}p`,
        note: size == null ? undefined : formatSize(size),
      };
    });
  }

  private size(want: Parameters<typeof totalSize>[1]): number | undefined {
    return totalSize(this.videos(), want);
  }

  private subtitleTracks() {
    const [meta = {}] = this.videos().length > 0 ? [this.meta] : [];
    return availableSubtitleLangs(
      this.given.autoSubtitles === false ? { ...meta, automatic_captions: {} } : meta,
    );
  }

  private english(langs: string[]): string | undefined {
    if (langs.length === 0) return 'en';
    return langs.includes('en') ? 'en' : langs.find((l) => /^en-(?!orig)/.test(l));
  }

  private subtitleOptions(): Option[] {
    const { langs, automatic } = this.subtitleTracks();
    const original =
      automatic && defaultAutoCaptions(langs)[0] === ORIGINAL_CAPTIONS;
    const given = this.given.subtitleLanguages;
    return [
      ...(this.mode() === 'subs-only' ? [] : [{ value: 'none', label: 'None' }]),
      ...(given ? [{ value: 'given', label: given.join(', ') }] : []),
      ...(this.english(langs) ? [{ value: 'english', label: 'English' }] : []),
      { value: 'all', label: original ? 'Original language' : 'All languages' },
      ...(langs.length > 1 ? [{ value: 'choose', label: 'Choose' }] : []),
    ];
  }

  private rows(): Row[] {
    const mode = this.mode();
    const hasVideo = this.hasVideos && (mode === 'video' || mode === 'video-only');
    const isMedia = hasVideo || (this.hasVideos && mode === 'audio');
    const rows: Row[] = [];
    const choice = (id: ChoiceId, label: string, options: Option[]) =>
      rows.push({ kind: 'choice', id, label, options });

    if (this.listed.length > 0) {
      const kinds = new Set(this.listed.map((item) => item.kind));
      rows.push({
        kind: 'list',
        id: 'videos',
        label: kinds.size > 1 ? 'Items' : kinds.has('photo') ? 'Photos' : 'Videos',
        items: this.listed.map(({ position, kind, title, meta }) => {
          const [resolution] = availableResolutions(meta);
          return {
            value: String(position),
            label: `${String(position).padStart(3)}  ${title ?? KIND_LABELS[kind]}`,
            right: formatDuration(meta.duration) || (resolution ? `${resolution}p` : ''),
          };
        }),
      });
    }
    if (this.isPlaylist) {
      choice('playlist', 'Videos', this.playlistOptions());
      if (this.scope() === 'choose' && this.entries.length > 0) {
        rows.push({
          kind: 'list',
          id: 'videos',
          items: this.entries.map((entry) => ({
            value: String(entry.index),
            label: `${String(entry.index).padStart(3)}  ${entry.title}`,
            right: formatDuration(entry.duration),
          })),
        });
      }
      if (this.scope() === 'range') {
        rows.push({ kind: 'text', id: 'range', label: 'From-to' });
      }
    }

    if (this.hasVideos) {
      choice('mode', 'Download', [
        { value: 'video', label: 'Video' },
        { value: 'audio', label: 'Audio' },
        { value: 'video-only', label: 'Video without sound' },
        { value: 'subs-only', label: 'Subtitles' },
        { value: 'thumbnail-only', label: 'Thumbnail' },
      ]);
    }

    if (hasVideo) {
      choice('quality', 'Quality', this.qualityOptions());
      choice('container', 'File type', [
        { value: 'best', label: 'Automatic' },
        { value: 'mp4', label: 'MP4' },
        { value: 'mkv', label: 'MKV' },
        { value: 'webm', label: 'WebM' },
      ]);
    }
    if (mode === 'audio' && isMedia) {
      const size = this.size({ video: false });
      choice('audioFormat', 'Format', [
        ...SOUND_FORMATS,
        {
          value: 'best',
          label: `Original${size == null ? '' : `, ${formatSize(size)}`}`,
        },
      ]);
      choice('audioQuality', 'Quality', [
        { value: 'best', label: 'Best' },
        { value: 'good', label: 'Good, smaller file' },
      ]);
    }

    if (mode !== 'thumbnail-only' && this.hasVideos) {
      choice('subtitles', mode === 'subs-only' ? 'Languages' : 'Subtitles', this.subtitleOptions());
      const picked = this.value('subtitles');
      if (picked === 'choose') {
        const names = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'code' });
        const nameOf = (lang: string) => {
          try {
            return names.of(lang) ?? lang;
          } catch {
            return lang; // Not a standard code, e.g. "en-orig" on some sites.
          }
        };
        rows.push({
          kind: 'list',
          id: 'languages',
          items: this.subtitleTracks().langs.map((lang) => ({
            value: lang,
            label: nameOf(lang),
            right: lang,
          })),
        });
      }
      if (hasVideo && picked !== 'none') {
        choice('subtitleFiles', 'Add them', [
          { value: 'embed', label: 'Inside the video' },
          { value: 'write', label: 'As a separate file' },
          { value: 'both', label: 'Both' },
        ]);
      }
    }

    rows.push({ kind: 'text', id: 'outputDir', label: 'Save to' });

    // Photos have so few settings that there is no need to hide any.
    if (this.showMore || !this.hasVideos) {
      choice('filename', 'File name', [
        { value: 'title', label: 'Title' },
        { value: 'title-channel', label: 'Title and channel' },
        { value: 'title-date', label: 'Date and title' },
      ]);
      if (isMedia) {
        rows.push({
          kind: 'toggles',
          id: 'extras',
          label: 'Extras',
          options: [
            { value: 'thumbnail', label: 'Cover image' },
            { value: 'metadata', label: 'Video details' },
            { value: 'sponsorblock', label: 'Skip sponsors' },
          ],
        });
      }
    }
    return rows;
  }

  private mode(): MediaMode {
    // Photos come as they are, whatever was asked for on the command line.
    return (this.hasVideos && this.values.mode ? this.values.mode : 'video') as MediaMode;
  }

  /** The chosen option of a row, which may not have been touched yet. */
  private value(id: ChoiceId, options = this.optionsOf(id)): string {
    const chosen = this.values[id];
    if (id === 'quality') {
      // The nearest one on offer: the list depends on what is being downloaded.
      const want = chosen === 'best' ? Infinity : Number(chosen ?? DEFAULT_RESOLUTION);
      const height = (o: Option) => (o.value === 'best' && want === Infinity ? 0 : parseInt(o.label) || Infinity);
      return (options.find((o) => height(o) <= want) ?? options.at(-1)!).value;
    }
    return options.some((o) => o.value === chosen) ? chosen! : options[0]!.value;
  }

  private optionsOf(id: ChoiceId): Option[] {
    if (id === 'playlist') return this.playlistOptions();
    if (id === 'quality') return this.qualityOptions();
    if (id === 'subtitles') return this.subtitleOptions();
    const row = this.rows().find((r) => r.id === id);
    return row?.kind === 'choice' ? row.options : [{ value: '', label: '' }];
  }

  // ---- Keys ----------------------------------------------------------------

  /** Handle a key; answers when the user is done with the screen. */
  key(key: Key): Outcome {
    const isWheel = key.name === 'wheelup' || key.name === 'wheeldown';
    if (this.showCommand) {
      if (!isWheel) this.showCommand = false;
      return undefined;
    }
    this.notice = '';

    if (key.name === 'click') {
      const act = key.zone === undefined ? undefined : this.clicks[key.zone];
      return act?.(key.at ?? 0) ?? undefined;
    }

    const rows = this.rows();
    if (isWheel) {
      this.scroll(rows, key.name === 'wheelup' ? -WHEEL_STEP : WHEEL_STEP);
      return undefined;
    }

    const at = Math.max(0, rows.findIndex((r) => r.id === this.focus));
    const row = rows[at]!;
    const go = (step: number) => {
      const next = rows[Math.min(rows.length - 1, Math.max(0, at + step))]!;
      // Enter a list from the side it is reached.
      if (next.kind === 'list' && next !== row) {
        this.cursor[next.id] = step > 0 ? 0 : next.items.length - 1;
      }
      this.focus = next.id;
      this.before = undefined;
    };

    if (row.kind === 'text') {
      const input = this.text[row.id];
      const old = input.value;
      if (this.before !== undefined && key.name === 'escape') {
        input.set(this.before);
        this.before = undefined;
        return undefined;
      }
      if (this.before !== undefined && key.name === 'enter') {
        this.before = undefined;
        return undefined;
      }
      if (input.key(key)) {
        this.before ??= old;
        return undefined;
      }
    }

    if (row.kind === 'list') {
      const last = row.items.length - 1;
      const cursor = this.cursor[row.id];
      const target = {
        up: cursor - 1,
        down: cursor + 1,
        pageup: Math.max(0, cursor - 10),
        pagedown: Math.min(last, cursor + 10),
        home: 0,
        end: last,
      }[key.name];
      if (target !== undefined && target >= 0 && target <= last) {
        this.cursor[row.id] = target;
        return undefined;
      }
      if (key.name === 'space') toggle(this.ticked[row.id], row.items[cursor]!.value);
      if (key.text === 'a') {
        const all = this.ticked[row.id].size === row.items.length;
        this.ticked[row.id] = new Set(all ? [] : row.items.map((item) => item.value));
      }
    }

    switch (key.name) {
      case 'escape':
        return 'quit';
      case 'enter':
        this.notice = this.problem();
        return this.notice ? undefined : 'start';
      case 'up':
      case 'shift+tab':
        go(-1);
        break;
      case 'down':
      case 'tab':
        go(1);
        break;
      case 'left':
      case 'right': {
        const step = key.name === 'left' ? -1 : 1;
        if (row.kind === 'choice') this.choose(row, step);
        if (row.kind === 'toggles') {
          this.cursor.extras = clamp(this.cursor.extras + step, row.options.length);
        }
        break;
      }
      case 'space':
        if (row.kind === 'toggles') {
          toggle(this.ticked.extras, row.options[this.cursor.extras]!.value);
        }
        break;
      case 'text':
        if (key.text === 'm') this.showMore = !this.showMore;
        if (key.text === 'c' && this.input.commandFor) this.showCommand = true;
        break;
    }
    return undefined;
  }

  /** Make text clickable. */
  private onClick(text: string, act: (at: number) => Outcome | void, plain = false): string {
    // Texts with the same action, such as a quality and its size, go together.
    if (this.clicks.at(-1) !== act) this.clicks.push(act);
    return clickable(text, this.clicks.length - 1, plain);
  }

  /** Go to a row by clicking it, which also ends any typing. */
  private goTo(id: string): void {
    this.focus = id;
    this.before = undefined;
  }

  private scroll(rows: Row[], step: number): void {
    const list = rows.find((row) => row.kind === 'list');
    if (!list) return;
    this.goTo(list.id);
    this.listTop = clamp(this.listTop + step, list.items.length - this.listVisible + 1);
    this.cursor[list.id] = Math.max(
      this.listTop,
      Math.min(this.listTop + this.listVisible - 1, this.cursor[list.id]),
    );
  }

  private choose(row: Row & { kind: 'choice' }, step: number): void {
    const now = row.options.findIndex((o) => o.value === this.value(row.id, row.options));
    this.set(row.id, row.options[clamp(now + step, row.options.length)]!.value);
  }

  private set(id: ChoiceId, value: string): void {
    this.values[id] = value;
    if (id === 'playlist' && this.scope() === 'choose') void this.load();
  }

  /** Why the download can't start yet, if it can't. */
  private problem(): string {
    const scope = this.scope();
    if (scope === 'choose' && this.isLoading) return 'Still opening the playlist.';
    if (scope === 'choose' && this.ticked.videos.size === 0) {
      return 'Tick at least one video: ↓ to the list, then space.';
    }
    if (this.listed.length > 0 && this.ticked.videos.size === 0) {
      return 'Tick at least one: move with ↑↓, then press space.';
    }
    if (scope === 'range' && this.isPlaylist && !this.range()) {
      return 'Type which videos as two numbers, such as 2-5.';
    }
    if (
      this.mode() !== 'thumbnail-only' &&
      this.value('subtitles') === 'choose' &&
      this.ticked.languages.size === 0
    ) {
      return 'Tick at least one subtitle language.';
    }
    if (!this.text.outputDir.value.trim()) return 'Type the folder to save to.';
    return '';
  }

  private range(): { start: number; stop: number } | undefined {
    const match = RANGE_RE.exec(this.text.range.value);
    const start = Number(match?.[1]);
    const stop = Number(match?.[2] ?? match?.[1]);
    return start >= 1 && stop >= start ? { start, stop } : undefined;
  }

  private chosenEntries(): PlaylistEntry[] {
    return this.entries.filter((entry) => this.ticked.videos.has(String(entry.index)));
  }

  // ---- Result --------------------------------------------------------------

  private subtitles(): Answers['subtitles'] {
    const mode = this.mode();
    const picked = this.value('subtitles');
    if (picked === 'none' || mode === 'thumbnail-only') {
      return { mode: 'none', languages: [], includeAutoGenerated: false };
    }
    const { langs, automatic } = this.subtitleTracks();
    // Without a list to go by, accept either kind.
    const auto = langs.length > 0 ? automatic : this.given.autoSubtitles !== false;
    const files = (this.values.subtitleFiles ?? 'embed') as SubtitleMode;
    return {
      mode:
        mode === 'subs-only' ? 'write' : mode === 'audio' ? (this.given.subtitleMode ?? 'write') : files,
      languages:
        picked === 'given'
          ? this.given.subtitleLanguages!
          : picked === 'english'
            ? [this.english(langs)!]
            : picked === 'choose'
              ? langs.filter((lang) => this.ticked.languages.has(lang))
              : automatic && langs.length > 0
                ? defaultAutoCaptions(langs)
                : ['all'],
      includeAutoGenerated:
        picked === 'given' ? this.given.autoSubtitles !== false : auto,
    };
  }

  answers(): Answers {
    const mode = this.mode();
    const hasVideo = mode === 'video' || mode === 'video-only';
    const scope = this.scope();
    const chosen = this.chosenEntries();
    const quality = hasVideo ? this.value('quality') : undefined;
    const extras = this.ticked.extras;

    const playlist: PlaylistMode =
      scope === 'choose'
        ? { kind: 'chosen', count: chosen.length, total: this.entries.length }
        : scope !== 'range'
          ? ({ kind: scope } as PlaylistMode)
          : this.isPlaylist
            ? { kind: 'range', ...this.range()! }
            : this.given.playlist!;

    return {
      urls: this.input.urls.flatMap((url) =>
        // By each video's own link, not its position: YouTube makes up Mix
        // playlists anew on every request, so positions don't stay put.
        url === this.url && scope === 'choose' ? chosen.map((entry) => entry.url) : [url],
      ),
      uprightUrls: this.input.urls.filter((_, i) => isUpright(this.input.metas[i] ?? {})),
      posts: Object.fromEntries(
        [...this.posts].map(([url, items]) => [url, postParts(items, this.chosenItems(url))]),
      ),
      mode,
      videoQuality:
        quality === undefined || quality === 'best' ? quality : { height: Number(quality) },
      container: hasVideo ? (this.value('container') as ContainerPref) : undefined,
      audioFormat: mode === 'audio' ? (this.value('audioFormat') as AudioFormat) : undefined,
      audioQuality: mode === 'audio' ? (this.value('audioQuality') as AudioQuality) : undefined,
      subtitles: this.subtitles(),
      playlist,
      outputDir: fullPath(this.text.outputDir.value.trim()),
      filenamePreset: (this.values.filename ?? 'title') as FilenamePreset,
      embedThumbnail: extras.has('thumbnail'),
      embedMetadata: extras.has('metadata'),
      sponsorBlock: extras.has('sponsorblock'),
      showCommand: false,
    };
  }

  /** What the download as a whole is called, unless it is several links. */
  heading(): string | undefined {
    return this.input.urls.length === 1 ? this.title().title : undefined;
  }

  /** Titles of the links to download, as far as they are known. */
  titles(): Map<string, string> {
    return new Map([
      ...this.input.urls.map((url, i) => [url, this.input.metas[i]?.title] as const),
      ...this.entries.map((entry) => [entry.url, entry.title] as const),
    ].filter((pair): pair is [string, string] => Boolean(pair[1])));
  }

  // ---- Drawing -------------------------------------------------------------

  /** How much a link holds, e.g. "3:33", "8 videos · 1h 2m 5s" or "5 photos". */
  private lengthOf(meta: VideoMeta): string {
    const items = postItems(meta);
    if (items.length > 0) return countItems(items);
    return meta._type === 'playlist' ? playlistSize(meta) : formatDuration(meta.duration);
  }

  private title(): { title: string; details: string[] } {
    const { urls, metas } = this.input;
    const unread = metas.filter((meta) => Object.keys(meta).length === 0).length;
    const warning = unread
      ? [`${unread} of them could not be read, but will still be tried.`]
      : [];

    if (urls.length > 1) {
      const known = metas.filter((meta) => meta.title);
      const shown = known.slice(0, 4).map((meta) =>
        [truncate(meta.title!, 60), this.lengthOf(meta)].filter(Boolean).join(' · '),
      );
      const rest = known.length - shown.length;
      return {
        title: `${urls.length} links`,
        details: [...shown, ...(rest > 0 ? [`and ${rest} more`] : []), ...warning],
      };
    }

    const scope = this.scope();
    const meta = scope !== 'auto' && scope !== 'single' && this.list ? this.list : this.meta;
    const site = new URL(this.url).hostname.replace(/^www\./, '');
    return {
      title: meta.title ?? this.url,
      details: [[meta.uploader, this.lengthOf(meta), site].filter(Boolean).join(' · ')],
    };
  }

  view(size: Size): string[] {
    const t = this.theme;
    this.clicks = [];
    const { columns } = size;
    const rule = t.dim('─'.repeat(columns));
    const { title, details } = this.title();
    let top = header(size, title, details, t);

    if (this.showCommand) {
      const command = this.problem()
        ? this.problem()
        : this.input.commandFor!(this.answers());
      return [
        ...top,
        '',
        ...wrapText(command, columns).split('\n'),
        '',
        rule,
        '',
        hints([['any key', 'back']], t),
      ];
    }

    const footer = [rule, this.notice ? t.accent(truncate(this.notice, columns)) : '', ...this.footer(columns)];
    const rows = this.rows();
    if (!rows.some((row) => row.id === this.focus)) this.focus = rows[0]!.id;

    // Lists take whatever height is left over. Blank lines between rows are
    // dropped first, then the lists shrink.
    const lists = rows.filter((row) => row.kind === 'list').length;
    const belongs = rows.filter((row) => row.kind === 'list' && !row.label).length;
    const blocks = (listHeight: number) =>
      rows.map((row) => this.drawRow(row, columns, listHeight));
    const count = (listHeight: number, gaps: boolean) =>
      top.length +
      footer.length +
      2 +
      blocks(listHeight).reduce((sum, block) => sum + block.length, 0) +
      (gaps ? rows.length - 1 - belongs : 0);
    const gaps = count(lists ? 5 : 0, true) <= size.rows;
    // A list in a small window needs the space more than the program's name does.
    if (lists && !gaps) top = top.slice(2);
    const spare = size.rows - count(0, gaps);
    const listHeight = Math.max(3, Math.min(15, spare));
    const list = rows.find((row) => row.kind === 'list');
    if (list) {
      const { start, visible } = this.listWindow(list, listHeight);
      this.listTop = start;
      this.listVisible = visible;
    }

    const body: string[] = [''];
    let focusLine = 0;
    blocks(listHeight).forEach((block, i) => {
      const row = rows[i]!;
      if (i > 0 && gaps && !(row.kind === 'list' && !row.label)) body.push('');
      if (row.id === this.focus) focusLine = body.length;
      body.push(...block);
    });
    body.push('');

    // Still too tall: show the part around the current row.
    const room = Math.max(3, size.rows - top.length - footer.length);
    const start = clamp(focusLine - Math.floor(room / 2), Math.max(1, body.length - room + 1));
    return [...top, ...body.slice(start, start + room), ...footer];
  }

  private drawRow(row: Row, columns: number, listHeight: number): string[] {
    const t = this.theme;
    const focused = row.id === this.focus;
    const indent = ' '.repeat(LABEL_WIDTH);
    const width = columns - LABEL_WIDTH;

    const name = (row.label ?? '').padEnd(LABEL_WIDTH - 2);
    const label = focused ? `${t.accent('▸')} ${t.bold(name)}` : `  ${t.dim(name)}`;

    if (row.kind === 'list') {
      const lines = this.drawList(row, focused, width, listHeight);
      return lines.map((line, i) => (i === 0 && row.label ? label : indent) + line);
    }

    if (row.kind === 'text') {
      const input = this.text[row.id];
      const typing = focused && this.before !== undefined;
      const shown = typing
        ? ` ${input.view(width - 2, t)}`
        : (focused ? t.active : (text: string) => text)(` ${truncate(input.value, width - 2)} `);
      return [
        label +
          this.onClick(shown, (at) => {
            const before = typing ? this.before : input.value;
            this.goTo(row.id);
            this.before = before;
            input.moveTo((typing ? input.start : 0) + at - 1);
          }, typing), // a highlight would hide the text cursor
      ];
    }

    const chosen = row.kind === 'choice' ? this.value(row.id, row.options) : undefined;
    const notes = row.options.map((o) => o.note ?? '');
    // Say "MB" once when every size uses it.
    const units = new Set(notes.map((note) => note.split(' ')[1]));
    const [unit] = units.size === 1 ? units : [];

    const lines: { cells: string; notes: string; width: number }[] = [];
    row.options.forEach((option, i) => {
      const note = unit ? notes[i]!.split(' ')[0]! : notes[i]!;
      const wide = Math.max(textWidth(option.label) + 2, note.length);
      const text = centre(option.label, wide);
      let cell = text;
      if (row.kind === 'toggles') {
        const mark = this.ticked.extras.has(option.value) ? t.accent('■') : t.dim('□');
        const onIt = focused && this.cursor.extras === i;
        cell = ` ${mark}${onIt ? t.active(text) : text}`;
      } else if (option.value === chosen) {
        cell = focused ? t.active(text) : t.chosen(text);
      }
      const cellWidth = textWidth(cell);
      let line = lines.at(-1);
      if (!line || line.width + 1 + cellWidth > width) {
        lines.push((line = { cells: '', notes: '', width: -1 }));
      }
      const act = () => {
        this.goTo(row.id);
        if (row.kind === 'choice') {
          this.set(row.id, option.value);
        } else {
          this.cursor.extras = i;
          toggle(this.ticked.extras, option.value);
        }
      };
      const space = line.width < 0 ? '' : ' ';
      line.cells += space + this.onClick(cell, act);
      const below = centre(note, cellWidth);
      line.notes += space + (note ? this.onClick(below, act) : below);
      line.width += 1 + cellWidth;
    });

    return lines.flatMap((line, i) => [
      (i === 0 ? label : indent) + line.cells,
      ...(textWidth(line.notes.trim()) > 0 ? [indent + t.dim(`${line.notes}${unit ? ` ${unit}` : ''}`)] : []),
    ]).map((line) => line.trimEnd()).concat(
      row.id === 'playlist' && this.isLoading ? [indent + t.dim(' Opening the playlist…')] : [],
    );
  }

  /** Which items of a list are shown: as before, unless the cursor left them. */
  private listWindow(row: Row & { kind: 'list' }, height: number) {
    // One line is for the count below the list.
    const visible = Math.max(1, Math.min(row.items.length, height - 1));
    const cursor = this.cursor[row.id];
    const start = Math.min(cursor, Math.max(this.listTop, cursor - visible + 1));
    return { visible, start: clamp(start, row.items.length - visible + 1) };
  }

  private drawList(
    row: Row & { kind: 'list' },
    focused: boolean,
    width: number,
    height: number,
  ): string[] {
    const t = this.theme;
    const cursor = this.cursor[row.id];
    const ticked = this.ticked[row.id];
    const { start, visible } = this.listWindow(row, height);
    const lines = row.items.slice(start, start + visible).map((item, i) => {
      const on = ticked.has(item.value);
      const inner = width - 4;
      const text = ` ${spread(
        truncate(item.label, inner - item.right.length - 3),
        item.right,
        inner - 1,
      )} `;
      const style = focused && start + i === cursor ? t.active : on ? t.bold : undefined;
      const drawn = `${on ? t.accent('■') : t.dim('□')} ${style ? style(text) : text}`;
      return ` ${this.onClick(drawn, () => {
        this.goTo(row.id);
        this.cursor[row.id] = start + i;
        toggle(ticked, item.value);
      })}`;
    });
    const range =
      visible < row.items.length ? `${start + 1}-${start + visible} of ${row.items.length}` : '';
    const count = `${ticked.size} ticked`;
    return [...lines, t.dim(` ${[range, count].filter(Boolean).join(' · ')}`)];
  }

  private footer(columns: number): string[] {
    const t = this.theme;
    const row = this.rows().find((r) => r.id === this.focus);
    const typing = this.before !== undefined;
    const label = typing ? 'Done typing' : this.action();
    const button = this.onClick(t.active(` enter  ${truncate(label, columns - 9)} `), () =>
      this.key({ name: 'enter' }),
    );

    const keys: [string, string][] = typing
      ? [['esc', 'undo']]
      : row?.kind === 'list'
        ? [['space', 'tick'], ['a', 'all'], ['tab', 'next row']]
        : [
            ['↑↓', 'row'],
            row?.kind === 'text'
              ? ['type', 'to change']
              : row?.kind === 'toggles'
                ? ['space', 'switch']
                : ['←→', 'change'],
            ...(row?.kind === 'text'
              ? []
              : ([
                  ...(this.hasVideos ? [['m', this.showMore ? 'less' : 'more']] : []),
                  ...((this.showMore || !this.hasVideos) && this.input.commandFor
                    ? [['c', 'command']]
                    : []),
                ] as [string, string][])),
            ['esc', 'quit'],
          ];
    // In a narrow window, keep the first hints and the way out.
    while (keys.length > 2 && textWidth(hints(keys, t)) > columns) keys.splice(-2, 1);
    const right = hints(keys, t, (text, key) => {
      const press = HINT_KEYS[key];
      return press ? this.onClick(text, () => this.key(press)) : text;
    });
    return textWidth(button) + textWidth(right) + 2 > columns
      ? [button, right]
      : [spread(button, right, columns)];
  }

  /** What Enter will do, e.g. "Download 34 MB". */
  private action(): string {
    const scope = this.scope();
    const mode = this.mode();
    if (this.isPlaylist && scope === 'choose') {
      const chosen = this.chosenEntries();
      const total = chosen.reduce((sum, entry) => sum + (entry.duration ?? 0), 0);
      const videos = chosen.length === 1 ? '1 video' : `${chosen.length} videos`;
      return chosen.length === 0
        ? 'Download'
        : `Download ${videos}${total ? `, ${formatDuration(total)}` : ''}`;
    }
    if (this.isPlaylist && scope === 'all') {
      return this.list ? `Download ${this.list.playlist_count ?? 'all'} videos` : 'Download the playlist';
    }
    if (this.isPlaylist && scope === 'range') {
      const range = this.range();
      return range ? `Download videos ${range.start}-${range.stop}` : 'Download';
    }

    const chosen = this.input.urls.flatMap((url) => this.chosenItems(url));
    const isPosts = this.posts.size === this.input.urls.length;
    if (isPosts && (this.listed.length > 0 || chosen.some((item) => item.kind === 'photo'))) {
      return `Download ${countItems(chosen)}`.trim();
    }

    const quality = this.value('quality');
    const size =
      mode === 'video' || mode === 'video-only'
        ? this.size({
            cap: quality === 'best' ? Infinity : Number(quality),
            audio: mode === 'video',
          })
        : mode === 'audio' && this.value('audioFormat') === 'best'
          ? this.size({ video: false })
          : undefined;
    return size == null ? 'Download' : `Download ${formatSize(size)}`;
  }
}

function toggle(set: Set<string>, value: string): void {
  if (!set.delete(value)) set.add(value);
}

/** Keep an index within `length` items. */
function clamp(index: number, length: number): number {
  return Math.max(0, Math.min(length - 1, index));
}

function centre(text: string, width: number): string {
  const space = Math.max(0, width - textWidth(text));
  const left = Math.floor(space / 2);
  return ' '.repeat(left) + text + ' '.repeat(space - left);
}
