import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildFlags } from '../src/builder.js';
import { fetchMetadata, LoginNeeded } from '../src/downloader.js';
import {
  browserName,
  cookieSource,
  installedBrowsers,
  isLoginSource,
  LoginForm,
} from '../src/login.js';
import { answersFromOptions, presetsFromOptions } from '../src/options.js';
import { downloadAndReport } from '../src/run.js';
import { createTheme, readZones } from '../src/terminal.js';
import { textWidth } from '../src/ui.js';
import { readWithLogin } from '../src/wizard.js';
import { makeFakeYtDlp } from './fake-yt-dlp.js';

const POST = 'https://www.instagram.com/reel/DgL1uN2xyMf/';
const LIMITED =
  "ERROR: [Instagram] x: This content isn't available to everyone: It can't be seen by certain audiences.";

describe('login sources', () => {
  it('are the browsers yt-dlp knows, with an optional profile', () => {
    for (const source of ['chrome', 'firefox:/some/profile', 'chrome:Profile 1', 'brave+gnomekeyring:x']) {
      expect(isLoginSource(source)).toBe(true);
    }
    for (const source of ['', 'netscape', 'constructor', '--exec', 'chrome firefox']) {
      expect(isLoginSource(source)).toBe(false);
    }
    expect(browserName('chrome:Profile 1')).toBe('Chrome');
    expect(presetsFromOptions({ loginFrom: 'edge' }).login).toBe('edge');
    expect(presetsFromOptions({ loginFrom: 'none' }).login).toBe('none');
    expect(() => presetsFromOptions({ loginFrom: 'lynx' })).toThrow(/Expected none or one of: chrome/);
  });

  it('are found by the folders they keep their data in', () => {
    const only = (...paths: string[]) => (path: string) => paths.includes(path);
    const config = join(homedir(), '.config');
    expect(
      installedBrowsers('linux', {}, only(join(config, 'google-chrome'), join(homedir(), '.mozilla', 'firefox'))),
    ).toEqual(['chrome', 'firefox']);
    expect(installedBrowsers('linux', { XDG_CONFIG_HOME: '/c' }, only('/c/chromium'))).toEqual(['chromium']);
    // Firefox first, as Chrome locks its logins away there
    expect(installedBrowsers('win32', { LOCALAPPDATA: '/l', APPDATA: '/r' }, () => true)[0]).toBe('firefox');
    expect(installedBrowsers('win32', {}, () => true)).not.toContain('safari');
    // Nothing found: offer all there could be.
    expect(installedBrowsers('linux', {}, () => false)).toContain('vivaldi');
    expect(installedBrowsers('linux', {}, () => false)).not.toContain('safari');
  });
});

describe('Helium', () => {
  const env = { XDG_CONFIG_HOME: '/c', LOCALAPPDATA: '/l' };

  it('is read as Chromium, from its own folder', () => {
    expect(cookieSource('helium', 'linux', env)).toBe('chromium:/c/net.imput.helium');
    expect(cookieSource('helium', 'win32', env)).toBe('chromium:/l/imput/Helium/User Data');
    expect(cookieSource('helium:Profile 4', 'linux', env)).toBe('chromium:/c/net.imput.helium/Profile 4');
    expect(cookieSource('helium+gnomekeyring:/my/profile', 'linux', env)).toBe(
      'chromium+gnomekeyring:/my/profile',
    );
    expect(browserName('helium:Profile 4')).toBe('Helium');
  });

  it('leaves the browsers alone that yt-dlp knows', () => {
    for (const source of ['chrome', 'chromium:Profile 1', 'firefox::Work', 'brave+kwallet:x']) {
      expect(cookieSource(source, 'linux', env)).toBe(source);
    }
  });

  it('is offered where its logins can be read', () => {
    const exists = (path: string) => path === '/c/net.imput.helium';
    expect(installedBrowsers('linux', env, exists)).toEqual(['helium']);
    expect(isLoginSource('helium:Profile 4', 'linux')).toBe(true);
    expect(isLoginSource('helium', 'win32')).toBe(true);
    expect(isLoginSource('helium', 'darwin')).toBe(false);
    expect(installedBrowsers('darwin', env, () => true)).not.toContain('helium');
    expect(isLoginSource('safari', 'darwin')).toBe(true);
    expect(isLoginSource('safari', 'linux')).toBe(false);
  });

  it.skipIf(process.platform === 'darwin')('reaches yt-dlp as Chromium', async () => {
    const { ytDlp, calls } = makeFakeYtDlp([{ exit: 'error', errorMessage: LIMITED }]);
    await expect(fetchMetadata(ytDlp, POST, { login: 'helium' })).rejects.toThrow(
      /^Helium is not logged in[^]*several profiles/,
    );
    const answers = { ...answersFromOptions([POST], {}), logins: { [POST]: 'helium' } };
    for (const args of [calls[0]!, buildFlags(answers)]) {
      const at = args.indexOf('--cookies-from-browser');
      expect(args[at + 1]).toMatch(/^chromium:.*helium/i);
    }
  });
});

describe('Instagram posts that need a login', () => {
  const reason = async (errorMessage: string, login?: string, url = POST) => {
    const { ytDlp, calls } = makeFakeYtDlp([{ exit: 'error', errorMessage }]);
    const error = await fetchMetadata(ytDlp, url, { login }).then(
      () => undefined,
      (err: Error) => err,
    );
    return { error, isLogin: error instanceof LoginNeeded, args: calls[0]!.join(' ') };
  };

  it('are told apart from other problems', async () => {
    const plain = await reason(LIMITED);
    expect(plain.isLogin).toBe(true);
    expect(plain.error!.message).toContain('--login-from chrome');
    expect(plain.args).not.toContain('--cookies-from-browser');

    expect((await reason('ERROR: [Instagram] x: There is no video in this post')).isLogin).toBe(false);
    expect((await reason('ERROR: Unable to download webpage: timed out')).isLogin).toBe(false);
    expect((await reason(LIMITED, undefined, 'https://example.com/v')).isLogin).toBe(false);
  });

  it('say what is wrong with the login that was used', async () => {
    const used = await reason(LIMITED, 'firefox');
    expect(used.args).toContain('--cookies-from-browser firefox');
    expect(used.error!.message).toMatch(/^Firefox is not logged in to Instagram/);

    const missing = await reason('ERROR: could not find edge cookies database in "/x"', 'edge');
    expect(missing).toMatchObject({ isLogin: true });
    expect(missing.error!.message).toMatch(/^The login of Edge could not be read/);

    const locked = await reason(`WARNING: cannot decrypt v11 cookies: no key found\n${LIMITED}`, 'chrome');
    expect(locked.error!.message).toMatch(/^The login of Chrome could not be read/);

    const refused = await reason(
      'ERROR: [Instagram] x: Video info extraction failed: HTTP Error 404: Not Found (caused by <HTTPError 404: Not Found>)',
      'chrome',
    );
    expect(refused.error!.message).toMatch(/account in Chrome can't open this post/);
    // Being asked to slow down has nothing to do with the browser.
    const busy = 'ERROR: [Instagram] x: Video info extraction failed: HTTP Error 429: Too Many Requests';
    expect((await reason(busy, 'chrome')).isLogin).toBe(false);
  });
});

describe('readWithLogin', () => {
  const ok = (title: string) => ({ status: 'fulfilled' as const, value: { title } });
  const locked = { status: 'rejected' as const, reason: new LoginNeeded('locked') };
  const broken = { status: 'rejected' as const, reason: new Error('no network') };

  it('leaves links alone that could be read', async () => {
    const ask = vi.fn();
    const read = vi.fn();
    const results = [ok('A'), broken];
    expect(await readWithLogin(['a', 'b'], results, 'chrome', { ask, read })).toEqual({
      results,
      logins: {},
    });
    expect(ask).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('reads just the locked links again, with the remembered login', async () => {
    const ask = vi.fn();
    const read = vi.fn(async () => [ok('B')]);
    const outcome = await readWithLogin(['a', 'b', 'c'], [ok('A'), locked, broken], 'chrome', { ask, read });
    expect(read).toHaveBeenCalledExactlyOnceWith(['b'], 'chrome');
    expect(ask).not.toHaveBeenCalled();
    expect(outcome).toEqual({
      results: [ok('A'), ok('B'), broken],
      logins: { b: 'chrome' },
      login: 'chrome',
    });
  });

  it('asks until a browser works, saying what was wrong with the last', async () => {
    const ask = vi.fn(async ({ trouble }: { trouble?: string }) => (trouble ? 'firefox' : 'chrome'));
    const read = vi.fn(async (_: string[], login: string) => [login === 'firefox' ? ok('A') : locked]);
    const outcome = await readWithLogin(['a'], [locked], undefined, { ask, read });
    expect(ask.mock.calls).toEqual([
      [{ needed: 1, trouble: undefined }],
      [{ needed: 1, trouble: 'locked' }],
    ]);
    expect(outcome.login).toBe('firefox');
  });

  it('takes no for an answer', async () => {
    const read = vi.fn();
    for (const [remembered, answer] of [['none', 'chrome'], [undefined, 'none']] as const) {
      const outcome = await readWithLogin(['a'], [locked], remembered, { ask: async () => answer, read });
      expect(outcome).toEqual({ results: [locked], logins: {} });
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('does not ask for another browser when the network fails', async () => {
    const ask = vi.fn();
    const outcome = await readWithLogin(['a'], [locked], 'chrome', { ask, read: async () => [broken] });
    expect(ask).not.toHaveBeenCalled();
    expect(outcome).toEqual({ results: [broken], logins: {}, login: undefined });
  });
});

describe('the question for a browser', () => {
  const theme = createTheme(1);
  const open = (trouble?: string) =>
    new LoginForm({ browsers: ['chrome', 'firefox', 'brave'], needed: 1, links: 1, trouble }, theme);
  const draw = (form: LoginForm, rows = 30, columns = 76) => readZones(form.view({ rows, columns }), undefined, theme);

  it('is answered with keys', () => {
    const form = open();
    expect(form.key({ name: 'enter' })).toBe('chrome');
    form.key({ name: 'up' });
    form.key({ name: 'down' });
    expect(draw(form).lines.join('\n')).toContain('Use Firefox');
    expect(form.key({ name: 'enter' })).toBe('firefox');
    expect(form.key({ name: 'escape' })).toBe('none');
  });

  it('is answered with the mouse', () => {
    const form = open();
    const click = (text: string) => {
      const { lines, zones } = draw(form);
      const line = lines.findIndex((l) => l.includes(text));
      const at = textWidth(lines[line]!.slice(0, lines[line]!.indexOf(text)));
      const zone = zones.find((z) => z.line === line && z.from <= at && at < z.to);
      return form.key({ name: 'click', zone: zone?.id, at: 0 });
    };
    expect(click('Brave')).toBe('brave');
    expect(click('enter')).toBe('chrome');
    expect(click('esc')).toBe('none');
    expect(click('Where are you')).toBeUndefined();
  });

  it('fits any window', () => {
    const form = open(
      'Chrome is not logged in to Instagram, or that login has expired. If it has several profiles, only the last used one was checked.',
    );
    for (const [rows, columns] of [[12, 40], [23, 76], [50, 100]] as const) {
      const { lines } = draw(form, rows, columns);
      expect(lines.length).toBeLessThanOrEqual(rows);
      expect(lines.filter((line) => textWidth(line) > columns)).toEqual([]);
      expect(lines.join(' ')).toMatch(/Chrome[^]*Brave[^]*not logged in[^]*enter/);
    }
  });

  it('scrolls a list that is too long for the window', () => {
    const browsers = installedBrowsers('linux', {}, () => false);
    const form = new LoginForm({ browsers, needed: 1, links: 1 }, theme);
    for (const id of browsers) {
      const { lines } = draw(form, 10, 40);
      expect(lines.length).toBeLessThanOrEqual(10);
      expect(lines.filter((line) => line.startsWith('▸'))).toEqual([expect.stringContaining(browserName(id))]);
      form.key({ name: 'down' });
    }
  });
});

describe('downloading with a login', () => {
  const answers = {
    ...answersFromOptions([POST], { output: '/out' }),
    logins: { [POST]: 'firefox' },
  };
  const meta = { extractor_key: 'Instagram', formats: [{}], epoch: Date.now() / 1000 };

  it('only reads the browser when Instagram is visited again', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const done = { exit: 'close' as const, stdout: '/out/a.mp4' };
    const known = makeFakeYtDlp([done]);
    await downloadAndReport(known.ytDlp, answers, { metas: new Map([[POST, meta]]) });
    expect(known.calls[0]).not.toContain('--cookies-from-browser');

    const unknown = makeFakeYtDlp([done]);
    await downloadAndReport(unknown.ytDlp, answers);
    expect(unknown.calls[0]!.join(' ')).toContain('--cookies-from-browser firefox');
  });

  it('is only done for the links that need it', () => {
    expect(buildFlags({ ...answers, urls: ['https://youtu.be/x'] })).not.toContain('--cookies-from-browser');
  });

  it('does not try links that are known to be locked', async () => {
    const printed: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((text: string) => void printed.push(text));
    const { ytDlp, calls } = makeFakeYtDlp([{ exit: 'close' }]);
    const hopeless = new Map([[POST, 'It is locked.']]);
    expect(await downloadAndReport(ytDlp, answers, { hopeless })).toBe(false);
    expect(calls).toEqual([]);
    expect(printed.join('\n')).toMatch(/It is locked\.[^]*Nothing was downloaded/);
  });
});
