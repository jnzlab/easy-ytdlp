import * as p from '@clack/prompts';
import { buildFlags } from './builder.js';
import { isJsRuntimeError, offerDenoInstall } from './deno.js';
import { runDownload } from './downloader.js';
import type { Answers } from './types.js';
import { showSaved } from './ui.js';
import type { YTDlpWrapInstance } from './yt-dlp-wrap.js';

type DownloadFailure = { url: string; message: string };

/**
 * Download every URL, collecting failures instead of throwing so one bad
 * URL never hides the rest — the caller decides how to report them.
 */
async function runDownloads(
  ytDlp: YTDlpWrapInstance,
  answers: Answers,
): Promise<{ filepaths: string[]; failures: DownloadFailure[] }> {
  const filepaths: string[] = [];
  const failures: DownloadFailure[] = [];

  for (let i = 0; i < answers.urls.length; i++) {
    const url = answers.urls[i]!;
    const label =
      answers.urls.length > 1 ? `${i + 1} of ${answers.urls.length}` : undefined;
    const flags = buildFlags({ ...answers, urls: [url] });

    if (label) p.log.info(`Download ${label}`);

    try {
      const result = await runDownload(ytDlp, flags, { label });
      filepaths.push(...result.filepaths);
      if (result.error) failures.push({ url, message: result.error });
    } catch (err) {
      failures.push({
        url,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { filepaths, failures };
}

function reportSaved(filepaths: string[], answers: Answers): void {
  if (filepaths.length > 0) {
    showSaved(filepaths);
    return;
  }
  p.log.success('Done. (No filepath printed — check your output folder.)');
  p.log.info(`Output folder: ${answers.outputDir}`);
}

/**
 * Download and report results. Resolves to false when anything failed, so the
 * caller can exit non-zero.
 * Failures caused by a missing JS runtime get one offer to install Deno,
 * followed by a retry of just those URLs.
 */
export async function downloadAndReport(
  ytDlp: YTDlpWrapInstance,
  answers: Answers,
  options: { canPrompt?: boolean } = {},
): Promise<boolean> {
  // A retry can report a file the first attempt already saved.
  const allPaths = new Set<string>();
  let pending = answers.urls;
  // Failures from the first attempt that installing Deno could not fix.
  let unresolved = 0;

  for (let attempt = 0; ; attempt++) {
    p.log.info(
      attempt === 0
        ? 'Starting download…'
        : 'Retrying the failed downloads with Deno…',
    );

    const { filepaths, failures } = await runDownloads(ytDlp, {
      ...answers,
      urls: pending,
    });
    for (const path of filepaths) allPaths.add(path);

    if (failures.length === 0 && unresolved === 0) {
      reportSaved([...allPaths], answers);
      p.outro('Finished');
      return true;
    }

    for (const failure of failures) {
      p.log.error(
        answers.urls.length > 1
          ? `${failure.url}\n${failure.message}`
          : failure.message,
      );
    }

    const jsRuntimeFailures = failures.filter((f) =>
      isJsRuntimeError(f.message),
    );
    if (
      attempt === 0 &&
      jsRuntimeFailures.length > 0 &&
      (await offerDenoInstall({ canPrompt: options.canPrompt }))
    ) {
      pending = jsRuntimeFailures.map((f) => f.url);
      unresolved = failures.length - jsRuntimeFailures.length;
      continue;
    }

    if (allPaths.size > 0) {
      // Something did download — keep those results, but say what failed.
      reportSaved([...allPaths], answers);
      p.log.warn('Some downloads failed — see the errors above.');
      p.outro('Finished with errors');
      return false;
    }

    p.outro('Failed');
    return false;
  }
}
