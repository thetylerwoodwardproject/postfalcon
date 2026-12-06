import { Router } from 'express';
import { asyncHandler } from '../utils/asyncHandler.js';
import { readInstanceSettings, resolveSettings } from '../lib/instanceSettings.js';
import { billingConfigured, planBanner, canUsePlatform } from '../lib/billing.js';
import { connectablePlatforms, PLATFORM_IDS, isPlatformOffered } from '../lib/platforms.js';
import { smtpConfigured } from '../lib/config.js';

// Startup data for the React front end (web/): what the EJS templates get from res.locals and
// their route handlers. Session or Bearer, like the rest of /api (it's harmless either way:
// only the caller's own account and the instance's public look).
const router = Router();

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
      // Shown under the site name in the sidebar, like a shadcn team switcher's subtitle.
      domain: hostOf(process.env.BASE_URL),
      billingEnabled: billingConfigured(),
      emailEnabled: smtpConfigured(),
      planBanner: planBanner(u),
    });
  })
);

// The Accounts page's connect options (what views/accounts.ejs got from its route): the
// platforms this server offers, which are switched on, and which this account can't use
// without a paid plan (the free plan covers only FREE_PLATFORMS).
router.get('/connect-options', (req, res) => {
  const enabledIds = PLATFORM_IDS.filter(isPlatformOffered);
  res.json({
    platforms: connectablePlatforms(),
    enabledIds,
    lockedIds: enabledIds.filter((id) => !canUsePlatform(req.user, id)),
  });
});

export default router;
