import { afterAll, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const { dir } = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  return { dir: mkdtempSync(join(tmpdir(), 'easy-ytdlp-cache-')) };
});

vi.mock('env-paths', () => ({ default: () => ({ cache: dir, config: dir }) }));
// Every download fails, as it does offline.
vi.mock('node:https', () => ({
  request: () => {
    const req = new EventEmitter();
    return Object.assign(req, {
      setTimeout: () => req,
      end: () => queueMicrotask(() => req.emit('error', new Error('offline'))),
    });
  },
}));

const { getBinaryPath, updateBinary } = await import('../src/binary.js');

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('updateBinary', () => {
  it('keeps the working binary when the download fails', async () => {
    // Regression: the old binary was deleted before the download started.
    writeFileSync(getBinaryPath(), 'working binary');

    await expect(updateBinary()).rejects.toThrow(/offline/);

    expect(readFileSync(getBinaryPath(), 'utf8')).toBe('working binary');
    expect(existsSync(`${getBinaryPath()}.tmp`)).toBe(false);
  });
});
