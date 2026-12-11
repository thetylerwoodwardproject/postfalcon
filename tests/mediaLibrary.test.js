import { describe, it, expect } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import app from '../app.js';
import { uploadDir } from '../middleware/upload.js';

async function loginNewUser() {
  const client = request.agent(app);
  const email = `lib${Date.now()}${Math.random()}@example.com`;
  await client.post('/api/users').send({ email, password: 'password123' });
  await client.post('/api/auth/login').send({ email, password: 'password123' });
  return client;
}

const onDisk = (url) => fs.existsSync(path.join(uploadDir, path.basename(url)));
const jpg = (client, req) => req.attach('media', Buffer.from('img-bytes'), 'pic.jpg', { contentType: 'image/jpeg' });

describe('media library', () => {
  it('requires authentication', async () => {
    expect((await request(app).get('/api/v1/media-library')).status).toBe(401);
  });

  it('keeps a copy of every file a post uploads', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const post = await jpg(client, client.post('/api/v1/posts').field('social_account_id', String(account.body.id)).field('content', 'with a pic'));
    expect(post.status).toBe(201);

    const list = await client.get('/api/v1/media-library');
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(1);
    const [item] = list.body.items;
    expect(item).toMatchObject({ name: 'pic.jpg', media_type: 'image' });
    // Its own file, so deleting the post can't take it away.
    expect(item.url).not.toBe(post.body.media[0].url);
    expect(onDisk(item.url)).toBe(true);

    await client.delete(`/api/v1/posts/${post.body.id}`);
    expect(onDisk(item.url)).toBe(true);
    expect((await client.get('/api/v1/media-library')).body.total).toBe(1);
  });

  it('uploads straight to the library, then filters, renames and removes', async () => {
    const client = await loginNewUser();
    const up = await client
      .post('/api/v1/media-library')
      .attach('media', Buffer.from('a'), 'beach.jpg', { contentType: 'image/jpeg' })
      .attach('media', Buffer.from('b'), 'intro.mp4', { contentType: 'video/mp4' });
    expect(up.status).toBe(201);
    expect(up.body.items).toHaveLength(2);

    expect((await client.get('/api/v1/media-library?type=video')).body.items.map((i) => i.name)).toEqual(['intro.mp4']);
    expect((await client.get('/api/v1/media-library?q=BEA')).body.items.map((i) => i.name)).toEqual(['beach.jpg']);
    expect((await client.get('/api/v1/media-library?q=%25')).body.total).toBe(0);

    const beach = up.body.items.find((i) => i.name === 'beach.jpg');
    const patched = await client.patch(`/api/v1/media-library/${beach.id}`).send({ name: 'Beach day', alt_text: 'A sandy beach' });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ name: 'Beach day', alt_text: 'A sandy beach' });
    expect((await client.patch(`/api/v1/media-library/${beach.id}`).send({})).status).toBe(400);

    expect((await client.delete(`/api/v1/media-library/${beach.id}`)).status).toBe(204);
    expect(onDisk(beach.url)).toBe(false);
    expect((await client.delete(`/api/v1/media-library/${beach.id}`)).status).toBe(404);
  });

  it('rejects an upload with no files', async () => {
    const client = await loginNewUser();
    expect((await client.post('/api/v1/media-library')).status).toBe(400);
  });

  it('attaches library items to a new post as copies, in order, with their alt text', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const up = await client.post('/api/v1/media-library').attach('media', Buffer.from('a'), 'a.jpg', { contentType: 'image/jpeg' });
    const item = up.body.items[0];
    await client.patch(`/api/v1/media-library/${item.id}`).send({ alt_text: 'from the library' });

    const post = await client
      .post('/api/v1/posts')
      .field('social_account_id', String(account.body.id))
      .field('content', 'reuse')
      .field('library_media_ids', JSON.stringify([item.id]));
    expect(post.status).toBe(201);
    expect(post.body.media).toHaveLength(1);
    expect(post.body.media[0].alt_text).toBe('from the library');
    expect(post.body.media[0].url).not.toBe(item.url);
    expect(onDisk(post.body.media[0].url)).toBe(true);

    // Reusing doesn't add a second library entry.
    expect((await client.get('/api/v1/media-library')).body.total).toBe(1);

    // Removing it from the library leaves the post's copy alone.
    await client.delete(`/api/v1/media-library/${item.id}`);
    expect(onDisk(post.body.media[0].url)).toBe(true);
  });

  it('gives every channel of a cross-post its own copy of a library item', async () => {
    const client = await loginNewUser();
    const a = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@a' });
    const b = await client.post('/api/v1/social-accounts').send({ platform: 'mastodon', display_name: '@b' });
    const up = await client.post('/api/v1/media-library').attach('media', Buffer.from('a'), 'a.jpg', { contentType: 'image/jpeg' });
    const res = await client
      .post('/api/v1/posts')
      .send({ social_account_ids: [a.body.id, b.body.id], content: 'both', library_media_ids: [up.body.items[0].id] });
    expect(res.status).toBe(201);
    const urls = res.body.posts.map((p) => p.media[0].url);
    expect(new Set(urls).size).toBe(2);
    urls.forEach((u) => expect(onDisk(u)).toBe(true));
  });

  it('adds library items to an existing post and enforces the 10 file limit', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const post = await client.post('/api/v1/posts').send({ social_account_id: account.body.id, content: 'later' });
    const up = await client.post('/api/v1/media-library').attach('media', Buffer.from('a'), 'a.jpg', { contentType: 'image/jpeg' });

    const added = await client.post(`/api/v1/posts/${post.body.id}/media`).send({ library_media_ids: [up.body.items[0].id] });
    expect(added.status).toBe(201);
    expect(added.body.media).toHaveLength(1);

    const tooMany = await client.post(`/api/v1/posts/${post.body.id}/media`).send({ library_media_ids: Array(10).fill(up.body.items[0].id) });
    expect(tooMany.status).toBe(400);
  });

  it('rejects a library id that does not exist, without leaving the upload behind', async () => {
    const client = await loginNewUser();
    const account = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@me' });
    const before = fs.readdirSync(uploadDir).length;
    const res = await jpg(
      client,
      client.post('/api/v1/posts').field('social_account_id', String(account.body.id)).field('content', 'x').field('library_media_ids', '[999999]')
    );
    expect(res.status).toBe(400);
    expect(fs.readdirSync(uploadDir).length).toBe(before);
  });
});
