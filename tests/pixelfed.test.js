import { describe, it, expect, vi, afterEach } from 'vitest';
import request from 'supertest';
import app from '../app.js';
import { pool } from '../db/pool.js';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

async function loginNewUser() {
  const client = request.agent(app);
  const email = `pixelfed${Date.now()}${Math.random()}@example.com`;
  await client.post('/api/users').send({ email, password: 'password123' });
  await client.post('/api/auth/login').send({ email, password: 'password123' });
  return client;
}

function mockPixelfedApi({ accessToken = 'access-1', accountId = '42', username = 'tester' } = {}) {
  return vi.fn(async (url) => {
    const u = String(url);
    if (u.endsWith('/api/v1/apps')) return jsonResponse({ client_id: 'client-1', client_secret: 'secret-1' });
    if (u.endsWith('/oauth/token')) return jsonResponse({ access_token: accessToken });
    if (u.endsWith('/api/v1/accounts/verify_credentials')) {
      return jsonResponse({ id: accountId, username, avatar: 'https://pixelfed.example/a.png' });
    }
    throw new Error(`Unexpected fetch: ${u}`);
  });
}

describe('pixelfed oauth', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('requires authentication', async () => {
    const res = await request(app).get('/api/pixelfed/connect?instance=pixelfed.example');
    expect(res.status).toBe(401);
  });

  it('rejects an invalid server domain', async () => {
    const client = await loginNewUser();
    const res = await client.get('/api/pixelfed/connect').query({ instance: 'not a domain!!' });
    expect(res.status).toBe(400);
  });

  it('registers an app and redirects to the server authorize page', async () => {
    const client = await loginNewUser();
    vi.stubGlobal('fetch', mockPixelfedApi());

    const res = await client.get('/api/pixelfed/connect?instance=pixelfed.example');
    expect(res.status).toBe(302);
    const location = new URL(res.headers.location);
    expect(location.hostname).toBe('pixelfed.example');
    expect(location.pathname).toBe('/oauth/authorize');
    expect(location.searchParams.get('redirect_uri')).toMatch(/\/api\/pixelfed\/callback$/);
  });

  it('completes the callback and stores the account with a server-qualified id', async () => {
    const client = await loginNewUser();
    vi.stubGlobal('fetch', mockPixelfedApi({ accountId: '42', username: 'natew' }));

    const connectRes = await client.get('/api/pixelfed/connect?instance=pixelfed.example');
    const state = new URL(connectRes.headers.location).searchParams.get('state');
    const callbackRes = await client.get(`/api/pixelfed/callback?code=fake&state=${state}`);
    expect(callbackRes.status).toBe(302);

    const { rows } = await pool.query(
      "SELECT display_name, external_account_id, metadata FROM social_accounts WHERE platform = 'pixelfed'"
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].display_name).toBe('@natew@pixelfed.example');
    expect(rows[0].external_account_id).toBe('pixelfed.example:42');
    expect(rows[0].metadata).toEqual({ instance: 'pixelfed.example' });
  });

  it('rejects a callback with a mismatched state', async () => {
    const client = await loginNewUser();
    vi.stubGlobal('fetch', mockPixelfedApi());
    await client.get('/api/pixelfed/connect?instance=pixelfed.example');
    const res = await client.get('/api/pixelfed/callback?code=fake&state=wrong');
    expect(res.status).toBe(400);
  });
});
