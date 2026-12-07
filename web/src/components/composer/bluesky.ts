// Bluesky's video rules (one video per post, no images alongside it, 100 MB, 3 minutes), checked
// in the composer so the post doesn't fail later in the scheduler (lib/platforms/bluesky.js).
export const BLUESKY_MAX_VIDEO_BYTES = 100 * 1024 * 1024;
export const BLUESKY_MAX_VIDEO_SECONDS = 180;

export type BlueskyMedia = { video: boolean; bytes: number | null; seconds: number | null };

/** Why a post with this media can't go to a Bluesky channel, or null when it can. */
export function blueskyPublishProblem(media: BlueskyMedia[], shown: boolean): string | null {
  if (!shown) return null;
  const videos = media.filter((m) => m.video);
  if (videos.length === 0) return null;
  if (videos.length > 1) return 'Bluesky allows one video per post.';
  if (media.length > 1) return "Bluesky can't mix a video with images.";
  const [v] = videos;
  if (v.bytes !== null && v.bytes > BLUESKY_MAX_VIDEO_BYTES) return 'Bluesky videos can be up to 100 MB.';
  if (v.seconds !== null && v.seconds > BLUESKY_MAX_VIDEO_SECONDS) return 'Bluesky videos can be up to 3 minutes.';
  return null;
}
