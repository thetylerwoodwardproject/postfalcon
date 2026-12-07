import path from 'node:path';
import { readMediaFile } from './shared.js';
import { sanitizeUrl } from '../url.js';

// Pixelfed speaks the Mastodon client API, so this follows lib/platforms/mastodon.js. The
// differences: it is image-first (a status with no media is refused), and its media endpoint
// is older on some versions, so a 404 on /api/v2/media falls back to /api/v1/media.
const MAX_MEDIA = 10;

async function postMedia(url, token, buffer, media) {
  const form = new FormData();
  form.append('file', new Blob([buffer]), path.basename(media.url));
  if (media.alt_text) {
    form.append('description', media.alt_text);
  }
  return fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
}

async function uploadPixelfedMedia(instance, token, media) {
  const buffer = await readMediaFile(media);
  let res = await postMedia(`https://${instance}/api/v2/media`, token, buffer, media);
  if (res.status === 404) {
    res = await postMedia(`https://${instance}/api/v1/media`, token, buffer, media);
  }
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Pixelfed media upload failed (${res.status}): ${body}`);
  }
  const data = await res.json();
  return data.id;
}

export async function publish(post) {
  const instance = post.metadata?.instance;
  if (!instance) {
    throw new Error('Pixelfed account is missing its instance metadata');
  }
  const images = (post.media || []).filter((m) => m.media_type !== 'video');
  if (images.length === 0) {
    throw new Error('Pixelfed posts need at least one image');
  }

  const mediaIds = [];
  for (const media of images.slice(0, MAX_MEDIA)) {
    mediaIds.push(await uploadPixelfedMedia(instance, post.access_token, media));
  }

  const res = await fetch(`https://${instance}/api/v1/statuses`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${post.access_token}`,
    },
    body: JSON.stringify({ status: post.content, media_ids: mediaIds, visibility: 'public' }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Pixelfed post failed (${res.status}): ${body}`);
  }
  const data = await res.json();
  return data.id;
}

// Likes, replies and shares only; Pixelfed reports no view counts.
export async function fetchMetrics(post) {
  const instance = post.metadata?.instance;
  if (!instance || !post.platform_post_id) return null;

  const res = await fetch(`https://${instance}/api/v1/statuses/${post.platform_post_id}`, {
    headers: { Authorization: `Bearer ${post.access_token}` },
  });
  if (!res.ok) {
    throw new Error(`Pixelfed status lookup failed (${res.status})`);
  }
  const data = await res.json();
  return {
    views: null,
    likes: data.favourites_count ?? null,
    comments: data.replies_count ?? null,
    shares: data.reblogs_count ?? null,
  };
}

// The account's current picture (the daily avatar resync, lib/avatars.js): a URL, or null when the
// platform has none. `account` is a social_accounts row.
export async function fetchAvatar(account) {
  const instance = account.metadata?.instance;
  if (!instance) return null;
  const res = await fetch(`https://${instance}/api/v1/accounts/verify_credentials`, { headers: { Authorization: `Bearer ${account.access_token}` } });
  if (!res.ok) throw new Error(`Pixelfed account lookup failed (${res.status})`);
  return sanitizeUrl((await res.json()).avatar);
}
