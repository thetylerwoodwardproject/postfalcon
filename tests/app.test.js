import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import http from 'node:http';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import app from '../app.js';
import { pool } from '../db/pool.js';
import { clearLinkPreviewCache, parseLinkPreview } from '../lib/linkPreview.js';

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
    expect(res.body.siteName).toBe('Postcaster');
    expect(res.body.domain).toBe(new URL(process.env.BASE_URL).host);
    expect(res.body.logoUrl).toBeNull();
    // Nothing about plans or billing any more.
    expect(res.body).not.toHaveProperty('billingEnabled');
    expect(res.body).not.toHaveProperty('planBanner');
  });

  it('shows the admin flag to an admin', async () => {
    const client = await signupAndLogin('bootstrap-admin@example.com');
    await pool.query("UPDATE users SET is_admin = true WHERE email = 'bootstrap-admin@example.com'");
    const res = await client.get('/api/app/bootstrap');
    expect(res.body.user.isAdmin).toBe(true);
  });
});

describe('GET /api/app/link-preview', () => {
  let server;
  let base;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/moved') {
        res.writeHead(301, { Location: '/episode' });
        return res.end();
      }
      if (req.url === '/episode') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(`<!doctype html><html><head>
          <title>Fallback title</title>
          <meta property="og:title" content="How radio gets audio to the tower &amp; back">
          <meta content="Lit vs. dark fiber." property="og:description">
          <meta property="og:site_name" content="ID10T Techcast">
          <meta property="og:image" content="/art.jpg">
          <meta name="twitter:card" content="summary_large_image">
          </head><body>${'x'.repeat(2000)}</body></html>`);
      }
      if (req.url === '/file.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return res.end('png');
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));
  afterEach(() => {
    delete process.env.MEDIA_URL_ALLOW_PRIVATE;
    clearLinkPreviewCache();
  });

  it('needs a login and a real http(s) URL', async () => {
    expect((await request(app).get('/api/app/link-preview').query({ url: 'https://example.com' })).status).toBe(401);
    const client = await signupAndLogin('linkpreview-bad@example.com');
    expect((await client.get('/api/app/link-preview').query({ url: 'ftp://example.com/a' })).status).toBe(400);
    expect((await client.get('/api/app/link-preview')).status).toBe(400);
  });

  it("reads the page's card, following a redirect", async () => {
    process.env.MEDIA_URL_ALLOW_PRIVATE = 'true';
    const client = await signupAndLogin('linkpreview@example.com');
    const res = await client.get('/api/app/link-preview').query({ url: `${base}/moved` });
    expect(res.status).toBe(200);
    expect(res.body.preview).toEqual({
      url: `${base}/episode`,
      domain: '127.0.0.1',
      siteName: 'ID10T Techcast',
      title: 'How radio gets audio to the tower & back',
      description: 'Lit vs. dark fiber.',
      image: `${base}/art.jpg`,
      largeImage: true,
    });
  });

  it('answers null for a page with no card, a non-page and a private address', async () => {
    const client = await signupAndLogin('linkpreview-none@example.com');
    // Private addresses are refused unless MEDIA_URL_ALLOW_PRIVATE is on.
    expect((await client.get('/api/app/link-preview').query({ url: `${base}/episode` })).body).toEqual({ preview: null });
    clearLinkPreviewCache();
    process.env.MEDIA_URL_ALLOW_PRIVATE = 'true';
    expect((await client.get('/api/app/link-preview').query({ url: `${base}/file.png` })).body).toEqual({ preview: null });
    expect((await client.get('/api/app/link-preview').query({ url: `${base}/missing` })).body).toEqual({ preview: null });
  });

  it('falls back to <title> and the description tag, and reads attributes in any order', () => {
    const card = parseLinkPreview(
      `<head><title> Plain &#8211; page </title><meta name='description' content='About it'></head>`,
      'https://www.example.com/a'
    );
    expect(card).toMatchObject({ domain: 'example.com', title: 'Plain – page', description: 'About it', image: null, largeImage: false });
  });
});

describe('link preview text', () => {
  it('cleans up text a site escaped twice', () => {
    const card = parseLinkPreview(
      `<head><meta property="og:title" content="Radio &amp;#39;s tower"><meta property="og:description" content="most stations&amp;#39; audio"></head>`,
      'https://example.com/a'
    );
    expect(card.title).toBe("Radio 's tower");
    expect(card.description).toBe("most stations' audio");
  });
});

describe('GET /api/app/connect-options', () => {
  it("lists the platforms this server offers", async () => {
    const client = await signupAndLogin('connect-options@example.com');
    const res = await client.get('/api/app/connect-options');
    expect(res.status).toBe(200);
    const ids = res.body.platforms.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining(['mastodon', 'bluesky', 'telegram', 'youtube', 'tiktok']));
    expect(res.body.enabledIds).toEqual(expect.arrayContaining(['mastodon', 'youtube']));
    // Nothing secret in the platform entries: just what the connect buttons need.
    expect(Object.keys(res.body.platforms[0]).sort()).toEqual(
      expect.arrayContaining(['id', 'label', 'color', 'status', 'connect'])
    );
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

// Nothing is sold any more: the old pricing page sends people to sign up, or into the app.
describe('GET /pricing', () => {
  it('redirects to sign-up, or to the app when logged in', async () => {
    const out = await request(app).get('/pricing');
    expect(out.status).toBe(301);
    expect(out.headers.location).toBe('/signup');
    const client = await signupAndLogin('pricing-redirect@example.com');
    expect((await client.get('/pricing')).headers.location).toBe('/dashboard');
  });

  it('leaves billing out of the public pages', async () => {
    for (const path of ['/', '/signup', '/terms', '/privacy', '/api-docs']) {
      const res = await request(app).get(path);
      expect(res.status, path).toBe(200);
      expect(res.text, path).not.toMatch(/\/pricing|free trial|Stripe/i);
    }
  });
});
