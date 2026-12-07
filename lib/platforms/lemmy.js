// Lemmy has no third-party OAuth, app passwords or API keys, only a login that returns a JWT.
// So the connected account keeps the bot account's password in access_token (like Bluesky's
// app password) and every call logs in fresh. metadata = { instance, username, community,
// community_id }. Servers serve /api/v3 (0.19) and/or /api/v4 (1.0), so we probe v3 then v4.

const VERSIONS = ['v3', 'v4'];

async function readJson(res) {
  return res.json().catch(() => ({}));
}

// Returns { base, jwt }. Throws errors carrying "(401)" when the credentials are refused, so
// lib/reconnect.js flags the account.
export async function lemmyLogin(instance, username, password) {
  let lastStatus = 0;
  for (const version of VERSIONS) {
    const base = `https://${instance}/api/${version}`;
    const res = await fetch(`${base}/user/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username_or_email: username, password }),
    });
    lastStatus = res.status;
    if (res.status === 404) continue; // this server doesn't serve that API version
    const data = await readJson(res);
    if (!res.ok || !data.jwt) {
      const reason = data.error || data.message || 'login refused';
      throw new Error(`Lemmy login failed (${res.status === 400 ? 401 : res.status}): ${reason}`);
    }
    return { base, jwt: data.jwt };
  }
  throw new Error(`Lemmy login failed (${lastStatus}): ${instance} does not serve a supported API`);
}

// Resolves "community" or "community@other.instance" to its numeric id on `instance`.
export async function lemmyResolveCommunity(base, jwt, community) {
  const name = String(community).replace(/^!/, '');
  const res = await fetch(`${base}/community?name=${encodeURIComponent(name)}`, {
    headers: { Authorization: `Bearer ${jwt}` },
  });
  const data = await readJson(res);
  const id = data.community_view?.community?.id;
  if (!res.ok || !id) {
    throw new Error(`Lemmy community lookup failed (${res.status}): ${data.error || name}`);
  }
  return id;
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

  const { base, jwt } = await lemmyLogin(instance, username, post.access_token);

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
    throw new Error(`Lemmy post failed (${res.status}): ${text}`);
  }
  const data = await readJson(res);
  const id = data.post_view?.post?.id;
  return id == null ? null : String(id);
}

// Score (upvotes minus downvotes) as likes, plus the comment count.
export async function fetchMetrics(post) {
  const { instance, username } = post.metadata || {};
  if (!instance || !username || !post.platform_post_id) return null;

  const { base, jwt } = await lemmyLogin(instance, username, post.access_token);
  const res = await fetch(`${base}/post?id=${encodeURIComponent(post.platform_post_id)}`, {
    headers: { Authorization: `Bearer ${jwt}` },
  });
  if (!res.ok) {
    throw new Error(`Lemmy post lookup failed (${res.status})`);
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
