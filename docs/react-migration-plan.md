# Plan: rebuild the Postfalcon front end in React with shadcn/ui

Status: in progress. Phases 1 to 5 are done (Settings, Accounts, Analytics, the admin pages, the dashboard and composer, and the cutover that removed the old pages). The OAuth consent screen stayed server-rendered, like login. Phase 6 (media editor extras) is next. Open decisions were settled with the
recommended options: TypeScript, login/signup stay EJS for now, no prebuilt release files yet.

## What changes and what doesn't

**The backend stays.** Express, Postgres, the scheduler, the `/api/v1` REST API, the MCP server,
sessions, CSRF and billing all stay as they are. The React app talks to the same JSON endpoints
the current pages already use. That keeps the risky parts (publishing, billing, OAuth) out of the
rewrite, and the backend test suite keeps working unchanged.

**Only the logged-in app moves to React.** That's the calendar dashboard, accounts, analytics,
settings, the five admin pages and the OAuth approval screen. Today that's about 4,700 lines of
plain JavaScript across 14 files in `public/`, and over 40% of it (`public/dashboard.js`, about
1,900 lines) is the dashboard alone.

**Public pages stay server-rendered.** The landing page, pricing, blog, API docs, privacy, terms
and login/signup stay as EJS. They need to load fast and be readable by search engines, and React
gains them nothing. Login and signup could move later, but they're small and work fine.

**No Next.js.** It would replace Express and mean running a second server. A plain Vite
single-page app, served by the existing Express server, keeps the one-process setup the scheduler
relies on (pm2 with `instances: 1`).

## Stack

- **Vite + React + TypeScript.** TypeScript is worth it here because the API shapes (posts,
  media, platform options) are fiddly.
- **Tailwind + shadcn/ui** for the components. They're copied into the repo, so they're ours to
  edit.
- **React Router** for pages. URLs stay the same (`/dashboard`, `/accounts` and so on).
- **TanStack Query** for API calls, caching and refreshing after saves. It replaces the manual
  "reload drafts, reload stats, refetch calendar" calls scattered through `dashboard.js`.
- **react-hook-form + zod** for forms. The backend already uses zod, so the schemas can be shared.
- **FullCalendar's React package** for the calendar, so drag to reschedule keeps working.
- **shadcn charts (Recharts)** for analytics.
- **Sonner** replaces `showToast`, and shadcn's AlertDialog replaces `confirmDialog`. The "no
  native alert/confirm" rule carries over.
- **Geist font**, self-hosted, since the CSP blocks font CDNs. Commit the woff2 files rather than
  installing the `geist` npm package, whose `next` peer dependency pulls in all of Next.js.
- **Vitest + React Testing Library** for components, and **Playwright** for a handful of
  end-to-end flows.

## How it fits into the current app

- **Location.** The new front end lives in a `web/` folder, and its build goes to `web/dist`.
- **Serving.** Express serves the built files and returns `index.html` for each app route, behind
  the same `requirePageAuth` check those routes use today.
- **Startup data.** One new endpoint, `GET /api/app/bootstrap`, returns what the EJS templates
  inject today: user, email, admin flag, site name, logo, whether billing is on, and the
  onboarding state.
- **API client.** One small fetch wrapper that attaches the CSRF token and sends you to `/login`
  on a 401, same as `apiJson` does now.
- **Security policy.** It stays strict (`script-src 'self'`). Vite's production build has no
  inline scripts. The theme-flash fix stays a tiny external script, as `theme-init.js` is today.
- **Dark mode.** shadcn's light and dark tokens, switched by the same `localStorage` key
  (`postfalcon-theme`), so people keep their current setting.
- **Build and deploy.**
  - The Dockerfile gets a build stage, so the published image ships the built app and
    self-hosters with Docker notice nothing.
  - `scripts/deploy.sh` gets an `npm run build` step.
  - The README's non-Docker install gets that same build step.
- **Development.** Vite's dev server forwards `/api` to Express, so you get hot reload against
  the real backend.

## Phases

Each phase is its own PR and ships on its own. Until a page is replaced, its old EJS version
keeps serving, so the app never sits half-broken.

1. **Foundations.** Set up Vite, Tailwind and shadcn, the theme, the app shell and sidebar, the
   bootstrap endpoint and the API client. Add the Docker and deploy changes and the test setup.
   Ship one trivial page (Settings) end to end to prove the setup works in production.
2. **Simple pages.** Accounts, including every platform's connect flow (most are redirects to the
   platform, so they carry over easily), then Analytics.
3. **Admin pages.** Overview, customers, platforms, settings, and activity & billing. They're
   mostly tables and forms, which shadcn handles well.
4. **Dashboard and composer.** The big one, split into pieces:
   - the calendar with drag to reschedule
   - the drafts panel and filters
   - the composer (channels, caption, media, live preview)
   - the TikTok and YouTube panels
   - post-now status watching
   - the onboarding checklists

   The TikTok and YouTube panels need care. Their exact behaviour (no default privacy level,
   interactions off by default, the consent wording) is what those platforms check in app
   review, so they get tests of their own before the old version is removed.
5. **Cutover.** Delete the replaced EJS views and page scripts, rewrite the front-end half of
   CLAUDE.md ("no framework, no bundler" stops being true), and update the README.
6. **Media editor extras.** These are much easier once the composer is in React:
   - drag to reorder (needs a small API addition to set positions)
   - adding media from a link (the API already supports `media_urls`)
   - a progress bar on each tile
   - holding removals until you save, with Undo
   - a warning for missing alt text

## Risks

- **Self-hosters need a build step.** Docker users won't notice. People installing without
  Docker get one more command. Shipping prebuilt files with each GitHub Release would remove even
  that.
- **App review compliance.** TikTok and YouTube review the posting UI. A rebuilt composer has to
  keep their required behaviour exactly, so it gets explicit tests and a side-by-side check before
  cutover.
- **The dashboard is a lot of logic.** `dashboard.js` has years of fixes in it, like the video
  preview fallback, not losing unsaved work, and checking for overlap with posts already queued.
  Phase 4 should start by listing every behaviour in it as a checklist, so nothing gets dropped
  quietly.
- **Two front ends for a while.** EJS and React exist side by side until cutover. That's the
  price of shipping in pieces, and it ends at phase 5.

## Open decisions

- TypeScript or plain JavaScript? The recommendation is TypeScript.
- Do login and signup stay EJS for now, or move into React too?
- Should each release ship prebuilt front-end files so non-Docker installs don't need to build?
