import path from 'node:path';
import { readMediaFile } from './shared.js';
import { linkPreview, linkPreviewImage } from '../linkPreview.js';
import { logger } from '../logger.js';
import { sanitizeUrl } from '../url.js';

const PDS = 'https://bsky.social';
const MAX_IMAGES = 4;

// Video goes through Bluesky's separate video service: a short-lived service token from the
// user's own PDS, an upload there, then a poll while it transcodes. Limits are Bluesky's
// (one video per post, 100MB, 3 minutes), re-checked here so the error is plain.
const VIDEO_SERVICE = 'https://video.bsky.app';
export const BLUESKY_VIDEO_MAX_BYTES = 100 * 1024 * 1024;
const VIDEO_POLL_MS = process.env.NODE_ENV === 'test' ? 5 : 2000;
const VIDEO_POLL_MAX_MS = 3 * 60 * 1000;

const IMAGE_MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function imageMimeType(url) {
  const ext = url.slice(url.lastIndexOf('.')).toLowerCase();
  return IMAGE_MIME_BY_EXT[ext] || 'image/jpeg';
}

// Bluesky has no third-party OAuth yet — the durable credential is an "app password" the
// user generates in their own settings. Access tokens (accessJwt) are short-lived (~2h), so
// rather than persist and refresh a session, we just log in fresh for every publish;
// scheduled posts go out at most a few times an hour per account, so the extra round trip is
// cheap and this sidesteps token-expiry bookkeeping entirely. `identifier` accepts a handle,
// email, or DID — we pass the DID stored at connect time.
async function createSession(did, appPassword) {
  const res = await fetch(`${PDS}/xrpc/com.atproto.server.createSession`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: did, password: appPassword }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.accessJwt) {
    throw new Error(`Bluesky login failed (${res.status}): ${data.message || 'check the stored app password'}`);
  }
  return data;
}

async function uploadBlob(accessJwt, buffer, type) {
  const res = await fetch(`${PDS}/xrpc/com.atproto.repo.uploadBlob`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessJwt}`, 'Content-Type': type },
    body: buffer,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.blob) {
    throw new Error(`Bluesky media upload failed (${res.status}): ${data.message || 'unknown error'}`);
  }
  return data.blob;
}

function pdsHost(session) {
  const endpoint = session.didDoc?.service?.find((x) => x.id === '#atproto_pds')?.serviceEndpoint ?? session.didDoc?.service?.[0]?.serviceEndpoint;
  try {
    return new URL(endpoint || PDS).host;
  } catch {
    return new URL(PDS).host;
  }
}

async function uploadVideoBlob(session, media) {
  const buffer = await readMediaFile(media);
  if (buffer.length > BLUESKY_VIDEO_MAX_BYTES) {
    throw new Error('Bluesky videos can be up to 100 MB. Use a smaller file.');
  }
  const auth = new URL(`${PDS}/xrpc/com.atproto.server.getServiceAuth`);
  auth.searchParams.set('aud', `did:web:${pdsHost(session)}`);
  auth.searchParams.set('lxm', 'com.atproto.repo.uploadBlob');
  auth.searchParams.set('exp', String(Math.floor(Date.now() / 1000) + 30 * 60));
  const authRes = await fetch(auth, { headers: { Authorization: `Bearer ${session.accessJwt}` } });
  const authData = await authRes.json().catch(() => ({}));
  if (!authRes.ok || !authData.token) {
    throw new Error(`Bluesky video authorization failed (${authRes.status}): ${authData.message || 'unknown error'}`);
  }
  const serviceHeaders = { Authorization: `Bearer ${authData.token}` };

  const up = new URL(`${VIDEO_SERVICE}/xrpc/app.bsky.video.uploadVideo`);
  up.searchParams.set('did', session.did);
  up.searchParams.set('name', `${path.basename(media.url).replace(/[^\w.-]/g, '_') || 'video'}`);
  const upRes = await fetch(up, { method: 'POST', headers: { ...serviceHeaders, 'Content-Type': 'video/mp4' }, body: buffer });
  const upData = await upRes.json().catch(() => ({}));
  // A video Bluesky already has answers 409 "already_exists" with the job it made before.
  const job = upData.jobStatus ?? (upData.jobId || upData.blob ? upData : null);
  if (!job || (!upRes.ok && upData.error !== 'already_exists')) {
    throw new Error(`Bluesky video upload failed (${upRes.status}): ${upData.message || upData.error || 'unknown error'}`);
  }

  let status = job;
  const deadline = Date.now() + VIDEO_POLL_MAX_MS;
  for (;;) {
    if (status.state === 'JOB_STATE_COMPLETED' && status.blob) return status.blob;
    if (status.state === 'JOB_STATE_FAILED') {
      throw new Error(`Bluesky couldn't process the video: ${status.error || status.message || 'unknown reason'}`);
    }
    if (Date.now() > deadline) throw new Error('Timed out waiting for Bluesky to process the video.');
    await new Promise((resolve) => setTimeout(resolve, VIDEO_POLL_MS));
    const poll = new URL(`${VIDEO_SERVICE}/xrpc/app.bsky.video.getJobStatus`);
    poll.searchParams.set('jobId', status.jobId ?? job.jobId);
    const pollRes = await fetch(poll);
    const pollData = await pollRes.json().catch(() => ({}));
    if (!pollRes.ok || !pollData.jobStatus) {
      throw new Error(`Bluesky video status check failed (${pollRes.status}): ${pollData.message || 'unknown error'}`);
    }
    status = pollData.jobStatus;
  }
}

async function uploadImageBlob(accessJwt, media) {
  return uploadBlob(accessJwt, await readMediaFile(media), imageMimeType(media.url));
}

// A card's thumbnail has to fit Bluesky's blob limit (about 1MB) in a type it accepts, so
// anything bigger or odder is redrawn as a JPEG no wider than 1200px.
const THUMB_MAX_BYTES = 950 * 1000;
const THUMB_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
let sharpPromise;

async function cardThumb(image) {
  if (image.buffer.length <= THUMB_MAX_BYTES && THUMB_TYPES.has(image.type)) return image;
  sharpPromise ??= import('sharp').then((m) => m.default);
  const sharp = await sharpPromise;
  for (const quality of [80, 60]) {
    const buffer = await sharp(image.buffer, { animated: false })
      .rotate()
      .resize({ width: 1200, withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality })
      .toBuffer();
    if (buffer.length <= THUMB_MAX_BYTES) return { buffer, type: 'image/jpeg' };
  }
  return null;
}

/**
 * Bluesky doesn't unfurl links itself: the posting app builds the card (an
 * app.bsky.embed.external) from the page's meta tags, the way the official app does. A card
 * that can't be built never stops the post; it just goes out without one.
 */
async function linkCardEmbed(accessJwt, uri, log) {
  try {
    const preview = await linkPreview(uri);
    if (!preview) return null;
    const external = { uri, title: preview.title ?? '', description: preview.description ?? '' };
    if (preview.image) {
      const image = await linkPreviewImage(preview.image);
      const thumb = image && (await cardThumb(image).catch(() => null));
      if (thumb) external.thumb = await uploadBlob(accessJwt, thumb.buffer, thumb.type);
    }
    return { $type: 'app.bsky.embed.external', external };
  } catch (err) {
    log.warn({ err, uri }, 'Bluesky link card skipped');
    return null;
  }
}

// Bluesky doesn't linkify text server-side: a link or hashtag is only clickable if the post
// carries a "facet" marking it, by UTF-8 byte offsets into the text. This is a cut-down
// version of the official client's detectFacets — full http(s) URLs, bare domains on a short
// list of common TLDs (so "Node.js" or "v1.0" stay plain text), and #hashtags. @mentions
// aren't linked: that needs a handle -> DID lookup per mention.
const BARE_DOMAIN_TLDS = new Set(['com', 'co', 'org', 'net', 'io', 'dev', 'app', 'social', 'ai', 'me', 'xyz', 'sh', 'au', 'uk', 'de', 'eu']);
const TRAILING_PUNCTUATION = /[.,;:!?'")\]]+$/;

function byteOffset(text, index) {
  return Buffer.byteLength(text.slice(0, index), 'utf8');
}

export function detectFacets(text) {
  const facets = [];
  const add = (start, end, feature) =>
    facets.push({ index: { byteStart: byteOffset(text, start), byteEnd: byteOffset(text, end) }, features: [feature] });

  for (const match of text.matchAll(/(^|[\s(])((https?:\/\/)?[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)+(:\d{1,5})?(\/\S*)?)/gi)) {
    const raw = match[2].replace(TRAILING_PUNCTUATION, '');
    const hasScheme = Boolean(match[3]);
    const host = raw.replace(/^https?:\/\//i, '').split('/')[0].replace(/:\d+$/, '');
    if (!hasScheme && !BARE_DOMAIN_TLDS.has(host.split('.').pop().toLowerCase())) continue;
    const start = match.index + match[1].length;
    add(start, start + raw.length, {
      $type: 'app.bsky.richtext.facet#link',
      uri: hasScheme ? raw : `https://${raw}`,
    });
  }

  // A tag needs at least one non-digit (so "#1" isn't one); trailing punctuation isn't part of it.
  for (const match of text.matchAll(/(^|\s)#([^\s#]+)/gu)) {
    const tag = match[2].replace(/\p{P}+$/u, '');
    if (!tag || /^\d+$/.test(tag) || tag.length > 64) continue;
    const start = match.index + match[1].length;
    add(start, start + 1 + tag.length, { $type: 'app.bsky.richtext.facet#tag', tag });
  }

  return facets.sort((a, b) => a.index.byteStart - b.index.byteStart);
}

export async function publish(post) {
  const media = post.media || [];
  const videos = media.filter((m) => m.media_type === 'video');
  if (videos.length > 1) throw new Error('Bluesky allows one video per post. Remove the extra videos.');
  if (videos.length === 1 && media.length > 1) throw new Error("Bluesky can't mix a video with images in one post.");

  const session = await createSession(post.external_account_id, post.access_token);
  const { accessJwt, did } = session;

  let embed;
  if (videos.length === 1) {
    const blob = await uploadVideoBlob(session, videos[0]);
    embed = { $type: 'app.bsky.embed.video', video: blob, ...(videos[0].alt_text ? { alt: videos[0].alt_text } : {}) };
  } else if (media.length > 0) {
    const images = [];
    for (const item of media.slice(0, MAX_IMAGES)) {
      const blob = await uploadImageBlob(accessJwt, item);
      images.push({ image: blob, alt: item.alt_text || '' });
    }
    embed = { $type: 'app.bsky.embed.images', images };
  }

  const facets = detectFacets(post.content);
  if (!embed) {
    const link = facets.find((f) => f.features[0].$type === 'app.bsky.richtext.facet#link');
    if (link) embed = (await linkCardEmbed(accessJwt, link.features[0].uri, logger)) ?? undefined;
  }
  const record = {
    $type: 'app.bsky.feed.post',
    text: post.content,
    createdAt: new Date().toISOString(),
    ...(facets.length ? { facets } : {}),
    ...(embed ? { embed } : {}),
  };

  const res = await fetch(`${PDS}/xrpc/com.atproto.repo.createRecord`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessJwt}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: did, collection: 'app.bsky.feed.post', record }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.uri) {
    throw new Error(`Bluesky post failed (${res.status}): ${data.message || 'unknown error'}`);
  }
  return data.uri;
}

// Bluesky's public AppView serves post engagement counts unauthenticated — no need to spend
// an app-password login just to read stats. `platform_post_id` is the at:// URI returned by
// createRecord above. No "views" concept, same as most AT Proto apps.
const PUBLIC_APPVIEW = 'https://public.api.bsky.app';

export async function fetchMetrics(post) {
  if (!post.platform_post_id) return null;

  const url = new URL(`${PUBLIC_APPVIEW}/xrpc/app.bsky.feed.getPosts`);
  url.searchParams.set('uris', post.platform_post_id);
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Bluesky post lookup failed (${res.status})`);
  }
  const data = await res.json();
  const found = data.posts?.[0];
  if (!found) return null;
  return {
    views: null,
    likes: found.likeCount ?? null,
    comments: found.replyCount ?? null,
    shares: found.repostCount ?? null,
  };
}

// The account's current picture (the daily avatar resync, lib/avatars.js): a URL, or null when the
// platform has none. `account` is a social_accounts row.
export async function fetchAvatar(account) {
  const url = new URL(`${PUBLIC_APPVIEW}/xrpc/app.bsky.actor.getProfile`);
  url.searchParams.set('actor', account.external_account_id);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Bluesky profile lookup failed (${res.status})`);
  return sanitizeUrl((await res.json()).avatar);
}
