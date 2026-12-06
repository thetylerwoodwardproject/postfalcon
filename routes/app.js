import { Router } from 'express';
import { asyncHandler } from '../utils/asyncHandler.js';
import { readInstanceSettings, resolveSettings } from '../lib/instanceSettings.js';
import { billingConfigured, planBanner } from '../lib/billing.js';
import { smtpConfigured } from '../lib/config.js';

// Startup data for the React front end (web/): what the EJS templates get from res.locals and
// their route handlers. Session or Bearer, like the rest of /api (it's harmless either way:
// only the caller's own account and the instance's public look).
const router = Router();

router.get(
  '/bootstrap',
  asyncHandler(async (req, res) => {
    const { siteName, logoUrl } = resolveSettings(await readInstanceSettings());
    const u = req.user;
    res.json({
      user: {
        id: u.id,
        email: u.email,
        emailVerified: Boolean(u.email_verified_at),
        isAdmin: Boolean(u.is_admin),
        createdAt: u.created_at,
        hasPassword: Boolean(u.has_password),
        hasGoogle: Boolean(u.has_google),
      },
      siteName,
      logoUrl,
      billingEnabled: billingConfigured(),
      emailEnabled: smtpConfigured(),
      planBanner: planBanner(u),
    });
  })
);

export default router;
