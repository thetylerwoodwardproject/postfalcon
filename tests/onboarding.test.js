import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../app.js';
import { pool } from '../db/pool.js';

async function loginNewUser() {
  const client = request.agent(app);
  const email = `onb${Date.now()}${Math.random()}@example.com`;
  await client.post('/api/users').send({ email, password: 'password123' });
  await client.post('/api/auth/login').send({ email, password: 'password123' });
  const { rows } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
  return { client, userId: rows[0].id };
}

async function addAccount(client) {
  const res = await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@onb' });
  return res.body.id;
}

describe('"Get started" checklist', () => {
  it('starts with nothing done and shows', async () => {
    const { client } = await loginNewUser();
    const res = await client.get('/api/onboarding');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ account: false, post: false, agent: false, complete: false, show: true });
    expect(res.body.quickPlatforms).toEqual(expect.arrayContaining(['Mastodon', 'Bluesky', 'Telegram']));

  });

  it('ticks steps off from what the user has done; a draft is not a scheduled post', async () => {
    const { client, userId } = await loginNewUser();
    const accountId = await addAccount(client);
    expect((await client.get('/api/onboarding')).body).toMatchObject({ account: true, post: false, show: true });

    await pool.query("INSERT INTO posts (user_id, social_account_id, content, status) VALUES ($1, $2, 'draft', 'draft')", [
      userId,
      accountId,
    ]);
    expect((await client.get('/api/onboarding')).body.post).toBe(false);

    await pool.query(
      "INSERT INTO posts (user_id, social_account_id, content, status, scheduled_for) VALUES ($1, $2, 'go', 'scheduled', now() + interval '1 day')",
      [userId, accountId]
    );
    const done = (await client.get('/api/onboarding')).body;
    expect(done).toMatchObject({ account: true, post: true, complete: true, show: false });
  });

  it('notes an AI assistant once there is an API token', async () => {
    const { client } = await loginNewUser();
    await client.post('/api/auth/api-token');
    expect((await client.get('/api/onboarding')).body.agent).toBe(true);
  });

  it('stays closed once dismissed', async () => {
    const { client } = await loginNewUser();
    expect((await client.post('/api/onboarding/dismiss')).status).toBe(204);
    expect((await client.get('/api/onboarding')).body).toMatchObject({ dismissed: true, show: false });
  });

  it('is only for signed-in users', async () => {
    expect((await request(app).get('/api/onboarding')).status).toBe(401);
  });
});

describe('"Finish setting up your server" checklist', () => {
  it('shows admins what a fresh self-hosted install still needs, and only admins', async () => {
    await pool.query("DELETE FROM instance_settings WHERE key = 'signup_mode'");
    const { client, userId } = await loginNewUser();
    expect((await client.post('/api/onboarding/admin/dismiss')).status).toBe(404);
    expect((await client.get('/api/onboarding')).body.adminSetup).toBeNull();

    await pool.query('UPDATE users SET is_admin = true WHERE id = $1', [userId]);
    const { adminSetup } = (await client.get('/api/onboarding')).body;
    expect(adminSetup).toMatchObject({ show: true, dismissed: false });
    expect(adminSetup.steps).toContainEqual({ id: 'signups', done: false });

    // Choosing a sign-up mode ticks that step off.
    await client.post('/api/admin/signups').send({ mode: 'invite' });
    expect((await client.get('/api/onboarding')).body.adminSetup.steps).toContainEqual({ id: 'signups', done: true });
    await pool.query("DELETE FROM instance_settings WHERE key = 'signup_mode'");
  });

  it('stays closed once an admin dismisses it', async () => {
    const { client, userId } = await loginNewUser();
    await pool.query('UPDATE users SET is_admin = true WHERE id = $1', [userId]);
    expect((await client.post('/api/onboarding/admin/dismiss')).status).toBe(204);
    expect((await client.get('/api/onboarding')).body.adminSetup).toMatchObject({ dismissed: true, show: false });
  });
});
