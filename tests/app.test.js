import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import app from '../app.js';
import { pool } from '../db/pool.js';

async function signupAndLogin(email) {
  const client = request.agent(app);
  await client.post('/api/users').send({ email, password: 'password123' });
  await client.post('/api/auth/login').send({ email, password: 'password123' });
  return client;
}

describe('GET /api/app/bootstrap', () => {
  it('needs a login', async () => {
    const res = await request(app).get('/api/app/bootstrap');
    expect(res.status).toBe(401);
  });

  it("returns the signed-in user's own details and the instance's look", async () => {
    const client = await signupAndLogin('bootstrap@example.com');
    const res = await client.get('/api/app/bootstrap');
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      email: 'bootstrap@example.com',
      emailVerified: false,
      isAdmin: false,
      hasPassword: true,
      hasGoogle: false,
    });
    expect(res.body.user.createdAt).toBeTruthy();
    expect(res.body.siteName).toBe('Postfalcon');
    expect(res.body.domain).toBe(new URL(process.env.BASE_URL).host);
    expect(res.body.logoUrl).toBeNull();
    // The suite runs self-hosted (no Stripe key): no billing, so no plan banner either.
    expect(res.body.billingEnabled).toBe(false);
    expect(res.body.planBanner).toBeNull();
  });

  it('shows the admin flag to an admin', async () => {
    const client = await signupAndLogin('bootstrap-admin@example.com');
    await pool.query("UPDATE users SET is_admin = true WHERE email = 'bootstrap-admin@example.com'");
    const res = await client.get('/api/app/bootstrap');
    expect(res.body.user.isAdmin).toBe(true);
  });
});

describe('GET /api/app/connect-options', () => {
  it("lists the platforms this server offers, none locked on a self-hosted server", async () => {
    const client = await signupAndLogin('connect-options@example.com');
    const res = await client.get('/api/app/connect-options');
    expect(res.status).toBe(200);
    const ids = res.body.platforms.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining(['mastodon', 'bluesky', 'telegram', 'youtube', 'tiktok']));
    expect(res.body.enabledIds).toEqual(expect.arrayContaining(['mastodon', 'youtube']));
    expect(res.body.lockedIds).toEqual([]);
    // Nothing secret in the platform entries: just what the connect buttons need.
    expect(Object.keys(res.body.platforms[0]).sort()).toEqual(
      expect.arrayContaining(['id', 'label', 'color', 'status', 'connect'])
    );
  });

  it('locks the paid platforms for an account without a plan when billing is on', async () => {
    const client = await signupAndLogin('connect-options-free@example.com');
    await pool.query("UPDATE users SET plan_status = 'incomplete' WHERE email = 'connect-options-free@example.com'");
    process.env.STRIPE_SECRET_KEY = 'sk_test_connect_options';
    try {
      const res = await client.get('/api/app/connect-options');
      expect(res.body.lockedIds).toEqual(expect.arrayContaining(['youtube', 'tiktok']));
      expect(res.body.lockedIds).not.toContain('mastodon');
    } finally {
      delete process.env.STRIPE_SECRET_KEY;
    }
  });

  it('needs a login', async () => {
    expect((await request(app).get('/api/app/connect-options')).status).toBe(401);
  });
});

describe('serving the React front end', () => {
  const saved = process.env.WEB_APP_DIST;
  let dist;

  beforeAll(() => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-web-'));
    fs.mkdirSync(path.join(dist, 'app-assets'));
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><div id="root"></div>');
    fs.writeFileSync(path.join(dist, 'app-assets', 'main-abc123.js'), 'console.log(1)');
    process.env.WEB_APP_DIST = dist;
  });

  afterAll(() => {
    process.env.WEB_APP_DIST = saved;
    fs.rmSync(dist, { recursive: true, force: true });
  });

  it('serves the built app for each page that moved to React, uncached', async () => {
    const client = await signupAndLogin('spa@example.com');
    for (const page of ['/dashboard', '/settings', '/accounts', '/analytics']) {
      const res = await client.get(page);
      expect(res.status).toBe(200);
      expect(res.text).toContain('<div id="root">');
      expect(res.headers['cache-control']).toBe('no-cache');
    }
  });

  it('serves the admin pages to an admin only', async () => {
    const admin = await signupAndLogin('spa-admin@example.com');
    await pool.query("UPDATE users SET is_admin = true WHERE email = 'spa-admin@example.com'");
    const other = await signupAndLogin('spa-other@example.com');
    for (const page of ['/admin/overview', '/admin/team', '/admin/platforms', '/admin/settings', '/admin/activity']) {
      const res = await admin.get(page);
      expect(res.status).toBe(200);
      expect(res.text).toContain('<div id="root">');
      expect((await other.get(page)).status).toBe(404);
      expect((await request(app).get(page)).status).toBe(404);
    }
  });

  it('still sends a logged-out visitor to /login', async () => {
    const res = await request(app).get('/settings');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/login');
  });

  it('serves hashed assets with a long cache', async () => {
    const res = await request(app).get('/app-assets/main-abc123.js');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('immutable');
  });

  it("says how to build the front end when there's no build", async () => {
    process.env.WEB_APP_DIST = path.join(dist, 'missing');
    try {
      const client = await signupAndLogin('no-spa@example.com');
      const res = await client.get('/settings');
      expect(res.status).toBe(503);
      expect(res.text).toContain('npm run build');
    } finally {
      process.env.WEB_APP_DIST = dist;
    }
  });
});
