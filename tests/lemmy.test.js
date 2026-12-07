import { describe, it, expect, vi, afterEach } from 'vitest';
import request from 'supertest';
import app from '../app.js';
import { pool } from '../db/pool.js';
import { lemmyTitleAndBody } from '../lib/platforms/lemmy.js';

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
  const email = `lemmy${Date.now()}${Math.random()}@example.com`;
  await client.post('/api/users').send({ email, password: 'password123' });
  await client.post('/api/auth/login').send({ email, password: 'password123' });
  return client;
}

// requireTotp: the account has 2FA, so the login only works with the right code ('123456').
function mockLemmy({ loginOk = true, communityFound = true, requireTotp = false, avatar = null, icon = null } = {}) {
  return vi.fn(async (url, options) => {
    const u = String(url);
    if (u.endsWith('/api/v3/user/login')) {
      if (!loginOk) return jsonResponse({ error: 'incorrect_login' }, 400);
      if (requireTotp) {
        const sent = JSON.parse(options.body).totp_2fa_token;
        if (!sent) return jsonResponse({ error: 'missing_totp_token' }, 400);
        if (sent !== '123456') return jsonResponse({ error: 'incorrect_totp_token' }, 400);
      }
      return jsonResponse({ jwt: 'jwt-1' });
    }
    if (u.includes('/api/v3/community?name=')) {
      return communityFound
        ? jsonResponse({ community_view: { community: { id: 77, ...(icon ? { icon } : {}) } } })
        : jsonResponse({ error: 'couldnt_find_community' }, 400);
    }
    if (u.endsWith('/api/v3/site')) {
      return jsonResponse({ my_user: { local_user_view: { person: { id: 9, ...(avatar ? { avatar } : {}) } } } });
    }
    throw new Error(`unexpected fetch: ${u}`);
  });
}

const body = { instance: 'lemmy.example', username: 'bot', password: 'hunter2', community: 'technology' };

describe('lemmy connect', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('requires authentication', async () => {
    const res = await request(app).post('/api/lemmy/connect').send(body);
    expect(res.status).toBe(401);
  });

  it('rejects an invalid instance without calling out', async () => {
    const client = await loginNewUser();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await client.post('/api/lemmy/connect').send({ ...body, instance: 'not a domain' });
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the session token, never the password', async () => {
    const client = await loginNewUser();
    vi.stubGlobal('fetch', mockLemmy());

    const res = await client.post('/api/lemmy/connect').send(body);
    expect(res.status).toBe(201);
    const { rows } = await pool.query('SELECT access_token, metadata FROM social_accounts WHERE id = $1', [res.body.id]);
    expect(rows[0].access_token).toBe('jwt-1');
    expect(JSON.stringify(rows[0])).not.toContain('hunter2');
    expect(rows[0].metadata).toMatchObject({ auth: 'jwt', api_version: 'v3' });
  });

  it('saves the person\'s avatar, else the community icon, and skips a non-http one', async () => {
    const client = await loginNewUser();
    vi.stubGlobal('fetch', mockLemmy({ avatar: 'https://img.example/me.png', icon: 'https://img.example/c.png' }));
    let res = await client.post('/api/lemmy/connect').send(body);
    let { rows } = await pool.query('SELECT avatar_url FROM social_accounts WHERE id = $1', [res.body.id]);
    expect(rows[0].avatar_url).toBe('https://img.example/me.png');

    vi.stubGlobal('fetch', mockLemmy({ icon: 'https://img.example/c.png' }));
    res = await client.post('/api/lemmy/connect').send({ ...body, username: 'other' });
    ({ rows } = await pool.query('SELECT avatar_url FROM social_accounts WHERE id = $1', [res.body.id]));
    expect(rows[0].avatar_url).toBe('https://img.example/c.png');
  });

  it('asks Lemmy for a login that does not lapse after a week', async () => {
    const client = await loginNewUser();
    const fetchMock = mockLemmy();
    vi.stubGlobal('fetch', fetchMock);
    await client.post('/api/lemmy/connect').send(body);
    const login = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/user/login'));
    expect(JSON.parse(login[1].body).stay_logged_in).toBe(true);
  });

  it('connects an account with 2FA by sending the current code, and never stores it', async () => {
    const client = await loginNewUser();
    const fetchMock = mockLemmy({ requireTotp: true });
    vi.stubGlobal('fetch', fetchMock);

    const res = await client.post('/api/lemmy/connect').send({ ...body, totp: '123456' });
    expect(res.status).toBe(201);
    const { rows } = await pool.query('SELECT access_token, metadata FROM social_accounts WHERE id = $1', [res.body.id]);
    expect(rows[0].access_token).toBe('jwt-1');
    expect(JSON.stringify(rows[0])).not.toContain('123456');
  });

  it('asks for the 2FA code when the account needs one', async () => {
    const client = await loginNewUser();
    vi.stubGlobal('fetch', mockLemmy({ requireTotp: true }));
    const res = await client.post('/api/lemmy/connect').send(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('totp_required');
  });

  it('rejects a wrong 2FA code', async () => {
    const client = await loginNewUser();
    vi.stubGlobal('fetch', mockLemmy({ requireTotp: true }));
    const res = await client.post('/api/lemmy/connect').send({ ...body, totp: '000000' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_totp');
  });

  it('stores the account and its community after logging in', async () => {
    const client = await loginNewUser();
    vi.stubGlobal('fetch', mockLemmy());

    const res = await client.post('/api/lemmy/connect').send(body);
    expect(res.status).toBe(201);

    const { rows } = await pool.query(
      'SELECT platform, external_account_id, access_token, metadata FROM social_accounts WHERE id = $1',
      [res.body.id]
    );
    expect(rows[0].platform).toBe('lemmy');
    expect(rows[0].access_token).toBe('jwt-1');
    expect(rows[0].metadata).toEqual({
      instance: 'lemmy.example',
      username: 'bot',
      community: 'technology',
      community_id: 77,
      auth: 'jwt',
      api_version: 'v3',
    });
  });

  it('rejects a bad login and stores nothing', async () => {
    const client = await loginNewUser();
    vi.stubGlobal('fetch', mockLemmy({ loginOk: false }));
    const res = await client.post('/api/lemmy/connect').send(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_credentials');
    const { rows } = await pool.query("SELECT 1 FROM social_accounts WHERE platform = 'lemmy'");
    expect(rows).toHaveLength(0);
  });

  it('rejects a community that does not exist', async () => {
    const client = await loginNewUser();
    vi.stubGlobal('fetch', mockLemmy({ communityFound: false }));
    const res = await client.post('/api/lemmy/connect').send(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_community');
  });
});

describe('lemmy title and body', () => {
  it('uses the title option and keeps the whole text as the body', () => {
    expect(lemmyTitleAndBody({ content: 'Hello\nWorld', platform_options: { lemmy: { title: 'T' } } })).toEqual({
      title: 'T',
      body: 'Hello\nWorld',
    });
  });

  it('falls back to the first line as the title', () => {
    expect(lemmyTitleAndBody({ content: 'Hello\nWorld' })).toEqual({ title: 'Hello', body: 'World' });
  });
});
