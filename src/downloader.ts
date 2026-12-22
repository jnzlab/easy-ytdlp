import { isAbsolute } from 'node:path';
import cliProgress from 'cli-progress';
import type { VideoMeta } from './types.js';
import type { YTDlpWrapInstance } from './yt-dlp-wrap.js';
import { ffmpegInstallHint } from './ffmpeg.js';
import { youtubeCompatFlags } from './youtube-compat.js';
import { isJsRuntimeError } from './deno.js';

export interface DownloadResult {
  filepaths: string[];
  /**
   * Set when yt-dlp failed after saving some files, e.g. a playlist with one
   * removed video: yt-dlp downloads the rest and still exits non-zero.
   */
  error?: string;
}

export type ProgressPayload = {
  percent: number;
  totalSize?: string;
  currentSpeed?: string;
  eta?: string;
};

/**
 * Live progress: `[download]  12.3% of 10.00MiB at 1.23MiB/s ETA 00:07`.
 * Fragmented (HLS/DASH) downloads estimate the size, which yt-dlp pads as
 * `of ~  10.00MiB`, and the speed may be `Unknown B/s`.
 */
const LIVE_PROGRESS_RE =
  /\[download\]\s+([\d.]+)%(?:\s+of\s+~?\s*(\S+))?(?:\s+at\s+(Unknown B\/s|\S+))?\s+ETA\s+(\S+)/i;

/** Printed once per finished stream: `[download] 100% of 10.00MiB in 00:05`. */
const STREAM_DONE_RE = /^\[download\]\s+100(?:\.0)?%.*\sin\s/i;

/** Post-processor labels we surface while ffmpeg/embeds run after 100%. */
const POSTPROCESS_RE =
  /^\[(?<name>Merger|ExtractAudio|EmbedSubtitle|EmbedThumbnail|Metadata|ModifyChapters|SponsorBlock|VideoRemuxer|VideoConvertor|MoveFiles|ThumbnailsConvertor|SubtitlesConvertor)\]/i;

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}

/** yt-dlp's messages without yt-dlp-wrap's framing, status lines and repeats. */
function cleanStderr(raw: string): string {
  const lines = stripAnsi(raw)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !/^(?:Error code: .*|Process error:|Stderr:)$/.test(line) &&
        !/^\[\w+\] (?:started|processing|finished)$/.test(line),
    );
  return [...new Set(lines)].join('\n') || raw.trim();
}

function humanizeError(raw: string, url = ''): string {
  const said = cleanStderr(raw);
  // Classify by what failed. Warnings often mention ffmpeg or a missing
  // library that had nothing to do with it.
  const lower = said
    .split('\n')
    .filter((line) => !/^warning:/i.test(line))
    .join('\n')
    .toLowerCase();
  const forbidden = /http error 403|403: forbidden/.test(lower);

  if (/ff(?:mpeg|probe)\S*(?: and \S+)? (?:not found|is not installed)/.test(lower)) {
    return [
      'Download or post-processing failed because ffmpeg/ffprobe is missing.',
      '',
      ffmpegInstallHint(),
      '',
      `yt-dlp said: ${said}`,
    ].join('\n');
  }

  if (lower.includes('postprocessing:')) {
    return [
      'The download finished, but ffmpeg could not process it.',
      'The chosen container or audio format may not support this video — try mkv or best.',
      '',
      `yt-dlp said: ${said}`,
    ].join('\n');
  }

  // Includes warnings: yt-dlp warns about the runtime, then fails on whatever
  // was missing as a result.
  if (isJsRuntimeError(said, url)) {
    return [
      'YouTube blocked the download (often HTTP 403) — usually because a JavaScript runtime is needed to solve YouTube challenges.',
      '',
      'easy-ytdlp enables Node automatically, but yt-dlp solves these challenges most reliably with Deno.',
      '',
      'If Deno does not help, also try:',
      '  1. Update the yt-dlp binary:  easy-ytdlp update-binary',
      '  2. Use Node 22+ (recommended by yt-dlp for the JS solver)',
      '',
      'More detail: https://github.com/yt-dlp/yt-dlp/wiki/EJS',
      '',
      `yt-dlp said: ${said}`,
    ].join('\n');
  }

  if (
    lower.includes('impersonat') ||
    (forbidden && said.toLowerCase().includes('impersonat'))
  ) {
    return [
      'This site asked for browser impersonation, but the required library is not available in the standalone yt-dlp binary.',
      'Try: easy-ytdlp update-binary',
      'Or see: https://github.com/yt-dlp/yt-dlp#impersonation',
      '',
      `yt-dlp said: ${said}`,
    ].join('\n');
  }

  if (forbidden) {
    return `The site refused the download (HTTP 403). It may need a login, or block automated downloads.\n\nyt-dlp said: ${said}`;
  }

  if (
    lower.includes('private video') ||
    lower.includes('this video is private')
  ) {
    return 'This video is private. Login/cookies are out of scope for easy-ytdlp — see yt-dlp authentication docs if you need them.';
  }

  if (
    /geo[- ]?restrict|(?:available|blocked)[^.\n]* (?:in|from) your (?:country|region|location)/.test(
      lower,
    )
  ) {
    return `This video appears geo-restricted or blocked in your region.\n\nyt-dlp said: ${said}`;
  }

  if (
    lower.includes('unsupported url') ||
    lower.includes('no suitable extractor') ||
    lower.includes('unable to extract')
  ) {
    return `That URL is not supported or could not be parsed.\n\nyt-dlp said: ${said}`;
  }

  if (lower.includes('video unavailable') || lower.includes('has been removed')) {
    return `This video is unavailable.\n\nyt-dlp said: ${said}`;
  }

  return said || 'Download failed for an unknown reason.';
}

/**
 * yt-dlp flags for describing one URL without downloading it.
 *
 * `-J --flat-playlist` prints a single JSON object either way: full metadata
 * for a video, or a cheap listing for anything yt-dlp treats as a playlist
 * (playlists, channels, feeds), without extracting every entry.
 *
 * YouTube frequently has no pre-merged format any more, so
 * `--ignore-no-formats-error` keeps metadata from depending on one.
 */
function metadataArgs(url: string, wholePlaylist: boolean): string[] {
  return [
    ...youtubeCompatFlags(),
    '-J',
    '--flat-playlist',
    // For a video link that also names its playlist, which of the two to describe.
    wholePlaylist ? '--yes-playlist' : '--no-playlist',
    // YouTube Mixes (list=RD…) never end, and listing hundreds takes a minute.
    ...(wholePlaylist && /[?&]list=RD/.test(url) ? ['-I', '1:100'] : []),
    '--ignore-no-formats-error',
    '-f',
    'b',
    url,
  ];
}

/** Videos in a playlist, looking inside nested ones such as channel tabs. */
function countVideos(entries: VideoMeta[]): number {
  return entries.reduce(
    (total, entry) => total + (entry.entries ? countVideos(entry.entries) : 1),
    0,
  );
}

/** Fetch video or playlist metadata (no download). */
export async function fetchMetadata(
  ytDlp: YTDlpWrapInstance,
  url: string,
  options: { wholePlaylist?: boolean } = {},
): Promise<VideoMeta> {
  try {
    const meta = JSON.parse(
      await ytDlp.execPromise(metadataArgs(url, options.wholePlaylist ?? false)),
    ) as VideoMeta | null;
    if (!meta) throw new Error('yt-dlp returned no information for this URL.');
    if (meta._type !== 'playlist') return meta;

    const entries = meta.entries ?? [];
    const nested = entries.some((entry) => entry.entries);
    return {
      ...meta,
      playlist_count: nested
        ? countVideos(entries)
        : (meta.playlist_count ?? entries.length),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(humanizeError(msg, url));
  }
}

/**
 * Parse a single yt-dlp stderr/stdout line for *live* download progress.
 * Ignores completion summaries like `100% of 12MiB in 00:01` (no ETA) —
 * those were freezing the bar at 100% after the first stream finished.
 */
export function parseProgressLine(line: string): ProgressPayload | null {
  const cleaned = stripAnsi(line).trim();
  // Completion summary: "100% of 12.3MiB in 00:01 at 5MiB/s" — not live
  if (/\bin\b/i.test(cleaned) && !/\bETA\b/i.test(cleaned)) {
    return null;
  }
  const m = cleaned.match(LIVE_PROGRESS_RE);
  if (!m) return null;
  const percent = parseFloat(m[1]!);
  if (!Number.isFinite(percent)) return null;
  return {
    percent,
    totalSize: m[2],
    currentSpeed: m[3],
    eta: m[4],
  };
}

export function parsePostprocessLine(line: string): string | null {
  const cleaned = stripAnsi(line).trim();
  if (/\sfinished$/.test(cleaned)) return null;
  const m = cleaned.match(POSTPROCESS_RE);
  if (!m?.groups?.name) return null;
  const labels: Record<string, string> = {
    Merger: 'Merging video + audio…',
    ExtractAudio: 'Extracting audio…',
    EmbedSubtitle: 'Embedding subtitles…',
    EmbedThumbnail: 'Embedding thumbnail…',
    Metadata: 'Embedding metadata…',
    ModifyChapters: 'Removing sponsor segments…',
    SponsorBlock: 'SponsorBlock…',
    VideoRemuxer: 'Remuxing…',
    VideoConvertor: 'Converting…',
    MoveFiles: 'Moving file…',
    ThumbnailsConvertor: 'Processing thumbnail…',
    SubtitlesConvertor: 'Processing subtitles…',
  };
  return labels[m.groups.name] ?? `${m.groups.name}…`;
}

/**
 * Flags we inject so progress is emitted as discrete lines (needed when
 * stdout/stderr are pipes, not a TTY).
 */
export function progressFlags(): string[] {
  return ['--newline', '--progress'];
}

/**
 * `--print` puts yt-dlp in quiet mode, which hides its `[Merger] …` lines.
 * This template reports each post-processing step even so. It only feeds our
 * own display, so it is left out of the command shown to the user.
 */
const POSTPROCESS_TEMPLATE_FLAGS = [
  '--progress-template',
  'postprocess:[%(progress.postprocessor)s] %(progress.status)s',
];

/**
 * Run yt-dlp with the given flags, show a progress bar, and collect
 * after_move:filepath lines printed by yt-dlp.
 *
 * Note: we parse the output ourselves because yt-dlp-wrap's own progress
 * events lack the speed and ETA of current yt-dlp versions.
 */
export async function runDownload(
  ytDlp: YTDlpWrapInstance,
  flags: string[],
  options: { label?: string; url?: string } = {},
): Promise<DownloadResult> {
  const filepaths: string[] = [];
  let lastError = '';
  let part = 1;

  // Leave a blank line so the bar isn't glued to clack's last log line
  console.log();

  const bar = new cliProgress.SingleBar(
    {
      // Use custom tokens — built-in `{eta}` is seconds-remaining and hits 0 at 100%
      format:
        '  {phase} |{bar}| {percentage}% | {dl_speed} | ETA {dl_eta}',
      barCompleteChar: '\u2588',
      barIncompleteChar: '\u2591',
      hideCursor: true,
      clearOnComplete: false,
      // CRITICAL: must be false — YouTube DASH hits 100% per stream; stopping
      // here froze the bar while audio/merge still ran for minutes.
      stopOnComplete: false,
      forceRedraw: true,
      stream: process.stderr,
    },
    cliProgress.Presets.shades_classic,
  );

  let barStarted = false;
  let lastPercent = 0;
  let streamDone = false;

  /** e.g. "Downloading 1 of 3 (2)" for the second stream of the first URL. */
  const downloadPhase = () =>
    ['Downloading', options.label, part > 1 ? `(${part})` : '']
      .filter(Boolean)
      .join(' ');

  const ensureBar = () => {
    if (!barStarted) {
      bar.start(100, 0, {
        phase: downloadPhase(),
        dl_speed: 'starting…',
        dl_eta: '—',
      });
      barStarted = true;
    }
  };

  const updateBar = (progress: ProgressPayload) => {
    const percent = Math.min(100, Math.max(0, progress.percent));
    if (!Number.isFinite(percent)) return;

    // New stream after a finished one (e.g. video 100% → audio 0%). A falling
    // percentage alone doesn't mean that: fragmented downloads revise theirs.
    if (streamDone) {
      part += 1;
      streamDone = false;
    }
    lastPercent = percent;

    ensureBar();
    bar.update(percent, {
      phase: downloadPhase(),
      dl_speed: progress.currentSpeed ?? 'N/A',
      dl_eta: progress.eta && progress.eta !== 'Unknown' ? progress.eta : '—',
    });
  };

  const setPhase = (phase: string) => {
    ensureBar();
    // Keep current percent; just refresh the label during post-processing
    bar.update(Math.min(99, Math.max(lastPercent, 1)), {
      phase,
      dl_speed: '…',
      dl_eta: '—',
    });
  };

  const handleLine = (raw: string) => {
    const trimmed = stripAnsi(raw).trim();
    if (!trimmed) return;

    if (STREAM_DONE_RE.test(trimmed)) {
      streamDone = true;
      return;
    }

    const progress = parseProgressLine(trimmed);
    if (progress) {
      updateBar(progress);
      return;
    }

    const post = parsePostprocessLine(trimmed);
    if (post) {
      setPhase(post);
    }
  };

  const execFlags = [
    ...youtubeCompatFlags(),
    ...progressFlags(),
    ...POSTPROCESS_TEMPLATE_FLAGS,
    ...flags,
  ];

  return new Promise((resolve, reject) => {
    const fail = (raw: string) => {
      const message = humanizeError(raw, options.url);
      if (filepaths.length > 0) resolve({ filepaths, error: message });
      else reject(new Error(message));
    };

    const emitter = ytDlp.exec(execFlags) as ReturnType<
      YTDlpWrapInstance['exec']
    > & {
      on(event: 'error', listener: (err: Error) => void): unknown;
      on(event: 'close', listener: (code: number | null) => void): unknown;
    };

    ensureBar();

    const proc = emitter.ytDlpProcess;

    // The bar hides the cursor, so Ctrl+C has to bring it back before exiting.
    const onSignal = (signal: NodeJS.Signals) => {
      stopBar();
      proc?.kill?.(signal);
      process.exit(signal === 'SIGINT' ? 130 : 143);
    };
    const stopBar = () => {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      bar.stop();
      console.error();
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);

    if (proc?.stderr) {
      let errBuf = '';
      proc.stderr.on('data', (chunk: Buffer | string) => {
        const text = chunk.toString();
        if (/error|errno|traceback|ffmpeg/i.test(text)) {
          lastError += text;
        }
        errBuf += text;
        const lines = errBuf.split(/\r|\n/);
        errBuf = lines.pop() ?? '';
        for (const line of lines) handleLine(line);
      });
    }

    if (proc?.stdout) {
      let buffer = '';
      proc.stdout.on('data', (chunk: Buffer | string) => {
        buffer += chunk.toString();
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = stripAnsi(line).trim();
          if (!trimmed) continue;

          handleLine(trimmed);

          // `--print after_move:filepath` prints absolute paths; every other
          // line starts with a "[tag]".
          if (isAbsolute(trimmed)) filepaths.push(trimmed);
        }
      });
    }

    emitter.on('error', (err) => {
      stopBar();
      const combined = [err.message, lastError].filter(Boolean).join('\n');
      fail(combined);
    });

    emitter.on('close', (code) => {
      if (code === 0 || code === null) {
        bar.update(100, {
          phase: 'Done',
          dl_speed: 'done',
          dl_eta: '0s',
        });
      }
      stopBar();
      if (code !== 0 && code !== null) {
        fail(lastError || `yt-dlp exited with code ${code}`);
        return;
      }
      resolve({ filepaths });
    });
  });
}
