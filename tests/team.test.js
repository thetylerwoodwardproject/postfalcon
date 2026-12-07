import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../app.js';
import { pool } from '../db/pool.js';
import { deleteUserAccount } from '../lib/accounts.js';

// One shared team per server, roles from lib/roles.js. tests/setup.js makes open sign-ups join
// as managers; these tests set each person's role themselves.
async function member(role, email = `team${Date.now()}${Math.random()}@example.com`) {
  const client = request.agent(app);
  await client.post('/api/users').send({ email, password: 'password123' });
  await client.post('/api/auth/login').send({ email, password: 'password123' });
  if (role === 'admin') await pool.query('UPDATE users SET is_admin = true WHERE email = $1', [email]);
  else await pool.query('UPDATE users SET role = $2 WHERE email = $1', [email, role]);
  const { rows } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
  return { client, id: Number(rows[0].id), email };
}

async function teamAccount(client) {
  return (await client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@team' })).body;
}

describe('roles on the API', () => {
  it('lets a viewer read the team calendar but change nothing', async () => {
    const manager = await member('manager');
    const account = await teamAccount(manager.client);
    const post = (await manager.client.post('/api/v1/posts').send({ social_account_id: account.id, content: 'hi' })).body;
    const viewer = await member('viewer');

    expect((await viewer.client.get('/api/v1/posts')).body).toHaveLength(1);
    expect((await viewer.client.get('/api/v1/analytics/summary')).status).toBe(200);
    const create = await viewer.client.post('/api/v1/posts').send({ social_account_id: account.id, content: 'no' });
    expect(create.status).toBe(403);
    expect(create.body.message).toMatch(/Viewer/);
    expect((await viewer.client.patch(`/api/v1/posts/${post.id}`).send({ content: 'no' })).status).toBe(403);
    expect((await viewer.client.delete(`/api/v1/posts/${post.id}`)).status).toBe(403);
    expect((await viewer.client.get('/api/app/bootstrap')).body.user.role).toBe('viewer');
  });

  it("lets an editor write and publish, but not connect accounts or manage the team", async () => {
    const manager = await member('manager');
    const account = await teamAccount(manager.client);
    const editor = await member('editor');

    const post = await editor.client
      .post('/api/v1/posts')
      .send({ social_account_id: account.id, content: 'by the editor', scheduled_for: new Date(Date.now() + 3600e3).toISOString() });
    expect(post.status).toBe(201);
    expect((await editor.client.post('/api/v1/social-accounts').send({ platform: 'twitter', display_name: '@x' })).status).toBe(403);
    expect((await editor.client.post('/api/telegram/connect').send({ bot_token: '1:a', chat_id: '@c' })).status).toBe(403);
    expect((await editor.client.get('/api/team')).status).toBe(403);
    expect((await editor.client.get('/team')).headers.location).toBe('/dashboard');
  });

  it('hides the get-started checklist from a viewer', async () => {
    const viewer = await member('viewer');
    expect((await viewer.client.get('/api/onboarding')).body.show).toBe(false);
  });
});

describe('team page', () => {
  it('lists members with their roles, and what the caller may change', async () => {
    const admin = await member('admin');
    const manager = await member('manager');
    const editor = await member('editor');

    const res = await manager.client.get('/api/team');
    expect(res.status).toBe(200);
    expect(res.body.me).toEqual({ id: manager.id, role: 'manager', grantable: ['viewer', 'editor'] });
    const byId = Object.fromEntries(res.body.members.map((m) => [m.id, m]));
    expect(byId[admin.id]).toMatchObject({ role: 'admin', editable: false });
    expect(byId[manager.id]).toMatchObject({ role: 'manager', editable: false });
    expect(byId[editor.id]).toMatchObject({ role: 'editor', editable: true });
    expect((await manager.client.get('/team')).status).toBe(200);
  });

  it('lets a manager switch people between viewer and editor, and no further', async () => {
    const manager = await member('manager');
    const editor = await member('editor');
    const other = await member('manager');

    const down = await manager.client.patch(`/api/team/members/${editor.id}`).send({ role: 'viewer' });
    expect(down.status).toBe(200);
    expect(down.body.role).toBe('viewer');
    expect((await manager.client.patch(`/api/team/members/${editor.id}`).send({ role: 'manager' })).status).toBe(403);
    expect((await manager.client.patch(`/api/team/members/${other.id}`).send({ role: 'viewer' })).status).toBe(403);
    expect((await manager.client.patch(`/api/team/members/${manager.id}`).send({ role: 'editor' })).status).toBe(409);
  });

  it('lets an admin hand out any role, admin included, but not change their own', async () => {
    const admin = await member('admin');
    const editor = await member('editor');

    const up = await admin.client.patch(`/api/team/members/${editor.id}`).send({ role: 'admin' });
    expect(up.body.role).toBe('admin');
    const back = await admin.client.patch(`/api/team/members/${editor.id}`).send({ role: 'manager' });
    expect(back.body.role).toBe('manager');
    const { rows } = await pool.query('SELECT is_admin, role FROM users WHERE id = $1', [editor.id]);
    expect(rows[0]).toEqual({ is_admin: false, role: 'manager' });
    expect((await admin.client.patch(`/api/team/members/${admin.id}`).send({ role: 'viewer' })).status).toBe(409);
  });

  it('creates invite links that carry a role; only an admin invites a manager', async () => {
    const manager = await member('manager');
    const res = await manager.client.post('/api/team/invites').send({ note: 'Sam', role: 'editor' });
    expect(res.status).toBe(201);
    expect(res.body.role).toBe('editor');
    expect((await manager.client.post('/api/team/invites').send({ role: 'manager' })).status).toBe(403);

    const token = new URL(res.body.url).searchParams.get('invite');
    await request(app).post('/api/users').send({ email: 'sam@example.com', password: 'password123', invite: token });
    const { rows } = await pool.query("SELECT role FROM users WHERE email = 'sam@example.com'");
    expect(rows[0].role).toBe('editor');
  });

  it('is session only', async () => {
    const manager = await member('manager');
    const token = (await manager.client.post('/api/auth/api-token')).body.token;
    expect((await request(app).get('/api/team').set('Authorization', `Bearer ${token}`)).status).toBe(401);
  });
});

describe('joining and leaving the team', () => {
  it('makes open sign-ups viewers unless an admin picks another role', async () => {
    await pool.query("DELETE FROM instance_settings WHERE key = 'signup_role'");
    try {
      await request(app).post('/api/users').send({ email: 'first@example.com', password: 'password123' });
      await request(app).post('/api/users').send({ email: 'stranger@example.com', password: 'password123' });
      const { rows } = await pool.query("SELECT role FROM users WHERE email = 'stranger@example.com'");
      expect(rows[0].role).toBe('viewer');
    } finally {
      await pool.query(`INSERT INTO instance_settings (key, value) VALUES ('signup_role', '"manager"') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    }
  });

  it("hands a deleted member's posts, accounts and webhooks to the team", async () => {
    const admin = await member('admin');
    const leaver = await member('manager');
    const account = await teamAccount(leaver.client);
    await leaver.client.post('/api/v1/posts').send({ social_account_id: account.id, content: 'still ours' });
    await leaver.client.post('/api/v1/webhooks').send({ url: 'https://example.com/hook' });

    await deleteUserAccount(leaver.id);
    const posts = (await admin.client.get('/api/v1/posts')).body;
    expect(posts.map((p) => [p.content, Number(p.user_id)])).toEqual([['still ours', admin.id]]);
    expect((await admin.client.get('/api/v1/social-accounts')).body).toHaveLength(1);
    expect((await admin.client.get('/api/v1/webhooks')).body).toHaveLength(1);
  });

  it('keeps one row per social account when a second person reconnects it', async () => {
    const a = await member('manager');
    const b = await member('manager');
    for (const client of [a.client, b.client]) {
      await pool.query(
        `INSERT INTO social_accounts (user_id, platform, display_name, external_account_id, access_token)
         VALUES ($1, 'bluesky', '@same', 'did:plc:same', 'x')
         ON CONFLICT (platform, external_account_id) DO UPDATE SET access_token = 'fresh'`,
        [client === a.client ? a.id : b.id]
      );
    }
    const { rows } = await pool.query("SELECT user_id, access_token FROM social_accounts WHERE external_account_id = 'did:plc:same'");
    expect(rows).toEqual([{ user_id: String(a.id), access_token: 'fresh' }]);
  });
});

describe('roles and posting schedules', () => {
  it('lets only a manager set a schedule, an editor queue against it, and a viewer read the slots', async () => {
    const manager = await member('manager');
    const account = await teamAccount(manager.client);
    const everyDay = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, time: '09:00' }));
    expect((await manager.client.patch(`/api/v1/social-accounts/${account.id}/schedule`).send({ posting_schedule: everyDay })).status).toBe(200);

    const editor = await member('editor');
    expect((await editor.client.patch(`/api/v1/social-accounts/${account.id}/schedule`).send({ posting_schedule: [] })).status).toBe(403);
    const queued = await editor.client.post('/api/v1/posts').send({ social_account_id: account.id, content: 'queued by an editor', queue: true });
    expect(queued.status).toBe(201);
    expect(queued.body.status).toBe('scheduled');

    const viewer = await member('viewer');
    const from = new Date().toISOString();
    const to = new Date(Date.now() + 3 * 86400e3).toISOString();
    const slots = await viewer.client.get('/api/v1/posting-slots').query({ from, to });
    expect(slots.status).toBe(200);
    expect(slots.body.slots.length).toBeGreaterThanOrEqual(2);
    expect((await viewer.client.post('/api/v1/posts').send({ social_account_id: account.id, content: 'no', queue: true })).status).toBe(403);
  });
});
