import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { validate } from '../middleware/validate.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { logProductEvent } from '../lib/activityLog.js';
import { lemmyLogin, lemmyResolveCommunity } from '../lib/platforms/lemmy.js';

const router = Router();

const INSTANCE_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;

function normalizeInstance(raw) {
  const stripped = String(raw || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  return INSTANCE_RE.test(stripped) ? stripped.toLowerCase() : null;
}

const connectSchema = z.object({
  instance: z.string().trim().min(1).max(255),
  username: z.string().trim().min(1).max(255),
  password: z.string().min(1).max(1000),
  // "community" or "community@other.instance"
  community: z.string().trim().min(1).max(255),
});

// Lemmy has no OAuth, app passwords or API keys, so the user gives us the login of a (preferably
// dedicated, no 2FA) account on their instance. We verify it and the community by really logging
// in before storing anything. The password lives in access_token; the adapter logs in per post.
router.post(
  '/connect',
  validate(connectSchema),
  asyncHandler(async (req, res) => {
    const instance = normalizeInstance(req.body.instance);
    if (!instance) {
      return res.status(400).json({ error: 'invalid_instance', message: 'Enter a valid Lemmy instance, e.g. lemmy.world.' });
    }
    const { username, password } = req.body;
    const community = req.body.community.replace(/^!/, '');

    let base;
    let jwt;
    try {
      ({ base, jwt } = await lemmyLogin(instance, username, password));
    } catch {
      return res.status(400).json({
        error: 'invalid_credentials',
        message: 'Lemmy did not accept that username and password.',
      });
    }

    let communityId;
    try {
      communityId = await lemmyResolveCommunity(base, jwt, community);
    } catch {
      return res.status(400).json({
        error: 'invalid_community',
        message: `Could not find the community "${community}" on ${instance}.`,
      });
    }

    const meRes = await fetch(`${base}/site`, { headers: { Authorization: `Bearer ${jwt}` } });
    const me = (await meRes.json().catch(() => ({}))).my_user?.local_user_view?.person;
    const personId = me?.id ?? username;
    const displayName = `${username}@${instance} → !${community}`;

    const result = await pool.query(
      `INSERT INTO social_accounts (user_id, platform, display_name, external_account_id, access_token, metadata)
       VALUES ($1, 'lemmy', $2, $3, $4, $5)
       ON CONFLICT (platform, external_account_id)
       DO UPDATE SET display_name = EXCLUDED.display_name, access_token = EXCLUDED.access_token, metadata = EXCLUDED.metadata
       RETURNING id, (xmax = 0) AS inserted`,
      [
        req.user.id,
        displayName,
        `${personId}@${instance}!${communityId}`,
        password,
        JSON.stringify({ instance, username, community, community_id: communityId }),
      ]
    );
    if (result.rows[0].inserted) {
      await logProductEvent(req.user.id, 'social_account_connected', {
        platform: 'lemmy',
        socialAccountId: result.rows[0].id,
      }).catch((err) => req.log.error({ err }, 'failed to record product event'));
    }

    res.status(201).json({ id: result.rows[0].id, display_name: displayName });
  })
);

export default router;
