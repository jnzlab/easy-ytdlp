import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Answers, VideoFormat, VideoMeta } from './types.js';

export function looksLikeUrl(input: string): boolean {
  try {
    const u = new URL(input);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isInstagramUrl(url: string): boolean {
  return looksLikeUrl(url) && /(?:^|\.)instagram\.com$/.test(new URL(url).hostname);
}

/** Split user-provided text into individual URLs (space, comma, or newline separated). */
export function splitUrlList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** e.g. "3:33" or "1:02:05"; empty when unknown. */
export function formatDuration(seconds?: number | null): string {
  if (seconds == null || Number.isNaN(seconds)) return '';
  const s = Math.floor(seconds);
  const two = (n: number) => String(n).padStart(2, '0');
  const minutes = Math.floor(s / 60) % 60;
  return s >= 3600
    ? `${Math.floor(s / 3600)}:${two(minutes)}:${two(s % 60)}`
    : `${minutes}:${two(s % 60)}`;
}

/** Shorten the home folder to `~`. */
export function shortPath(path: string): string {
  const home = homedir();
  return path === home || path.startsWith(`${home}/`) || path.startsWith(`${home}\\`)
    ? `~${path.slice(home.length)}`
    : path;
}

/** The absolute folder meant by a typed one, which may start with `~`. */
export function fullPath(path: string): string {
  return resolve(/^~(?=$|[\\/])/.test(path) ? join(homedir(), path.slice(1)) : path);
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

/** Whether a video, or every video of a post, is taller than wide. */
export function isUpright(meta: VideoMeta): boolean {
  const videos = (meta.entries ?? [meta]).filter((video) => video.formats?.length);
  return (
    videos.length > 0 &&
    videos.every((video) =>
      video.formats!.some((f) => hasVideo(f) && (f.width ?? 0) > 0 && f.height! > f.width!),
    )
  );
}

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
export function totalSize(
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
export const ORIGINAL_CAPTIONS = '.*-orig';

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

/** Whether this link is, or is part of, a playlist. */
export function isPlaylistUrl(url: string, meta: VideoMeta): boolean {
  if (meta.playlist || meta._type === 'playlist') return true;
  try {
    const u = new URL(url);
    return u.searchParams.has('list');
  } catch {
    return false;
  }
}

export type PlaylistEntry = { index: number; url: string; title: string; duration?: number };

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

/** One line about the choices made, e.g. "1080p · to ~/Downloads". */
export function describeAnswers(answers: Answers): string {
  const { mode, videoQuality, audioFormat, playlist, posts } = answers;
  const jobs = answers.urls.flatMap((url) => posts?.[url] ?? [undefined]);
  if (jobs.length > 0 && jobs.every((part) => part?.kind === 'photo')) {
    return `Full size · to ${shortPath(answers.outputDir)}`;
  }
  const quality = typeof videoQuality === 'object' ? videoQuality.height : videoQuality;
  const what = {
    video: quality === 'best' || !quality ? 'Best quality' : `${quality}p`,
    'video-only': `${quality === 'best' || !quality ? 'Best quality' : `${quality}p`}, no sound`,
    audio: audioFormat === 'best' || !audioFormat ? 'Original audio' : `Audio, ${audioFormat}`,
    'subs-only': 'Subtitles',
    'thumbnail-only': 'Thumbnail',
  }[mode];
  const range =
    playlist.kind === 'range' ? `Videos ${playlist.start}-${playlist.stop}` : '';
  return [range, what, `to ${shortPath(answers.outputDir)}`].filter(Boolean).join(' · ');
}
