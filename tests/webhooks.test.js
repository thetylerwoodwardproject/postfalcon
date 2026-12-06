import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../app.js';
import { pool } from '../db/pool.js';

async function loginNewUser() {
  const client = request.agent(app);
  const email = `wh${Date.now()}${Math.random()}@example.com`;
  await client.post('/api/users').send({ email, password: 'password123' });
  await client.post('/api/auth/login').send({ email, password: 'password123' });
  const { rows } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
  return { client, userId: rows[0].id };
}

describe('webhooks API', () => {
  it('requires authentication', async () => {
    const res = await request(app).get('/api/v1/webhooks');
    expect(res.status).toBe(401);
  });

  it('lets a user register, list, and delete a webhook', async () => {
    const { client } = await loginNewUser();

    const created = await client
      .post('/api/v1/webhooks')
      .send({ url: 'https://example.com/hooks/postcaster' });
    expect(created.status).toBe(201);
    expect(created.body.secret).toMatch(/^whsec_/);
    expect(created.body.url).toBe('https://example.com/hooks/postcaster');
    expect(created.body.events).toEqual(['post.published', 'post.failed']);

    const list = await client.get('/api/v1/webhooks');
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].secret).toBeUndefined(); // only returned on creation

    const del = await client.delete(`/api/v1/webhooks/${created.body.id}`);
    expect(del.status).toBe(204);

    const after = await client.get('/api/v1/webhooks');
    expect(after.body).toHaveLength(0);
  });

  it('accepts a custom events subset', async () => {
    const { client } = await loginNewUser('pro');
    const res = await client
      .post('/api/v1/webhooks')
      .send({ url: 'https://example.com/only-failures', events: ['post.failed'] });
    expect(res.status).toBe(201);
    expect(res.body.events).toEqual(['post.failed']);
  });

  it('rejects a non-https url', async () => {
    const { client } = await loginNewUser();
    const res = await client.post('/api/v1/webhooks').send({ url: 'http://example.com/insecure' });
    expect(res.status).toBe(400);
  });

  it('rejects an unknown event name', async () => {
    const { client } = await loginNewUser();
    const res = await client
      .post('/api/v1/webhooks')
      .send({ url: 'https://example.com/x', events: ['post.exploded'] });
    expect(res.status).toBe(400);
  });

  it("shares webhooks with the team; only a manager changes them", async () => {
    const { client: a } = await loginNewUser();
    const created = await a.post('/api/v1/webhooks').send({ url: 'https://example.com/team' });
    const { client: b } = await loginNewUser();
    await pool.query("UPDATE users SET role = 'editor' WHERE id = (SELECT max(id) FROM users)");

    expect((await b.get('/api/v1/webhooks')).body.map((w) => w.url)).toEqual(['https://example.com/team']);
    expect((await b.delete(`/api/v1/webhooks/${created.body.id}`)).status).toBe(403);
    expect((await b.post('/api/v1/webhooks').send({ url: 'https://example.com/b' })).status).toBe(403);
    expect((await a.delete(`/api/v1/webhooks/${created.body.id}`)).status).toBe(204);
  });
});
