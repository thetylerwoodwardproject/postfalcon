import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfirmProvider } from '@/components/confirm';
import { Toaster } from '@/components/ui/sonner';
// Each page is its own chunk, so the first load only fetches the page you opened (Recharts,
// for one, is only needed by Analytics).
const DashboardPage = lazy(() => import('@/pages/dashboard'));
const FeedsPage = lazy(() => import('@/pages/feeds'));
const MediaPage = lazy(() => import('@/pages/media'));
const SettingsPage = lazy(() => import('@/pages/settings'));
const AccountsPage = lazy(() => import('@/pages/accounts'));
const AnalyticsPage = lazy(() => import('@/pages/analytics'));
const AdminOverviewPage = lazy(() => import('@/pages/admin-overview'));
const AdminTeamPage = lazy(() => import('@/pages/admin-team'));
const TeamPage = lazy(() => import('@/pages/team'));
const AdminPlatformsPage = lazy(() => import('@/pages/admin-platforms'));
const AdminSettingsPage = lazy(() => import('@/pages/admin-settings'));
const AdminActivityPage = lazy(() => import('@/pages/admin-activity'));
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

// The server only sends this app for the paths in lib/routes.ts (anything else is still an EJS
// page), so a path it doesn't know means a stale link: reload to let the server answer it.
function NotHere() {
  window.location.reload();
  return null;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ConfirmProvider>
        <BrowserRouter>
          <Suspense fallback={null}>
          <Routes>
            <Route path="/dashboard" element={<DashboardPage />} />
            <Route path="/feeds" element={<FeedsPage />} />
            <Route path="/media" element={<MediaPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/accounts" element={<AccountsPage />} />
            <Route path="/analytics" element={<AnalyticsPage />} />
            <Route path="/admin/overview" element={<AdminOverviewPage />} />
            <Route path="/team" element={<TeamPage />} />
            <Route path="/admin/team" element={<AdminTeamPage />} />
            <Route path="/admin/platforms" element={<AdminPlatformsPage />} />
            <Route path="/admin/settings" element={<AdminSettingsPage />} />
            <Route path="/admin/activity" element={<AdminActivityPage />} />
            <Route path="*" element={<NotHere />} />
          </Routes>
          </Suspense>
        </BrowserRouter>
        <Toaster />
      </ConfirmProvider>
    </QueryClientProvider>
  </StrictMode>
);
