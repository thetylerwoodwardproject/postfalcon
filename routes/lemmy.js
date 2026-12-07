import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { validate } from '../middleware/validate.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { logProductEvent } from '../lib/activityLog.js';
import { lemmyLogin, lemmyCommunityInfo } from '../lib/platforms/lemmy.js';
import { sanitizeUrl } from '../lib/url.js';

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
  // The account's current 2FA code, when it has 2FA on. Used for this one login, never stored.
  totp: z
    .string()
    .trim()
    .regex(/^\d{6,8}$/, 'the 2FA code is the 6 digits from your authenticator app')
    .optional()
    .or(z.literal('').transform(() => undefined)),
  // "community" or "community@other.instance"
  community: z.string().trim().min(1).max(255),
});

// Lemmy has no OAuth, app passwords or API keys, so the user signs in here once (password and, if
// 2FA is on, the current code). We verify the login and the community, then keep only the
// resulting session token in access_token. The password and the code are used for that one
// request and never stored, so 2FA can stay on.
router.post(
  '/connect',
  validate(connectSchema),
  asyncHandler(async (req, res) => {
    const instance = normalizeInstance(req.body.instance);
    if (!instance) {
      return res.status(400).json({ error: 'invalid_instance', message: 'Enter a valid Lemmy instance, e.g. lemmy.world.' });
    }
    const { username, password, totp } = req.body;
    const community = req.body.community.replace(/^!/, '');

    let base;
    let jwt;
    let version;
    try {
      ({ base, jwt, version } = await lemmyLogin(instance, username, password, totp));
    } catch (err) {
      if (/totp/i.test(err.lemmyError || '')) {
        return res.status(400).json({
          error: totp ? 'invalid_totp' : 'totp_required',
          message: totp
            ? 'Lemmy did not accept that 2FA code. Codes change every 30 seconds, so try the current one.'
            : 'This account has 2FA on. Enter the current code from your authenticator app.',
        });
      }
      return res.status(400).json({
        error: 'invalid_credentials',
        message: 'Lemmy did not accept that username and password.',
      });
    }

    let communityId;
    let communityIcon = null;
    try {
      ({ id: communityId, icon: communityIcon } = await lemmyCommunityInfo(base, jwt, community));
    } catch {
      return res.status(400).json({
        error: 'invalid_community',
        message: `Could not find the community "${community}" on ${instance}.`,
      });
    }

    const meRes = await fetch(`${base}/site`, { headers: { Authorization: `Bearer ${jwt}` } });
    const me = (await meRes.json().catch(() => ({}))).my_user?.local_user_view?.person;
    const personId = me?.id ?? username;
    // The person's own picture, else the community's icon, so the account isn't a bare initial.
    const avatarUrl = sanitizeUrl(me?.avatar) || sanitizeUrl(communityIcon);
    const displayName = `${username}@${instance} → !${community}`;

    const result = await pool.query(
      `INSERT INTO social_accounts (user_id, platform, display_name, external_account_id, access_token, metadata, avatar_url)
       VALUES ($1, 'lemmy', $2, $3, $4, $5, $6)
       ON CONFLICT (platform, external_account_id)
       DO UPDATE SET display_name = EXCLUDED.display_name, access_token = EXCLUDED.access_token, metadata = EXCLUDED.metadata,
         avatar_url = COALESCE(EXCLUDED.avatar_url, social_accounts.avatar_url)
       RETURNING id, (xmax = 0) AS inserted`,
      [
        req.user.id,
        displayName,
        `${personId}@${instance}!${communityId}`,
        jwt,
        JSON.stringify({ instance, username, community, community_id: communityId, auth: 'jwt', api_version: version }),
        avatarUrl,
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
