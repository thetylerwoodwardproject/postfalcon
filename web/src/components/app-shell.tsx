import * as React from 'react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import {
  BarChart3Icon,
  ChevronsUpDownIcon,
  PanelLeftIcon,
  CalendarDaysIcon,
  ActivityIcon,
  LayoutDashboardIcon,
  LogOutIcon,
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
import { PlatformIcon } from '@/components/platform-icon';
import { platformName } from '@/lib/posts';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { setTheme, useAppearance } from '@/lib/appearance';

const MAIN_NAV = [
  { href: '/dashboard', label: 'Calendar', icon: CalendarDaysIcon },
  { href: '/analytics', label: 'Analytics', icon: BarChart3Icon },
  { href: '/accounts', label: 'Accounts', icon: PlugIcon },
  { href: '/settings', label: 'Settings', icon: SettingsIcon },
];

const ADMIN_NAV = [
  { href: '/admin/overview', label: 'Overview', icon: LayoutDashboardIcon },
  { href: '/admin/team', label: 'Team', icon: UsersIcon },
  { href: '/admin/platforms', label: 'Platforms', icon: ShapesIcon },
  { href: '/admin/settings', label: 'Settings', icon: SlidersHorizontalIcon },
  { href: '/admin/activity', label: 'Activity', icon: ActivityIcon },
];

// A link to another React page stays in the app; anything else loads the EJS page.
// A link that stays inside the app for pages that moved to React, and is a normal page load for
// the rest. Passes other props (and a ref) through, so it works as a Radix asChild child.
export function AppLink({ href, ...props }: React.ComponentProps<'a'> & { href: string; [data: `data-${string}`]: unknown }) {
  const path = href.split('?')[0];
  if (SPA_PATHS.has(path)) return <Link to={href} {...props} />;
  return <a href={href} {...props} />;
}

function BrandMark({ logoUrl }: { logoUrl: string | null }) {
  if (logoUrl) return <img src={logoUrl} alt="" className="size-8 shrink-0 rounded-lg object-cover" />;
  return (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
      <svg viewBox="0 0 40 40" aria-hidden="true" className="size-6">
        <path
          fillRule="evenodd"
          fill="currentColor"
          transform="rotate(20 21.5 20)"
          d="M13 9Q13 8 14 8L22 8C26.4 8 30 11.6 30 16 30 20.4 26.4 24 22 24L20 24 20 31Q20 32 19 32L14 32Q13 32 13 31ZM20 12L22 12C24.5 12 26 13.8 26 16 26 18.2 24.5 20 22 20L20 20Z"
        />
      </svg>
    </span>
  );
}

async function logOut() {
  await fetch('/api/auth/logout', { method: 'POST', headers: { 'x-csrf-token': await getCsrfToken() } });
  window.location.href = '/login';
}

// shadcn's SidebarMenuButton look: 32px rows (40px on phones), grey highlight when active.
const menuButton =
  'flex h-10 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm text-sidebar-foreground outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring data-[active=true]:bg-sidebar-accent data-[active=true]:font-medium data-[active=true]:text-sidebar-accent-foreground md:h-8 [&>svg]:size-4 [&>svg]:shrink-0';

function GroupLabel({ children }: { children: ReactNode }) {
  return <div className="flex h-8 items-center px-2 text-xs font-medium text-sidebar-foreground/70">{children}</div>;
}

function SidebarAccounts({ onNavigate }: { onNavigate?: () => void }) {
  const { data, isPending, isError } = useSocialAccounts();
  // On the dashboard an account link filters it to that account; clicking it again clears that.
  const { pathname, search } = useLocation();
  const active = pathname === '/dashboard' ? new URLSearchParams(search).get('account') : null;
  return (
    <div className="grid">
      <GroupLabel>Connected accounts</GroupLabel>
      {isPending && <Skeleton className="mx-2 h-8 bg-sidebar-accent" />}
      {isError && <p className="px-2 text-sm text-sidebar-foreground/70">Failed to load accounts</p>}
      {data?.length === 0 && <p className="px-2 text-sm text-sidebar-foreground/70">No accounts yet</p>}
      <div className="grid gap-0.5">
        {data?.map((a) => {
          const issue = connectionIssue(a);
          return (
            <AppLink
              key={a.id}
              href={active === String(a.id) ? '/dashboard' : `/dashboard?account=${a.id}`}
              onClick={onNavigate}
              title={issue === 'reconnect' ? 'Needs reconnecting' : undefined}
              data-active={active === String(a.id)}
              aria-current={active === String(a.id) ? 'page' : undefined}
              className={menuButton}
            >
              <PlatformIcon platform={a.platform} />
              <span className="sr-only">{platformName(a.platform)}:</span>
              <span className="min-w-0 flex-1 truncate" title={a.display_name}>{a.display_name}</span>
              {issue && (
                <span
                  className={cn('size-2 shrink-0 rounded-full', issue === 'reconnect' ? 'bg-destructive' : 'bg-warning')}
                  aria-label={issue === 'reconnect' ? 'Needs reconnecting' : 'Expiring soon'}
                />
              )}
            </AppLink>
          );
        })}
      </div>
    </div>
  );
}

// shadcn's NavUser: who's signed in, with theme and log out in a menu.
function UserMenu({ boot, onNavigate }: { boot: Bootstrap; onNavigate?: () => void }) {
  const { resolved } = useAppearance();
  const initial = boot.user.email.charAt(0).toUpperCase();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn(menuButton, 'h-12 md:h-12 data-[state=open]:bg-sidebar-accent')}>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-sm font-medium" aria-hidden="true">
          {initial}
        </span>
        <span className="grid min-w-0 flex-1 text-left leading-tight">
          <span className="truncate text-sm font-medium" title={boot.user.email}>{boot.user.email.split('@')[0]}</span>
          <span className="truncate text-xs text-sidebar-foreground/70">{boot.user.email}</span>
        </span>
        <ChevronsUpDownIcon className="ml-auto" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-(--radix-dropdown-menu-trigger-width) min-w-56">
        <DropdownMenuLabel className="truncate font-normal text-muted-foreground">{boot.user.email}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <AppLink href="/settings" onClick={onNavigate}>
            <SettingsIcon /> Settings
          </AppLink>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setTheme(resolved === 'dark' ? 'light' : 'dark')}>
          {resolved === 'dark' ? <SunIcon /> : <MoonIcon />}
          {resolved === 'dark' ? 'Light mode' : 'Dark mode'}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={logOut}>
          <LogOutIcon /> Log out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SidebarContent({ boot, onNavigate }: { boot: Bootstrap; onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const navLink = (item: (typeof MAIN_NAV)[number]) => {
    const active = pathname === item.href;
    return (
      <AppLink key={item.href} href={item.href} onClick={onNavigate} className={menuButton} data-active={active} aria-current={active ? 'page' : undefined}>
        <item.icon aria-hidden="true" />
        <span className="truncate">{item.label}</span>
      </AppLink>
    );
  };

  return (
    <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
      <div className="p-2">
        <a href="/dashboard" className={cn(menuButton, 'h-12 md:h-12')} onClick={onNavigate}>
          <BrandMark logoUrl={boot.logoUrl} />
          <span className="grid min-w-0 flex-1 leading-tight">
            <span className="truncate font-semibold" title={boot.siteName}>
              {boot.siteName}
            </span>
            {boot.domain && (
              <span className="truncate text-xs text-sidebar-foreground/70" title={boot.domain}>
                {boot.domain}
              </span>
            )}
          </span>
        </a>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
        <nav className="grid gap-0.5" aria-label="Main">
          {MAIN_NAV.map(navLink)}
        </nav>

        {boot.user.isAdmin && (
          <div className="grid">
            <GroupLabel>Admin</GroupLabel>
            <nav className="grid gap-0.5" aria-label="Admin">
              {ADMIN_NAV.map(navLink)}
            </nav>
          </div>
        )}

        <SidebarAccounts onNavigate={onNavigate} />
      </div>

      <div className="p-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
        <UserMenu boot={boot} onNavigate={onNavigate} />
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
        <div className={cn(banner, 'bg-muted/50')}>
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

const SIDEBAR_KEY = 'postfalcon-sidebar';

// Every React page sits inside this, laid out like shadcn's sidebar-inset blocks: the sidebar on
// the left from md up (collapsible, remembered in this browser), the page in a rounded panel
// beside it under a slim header with the sidebar toggle and the page's breadcrumb. On phones the
// same toggle slides the sidebar in as a sheet. `title` is "Section — Page" or just "Page";
// `actions` sit at the header's right.
export function AppShell({
  title,
  wide = false,
  actions,
  children,
}: {
  title: string;
  wide?: boolean | 'full';
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { data: boot, isError, error } = useBootstrap();
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(SIDEBAR_KEY) === 'collapsed');
  const { pathname } = useLocation();

  useEffect(() => setMenuOpen(false), [pathname]);

  useEffect(() => {
    if (!boot) return;
    document.title = `${title} - ${boot.siteName}`;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (icon) icon.href = boot.logoUrl || '/favicon.svg';
  }, [boot, title]);

  const toggleSidebar = () => {
    if (window.matchMedia('(min-width: 768px)').matches) {
      setCollapsed((c) => {
        localStorage.setItem(SIDEBAR_KEY, c ? 'expanded' : 'collapsed');
        return !c;
      });
    } else {
      setMenuOpen(true);
    }
  };

  if (isError) {
    return <div className="p-6 text-sm text-destructive">Couldn't load the app: {errorMessage(error)}</div>;
  }
  if (!boot) {
    return (
      <div className="flex min-h-dvh bg-sidebar">
        <div className="hidden w-64 md:block" />
        <div className="flex-1 space-y-4 bg-background p-6 md:m-2 md:ml-0 md:rounded-xl md:shadow-sm">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-40 w-full max-w-3xl" />
        </div>
      </div>
    );
  }

  const [section, page] = title.includes(' — ') ? title.split(' — ') : [null, title];

  return (
    <div className="flex min-h-dvh bg-background md:bg-sidebar">
      <aside className={cn('sticky top-0 hidden h-dvh w-64 shrink-0', !collapsed && 'md:block')}>
        <SidebarContent boot={boot} />
      </aside>
      <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetContent className="w-72 border-none bg-sidebar p-0 text-sidebar-foreground">
          <SheetTitle className="sr-only">Menu</SheetTitle>
          <SheetDescription className="sr-only">Pages and connected accounts</SheetDescription>
          <SidebarContent boot={boot} onNavigate={() => setMenuOpen(false)} />
        </SheetContent>
      </Sheet>

      <div className={cn('flex min-w-0 flex-1 flex-col md:py-2 md:pr-2', collapsed && 'md:pl-2')}>
        <div className="flex flex-1 flex-col bg-background md:rounded-xl md:shadow-sm md:ring-1 md:ring-border/60">
          <header className="sticky top-0 z-40 flex h-[calc(3rem+env(safe-area-inset-top))] shrink-0 items-center gap-2 border-b bg-background/95 px-3 pt-[env(safe-area-inset-top)] backdrop-blur md:static md:rounded-t-xl md:px-4">
            <Button variant="ghost" size="icon" className="-ml-1 size-10 md:size-7" aria-label="Toggle menu" onClick={toggleSidebar}>
              <PanelLeftIcon />
            </Button>
            <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
            <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
              <ol className="flex items-center gap-1.5 text-sm">
                {section && (
                  <>
                    <li className="hidden text-muted-foreground sm:block">{section}</li>
                    <li className="hidden text-muted-foreground sm:block" aria-hidden="true">
                      /
                    </li>
                  </>
                )}
                <li className="truncate font-medium text-foreground" aria-current="page">
                  <h1 className="truncate">{page}</h1>
                </li>
              </ol>
            </nav>
            {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
          </header>

          <main className="min-w-0 flex-1 px-4 pt-4 pb-[calc(2rem+env(safe-area-inset-bottom))] md:px-6 md:pt-6">
            <div className={cn('mx-auto grid grid-cols-[minmax(0,1fr)] gap-4 md:gap-6', wide === 'full' ? 'max-w-[96rem]' : wide ? 'max-w-6xl' : 'max-w-3xl')}>
              <Banners boot={boot} />
              {children}
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}
