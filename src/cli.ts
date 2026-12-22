import { Command } from 'commander';
import * as p from '@clack/prompts';
import { readFileSync } from 'node:fs';
import { createYtDlp, updateBinary } from './binary.js';
import { buildFlags, formatCommand } from './builder.js';
import { fetchMetadata, progressFlags } from './downloader.js';
import { ensureFfmpegIfNeeded } from './ffmpeg.js';
import {
  askQuestions,
  playlistSize,
  promptUrls,
  formatDuration,
  summarizeAnswers,
} from './questions.js';
import {
  answersFromOptions,
  OptionError,
  presetsFromOptions,
  type CliOptions,
} from './options.js';
import { downloadAndReport } from './run.js';
import type { Answers, VideoMeta } from './types.js';
import { showCommand, showNote } from './ui.js';
import { isJsRuntimeError, offerDenoInstall } from './deno.js';
import { youtubeCompatFlags } from './youtube-compat.js';

/** Read the version from package.json so it can never drift from npm. */
function readCliVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const CLI_VERSION = readCliVersion();

function compactTitle(title: string, max = 72): string {
  return title.length > max ? `${title.slice(0, max - 1)}…` : title;
}

function displayFlagsForAnswers(answers: Answers): string[] {
  const urls =
    answers.urls.length > 1 ? [answers.urls[0]!] : answers.urls;
  return [
    ...youtubeCompatFlags(),
    ...progressFlags(),
    ...buildFlags({ ...answers, urls }),
  ];
}

function showCommandForAnswers(answers: Answers): void {
  if (answers.urls.length > 1) {
    p.log.info('Showing the command for the first URL. It will be repeated for each URL.');
  }
  showCommand(formatCommand(displayFlagsForAnswers(answers)));
}

async function confirmStart(answers: Answers): Promise<'start' | 'change'> {
  while (true) {
    const action = await p.select({
      message: 'Ready?',
      options: [
        { value: 'start', label: 'Start download' },
        { value: 'show-command', label: 'Show yt-dlp command' },
        { value: 'change', label: 'Change settings' },
        { value: 'cancel', label: 'Cancel' },
      ],
    });

    if (p.isCancel(action) || action === 'cancel') {
      p.cancel('Cancelled.');
      process.exit(0);
    }
    if (action === 'show-command') {
      showCommandForAnswers(answers);
      continue;
    }
    return action as 'start' | 'change';
  }
}

/** Stop before downloading if the user declines to continue without ffmpeg. */
async function gateOnFfmpeg(
  answers: Answers,
  options: { canPrompt?: boolean } = {},
): Promise<void> {
  if ((await ensureFfmpegIfNeeded(answers, options)) === 'abort') {
    p.cancel('Cancelled.');
    process.exit(0);
  }
}

type VideoInfo = {
  url: string;
  meta: VideoMeta;
  title: string;
  uploader: string;
  duration: string;
};

/**
 * Fetch metadata for every URL. When every URL fails because no JS runtime
 * could solve YouTube's challenge, offer to install Deno and try once more.
 */
async function gatherMetadata(
  ytDlp: Awaited<ReturnType<typeof createYtDlp>>,
  urls: string[],
  spinner: ReturnType<typeof p.spinner>,
): Promise<{ videoInfos: VideoInfo[]; failedUrls: string[] }> {
  for (let attempt = 0; ; attempt++) {
    spinner.start(
      attempt === 0 ? 'Fetching video info…' : 'Fetching video info with Deno…',
    );
    const metaResults = await Promise.allSettled(
      urls.map((u) => fetchMetadata(ytDlp, u)),
    );

    const videoInfos: VideoInfo[] = [];
    const failedUrls: string[] = [];

    for (let i = 0; i < metaResults.length; i++) {
      const r = metaResults[i]!;
      const u = urls[i]!;
      if (r.status === 'fulfilled') {
        const m = r.value;
        const isPlaylist = m._type === 'playlist';
        videoInfos.push({
          url: u,
          meta: m,
          title: m.title ?? 'Unknown title',
          uploader: m.uploader ?? 'Unknown uploader',
          duration: isPlaylist
            ? playlistSize(m)
            : formatDuration(m.duration),
        });
      } else {
        failedUrls.push(u);
      }
    }

    if (videoInfos.length > 0) {
      spinner.stop('Metadata loaded');
      return { videoInfos, failedUrls };
    }

    spinner.stop('Could not fetch metadata');
    const reasons = [
      ...new Set(
        metaResults
          .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
          .map((r) =>
            r.reason instanceof Error ? r.reason.message : String(r.reason),
          ),
      ),
    ];
    p.log.error(
      [
        'Failed to fetch metadata for any of the provided URLs.',
        ...reasons,
      ].join('\n\n'),
    );

    if (
      attempt === 0 &&
      metaResults.some(
        (r, i) =>
          r.status === 'rejected' && isJsRuntimeError(String(r.reason), urls[i]),
      ) &&
      (await offerDenoInstall())
    ) {
      continue;
    }
    process.exit(1);
  }
}

async function runWizard(urlsArg?: string[], opts: CliOptions = {}) {
  p.intro('easy-ytdlp');

  // Reject bad options before downloading or asking anything.
  let given = presetsFromOptions(opts);

  const spinner = p.spinner();
  spinner.start('Preparing yt-dlp binary…');
  let ytDlp;
  try {
    ytDlp = await createYtDlp({
      onStatus: (msg) => {
        spinner.message(msg);
      },
    });
    spinner.stop('yt-dlp ready');
  } catch (err) {
    spinner.stop('Binary setup failed');
    p.log.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  const urls = await promptUrls(urlsArg);

  if (opts.yes) {
    const answers = answersFromOptions(urls, opts);
    showNote(summarizeAnswers(answers), 'Summary');
    if (answers.showCommand) {
      showCommandForAnswers(answers);
    }
    await gateOnFfmpeg(answers, { canPrompt: false });
    if (!(await downloadAndReport(ytDlp, answers, { canPrompt: false }))) {
      process.exit(1);
    }
    return;
  }

  // Fetch metadata for all URLs in parallel to display info for each
  const { videoInfos, failedUrls } = await gatherMetadata(ytDlp, urls, spinner);

  // Show 'Found' note with all successfully fetched video info
  if (videoInfos.length === 1) {
    const v = videoInfos[0]!;
    showNote(`${v.title}\nby ${v.uploader} · ${v.duration}`, 'Found');
  } else {
    const lines = videoInfos.map(
      (v, index) =>
        `${index + 1}. ${compactTitle(v.title)}\n   by ${v.uploader} · ${v.duration}`,
    );
    showNote(lines.join('\n\n'), `Found (${videoInfos.length} videos)`);
  }

  // Warn about any failed URLs
  if (failedUrls.length > 0) {
    p.log.warn(
      `Could not fetch metadata for ${failedUrls.length} URL(s). They will still be downloaded with shared settings.`,
    );
  }

  // Use the first successful URL's metadata for question context
  const primary = videoInfos[0]!;
  if (urls.length > 1) {
    p.log.info(`Using shared settings based on: ${primary.title}`);
  }

  let answers: Answers;
  while (true) {
    answers = await askQuestions(primary.url, primary.meta, given, {
      fetchMeta: (u, o) => fetchMetadata(ytDlp, u, o),
      all: urls.map((u) => videoInfos.find((v) => v.url === u)?.meta ?? {}),
    });
    // Use all user-provided URLs. The questions may have replaced the first one
    // with the videos chosen from its playlist.
    const chosen = answers.urls;
    answers.urls = urls.flatMap((u) => (u === primary.url ? chosen : [u]));
    if (opts.showCommand) {
      answers.showCommand = true;
    }
    if (answers.showCommand) {
      showCommandForAnswers(answers);
    }

    const action = await confirmStart(answers);
    if (action === 'start') break;
    // "Change settings" asks everything, including what the options answered.
    given = {};
  }

  await gateOnFfmpeg(answers);
  if (!(await downloadAndReport(ytDlp, answers))) process.exit(1);
}

async function runUpdateBinary() {
  p.intro('easy-ytdlp update-binary');
  const spinner = p.spinner();
  spinner.start('Refreshing yt-dlp binary…');
  try {
    const path = await updateBinary((msg) => spinner.message(msg));
    spinner.stop(`Updated: ${path}`);
    p.outro('Binary update complete');
  } catch (err) {
    spinner.stop('Update failed');
    p.log.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

const program = new Command();

program
  .name('easy-ytdlp')
  .description(
    'Interactive, user-friendly wrapper around yt-dlp — no flag memorization required',
  )
  .version(CLI_VERSION)
  .argument('[urls...]', 'One or more video URLs (prompted if omitted)')
  .option(
    '--show-command',
    'Always show the generated yt-dlp command before running',
  )
  .option(
    '-a, --batch-file <path>',
    'File containing URLs to download, one per line',
  )
  .option('-y, --yes', 'Run without interactive prompts using defaults/options')
  .option(
    '--mode <mode>',
    'Download mode: video, audio, video-only, subs-only, thumbnail-only',
  )
  .option('--quality <quality>', 'Video quality: best, 1080, 720, 480, or height')
  .option('--container <container>', 'Container: best, mp4, mkv, webm')
  .option('--audio-format <format>', 'Audio format: best, mp3, m4a, opus, flac, wav')
  .option('--audio-quality <quality>', 'Audio quality: best, good')
  .option('-o, --output <dir>', 'Destination folder')
  .option('--filename <preset>', 'Filename preset: title, title-channel, title-date')
  .option('--subs <mode>', 'Subtitle mode: none, embed, write, both')
  .option('--sub-langs <langs>', 'Comma-separated subtitle languages, for example en,es')
  .option(
    '--no-auto-subs',
    'Only use manual subtitles; never fall back to auto-generated captions',
  )
  .option('--playlist <mode>', 'Playlist mode: auto, single, all, range')
  .option('--playlist-range <range>', 'Playlist items to download, for example 2:5')
  .option('--embed-thumbnail', 'Embed thumbnail as cover art')
  .option('--embed-metadata', 'Embed metadata')
  .option('--sponsorblock', 'Remove SponsorBlock default segments')
  .action(async (urls: string[] | undefined, options: CliOptions) => {
    let allUrls = urls ?? [];
    if (options.batchFile) {
      let content: string;
      try {
        content = readFileSync(options.batchFile, 'utf-8');
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        p.log.error(`Could not read batch file "${options.batchFile}": ${detail}`);
        process.exit(1);
      }
      const fileUrls = content
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'));
      allUrls = [...allUrls, ...fileUrls];
    }
    if (options.yes && allUrls.length === 0) {
      throw new OptionError('--yes requires at least one URL or --batch-file.');
    }
    await runWizard(allUrls.length > 0 ? allUrls : undefined, {
      ...options,
    });
  });

program
  .command('update-binary')
  .description('Force-refresh the cached yt-dlp binary')
  .action(async () => {
    await runUpdateBinary();
  });

program.parseAsync(process.argv).catch((err) => {
  p.log.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
