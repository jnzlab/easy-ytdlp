import * as p from '@clack/prompts';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type {
  Answers,
  AudioFormat,
  AudioQuality,
  ContainerPref,
  FilenamePreset,
  MediaMode,
  PlaylistMode,
  SubtitleMode,
  VideoFormat,
  VideoMeta,
  VideoQuality,
} from './types.js';
import type { Presets } from './options.js';
import { loadPreferences, savePreferences } from './preferences.js';
import { contentWidth, showNote, truncate } from './ui.js';

function isCancel(value: unknown): boolean {
  return p.isCancel(value);
}

function exitOnCancel(value: unknown): asserts value is NonNullable<typeof value> {
  if (isCancel(value)) {
    p.cancel('Cancelled.');
    process.exit(0);
  }
}

function looksLikeUrl(input: string): boolean {
  try {
    const u = new URL(input);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Split user-provided text into individual URLs (space, comma, or newline separated). */
function splitUrlList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function formatDuration(seconds?: number): string {
  if (seconds == null || Number.isNaN(seconds)) return 'unknown duration';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/** e.g. "9.1 MB", "244 MB", "1.3 GB" */
export function formatSize(bytes: number): string {
  const [value, unit] =
    bytes >= 1e9 ? [bytes / 1e9, 'GB'] : bytes >= 1e6 ? [bytes / 1e6, 'MB'] : [bytes / 1e3, 'KB'];
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${unit}`;
}

const hasVideo = (f: VideoFormat) =>
  Boolean(f.height && f.vcodec && f.vcodec !== 'none');

/**
 * The smaller dimension, as in yt-dlp's `res` sort, so a vertical 1080x1920
 * video is 1080p.
 */
const resolutionOf = (f: VideoFormat) => Math.min(f.height!, f.width ?? f.height!);

/** Unique resolutions from formats that have video, highest first. */
export function availableResolutions(meta: VideoMeta): number[] {
  const resolutions = (meta.formats ?? []).filter(hasVideo).map(resolutionOf);
  return [...new Set(resolutions)].sort((a, b) => b - a);
}

/**
 * Bytes yt-dlp will download for one video, or undefined when the site doesn't
 * say. Mirrors its choice of formats (see `buildFlags`): the best one within
 * the resolution cap, plus the best audio unless the video already has sound.
 */
export function downloadSize(
  meta: VideoMeta,
  want: { cap?: number; video?: boolean; audio?: boolean },
): number | undefined {
  const { cap = Infinity, video = true, audio = true } = want;
  const formats = meta.formats ?? [];
  const parts: (VideoFormat | undefined)[] = [];

  if (video) {
    const candidates = formats.filter(
      (f) => hasVideo(f) && (audio || f.acodec === 'none'),
    );
    const resolutions = candidates.map(resolutionOf);
    const within = resolutions.filter((r) => r <= cap);
    const picked = within.length > 0 ? Math.max(...within) : Math.min(...resolutions);
    // yt-dlp lists formats from worst to best.
    parts.push(candidates.filter((f) => resolutionOf(f) === picked).at(-1));
  }
  if (audio && (!video || parts[0]?.acodec === 'none')) {
    parts.push(
      formats.filter((f) => f.vcodec === 'none' && f.acodec !== 'none').at(-1),
    );
  }

  let total = 0;
  for (const part of parts) {
    const bytes =
      part?.filesize ??
      part?.filesize_approx ??
      (part?.tbr && meta.duration ? (part.tbr * 1000 * meta.duration) / 8 : undefined);
    if (!bytes) return undefined;
    total += bytes;
  }
  return total;
}

/** Combined size of several videos; undefined unless every one is known. */
function totalSize(
  metas: VideoMeta[],
  want: Parameters<typeof downloadSize>[1],
): number | undefined {
  const sizes = metas.map((meta) => downloadSize(meta, want));
  return sizes.length > 0 && sizes.every((size) => size != null)
    ? sizes.reduce<number>((sum, size) => sum + size!, 0)
    : undefined;
}

export interface SubtitleChoices {
  /** Language codes to offer the user. */
  langs: string[];
  /**
   * True when `langs` came from automatic captions because the video has no
   * manual subtitle tracks. The caller must then request `--write-auto-subs`
   * or yt-dlp downloads nothing at all for those languages.
   */
  automatic: boolean;
}

function langKeys(tracks: Record<string, unknown[]> | undefined): string[] {
  const langs = new Set<string>();
  for (const key of Object.keys(tracks ?? {})) {
    // Live chat is exposed as a subtitle track but is never what a user means.
    if (key && key !== 'live_chat') langs.add(key);
  }
  return [...langs].sort();
}

/**
 * Subtitle languages from metadata, preferring manual tracks and falling
 * back to automatic captions — reporting which of the two it picked so the
 * flag builder knows whether `--write-auto-subs` is required.
 */
export function availableSubtitleLangs(meta: VideoMeta): SubtitleChoices {
  const manual = langKeys(meta.subtitles);
  if (manual.length > 0) return { langs: manual, automatic: false };
  return { langs: langKeys(meta.automatic_captions), automatic: true };
}

/** Matches YouTube's untranslated auto-caption track, e.g. `en-orig`. */
const ORIGINAL_CAPTIONS = '.*-orig';

/**
 * The auto-captions worth fetching when no language was named: just the
 * original where the site marks it (YouTube machine-translates it into ~160
 * others), otherwise everything on offer.
 */
export function defaultAutoCaptions(langs: string[]): string[] {
  return langs.some((lang) => lang.endsWith('-orig'))
    ? [ORIGINAL_CAPTIONS]
    : langs;
}

/** Ask which subtitle languages to fetch, tracking their source. */
async function pickSubtitleLangs(
  meta: VideoMeta,
  given: Presets,
): Promise<{ languages: string[]; includeAutoGenerated: boolean }> {
  const allowAuto = given.autoSubtitles !== false;
  if (given.subtitleLanguages) {
    return {
      languages: given.subtitleLanguages,
      includeAutoGenerated: allowAuto,
    };
  }

  const { langs, automatic } = availableSubtitleLangs(
    allowAuto ? meta : { ...meta, automatic_captions: {} },
  );

  if (langs.length === 0) {
    p.log.warn('No subtitle languages found in metadata — will request "all".');
    // Nothing to go on, so allow both sources rather than silently fetching none.
    return { languages: ['all'], includeAutoGenerated: allowAuto };
  }

  const suffix = automatic ? ' (auto-generated)' : '';
  const everything = automatic ? defaultAutoCaptions(langs) : ['all'];
  const originalOnly = everything[0] === ORIGINAL_CAPTIONS;
  const picked = await p.multiselect({
    message: 'Which subtitle languages?',
    options: [
      {
        value: 'all',
        label: `${originalOnly ? 'Original language' : 'All languages'}${suffix}`,
      },
      ...langs.map((l) => ({ value: l, label: `${l}${suffix}` })),
    ],
    required: true,
  });
  exitOnCancel(picked);
  const sel = picked as string[];
  return {
    languages: sel.includes('all') ? everything : sel,
    includeAutoGenerated: automatic,
  };
}

/** Whether the playlist-scope question applies to this URL. */
export function isPlaylistUrl(url: string, meta: VideoMeta): boolean {
  if (meta.playlist || meta._type === 'playlist') return true;
  try {
    const u = new URL(url);
    return u.searchParams.has('list');
  } catch {
    return false;
  }
}

/** Fetch metadata while the wizard is running. */
export type FetchMeta = (
  url: string,
  options?: { wholePlaylist?: boolean },
) => Promise<VideoMeta>;

type PlaylistEntry = { index: number; url: string; title: string; duration?: number };

/**
 * The downloadable videos of a playlist, numbered as listed. Looks inside
 * nested playlists (channel tabs) and leaves out removed and private videos.
 */
export function playlistEntries(meta: VideoMeta): PlaylistEntry[] {
  const flatten = (entries: VideoMeta[]): VideoMeta[] =>
    entries.flatMap((entry) => (entry.entries ? flatten(entry.entries) : [entry]));

  return flatten(meta.entries ?? []).flatMap((entry, i) => {
    const url = entry.url ?? entry.webpage_url;
    const gone = /^\[(?:Private|Deleted) video\]$/.test(entry.title ?? '');
    if (!url || !looksLikeUrl(url) || gone) return [];
    return [
      {
        index: i + 1,
        url,
        title: entry.title ?? url,
        duration: entry.duration ?? undefined,
      },
    ];
  });
}

/** e.g. "8 videos · 1h 2m 5s"; leaves the time out when any video lacks one. */
export function playlistSize(meta: VideoMeta): string {
  const durations = playlistEntries(meta).map((entry) => entry.duration);
  const videos = meta.playlist_count ?? (durations.length || '?');
  const count = videos === 1 ? '1 video' : `${videos} videos`;
  if (durations.length === 0 || durations.some((d) => d == null)) return count;
  const total = durations.reduce<number>((sum, d) => sum + (d ?? 0), 0);
  return `${count} · ${formatDuration(total)}`;
}

/** Let the user tick videos off the playlist. */
async function chooseVideos(entries: PlaylistEntry[]): Promise<PlaylistEntry[]> {
  const numberWidth = String(entries.at(-1)!.index).length;
  const picked = await p.multiselect({
    message: 'Choose videos (space to select, a for all, enter to confirm)',
    options: entries.map((entry) => {
      const duration =
        entry.duration == null ? '' : ` · ${formatDuration(entry.duration)}`;
      const title = truncate(
        entry.title,
        contentWidth(12) - numberWidth - duration.length,
      );
      return {
        value: String(entry.index),
        label: `${String(entry.index).padStart(numberWidth)}. ${title}${duration}`,
      };
    }),
    maxItems: 12,
    required: true,
  });
  exitOnCancel(picked);
  const indexes = new Set(picked as string[]);
  return entries.filter((entry) => indexes.has(String(entry.index)));
}

type PlaylistScope = { playlist: PlaylistMode; urls: string[] };

/**
 * Ask how much of a playlist to download.
 *
 * This runs for every playlist URL, not just when advanced options are
 * requested: the scope is the whole point of pasting a playlist link, and
 * defaulting it silently meant a bare playlist URL downloaded exactly one
 * video after the wizard had just reported "N videos".
 */
async function askPlaylistScope(
  url: string,
  meta: VideoMeta,
  fetchMeta?: FetchMeta,
): Promise<PlaylistScope> {
  const bare = meta._type === 'playlist';
  // A video link only describes the video, so its playlist is listed on demand.
  let list = bare ? meta : undefined;

  while (true) {
    const count = list?.playlist_count ?? undefined;
    const canChoose = list ? playlistEntries(list).length > 0 : fetchMeta != null;
    const whole = { value: 'all', label: 'Whole playlist' };
    const choose = { value: 'choose', label: 'Choose videos…' };
    const range = { value: 'range', label: 'A range, by position…' };

    const pl = await p.select({
      message: bare
        ? `This is a playlist${count ? ` (${count} videos)` : ''}. What should we download?`
        : 'This video is part of a playlist. What should we download?',
      // A bare playlist link almost always means "the playlist"; a watch link
      // that happens to carry ?list= almost always means "this video".
      initialValue: bare ? 'all' : 'single',
      options: [
        ...(bare ? [] : [{ value: 'single', label: 'Just this video' }]),
        whole,
        ...(canChoose ? [choose] : []),
        range,
      ],
    });
    exitOnCancel(pl);

    if (pl === 'single') return { playlist: { kind: 'single' }, urls: [url] };
    if (pl === 'all') return { playlist: { kind: 'all' }, urls: [url] };
    if (pl === 'range') {
      return { playlist: await askPlaylistRange(count), urls: [url] };
    }

    if (!list) {
      const spinner = p.spinner();
      spinner.start('Loading the playlist…');
      try {
        list = await fetchMeta!(url, { wholePlaylist: true });
        spinner.stop(`${list.title ?? 'Playlist'} · ${playlistSize(list)}`);
      } catch (err) {
        spinner.stop('Could not load the playlist');
        p.log.error(err instanceof Error ? err.message : String(err));
        fetchMeta = undefined;
        continue;
      }
    }

    const entries = playlistEntries(list);
    if (entries.length === 0) {
      p.log.warn('No downloadable videos found in this playlist.');
      continue;
    }
    // Download by each video's own link, not its position: YouTube generates
    // Mix playlists anew on every request, so positions don't stay put.
    const chosen = await chooseVideos(entries);
    return {
      playlist: { kind: 'chosen', count: chosen.length, total: entries.length },
      urls: chosen.map((entry) => entry.url),
    };
  }
}

async function askPlaylistRange(count?: number): Promise<PlaylistMode> {
  const start = await p.text({
    message: 'Playlist start index (1-based)',
    initialValue: '1',
    validate: (v) => {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1) return 'Enter a positive integer';
    },
  });
  exitOnCancel(start);
  const stop = await p.text({
    message: 'Playlist stop index (inclusive)',
    initialValue: String(count ?? 10),
    validate: (v) => {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1) return 'Enter a positive integer';
      if (n < Number(start)) return 'Stop index must not be before the start';
    },
  });
  exitOnCancel(stop);
  return { kind: 'range', start: Number(start), stop: Number(stop) };
}

export function modeLabel(mode: MediaMode): string {
  const labels: Record<MediaMode, string> = {
    video: 'Video with audio',
    audio: 'Audio only',
    'video-only': 'Video only',
    'subs-only': 'Subtitles only',
    'thumbnail-only': 'Thumbnail only',
  };
  return labels[mode];
}

export function filenameLabel(preset: FilenamePreset): string {
  const labels: Record<FilenamePreset, string> = {
    title: 'Title only',
    'title-channel': 'Title + Channel',
    'title-date': 'Title + Upload Date',
  };
  return labels[preset];
}

export function playlistLabel(playlist: PlaylistMode): string {
  if (playlist.kind === 'auto') {
    return 'As linked (playlist links download in full)';
  }
  if (playlist.kind === 'single') return 'Just this video';
  if (playlist.kind === 'all') return 'Whole playlist';
  if (playlist.kind === 'chosen') {
    return `${playlist.count} chosen of ${playlist.total}`;
  }
  return `Playlist items ${playlist.start}:${playlist.stop}`;
}

export function videoQualityLabel(quality?: VideoQuality): string {
  if (!quality || quality === 'best') return 'Best available';
  return `Up to ${typeof quality === 'object' ? quality.height : quality}p`;
}

function subtitleLanguagesLabel(languages: string[]): string {
  if (languages.length === 0) return 'all';
  return languages
    .map((lang) => (lang === ORIGINAL_CAPTIONS ? 'original language' : lang))
    .join(', ');
}

export function summarizeAnswers(answers: Answers, sourceCount = answers.urls.length): string {
  const lines = [
    'Download',
    `  Mode        ${modeLabel(answers.mode)}`,
    answers.mode === 'video' || answers.mode === 'video-only'
      ? `  Quality     ${videoQualityLabel(answers.videoQuality)}`
      : null,
    answers.container ? `  Container   ${answers.container}` : null,
    answers.mode === 'audio'
      ? `  Audio       ${answers.audioFormat ?? 'best'} (${answers.audioQuality ?? 'best'})`
      : null,
    '',
    'Sources',
    `  URLs        ${sourceCount}`,
    `  Playlist    ${playlistLabel(answers.playlist)}`,
    '',
    'Output',
    `  Folder      ${answers.outputDir}`,
    `  Filename    ${filenameLabel(answers.filenamePreset)}`,
    '',
    'Extras',
    answers.subtitles.mode !== 'none'
      ? `  Subtitles   ${answers.subtitles.mode} [${subtitleLanguagesLabel(answers.subtitles.languages)}]`
      : '  Subtitles   none',
    answers.embedThumbnail ? '  Thumbnail   embed' : null,
    answers.embedMetadata ? '  Metadata    embed' : null,
    answers.sponsorBlock ? '  SponsorBlock remove segments' : null,
  ];

  return lines.filter((line) => line != null).join('\n');
}

export async function promptUrls(initial?: string[]): Promise<string[]> {
  if (initial && initial.length > 0) {
    for (const u of initial) {
      if (!looksLikeUrl(u)) {
        p.log.error(`Invalid URL: ${u}`);
        process.exit(1);
      }
    }
    return initial;
  }

  const input = await p.text({
    message: 'Paste video URL(s)',
    placeholder: 'One or more URLs, separated by spaces or commas',
    initialValue: '',
    validate: (v) => {
      if (!v?.trim()) return 'At least one URL is required';
      const urls = splitUrlList(v.trim());
      if (urls.length === 0) return 'At least one valid URL is required';
      for (const u of urls) {
        if (!looksLikeUrl(u)) return `Invalid URL: ${u}`;
      }
    },
  });
  exitOnCancel(input);
  return splitUrlList(String(input).trim());
}

/** Ask where to save, starting from (and remembering) the last folder used. */
async function askOutputDir(): Promise<string> {
  const prefs = await loadPreferences();
  const outDir = await p.text({
    message: 'Destination folder',
    initialValue: prefs.outputDir ?? join(homedir(), 'Downloads'),
    validate: (v) => (!v?.trim() ? 'Folder is required' : undefined),
  });
  exitOnCancel(outDir);
  const outputDir = String(outDir).trim();
  await savePreferences({ ...prefs, outputDir });
  return outputDir;
}

/**
 * Run the full adaptive question flow and return Answers. Questions already
 * answered on the command line (`given`) are skipped.
 */
export interface WizardContext {
  fetchMeta?: FetchMeta;
  /** Metadata of every pasted link, `{}` where unknown. Defaults to `meta`. */
  all?: VideoMeta[];
}

export async function askQuestions(
  url: string,
  meta: VideoMeta,
  given: Presets = {},
  { fetchMeta, all = [meta] }: WizardContext = {},
): Promise<Answers> {
  const { playlist, urls }: PlaylistScope =
    !given.playlist && isPlaylistUrl(url, meta)
      ? await askPlaylistScope(url, meta, fetchMeta)
      : { playlist: given.playlist ?? { kind: 'auto' }, urls: [url] };
  // Formats describe the pasted video, not the rest of its playlist.
  const videos = playlist.kind === 'auto' || playlist.kind === 'single' ? all : [];

  const mode = given.mode ?? (await p.select({
    message: 'What do you want to download?',
    options: [
      { value: 'video' as MediaMode, label: 'Video (with audio)' },
      { value: 'audio' as MediaMode, label: 'Audio only' },
      { value: 'video-only' as MediaMode, label: 'Video only (no audio)' },
      { value: 'subs-only' as MediaMode, label: 'Subtitles only' },
      { value: 'thumbnail-only' as MediaMode, label: 'Thumbnail only' },
    ],
  }));
  exitOnCancel(mode);
  const selectedMode = mode as MediaMode;

  const wantsVideo = selectedMode === 'video' || selectedMode === 'video-only';
  let videoQuality = wantsVideo ? given.videoQuality : undefined;
  let container: ContainerPref | undefined = wantsVideo
    ? (given.container ?? 'best')
    : undefined;
  let audioFormat = selectedMode === 'audio' ? given.audioFormat : undefined;
  let audioQuality = selectedMode === 'audio' ? given.audioQuality : undefined;
  let subMode: SubtitleMode = 'none';
  let subLangs: string[] = [];
  let subAuto = false;
  let filenamePreset: FilenamePreset = given.filenamePreset ?? 'title';
  let extras = [
    given.embedThumbnail && 'thumbnail',
    given.embedMetadata && 'metadata',
    given.sponsorBlock && 'sponsorblock',
  ].filter((extra) => typeof extra === 'string');

  if (wantsVideo && !videoQuality) {
    const resolutions = [...new Set(videos.flatMap(availableResolutions))].sort(
      (a, b) => b - a,
    );
    const audio = selectedMode === 'video';
    const sizes = resolutions.map((cap) => totalSize(videos, { cap, audio }));

    const q = await p.select({
      message:
        videos.length > 1 && sizes.some((size) => size != null)
          ? `Video quality? (sizes are for all ${videos.length} videos)`
          : 'Video quality?',
      options:
        resolutions.length > 0
          ? resolutions.map((resolution, i) => ({
              value: i === 0 ? 'best' : String(resolution),
              label: [
                `${resolution}p`.padEnd(5),
                sizes[i] == null ? '' : formatSize(sizes[i]).padStart(6),
                i === 0 ? '(best)' : '',
              ]
                .filter(Boolean)
                .join('  ')
                .trimEnd(),
            }))
          : [
              { value: 'best', label: 'Best available' },
              { value: '1080', label: 'Up to 1080p' },
              { value: '720', label: 'Up to 720p' },
              { value: '480', label: 'Up to 480p' },
            ],
    });
    exitOnCancel(q);
    videoQuality = q === 'best' ? 'best' : { height: Number(q) };
  }

  if (selectedMode === 'audio' && !audioFormat) {
    const size = totalSize(videos, { video: false });
    const fmt = await p.select({
      message: 'Audio format?',
      options: [
        { value: 'mp3' as AudioFormat, label: 'mp3' },
        { value: 'm4a' as AudioFormat, label: 'm4a' },
        { value: 'opus' as AudioFormat, label: 'opus' },
        { value: 'flac' as AudioFormat, label: 'flac' },
        { value: 'wav' as AudioFormat, label: 'wav' },
        {
          value: 'best' as AudioFormat,
          label: `Best (no convert)${size == null ? '' : ` · ${formatSize(size)}`}`,
        },
      ],
    });
    exitOnCancel(fmt);
    audioFormat = fmt as AudioFormat;
  }

  if (selectedMode === 'audio' && !audioQuality) {
    const aq = await p.select({
      message: 'Audio quality?',
      options: [
        { value: 'best', label: 'Best' },
        { value: 'good', label: 'Good (smaller file)' },
      ],
    });
    exitOnCancel(aq);
    audioQuality = aq as 'best' | 'good';
  }

  if (selectedMode === 'subs-only') {
    subMode = 'write';
    ({ languages: subLangs, includeAutoGenerated: subAuto } =
      await pickSubtitleLangs(meta, given));
  } else if (given.subtitleMode) {
    subMode = given.subtitleMode;
    subLangs = given.subtitleLanguages ?? [];
    subAuto = subMode !== 'none' && given.autoSubtitles !== false;
  }

  const outputDir = given.outputDir ?? (await askOutputDir());

  const customize =
    selectedMode === 'subs-only' || selectedMode === 'thumbnail-only'
      ? false
      : await p.confirm({
          message: 'Customize advanced options?',
          initialValue: false,
        });
  exitOnCancel(customize);

  if (customize && wantsVideo && !given.container) {
    const c = await p.select({
      message: 'Container preference?',
      options: [
        { value: 'best' as ContainerPref, label: 'Best available' },
        { value: 'mp4' as ContainerPref, label: 'mp4' },
        { value: 'mkv' as ContainerPref, label: 'mkv' },
        { value: 'webm' as ContainerPref, label: 'webm' },
      ],
    });
    exitOnCancel(c);
    container = c as ContainerPref;
  }

  if (customize && !given.subtitleMode) {
    const wantSubs = await p.confirm({
      message: 'Download subtitles?',
      initialValue: false,
    });
    exitOnCancel(wantSubs);

    if (wantSubs) {
      ({ languages: subLangs, includeAutoGenerated: subAuto } =
        await pickSubtitleLangs(meta, given));

      const how = await p.select({
        message: 'How should subtitles be saved?',
        options: [
          { value: 'embed' as SubtitleMode, label: 'Embed in the video' },
          { value: 'write' as SubtitleMode, label: 'Separate .srt / subtitle file' },
          { value: 'both' as SubtitleMode, label: 'Both embed and separate file' },
        ],
      });
      exitOnCancel(how);
      subMode = how as SubtitleMode;
    }
  }

  if (customize && !given.filenamePreset) {
    const pickedFilename = await p.select({
      message: 'Filename style?',
      options: [
        { value: 'title' as FilenamePreset, label: 'Title only' },
        {
          value: 'title-channel' as FilenamePreset,
          label: 'Title + Channel',
        },
        {
          value: 'title-date' as FilenamePreset,
          label: 'Title + Upload Date',
        },
      ],
    });
    exitOnCancel(pickedFilename);
    filenamePreset = pickedFilename as FilenamePreset;
  }

  if (customize) {
    const e = await p.multiselect({
      message: 'Extras (optional)',
      options: [
        {
          value: 'thumbnail',
          label: 'Embed thumbnail as cover art',
        },
        { value: 'metadata', label: 'Embed metadata' },
        {
          value: 'sponsorblock',
          label: 'SponsorBlock: remove sponsor segments',
        },
      ],
      initialValues: extras,
      required: false,
    });
    exitOnCancel(e);
    extras = e as string[];
  }

  const answers: Answers = {
    urls,
    mode: selectedMode,
    videoQuality,
    container,
    audioFormat,
    audioQuality,
    subtitles: {
      mode: subMode,
      languages: subLangs,
      includeAutoGenerated: subAuto,
    },
    playlist,
    outputDir,
    filenamePreset,
    embedThumbnail: extras.includes('thumbnail'),
    embedMetadata: extras.includes('metadata'),
    sponsorBlock: extras.includes('sponsorblock'),
    showCommand: false,
  };

  showNote(summarizeAnswers(answers), 'Summary');
  return answers;
}
