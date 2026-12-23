import { isLoginSource, LOGIN_SOURCES } from './login.js';
import { fullPath } from './media.js';
import type {
  Answers,
  AudioFormat,
  AudioQuality,
  ContainerPref,
  FilenamePreset,
  MediaMode,
  PlaylistMode,
  SubtitleMode,
  VideoQuality,
} from './types.js';

export type CliOptions = {
  showCommand?: boolean;
  batchFile?: string;
  yes?: boolean;
  mode?: string;
  quality?: string;
  container?: string;
  audioFormat?: string;
  audioQuality?: string;
  output?: string;
  filename?: string;
  subs?: string;
  subLangs?: string;
  autoSubs?: boolean;
  playlist?: string;
  playlistRange?: string;
  embedThumbnail?: boolean;
  embedMetadata?: boolean;
  sponsorblock?: boolean;
  loginFrom?: string;
};

/** A command-line option the user has to correct. */
export class OptionError extends Error {}

/** Answers already given as command-line options; undefined means "not given". */
export type Presets = {
  mode?: MediaMode;
  videoQuality?: VideoQuality;
  container?: ContainerPref;
  audioFormat?: AudioFormat;
  audioQuality?: AudioQuality;
  subtitleMode?: SubtitleMode;
  subtitleLanguages?: string[];
  /** False only for --no-auto-subs. */
  autoSubtitles?: boolean;
  playlist?: PlaylistMode;
  outputDir?: string;
  filenamePreset?: FilenamePreset;
  embedThumbnail?: boolean;
  embedMetadata?: boolean;
  sponsorBlock?: boolean;
  /** Browser to take the Instagram login from; "none" to do without. */
  login?: string;
};

function pick<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  name: string,
): T | undefined {
  if (value == null) return undefined;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new OptionError(
    `Invalid ${name}: ${value}. Expected one of: ${allowed.join(', ')}`,
  );
}

function parseQuality(value: string | undefined): VideoQuality | undefined {
  if (value == null) return undefined;
  if (!value || value === 'best') return 'best';
  if (value === '1080' || value === '720' || value === '480') return value;
  const height = Number(value.replace(/p$/i, ''));
  if (Number.isInteger(height) && height > 0) return { height };
  throw new OptionError(`Invalid quality: ${value}. Use best, 1080, 720, 480, or a height like 1440.`);
}

function parsePlaylist(options: CliOptions): PlaylistMode | undefined {
  const explicit = pick(
    options.playlist,
    ['auto', 'single', 'all', 'range'] as const,
    'playlist',
  );
  const kind = explicit ?? (options.playlistRange != null ? 'range' : undefined);
  if (!kind) return undefined;
  if (options.playlistRange != null && kind !== 'range') {
    throw new OptionError(
      `--playlist-range cannot be combined with --playlist ${kind}.`,
    );
  }
  if (kind !== 'range') return { kind };

  if (!options.playlistRange) {
    throw new OptionError('--playlist range requires --playlist-range <start:stop>');
  }
  const [startRaw, stopRaw] = options.playlistRange.split(':');
  const start = Number(startRaw);
  const stop = Number(stopRaw);
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(stop) ||
    start < 1 ||
    stop < start
  ) {
    throw new OptionError('Invalid --playlist-range. Use a 1-based inclusive range like 2:5.');
  }
  return { kind: 'range', start, stop };
}

function parseLogin(value: string | undefined): string | undefined {
  if (value === undefined || value === 'none' || isLoginSource(value)) return value;
  throw new OptionError(
    `Invalid login-from: ${value}. Expected none or one of: ${LOGIN_SOURCES.join(', ')}. A profile can follow, as in chrome:Default.`,
  );
}

function parseLanguages(value: string | undefined): string[] | undefined {
  return value
    ?.split(',')
    .map((lang) => lang.trim())
    .filter(Boolean);
}

/** Validate the command-line options and collect the answers they give. */
export function presetsFromOptions(options: CliOptions): Presets {
  return {
    mode: pick(
      options.mode,
      ['video', 'audio', 'video-only', 'subs-only', 'thumbnail-only'],
      'mode',
    ),
    videoQuality: parseQuality(options.quality),
    container: pick(options.container, ['best', 'mp4', 'mkv', 'webm'], 'container'),
    audioFormat: pick(
      options.audioFormat,
      ['best', 'mp3', 'm4a', 'opus', 'flac', 'wav'],
      'audio-format',
    ),
    audioQuality: pick(options.audioQuality, ['best', 'good'], 'audio-quality'),
    subtitleMode: pick(options.subs, ['none', 'embed', 'write', 'both'], 'subs'),
    subtitleLanguages: parseLanguages(options.subLangs),
    autoSubtitles: options.autoSubs,
    playlist: parsePlaylist(options),
    // Absolute, so that yt-dlp reports where it saved each file.
    outputDir: options.output && fullPath(options.output),
    filenamePreset: pick(
      options.filename,
      ['title', 'title-channel', 'title-date'],
      'filename',
    ),
    embedThumbnail: options.embedThumbnail,
    embedMetadata: options.embedMetadata,
    sponsorBlock: options.sponsorblock,
    login: parseLogin(options.loginFrom),
  };
}

/** Answers for a `--yes` run: the given options, with defaults for the rest. */
export function answersFromOptions(urls: string[], options: CliOptions): Answers {
  const given = presetsFromOptions(options);
  const mode = given.mode ?? 'video';
  const hasVideo = mode === 'video' || mode === 'video-only';
  const subtitleMode =
    given.subtitleMode ?? (mode === 'subs-only' ? 'write' : 'none');

  return {
    urls,
    mode,
    videoQuality: hasVideo ? (given.videoQuality ?? 'best') : undefined,
    container: hasVideo ? (given.container ?? 'best') : undefined,
    audioFormat: mode === 'audio' ? (given.audioFormat ?? 'best') : undefined,
    audioQuality: mode === 'audio' ? (given.audioQuality ?? 'best') : undefined,
    subtitles: {
      mode: subtitleMode,
      languages: given.subtitleLanguages ?? [],
      // A requested language often exists only as an auto-caption, so accept
      // those by default; yt-dlp still prefers a manual track when there is one.
      includeAutoGenerated:
        subtitleMode !== 'none' && given.autoSubtitles !== false,
    },
    playlist: given.playlist ?? { kind: 'auto' },
    outputDir: given.outputDir ?? process.cwd(),
    filenamePreset: given.filenamePreset ?? 'title',
    embedThumbnail: Boolean(given.embedThumbnail),
    embedMetadata: Boolean(given.embedMetadata),
    sponsorBlock: Boolean(given.sponsorBlock),
    showCommand: Boolean(options.showCommand),
  };
}
