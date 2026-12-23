import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  clickable,
  header,
  hints,
  theme as defaultTheme,
  type Key,
  type Size,
  type Theme,
} from './terminal.js';
import { spread, textWidth, truncate, wrapText } from './ui.js';

interface Browser {
  name: string;
  /** Folder of its data per system, the same ones yt-dlp looks in. */
  linux?: string[];
  darwin?: string[];
  win32?: string[];
}

/** The browsers whose logins yt-dlp can read. */
const BROWSERS: Record<string, Browser> = {
  chrome: {
    name: 'Chrome',
    linux: ['$CONFIG/google-chrome'],
    darwin: ['$CONFIG/Google/Chrome'],
    win32: ['$LOCAL/Google/Chrome/User Data'],
  },
  firefox: {
    name: 'Firefox',
    linux: [
      '$CONFIG/mozilla/firefox',
      '$HOME/.mozilla/firefox',
      '$HOME/.var/app/org.mozilla.firefox',
      '$HOME/snap/firefox',
    ],
    darwin: ['$CONFIG/Firefox/Profiles'],
    win32: [
      '$ROAMING/Mozilla/Firefox/Profiles',
      '$LOCAL/Packages/Mozilla.Firefox_n80bbvh6b1yt2',
    ],
  },
  safari: { name: 'Safari', darwin: ['$HOME/Library/Safari'] },
  brave: {
    name: 'Brave',
    linux: ['$CONFIG/BraveSoftware/Brave-Browser'],
    darwin: ['$CONFIG/BraveSoftware/Brave-Browser'],
    win32: ['$LOCAL/BraveSoftware/Brave-Browser/User Data'],
  },
  edge: {
    name: 'Edge',
    linux: ['$CONFIG/microsoft-edge'],
    darwin: ['$CONFIG/Microsoft Edge'],
    win32: ['$LOCAL/Microsoft/Edge/User Data'],
  },
  chromium: {
    name: 'Chromium',
    linux: ['$CONFIG/chromium'],
    darwin: ['$CONFIG/Chromium'],
    win32: ['$LOCAL/Chromium/User Data'],
  },
  opera: {
    name: 'Opera',
    linux: ['$CONFIG/opera'],
    darwin: ['$CONFIG/com.operasoftware.Opera'],
    win32: ['$ROAMING/Opera Software/Opera Stable'],
  },
  vivaldi: {
    name: 'Vivaldi',
    linux: ['$CONFIG/vivaldi'],
    darwin: ['$CONFIG/Vivaldi'],
    win32: ['$LOCAL/Vivaldi/User Data'],
  },
  whale: {
    name: 'Whale',
    linux: ['$CONFIG/naver-whale'],
    darwin: ['$CONFIG/Naver/Whale'],
    win32: ['$LOCAL/Naver/Naver Whale/User Data'],
  },
};

export const LOGIN_SOURCES = Object.keys(BROWSERS);

/** Whether yt-dlp can take a login from this, e.g. "firefox" or "chrome:Profile 1". */
export function isLoginSource(value: string): boolean {
  const [, browser = ''] = /^(\w+)(?:\+\w+)?(?::.+)?$/.exec(value) ?? [];
  return LOGIN_SOURCES.includes(browser);
}

/** What to call it, e.g. "Chrome" for "chrome:Profile 1". */
export function browserName(source: string): string {
  return BROWSERS[/^\w+/.exec(source)?.[0] ?? '']?.name ?? source;
}

/** The browsers on this computer, or every one there could be if none is found. */
export function installedBrowsers(
  system: string = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): string[] {
  const os = system === 'darwin' || system === 'win32' ? system : 'linux';
  const home = homedir();
  const roots: Record<string, string> = {
    $HOME: home,
    $CONFIG:
      os === 'darwin'
        ? join(home, 'Library', 'Application Support')
        : env.XDG_CONFIG_HOME || join(home, '.config'),
    $LOCAL: env.LOCALAPPDATA ?? '',
    $ROAMING: env.APPDATA ?? '',
  };
  const possible = Object.keys(BROWSERS).filter((id) => BROWSERS[id]![os]);
  // On Windows, Chrome and its relatives lock their logins away.
  if (os === 'win32') possible.sort((a, b) => Number(b === 'firefox') - Number(a === 'firefox'));
  const found = possible.filter((id) =>
    BROWSERS[id]![os]!.some((folder) => {
      const [root = '', ...rest] = folder.split('/');
      return roots[root] !== '' && exists(join(roots[root]!, ...rest));
    }),
  );
  return found.length > 0 ? found : possible;
}

/** Asks which browser to take the Instagram login from. */
export class LoginForm {
  private at = 0;

  constructor(
    private readonly about: {
      browsers: string[];
      /** How many of the links need a login, and out of how many. */
      needed: number;
      links: number;
      /** Why the browser chosen before was of no use. */
      trouble?: string;
    },
    private readonly theme: Theme = defaultTheme,
  ) {}

  view(size: Size): string[] {
    const t = this.theme;
    const { columns } = size;
    const { browsers, needed, links, trouble } = this.about;
    const what = links === 1 ? 'this post' : `${needed} of these ${links} links`;
    const explanation = [
      'easy-ytdlp can use the Instagram login of a browser on this computer. It does not see your password, and only uses the login for posts that need it.',
      'Instagram may limit accounts that download a lot.',
    ];
    const top = header(
      size,
      `Instagram did not show ${what} without a login`,
      explanation.flatMap((text) => wrapText(text, columns).split('\n')),
      t,
    );
    const problem = trouble ? wrapText(trouble, columns).split('\n').map(t.accent) : [''];
    const button = clickable(
      t.active(` enter  Use ${browserName(browsers[this.at]!)} `),
      browsers.length,
    );
    const keys = hints([['↑↓', 'choose'], ['esc', 'no login']], t, (text, key) =>
      key === 'esc' ? clickable(text, browsers.length + 1) : text,
    );
    const fits = textWidth(button) + textWidth(keys) + 2 <= columns;
    const bottom = [
      '',
      t.dim('─'.repeat(columns)),
      ...problem,
      ...(fits ? [spread(button, keys, columns)] : [button, keys]),
    ];
    const list = browsers.map((id, i) => {
      const name = ` ${browserName(id)} `;
      const isHere = i === this.at;
      return `${isHere ? t.accent('▸') : ' '} ${clickable(isHere ? t.active(name) : name, i)}`;
    });
    const question = ['', truncate('Where are you logged in to Instagram?', columns), ''];

    // In a small window, the explanation goes first.
    const isTight = top.length + question.length + list.length + bottom.length > size.rows;
    return isTight
      ? [top[2]!, ...question.slice(0, 2), ...list, ...bottom.slice(1)]
      : [...top, ...question, ...list, ...bottom];
  }

  /** Answers with a browser, or "none". */
  key(key: Key): string | undefined {
    const { browsers } = this.about;
    switch (key.name) {
      case 'up':
        this.at = Math.max(0, this.at - 1);
        break;
      case 'down':
        this.at = Math.min(browsers.length - 1, this.at + 1);
        break;
      case 'enter':
        return browsers[this.at];
      case 'escape':
        return 'none';
      case 'click':
        if (key.zone === browsers.length + 1) return 'none';
        if (key.zone !== undefined) return browsers[key.zone] ?? browsers[this.at];
        break;
    }
    return undefined;
  }
}
