import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { YTDlpWrapInstance } from '../src/yt-dlp-wrap.js';

export type Scenario = {
  exit: 'close' | 'error';
  code?: number;
  stderr?: string;
  stdout?: string;
  /** The JSON object execPromise should print on success. */
  meta?: unknown;
  /** Error message for exit: 'error' scenarios. */
  errorMessage?: string;
};

/**
 * Fake YTDlpWrapInstance that replays a script of scenarios, one per
 * exec()/execPromise() call, and records every args array.
 */
export function makeFakeYtDlp(scenarios: Scenario[]): {
  ytDlp: YTDlpWrapInstance;
  calls: string[][];
  /** What each exec() call was sent on its standard input. */
  inputs: string[];
} {
  const calls: string[][] = [];
  const inputs: string[] = [];
  let i = 0;

  const next = (): Scenario => scenarios[Math.min(i, scenarios.length - 1)]!;

  const ytDlp = {
    exec(args: string[]) {
      calls.push(args);
      const scenario = next();
      i += 1;

      const emitter = new EventEmitter() as EventEmitter & {
        ytDlpProcess?: { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough };
      };
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const stdin = new PassThrough();
      const call = inputs.push('') - 1;
      stdin.on('data', (chunk: Buffer) => (inputs[call] += chunk.toString()));
      emitter.ytDlpProcess = { stdin, stdout, stderr };

      queueMicrotask(() => {
        // Real yt-dlp always newline-terminates its output lines.
        if (scenario.stdout) stdout.write(`${scenario.stdout}\n`);
        if (scenario.stderr) stderr.write(scenario.stderr);

        // Finish only after stdout has fully flushed, like the real
        // child-process 'close' event fires after streams end.
        stderr.end();
        stdout.once('end', () => {
          if (scenario.exit === 'error') {
            emitter.emit('error', new Error(scenario.errorMessage ?? 'boom'));
          } else {
            emitter.emit('close', scenario.code ?? 0);
          }
        });
        stdout.end();
      });

      return emitter;
    },

    execPromise(args: string[]) {
      calls.push(args);
      const scenario = next();
      i += 1;

      if (scenario.exit === 'error') {
        return Promise.reject(new Error(scenario.errorMessage ?? 'boom'));
      }
      return Promise.resolve(
        JSON.stringify(scenario.meta ?? { id: 'x', title: 'T' }),
      );
    },
  };

  return { ytDlp: ytDlp as unknown as YTDlpWrapInstance, calls, inputs };
}
