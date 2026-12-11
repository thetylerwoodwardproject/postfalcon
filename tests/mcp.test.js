import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import app from '../app.js';
import { pool } from '../db/pool.js';
import { pool } from '../db/pool.js';
import { hashToken } from '../lib/tokens.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_SERVER_PATH = path.join(__dirname, '../mcp/server.js');

// mcp/server.js talks to POSTFALCON_BASE_URL over real HTTP, so it needs a real listening
// server — supertest's in-memory request(app) isn't reachable from the spawned subprocess.
let httpServer;
let baseUrl;

beforeAll(async () => {
  httpServer = app.listen(0);
  await new Promise((resolve) => httpServer.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
}, 20000);

afterAll(async () => {
  await new Promise((resolve) => httpServer.close(resolve));
});

async function createUserWithToken(email) {
  const agent = request.agent(app);
  await agent.post('/api/users').send({ email, password: 'password123' });
  await agent.post('/api/auth/login').send({ email, password: 'password123' });
  const tokenRes = await agent.post('/api/auth/api-token');
  return { agent, token: tokenRes.body.token };
}

// Spawns the actual mcp/server.js script as a subprocess talking over real stdio, exactly
// like a real MCP client (Claude Desktop, an agent, etc.) would run it — not an in-memory
// stub of it. A pass here means the shipped script genuinely works end to end.
async function connectMcpClient(token) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MCP_SERVER_PATH],
    env: { POSTFALCON_BASE_URL: baseUrl, POSTFALCON_API_TOKEN: token },
  });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

const ALL_TOOLS = [
  'add_post_media',
  'create_post',
  'delete_post',
  'duplicate_post',
  'get_analytics_summary',
  'list_accounts',
  'follow_feed',
  'list_feed_items',
  'list_feed_rules',
  'list_feeds',
  'list_media_library',
  'list_posts',
  'refresh_feed',
  'save_feed_rule',
  'remove_post_media',
  'update_post',
].sort();

function toolJson(result) {
  return JSON.parse(result.content[0].text);
}

describe('mcp server', () => {
  it('exposes the expected tools', async () => {
    const { token } = await createUserWithToken('mcp-tools@example.com');
    const client = await connectMcpClient(token);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(
        ALL_TOOLS
      );
    } finally {
      await client.close();
    }
  }, 20000);

  it('surfaces a garbage bearer token as an MCP tool error', async () => {
    const badToken = await connectMcpClient('pf_not_a_real_token');
    try {
      const result = await badToken.callTool({ name: 'list_accounts', arguments: {} });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/401/);
    } finally {
      await badToken.close();
    }
  }, 20000);

  it('drives the full post lifecycle through real HTTP calls to the API', async () => {
    const { agent, token } = await createUserWithToken('mcp-lifecycle@example.com');
    const account = await agent.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@mcp' });

    const client = await connectMcpClient(token);
    try {
      // Account ids come back from the REST API as JSON strings (Postgres BIGINT columns
      // are serialized as strings by `pg` to avoid precision loss) — passing that string
      // straight through, exactly as an agent reading list_accounts output would, is the
      // regression test for the z.coerce.number() fix on social_account_id/post_id.
      const accountIdAsSeenByAgent = String(account.body.id);

      const accounts = toolJson(await client.callTool({ name: 'list_accounts', arguments: {} }));
      expect(accounts).toHaveLength(1);
      expect(accounts[0].id).toBe(accountIdAsSeenByAgent);

      const created = await client.callTool({
        name: 'create_post',
        arguments: { social_account_id: accountIdAsSeenByAgent, content: 'hello from mcp' },
      });
      const post = toolJson(created);
      expect(post.content).toBe('hello from mcp');
      expect(post.status).toBe('draft');

      const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const updated = toolJson(
        await client.callTool({
          name: 'update_post',
          arguments: { post_id: String(post.id), status: 'scheduled', scheduled_for: future },
        })
      );
      expect(updated.status).toBe('scheduled');

      const scheduledList = toolJson(
        await client.callTool({ name: 'list_posts', arguments: { status: 'scheduled' } })
      );
      expect(scheduledList).toHaveLength(1);
      expect(scheduledList[0].id).toBe(post.id);

      const copy = toolJson(await client.callTool({ name: 'duplicate_post', arguments: { post_id: String(post.id) } }));
      expect(copy.id).not.toBe(post.id);
      expect(copy.status).toBe('draft');
      expect(copy.content).toBe('hello from mcp');
      expect(copy.scheduled_for).toBeNull();
      const withCopy = toolJson(await client.callTool({ name: 'list_posts', arguments: {} }));
      expect(withCopy).toHaveLength(2);

      await client.callTool({ name: 'delete_post', arguments: { post_id: String(post.id) } });
      await client.callTool({ name: 'delete_post', arguments: { post_id: String(copy.id) } });

      const afterDelete = toolJson(await client.callTool({ name: 'list_posts', arguments: {} }));
      expect(afterDelete).toHaveLength(0);
    } finally {
      await client.close();
    }
  }, 20000);

  it('reuses library media and duplicates a post onto another channel', async () => {
    const { agent, token } = await createUserWithToken('mcp-library@example.com');
    const a = await agent.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@a' });
    const b = await agent.post('/api/v1/social-accounts').send({ platform: 'mastodon', display_name: '@b' });
    const up = await agent
      .post('/api/v1/media-library')
      .attach('media', Buffer.from('img'), 'pic.jpg', { contentType: 'image/jpeg' });
    const client = await connectMcpClient(token);
    try {
      const library = toolJson(await client.callTool({ name: 'list_media_library', arguments: { type: 'image' } }));
      expect(library.items.map((i) => i.name)).toEqual(['pic.jpg']);

      const post = toolJson(
        await client.callTool({
          name: 'create_post',
          arguments: { social_account_id: String(a.body.id), content: 'with library media', media: [{ library_id: up.body.items[0].id, alt_text: 'a pic' }] },
        })
      );
      expect(post.media).toHaveLength(1);
      expect(post.media[0].alt_text).toBe('a pic');

      const copies = toolJson(
        await client.callTool({ name: 'duplicate_post', arguments: { post_id: String(post.id), social_account_ids: [String(b.body.id)] } })
      );
      expect(copies.social_account_id).toBe(String(b.body.id));
      expect(copies.media).toHaveLength(1);
    } finally {
      await client.close();
    }
  }, 20000);

  it('queues a post into an account posting schedule', async () => {
    const { agent, token } = await createUserWithToken('mcp-queue@example.com');
    const account = await agent.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@mcp' });
    await agent
      .patch(`/api/v1/social-accounts/${account.body.id}/schedule`)
      .send({ posting_schedule: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, time: '09:00' })) });

    const client = await connectMcpClient(token);
    try {
      const accounts = toolJson(await client.callTool({ name: 'list_accounts', arguments: {} }));
      expect(accounts[0].posting_schedule).toHaveLength(7);

      const queued = toolJson(
        await client.callTool({
          name: 'create_post',
          arguments: { social_account_id: String(account.body.id), content: 'queued from mcp', queue: true },
        })
      );
      expect(queued.status).toBe('scheduled');
      expect(new Date(queued.scheduled_for).getUTCHours()).toBe(9);

      // An account without a schedule can't be queued.
      const bare = await agent.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@bare' });
      const refused = await client.callTool({
        name: 'create_post',
        arguments: { social_account_id: String(bare.body.id), content: 'no schedule', queue: true },
      });
      expect(refused.isError).toBe(true);
      expect(refused.content[0].text).toMatch(/posting schedule/);
    } finally {
      await client.close();
    }
  }, 20000);

  it('attaches media from a local file and base64 data, then adds and removes media', async () => {
    const { agent, token } = await createUserWithToken('mcp-media@example.com');
    const account = await agent.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@mcp' });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-mcp-'));
    const filePath = path.join(dir, 'photo.png');
    fs.writeFileSync(filePath, 'local-png-bytes');

    const client = await connectMcpClient(token);
    try {
      const post = toolJson(
        await client.callTool({
          name: 'create_post',
          arguments: {
            social_account_id: String(account.body.id),
            content: 'with pictures',
            media: [
              { file_path: filePath, alt_text: 'from disk' },
              { data: Buffer.from('inline-bytes').toString('base64'), mime_type: 'image/jpeg' },
            ],
          },
        })
      );
      expect(post.media.map((m) => m.alt_text)).toEqual(['from disk', null]);
      expect(post.media[0].url).toMatch(/\.png$/);

      const added = toolJson(
        await client.callTool({
          name: 'add_post_media',
          arguments: {
            post_id: String(post.id),
            media: [{ data: Buffer.from('video').toString('base64'), mime_type: 'video/mp4', alt_text: 'clip' }],
          },
        })
      );
      expect(added.media.map((m) => m.media_type)).toEqual(['image', 'image', 'video']);

      await client.callTool({
        name: 'remove_post_media',
        arguments: { post_id: String(post.id), media_id: String(added.media[0].id) },
      });
      const [after] = toolJson(await client.callTool({ name: 'list_posts', arguments: {} }));
      expect(after.media.map((m) => m.alt_text)).toEqual([null, 'clip']);

      const bad = await client.callTool({
        name: 'add_post_media',
        arguments: { post_id: String(post.id), media: [{ data: 'aGk=' }] },
      });
      expect(bad.isError).toBe(true);
    } finally {
      await client.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it('passes TikTok and YouTube privacy settings through create_post and update_post', async () => {
    const { token } = await createUserWithToken('mcp-platform-options@example.com');
    const { rows } = await pool.query(
      `INSERT INTO social_accounts (user_id, platform, display_name, external_account_id, access_token)
       SELECT id, p.platform, p.name, p.ext, 'tok'
       FROM users, (VALUES ('tiktok', '@tk', 'open-tk'), ('youtube', 'Channel', 'yt-chan')) AS p(platform, name, ext)
       WHERE email = 'mcp-platform-options@example.com'
       RETURNING id, platform`
    );
    const tiktokId = rows.find((r) => r.platform === 'tiktok').id;
    const youtubeId = rows.find((r) => r.platform === 'youtube').id;

    const client = await connectMcpClient(token);
    try {
      const tk = toolJson(
        await client.callTool({
          name: 'create_post',
          arguments: {
            social_account_id: String(tiktokId),
            content: 'for everyone',
            tiktok_options: { privacy_level: 'PUBLIC_TO_EVERYONE', allow_comment: true },
          },
        })
      );
      expect(tk.platform_options.tiktok).toEqual({
        privacy_level: 'PUBLIC_TO_EVERYONE',
        allow_comment: true,
        allow_duet: false,
        allow_stitch: false,
        brand_organic: false,
        brand_content: false,
      });

      // With media the tool sends multipart, where the settings travel as a JSON string.
      const yt = toolJson(
        await client.callTool({
          name: 'create_post',
          arguments: {
            social_account_id: String(youtubeId),
            content: 'a video',
            media: [{ data: Buffer.from('video').toString('base64'), mime_type: 'video/mp4' }],
            youtube_options: { privacy_status: 'public', title: 'My video' },
          },
        })
      );
      expect(yt.platform_options.youtube).toEqual({ privacy_status: 'public', title: 'My video', made_for_kids: false });

      const updated = toolJson(
        await client.callTool({
          name: 'update_post',
          arguments: { post_id: String(tk.id), tiktok_options: { privacy_level: 'FOLLOWER_OF_CREATOR' } },
        })
      );
      expect(updated.platform_options.tiktok.privacy_level).toBe('FOLLOWER_OF_CREATOR');

      const bad = await client.callTool({
        name: 'create_post',
        arguments: {
          social_account_id: String(tiktokId),
          content: 'nope',
          tiktok_options: { privacy_level: 'SELF_ONLY', brand_content: true },
        },
      });
      expect(bad.isError).toBe(true);
    } finally {
      await client.close();
    }
  }, 20000);

  it('get_analytics_summary wraps the real analytics endpoint', async () => {
    const { token } = await createUserWithToken('mcp-analytics@example.com');
    const client = await connectMcpClient(token);
    try {
      const summary = toolJson(await client.callTool({ name: 'get_analytics_summary', arguments: {} }));
      expect(summary.days).toHaveLength(7);
      expect(summary.totals).toEqual({ views: 0, likes: 0, comments: 0, shares: 0 });
      expect(summary.topPost).toBeNull();
    } finally {
      await client.close();
    }
  }, 20000);

  it('polls the followed feeds with an after_id cursor and links a post to the article it shares', async () => {
    const { agent, token } = await createUserWithToken('mcp-feeds@example.com');
    const feed = (
      await pool.query(`INSERT INTO feeds (url, title, tags) VALUES ('https://blog.example/feed', 'The Blog', '{news}') RETURNING id`)
    ).rows[0];
    const addItem = async (n, extra = '') =>
      (
        await pool.query(
          `INSERT INTO feed_items (feed_id, guid, url, title, summary, categories, published_at)
           VALUES ($1, $2, $3, $4, 'A short summary.', $5, now() - ($6 || ' hours')::interval) RETURNING id`,
          [feed.id, `g${n}`, `https://blog.example/${n}`, `Story ${n}`, extra ? [extra] : [], String(10 - n)]
        )
      ).rows[0].id;
    for (const n of [1, 2, 3]) await addItem(n, n === 2 ? 'Gear' : '');

    const client = await connectMcpClient(token);
    try {
      const feeds = toolJson(await client.callTool({ name: 'list_feeds', arguments: {} }));
      expect(feeds).toHaveLength(1);
      expect(feeds[0]).toMatchObject({ display_name: 'The Blog', item_count: 3, tags: ['news'] });

      // Newest first without a cursor.
      const newest = toolJson(await client.callTool({ name: 'list_feed_items', arguments: { limit: 2 } }));
      expect(newest.items.map((i) => i.title)).toEqual(['Story 3', 'Story 2']);

      // Polling: oldest first from a cursor, and the cursor moves forward.
      const first = toolJson(await client.callTool({ name: 'list_feed_items', arguments: { after_id: 0, limit: 2 } }));
      expect(first.items.map((i) => i.title)).toEqual(['Story 1', 'Story 2']);
      expect(first.has_more).toBe(true);
      const second = toolJson(await client.callTool({ name: 'list_feed_items', arguments: { after_id: first.last_id } }));
      expect(second.items.map((i) => i.title)).toEqual(['Story 3']);
      const none = toolJson(await client.callTool({ name: 'list_feed_items', arguments: { after_id: second.last_id } }));
      expect(none).toMatchObject({ items: [], last_id: null });
      // A new article after that shows up on the next poll.
      await addItem(4);
      const fresh = toolJson(await client.callTool({ name: 'list_feed_items', arguments: { after_id: second.last_id } }));
      expect(fresh.items.map((i) => i.title)).toEqual(['Story 4']);

      // Filters.
      const tagged = toolJson(await client.callTool({ name: 'list_feed_items', arguments: { tag: 'gear' } }));
      expect(tagged.items.map((i) => i.title)).toEqual(['Story 2']);

      // Sharing: the post records the article, which then reads as shared.
      const account = (await agent.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@feeds' })).body;
      const post = toolJson(
        await client.callTool({
          name: 'create_post',
          arguments: { social_account_id: account.id, content: 'Story 3 https://blog.example/3', feed_item_id: second.items[0].id },
        })
      );
      expect(Number(post.feed_item_id)).toBe(second.items[0].id);
      const unshared = toolJson(await client.callTool({ name: 'list_feed_items', arguments: { unshared: true } }));
      expect(unshared.items.map((i) => i.title)).not.toContain('Story 3');

      // Rules: create, list, update (pause), and a bad channel is a tool error.
      const rule = toolJson(
        await client.callTool({
          name: 'save_feed_rule',
          arguments: { feed_id: feed.id, name: 'Gear', keywords: ['gear'], social_account_ids: [account.id], action: 'draft' },
        })
      );
      expect(rule).toMatchObject({ name: 'Gear', keywords: ['gear'], action: 'draft', active: true });
      const paused = toolJson(
        await client.callTool({ name: 'save_feed_rule', arguments: { rule_id: rule.id, active: false, action: 'queue' } })
      );
      expect(paused).toMatchObject({ id: rule.id, active: false, action: 'queue', keywords: ['gear'] });
      const rules = toolJson(await client.callTool({ name: 'list_feed_rules', arguments: { feed_id: feed.id } }));
      expect(rules.map((r) => r.id)).toEqual([rule.id]);
      const noFeed = await client.callTool({ name: 'save_feed_rule', arguments: { name: 'x', social_account_ids: [account.id] } });
      expect(noFeed.isError).toBe(true);

      // Following something that is not reachable is a tool error, not a crash.
      const bad = await client.callTool({ name: 'follow_feed', arguments: { url: 'http://127.0.0.1:1/nothing' } });
      expect(bad.isError).toBe(true);
    } finally {
      await client.close();
    }
  }, 30000);

  it('surfaces an invalid social_account_id as an MCP tool error, not a crash', async () => {
    const { token } = await createUserWithToken('mcp-error@example.com');
    const client = await connectMcpClient(token);
    try {
      const result = await client.callTool({
        name: 'create_post',
        arguments: { social_account_id: 999999999, content: 'should fail' },
      });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/Postcaster API error \(400\)/);
    } finally {
      await client.close();
    }
  }, 20000);

  it("shows a teammate's token the team's posts, and keeps a viewer's token read-only", async () => {
    const userA = await createUserWithToken('mcp-tenant-a@example.com');
    const accountA = await userA.agent
      .post('/api/v1/social-accounts')
      .send({ platform: 'twitter', display_name: '@a' });
    const clientA = await connectMcpClient(userA.token);
    try {
      await clientA.callTool({
        name: 'create_post',
        arguments: { social_account_id: accountA.body.id, content: 'from user A' },
      });
    } finally {
      await clientA.close();
    }

    const userB = await createUserWithToken('mcp-tenant-b@example.com');
    const clientB = await connectMcpClient(userB.token);
    try {
      const postsForB = toolJson(await clientB.callTool({ name: 'list_posts', arguments: {} }));
      expect(postsForB.map((p) => p.content)).toEqual(['from user A']);

      const accountsForB = toolJson(await clientB.callTool({ name: 'list_accounts', arguments: {} }));
      expect(accountsForB).toHaveLength(1);

      await pool.query("UPDATE users SET role = 'viewer' WHERE email = 'mcp-tenant-b@example.com'");
      const refused = await clientB.callTool({
        name: 'create_post',
        arguments: { social_account_id: accountA.body.id, content: 'from a viewer' },
      });
      expect(refused.isError).toBe(true);
    } finally {
      await clientB.close();
    }
  }, 20000);
});

// The remote counterpart to the stdio tests above — same tools (lib/mcpServer.js is the one
// place their behavior lives), reached at a URL instead of a locally-spawned process. This is
// what a client that can't run a local command (ChatGPT, Claude.ai, or any other Streamable
// HTTP-speaking agent) connects to instead of mcp/server.js.
async function connectRemoteMcpClient(token) {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'test-http-client', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

describe('remote MCP endpoint (Streamable HTTP)', () => {
  it('rejects a request with no Authorization header', async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
    // Names the OAuth metadata, which is how a connector (Claude.ai, ChatGPT) finds the sign-in.
    expect(res.headers.get('www-authenticate')).toMatch(
      /^Bearer resource_metadata=".*\/\.well-known\/oauth-protected-resource\/mcp"$/
    );
  });

  it('drives the same tools over HTTP as the stdio server exposes', async () => {
    const { agent, token } = await createUserWithToken('mcp-http-lifecycle@example.com');
    const account = await agent.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@http' });

    const client = await connectRemoteMcpClient(token);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(
        ALL_TOOLS
      );

      const created = await client.callTool({
        name: 'create_post',
        arguments: { social_account_id: String(account.body.id), content: 'hello from remote mcp' },
      });
      const post = toolJson(created);
      expect(post.content).toBe('hello from remote mcp');

      const analytics = toolJson(await client.callTool({ name: 'get_analytics_summary', arguments: {} }));
      expect(analytics.days).toHaveLength(7);

      await client.callTool({ name: 'delete_post', arguments: { post_id: String(post.id) } });
      const after = toolJson(await client.callTool({ name: 'list_posts', arguments: {} }));
      expect(after).toHaveLength(0);
    } finally {
      await client.close();
    }
  }, 20000);

  it("doesn't offer file_path remotely, since that would read the server's own disk", async () => {
    const { agent, token } = await createUserWithToken('mcp-http-media@example.com');
    const account = await agent.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@http' });
    const client = await connectRemoteMcpClient(token);
    try {
      const { tools } = await client.listTools();
      const create = tools.find((t) => t.name === 'create_post');
      const itemProps = create.inputSchema.properties.media.items.properties;
      expect(Object.keys(itemProps)).toEqual(expect.arrayContaining(['url', 'data', 'alt_text']));
      expect(itemProps.file_path).toBeUndefined();

      const sneaky = await client.callTool({
        name: 'create_post',
        arguments: {
          social_account_id: String(account.body.id),
          content: 'nope',
          media: [{ file_path: '/etc/passwd', mime_type: 'image/png' }],
        },
      });
      expect(sneaky.isError).toBe(true);

      const post = toolJson(
        await client.callTool({
          name: 'create_post',
          arguments: {
            social_account_id: String(account.body.id),
            content: 'small inline image',
            media: [{ data: Buffer.from('tiny').toString('base64'), mime_type: 'image/gif' }],
          },
        })
      );
      expect(post.media).toHaveLength(1);
    } finally {
      await client.close();
    }
  }, 20000);

  // Unlike stdio (where the token is fixed at launch), a remote client must get a 401 up front
  // for a bad or expired token: that's its cue to sign in again or refresh an OAuth token.
  it('answers an unknown token with a 401 invalid_token challenge', async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer pf_not_a_real_token' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  it('accepts an OAuth access token, and 401s once it has expired', async () => {
    const { agent } = await createUserWithToken('mcp-oauth@example.com');
    const me = await agent.get('/api/auth/me');
    const { rows: clients } = await pool.query(
      `INSERT INTO oauth_clients (client_id, client_name, redirect_uris)
       VALUES ('pfc_mcp_test', 'Test connector', ARRAY['https://example.com/cb']) RETURNING id`
    );
    const accessToken = 'pfo_mcp_test_access_token';
    const { rows: tokens } = await pool.query(
      `INSERT INTO oauth_tokens (client_id, user_id, access_token_hash, access_expires_at, refresh_token_hash, refresh_expires_at)
       VALUES ($1, $2, $3, now() + interval '1 hour', $4, now() + interval '90 days') RETURNING id`,
      [clients[0].id, me.body.id, hashToken(accessToken), hashToken('pfr_mcp_test')]
    );

    const client = await connectRemoteMcpClient(accessToken);
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(ALL_TOOLS.length);
      const accounts = toolJson(await client.callTool({ name: 'list_accounts', arguments: {} }));
      expect(accounts).toEqual([]);
    } finally {
      await client.close();
    }

    await pool.query(`UPDATE oauth_tokens SET access_expires_at = now() - interval '1 minute' WHERE id = $1`, [tokens[0].id]);
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
  }, 20000);

  it('marks read-only and destructive tools for clients', async () => {
    const { token } = await createUserWithToken('mcp-annotations@example.com');
    const client = await connectRemoteMcpClient(token);
    try {
      const { tools } = await client.listTools();
      const byName = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));
      expect(byName.list_posts.readOnlyHint).toBe(true);
      expect(byName.list_accounts.readOnlyHint).toBe(true);
      expect(byName.get_analytics_summary.readOnlyHint).toBe(true);
      expect(byName.delete_post.destructiveHint).toBe(true);
      expect(byName.create_post.readOnlyHint).toBe(false);
      // The Claude directory requires readOnlyHint or destructiveHint true on every tool.
      for (const t of tools) {
        expect(t.title).toBeTruthy();
        expect(t.annotations.readOnlyHint === true || t.annotations.destructiveHint === true).toBe(true);
      }
    } finally {
      await client.close();
    }
  }, 20000);
});
