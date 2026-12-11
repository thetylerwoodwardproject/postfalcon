import express from 'express';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import cookieParser from 'cookie-parser';
import { doubleCsrf } from 'csrf-csrf';
import helmet from 'helmet';
import cors from 'cors';
import multer from 'multer';
import pinoHttp from 'pino-http';
import passport from './lib/passport.js';
import { logger } from './lib/logger.js';
import { pool } from './db/pool.js';
import { schedulerState } from './lib/schedulerHeartbeat.js';
import usersRouter from './routes/users.js';
import authRouter from './routes/auth.js';
import socialAccountsRouter from './routes/socialAccounts.js';
import postsRouter from './routes/posts.js';
import postingSlotsRouter from './routes/postingSlots.js';
import uploadsRouter from './routes/uploads.js';
import { storageProviderName } from './lib/storage.js';
import postAnalyticsRouter from './routes/postAnalytics.js';
import mcpRouter from './routes/mcp.js';
import oauthRouter, { oauthSessionRouter } from './routes/oauth.js';
import mastodonRouter from './routes/mastodon.js';
import facebookRouter from './routes/facebook.js';
import telegramRouter from './routes/telegram.js';
import youtubeRouter from './routes/youtube.js';
import tiktokRouter from './routes/tiktok.js';
import blueskyRouter from './routes/bluesky.js';
import threadsRouter from './routes/threads.js';
import metaCallbacksRouter from './routes/metaCallbacks.js';
import pinterestRouter from './routes/pinterest.js';
import linkedinRouter from './routes/linkedin.js';
import xRouter from './routes/x.js';
import pixelfedRouter from './routes/pixelfed.js';
import lemmyRouter from './routes/lemmy.js';
import onboardingRouter from './routes/onboarding.js';
import { isPlatformEnabled } from './lib/platforms.js';
import { ensurePlatformSettingsLoaded } from './lib/platformSettings.js';
import pagesRouter from './routes/pages.js';
import blogRouter from './routes/blog.js';
import { isBlogEnabled } from './lib/blog.js';
import { readInstanceSettings, resolveSettings, DEFAULT_SITE_NAME } from './lib/instanceSettings.js';
import { envConfigured } from './lib/config.js';
import analyticsRouter from './routes/analytics.js';
import adminRouter from './routes/admin.js';
import teamRouter from './routes/team.js';
import webhooksRouter from './routes/webhooks.js';
import feedsRouter from './routes/feeds.js';
import mediaLibraryRouter from './routes/mediaLibrary.js';
import { requireAuth, requireAdmin, requireRole, writesNeed } from './middleware/auth.js';
import { webAppAssets } from './lib/webApp.js';
import appRouter from './routes/app.js';
import aiRouter from './routes/ai.js';
import { apiLimiter } from './middleware/rateLimit.js';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PgSession = connectPgSimple(session);

const isProduction = process.env.NODE_ENV === 'production';
const app = express();

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
if (isProduction) {
  app.set('trust proxy', 1);
}

// Available to every view without each route needing to pass it — see isBlogEnabled() in
// lib/blog.js for why a self-hoster would turn this off.
app.locals.blogEnabled = isBlogEnabled();
// Defaults for views rendered without the per-request instance settings below (error pages).
app.locals.siteName = DEFAULT_SITE_NAME;
app.locals.publicSite = true;
app.locals.logoUrl = null;

// The legal name of whoever runs this instance, shown in public footers and the Terms/Privacy
// pages when set. Meta's business verification requires the operator's legal name on the site;
// a self-hoster's instance just leaves it unset.
app.locals.operatorName = process.env.OPERATOR_NAME?.trim() || null;

// Umami tracking (views/partials/analytics.ejs) only when both halves are really set.
app.locals.umamiWebsiteId =
  envConfigured('UMAMI_HOST') && envConfigured('UMAMI_WEBSITE_ID') ? process.env.UMAMI_WEBSITE_ID.trim() : null;
// Australian Business Number, shown next to the name. Accepts it with or without spaces and
// renders the standard "XX XXX XXX XXX" grouping; anything that isn't 11 digits is ignored.
const abnDigits = (process.env.OPERATOR_ABN || '').replace(/\D/g, '');
app.locals.operatorAbn =
  abnDigits.length === 11 ? abnDigits.replace(/^(\d{2})(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3 $4') : null;

// Named in the privacy policy's sharing list when uploads go to a cloud bucket (lib/storage.js).
app.locals.storageProvider = storageProviderName();

// Appended as ?v= to every /*.js and /*.css link in views/. Static files are cached for 7
// days in production, so without this a deploy's new CSS/JS wouldn't reach returning
// visitors until their cache expired. Changes on every process start, i.e. every deploy.
app.locals.assetVersion = Date.now().toString(36);

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(),
        'script-src': ["'self'"],
        // https: for connected accounts' profile pictures, which live on each platform's CDN
        // (and on any Mastodon instance's own domain, so they can't be allowlisted by host).
        // Images can't run code; the avatars are rendered with referrerpolicy="no-referrer".
        'img-src': ["'self'", 'data:', 'blob:', 'https:'],
        'media-src': ["'self'", 'blob:'],
        ...(isProduction ? {} : { 'upgrade-insecure-requests': null }),
      },
    },
  })
);
app.use(pinoHttp({ logger }));

// The admin's platform on/off switches (lib/platformSettings.js) must be in memory before any
// page or connect route decides what to offer. Loaded once; a failure is retried next request.
app.use((req, res, next) => {
  ensurePlatformSettingsLoaded().then(() => next(), next);
});

// Blocks a platform's connect routes while it's switched off (admin Platforms page), so a
// saved or typed connect URL can't bypass the switch. Open if any of `ids` is enabled.
function platformGate(...ids) {
  return (req, res, next) => {
    if (ids.some(isPlatformEnabled)) return next();
    const message = "This platform isn't available right now.";
    res.status(404).format({
      json: () => res.json({ error: 'platform_unavailable', message }),
      default: () => res.type('text').send(message),
    });
  };
}
// Share-preview art (og:image) must be loadable by other sites: helmet's default
// Cross-Origin-Resource-Policy: same-origin makes previewers that render it in an <img> show a blank card.
app.use(['/og-image.png', '/images'], (req, res, next) => {
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { maxAge: isProduction ? '7d' : '5m' }));
// The React front end's built JS/CSS/fonts (lib/webApp.js).
app.use('/app-assets', webAppAssets());
// Uploaded media that isn't on local disk: streamed from the S3 bucket when S3_BUCKET is set
// (lib/storage.js), otherwise falls through to the 404 handler as before.
app.use('/uploads', uploadsRouter);

// The analytics proxy relays whatever the tracking script sends, so it forwards the exact raw
// bytes rather than parsing and re-serializing JSON: mounted ahead of express.json(), and
// ahead of csrfProtection since it's not under /api and isn't cookie/session-authenticated.
app.use('/stats', express.raw({ type: '*/*', limit: '256kb' }), analyticsRouter);

// Meta's Threads uninstall / data-deletion callbacks: server-to-server form POSTs carrying a
// signed_request HMAC'd with the app secret, so ahead of
// csrfProtection and with no session auth. See routes/metaCallbacks.js.
app.use('/api/meta', express.urlencoded({ extended: false, limit: '16kb' }), metaCallbacksRouter);

app.use(express.json({ limit: '100kb' }));
app.use(
  session({
    store: new PgSession({ pool, createTableIfMissing: true }),
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      maxAge: 7 * 24 * 60 * 60 * 1000,
      sameSite: 'lax',
      secure: isProduction,
    },
  })
);
app.use(passport.initialize());
app.use(passport.session());
// For the server-rendered (public and auth) pages; the React app gets the same from
// /api/app/bootstrap.
app.use((req, res, next) => {
  // Hides "Continue with Google" on login/signup when this instance has no Google OAuth app.
  res.locals.googleSignIn = envConfigured('GOOGLE_CLIENT_ID');
  next();
});

// Admin -> Settings (lib/instanceSettings.js): the site name, and whether the public website
// (landing page, blog) is shown. Only page requests need them; API, MCP and media skip it.
const NO_INSTANCE_SETTINGS = /^\/(api|mcp|stats|uploads|health)(\/|$)/;
app.use((req, res, next) => {
  if (!['GET', 'HEAD'].includes(req.method) || NO_INSTANCE_SETTINGS.test(req.path)) return next();
  readInstanceSettings()
    .then((stored) => {
      const { siteName, publicSite, logoUrl } = resolveSettings(stored);
      res.locals.siteName = siteName;
      res.locals.logoUrl = logoUrl;
      res.locals.publicSite = publicSite;
      res.locals.blogEnabled = publicSite && isBlogEnabled();
      next();
    }, next);
});
app.use(cookieParser());

// No getSessionIdentifier: Passport (lib/passport.js's SessionManager) regenerates the session
// — i.e. issues a new req.sessionID — on both login AND logout, to guard against session
// fixation. Binding the CSRF hash to req.sessionID (as csrf-csrf's docs suggest as an optional
// hardening) means a token issued right around either boundary can validate against the wrong
// session ID and get rejected, which is exactly what breaks the log-out-then-log-back-in flow.
// The double-submit pattern's actual protection doesn't depend on this: an attacker can't read
// the httpOnly secret cookie to forge the matching header, regardless of session binding.
const { doubleCsrfProtection, generateToken } = doubleCsrf({
  getSecret: () => process.env.SESSION_SECRET,
  cookieName: isProduction ? '__Host-postfalcon.csrf-token' : 'postfalcon.csrf-token',
  cookieOptions: {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction,
    path: '/',
  },
});

// Requests authenticated via a Bearer api_token (MCP/agent access) can't be forged by a
// browser CSRF attack the way cookie-based sessions can, since a cross-origin page can't
// attach a custom Authorization header without a CORS preflight this server won't approve.
// Skipped entirely in tests so the existing supertest suite doesn't need to fetch a token
// for every mutating request (matches the same NODE_ENV=test skip authLimiter already uses).
function csrfProtection(req, res, next) {
  if (process.env.NODE_ENV === 'test' || req.headers.authorization) {
    return next();
  }
  doubleCsrfProtection(req, res, next);
}

app.get('/api/csrf-token', (req, res) => {
  req.session.csrfInit = true;
  // overwrite: true — always mint a fresh token rather than trying to validate-and-reuse
  // whatever CSRF cookie the browser happens to still be carrying. Reuse-with-validation
  // (the default) throws if that cookie doesn't check out, e.g. a leftover cookie from
  // before a logout (logout only touches the session cookie, not this one) — and since this
  // handler isn't wrapped in asyncHandler, an uncaught throw here made this endpoint itself
  // return 403 invalid_csrf_token instead of a token, breaking every request after it.
  res.json({ csrfToken: generateToken(req, res, true) });
});

// The Docker HEALTHCHECK and outside uptime monitors read this. A stalled scheduler is reported in
// the body but keeps the 200: the container is still serving, and a monitor that should catch it
// checks for the keyword "scheduler":"ok" (README → Admin and alerts).
app.get('/health', async (req, res) => {
  try {
    const result = await pool.query('SELECT NOW() AS now');
    res.json({ status: 'ok', db: 'connected', scheduler: schedulerState(), time: result.rows[0].now });
  } catch (err) {
    res.status(500).json({ status: 'error', db: 'disconnected', error: err.message });
  }
});

// The versioned, publicly-documented resource API (see /api-docs) — the surface external
// scripts/agents (including the bundled MCP server) are meant to integrate against. CORS is
// open here since Bearer auth isn't cookie-based and can't be forged cross-origin; everything
// else stays same-origin only. Mounted ahead of csrfProtection below: a cross-origin preflight
// OPTIONS request never carries the Authorization header (that's the point of preflight), so
// it wouldn't hit csrfProtection's Bearer-auth exemption — cors() must short-circuit it first.
const publicApiCors = cors({
  origin: '*',
  methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  allowedHeaders: ['Authorization', 'Content-Type'],
});
app.use('/api/v1', publicApiCors);

// Remote MCP endpoint — same Bearer api_token as /api/v1, so a token generated once in
// Settings works for both. Not mounted under /api: it isn't versioned REST, and it has its own
// CORS policy (set inside routes/mcp.js) rather than /api/v1's.
app.use('/mcp', mcpRouter);

// OAuth 2.1 sign-in for /mcp (routes/oauth.js): discovery documents under /.well-known, plus
// /oauth/register, /oauth/token and /oauth/revoke, which clients call server-to-server (no
// cookie, so no CSRF), and the /oauth/authorize page. The consent decision and connected-apps
// list are cookie-session calls, so they live under /api/oauth, behind csrfProtection.
app.use(oauthRouter);

app.use('/api', csrfProtection);
// Team roles (lib/roles.js): connecting or changing a social account is a manager's job. The
// per-account reads the composer needs (TikTok creator info, Pinterest boards) stay open to
// every member.
const connectNeedsManager = (req, res, next) =>
  req.method === 'GET' && /^\/accounts\/\d+\//.test(req.path) ? next() : requireRole('manager')(req, res, next);
app.use('/api/users', usersRouter);
app.use('/api/auth', authRouter);
app.use('/api/mastodon', requireAuth, platformGate('mastodon'), connectNeedsManager, mastodonRouter);
app.use('/api/facebook', requireAuth, platformGate('facebook', 'instagram'), connectNeedsManager, facebookRouter);
app.use('/api/telegram', requireAuth, platformGate('telegram'), connectNeedsManager, telegramRouter);
app.use('/api/youtube', requireAuth, platformGate('youtube'), connectNeedsManager, youtubeRouter);
app.use('/api/tiktok', requireAuth, platformGate('tiktok'), connectNeedsManager, tiktokRouter);
app.use('/api/bluesky', requireAuth, platformGate('bluesky'), connectNeedsManager, blueskyRouter);
app.use('/api/threads', requireAuth, platformGate('threads'), connectNeedsManager, threadsRouter);
app.use('/api/pinterest', requireAuth, platformGate('pinterest'), connectNeedsManager, pinterestRouter);
app.use('/api/linkedin', requireAuth, platformGate('linkedin'), connectNeedsManager, linkedinRouter);
app.use('/api/x', requireAuth, platformGate('x'), connectNeedsManager, xRouter);
app.use('/api/pixelfed', requireAuth, platformGate('pixelfed'), connectNeedsManager, pixelfedRouter);
app.use('/api/lemmy', requireAuth, platformGate('lemmy'), connectNeedsManager, lemmyRouter);
app.use('/api/onboarding', requireAuth, onboardingRouter);
app.use('/api/app', requireAuth, appRouter);
app.use('/api/ai', requireAuth, aiRouter);
app.use('/api/oauth', oauthSessionRouter);
app.use('/api/v1/social-accounts', requireAuth, apiLimiter, writesNeed('manager'), socialAccountsRouter);
app.use('/api/v1/posts', requireAuth, apiLimiter, writesNeed('editor'), postsRouter);
// Read only (any role): where a channel's posting-schedule slots fall in a date range.
app.use('/api/v1/posting-slots', requireAuth, apiLimiter, postingSlotsRouter);
app.use('/api/v1/analytics', requireAuth, apiLimiter, postAnalyticsRouter);
// The media library: everyone reads; editors upload, rename and delete (routes/mediaLibrary.js).
app.use('/api/v1/media-library', requireAuth, apiLimiter, writesNeed('editor'), mediaLibraryRouter);
app.use('/api/v1/webhooks', requireAuth, apiLimiter, writesNeed('manager'), webhooksRouter);
// Feeds (RSS/Atom): everyone reads; editors add and refresh them; auto-share rules need a manager (routes/feeds.js).
app.use('/api/v1/feeds', requireAuth, apiLimiter, writesNeed('editor'), feedsRouter);
// Session only, like the admin console (checked before any Bearer token is looked at): team
// management isn't part of the API surface.
const sessionOnly = (req, res, next) => (req.isAuthenticated() ? next() : res.status(401).json({ error: 'not authenticated' }));
app.use('/api/team', sessionOnly, requireRole('manager'), teamRouter);
app.use('/api/admin', requireAdmin, adminRouter);

if (isBlogEnabled()) {
  // Also 404 while Admin -> Settings has the public website off.
  app.use('/blog', (req, res, next) => (res.locals.blogEnabled ? next() : res.status(404).render('404')), blogRouter);
}
app.use('/', pagesRouter);

app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'not found' });
  }
  res.status(404).render('404');
});

app.use((err, req, res, next) => {
  if (err.code === '23505') {
    return res.status(409).json({ error: 'already exists' });
  }
  if (err.code === 'EBADCSRFTOKEN') {
    return res.status(403).json({ error: 'invalid_csrf_token' });
  }
  if (err instanceof multer.MulterError || err.status === 400) {
    return res.status(400).json({ error: err.message });
  }
  // The media bucket (lib/storage.js) failed or hit its daily cap: not a bug in the request.
  if (err.code === 'storage_unavailable') {
    req.log.error({ err: err.cause ?? err }, 'media storage error');
    return res.status(503).json({ error: 'storage_unavailable', message: err.message });
  }
  req.log.error({ err }, 'unhandled error');
  res.status(500).json({ error: 'internal_server_error' });
});

export default app;
