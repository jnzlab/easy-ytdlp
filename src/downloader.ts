import { isAbsolute } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { VideoMeta } from './types.js';
import type { YTDlpWrapInstance } from './yt-dlp-wrap.js';
import { ffmpegInstallHint } from './ffmpeg.js';
import { browserName, cookieSource } from './login.js';
import { isInstagramUrl } from './media.js';
import { isPhoto } from './post.js';
import { youtubeCompatFlags } from './youtube-compat.js';
import { isJsRuntimeError } from './deno.js';

/** What yt-dlp reports while it works. */
export type DownloadEvent =
  /** It starts on a video; `count` is how many the link stands for. */
  | { type: 'video'; title?: string; bytes?: number; count?: number }
  | { type: 'progress'; downloaded: number; total?: number; speed?: number }
  /**
   * One of the video's streams, such as its sound, is complete. `isOld` when
   * the file was there before.
   */
  | { type: 'stream-done'; bytes?: number; isOld?: boolean }
  /** Work after downloading, such as joining picture and sound. */
  | { type: 'step'; label: string }
  /** `isOld` when the file was there before, where that is known. */
  | { type: 'saved'; path: string; isOld?: boolean; bytes?: number };

const VIDEO_TAG = 'easy-ytdlp:video ';
const PROGRESS_TAG = 'easy-ytdlp:progress ';
const STEP_TAG = 'easy-ytdlp:step ';

/**
 * Have yt-dlp report in a form made for programs. Only for our own display, so
 * it is left out of the command shown to the user.
 */
const REPORT_FLAGS = [
  '--print',
  `before_dl:${VIDEO_TAG}%(.{title,n_entries,filesize,filesize_approx})j`,
  '--progress-template',
  `download:${PROGRESS_TAG}%(progress.{status,downloaded_bytes,total_bytes,total_bytes_estimate,speed})j`,
  '--progress-template',
  `postprocess:${STEP_TAG}%(progress.postprocessor)s %(progress.status)s`,
];

const STEP_LABELS: Record<string, string> = {
  Merger: 'Joining picture and sound…',
  ExtractAudio: 'Converting the sound…',
  EmbedSubtitle: 'Adding subtitles…',
  EmbedThumbnail: 'Adding the cover image…',
  Metadata: 'Adding video details…',
  ModifyChapters: 'Removing sponsor segments…',
  SponsorBlock: 'Looking up sponsor segments…',
  VideoRemuxer: 'Changing the file type…',
  VideoConvertor: 'Converting…',
  ThumbnailsConvertor: 'Preparing the cover image…',
  SubtitlesConvertor: 'Converting subtitles…',
};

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
        !line.startsWith('easy-ytdlp:') &&
        !/^(?:Error code: .*|Process error:|Stderr:)$/.test(line) &&
        !/^\[\w+\] (?:started|processing|finished)$/.test(line),
    );
  return [...new Set(lines)].join('\n') || raw.trim();
}

/**
 * The part to classify an error by, in lower case. Warnings often mention
 * ffmpeg or a missing library that had nothing to do with it.
 */
function whatFailed(said: string): string {
  return said
    .split('\n')
    .filter((line) => !/^warning:/i.test(line))
    .join('\n')
    .toLowerCase();
}

/** Instagram only shows this to people who are logged in. */
export class LoginNeeded extends Error {}

/** Why Instagram wants a login, or why the one that was used is no good. */
function loginProblem(raw: string, login?: string): string | undefined {
  const lower = whatFailed(cleanStderr(raw));
  const isLimited = /available to everyone|certain audiences|restricted video/.test(lower);
  const isHidden =
    /empty media response|rate-limit|registered users|login (?:required|page)|--cookies|not granting access/.test(
      lower,
    );

  if (login) {
    const browser = browserName(login);
    // A login that is locked away is only a warning, and Instagram then sees nobody.
    const isLocked = /cannot decrypt|failed to decrypt|keyring/i.test(raw);
    const isUnread = /cookies? database|dpapi|permission denied|not permitted/.test(lower);
    if (isUnread || (isLocked && (isLimited || isHidden))) {
      const hint =
        process.platform === 'win32' ? ' On Windows, Firefox usually works best.' : '';
      return `The login of ${browser} could not be read.${hint}`;
    }
    if (isLimited || isHidden) {
      // yt-dlp picks the profile with the newest cookies.
      const hint = login.includes(':')
        ? ''
        : ' If it has several profiles, only the last used one was checked.';
      return `${browser} is not logged in to Instagram, or that login has expired.${hint}`;
    }
    // Any other answer than "too many requests"
    return /info extraction failed: http error 4(?!29)/.test(lower)
      ? `The Instagram account in ${browser} can't open this post either, or it was removed.`
      : undefined;
  }

  const useLogin =
    'To use the Instagram login of your browser, add for example --login-from chrome.';
  if (isLimited) {
    return [
      'Instagram only shows this post to people who are logged in, because it is limited by age or in some other way.',
      'It may open in your browser because you are logged in there.',
      '',
      useLogin,
    ].join('\n');
  }
  if (isHidden) {
    return [
      'Instagram did not show this post to a visitor who is not logged in.',
      'The post may be private, limited by age or removed. If it opens in a private browser window, Instagram is limiting your connection: wait a while, then try again.',
      '',
      useLogin,
    ].join('\n');
  }
  return undefined;
}

function toError(raw: string, url = '', login?: string): Error {
  const problem = isInstagramUrl(url) ? loginProblem(raw, login) : undefined;
  return problem ? new LoginNeeded(problem) : new Error(humanizeError(raw, url));
}

function humanizeError(raw: string, url = ''): string {
  const said = cleanStderr(raw);
  const lower = whatFailed(said);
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

  if (lower.includes('unable to obtain file audio codec')) {
    return 'This video has no sound, so there was nothing to convert. The video itself was left in the folder.';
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

  if (isInstagramUrl(url)) {
    if (/no video (?:in this post|formats found)/.test(lower)) {
      return 'This post only has photos, so there is no video or sound to save.';
    }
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

  if (/video (?:is )?unavailable|has been removed/.test(lower)) {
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
function metadataArgs(url: string, wholePlaylist: boolean, login?: string): string[] {
  return [
    ...youtubeCompatFlags(),
    ...(login ? ['--cookies-from-browser', cookieSource(login)] : []),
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
  options: {
    wholePlaylist?: boolean;
    /** Browser to take the login from. */
    login?: string;
  } = {},
): Promise<VideoMeta> {
  try {
    const args = metadataArgs(url, options.wholePlaylist ?? false, options.login);
    const meta = JSON.parse(await ytDlp.execPromise(args)) as VideoMeta | null;
    if (!meta) throw new Error('yt-dlp returned no information for this URL.');
    if (isPhoto(meta)) return { ...meta, title: `Photo by ${meta.channel ?? meta.uploader}` };
    if (meta._type !== 'playlist') {
      // A removed or private video still gets a made-up title when missing
      // formats are ignored. Asking strictly fails with the actual reason.
      if (meta.formats?.length === 0) {
        await ytDlp.execPromise(args.filter((arg) => arg !== '--ignore-no-formats-error'));
      }
      return meta;
    }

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
    throw toError(msg, url, options.login);
  }
}

/** Understand one line of yt-dlp's output; null when it says nothing new. */
export function parseReport(line: string): DownloadEvent | null {
  const text = stripAnsi(line).trim();

  if (text.startsWith(VIDEO_TAG)) {
    const video = JSON.parse(text.slice(VIDEO_TAG.length)) as {
      title?: string;
      n_entries?: number;
      filesize?: number;
      filesize_approx?: number;
    };
    return {
      type: 'video',
      title: video.title,
      count: video.n_entries,
      bytes: video.filesize ?? video.filesize_approx,
    };
  }

  if (text.startsWith(PROGRESS_TAG)) {
    const progress = JSON.parse(text.slice(PROGRESS_TAG.length)) as {
      status?: string;
      downloaded_bytes?: number;
      total_bytes?: number;
      total_bytes_estimate?: number;
      speed?: number;
    };
    const total = progress.total_bytes ?? progress.total_bytes_estimate;
    if (progress.status === 'finished') {
      // yt-dlp only counts bytes when it downloads any.
      return { type: 'stream-done', bytes: total, isOld: progress.downloaded_bytes == null };
    }
    return {
      type: 'progress',
      downloaded: progress.downloaded_bytes ?? 0,
      total,
      speed: progress.speed,
    };
  }

  if (text.startsWith(STEP_TAG)) {
    const [name = '', status] = text.slice(STEP_TAG.length).split(' ');
    const label = STEP_LABELS[name];
    return label && status !== 'finished' ? { type: 'step', label } : null;
  }

  // `--print after_move:filepath` prints absolute paths.
  return isAbsolute(text) ? { type: 'saved', path: text } : null;
}

/**
 * Flags we inject so progress is emitted as discrete lines (needed when
 * stdout/stderr are pipes, not a TTY).
 */
export function progressFlags(): string[] {
  return ['--newline', '--progress'];
}

/**
 * A description that yt-dlp gave earlier, in a form it can read back. ASCII
 * only, because its standard input can have any encoding.
 */
export function knownInfo(meta: VideoMeta): string {
  const json = JSON.stringify(meta, (key, value: unknown) => {
    // About that earlier run, not about the video.
    if (/^(?:__|requested_|_?filename$)/.test(key)) return undefined;
    // yt-dlp takes the last picture for the best. It adds these ids after
    // sorting, and would now sort by them as text: "9" after "13".
    if (key === 'thumbnails' && Array.isArray(value)) {
      return value.map((picture: object) => ({ ...picture, id: undefined }));
    }
    return value;
  });
  return json.replace(
    /[\u0080-\uffff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/**
 * Run yt-dlp with the given flags and pass on what it reports. Rejects when
 * anything failed, even if a playlist's other videos were saved.
 */
export async function runDownload(
  ytDlp: YTDlpWrapInstance,
  flags: string[],
  options: {
    url?: string;
    onEvent?: (event: DownloadEvent) => void;
    /** Stops yt-dlp. */
    signal?: AbortSignal;
    /** The browser whose login `flags` ask for. */
    login?: string;
    /** What is known about `url`, to download without visiting it again. */
    known?: VideoMeta;
  } = {},
): Promise<void> {
  let lastError = '';

  return new Promise((resolve, reject) => {
    const fail = (raw: string) => reject(toError(raw, options.url, options.login));

    const emitter = ytDlp.exec([
      ...youtubeCompatFlags(),
      ...progressFlags(),
      ...REPORT_FLAGS,
      ...(options.known
        ? [
            ...flags.filter((flag) => flag !== options.url),
            '--no-clean-infojson', // would drop the items of a post
            '--load-info-json',
            '-',
          ]
        : flags),
    ]) as ReturnType<YTDlpWrapInstance['exec']> & {
      on(event: 'error', listener: (err: Error) => void): unknown;
      on(event: 'close', listener: (code: number | null) => void): unknown;
    };
    const proc = emitter.ytDlpProcess;
    if (options.known) {
      // If yt-dlp stops early, its exit says why.
      proc?.stdin?.on('error', () => {});
      proc?.stdin?.end(knownInfo(options.known));
    }
    options.signal?.addEventListener('abort', () => proc?.kill?.('SIGINT'), { once: true });

    const handleLine = (line: string) => {
      const event = parseReport(line);
      if (event) options.onEvent?.(event);
    };
    const readLines = (stream: NodeJS.ReadableStream | undefined, onChunk?: (text: string) => void) => {
      // Decodes across chunks, so a title's characters are never split.
      const decoder = new StringDecoder('utf8');
      let rest = '';
      stream?.on('data', (chunk: Buffer | string) => {
        const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
        onChunk?.(text);
        const lines = (rest + text).split(/\r?\n|\r/);
        rest = lines.pop() ?? '';
        lines.forEach(handleLine);
      });
    };
    readLines(proc?.stdout);
    readLines(proc?.stderr, (text) => {
      if (/error|errno|traceback|ffmpeg/i.test(text)) lastError += text;
    });

    emitter.on('error', (err) => {
      fail([err.message, lastError].filter(Boolean).join('\n'));
    });
    emitter.on('close', (code) => {
      if (code === 0 || code === null) resolve();
      else fail(lastError || `yt-dlp exited with code ${code}`);
    });
  });
}
