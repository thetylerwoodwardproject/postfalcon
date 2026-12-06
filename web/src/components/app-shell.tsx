import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import {
  BarChart3Icon,
  CalendarDaysIcon,
  ActivityIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  MenuIcon,
  MoonIcon,
  PlugIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  SunIcon,
  UsersIcon,
  ShapesIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage, getCsrfToken } from '@/lib/api';
import { useBootstrap, type Bootstrap } from '@/lib/bootstrap';
import { SPA_PATHS } from '@/lib/routes';
import { connectionIssue } from '@/lib/platforms';
import { useSocialAccounts } from '@/lib/accounts';
import { cn } from '@/lib/utils';
import { AccountAvatar } from '@/components/account-avatar';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { useDocumentTheme } from '@/components/ui/sonner';

const MAIN_NAV = [
  { href: '/dashboard', label: 'Calendar', icon: CalendarDaysIcon },
  { href: '/analytics', label: 'Analytics', icon: BarChart3Icon },
  { href: '/accounts', label: 'Accounts', icon: PlugIcon },
  { href: '/settings', label: 'Settings', icon: SettingsIcon },
];

const ADMIN_NAV = [
  { href: '/admin/overview', label: 'Overview', icon: LayoutDashboardIcon },
  { href: '/admin/customers', label: 'Customers', icon: UsersIcon },
  { href: '/admin/platforms', label: 'Platforms', icon: ShapesIcon },
  { href: '/admin/settings', label: 'Settings', icon: SlidersHorizontalIcon },
  { href: '/admin/activity', label: 'Activity & billing', icon: ActivityIcon },
];

// A link to another React page stays in the app; anything else loads the EJS page.
export function AppLink({ href, className, children, onClick }: { href: string; className?: string; children: ReactNode; onClick?: () => void }) {
  const path = href.split('?')[0];
  if (SPA_PATHS.has(path)) {
    return (
      <Link to={href} className={className} onClick={onClick}>
        {children}
      </Link>
    );
  }
  return (
    <a href={href} className={className} onClick={onClick}>
      {children}
    </a>
  );
}

function BrandMark({ logoUrl }: { logoUrl: string | null }) {
  if (logoUrl) return <img src={logoUrl} alt="" className="size-8 rounded-lg object-cover" />;
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true" className="size-8">
      <rect width="40" height="40" rx="9" fill="#ffffff" fillOpacity="0.08" />
      <path
        fillRule="evenodd"
        fill="#ffffff"
        transform="rotate(20 21.5 20)"
        d="M13 9Q13 8 14 8L22 8C26.4 8 30 11.6 30 16 30 20.4 26.4 24 22 24L20 24 20 31Q20 32 19 32L14 32Q13 32 13 31ZM20 12L22 12C24.5 12 26 13.8 26 16 26 18.2 24.5 20 22 20L20 20Z"
      />
    </svg>
  );
}

function ThemeToggle() {
  const theme = useDocumentTheme();
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('postfalcon-theme', next);
    document.documentElement.setAttribute('data-theme', next);
  };
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={toggle}
      aria-pressed={theme === 'dark'}
      className="w-full justify-start text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-foreground"
    >
      {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
      {theme === 'dark' ? 'Light mode' : 'Dark mode'}
    </Button>
  );
}

async function logOut() {
  await fetch('/api/auth/logout', { method: 'POST', headers: { 'x-csrf-token': await getCsrfToken() } });
  window.location.href = '/login';
}

function SidebarAccounts({ onNavigate }: { onNavigate?: () => void }) {
  const { data, isPending, isError } = useSocialAccounts();
  return (
    <div className="grid gap-1">
      <div className="px-3 pb-1 text-xs font-medium tracking-wide text-sidebar-muted uppercase">Connected accounts</div>
      {isPending && <Skeleton className="mx-3 h-8 bg-sidebar-accent" />}
      {isError && <p className="px-3 text-sm text-sidebar-muted">Failed to load accounts</p>}
      {data?.length === 0 && <p className="px-3 text-sm text-sidebar-muted">No accounts yet</p>}
      {data?.map((a) => {
        const issue = connectionIssue(a);
        return (
          <a
            key={a.id}
            href={`/dashboard?account=${a.id}`}
            onClick={onNavigate}
            title={issue === 'reconnect' ? 'Needs reconnecting' : undefined}
            className="flex items-center gap-3 rounded-md px-3 py-1.5 text-sm text-sidebar-foreground/90 hover:bg-sidebar-accent"
          >
            <AccountAvatar account={a} className="size-7" />
            <span className="min-w-0 flex-1 truncate">{a.display_name}</span>
            {issue && (
              <span
                className={cn('size-2 shrink-0 rounded-full', issue === 'reconnect' ? 'bg-destructive' : 'bg-warning')}
                aria-label={issue === 'reconnect' ? 'Needs reconnecting' : 'Expiring soon'}
              />
            )}
          </a>
        );
      })}
    </div>
  );
}

function SidebarContent({ boot, onNavigate }: { boot: Bootstrap; onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const navLink = (item: (typeof MAIN_NAV)[number]) => {
    const active = pathname === item.href;
    return (
      <AppLink
        key={item.href}
        href={item.href}
        onClick={onNavigate}
        className={cn(
          'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors',
          active ? 'bg-sidebar-accent text-sidebar-accent-foreground' : 'text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-foreground'
        )}
      >
        <item.icon className="size-4" aria-hidden="true" />
        <span aria-current={active ? 'page' : undefined}>{item.label}</span>
      </AppLink>
    );
  };

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto bg-sidebar px-3 py-4 text-sidebar-foreground">
      <a href="/dashboard" className="flex items-center gap-2.5 px-3 font-semibold" onClick={onNavigate}>
        <BrandMark logoUrl={boot.logoUrl} />
        <span className="truncate">{boot.siteName}</span>
      </a>

      <nav className="grid gap-1" aria-label="Main">
        {MAIN_NAV.map(navLink)}
      </nav>

      {boot.user.isAdmin && (
        <div className="grid gap-1">
          <div className="px-3 pb-1 text-xs font-medium tracking-wide text-sidebar-muted uppercase">Admin</div>
          <nav className="grid gap-1" aria-label="Admin">
            {ADMIN_NAV.map(navLink)}
          </nav>
        </div>
      )}

      <SidebarAccounts onNavigate={onNavigate} />

      <div className="mt-auto grid gap-1 border-t border-sidebar-border pt-4">
        <ThemeToggle />
        <span className="truncate px-3 py-1 text-xs text-sidebar-muted" title={boot.user.email}>
          {boot.user.email}
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={logOut}
          className="w-full justify-start text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-foreground"
        >
          <LogOutIcon /> Log out
        </Button>
      </div>
    </div>
  );
}

function Banners({ boot }: { boot: Bootstrap }) {
  const [sent, setSent] = useState(false);
  const resend = useMutation({
    mutationFn: () => api('/api/auth/resend-verification', { method: 'POST' }),
    onSuccess: () => setSent(true),
    onError: (err) => toast.error(errorMessage(err)),
  });

  const banner = 'flex flex-col gap-2 rounded-lg border px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between';
  return (
    <>
      {!boot.user.emailVerified && boot.emailEnabled && (
        <div className={cn(banner, 'border-warning/40 bg-warning/10')}>
          <span>Please verify your email address.</span>
          <Button size="sm" variant="outline" disabled={sent || resend.isPending} onClick={() => resend.mutate()}>
            {sent ? 'Sent!' : resend.isPending ? 'Sending…' : 'Resend verification email'}
          </Button>
        </div>
      )}
      {boot.planBanner && (
        <div className={cn(banner, 'border-primary/30 bg-primary/5')}>
          <span>
            {boot.planBanner === 'start'
              ? "You're on the free plan: Mastodon, Bluesky and Telegram. Start a 7-day free trial to add Facebook, Instagram, YouTube, TikTok and more."
              : 'Your trial or subscription has ended, so only Mastodon, Bluesky and Telegram still publish. Reactivate for the rest.'}
          </span>
          <Button size="sm" asChild>
            <a href="/pricing">{boot.planBanner === 'start' ? 'Choose a plan' : 'Reactivate'}</a>
          </Button>
        </div>
      )}
    </>
  );
}

// Every React page sits inside this: the always-dark sidebar from md up, and on phones a top
// bar whose menu button slides the same sidebar in.
export function AppShell({ title, wide = false, children }: { title: string; wide?: boolean; children: ReactNode }) {
  const { data: boot, isError, error } = useBootstrap();
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname } = useLocation();

  useEffect(() => setMenuOpen(false), [pathname]);

  useEffect(() => {
    if (!boot) return;
    document.title = `${title} - ${boot.siteName}`;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (icon) icon.href = boot.logoUrl || '/favicon.svg';
  }, [boot, title]);

  if (isError) {
    return <div className="p-6 text-sm text-destructive">Couldn't load the app: {errorMessage(error)}</div>;
  }
  if (!boot) {
    return (
      <div className="flex min-h-dvh">
        <div className="hidden w-64 bg-sidebar md:block" />
        <div className="flex-1 space-y-4 p-6">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-40 w-full max-w-3xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh md:flex">
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 md:block">
        <SidebarContent boot={boot} />
      </aside>

      <header className="sticky top-0 z-40 flex h-14 items-center gap-2 bg-sidebar px-2 text-sidebar-foreground md:hidden pt-[env(safe-area-inset-top)]">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Open menu"
          onClick={() => setMenuOpen(true)}
          className="hover:bg-sidebar-accent hover:text-sidebar-foreground"
        >
          <MenuIcon className="size-5" />
        </Button>
        <span className="truncate font-semibold">{title}</span>
      </header>
      <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetContent className="border-none bg-sidebar p-0 text-sidebar-foreground">
          <SheetTitle className="sr-only">Menu</SheetTitle>
          <SheetDescription className="sr-only">Pages and connected accounts</SheetDescription>
          <SidebarContent boot={boot} onNavigate={() => setMenuOpen(false)} />
        </SheetContent>
      </Sheet>

      <main className="min-w-0 flex-1 px-4 pt-4 pb-[calc(2rem+env(safe-area-inset-bottom))] sm:px-6 md:px-8 md:pt-8">
        <div className={cn('mx-auto grid grid-cols-[minmax(0,1fr)] gap-4', wide ? 'max-w-6xl' : 'max-w-3xl')}>
          <Banners boot={boot} />
          <h1 className="hidden text-2xl font-semibold tracking-tight md:block">{title}</h1>
          {children}
        </div>
      </main>
    </div>
  );
}
