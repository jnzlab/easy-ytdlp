# easy-ytdlp

Interactive, user-friendly CLI wrapper around [yt-dlp](https://github.com/yt-dlp/yt-dlp). Paste a link, pick the quality, format and folder on one screen, and the tool builds and runs the correct `yt-dlp` command for you.

No Python install. No flag memorization. The `yt-dlp` binary is downloaded and cached automatically on first run.

## Install

```bash
# one-shot (no install)
npx @jnzlab/easy-ytdlp <url>

# or install globally
npm install -g @jnzlab/easy-ytdlp
easy-ytdlp <url>
```

**Requirements:** Node.js 18+. For video merging, audio extraction, and embedding, install [ffmpeg](https://ffmpeg.org/) on your system.

## Usage

```bash
easy-ytdlp                                 # asks for a link
easy-ytdlp https://youtu.be/dQw4w9WgXcQ    # start with a URL
easy-ytdlp <url1> <url2>                  # download multiple URLs with shared settings
easy-ytdlp --batch-file urls.txt          # read URLs from a file, one per line
easy-ytdlp <url> --show-command            # preview the yt-dlp flags first
easy-ytdlp <url> --yes --mode audio --audio-format mp3
easy-ytdlp update-binary                   # force-refresh the cached yt-dlp binary
```

Batch files may include blank lines and comments that start with `#`.

### The settings screen

After you paste a link, everything is on one screen, already filled in:

```text
easy-ytdlp

Rick Astley - Never Gonna Give You Up (Official Video) (4K Remaster)
Rick Astley · 3:33 · youtube.com

────────────────────────────────────────────────────────────────────────────

  Download    Video   Audio   Video without sound   Subtitles   Thumbnail

▸ Quality     2160p   1440p   1080p   720p   480p   360p   240p   144p
               244     126     34      21     13    9.1    6.5    4.9   MB

  File type   Automatic   MP4   MKV   WebM

  Subtitles   None   English   All languages   Choose

  Save to     ~/Downloads

────────────────────────────────────────────────────────────────────────────

 enter  Download 34 MB              ↑↓ row   ←→ change   m more   esc quit
```

- `↑` `↓` move between rows, `←` `→` change a row, and Enter downloads.
- Or use the mouse: click any option, video, the folder or the Download button, and scroll long lists with the wheel. To select text on this screen, hold Shift while dragging (Option in iTerm2, Fn in the macOS Terminal).
- `m` shows more: file name style, cover image, video details and sponsor skipping. `c` then shows the yt-dlp command.
- For a playlist link, set "Videos" to the whole playlist, a range, or "Choose" to tick videos off a list. A video link that happens to be part of a playlist starts with just that video.
- For an Instagram post with several photos or videos, a list of them comes first, all ticked. Untick the ones you don't want. With several links, every post is downloaded in full.
- Several links share the same settings, and their sizes are added up.
- Options such as `--mode audio` or `--output ~/Music` work here too: they fill in the screen.

### Non-interactive options

Use `--yes` to skip the settings screen and run with defaults plus any flags you provide:

```bash
easy-ytdlp <url> --yes --mode video --quality 1080 --output ~/Videos
easy-ytdlp <url> --yes --mode audio --audio-format mp3 --audio-quality good
easy-ytdlp --batch-file urls.txt --yes --mode video --quality best
```

The exit code is non-zero if any download fails, including part of a playlist.

Useful flags:

- `--mode video|audio|video-only|subs-only|thumbnail-only`
- `--quality best|1080|720|480|<height>`
- `--container best|mp4|mkv|webm`
- `--audio-format best|mp3|m4a|opus|flac|wav`
- `--subs none|embed|write|both --sub-langs en,es` (without `--sub-langs`: every uploaded subtitle, or the original auto-captions if there are none; add `--no-auto-subs` for uploaded subtitles only)
- `--playlist auto|single|all` or `--playlist-range 2:5` (default `auto`: a playlist link downloads in full, a video link just that video)
- `--filename title|title-channel|title-date`
- `--embed-thumbnail --embed-metadata --sponsorblock`
- `--login-from chrome|firefox|safari|brave|edge|chromium|helium|opera|vivaldi|whale|none` (see below)

### Instagram posts that need a login

Instagram shows some posts, such as age-restricted reels, only to people who are logged in. For those, easy-ytdlp asks which browser you use for Instagram and takes the login from there. It remembers the browser for next time.

- You never type your password. yt-dlp reads the login from the browser on your computer and sends it only to Instagram.
- The login is used only for posts that don't open without it.
- You can only download what your account can see. Posts of private accounts you follow should work too.
- Instagram may limit accounts that download a lot, so a second account is safer.
- To choose in advance, add `--login-from firefox`. To forget the choice, add `--login-from none`.
- If the browser has several profiles, the one used last is read. Name another with its folder, such as `--login-from "helium:Profile 4"`. The page `chrome://version` shows the folder as "Profile Path".
- With `--yes`, the login is only used if you add `--login-from`.
- On Windows, Chrome and Edge usually keep other programs from reading their logins. Firefox works best there.
- Safari's login can only be read on a Mac, and Helium's only on Linux and Windows.

### Example session

![easy-ytdlp demo](https://pub-453eda74623641f7967529680d3689bb.r2.dev/demo.gif)

### Audio-only example

```bash
npx @jnzlab/easy-ytdlp "https://www.youtube.com/watch?v=…"
# → set "Download" to Audio, then press Enter
```

## What it covers

Guided choices for:

- Video (+ audio), audio-only, video-only, subtitles-only, thumbnail-only
- The resolutions a video really has, each with its download size; quality caps (`-S res:…`) for playlists
- Containers, audio formats, subtitle languages / embed vs file
- Instagram: photos in full size, videos, and posts that mix them, with a list to pick from
- Playlist: this video, the whole playlist, videos you tick off a list, or a range
- Output folder + plain-English filename templates. Names include the quality, such as `Title [1080p].mp4` or `Title [mp3].mp3`, so several versions of a video can sit side by side
- Embed thumbnail / metadata, SponsorBlock remove

## Out of scope (v1)

These need the raw `yt-dlp` CLI directly:

- Logging in to sites other than Instagram
- DRM content
- Live streams from the start

See the [yt-dlp authentication](https://github.com/yt-dlp/yt-dlp#authentication-options) and related docs, or the local reference copy in [`docs/yt-dlp-README.md`](docs/yt-dlp-README.md).

## License

MIT
