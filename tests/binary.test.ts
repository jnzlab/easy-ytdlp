import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  downloadFile,
  formatUnknownError,
  releaseAssetName,
} from '../src/binary.js';

describe('releaseAssetName', () => {
  it('picks standalone linux x64 binary', () => {
    expect(releaseAssetName('linux', 'x64')).toBe('yt-dlp_linux');
  });

  it('picks linux aarch64 binary', () => {
    expect(releaseAssetName('linux', 'arm64')).toBe('yt-dlp_linux_aarch64');
  });

  it('picks macos and windows assets', () => {
    expect(releaseAssetName('darwin', 'arm64')).toBe('yt-dlp_macos');
    expect(releaseAssetName('win32', 'x64')).toBe('yt-dlp.exe');
  });
});

describe('formatUnknownError', () => {
  it('reads Error messages', () => {
    expect(formatUnknownError(new Error('boom'))).toBe('boom');
  });

  it('reads HTTP response-like objects instead of [object Object]', () => {
    expect(
      formatUnknownError({ statusCode: 403, statusMessage: 'Forbidden' }),
    ).toBe('HTTP 403 Forbidden');
  });

  it('stringifies plain objects', () => {
    expect(formatUnknownError({ code: 'EAI_AGAIN' })).toBe('EAI_AGAIN');
  });
});

describe('downloadFile', () => {
  /** Download from a throwaway local server and return the file's contents. */
  async function fetchFrom(handler: RequestListener): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'easy-ytdlp-download-'));
    const server = createServer(handler);
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    try {
      const dest = join(dir, 'file');
      await downloadFile(`http://127.0.0.1:${port}/start`, dest, 200);
      return readFileSync(dest, 'utf8');
    } finally {
      server.closeAllConnections();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('follows redirects', async () => {
    const body = await fetchFrom((req, res) => {
      if (req.url === '/start') res.writeHead(302, { location: '/file' }).end();
      else res.end('binary');
    });
    expect(body).toBe('binary');
  });

  it('gives up when the server never answers', async () => {
    // Regression: there was no timeout, so first-run setup could hang forever.
    await expect(fetchFrom(() => {})).rejects.toThrow(/timed out/);
  });

  it('gives up when the download stalls halfway', async () => {
    await expect(
      fetchFrom((_req, res) => {
        res.writeHead(200, { 'content-length': '100' });
        res.write('partial');
      }),
    ).rejects.toThrow(/timed out/);
  });
});
