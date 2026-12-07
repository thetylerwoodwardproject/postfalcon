import { sanitizeUrl } from '../url.js';
// Lemmy has no third-party OAuth, app passwords or API keys, only a login that returns a JWT
// (and that login takes the account's 2FA code, so 2FA stays on). We log in once when the account
// is connected and keep just the JWT in access_token; the password and the code are never stored.
// A Lemmy JWT is a row in the instance's login_token table, valid until the user logs out or
// revokes it (on Lemmy 1.0 only if the login sent stay_logged_in, else it lapses after a week),
// so when it stops working the account is flagged for reconnect like any other.
// metadata = { instance, username, community, community_id, auth: 'jwt', api_version }.
// Accounts connected before this (no metadata.auth) still hold the password in access_token and
// are logged in per call until they reconnect. Servers serve /api/v3 (0.19) and/or /api/v4 (1.0),
// so login probes v3 then v4.

const VERSIONS = ['v3', 'v4'];

async function readJson(res) {
  return res.json().catch(() => ({}));
}

// Lemmy answers a refused login or token with 400 and an error code, not 401, so those are
// reported as (401) for lib/reconnect.js.
const AUTH_ERRORS = /incorrect_login|not_logged_in|incorrect_totp|missing_totp|totp|password_incorrect|unauthorized|jwt/i;

function statusFor(res, reason) {
  return res.status === 401 || (res.status === 400 && AUTH_ERRORS.test(reason)) ? 401 : res.status;
}

function lemmyError(message, reason) {
  const err = new Error(message);
  err.lemmyError = reason;
  return err;
}

// Returns { base, jwt, version }. `totp` is the account's current 2FA code, when it has one.
export async function lemmyLogin(instance, username, password, totp) {
  let lastStatus = 0;
  for (const version of VERSIONS) {
    const base = `https://${instance}/api/${version}`;
    const res = await fetch(`${base}/user/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Lemmy 1.0 expires a login after a week unless stay_logged_in is set; older servers ignore it.
      body: JSON.stringify({ username_or_email: username, password, totp_2fa_token: totp || undefined, stay_logged_in: true }),
    });
    lastStatus = res.status;
    if (res.status === 404) continue; // this server doesn't serve that API version
    const data = await readJson(res);
    if (!res.ok || !data.jwt) {
      const reason = data.error || data.message || 'login refused';
      throw lemmyError(`Lemmy login failed (${statusFor(res, reason)}): ${reason}`, reason);
    }
    return { base, jwt: data.jwt, version };
  }
  throw lemmyError(`Lemmy login failed (${lastStatus}): ${instance} does not serve a supported API`, 'unsupported_api');
}

// Looks up "community" or "community@other.instance" on `instance`: its numeric id and its icon.
export async function lemmyCommunityInfo(base, jwt, community) {
  const name = String(community).replace(/^!/, '');
  const res = await fetch(`${base}/community?name=${encodeURIComponent(name)}`, {
    headers: { Authorization: `Bearer ${jwt}` },
  });
  const data = await readJson(res);
  const found = data.community_view?.community;
  if (!res.ok || !found?.id) {
    throw new Error(`Lemmy community lookup failed (${statusFor(res, data.error || '')}): ${data.error || name}`);
  }
  return { id: found.id, icon: found.icon || null };
}

// Just the numeric id.
export async function lemmyResolveCommunity(base, jwt, community) {
  return (await lemmyCommunityInfo(base, jwt, community)).id;
}

// The API base and token to call with: the stored JWT, or (accounts connected before 2FA
// support) a fresh login with the stored password.
async function lemmySession(post) {
  const { instance, username, auth, api_version: version } = post.metadata || {};
  if (auth === 'jwt') {
    return { base: `https://${instance}/api/${VERSIONS.includes(version) ? version : 'v3'}`, jwt: post.access_token };
  }
  return lemmyLogin(instance, username, post.access_token);
}

// Title: the per-post title option, else the first line of the text. Body: the whole text when
// a title was chosen, else whatever follows the first line.
export function lemmyTitleAndBody(post) {
  const options = post.platform_options?.lemmy || {};
  const text = String(post.content || '').trim();
  if (options.title) return { title: options.title.slice(0, 200), body: text };
  const [first, ...rest] = text.split('\n');
  const title = first.trim().slice(0, 200);
  const body = first.trim().length > 200 ? text : rest.join('\n').trim();
  return { title, body };
}

export async function publish(post) {
  const { instance, username, community_id: communityId } = post.metadata || {};
  if (!instance || !username || !communityId) {
    throw new Error('Lemmy account is missing its instance, username or community, reconnect it');
  }
  const options = post.platform_options?.lemmy || {};
  const { title, body } = lemmyTitleAndBody(post);
  if (!title) throw new Error('Lemmy posts need a title');

  const { base, jwt } = await lemmySession(post);

  // The first image goes up as the post's link (Lemmy shows it as the thumbnail), unless the
  // user set an explicit link.
  const image = (post.media || []).find((m) => m.media_type !== 'video');
  const payload = {
    name: title,
    community_id: communityId,
    body: body || undefined,
    url: options.url || image?.url || undefined,
    alt_text: !options.url && image?.alt_text ? image.alt_text : undefined,
    nsfw: options.nsfw ? true : undefined,
  };

  const res = await fetch(`${base}/post`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Lemmy post failed (${statusFor(res, text)}): ${text}`);
  }
  const data = await readJson(res);
  const id = data.post_view?.post?.id;
  return id == null ? null : String(id);
}

// Score (upvotes minus downvotes) as likes, plus the comment count.
export async function fetchMetrics(post) {
  const { instance, username } = post.metadata || {};
  if (!instance || !username || !post.platform_post_id) return null;

  const { base, jwt } = await lemmySession(post);
  const res = await fetch(`${base}/post?id=${encodeURIComponent(post.platform_post_id)}`, {
    headers: { Authorization: `Bearer ${jwt}` },
  });
  if (!res.ok) {
    throw new Error(`Lemmy post lookup failed (${statusFor(res, await res.text().catch(() => ''))})`);
  }
  const data = await readJson(res);
  const counts = data.post_view?.counts || data.post_view?.post || {};
  return {
    views: null,
    likes: counts.score ?? null,
    comments: counts.comments ?? null,
    shares: null,
  };
}

// The account's current picture (the daily avatar resync, lib/avatars.js): a URL, or null when the
// platform has none. `account` is a social_accounts row.
export async function fetchAvatar(account) {
  const { base, jwt } = await lemmySession(account);
  const res = await fetch(`${base}/site`, { headers: { Authorization: `Bearer ${jwt}` } });
  const data = await readJson(res);
  if (!res.ok) throw new Error(`Lemmy site lookup failed (${res.status})`);
  const own = sanitizeUrl(data.my_user?.local_user_view?.person?.avatar);
  if (own || !account.metadata?.community) return own;
  return sanitizeUrl((await lemmyCommunityInfo(base, jwt, account.metadata.community)).icon);
}
