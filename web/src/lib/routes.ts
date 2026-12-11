// Pages that have moved to React. Links between them navigate inside the app; every other
// link is an ordinary page load of the server-rendered (EJS) page. Each phase of
// docs/react-migration-plan.md adds its pages here, in routes/pages.js (serveWebApp) and in
// main.tsx.
export const SPA_PATHS = new Set([
  '/dashboard',
  '/feeds',
  '/media',
  '/settings',
  '/accounts',
  '/analytics',
  '/team',
  '/admin/overview',
  '/admin/team',
  '/admin/platforms',
  '/admin/settings',
  '/admin/activity',
]);
