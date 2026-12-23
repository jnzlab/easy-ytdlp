import { cookieSource } from './login.js';
import { isInstagramUrl } from './media.js';
import type {
  Answers,
  AudioQuality,
  ContainerPref,
  FilenamePreset,
  PlaylistMode,
  PostPart,
  VideoQuality,
} from './types.js';

const FILENAME_TEMPLATES: Record<FilenamePreset, string> = {
  title: '%(title)s',
  'title-channel': '%(title)s [%(uploader)s]',
  'title-date': '%(upload_date)s - %(title)s',
};

/**
 * What sets a video apart from others with the same title, for its name.
 * Instagram has no titles, so yt-dlp calls every video "Video by <account>".
 */
function identity(answers: Answers, part?: PostPart): string {
  const isInstagram = answers.urls.every(isInstagramUrl);
  if (part?.isNumbered) {
    return `${isInstagram ? ' %(playlist_id)s-' : ' '}%(playlist_index)02d`;
  }
  return isInstagram ? ' %(id)s' : '';
}

/**
 * What sets this download apart from others of the same video, for its name.
 *
 * yt-dlp skips a download when the file is already there, so without this a
 * better quality would never replace or join a lower one. Worse, it takes any
 * file with the name of its intermediate one for its own: getting the sound of
 * a video saved as "Title.webm" converted that file and then deleted it.
 */
function variant(answers: Answers): string {
  // Upright videos are named by their width, as sites do: 1080 x 1920 is 1080p.
  const isUpright = answers.urls.every((url) => answers.uprightUrls?.includes(url));
  const side = isUpright ? 'width' : 'height';
  switch (answers.mode) {
    // The quality it really has, or nothing when the site doesn't say.
    case 'video':
      return `%(${side}& [{}p]|)s`;
    case 'video-only':
      return `%(${side}& [{}p no sound]| [no sound])s`;
    case 'audio': {
      const format = answers.audioFormat ?? 'best';
      if (format === 'best') return ' [audio]';
      const isLossy = format !== 'flac' && format !== 'wav';
      return ` [${format}${isLossy && answers.audioQuality === 'good' ? ' small' : ''}]`;
    }
    default:
      return '';
  }
}

function loginFlags({ urls, logins }: Answers): string[] {
  const login = urls[0] && logins?.[urls[0]];
  return login ? ['--cookies-from-browser', cookieSource(login)] : [];
}

/** Which items of a post to get. */
function positionFlags(part: PostPart | undefined): string[] {
  return part?.positions ? ['-I', part.positions.join(',')] : [];
}

/**
 * Flags for the photos of a post. To yt-dlp, a photo is a video without any
 * formats that does have a thumbnail: the photo itself, in full size.
 */
function photoFlags(answers: Answers, part: PostPart): string[] {
  const template = FILENAME_TEMPLATES[answers.filenamePreset]
    // yt-dlp's title says "Video by".
    .replace('%(title)s', 'Photo by %(channel,uploader)s');
  return [
    ...loginFlags(answers),
    '--ignore-no-formats-error',
    '--skip-download',
    '--write-thumbnail',
    // Unlike videos, these would be downloaded again when they are there.
    '--no-overwrites',
    ...positionFlags(part),
    '-P',
    answers.outputDir,
    '-o',
    `${template}${identity(answers, part)}.%(ext)s`,
    '--print',
    'after_video:%(thumbnails.-1.filepath)s',
    ...answers.urls,
  ];
}

function audioQualityValue(q: AudioQuality | undefined): string {
  return q === 'good' ? '5' : '0';
}

/**
 * Cap at a resolution with `-S res:N` (yt-dlp README, "Sorting Formats"): the
 * best format up to N, or the closest one above it. An exact `[height=N]`
 * filter would fall through to the low-quality pre-merged format whenever a
 * video doesn't offer exactly N.
 */
function resolutionCap(quality: VideoQuality | undefined): string[] {
  if (!quality || quality === 'best') return [];
  const res = typeof quality === 'object' ? quality.height : quality;
  return ['-S', `res:${res}`];
}

/** Whether the subtitle settings ask for every language. */
export function wantsAllLanguages(subtitles: Answers['subtitles']): boolean {
  return subtitles.languages.length === 0 || subtitles.languages.includes('all');
}

function subtitleLangs(subtitles: Answers['subtitles']): string {
  const langs =
    subtitles.languages.length > 0 ? subtitles.languages : ['all'];

  // yt-dlp exposes live chat as a subtitle track, so a bare `all` downloads
  // the whole chat log as a subtitle file. Exclude it unless the user named
  // it themselves. (yt-dlp README: `--sub-langs all,-live_chat`.)
  const mentionsLiveChat = langs.some(
    (lang) => lang.replace(/^-/, '') === 'live_chat',
  );
  if (langs.includes('all') && !mentionsLiveChat) {
    return [...langs, '-live_chat'].join(',');
  }
  return langs.join(',');
}

function containerFlags(container: ContainerPref | undefined): string[] {
  if (!container || container === 'best') return [];
  // `--merge-output-format` only applies when two streams are merged; the
  // remux covers single files (video-only, or a pre-merged format).
  return ['--merge-output-format', container, '--remux-video', container];
}

/**
 * Maps collected interactive answers to a plain yt-dlp CLI flag array, for a
 * link or for one part of a post.
 * Pure function — same answers always produce the same flags.
 */
export function buildFlags(answers: Answers, part?: PostPart): string[] {
  if (part?.kind === 'photo') return photoFlags(answers, part);
  const flags = loginFlags(answers);

  switch (answers.mode) {
    case 'video':
      flags.push(...resolutionCap(answers.videoQuality), '-f', 'bv*+ba/b');
      flags.push(...containerFlags(answers.container));
      break;

    case 'video-only':
      flags.push(...resolutionCap(answers.videoQuality), '-f', 'bv');
      flags.push(...containerFlags(answers.container));
      break;

    case 'audio':
      flags.push(
        '-x',
        '--audio-format',
        answers.audioFormat ?? 'best',
        '--audio-quality',
        audioQualityValue(answers.audioQuality),
      );
      break;

    case 'subs-only':
      flags.push('--skip-download', '--write-subs');
      break;

    case 'thumbnail-only':
      flags.push('--skip-download', '--write-thumbnail');
      break;
  }

  // Subtitles (unless already handled as subs-only).
  //
  // `--write-auto-subs` is what actually fetches YouTube's automatic
  // captions: yt-dlp's process_subtitles only looks at `automatic_captions`
  // when `writeautomaticsub` is set, so a language that exists only as an
  // auto-caption is silently skipped without it.
  //
  // Never combined with "all": YouTube offers a machine translation of the
  // captions into every language it knows, so that requests ~160 files.
  const wantsAutoSubs =
    answers.subtitles.includeAutoGenerated &&
    !wantsAllLanguages(answers.subtitles);

  if (answers.mode === 'subs-only') {
    flags.push('--sub-langs', subtitleLangs(answers.subtitles));
    if (wantsAutoSubs) flags.push('--write-auto-subs');
  } else if (
    answers.subtitles.mode !== 'none' &&
    answers.mode !== 'thumbnail-only'
  ) {
    const writeToDisk =
      answers.subtitles.mode === 'write' || answers.subtitles.mode === 'both';
    const embed =
      answers.subtitles.mode === 'embed' || answers.subtitles.mode === 'both';

    flags.push('--sub-langs', subtitleLangs(answers.subtitles));

    // `--embed-subs` alone implies `--write-subs` internally, but only when
    // `--write-auto-subs` is absent — so adding auto-captions to an
    // embed-only download would drop the manual tracks. Ask for both and
    // use `no-keep-subs` to restore embed-only's delete-after-embed.
    if (writeToDisk || (embed && wantsAutoSubs)) flags.push('--write-subs');
    if (wantsAutoSubs) flags.push('--write-auto-subs');
    if (embed) flags.push('--embed-subs');
    if (embed && wantsAutoSubs && !writeToDisk) {
      flags.push('--compat-options', 'no-keep-subs');
    }
  }

  // Playlist handling. For a post, the options have been applied to its parts.
  const playlist: PlaylistMode = part ? { kind: 'auto' } : answers.playlist;
  switch (playlist.kind) {
    case 'auto':
    case 'chosen':
      // Only affects a URL that names a video AND a playlist; a link to a
      // playlist itself still downloads in full.
      flags.push('--no-playlist', ...positionFlags(part));
      break;
    case 'single':
      // `--no-playlist` alone would still download every entry of a playlist,
      // channel or feed link, so pin to the first item too. yt-dlp ignores
      // `--playlist-items` for a plain video.
      flags.push('--no-playlist', '--playlist-items', '1');
      break;
    case 'all':
      flags.push('--yes-playlist');
      break;
    case 'range':
      flags.push(
        '--yes-playlist',
        '-I',
        `${playlist.start}:${playlist.stop}`,
      );
      break;
  }

  // Output path + filename template
  flags.push('-P', answers.outputDir);
  const name = FILENAME_TEMPLATES[answers.filenamePreset] + identity(answers, part) + variant(answers);
  flags.push('-o', `${name}.%(ext)s`);

  // Extras
  if (answers.embedThumbnail && answers.mode !== 'thumbnail-only') {
    flags.push('--embed-thumbnail');
  }
  if (answers.embedMetadata) {
    flags.push('--embed-metadata');
  }
  if (answers.sponsorBlock) {
    flags.push('--sponsorblock-remove', 'default');
  }

  // Always print final path after post-processing
  flags.push('--print', 'after_move:filepath');

  // URLs last (yt-dlp accepts them anywhere, but trailing is conventional)
  flags.push(...answers.urls);

  // With multiple URLs, continue past errors on individual videos
  if (answers.urls.length > 1) {
    flags.unshift('--ignore-errors');
  }

  return flags;
}

/** Format a flag array as a shell-displayable command string (display only). */
export function formatCommand(flags: string[]): string {
  const quoted = flags.map((f) =>
    /[\s"'\\]/.test(f) ? JSON.stringify(f) : f,
  );
  // One flag (or flag+value) per line so terminals don't wrap mid-token
  // and smash clack/box UI.
  const parts: string[] = ['yt-dlp'];
  for (let i = 0; i < quoted.length; i++) {
    const cur = quoted[i]!;
    const next = quoted[i + 1];
    if (cur.startsWith('-') && next && !next.startsWith('-') && !looksLikeUrl(next)) {
      parts.push(`${cur} ${next}`);
      i++;
    } else {
      parts.push(cur);
    }
  }
  return parts.join('\n  ');
}

function looksLikeUrl(s: string): boolean {
  return /^https?:\/\//i.test(s) || s.startsWith('"http');
}
