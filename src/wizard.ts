import { isJsRuntimeError, offerDenoInstall } from './deno.js';
import { createYtDlp } from './binary.js';
import { fetchMetadata } from './downloader.js';
import { looksLikeUrl, splitUrlList } from './media.js';
import type { Presets } from './options.js';
import { loadPreferences, savePreferences } from './preferences.js';
import { SettingsForm } from './settings.js';
import { header, hints, Screen, TextInput, theme } from './terminal.js';
import type { Answers, VideoMeta } from './types.js';
import { spread, truncate } from './ui.js';
import type { YTDlpWrapInstance } from './yt-dlp-wrap.js';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface WizardResult {
  ytDlp: YTDlpWrapInstance;
  answers: Answers;
  /** Titles by link, for showing progress. */
  titles: Map<string, string>;
  heading?: string;
  /** What was read about each link. */
  metas: Map<string, VideoMeta>;
}

const SPINNER = [...'⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'];

/** Show a message with a spinner while something runs. */
async function busy<T>(
  screen: Screen,
  message: string,
  work: (update: (message: string) => void) => Promise<T>,
): Promise<T> {
  let frame = 0;
  screen.show(({ columns }) => [
    theme.bold('easy-ytdlp'),
    '',
    `${theme.accent(SPINNER[frame % SPINNER.length]!)} ${truncate(message, columns - 2)}`,
  ]);
  const timer = setInterval(() => {
    frame += 1;
    screen.redraw();
  }, 100);
  try {
    return await work((text) => {
      message = text;
    });
  } finally {
    clearInterval(timer);
  }
}

/** Ask for the links; undefined when the user quits. */
async function askForLinks(screen: Screen): Promise<string[] | undefined> {
  const input = new TextInput();
  let problem = '';

  const answer = await screen.ask<string[] | 'quit'>(
    (size) => [
      ...header(size, 'Paste a video or playlist link', [
        'Several links work too, with spaces between them.',
      ]),
      '',
      `${theme.accent('▸')} ${input.view(size.columns - 2, theme)}`,
      '',
      theme.dim('─'.repeat(size.columns)),
      theme.accent(truncate(problem, size.columns)),
      spread(theme.active(' enter  Continue '), hints([['esc', 'quit']]), size.columns),
    ],
    (key) => {
      problem = '';
      if (key.name === 'escape') return 'quit';
      if (key.name !== 'enter') {
        input.key(key);
        return undefined;
      }
      const urls = splitUrlList(input.value);
      const bad = urls.find((url) => !looksLikeUrl(url));
      if (urls.length > 0 && !bad) return urls;
      problem = bad ? `This is not a link: ${bad}` : 'Paste a link first.';
      return undefined;
    },
  );
  return answer === 'quit' ? undefined : answer;
}

/**
 * Read what each link points to, `{}` where that fails. When every link fails
 * because no JS runtime could solve YouTube's challenge, offer to install Deno
 * and try once more.
 */
async function readLinks(
  screen: Screen,
  ytDlp: YTDlpWrapInstance,
  urls: string[],
): Promise<VideoMeta[]> {
  const message = urls.length === 1 ? 'Reading the link…' : `Reading ${urls.length} links…`;

  for (let attempt = 0; ; attempt++) {
    const results = await busy(screen, message, () =>
      Promise.allSettled(urls.map((url) => fetchMetadata(ytDlp, url))),
    );
    if (results.some((r) => r.status === 'fulfilled')) {
      return results.map((r) => (r.status === 'fulfilled' ? r.value : {}));
    }

    screen.close();
    const reasons = results.map((r) =>
      r.status === 'rejected' ? (r.reason as Error).message : '',
    );
    const error = new Error([...new Set(reasons)].join('\n\n'));
    const needsRuntime = reasons.some((reason, i) => isJsRuntimeError(reason, urls[i]));
    if (attempt > 0 || !needsRuntime) throw error;
    console.error(`\n${error.message}\n`);
    if (!(await offerDenoInstall())) throw new Error('Could not read the link.');
  }
}

/**
 * Ask for everything a download needs on one screen. Resolves to undefined when
 * the user quits.
 */
export async function runWizard(
  links: string[] | undefined,
  given: Presets,
  commandFor: (answers: Answers) => string,
): Promise<WizardResult | undefined> {
  const screen = new Screen();
  try {
    const ytDlp = await busy(screen, 'Getting yt-dlp ready…', (update) =>
      createYtDlp({ onStatus: update }),
    );
    const urls = links ?? (await askForLinks(screen));
    if (!urls) return undefined;
    const metas = await readLinks(screen, ytDlp, urls);

    const preferences = await loadPreferences();
    const form = new SettingsForm({
      urls,
      metas,
      given,
      outputDir:
        given.outputDir ?? preferences.outputDir ?? join(homedir(), 'Downloads'),
      loadPlaylist: (url) => fetchMetadata(ytDlp, url, { wholePlaylist: true }),
      onChange: screen.redraw,
      commandFor,
    });
    const outcome = await screen.ask(
      (size) => form.view(size),
      (key) => form.key(key),
      { mouse: true },
    );
    if (outcome === 'quit') return undefined;

    const answers = form.answers();
    // A folder given for this run only shouldn't become the usual one.
    if (answers.outputDir !== given.outputDir) {
      await savePreferences({ ...preferences, outputDir: answers.outputDir });
    }
    return {
      ytDlp,
      answers,
      titles: form.titles(),
      heading: form.heading(),
      metas: new Map(urls.map((url, i) => [url, metas[i]!])),
    };
  } finally {
    screen.close();
  }
}
