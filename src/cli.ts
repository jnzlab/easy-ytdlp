import { Command } from 'commander';
import * as p from '@clack/prompts';
import { readFileSync } from 'node:fs';
import { createYtDlp, updateBinary } from './binary.js';
import { buildFlags, formatCommand } from './builder.js';
import { fetchMetadata, LoginNeeded, progressFlags } from './downloader.js';
import { ensureFfmpegIfNeeded } from './ffmpeg.js';
import { describeAnswers, isInstagramUrl, isUpright, looksLikeUrl } from './media.js';
import {
  answersFromOptions,
  OptionError,
  presetsFromOptions,
  type CliOptions,
} from './options.js';
import { jobsFor, postItems, postParts, wantedItems, type Job } from './post.js';
import { downloadAndReport } from './run.js';
import type { Answers, PostPart, VideoMeta } from './types.js';
import { printError } from './terminal.js';
import { showCommand } from './ui.js';
import { runWizard } from './wizard.js';
import { youtubeCompatFlags } from './youtube-compat.js';
import type { YTDlpWrapInstance } from './yt-dlp-wrap.js';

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

/**
 * The yt-dlp command for these answers; with several links, for the first. The
 * photos and the videos of a post take a command each.
 */
function commandForAnswers(answers: Answers): string {
  const command = ({ url, part }: Job) =>
    formatCommand([
      ...youtubeCompatFlags(),
      ...progressFlags(),
      ...buildFlags({ ...answers, urls: [url] }, part),
    ]);
  return jobsFor({ ...answers, urls: answers.urls.slice(0, 1) }).map(command).join('\n\n');
}

function showCommandForAnswers(answers: Answers): void {
  if (answers.urls.length > 1) {
    console.log('This is the command for the first link. It is repeated for each one.');
  }
  showCommand(commandForAnswers(answers));
}

/** Stop before downloading if the user declines to continue without ffmpeg. */
async function gateOnFfmpeg(
  answers: Answers,
  options: { canPrompt?: boolean } = {},
): Promise<void> {
  if (jobsFor(answers).every((job) => job.part?.kind === 'photo')) return;
  if ((await ensureFfmpegIfNeeded(answers, options)) === 'abort') {
    console.log('Cancelled.');
    process.exit(0);
  }
}

/**
 * Look at what Instagram links hold: yt-dlp needs other flags for photos, and
 * the link doesn't say.
 */
async function readPosts(
  ytDlp: YTDlpWrapInstance,
  answers: Answers,
  login?: string,
): Promise<{ answers: Answers; metas: Map<string, VideoMeta>; hopeless: Map<string, string> }> {
  const metas = new Map<string, VideoMeta>();
  const hopeless = new Map<string, string>();
  const logins: Record<string, string> = {};
  const posts: Record<string, PostPart[]> = {};
  const uprightUrls: string[] = [];
  // Without the login first: most posts don't need it.
  const fetchPost = (url: string) =>
    fetchMetadata(ytDlp, url).catch(async (err) => {
      if (!(err instanceof LoginNeeded) || !login || login === 'none') throw err;
      const meta = await fetchMetadata(ytDlp, url, { login });
      logins[url] = login;
      return meta;
    });
  const read = async (url: string) => {
    try {
      const meta = await fetchPost(url);
      metas.set(url, meta);
      const items = postItems(meta);
      if (items.length > 0) posts[url] = postParts(items, wantedItems(items, answers));
      if (isUpright(meta)) uprightUrls.push(url);
    } catch (err) {
      if (err instanceof LoginNeeded) hopeless.set(url, err.message);
      // The download itself reports whatever else is wrong with this link.
    }
  };
  const urls = answers.urls.filter(isInstagramUrl);
  if (urls.length > 0) console.log(urls.length === 1 ? 'Reading the post…' : 'Reading the posts…');
  for (let i = 0; i < urls.length; i += 4) await Promise.all(urls.slice(i, i + 4).map(read));
  return { answers: { ...answers, posts, uprightUrls, logins }, metas, hopeless };
}

/** Run with the given options and defaults, asking nothing. */
async function runWithoutAsking(urls: string[], opts: CliOptions): Promise<void> {
  const wanted = answersFromOptions(urls, opts);
  const ytDlp = await createYtDlp({ onStatus: (message) => console.log(message) });
  const { login } = presetsFromOptions(opts);
  const { answers, metas, hopeless } = await readPosts(ytDlp, wanted, login);
  console.log(describeAnswers(answers));
  if (answers.showCommand) showCommandForAnswers(answers);
  await gateOnFfmpeg(answers, { canPrompt: false });
  if (!(await downloadAndReport(ytDlp, answers, { canPrompt: false, metas, hopeless }))) process.exit(1);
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
  const { ytDlp, answers, titles, heading, metas } = chosen;
  if (opts.showCommand) showCommandForAnswers(answers);
  await gateOnFfmpeg(answers);
  if (!(await downloadAndReport(ytDlp, answers, { titles, heading, metas }))) process.exit(1);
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
    printError(err);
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
  .option(
    '--login-from <browser>',
    'Use the Instagram login of this browser for posts that need one, for example chrome',
  )
  .option('--sponsorblock', 'Remove SponsorBlock default segments')
  .action(async (urls: string[] | undefined, options: CliOptions) => {
    let allUrls = urls ?? [];
    if (options.batchFile) {
      let content: string;
      try {
        content = readFileSync(options.batchFile, 'utf-8');
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new OptionError(`Could not read batch file "${options.batchFile}": ${detail}`);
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
  printError(err);
  process.exit(1);
});
