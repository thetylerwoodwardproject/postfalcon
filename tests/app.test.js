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

  it('serves the built app for a page that moved to React, uncached', async () => {
    const client = await signupAndLogin('spa@example.com');
    const res = await client.get('/settings');
    expect(res.status).toBe(200);
    expect(res.text).toContain('<div id="root">');
    expect(res.headers['cache-control']).toBe('no-cache');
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

  it("keeps the EJS page when there's no build", async () => {
    process.env.WEB_APP_DIST = path.join(dist, 'missing');
    try {
      const client = await signupAndLogin('no-spa@example.com');
      const res = await client.get('/settings');
      expect(res.text).toContain('API access for agents');
    } finally {
      process.env.WEB_APP_DIST = dist;
    }
  });
});
