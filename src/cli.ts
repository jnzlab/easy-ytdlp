import { Command } from 'commander';
import * as p from '@clack/prompts';
import { readFileSync } from 'node:fs';
import { createYtDlp, updateBinary } from './binary.js';
import { buildFlags, formatCommand } from './builder.js';
import { progressFlags } from './downloader.js';
import { ensureFfmpegIfNeeded } from './ffmpeg.js';
import { describeAnswers, looksLikeUrl } from './media.js';
import {
  answersFromOptions,
  OptionError,
  presetsFromOptions,
  type CliOptions,
} from './options.js';
import { downloadAndReport } from './run.js';
import type { Answers } from './types.js';
import { showCommand } from './ui.js';
import { runWizard } from './wizard.js';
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

function displayFlagsForAnswers(answers: Answers): string[] {
  const urls =
    answers.urls.length > 1 ? [answers.urls[0]!] : answers.urls;
  return [
    ...youtubeCompatFlags(),
    ...progressFlags(),
    ...buildFlags({ ...answers, urls }),
  ];
}

/** The yt-dlp command for these answers; with several links, for the first. */
function commandForAnswers(answers: Answers): string {
  return formatCommand(displayFlagsForAnswers(answers));
}

function showCommandForAnswers(answers: Answers): void {
  if (answers.urls.length > 1) {
    p.log.info('Showing the command for the first URL. It will be repeated for each URL.');
  }
  showCommand(commandForAnswers(answers));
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

/** Run with the given options and defaults, asking nothing. */
async function runWithoutAsking(urls: string[], opts: CliOptions): Promise<void> {
  const answers = answersFromOptions(urls, opts);
  const ytDlp = await createYtDlp({ onStatus: (message) => p.log.info(message) });
  p.log.info(describeAnswers(answers));
  if (answers.showCommand) showCommandForAnswers(answers);
  await gateOnFfmpeg(answers, { canPrompt: false });
  if (!(await downloadAndReport(ytDlp, answers, { canPrompt: false }))) process.exit(1);
}

/** Let the user choose everything on the settings screen. */
async function runInteractive(
  urls: string[] | undefined,
  opts: CliOptions,
): Promise<void> {
  const given = presetsFromOptions(opts);
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new OptionError(
      'easy-ytdlp needs a terminal to show its settings. Add --yes to download without them.',
    );
  }

  const chosen = await runWizard(urls, given, commandForAnswers);
  if (!chosen) {
    console.log('Cancelled.');
    return;
  }
  const { ytDlp, answers } = chosen;
  if (opts.showCommand) showCommandForAnswers(answers);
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
  .argument('[urls...]', 'One or more video links (asked for if omitted)')
  .option(
    '--show-command',
    'Always show the generated yt-dlp command before running',
  )
  .option(
    '-a, --batch-file <path>',
    'File containing URLs to download, one per line',
  )
  .option('-y, --yes', 'Download without showing the settings screen, using defaults/options')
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
    const bad = allUrls.find((url) => !looksLikeUrl(url));
    if (bad) throw new OptionError(`This is not a link: ${bad}`);

    if (options.yes) await runWithoutAsking(allUrls, options);
    else await runInteractive(allUrls.length > 0 ? allUrls : undefined, options);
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
