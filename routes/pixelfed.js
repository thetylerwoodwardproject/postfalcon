import { Router } from 'express';
import crypto from 'node:crypto';
import { pool } from '../db/pool.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { sanitizeUrl } from '../lib/url.js';
import { logProductEvent } from '../lib/activityLog.js';

const router = Router();

// Pixelfed uses the Mastodon client API (dynamic app registration per server + OAuth 2), so
// this mirrors routes/mastodon.js and shares its mastodon_apps table (keyed by hostname; one
// hostname is never both a Mastodon and a Pixelfed server). An admin can switch OAuth off on
// a Pixelfed server, in which case /api/v1/apps answers 404.

const INSTANCE_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;

function normalizeInstance(raw) {
  if (!raw) return null;
  const stripped = String(raw).trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  return INSTANCE_RE.test(stripped) ? stripped.toLowerCase() : null;
}

function redirectUri() {
  return `${process.env.BASE_URL}/api/pixelfed/callback`;
}

async function getOrRegisterApp(instance) {
  const existing = await pool.query('SELECT client_id, client_secret FROM mastodon_apps WHERE instance = $1', [
    instance,
  ]);
  if (existing.rows.length > 0) return existing.rows[0];

  const res = await fetch(`https://${instance}/api/v1/apps`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Postcaster',
      redirect_uris: redirectUri(),
      scopes: 'read write',
      website: process.env.BASE_URL,
    }),
  });
  if (!res.ok) {
    throw new Error(`Failed to register app on ${instance} (status ${res.status})`);
  }
  const app = await res.json();
  await pool.query(
    `INSERT INTO mastodon_apps (instance, client_id, client_secret) VALUES ($1, $2, $3)
     ON CONFLICT (instance) DO NOTHING`,
    [instance, app.client_id, app.client_secret]
  );
  return { client_id: app.client_id, client_secret: app.client_secret };
}

router.get(
  '/connect',
  asyncHandler(async (req, res) => {
    const instance = normalizeInstance(req.query.instance);
    if (!instance) {
      return res.status(400).send('Enter a valid Pixelfed server domain, e.g. pixelfed.social');
    }

    const app = await getOrRegisterApp(instance);
    const state = crypto.randomBytes(16).toString('hex');
    req.session.pixelfedOAuth = { state, instance };

    const authorizeUrl = new URL(`https://${instance}/oauth/authorize`);
    authorizeUrl.searchParams.set('client_id', app.client_id);
    authorizeUrl.searchParams.set('redirect_uri', redirectUri());
    authorizeUrl.searchParams.set('response_type', 'code');
    authorizeUrl.searchParams.set('scope', 'read write');
    authorizeUrl.searchParams.set('state', state);

    res.redirect(authorizeUrl.toString());
  })
);

router.get(
  '/callback',
  asyncHandler(async (req, res) => {
    const { code, state } = req.query;
    const pending = req.session.pixelfedOAuth;

    if (!pending || !state || state !== pending.state || !code) {
      return res.status(400).send('Invalid or expired OAuth state. Please try connecting again.');
    }

    const { instance } = pending;
    delete req.session.pixelfedOAuth;

    const app = await getOrRegisterApp(instance);

    const tokenRes = await fetch(`https://${instance}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: app.client_id,
        client_secret: app.client_secret,
        redirect_uri: redirectUri(),
        grant_type: 'authorization_code',
        code,
        scope: 'read write',
      }),
    });
    if (!tokenRes.ok) {
      return res.status(502).send('Failed to exchange authorization code with Pixelfed.');
    }
    const token = await tokenRes.json();

    const accountRes = await fetch(`https://${instance}/api/v1/accounts/verify_credentials`, {
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    if (!accountRes.ok) {
      return res.status(502).send('Failed to fetch Pixelfed account details.');
    }
    const account = await accountRes.json();

    // Account ids are only unique per server, and (platform, external_account_id) is unique
    // across the team, so the id carries the server name.
    const upsertResult = await pool.query(
      `INSERT INTO social_accounts (user_id, platform, display_name, external_account_id, access_token, metadata, avatar_url)
       VALUES ($1, 'pixelfed', $2, $3, $4, $5, $6)
       ON CONFLICT (platform, external_account_id)
       DO UPDATE SET display_name = EXCLUDED.display_name, access_token = EXCLUDED.access_token, metadata = EXCLUDED.metadata, avatar_url = EXCLUDED.avatar_url
       RETURNING id, (xmax = 0) AS inserted`,
      [
        req.user.id,
        `@${account.username}@${instance}`,
        `${instance}:${account.id}`,
        token.access_token,
        JSON.stringify({ instance }),
        sanitizeUrl(account.avatar),
      ]
    );
    if (upsertResult.rows[0].inserted) {
      await logProductEvent(req.user.id, 'social_account_connected', {
        platform: 'pixelfed',
        socialAccountId: upsertResult.rows[0].id,
      }).catch((err) => req.log.error({ err }, 'failed to record product event'));
    }

    res.redirect('/accounts');
  })
);

export default router;
