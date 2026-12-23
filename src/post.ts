import type { Answers, PlaylistMode, MediaMode, PostPart, VideoMeta } from './types.js';

/** One photo or video of a post. */
export interface PostItem {
  /** Its place in the post, counted from 1. */
  position: number;
  kind: PostPart['kind'];
  /** Its own title, where the site gives each item one. */
  title?: string;
  meta: VideoMeta;
}

/** Whether this is a photo: yt-dlp then finds versions of a picture, but no video. */
export function isPhoto(meta: VideoMeta): boolean {
  return (
    meta.extractor_key === 'Instagram' &&
    meta.formats?.length === 0 &&
    (meta.thumbnails?.length ?? 0) > 0
  );
}

/**
 * What a post holds: a photo, or several photos and videos behind one link.
 * Empty for an ordinary video or playlist.
 *
 * yt-dlp describes the items of such a post in full right away, where it only
 * lists the links of a playlist's videos. The items have no links of their own.
 */
export function postItems(meta: VideoMeta): PostItem[] {
  if (isPhoto(meta)) return [{ position: 1, kind: 'photo', title: meta.title, meta }];

  const entries = (meta._type === 'playlist' && meta.entries) || [];
  if (!entries.every((entry) => entry.formats)) return [];
  const haveTitles = new Set(entries.map((entry) => entry.title)).size === entries.length;
  return entries.map((entry, i) => ({
    position: i + 1,
    kind: isPhoto(entry) ? 'photo' : 'video',
    title: haveTitles ? entry.title : undefined,
    meta: entry,
  }));
}

/** The items that command-line options ask for. */
export function wantedItems(
  items: PostItem[],
  options: { mode?: MediaMode; playlist?: PlaylistMode },
): PostItem[] {
  const { mode = 'video', playlist } = options;
  const [first, last] =
    items.length === 1
      ? [1, 1]
      : playlist?.kind === 'range'
        ? [playlist.start, playlist.stop]
        : [1, playlist?.kind === 'single' ? 1 : Infinity];
  // Sound and subtitles only come from videos.
  const takesPhotos = mode === 'video' || mode === 'thumbnail-only';
  return items.filter(
    ({ kind, position }) =>
      (takesPhotos || kind === 'video') && position >= first && position <= last,
  );
}

/** Divide the chosen items of a post into runs of yt-dlp. */
export function postParts(items: PostItem[], chosen: PostItem[]): PostPart[] {
  return (['photo', 'video'] as const).flatMap((kind) => {
    const some = chosen.filter((item) => item.kind === kind);
    if (some.length === 0) return [];
    return {
      kind,
      names: some.map((item) => item.title ?? `${KIND_LABELS[kind]} ${item.position}`),
      positions: some.length < items.length ? some.map((item) => item.position) : undefined,
      isNumbered: items.some((item) => !item.title),
    };
  });
}

export const KIND_LABELS = { photo: 'Photo', video: 'Video' };

/** e.g. "3 photos, 1 video" */
export function countItems(items: { kind: PostPart['kind'] }[]): string {
  return (['photo', 'video'] as const)
    .map((kind) => [items.filter((item) => item.kind === kind).length, kind] as const)
    .filter(([count]) => count > 0)
    .map(([count, kind]) => `${count} ${kind}${count === 1 ? '' : 's'}`)
    .join(', ');
}

/** One run of yt-dlp: for a link, or for the photos or the videos of a post. */
export interface Job {
  url: string;
  part?: PostPart;
}

export function jobsFor(answers: Answers): Job[] {
  return answers.urls.flatMap((url): Job[] => {
    const parts = answers.posts?.[url] ?? [];
    // With nothing to get, yt-dlp still runs, to say what is wrong.
    return parts.length > 0 ? parts.map((part) => ({ url, part })) : [{ url }];
  });
}
