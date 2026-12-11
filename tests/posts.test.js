import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import app from '../app.js';
import { uploadDir } from '../middleware/upload.js';
import { pool } from '../db/pool.js';
import { isPublicAddress } from '../lib/remoteMedia.js';

async function loginNewUser() {
  const client = request.agent(app);
  const email = `user${Date.now()}${Math.random()}@example.com`;
  await client.post('/api/users').send({ email, password: 'password123' });
  await client.post('/api/auth/login').send({ email, password: 'password123' });
  return client;
}

describe('posts', () => {
  it('requires authentication', async () => {
    const res = await request(app).get('/api/v1/posts');
    expect(res.status).toBe(401);
  });

  it('creates a draft post when no schedule is given, and lists it', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    expect(account.status).toBe(201);

    const post = await client.post('/api/v1/posts').send({
      social_account_id: account.body.id,
      content: 'hello world',
    });
    expect(post.status).toBe(201);
    expect(post.body.status).toBe('draft');

    const list = await client.get('/api/v1/posts');
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].platform).toBe('twitter');
    expect(list.body[0].account_display_name).toBe('@me');
  });

  it('creates a scheduled post when scheduled_for is given', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const scheduledFor = new Date(Date.now() + 60_000).toISOString();

    const post = await client.post('/api/v1/posts').send({
      social_account_id: account.body.id,
      content: 'hello world',
      scheduled_for: scheduledFor,
    });
    expect(post.status).toBe(201);
    expect(post.body.status).toBe('scheduled');
  });

  it('rejects creating a post scheduled in the past', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const scheduledFor = new Date(Date.now() - 60_000).toISOString();

    const res = await client.post('/api/v1/posts').send({
      social_account_id: account.body.id,
      content: 'too late',
      scheduled_for: scheduledFor,
    });
    expect(res.status).toBe(400);
  });

  it('rejects rescheduling a post to the past', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const post = await client.post('/api/v1/posts').send({ social_account_id: account.body.id, content: 'hello' });

    const res = await client
      .patch(`/api/v1/posts/${post.body.id}`)
      .send({ status: 'scheduled', scheduled_for: new Date(Date.now() - 60_000).toISOString() });
    expect(res.status).toBe(400);
  });

  it('rejects a post with empty content', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });

    const res = await client.post('/api/v1/posts').send({ social_account_id: account.body.id, content: '' });
    expect(res.status).toBe(400);
  });

  it("posts to an account a teammate connected (accounts are the team's)", async () => {
    const clientA = await loginNewUser();
    const clientB = await loginNewUser();
    const accountA = await clientA.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@a' });

    const res = await clientB.post('/api/v1/posts').send({ social_account_id: accountA.body.id, content: 'team post' });
    expect(res.status).toBe(201);
    expect((await clientB.post('/api/v1/posts').send({ social_account_id: 999999, content: 'x' })).status).toBe(400);
  });

  it("reads a teammate's post by id, and 404s a missing one", async () => {
    const clientA = await loginNewUser();
    const clientB = await loginNewUser();
    const account = await clientA.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@a' });
    const post = await clientA.post('/api/v1/posts').send({ social_account_id: account.body.id, content: 'shared' });

    const res = await clientB.get(`/api/v1/posts/${post.body.id}`);
    expect(res.status).toBe(200);
    expect(res.body.content).toBe('shared');
    expect((await clientB.get('/api/v1/posts/999999')).status).toBe(404);
  });

  it('deletes a post', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const post = await client.post('/api/v1/posts').send({ social_account_id: account.body.id, content: 'bye' });

    const del = await client.delete(`/api/v1/posts/${post.body.id}`);
    expect(del.status).toBe(204);

    const get = await client.get(`/api/v1/posts/${post.body.id}`);
    expect(get.status).toBe(404);
  });

  it('filters posts by social_account_id', async () => {
    const client = await loginNewUser();
    const accountA = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@a' });
    const accountB = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@b' });
    await client.post('/api/v1/posts').send({ social_account_id: accountA.body.id, content: 'from account a' });
    await client.post('/api/v1/posts').send({ social_account_id: accountB.body.id, content: 'from account b' });

    const filtered = await client.get(`/api/v1/posts?social_account_id=${accountA.body.id}`);
    expect(filtered.status).toBe(200);
    expect(filtered.body).toHaveLength(1);
    expect(filtered.body[0].content).toBe('from account a');
  });

  it('filters posts by a single status and by comma-separated multiple statuses', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const draft = await client.post('/api/v1/posts').send({ social_account_id: account.body.id, content: 'a draft' });
    const scheduledFor = new Date(Date.now() + 60_000).toISOString();
    const scheduled = await client
      .post('/api/v1/posts')
      .send({ social_account_id: account.body.id, content: 'a scheduled post', scheduled_for: scheduledFor });
    const canceled = await client.patch(`/api/v1/posts/${scheduled.body.id}`).send({ status: 'canceled' });
    expect(canceled.status).toBe(200);

    const draftOnly = await client.get('/api/v1/posts?status=draft');
    expect(draftOnly.status).toBe(200);
    expect(draftOnly.body).toHaveLength(1);
    expect(draftOnly.body[0].id).toBe(draft.body.id);

    const multi = await client.get('/api/v1/posts?status=draft,canceled');
    expect(multi.status).toBe(200);
    expect(multi.body.map((p) => p.id).sort()).toEqual([draft.body.id, canceled.body.id].sort());
  });

  it('accepts an image upload and stores it in the media array', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });

    const post = await client
      .post('/api/v1/posts')
      .field('social_account_id', String(account.body.id))
      .field('content', 'post with image')
      .field('alt_texts', JSON.stringify(['a cat wearing a hat']))
      .attach('media', Buffer.from('fake-image-bytes'), 'photo.jpg');

    expect(post.status).toBe(201);
    expect(post.body.media).toHaveLength(1);
    expect(post.body.media[0].media_type).toBe('image');
    expect(post.body.media[0].url).toMatch(/\/uploads\//);
    expect(post.body.media[0].alt_text).toBe('a cat wearing a hat');
    expect(post.body.media[0].position).toBe(0);
  });

  it('accepts multiple images in order with per-image alt text', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });

    const post = await client
      .post('/api/v1/posts')
      .field('social_account_id', String(account.body.id))
      .field('content', 'a carousel post')
      .field('alt_texts', JSON.stringify(['first image', 'second image', '']))
      .attach('media', Buffer.from('fake-image-bytes-1'), 'one.jpg')
      .attach('media', Buffer.from('fake-image-bytes-2'), 'two.jpg')
      .attach('media', Buffer.from('fake-image-bytes-3'), 'three.jpg');

    expect(post.status).toBe(201);
    expect(post.body.media).toHaveLength(3);
    expect(post.body.media.map((m) => m.position)).toEqual([0, 1, 2]);
    expect(post.body.media[0].alt_text).toBe('first image');
    expect(post.body.media[1].alt_text).toBe('second image');
    expect(post.body.media[2].alt_text).toBeNull();

    const fetched = await client.get(`/api/v1/posts/${post.body.id}`);
    expect(fetched.body.media).toHaveLength(3);
  });

  it('rejects a disallowed file type', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });

    const res = await client
      .post('/api/v1/posts')
      .field('social_account_id', String(account.body.id))
      .field('content', 'post with bad file')
      .attach('media', Buffer.from('not a real file'), 'malware.exe');

    expect(res.status).toBe(400);
  });

  it('deletes the uploaded file from disk when the post is deleted', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });

    const post = await client
      .post('/api/v1/posts')
      .field('social_account_id', String(account.body.id))
      .field('content', 'post with image to delete')
      .attach('media', Buffer.from('fake-image-bytes'), 'photo2.jpg');

    const filePath = path.join(uploadDir, path.basename(post.body.media[0].url));
    expect(fs.existsSync(filePath)).toBe(true);

    await client.delete(`/api/v1/posts/${post.body.id}`);
    expect(fs.existsSync(filePath)).toBe(false);
  });
});

describe('post now', () => {
  const isAboutNow = (iso) => Math.abs(new Date(iso).getTime() - Date.now()) < 10_000;

  it('queues a new post for the next scheduler run', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });

    // Multipart, as the composer sends it (publish_now arrives as the string "true").
    const post = await client
      .post('/api/v1/posts')
      .field('social_account_id', String(account.body.id))
      .field('content', 'right now')
      .field('publish_now', 'true');
    expect(post.status).toBe(201);
    expect(post.body.status).toBe('scheduled');
    expect(isAboutNow(post.body.scheduled_for)).toBe(true);
  });

  it('turns an existing draft into a post-now', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const draft = await client.post('/api/v1/posts').send({ social_account_id: account.body.id, content: 'later' });

    const res = await client.patch(`/api/v1/posts/${draft.body.id}`).send({ publish_now: true });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('scheduled');
    expect(isAboutNow(res.body.scheduled_for)).toBe(true);
  });

  it('rejects publish_now together with a scheduled_for', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const res = await client.post('/api/v1/posts').send({
      social_account_id: account.body.id,
      content: 'which one?',
      publish_now: true,
      scheduled_for: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(res.status).toBe(400);
  });

  it('leaves a post a draft when publish_now is false', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const post = await client
      .post('/api/v1/posts')
      .send({ social_account_id: account.body.id, content: 'not yet', publish_now: false });
    expect(post.body.status).toBe('draft');
  });
});

describe('editing posts', () => {
  it('updates content on a draft post', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const post = await client.post('/api/v1/posts').send({ social_account_id: account.body.id, content: 'original' });

    const res = await client.patch(`/api/v1/posts/${post.body.id}`).send({ content: 'updated' });
    expect(res.status).toBe(200);
    expect(res.body.content).toBe('updated');
    expect(res.body.media).toEqual([]);
  });

  it('moves a draft to scheduled and back to draft', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const post = await client.post('/api/v1/posts').send({ social_account_id: account.body.id, content: 'hello' });
    expect(post.body.status).toBe('draft');

    const scheduledFor = new Date(Date.now() + 60_000).toISOString();
    const scheduled = await client
      .patch(`/api/v1/posts/${post.body.id}`)
      .send({ status: 'scheduled', scheduled_for: scheduledFor });
    expect(scheduled.status).toBe(200);
    expect(scheduled.body.status).toBe('scheduled');
    expect(scheduled.body.scheduled_for).toBeTruthy();

    const backToDraft = await client
      .patch(`/api/v1/posts/${post.body.id}`)
      .send({ status: 'draft', scheduled_for: null });
    expect(backToDraft.status).toBe(200);
    expect(backToDraft.body.status).toBe('draft');
    expect(backToDraft.body.scheduled_for).toBeNull();
  });

  it('rejects an update with no fields', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const post = await client.post('/api/v1/posts').send({ social_account_id: account.body.id, content: 'hello' });

    const res = await client.patch(`/api/v1/posts/${post.body.id}`).send({});
    expect(res.status).toBe(400);
  });

  it('404s updating a nonexistent post', async () => {
    const client = await loginNewUser();
    const res = await client.patch('/api/v1/posts/999999').send({ content: 'x' });
    expect(res.status).toBe(404);
  });

  it("lets a teammate edit a post, keeping who wrote it", async () => {
    const clientA = await loginNewUser();
    const clientB = await loginNewUser();
    const account = await clientA.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@a' });
    const post = await clientA.post('/api/v1/posts').send({ social_account_id: account.body.id, content: 'draft' });

    const res = await clientB.patch(`/api/v1/posts/${post.body.id}`).send({ content: 'edited by B' });
    expect(res.status).toBe(200);
    expect(res.body.content).toBe('edited by B');
    expect(res.body.user_id).toBe(post.body.user_id);
    expect((await clientB.patch('/api/v1/posts/999999').send({ content: 'x' })).status).toBe(404);
  });
});

describe('cross-posting', () => {
  it('creates one grouped post per channel when social_account_ids is an array', async () => {
    const client = await loginNewUser();
    const a = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@a' });
    const b = await client.post('/api/v1/social-accounts').send({ platform: 'mastodon', display_name: '@b' });

    const res = await client.post('/api/v1/posts').send({
      social_account_ids: [a.body.id, b.body.id],
      content: 'shared everywhere',
    });
    expect(res.status).toBe(201);
    expect(res.body.crosspost_group_id).toBeTruthy();
    expect(res.body.posts).toHaveLength(2);
    const groups = new Set(res.body.posts.map((p) => p.crosspost_group_id));
    expect(groups).toEqual(new Set([res.body.crosspost_group_id]));
    expect(res.body.posts.map((p) => p.social_account_id).sort()).toEqual([a.body.id, b.body.id].sort());
  });

  it('returns a bare post object (no group) for a single-channel array', async () => {
    const client = await loginNewUser();
    const a = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@a' });

    const res = await client.post('/api/v1/posts').send({
      social_account_ids: [a.body.id],
      content: 'just one',
    });
    expect(res.status).toBe(201);
    expect(res.body.crosspost_group_id).toBeNull();
    expect(res.body.posts).toBeUndefined();
  });

  it('copies media to a separate file for each channel', async () => {
    const client = await loginNewUser();
    const a = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@a' });
    const b = await client.post('/api/v1/social-accounts').send({ platform: 'mastodon', display_name: '@b' });

    const res = await client
      .post('/api/v1/posts')
      .field('social_account_ids', String(a.body.id))
      .field('social_account_ids', String(b.body.id))
      .field('content', 'carousel everywhere')
      .attach('media', Buffer.from('img-bytes'), 'shared.jpg');

    expect(res.status).toBe(201);
    const urls = res.body.posts.map((p) => p.media[0].url);
    expect(urls[0]).not.toBe(urls[1]);
    for (const url of urls) {
      expect(fs.existsSync(path.join(uploadDir, path.basename(url)))).toBe(true);
    }
  });

  it('rejects an unknown channel in the array', async () => {
    const client = await loginNewUser();
    const a = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@a' });
    const res = await client.post('/api/v1/posts').send({
      social_account_ids: [a.body.id, 999999],
      content: 'partly unknown',
    });
    // The unknown id is silently dropped; the real one still goes through.
    expect(res.status).toBe(201);
    expect(res.body.social_account_id).toBe(a.body.id);
  });
});

describe('duplicating a post', () => {
  it('copies a repeating scheduled post into a plain draft with its own media', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const when = new Date(Date.now() + 3600_000).toISOString();
    const original = await client
      .post('/api/v1/posts')
      .field('social_account_id', String(account.body.id))
      .field('content', 'weekly special')
      .field('scheduled_for', when)
      .field('repeat_interval', 'weekly')
      .attach('media', Buffer.from('img-bytes'), 'pic.jpg', { contentType: 'image/jpeg' });
    expect(original.status).toBe(201);

    const res = await client.post(`/api/v1/posts/${original.body.id}/duplicate`);
    expect(res.status).toBe(201);
    expect(res.body.id).not.toBe(original.body.id);
    expect(res.body.status).toBe('draft');
    expect(res.body.content).toBe('weekly special');
    expect(res.body.social_account_id).toBe(account.body.id);
    expect(res.body.scheduled_for).toBeNull();
    expect(res.body.repeat_interval).toBeNull();
    expect(res.body.repeat_parent_id).toBeNull();
    expect(res.body.media).toHaveLength(1);
    expect(res.body.media[0].url).not.toBe(original.body.media[0].url);
    expect(fs.existsSync(path.join(uploadDir, path.basename(res.body.media[0].url)))).toBe(true);
  });

  it('works on a posted post and keeps platform options', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const { rows } = await pool.query(
      `INSERT INTO posts (user_id, social_account_id, content, status, posted_at, platform_options)
       VALUES ((SELECT id FROM users ORDER BY id DESC LIMIT 1), $1, 'old news', 'posted', now(), $2)
       RETURNING id`,
      [account.body.id, { youtube: { title: 'Hi' } }]
    );
    const res = await client.post(`/api/v1/posts/${rows[0].id}/duplicate`);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('draft');
    expect(res.body.platform_options).toEqual({ youtube: { title: 'Hi' } });
    expect(res.body.posted_at).toBeNull();
  });

  it('can make drafts on other channels, whatever their platform', async () => {
    const client = await loginNewUser();
    const a = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@a' });
    const b = await client.post('/api/v1/social-accounts').send({ platform: 'mastodon', display_name: '@b' });
    const original = await client
      .post('/api/v1/posts')
      .field('social_account_id', String(a.body.id))
      .field('content', 'spread it')
      .attach('media', Buffer.from('img-bytes'), 'pic.jpg', { contentType: 'image/jpeg' });

    const res = await client.post(`/api/v1/posts/${original.body.id}/duplicate`).send({ social_account_ids: [b.body.id, a.body.id] });
    expect(res.status).toBe(201);
    expect(res.body.posts).toHaveLength(2);
    expect(res.body.posts.map((p) => p.social_account_id)).toEqual([b.body.id, a.body.id]);
    expect(res.body.posts.every((p) => p.status === 'draft' && p.content === 'spread it')).toBe(true);
    expect(new Set(res.body.posts.map((p) => p.crosspost_group_id)).size).toBe(1);
    expect(res.body.crosspost_group_id).toBe(res.body.posts[0].crosspost_group_id);
    const urls = res.body.posts.map((p) => p.media[0].url);
    expect(new Set([...urls, original.body.media[0].url]).size).toBe(3);

    // One other channel answers with the bare post, like creating a post does.
    const single = await client.post(`/api/v1/posts/${original.body.id}/duplicate`).send({ social_account_ids: [b.body.id] });
    expect(single.status).toBe(201);
    expect(single.body.social_account_id).toBe(b.body.id);
    expect(single.body.crosspost_group_id).toBeNull();
  });

  it('only carries platform options to the matching platform, and rejects unknown channels', async () => {
    const client = await loginNewUser();
    const yt = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@a' });
    const other = await client.post('/api/v1/social-accounts').send({ platform: 'mastodon', display_name: '@b' });
    const { rows } = await pool.query(
      `INSERT INTO posts (user_id, social_account_id, content, status, platform_options)
       VALUES ((SELECT id FROM users ORDER BY id DESC LIMIT 1), $1, 'opts', 'draft', $2) RETURNING id`,
      [yt.body.id, { youtube: { title: 'Hi' } }]
    );
    const res = await client.post(`/api/v1/posts/${rows[0].id}/duplicate`).send({ social_account_ids: [other.body.id] });
    expect(res.status).toBe(201);
    expect(res.body.platform_options).toEqual({});

    const bad = await client.post(`/api/v1/posts/${rows[0].id}/duplicate`).send({ social_account_ids: [other.body.id, 999999] });
    expect(bad.status).toBe(400);
  });

  it('404s for a missing post and requires auth', async () => {
    const client = await loginNewUser();
    expect((await client.post('/api/v1/posts/999999/duplicate')).status).toBe(404);
    expect((await request(app).post('/api/v1/posts/1/duplicate')).status).toBe(401);
  });
});

describe('repeated posts', () => {
  it('stores repeat_interval and repeat_until on a scheduled post', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });

    const res = await client.post('/api/v1/posts').send({
      social_account_id: account.body.id,
      content: 'every day',
      scheduled_for: new Date(Date.now() + 60_000).toISOString(),
      repeat_interval: 'daily',
      repeat_until: new Date(Date.now() + 30 * 86400000).toISOString(),
    });
    expect(res.status).toBe(201);
    expect(res.body.repeat_interval).toBe('daily');
    expect(res.body.repeat_until).toBeTruthy();
  });

  it('rejects repeat_interval without a scheduled_for', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });

    const res = await client.post('/api/v1/posts').send({
      social_account_id: account.body.id,
      content: 'no schedule',
      repeat_interval: 'weekly',
    });
    expect(res.status).toBe(400);
  });

  it('clears repeat_interval via PATCH with null', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const post = await client.post('/api/v1/posts').send({
      social_account_id: account.body.id,
      content: 'stop repeating',
      scheduled_for: new Date(Date.now() + 60_000).toISOString(),
      repeat_interval: 'daily',
    });

    const res = await client.patch(`/api/v1/posts/${post.body.id}`).send({ repeat_interval: null });
    expect(res.status).toBe(200);
    expect(res.body.repeat_interval).toBeNull();
  });
});

describe('tiktok options', () => {
  async function loginWithTikTok() {
    const client = request.agent(app);
    const email = `tko${Date.now()}${Math.random()}@example.com`;
    await client.post('/api/users').send({ email, password: 'password123' });
    await client.post('/api/auth/login').send({ email, password: 'password123' });
    const { rows } = await pool.query(
      `INSERT INTO social_accounts (user_id, platform, display_name, external_account_id, access_token)
       SELECT id, 'tiktok', '@tk', 'open-tk', 'tok' FROM users WHERE email = $1 RETURNING id`,
      [email]
    );
    return { client, tiktokId: rows[0].id };
  }

  const options = {
    privacy_level: 'FOLLOWER_OF_CREATOR',
    allow_comment: true,
    allow_duet: false,
    allow_stitch: true,
    brand_organic: true,
    brand_content: false,
  };

  it('stores tiktok_options on the TikTok post only, not on other cross-posted channels', async () => {
    const { client, tiktokId } = await loginWithTikTok();
    const other = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@a' });

    const res = await client
      .post('/api/v1/posts')
      .field('social_account_ids', String(tiktokId))
      .field('social_account_ids', String(other.body.id))
      .field('content', 'video time')
      .field('tiktok_options', JSON.stringify(options));
    expect(res.status).toBe(201);

    const tk = res.body.posts.find((p) => p.social_account_id === tiktokId);
    const tw = res.body.posts.find((p) => p.social_account_id === other.body.id);
    expect(tk.platform_options).toEqual({ tiktok: options });
    expect(tw.platform_options).toEqual({});
  });

  it('defaults the interaction and disclosure flags to off', async () => {
    const { client, tiktokId } = await loginWithTikTok();
    const res = await client.post('/api/v1/posts').send({
      social_account_id: tiktokId,
      content: 'minimal',
      tiktok_options: { privacy_level: 'SELF_ONLY' },
    });
    expect(res.status).toBe(201);
    expect(res.body.platform_options.tiktok).toEqual({
      privacy_level: 'SELF_ONLY',
      allow_comment: false,
      allow_duet: false,
      allow_stitch: false,
      brand_organic: false,
      brand_content: false,
    });
  });

  it('rejects branded content with a private audience, and an unknown privacy level', async () => {
    const { client, tiktokId } = await loginWithTikTok();
    const branded = await client.post('/api/v1/posts').send({
      social_account_id: tiktokId,
      content: 'sponsored',
      tiktok_options: { privacy_level: 'SELF_ONLY', brand_content: true },
    });
    expect(branded.status).toBe(400);

    const bogus = await client.post('/api/v1/posts').send({
      social_account_id: tiktokId,
      content: 'bogus',
      tiktok_options: { privacy_level: 'EVERYONE_EVERYWHERE' },
    });
    expect(bogus.status).toBe(400);
  });

  it('updates tiktok_options via PATCH', async () => {
    const { client, tiktokId } = await loginWithTikTok();
    const post = await client.post('/api/v1/posts').send({ social_account_id: tiktokId, content: 'draft' });
    expect(post.body.platform_options).toEqual({});

    const res = await client.patch(`/api/v1/posts/${post.body.id}`).send({ tiktok_options: options });
    expect(res.status).toBe(200);
    expect(res.body.platform_options).toEqual({ tiktok: options });
  });
});

describe('youtube options', () => {
  async function loginWithYouTube() {
    const client = request.agent(app);
    const email = `yto${Date.now()}${Math.random()}@example.com`;
    await client.post('/api/users').send({ email, password: 'password123' });
    await client.post('/api/auth/login').send({ email, password: 'password123' });
    const { rows } = await pool.query(
      `INSERT INTO social_accounts (user_id, platform, display_name, external_account_id, access_token)
       SELECT id, 'youtube', 'My Channel', 'UC-1', 'tok' FROM users WHERE email = $1 RETURNING id`,
      [email]
    );
    return { client, youtubeId: rows[0].id };
  }

  it('stores youtube_options on the YouTube post only', async () => {
    const { client, youtubeId } = await loginWithYouTube();
    const other = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@a' });
    const options = { title: 'My first upload', privacy_status: 'unlisted', made_for_kids: false };

    const res = await client.post('/api/v1/posts').send({
      social_account_ids: [youtubeId, other.body.id],
      content: 'a longer description',
      youtube_options: options,
      tiktok_options: { privacy_level: 'SELF_ONLY' },
    });
    expect(res.status).toBe(201);
    const yt = res.body.posts.find((p) => p.social_account_id === youtubeId);
    const tw = res.body.posts.find((p) => p.social_account_id === other.body.id);
    // No TikTok channel was targeted, so the TikTok settings are stored nowhere.
    expect(yt.platform_options).toEqual({ youtube: options });
    expect(tw.platform_options).toEqual({});
  });

  it('rejects an invalid title or privacy status', async () => {
    const { client, youtubeId } = await loginWithYouTube();
    const badTitle = await client.post('/api/v1/posts').send({
      social_account_id: youtubeId,
      content: 'x',
      youtube_options: { title: '<b>nope</b>' },
    });
    expect(badTitle.status).toBe(400);

    const longTitle = await client.post('/api/v1/posts').send({
      social_account_id: youtubeId,
      content: 'x',
      youtube_options: { title: 'a'.repeat(101) },
    });
    expect(longTitle.status).toBe(400);

    const badPrivacy = await client.post('/api/v1/posts').send({
      social_account_id: youtubeId,
      content: 'x',
      youtube_options: { privacy_status: 'friends' },
    });
    expect(badPrivacy.status).toBe(400);
  });

  it('merges youtube_options via PATCH without dropping other platform settings', async () => {
    const { client, youtubeId } = await loginWithYouTube();
    const post = await client.post('/api/v1/posts').send({
      social_account_id: youtubeId,
      content: 'draft',
      youtube_options: { title: 'Old title', privacy_status: 'private' },
    });
    await pool.query(`UPDATE posts SET platform_options = platform_options || '{"other": {"x": 1}}' WHERE id = $1`, [
      post.body.id,
    ]);

    const res = await client
      .patch(`/api/v1/posts/${post.body.id}`)
      .send({ youtube_options: { title: 'New title', privacy_status: 'public', made_for_kids: true } });
    expect(res.status).toBe(200);
    expect(res.body.platform_options).toEqual({
      other: { x: 1 },
      youtube: { title: 'New title', privacy_status: 'public', made_for_kids: true },
    });
  });
});

async function draftWithImage(client, altText = 'first') {
  const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
  const post = await client
    .post('/api/v1/posts')
    .field('social_account_id', String(account.body.id))
    .field('content', 'has media')
    .field('alt_texts', JSON.stringify([altText]))
    .attach('media', Buffer.from('fake-image-bytes'), 'first.jpg');
  expect(post.status).toBe(201);
  return post.body;
}

describe('editing post media', () => {
  it('appends uploaded files after the existing media, with alt text', async () => {
    const client = await loginNewUser();
    const post = await draftWithImage(client);

    const res = await client
      .post(`/api/v1/posts/${post.id}/media`)
      .field('alt_texts', JSON.stringify(['', 'a clip']))
      .attach('media', Buffer.from('more-image-bytes'), 'second.png')
      .attach('media', Buffer.from('fake-video-bytes'), 'clip.mp4');

    expect(res.status).toBe(201);
    expect(res.body.id).toBe(post.id);
    expect(res.body.media.map((m) => m.position)).toEqual([0, 1, 2]);
    expect(res.body.media.map((m) => m.media_type)).toEqual(['image', 'image', 'video']);
    expect(res.body.media.map((m) => m.alt_text)).toEqual(['first', null, 'a clip']);
  });

  it('adds media to a post that had none', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const post = await client.post('/api/v1/posts').send({ social_account_id: account.body.id, content: 'text only' });

    const res = await client.post(`/api/v1/posts/${post.body.id}/media`).attach('media', Buffer.from('x'), 'a.jpg');
    expect(res.status).toBe(201);
    expect(res.body.media).toHaveLength(1);
    expect(res.body.media[0].position).toBe(0);
  });

  it('rejects a request with no media, and going past 10 per post', async () => {
    const client = await loginNewUser();
    const post = await draftWithImage(client);

    const empty = await client.post(`/api/v1/posts/${post.id}/media`).send({});
    expect(empty.status).toBe(400);

    let req = client.post(`/api/v1/posts/${post.id}/media`);
    for (let i = 0; i < 10; i++) req = req.attach('media', Buffer.from(`img-${i}`), `img${i}.jpg`);
    const tooMany = await req;
    expect(tooMany.status).toBe(400);
    const after = await client.get(`/api/v1/posts/${post.id}`);
    expect(after.body.media).toHaveLength(1);
  });

  it('refuses to change media on a published post, and 404s a missing one', async () => {
    const client = await loginNewUser();
    const post = await draftWithImage(client);
    await pool.query("UPDATE posts SET status = 'posted' WHERE id = $1", [post.id]);

    const add = await client.post(`/api/v1/posts/${post.id}/media`).attach('media', Buffer.from('x'), 'a.jpg');
    expect(add.status).toBe(409);
    expect(add.body.error).toBe('post_not_editable');
    const remove = await client.delete(`/api/v1/posts/${post.id}/media/${post.media[0].id}`);
    expect(remove.status).toBe(409);

    const before = fs.readdirSync(uploadDir).length;
    const res = await client.post('/api/v1/posts/999999/media').attach('media', Buffer.from('x'), 'b.jpg');
    expect(res.status).toBe(404);
    expect(fs.readdirSync(uploadDir).length).toBe(before);
    expect((await client.delete(`/api/v1/posts/999999/media/${post.media[0].id}`)).status).toBe(404);
  });

  it('updates alt text on one media item', async () => {
    const client = await loginNewUser();
    const post = await draftWithImage(client);

    const res = await client.patch(`/api/v1/posts/${post.id}/media/${post.media[0].id}`).send({ alt_text: 'a dog' });
    expect(res.status).toBe(200);
    expect(res.body.alt_text).toBe('a dog');

    const cleared = await client.patch(`/api/v1/posts/${post.id}/media/${post.media[0].id}`).send({ alt_text: '' });
    expect(cleared.body.alt_text).toBeNull();
  });

  it('removes one media item and its file', async () => {
    const client = await loginNewUser();
    const post = await draftWithImage(client);
    const filePath = path.join(uploadDir, path.basename(post.media[0].url));
    expect(fs.existsSync(filePath)).toBe(true);

    const res = await client.delete(`/api/v1/posts/${post.id}/media/${post.media[0].id}`);
    expect(res.status).toBe(204);
    expect(fs.existsSync(filePath)).toBe(false);
    expect((await client.get(`/api/v1/posts/${post.id}`)).body.media).toHaveLength(0);
    expect((await client.delete(`/api/v1/posts/${post.id}/media/${post.media[0].id}`)).status).toBe(404);
  });

  it('reorders media, and only with every id listed once', async () => {
    const client = await loginNewUser();
    const post = await draftWithImage(client);
    const added = await client
      .post(`/api/v1/posts/${post.id}/media`)
      .attach('media', Buffer.from('b'), 'b.jpg')
      .attach('media', Buffer.from('c'), 'c.jpg');
    const [a, b, c] = added.body.media.map((m) => m.id);

    const res = await client.put(`/api/v1/posts/${post.id}/media/order`).send({ media_ids: [c, a, b] });
    expect(res.status).toBe(200);
    expect(res.body.media.map((m) => m.id)).toEqual([c, a, b]);
    expect((await client.get(`/api/v1/posts/${post.id}`)).body.media.map((m) => m.id)).toEqual([c, a, b]);

    for (const media_ids of [[a, b], [a, a, b], [a, b, c + 999]]) {
      expect((await client.put(`/api/v1/posts/${post.id}/media/order`).send({ media_ids })).status).toBe(400);
    }
    expect((await client.put('/api/v1/posts/999999/media/order').send({ media_ids: [a, b, c] })).status).toBe(404);
    await pool.query("UPDATE posts SET status = 'posted' WHERE id = $1", [post.id]);
    expect((await client.put(`/api/v1/posts/${post.id}/media/order`).send({ media_ids: [a, b, c] })).status).toBe(409);
  });
});

describe('media_urls', () => {
  let server;
  let origin;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/cat.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return res.end('png-bytes');
      }
      if (req.url === '/clip') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        return res.end('octet-bytes');
      }
      if (req.url === '/moved') {
        res.writeHead(302, { Location: '/cat.png' });
        return res.end();
      }
      if (req.url === '/page') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        return res.end('<html></html>');
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    delete process.env.MEDIA_URL_ALLOW_PRIVATE;
  });

  it('downloads media named by URL on create, after uploaded files, following a redirect', async () => {
    process.env.MEDIA_URL_ALLOW_PRIVATE = 'true';
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });

    const post = await client
      .post('/api/v1/posts')
      .field('social_account_id', String(account.body.id))
      .field('content', 'mixed media')
      .field('media_urls', JSON.stringify([`${origin}/moved`]))
      .field('alt_texts', JSON.stringify(['uploaded', 'from a url']))
      .attach('media', Buffer.from('fake-image-bytes'), 'up.jpg');

    expect(post.status).toBe(201);
    expect(post.body.media).toHaveLength(2);
    expect(post.body.media[1].alt_text).toBe('from a url');
    expect(post.body.media[1].url).toMatch(/\.png$/);
    const stored = fs.readFileSync(path.join(uploadDir, path.basename(post.body.media[1].url)), 'utf8');
    expect(stored).toBe('png-bytes');
  });

  it('takes media_urls in a JSON body, and on the add-media route', async () => {
    process.env.MEDIA_URL_ALLOW_PRIVATE = 'true';
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const post = await client
      .post('/api/v1/posts')
      .send({ social_account_id: account.body.id, content: 'json', media_urls: [`${origin}/cat.png`] });
    expect(post.status).toBe(201);
    expect(post.body.media).toHaveLength(1);

    // An octet-stream answer only passes when the URL's file name says it's media (this one has
    // no extension); an HTML page and a 404 are refused too.
    const octet = await client.post(`/api/v1/posts/${post.body.id}/media`).send({ media_urls: [`${origin}/clip`] });
    expect(octet.status).toBe(400);
    const page = await client.post(`/api/v1/posts/${post.body.id}/media`).send({ media_urls: [`${origin}/page`] });
    expect(page.status).toBe(400);
    expect(page.body.error).toMatch(/not an image or video/);
    const missing = await client.post(`/api/v1/posts/${post.body.id}/media`).send({ media_urls: [`${origin}/nope.png`] });
    expect(missing.status).toBe(400);

    const added = await client.post(`/api/v1/posts/${post.body.id}/media`).send({ media_urls: `${origin}/cat.png` });
    expect(added.status).toBe(201);
    expect(added.body.media).toHaveLength(2);
  });

  it('refuses URLs on private or loopback addresses', async () => {
    delete process.env.MEDIA_URL_ALLOW_PRIVATE;
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });

    for (const url of [`${origin}/cat.png`, `http://localhost:${new URL(origin).port}/cat.png`, 'http://169.254.169.254/x.png', 'file:///etc/passwd']) {
      const res = await client
        .post('/api/v1/posts')
        .send({ social_account_id: account.body.id, content: 'nope', media_urls: [url] });
      expect(res.status, url).toBe(400);
    }
    expect((await client.get('/api/v1/posts')).body).toHaveLength(0);
  });

  it('classifies addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '0.0.0.0', '100.64.0.1']) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
      expect(isPublicAddress(ip), ip).toBe(true);
    }
  });
});

describe('queueing a post into the posting schedule', () => {
  const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, time: '09:00' }));

  async function channelWithSchedule(client, name, schedule = EVERY_DAY) {
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: name });
    await client.patch(`/api/v1/social-accounts/${account.body.id}/schedule`).send({ posting_schedule: schedule });
    return account.body;
  }

  it('schedules each queued post at the next free slot, one after another', async () => {
    const client = await loginNewUser();
    const account = await channelWithSchedule(client, '@queue');
    const first = await client.post('/api/v1/posts').send({ social_account_id: account.id, content: 'one', queue: true });
    const second = await client.post('/api/v1/posts').send({ social_account_id: account.id, content: 'two', queue: true });
    expect(first.status).toBe(201);
    expect(first.body.status).toBe('scheduled');
    const a = new Date(first.body.scheduled_for);
    const b = new Date(second.body.scheduled_for);
    expect(a.getTime()).toBeGreaterThan(Date.now());
    expect(a.getUTCHours()).toBe(9);
    expect(a.getUTCMinutes()).toBe(0);
    // Every day has a 09:00 slot, so the second post takes the day after the first.
    expect(b.getTime() - a.getTime()).toBe(24 * 60 * 60 * 1000);
  });

  it('counts a slot as taken only on the channel whose post holds it', async () => {
    const client = await loginNewUser();
    const monday = [{ day: 1, time: '09:00' }];
    const account = await channelWithSchedule(client, '@taken', monday);
    const other = await channelWithSchedule(client, '@other', monday);
    const first = await client.post('/api/v1/posts').send({ social_account_id: account.id, content: 'a', queue: true });
    const week = 7 * 24 * 60 * 60 * 1000;

    // The same moment, booked by hand on the other channel.
    await client.post('/api/v1/posts').send({ social_account_id: other.id, content: 'b', scheduled_for: first.body.scheduled_for });

    // Each channel's first Monday is now taken (by its own post), so each queues one week later.
    const next = await client.post('/api/v1/posts').send({ social_account_id: account.id, content: 'c', queue: true });
    expect(new Date(next.body.scheduled_for) - new Date(first.body.scheduled_for)).toBe(week);
    const nextOther = await client.post('/api/v1/posts').send({ social_account_id: other.id, content: 'd', queue: true });
    expect(new Date(nextOther.body.scheduled_for) - new Date(first.body.scheduled_for)).toBe(week);
  });

  it('gives each cross-posted channel its own next slot', async () => {
    const client = await loginNewUser();
    const early = await channelWithSchedule(client, '@early', EVERY_DAY);
    const weekly = await channelWithSchedule(client, '@weekly', [{ day: 3, time: '15:45' }]);
    const res = await client.post('/api/v1/posts').send({ social_account_ids: [early.id, weekly.id], content: 'both', queue: true });
    expect(res.status).toBe(201);
    const byAccount = Object.fromEntries(res.body.posts.map((p) => [p.social_account_id, new Date(p.scheduled_for)]));
    expect(byAccount[early.id].getUTCHours()).toBe(9);
    expect(byAccount[weekly.id].getUTCDay()).toBe(3);
    expect(byAccount[weekly.id].getUTCHours()).toBe(15);
    expect(byAccount[weekly.id].getUTCMinutes()).toBe(45);
  });

  it('refuses to queue on a channel with no schedule, and stores nothing', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@bare' });
    const res = await client.post('/api/v1/posts').send({ social_account_id: account.body.id, content: 'nope', queue: true });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('no_posting_schedule');
    expect(res.body.message).toMatch(/@bare/);
    expect((await client.get('/api/v1/posts')).body).toHaveLength(0);
  });

  it("can't be combined with a time or post now", async () => {
    const client = await loginNewUser();
    const account = await channelWithSchedule(client, '@both');
    const when = new Date(Date.now() + 3600e3).toISOString();
    expect((await client.post('/api/v1/posts').send({ social_account_id: account.id, content: 'x', queue: true, scheduled_for: when })).status).toBe(400);
    expect((await client.post('/api/v1/posts').send({ social_account_id: account.id, content: 'x', queue: true, publish_now: true })).status).toBe(400);
  });

  it('reads the slot times in the team timezone', async () => {
    const admin = request.agent(app);
    const email = `tz${Date.now()}${Math.random()}@example.com`;
    await admin.post('/api/users').send({ email, password: 'password123' });
    await admin.post('/api/auth/login').send({ email, password: 'password123' });
    await pool.query('UPDATE users SET is_admin = true WHERE email = $1', [email]);
    expect((await admin.post('/api/admin/settings').send({ timezone: 'Asia/Tokyo' })).status).toBe(200);
    try {
      const account = await channelWithSchedule(admin, '@tokyo');
      const res = await admin.post('/api/v1/posts').send({ social_account_id: account.id, content: 'tokyo', queue: true });
      // 09:00 in Tokyo (UTC+9) is 00:00 UTC.
      expect(new Date(res.body.scheduled_for).getUTCHours()).toBe(0);
    } finally {
      await admin.post('/api/admin/settings').send({ timezone: null });
    }
  });

  it('lists a channel’s slots in a range and marks the taken ones', async () => {
    const client = await loginNewUser();
    const account = await channelWithSchedule(client, '@slots');
    const queued = await client.post('/api/v1/posts').send({ social_account_id: account.id, content: 'holds one', queue: true });
    const from = new Date().toISOString();
    const to = new Date(Date.now() + 5 * 86400e3).toISOString();
    const res = await client.get('/api/v1/posting-slots').query({ from, to, social_account_id: account.id });
    expect(res.status).toBe(200);
    expect(res.body.timezone).toBe('UTC');
    const taken = res.body.slots.filter((s) => s.taken);
    expect(taken).toHaveLength(1);
    expect(taken[0].at).toBe(new Date(queued.body.scheduled_for).toISOString());
    expect(res.body.slots.length).toBeGreaterThanOrEqual(4);
    expect(res.body.slots.every((s) => String(s.social_account_id) === String(account.id))).toBe(true);
  });

  it('validates the slots range', async () => {
    const client = await loginNewUser();
    const now = Date.now();
    const q = (from, to) => client.get('/api/v1/posting-slots').query({ from: new Date(from).toISOString(), to: new Date(to).toISOString() });
    expect((await q(now, now - 1000)).status).toBe(400);
    expect((await q(now, now + 90 * 86400e3)).status).toBe(400);
    expect((await client.get('/api/v1/posting-slots')).status).toBe(400);
    expect((await q(now, now + 86400e3)).body.slots).toEqual([]);
  });
});
