import { Router } from 'express';
import { hasRole } from '../lib/roles.js';
import { requirePageAuth, requireAdmin } from '../middleware/auth.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { logPageVisit } from '../lib/activityLog.js';
import { livePlatforms } from '../lib/platforms.js';
import { listPosts } from '../lib/blog.js';
import { signupGate } from '../lib/signups.js';
import { serveWebApp } from '../lib/webApp.js';

const router = Router();

// The publicly crawlable pages, in the order they should be listed — used by /sitemap.xml.
// '/blog' only while the blog is on (res.locals.blogEnabled: ENABLE_BLOG + the public-website switch).
const STATIC_PAGES = ['/', '/api-docs', '/privacy', '/terms'];

function xmlEscape(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
}

router.use(async (req, res, next) => {
  try {
    await logPageVisit(req);
  } catch (err) {
    req.log.error({ err }, 'failed to record page visit');
  }
  next();
});

router.get('/login', (req, res) => {
  if (req.isAuthenticated()) return res.redirect('/dashboard');
  res.render('login');
});

router.get(
  '/signup',
  asyncHandler(async (req, res) => {
    if (req.isAuthenticated()) return res.redirect('/dashboard');
    // Sign-ups closed, or invite-only without a usable ?invite=: show why instead of a form
    // that would only be refused (lib/signups.js).
    const invite = typeof req.query.invite === 'string' ? req.query.invite.slice(0, 200) : '';
    const gate = await signupGate(invite || undefined);
    res.render('signup', {
      signupBlocked: gate.ok ? null : gate.message,
      invite: gate.ok ? invite : '',
      livePlatforms: livePlatforms(),
    });
  })
);

router.get('/forgot-password', (req, res) => {
  if (req.isAuthenticated()) return res.redirect('/dashboard');
  res.render('forgot-password');
});

router.get('/reset-password', (req, res) => {
  if (req.isAuthenticated()) return res.redirect('/dashboard');
  res.render('reset-password', { token: req.query.token ?? '' });
});

router.get('/', (req, res) => {
  if (req.isAuthenticated()) return res.redirect('/dashboard');
  // Public website off (Admin -> Settings; the default): / is just the way in.
  if (!res.locals.publicSite) return res.redirect('/login');
  const platforms = livePlatforms();
  // "Mastodon, Bluesky, …, and Pinterest", from whatever is switched on (admin Platforms page).
  const names = platforms.map((p) => p.label);
  const platformNames = names.length > 1 ? `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}` : names.join('');
  res.render('landing', { livePlatforms: platforms, platformNames, loggedIn: false });
});

router.get('/api-docs', (req, res) => {
  res.render('api-docs', { loggedIn: req.isAuthenticated() });
});

router.get('/privacy', (req, res) => {
  res.render('privacy', { loggedIn: req.isAuthenticated() });
});

router.get('/terms', (req, res) => {
  res.render('terms', { loggedIn: req.isAuthenticated() });
});

// Nothing is sold any more; old links to the pricing page land on sign-up or the app.
router.get('/pricing', (req, res) => res.redirect(301, req.isAuthenticated() ? '/dashboard' : '/signup'));

// The logged-in app is the React front end (web/, served by lib/webApp.js): the same page for
// every path below, which then draws the right screen.
for (const page of ['/dashboard', '/feeds', '/media', '/analytics', '/accounts', '/settings']) {
  router.get(page, requirePageAuth, serveWebApp);
}

// The Team page is for managers and admins (lib/roles.js); anyone else goes to the calendar.
router.get('/team', requirePageAuth, (req, res, next) => (hasRole(req.user, 'manager') ? serveWebApp(req, res, next) : res.redirect('/dashboard')));

router.get('/admin', requireAdmin, (req, res) => res.redirect('/admin/overview'));

// Was /admin/customers before the app stopped selling access; old links still work.
router.get('/admin/customers', requireAdmin, (req, res) => res.redirect(301, '/admin/team'));

for (const page of ['overview', 'team', 'platforms', 'settings', 'activity']) {
  router.get(`/admin/${page}`, requireAdmin, serveWebApp);
}

router.get(
  '/sitemap.xml',
  asyncHandler(async (req, res) => {
    const blogEnabled = res.locals.blogEnabled;
    const posts = blogEnabled ? await listPosts() : [];
    const pages = res.locals.publicSite ? STATIC_PAGES : STATIC_PAGES.filter((p) => p !== '/');
    const base = process.env.BASE_URL;
    const urls = [
      ...pages.map((loc) => ({ loc, lastmod: null })),
      ...(blogEnabled ? [{ loc: '/blog', lastmod: null }] : []),
      ...posts.map((p) => ({ loc: `/blog/${p.slug}`, lastmod: (p.updated || p.date).toISOString().slice(0, 10) })),
    ];
    const body =
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      urls
        .map(
          (u) =>
            `  <url><loc>${xmlEscape(base + u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}</url>`
        )
        .join('\n') +
      `\n</urlset>\n`;
    res.type('application/xml').send(body);
  })
);

// The short address for the one-line installer (`curl -fsSL <BASE_URL>/install.sh | sh`): the
// script itself lives in the repository; curl -L follows the redirect.
router.get('/install.sh', (req, res) => {
  res.redirect('https://raw.githubusercontent.com/postfalcon/postfalcon/main/install.sh');
});

router.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(
    ['User-agent: *', 'Disallow: /dashboard', 'Disallow: /analytics', 'Disallow: /accounts', 'Disallow: /settings', 'Disallow: /admin', '', `Sitemap: ${process.env.BASE_URL}/sitemap.xml`, ''].join(
      '\n'
    )
  );
});

export default router;
