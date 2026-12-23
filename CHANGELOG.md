# Changelog

## 1.5.0 - 2026-12-23

### Added

- Photos from Instagram: links to a photo, and the photos in a post that mixes
  them with videos. They are saved in full size, as
  `Photo by nasa DWvJ_gKDaHz.jpg`.
- A post with several photos or videos shows them in a list, all ticked, so you
  can leave some out. This works for Instagram and for any other site where one
  link holds several videos without links of their own.
- Instagram posts that only open after logging in, such as age-restricted reels.
  easy-ytdlp asks which browser you are logged in with, uses that login and
  remembers the choice. `--login-from chrome` answers in advance, and
  `--login-from none` turns it off again. The login is only used for posts that
  don't open without it. Works with Chrome, Firefox, Safari, Brave, Edge,
  Chromium, Helium, Opera, Vivaldi and Whale.

### Changed

- Instagram is visited once per link instead of again for the download. That
  can save half a minute, and Instagram blocks visitors who come too often.

### Fixed

- Instagram posts with a photo failed with "There is no video in this post".
- A file that was already there was reported as newly saved when the site serves
  picture and sound in one file.
- Asking for the sound of a silent video says that there is none, instead of
  blaming the file type.
- An Instagram post that is not shown to visitors is explained in plain words.
- Only one video per Instagram account could be saved to a folder. Instagram
  videos have no titles, so they all got the same name and every one after the
  first was skipped. Names now include the video's code, such as
  `Video by nasa Chunk8-jurw [720p].mp4`.

## 1.4.0 - 2026-12-22

### Changed

- The step-by-step questions are gone. Everything is on one settings screen with
  sensible values already filled in: move with the arrow keys and press Enter to
  download. File name styles, extras and the yt-dlp command are under `m`.
- Videos start at 1080p on that screen instead of the best quality there is,
  which for a 4K video can be many times larger. `--yes` still defaults to best.
- Downloads have their own screen: one bar for picture and sound together, how
  much of the total is done, the speed and time left, and which videos of a
  playlist are finished or still to come.
- Command-line options fill in the settings screen instead of skipping
  questions, so they can still be changed.
- File names include what was picked, such as `Title [1080p].mp4` or
  `Title [mp3].mp3`. Files saved by earlier versions keep their names, so
  downloading those again makes a second file.
- Without a terminal, for example in a script, easy-ytdlp now stops and asks for
  `--yes` instead of trying to ask questions.

### Added

- The settings screen works with the mouse too: click an option, a video in the
  list, the folder or a key hint, and scroll long lists with the wheel.
- Choose which videos of a playlist to download. Set "Videos" to "Choose" and
  tick them off a list showing each title and length. This also works for
  channels, and for a video link that is part of a playlist.
- Playlists show their total running time.
- The settings list the resolutions the video really has, each with its download
  size. For several links, the sizes are added up.
- English subtitles can be picked for playlists too.

### Fixed

- Downloading a video again in another quality did nothing and reported the old
  file as done. Each quality is now a file of its own, and a file that was
  already there is reported as such.
- Downloading the sound of a video that was in the same folder could delete the
  video.
- `--output` with a relative folder now lists the files that were saved.
- A link to a removed or private video says so right away, instead of showing a
  made-up title and failing at the download.

## 1.3.0 - 2026-12-22

### Fixed

- A playlist with a removed or private video no longer ends in "Failed" with
  nothing listed. The videos that were saved are reported, along with the error
  for the one that was not.
- "Just this video" (and `--playlist single`) downloads one video from any
  playlist, channel or feed. Only YouTube `list=` links were recognized before;
  every other playlist was downloaded in full. The wizard also now shows the
  title and video count of those links and asks how much to download.
- Without `--playlist`, each link is followed on its own terms, so a playlist
  link and a video link can be mixed in one run.
- A custom `--quality` height (and "Choose from available resolutions") is now
  a cap, like 1080/720/480. It used to require that exact height, and dropped
  to 360p or failed when a video did not have it.
- A failed `update-binary` no longer deletes the working yt-dlp. The old binary
  is replaced only once the new one has downloaded.
- The exit code is non-zero when any download fails. If at least one URL had
  succeeded, it used to be `0`.
- `--playlist-range 2:5` works on its own instead of being ignored without
  `--playlist range`. Combining it with another `--playlist` value is an error.
- Asking for subtitles without naming a language no longer requests about 160
  machine-translated caption files from YouTube. It fetches every uploaded
  subtitle, or the original auto-captions when nothing was uploaded.
- The container choice applies to video-only downloads and to videos that come
  as a single file. It was ignored unless video and audio had to be merged.
- The progress bar moves for fragmented (HLS/DASH) downloads.
- "Merging…", "Extracting audio…" and similar steps show up after the download
  instead of a bar that sits at 100%.
- Error explanations match the actual problem: "geo" in a title is not a region
  block, a 403 from another site is not blamed on YouTube, and ffmpeg is only
  called missing when it is. Errors are no longer printed twice.
- Files with "error" in their name or folder are listed after downloading.
- Pressing Ctrl+C during a download brings the terminal cursor back.
- First-run setup and `update-binary` give up after 30 seconds without data
  instead of hanging on a stalled connection.
- Options such as `--mode`, `--quality` and `--output` work without `--yes`.
  The wizard skips the questions they answer; it used to ignore them all.

## 1.2.2 - 2026-12-04

1.2.1 was never published to npm; its fixes (below) ship in this release.

### Fixed

- Playlist links download the whole playlist again. The "how much of the
  playlist?" question only appeared under "Customize advanced options?", so
  accepting the defaults on a playlist link left it on "Just this video" and
  downloaded only the first entry, right after the wizard had reported
  "N videos". The question is now asked for every playlist link, defaulting
  to the whole playlist (or to just the video, for a video link that carries a
  `list=` parameter). `--yes` without `--playlist` follows the same default.
- "All languages" subtitles no longer download YouTube live chat as a
  subtitle file (`--sub-langs all,-live_chat`).

## 1.2.1 - 2026-09-18

### Fixed

- `--yes` is non-interactive again. When ffmpeg was missing, the confirmation
  prompt still ran; on a closed stdin it took its `No` default and the CLI
  exited `0` having downloaded nothing, so scripts and CI saw a success. Runs
  without a TTY (or with `--yes`) now warn and continue, and a download that
  really does need ffmpeg fails with the install hint and a non-zero exit.
- Auto-generated captions can actually be downloaded. The language picker
  falls back to a video's automatic captions when it has no manual subtitles,
  but the generated command only ever passed `--write-subs`, which makes yt-dlp
  ignore `automatic_captions` entirely — picking a language produced no
  subtitle files at all. Those downloads now also pass `--write-auto-subs`
  (and, for embed-only, `--compat-options no-keep-subs` so the separate file is
  still cleaned up after embedding). Auto-generated languages are labelled as
  such in the picker.

### Added

- `--no-auto-subs` to request manual subtitles only.

## 1.2.0 - 2026-09-18

### Added

- When a download or metadata fetch fails because YouTube's JS challenge could
  not be solved, easy-ytdlp now offers to install Deno for you
  (`curl -fsSL https://deno.land/install.sh | sh`, or the PowerShell one-liner
  on Windows) and retries automatically once it is installed. Declining prints
  the command so you can install it yourself and come back.
- yt-dlp is now pointed at a Deno binary in `~/.deno/bin` even when that
  directory is not yet on `PATH` (which is the case right after installing it).

## 1.1.4 - 2026-09-08

### Fixed

- Interactive mode no longer fails with "Failed to fetch metadata for any of
  the provided URLs" on videos that have no pre-merged format. `yt-dlp-wrap`
  silently added `-f best` to the metadata call, which YouTube now rejects for
  many videos; the metadata fetch passes `--ignore-no-formats-error` and its
  own format flag instead. When every URL fails, the underlying yt-dlp error is
  now shown instead of a generic message.
- `--version` now reads the version from `package.json` instead of a
  hardcoded constant that had drifted from the published version.
- Removed an accidental dependency of the package on itself.
- Pasting a bare YouTube playlist link no longer fails/hangs at startup. The
  metadata fetch now uses `--flat-playlist` for playlist URLs (fast, one small
  line per video) and shows the playlist title + video count instead of dumping
  full metadata for every video. "Just this video" on a bare playlist URL now
  downloads only the first entry (`--playlist-items 1`) instead of the whole
  playlist.

## 1.1.0 - 2026-07-27

### Added

- Added a shorter default wizard that keeps common downloads focused on mode, quality, and output folder.
- Added an advanced-options step for subtitles, playlist handling, filename presets, container preferences, embedded thumbnail/metadata, and SponsorBlock.
- Added a grouped final summary with readable labels for download, source, output, and extras.
- Added a final action menu with start, show command, change settings, and cancel actions.
- Added persisted output-folder preferences so the last destination is reused on future runs.
- Added support for multiple URLs in one command and `--batch-file` input with blank-line and comment handling.
- Added compact numbered metadata previews for multi-URL jobs.
- Added per-URL download progress labels for multi-URL runs.
- Added non-interactive `--yes` mode with flags for mode, quality, output folder, audio format, subtitles, playlist range, filename preset, embedded metadata/thumbnail, and SponsorBlock.

### Changed

- Downloads for multiple URLs now run one URL at a time, which makes progress and failures easier to understand.
- CLI version output now matches the package version.
- Plain video-only downloads no longer warn about missing ffmpeg unless remuxing or post-processing is requested.
- Saved-file output now uses consistent Clack log formatting.
- README usage examples now cover multi-URL, batch-file, advanced wizard, and non-interactive workflows.

### Fixed

- Batch-file read failures now show a friendly CLI error instead of a raw Node exception.
- Multi-URL command preview now explains that the displayed command is for the first URL and will be repeated for each URL.
