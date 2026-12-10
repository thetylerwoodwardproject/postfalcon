import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import http from 'node:http';
import request from 'supertest';
import sharp from 'sharp';
import app from '../app.js';
import { pool } from '../db/pool.js';
import { parseFeed, feedLinksIn, ruleMatches, renderTemplate, refreshFeed, plainText } from '../lib/feeds.js';

async function loginNewUser(role) {
  const client = request.agent(app);
  const email = `feed${Date.now()}${Math.random()}@example.com`;
  await client.post('/api/users').send({ email, password: 'password123' });
  await client.post('/api/auth/login').send({ email, password: 'password123' });
  if (role) await pool.query('UPDATE users SET role = $2 WHERE email = $1', [email, role]);
  const { rows } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
  return { client, userId: rows[0].id };
}

const now = Date.now();
const rfc822 = (msAgo) => new Date(now - msAgo).toUTCString();
const HOUR = 3600 * 1000;

// A podcast feed: itunes artwork, enclosure audio, categories, an html summary.
const ORIGINAL_ITEMS = [
  { id: 'ep2', title: 'Episode 2: Dark fiber &amp; you', link: '/ep/2', ago: 2 * HOUR, cat: ['Tech'] },
  { id: 'ep1', title: 'Episode 1: Hello', link: '/ep/1', ago: 30 * 24 * HOUR, cat: ['News'] },
];
let podcastItems = ORIGINAL_ITEMS;
const podcastXml = (base) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom">
 <channel>
  <title>The Show</title>
  <link>${base}/</link>
  <description>A show about wires.</description>
  <itunes:image href="${base}/art.png"/>
  ${podcastItems
    .map(
      (i) => `<item>
    <title>${i.title}</title>
    <link>${base}${i.link}</link>
    <guid isPermaLink="false">${i.id}</guid>
    <pubDate>${rfc822(i.ago)}</pubDate>
    ${i.cat.map((c) => `<category>${c}</category>`).join('')}
    <description><![CDATA[<p>All about <b>glass</b> &amp; light. <img src="${base}/ep-thumb.jpg"></p>]]></description>
    <enclosure url="${base}/ep/${i.id}.mp3" length="1" type="audio/mpeg"/>
  </item>`
    )
    .join('')}
 </channel>
</rss>`;

const atomXml = (base) => `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom Blog</title>
  <link href="${base}/blog" rel="alternate"/>
  <link href="${base}/atom" rel="self"/>
  <entry>
    <title>Hello atom</title>
    <id>tag:example.com,2026:1</id>
    <link href="${base}/blog/1" rel="alternate"/>
    <updated>2026-01-02T03:04:05Z</updated>
    <author><name>Pat</name></author>
    <category term="Radio"/>
    <summary type="html">&lt;p&gt;Short &lt;em&gt;summary&lt;/em&gt;&lt;/p&gt;</summary>
  </entry>
</feed>`;

describe('feed parsing', () => {
  it('reads RSS with podcast fields, thumbnails and categories', () => {
    const feed = parseFeed(podcastXml('https://example.com'), 'https://example.com/feed');
    expect(feed.title).toBe('The Show');
    expect(feed.siteUrl).toBe('https://example.com/');
    expect(feed.imageUrl).toBe('https://example.com/art.png');
    const [first] = feed.items;
    expect(first.title).toBe('Episode 2: Dark fiber & you');
    expect(first.summary).toBe('All about glass & light.');
    expect(first.image).toBe('https://example.com/ep-thumb.jpg');
    expect(parseFeed(podcastXml('http://insecure.example'), 'http://insecure.example/feed').items[0].image).toBe('https://insecure.example/ep-thumb.jpg');
    expect(first.audio).toBe('https://example.com/ep/ep2.mp3');
    expect(first.categories).toEqual(['Tech']);
    expect(first.guid).toBe('ep2');
  });

  it('reads Atom entries', () => {
    const feed = parseFeed(atomXml('https://example.com'), 'https://example.com/atom');
    expect(feed.title).toBe('Atom Blog');
    expect(feed.items[0]).toMatchObject({ title: 'Hello atom', url: 'https://example.com/blog/1', author: 'Pat', summary: 'Short summary', categories: ['Radio'] });
  });

  it('reads JSON Feed', () => {
    const feed = parseFeed(
      JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'J', home_page_url: 'https://j.example/', items: [{ id: '1', url: 'https://j.example/1', title: 'One', summary: 'S', image: '/i.png', tags: ['a'] }] }),
      'https://j.example/feed.json'
    );
    expect(feed.items[0]).toMatchObject({ title: 'One', image: 'https://j.example/i.png', categories: ['a'] });
  });

  it('refuses things that are not feeds', () => {
    expect(() => parseFeed('<html><body>hi</body></html>', 'https://x.example/')).toThrow(/isn't an RSS/);
    expect(() => parseFeed('hello', 'https://x.example/')).toThrow(/isn't an RSS/);
  });

  it('finds the feeds a page advertises', () => {
    const html = `<head><link rel="alternate" type="application/rss+xml" href="/feed.xml"><link rel="alternate" type="text/html" href="/x"></head>`;
    expect(feedLinksIn(html, 'https://x.example/blog/')).toEqual(['https://x.example/feed.xml']);
  });

  it('strips markup to plain text', () => {
    expect(plainText('<p>Hi&nbsp;<b>there</b></p><script>x()</script><p>you</p>')).toBe('Hi there you');
  });
});

describe('auto-share matching', () => {
  const item = { title: 'New synth released', summary: 'Analog goodness', author: 'Sam', categories: ['Gear'] };
  it('matches any keyword against title, summary, author and categories, ignoring case', () => {
    expect(ruleMatches({ keywords: [], exclude_keywords: [] }, item)).toBe(true);
    expect(ruleMatches({ keywords: ['SYNTH'], exclude_keywords: [] }, item)).toBe(true);
    expect(ruleMatches({ keywords: ['gear'], exclude_keywords: [] }, item)).toBe(true);
    expect(ruleMatches({ keywords: ['guitar'], exclude_keywords: [] }, item)).toBe(false);
    expect(ruleMatches({ keywords: ['synth'], exclude_keywords: ['analog'] }, item)).toBe(false);
  });

  it('fills the template and shortens long parts to fit', () => {
    const long = { title: 'T'.repeat(400), url: 'https://x.example/a', summary: 'S', categories: ['Radio Shows'] };
    const out = renderTemplate('{title}\n\n{url} {tags}', long, 'Site');
    expect(out.length).toBeLessThanOrEqual(280);
    expect(out).toContain('https://x.example/a');
    expect(out).toContain('#RadioShows');
    expect(renderTemplate('{site}: {title}', { title: 'Hi', categories: [] }, 'Blog')).toBe('Blog: Hi');
  });
});

describe('feeds API', () => {
  let server;
  let base;
  let hits;
  let etag;

  beforeAll(async () => {
    process.env.MEDIA_URL_ALLOW_PRIVATE = 'true';
    const icon = await sharp({ create: { width: 32, height: 32, channels: 4, background: '#cc3300' } }).png().toBuffer();
    server = http.createServer((req, res) => {
      hits[req.url] = (hits[req.url] || 0) + 1;
      const origin = `http://127.0.0.1:${server.address().port}`;
      if (req.url === '/feed') {
        if (etag && req.headers['if-none-match'] === etag) {
          res.writeHead(304);
          return res.end();
        }
        res.writeHead(200, { 'Content-Type': 'application/rss+xml', ...(etag && { ETag: etag }) });
        return res.end(podcastXml(origin));
      }
      if (req.url === '/atom') {
        res.writeHead(200, { 'Content-Type': 'application/atom+xml' });
        return res.end(atomXml(origin));
      }
      if (req.url === '/' || req.url === '/blog') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        return res.end(`<html><head><link rel="alternate" type="application/rss+xml" href="/feed"><link rel="icon" href="/icon.png" sizes="32x32"></head><body>home</body></html>`);
      }
      if (req.url === '/icon.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return res.end(icon);
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => {
    delete process.env.MEDIA_URL_ALLOW_PRIVATE;
    await new Promise((resolve) => server.close(resolve));
  });
  afterEach(async () => {
    hits = {};
    etag = null;
    await pool.query('DELETE FROM feeds');
    podcastItems = ORIGINAL_ITEMS;
  });
  hits = {};

  it('requires authentication', async () => {
    expect((await request(app).get('/api/v1/feeds')).status).toBe(401);
  });

  it('follows a site by its home page: finds the feed, the icon and the back catalogue', async () => {
    const { client } = await loginNewUser();
    const res = await client.post('/api/v1/feeds').send({ url: base, tags: ['Podcasts', 'podcasts'] });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ url: `${base}/feed`, title: 'The Show', display_name: 'The Show', item_count: 2, tags: ['podcasts'], rule_count: 0 });
    expect(typeof res.body.id).toBe('number');
    expect(res.body.favicon_url).toMatch(/^\/uploads\/[0-9a-f-]{36}\.png$/);
    const icon = await client.get(res.body.favicon_url);
    expect(icon.status).toBe(200);

    const dup = await client.post('/api/v1/feeds').send({ url: `${base}/feed` });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe('already_following');
  });

  it('says so when an address has no feed', async () => {
    const { client } = await loginNewUser();
    // A site with no feed anywhere (its own server, since a feed on the same origin is found).
    const bare = http.createServer((req, res) => {
      res.writeHead(req.url === '/' ? 200 : 404, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>No feed here</title></head><body>hi</body></html>');
    });
    await new Promise((resolve) => bare.listen(0, '127.0.0.1', resolve));
    try {
      const plain = await client.post('/api/v1/feeds').send({ url: `http://127.0.0.1:${bare.address().port}/` });
      expect(plain.status).toBe(400);
      expect(plain.body.error).toBe('not_found');
    } finally {
      await new Promise((resolve) => bare.close(resolve));
    }
    const missing = await client.post('/api/v1/feeds').send({ url: `${base}/nothing` });
    expect(missing.status).toBe(400);
    expect(missing.body.message).toMatch(/404/);
  });

  it('refuses private addresses unless allowed', async () => {
    delete process.env.MEDIA_URL_ALLOW_PRIVATE;
    try {
      const { client } = await loginNewUser();
      const res = await client.post('/api/v1/feeds').send({ url: 'http://127.0.0.1:9/feed' });
      expect(res.status).toBe(400);
    } finally {
      process.env.MEDIA_URL_ALLOW_PRIVATE = 'true';
    }
  });

  it('lists items across feeds and per feed, with search and shared filters', async () => {
    const { client } = await loginNewUser();
    const a = (await client.post('/api/v1/feeds').send({ url: `${base}/feed` })).body;
    await client.post('/api/v1/feeds').send({ url: `${base}/atom` });

    const all = await client.get('/api/v1/feeds/items');
    expect(all.body.items).toHaveLength(3);
    expect(all.body.items[0]).toMatchObject({ title: 'Episode 2: Dark fiber & you', feed_name: 'The Show', post_count: 0 });
    // Pictures are asked for over https: the CSP won't load plain http ones.
    expect(all.body.items[0].image_url).toMatch(/^https:\/\/127\.0\.0\.1:\d+\/ep-thumb\.jpg$/);
    expect(typeof all.body.items[0].id).toBe('number');
    expect(typeof all.body.items[0].feed_id).toBe('number');

    const one = await client.get(`/api/v1/feeds/items?feed=${a.id}`);
    expect(one.body.items).toHaveLength(2);
    expect((await client.get('/api/v1/feeds/items?q=hello')).body.items.map((i) => i.title).sort()).toEqual(['Episode 1: Hello', 'Hello atom']);
    expect((await client.get('/api/v1/feeds/items?tag=radio')).body.items).toHaveLength(1);
    expect((await client.get('/api/v1/feeds/items?limit=1')).body).toMatchObject({ has_more: true });
    expect((await client.get('/api/v1/feeds/items?shared=yes')).body.items).toHaveLength(0);
  });

  it('records the feed item a post shares', async () => {
    const { client } = await loginNewUser();
    await client.post('/api/v1/feeds').send({ url: `${base}/feed` });
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const [item] = (await client.get('/api/v1/feeds/items')).body.items;
    const post = await client.post('/api/v1/posts').send({ social_account_id: account.body.id, content: `${item.title} ${item.url}`, feed_item_id: item.id });
    expect(post.status).toBe(201);
    const after = (await client.get('/api/v1/feeds/items')).body.items.find((i) => i.id === item.id);
    expect(after.post_count).toBe(1);
    expect((await client.get('/api/v1/feeds/items?shared=yes')).body.items).toHaveLength(1);
    expect((await client.get('/api/v1/feeds/items?shared=no')).body.items).toHaveLength(1);
  });

  it('checks a feed again: new items arrive once, a 304 changes nothing', async () => {
    const { client } = await loginNewUser();
    const feed = (await client.post('/api/v1/feeds').send({ url: `${base}/feed` })).body;
    etag = '"v1"';
    podcastItems = [{ id: 'ep3', title: 'Episode 3', link: '/ep/3', ago: HOUR, cat: ['Tech'] }, ...podcastItems];
    const first = await client.post(`/api/v1/feeds/${feed.id}/refresh`);
    expect(first.body).toMatchObject({ ok: true, added: 1 });
    expect(first.body.feed.item_count).toBe(3);
    const again = await client.post(`/api/v1/feeds/${feed.id}/refresh`);
    expect(again.body).toMatchObject({ ok: true, added: 0, unchanged: true });
  });

  it('records a failing feed and backs off', async () => {
    const { client } = await loginNewUser();
    const feed = (await client.post('/api/v1/feeds').send({ url: `${base}/feed` })).body;
    await pool.query('UPDATE feeds SET url = $2 WHERE id = $1', [feed.id, `${base}/gone`]);
    const res = await client.post(`/api/v1/feeds/${feed.id}/refresh`);
    expect(res.body.ok).toBe(false);
    const after = (await client.get(`/api/v1/feeds/${feed.id}`)).body;
    expect(after.error_count).toBe(1);
    expect(after.last_error).toMatch(/404/);
  });

  it('edits and deletes a feed, and a viewer can only read', async () => {
    const { client } = await loginNewUser();
    const feed = (await client.post('/api/v1/feeds').send({ url: `${base}/feed` })).body;
    const patched = await client.patch(`/api/v1/feeds/${feed.id}`).send({ name: 'Wire Talk', tags: ['audio'], check_every_minutes: 180 });
    expect(patched.body).toMatchObject({ display_name: 'Wire Talk', tags: ['audio'], check_every_minutes: 180 });
    expect((await client.patch(`/api/v1/feeds/${feed.id}`).send({ check_every_minutes: 7 })).status).toBe(400);

    const { client: viewer } = await loginNewUser('viewer');
    await pool.query("UPDATE users SET role = 'viewer', is_admin = false WHERE email LIKE 'feed%' AND id = (SELECT max(id) FROM users)");
    expect((await viewer.get('/api/v1/feeds')).status).toBe(200);
    expect((await viewer.post('/api/v1/feeds').send({ url: `${base}/feed` })).status).toBe(403);
    expect((await viewer.delete(`/api/v1/feeds/${feed.id}`)).status).toBe(403);

    expect((await client.delete(`/api/v1/feeds/${feed.id}`)).status).toBe(204);
    expect((await client.get(`/api/v1/feeds/${feed.id}`)).status).toBe(404);
  });

  describe('auto-share rules', () => {
    async function setup() {
      const { client, userId } = await loginNewUser();
      const feed = (await client.post('/api/v1/feeds').send({ url: `${base}/feed` })).body;
      const account = (await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' })).body;
      return { client, userId, feed, account };
    }
    const addEpisode = (id, extra = {}) => {
      podcastItems = [{ id, title: `Episode ${id}`, link: `/ep/${id}`, ago: HOUR, cat: ['Tech'], ...extra }, ...podcastItems];
    };

    it('validates rules and needs a manager to change them', async () => {
      const { client, feed, account } = await setup();
      const bad = await client.post(`/api/v1/feeds/${feed.id}/rules`).send({ social_account_ids: [999999] });
      expect(bad.status).toBe(400);
      const none = await client.post(`/api/v1/feeds/${feed.id}/rules`).send({ social_account_ids: [] });
      expect(none.status).toBe(400);

      const ok = await client.post(`/api/v1/feeds/${feed.id}/rules`).send({ name: 'Tech only', keywords: ['tech'], social_account_ids: [account.id] });
      expect(ok.status).toBe(201);
      expect(ok.body.social_account_ids).toEqual([Number(account.id)]);
      expect(ok.body).toMatchObject({ action: 'draft', keywords: ['tech'], template: '{title}\n\n{url}', active: true });
      expect((await client.get(`/api/v1/feeds/${feed.id}/rules`)).body).toHaveLength(1);
      const patched = await client.patch(`/api/v1/feeds/rules/${ok.body.id}`).send({ active: false, action: 'queue' });
      expect(patched.body).toMatchObject({ active: false, action: 'queue' });

      const { client: editor } = await loginNewUser();
      await pool.query("UPDATE users SET role = 'editor', is_admin = false WHERE id = (SELECT max(id) FROM users)");
      expect((await editor.post(`/api/v1/feeds/${feed.id}/rules`).send({ social_account_ids: [account.id] })).status).toBe(403);
      expect((await editor.get(`/api/v1/feeds/${feed.id}/rules`)).status).toBe(200);

      expect((await client.delete(`/api/v1/feeds/rules/${ok.body.id}`)).status).toBe(204);
    });

    it('turns new matching items into draft posts, never the back catalogue', async () => {
      const { client, feed, account } = await setup();
      const rule = (await client.post(`/api/v1/feeds/${feed.id}/rules`).send({ keywords: ['tech'], social_account_ids: [account.id] })).body;
      // Nothing from the first fetch was shared.
      expect((await pool.query('SELECT count(*)::int AS n FROM posts WHERE feed_rule_id = $1', [rule.id])).rows[0].n).toBe(0);

      addEpisode('ep3'); // Tech: matches
      addEpisode('ep4', { cat: ['Sports'] }); // doesn't
      const res = await client.post(`/api/v1/feeds/${feed.id}/refresh`);
      expect(res.body).toMatchObject({ added: 2, shared: 1 });

      const { rows } = await pool.query('SELECT p.*, i.title AS item_title FROM posts p JOIN feed_items i ON i.id = p.feed_item_id WHERE p.feed_rule_id = $1', [rule.id]);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: 'draft', item_title: 'Episode ep3', social_account_id: account.id });
      expect(rows[0].content).toBe(`Episode ep3\n\n${base}/ep/ep3`);
      expect((await client.get(`/api/v1/feeds/${feed.id}/rules`)).body[0]).toMatchObject({ fired_count: 1 });

      // The same items never share twice.
      await client.post(`/api/v1/feeds/${feed.id}/refresh`);
      expect((await pool.query('SELECT count(*)::int AS n FROM posts WHERE feed_rule_id = $1', [rule.id])).rows[0].n).toBe(1);
    });

    it('can schedule for right now, queue into the posting schedule, and skips old articles', async () => {
      const { client, feed, account } = await setup();
      const now = (await client.post(`/api/v1/feeds/${feed.id}/rules`).send({ action: 'now', social_account_ids: [account.id], template: 'New: {title}' })).body;
      const queued = (await client.post(`/api/v1/feeds/${feed.id}/rules`).send({ action: 'queue', social_account_ids: [account.id] })).body;
      await client.patch(`/api/v1/social-accounts/${account.id}/schedule`).send({ posting_schedule: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, time: '12:00' })) });

      addEpisode('ep5');
      addEpisode('ep6', { ago: 10 * 24 * HOUR }); // published ten days ago: stored, never shared
      await client.post(`/api/v1/feeds/${feed.id}/refresh`);

      const nowPosts = (await pool.query('SELECT * FROM posts WHERE feed_rule_id = $1', [now.id])).rows;
      expect(nowPosts).toHaveLength(1);
      expect(nowPosts[0]).toMatchObject({ status: 'scheduled', content: 'New: Episode ep5' });
      expect(Math.abs(new Date(nowPosts[0].scheduled_for).getTime() - Date.now())).toBeLessThan(60 * 1000);

      const queuedPosts = (await pool.query('SELECT * FROM posts WHERE feed_rule_id = $1', [queued.id])).rows;
      expect(queuedPosts).toHaveLength(1);
      expect(queuedPosts[0].status).toBe('scheduled');
      expect(new Date(queuedPosts[0].scheduled_for).getTime()).toBeGreaterThan(Date.now());
    });

    it('falls back to a draft when queueing but the channel has no schedule, and skips disabled rules', async () => {
      const { client, feed, account } = await setup();
      const queued = (await client.post(`/api/v1/feeds/${feed.id}/rules`).send({ action: 'queue', social_account_ids: [account.id] })).body;
      await client.post(`/api/v1/feeds/${feed.id}/rules`).send({ active: false, social_account_ids: [account.id] });
      addEpisode('ep7');
      await client.post(`/api/v1/feeds/${feed.id}/refresh`);
      const rows = (await pool.query('SELECT status FROM posts WHERE feed_item_id IS NOT NULL')).rows;
      expect(rows).toEqual([{ status: 'draft' }]);
      expect(queued.id).toBeTruthy();
    });

    it('is run for due feeds by the scheduler pass, and respects paused feeds', async () => {
      const { refreshDueFeeds } = await import('../lib/feeds.js');
      const { client, feed } = await setup();
      await pool.query("UPDATE feeds SET last_checked_at = now() - interval '2 hours' WHERE id = $1", [feed.id]);
      addEpisode('ep8');
      expect(await refreshDueFeeds()).toMatchObject({ checked: 1, added: 1, failed: 0 });
      expect(await refreshDueFeeds()).toMatchObject({ checked: 0 }); // just checked

      await client.patch(`/api/v1/feeds/${feed.id}`).send({ active: false });
      await pool.query("UPDATE feeds SET last_checked_at = now() - interval '2 hours' WHERE id = $1", [feed.id]);
      expect(await refreshDueFeeds()).toMatchObject({ checked: 0 });
      const { rows } = await pool.query('SELECT * FROM feeds WHERE id = $1', [feed.id]);
      expect(await refreshFeed(rows[0])).toMatchObject({ ok: true }); // a manual check still works
    });
  });
});
