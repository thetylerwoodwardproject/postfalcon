import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfirmProvider } from '@/components/confirm';
import { Toaster } from '@/components/ui/sonner';
import SettingsPage from '@/pages/settings';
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
          <Routes>
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<NotHere />} />
          </Routes>
        </BrowserRouter>
        <Toaster />
      </ConfirmProvider>
    </QueryClientProvider>
  </StrictMode>
);
