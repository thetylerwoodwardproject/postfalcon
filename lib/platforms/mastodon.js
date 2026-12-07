import path from 'node:path';
import { readMediaFile } from './shared.js';
import { sanitizeUrl } from '../url.js';

async function uploadMastodonMedia(instance, token, media) {
  const buffer = await readMediaFile(media);
  const form = new FormData();
  form.append('file', new Blob([buffer]), path.basename(media.url));
  if (media.alt_text) {
    form.append('description', media.alt_text);
  }
  const res = await fetch(`https://${instance}/api/v2/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Mastodon media upload failed (${res.status}): ${body}`);
  }
  const data = await res.json();
  // /api/v2/media answers 202 while the server is still processing the file (video, large or
  // odd images), and a status can't attach it until that's done: wait for it to finish.
  if (res.status === 202) await waitForMedia(instance, token, data.id);
  return data.id;
}

const MEDIA_POLL_MS = process.env.NODE_ENV === 'test' ? 5 : 2000;
const MEDIA_POLL_MAX_MS = 3 * 60 * 1000;

async function waitForMedia(instance, token, id) {
  const deadline = Date.now() + MEDIA_POLL_MAX_MS;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, MEDIA_POLL_MS));
    const res = await fetch(`https://${instance}/api/v1/media/${id}`, { headers: { Authorization: `Bearer ${token}` } });
    // 200 = ready, 206 = still processing.
    if (res.status === 200) return;
    if (res.status !== 206) {
      throw new Error(`Mastodon media processing check failed (${res.status}): ${await res.text()}`);
    }
    if (Date.now() > deadline) throw new Error('Timed out waiting for Mastodon to process the media.');
  }
}

const NOT_READY = /not finished processing/i;

export async function publish(post) {
  const instance = post.metadata?.instance;
  if (!instance) {
    throw new Error('Mastodon account is missing its instance metadata');
  }

  const mediaIds = [];
  for (const media of (post.media || []).slice(0, 4)) {
    mediaIds.push(await uploadMastodonMedia(instance, post.access_token, media));
  }

  // Some servers still say "not finished processing" for a moment after the media check passes,
  // so a few retries before giving up.
  let res;
  let body = '';
  for (let attempt = 0; attempt < 6; attempt++) {
    res = await fetch(`https://${instance}/api/v1/statuses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${post.access_token}`,
      },
      body: JSON.stringify({ status: post.content, media_ids: mediaIds.length ? mediaIds : undefined }),
    });
    if (res.ok) break;
    body = await res.text();
    if (!(res.status === 422 && mediaIds.length && NOT_READY.test(body))) break;
    await new Promise((resolve) => setTimeout(resolve, MEDIA_POLL_MS * (attempt + 1)));
  }
  if (!res.ok) {
    throw new Error(`Mastodon post failed (${res.status}): ${body}`);
  }
  const data = await res.json();
  return data.id;
}

// Mastodon has no "views" concept for a status — likes/replies/boosts only.
export async function fetchMetrics(post) {
  const instance = post.metadata?.instance;
  if (!instance || !post.platform_post_id) return null;

  const res = await fetch(`https://${instance}/api/v1/statuses/${post.platform_post_id}`, {
    headers: { Authorization: `Bearer ${post.access_token}` },
  });
  if (!res.ok) {
    throw new Error(`Mastodon status lookup failed (${res.status})`);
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
  if (!res.ok) throw new Error(`Mastodon account lookup failed (${res.status})`);
  return sanitizeUrl((await res.json()).avatar);
}
