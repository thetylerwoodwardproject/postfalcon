import { Router } from 'express';
import { roleOf } from '../lib/roles.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { readInstanceSettings, resolveSettings } from '../lib/instanceSettings.js';
import { connectablePlatforms, PLATFORM_IDS, isPlatformOffered } from '../lib/platforms.js';
import { smtpConfigured } from '../lib/config.js';
import { aiEnabled } from '../lib/ai.js';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { linkPreviewLimiter } from '../middleware/rateLimit.js';
import { linkPreview } from '../lib/linkPreview.js';

// Startup data for the React front end (web/): what the EJS templates get from res.locals and
// their route handlers. Session or Bearer, like the rest of /api (it's harmless either way:
// only the caller's own account and the instance's public look).
const router = Router();

const linkPreviewSchema = z.object({
  url: z.string().trim().url().max(2000).refine((u) => /^https?:\/\//i.test(u), 'http or https only'),
});

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

router.get(
  '/bootstrap',
  asyncHandler(async (req, res) => {
    const { siteName, logoUrl, timezone } = resolveSettings(await readInstanceSettings());
    const u = req.user;
    res.json({
      user: {
        id: u.id,
        email: u.email,
        emailVerified: Boolean(u.email_verified_at),
        isAdmin: Boolean(u.is_admin),
        // Team role (lib/roles.js): viewer, editor, manager or admin. The UI hides what it can't
        // do; the server enforces it.
        role: roleOf(u),
        createdAt: u.created_at,
        hasPassword: Boolean(u.has_password),
        hasGoogle: Boolean(u.has_google),
      },
      siteName,
      logoUrl,
      // The timezone posting-schedule times (Mon 09:00) are read in.
      timezone,
      // Shown under the site name in the sidebar, like a shadcn team switcher's subtitle.
      domain: hostOf(process.env.BASE_URL),
      emailEnabled: smtpConfigured(),
      // The composer's Assist button shows only when an Anthropic key is set (lib/ai.js).
      aiEnabled: await aiEnabled(),
    });
  })
);

// The Accounts page's connect options: the platforms this server offers and which are
// switched on.
router.get('/connect-options', (req, res) => {
  const enabledIds = PLATFORM_IDS.filter(isPlatformOffered);
  res.json({
    platforms: connectablePlatforms(),
    enabledIds,
  });
});

// The composer preview's link card for the post's first URL (lib/linkPreview.js). Answers
// { preview: null } when the page has nothing to show or can't be reached, never an error,
// since a missing card is normal.
router.get(
  '/link-preview',
  linkPreviewLimiter,
  validate(linkPreviewSchema, 'query'),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'private, max-age=3600');
    res.json({ preview: await linkPreview(res.locals.query.url) });
  })
);

export default router;
