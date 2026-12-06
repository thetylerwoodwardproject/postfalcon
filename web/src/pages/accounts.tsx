import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { ACCOUNTS_KEY, useSocialAccounts } from '@/lib/accounts';
import { useBootstrap } from '@/lib/bootstrap';
import { connectionIssue, PLATFORM_META, type SocialAccount } from '@/lib/platforms';
import { AppShell } from '@/components/app-shell';
import { AccountAvatar, PlatformGlyph } from '@/components/account-avatar';
import { useConfirm } from '@/components/confirm';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { Skeleton } from '@/components/ui/skeleton';

// The React version of views/accounts.ejs + public/accounts.js.

type ConnectPlatform = {
  id: string;
  label: string;
  color: string;
  status: 'live' | 'stub' | 'unsupported';
  connect: 'oauth' | 'token' | 'manual' | string;
  connectPath?: string;
  hint?: string;
};
type ConnectOptions = { platforms: ConnectPlatform[]; enabledIds: string[]; lockedIds: string[] };
type Boards = { boards: { id: string; name: string; usable: boolean }[]; selected_board_id: string | null };

const link = 'font-medium text-primary underline underline-offset-4';

function useConnectOptions() {
  return useQuery({ queryKey: ['connect-options'], queryFn: () => api<ConnectOptions>('/api/app/connect-options') });
}

// Pinterest Pins go to one board per account; this picks which. Boards Pinterest refused
// Pins on (sandbox leftovers, for one) are labelled rather than hidden.
function PinterestBoard({ accountId }: { accountId: number }) {
  const queryClient = useQueryClient();
  const key = ['pinterest-boards', accountId];
  const { data, isPending, isError, error } = useQuery({ queryKey: key, queryFn: () => api<Boards>(`/api/pinterest/accounts/${accountId}/boards`) });
  const save = useMutation({
    mutationFn: (boardId: string) =>
      api<{ board_name: string }>(`/api/pinterest/accounts/${accountId}/board`, { method: 'PATCH', json: { board_id: boardId } }),
    onSuccess: (saved, boardId) => {
      toast.success(`Pins will go to “${saved.board_name}”.`);
      queryClient.setQueryData<Boards>(key, (old) => (old ? { ...old, selected_board_id: boardId } : old));
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const boards = data?.boards ?? [];
  const known = boards.some((b) => b.id === data?.selected_board_id);
  return (
    <div className="grid gap-1.5 sm:max-w-xs">
      <Label htmlFor={`board-${accountId}`} className="text-xs text-muted-foreground">
        Pins go to
      </Label>
      <NativeSelect
        id={`board-${accountId}`}
        title={isError ? errorMessage(error) : undefined}
        disabled={isPending || isError || boards.length === 0 || save.isPending}
        value={known ? data!.selected_board_id! : ''}
        onChange={(e) => save.mutate(e.target.value)}
      >
        {isPending && <option value="">Loading boards…</option>}
        {isError && <option value="">Couldn't load boards</option>}
        {data && boards.length === 0 && <option value="">No boards. Create one on Pinterest</option>}
        {data && boards.length > 0 && !known && (
          <option value="" disabled>
            Choose a board…
          </option>
        )}
        {boards.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
            {b.usable ? '' : " (doesn't accept Pins)"}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

function IssueBadge({ account }: { account: SocialAccount }) {
  const issue = connectionIssue(account);
  if (issue === 'reconnect') {
    return (
      <Badge variant="destructive" title={account.reconnect_reason || undefined}>
        Needs reconnecting
      </Badge>
    );
  }
  if (issue === 'expiring' && account.token_expires_at) {
    const days = Math.max(0, Math.ceil((new Date(account.token_expires_at).getTime() - Date.now()) / 86400000));
    return (
      <Badge variant="outline" className="border-warning/50 bg-warning/10">
        {days === 0 ? 'Expires today' : `Expires in ${days} day${days === 1 ? '' : 's'}`}
      </Badge>
    );
  }
  return null;
}

function ConnectedAccounts({ options }: { options?: ConnectOptions }) {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const { data: accounts, isPending, isError } = useSocialAccounts();
  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/v1/social-accounts/${id}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY }),
    onError: (err) => toast.error(errorMessage(err)),
  });

  // Where each platform's Reconnect button goes: its OAuth start URL, or the connect form below.
  const reconnectTarget = (platform: string) => {
    if (platform === 'instagram') return '/api/facebook/connect';
    const p = options?.platforms.find((x) => x.id === platform);
    if (!p) return null;
    return p.connect === 'oauth' && p.connectPath ? p.connectPath : `#connect-${p.id}`;
  };

  const onRemove = async (a: SocialAccount) => {
    const ok = await confirm('All of its scheduled and past posts will be deleted too.', {
      title: `Remove ${a.display_name}?`,
      confirmText: 'Remove',
      destructive: true,
    });
    if (ok) remove.mutate(a.id);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Connected accounts</CardTitle>
      </CardHeader>
      <CardContent>
        {isPending && <Skeleton className="h-12" />}
        {isError && <p className="text-sm text-muted-foreground">Failed to load accounts.</p>}
        {accounts?.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No accounts connected yet. Pick a platform below: it only takes a minute, and you can schedule your first post straight after.
          </p>
        )}
        {!!accounts?.length && (
          <ul className="divide-y">
            {accounts.map((a) => {
              const issue = connectionIssue(a);
              const target = issue ? reconnectTarget(a.platform) : null;
              return (
                <li key={a.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <AccountAvatar account={a} className="size-10" />
                    <div className="grid min-w-0 flex-1 gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium">{a.display_name}</span>
                        <span className="text-xs text-muted-foreground">{PLATFORM_META[a.platform]?.name ?? a.platform}</span>
                        <IssueBadge account={a} />
                      </div>
                      {a.platform === 'pinterest' && <PinterestBoard accountId={a.id} />}
                    </div>
                  </div>
                  <div className="flex gap-2 sm:shrink-0">
                    {target && (
                      <Button size="sm" asChild className="flex-1 sm:flex-none">
                        <a href={target}>Reconnect</a>
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="flex-1 text-destructive sm:flex-none"
                      disabled={remove.isPending && remove.variables === a.id}
                      onClick={() => onRemove(a)}
                    >
                      Remove
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function ConnectCard({ id, platform, title, children }: { id?: string; platform?: string; title: string; children: ReactNode }) {
  return (
    <Card id={id} className="scroll-mt-20 gap-3 sm:gap-4">
      <CardHeader className="flex-row items-center gap-3">
        {platform && (
          <span
            className="flex size-8 shrink-0 items-center justify-center rounded-lg text-white"
            style={{ background: PLATFORM_META[platform]?.color ?? '#666' }}
          >
            <PlatformGlyph platform={platform} className="size-4" />
          </span>
        )}
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">{children}</CardContent>
    </Card>
  );
}

function Hint({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

function useConnect<T>(path: string, done: string, reset: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: T) => api(path, { method: 'POST', json: body }),
    onSuccess: () => {
      reset();
      toast.success(done);
      queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
}

function MastodonConnect() {
  const [instance, setInstance] = useState('');
  // The CSP's form-action 'self' also covers the redirect after a submit, so a GET form that
  // 302s to the user's instance would be blocked. Navigating from script isn't a submission.
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = instance.trim();
    if (value) window.location.href = `/api/mastodon/connect?instance=${encodeURIComponent(value)}`;
  };
  return (
    <ConnectCard id="connect-mastodon" platform="mastodon" title="Mastodon">
      <Hint>Enter your instance domain to connect via OAuth.</Hint>
      <form className="grid gap-2 sm:flex" onSubmit={submit}>
        <Input aria-label="Instance domain" placeholder="yourinstance.social" required value={instance} onChange={(e) => setInstance(e.target.value)} />
        <Button type="submit">Connect Mastodon</Button>
      </form>
    </ConnectCard>
  );
}

function TelegramConnect() {
  const [token, setToken] = useState('');
  const [chat, setChat] = useState('');
  const connect = useConnect<{ token: string; chat_id: string }>('/api/telegram/connect', 'Telegram channel connected.', () => {
    setToken('');
    setChat('');
  });
  return (
    <ConnectCard id="connect-telegram" platform="telegram" title="Telegram">
      <Hint>
        Create a bot with{' '}
        <a href="https://t.me/botfather" target="_blank" rel="noopener" className={link}>
          @BotFather
        </a>
        , add it to your channel as an admin, then paste its token and the channel (e.g. <code className="font-mono">@yourchannel</code>).
      </Hint>
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          connect.mutate({ token: token.trim(), chat_id: chat.trim() });
        }}
      >
        <Input aria-label="Bot token" placeholder="Bot token (123456789:AA…)" required value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
        <Input aria-label="Channel" placeholder="@yourchannel or -100…" required value={chat} onChange={(e) => setChat(e.target.value)} />
        <Button type="submit" className="sm:justify-self-start" disabled={connect.isPending}>
          {connect.isPending ? 'Connecting…' : 'Connect Telegram'}
        </Button>
      </form>
    </ConnectCard>
  );
}

function BlueskyConnect() {
  const [handle, setHandle] = useState('');
  const [password, setPassword] = useState('');
  const connect = useConnect<{ handle: string; app_password: string }>('/api/bluesky/connect', 'Bluesky account connected.', () => {
    setHandle('');
    setPassword('');
  });
  return (
    <ConnectCard id="connect-bluesky" platform="bluesky" title="Bluesky">
      <Hint>
        Enter your handle and an{' '}
        <a href="https://bsky.app/settings/app-passwords" target="_blank" rel="noopener" className={link}>
          app password
        </a>{' '}
        (Settings → App Passwords), not your main account password.
      </Hint>
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          connect.mutate({ handle: handle.trim(), app_password: password.trim() });
        }}
      >
        <Input aria-label="Handle" placeholder="yourname.bsky.social" required value={handle} onChange={(e) => setHandle(e.target.value)} autoCapitalize="none" />
        <Input aria-label="App password" placeholder="xxxx-xxxx-xxxx-xxxx" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
        <Button type="submit" className="sm:justify-self-start" disabled={connect.isPending}>
          {connect.isPending ? 'Connecting…' : 'Connect Bluesky'}
        </Button>
      </form>
    </ConnectCard>
  );
}

function PlaceholderConnect({ stubs }: { stubs: ConnectPlatform[] }) {
  const [platform, setPlatform] = useState(stubs[0].id);
  const [name, setName] = useState('');
  const connect = useConnect<{ platform: string; display_name: string }>('/api/v1/social-accounts', 'Placeholder account added.', () => setName(''));
  return (
    <ConnectCard title="Other platforms">
      <Hint>
        {stubs.map((p) => p.label).join(', ')} aren't wired up to real posting yet. This adds a placeholder account, useful for testing scheduling.
      </Hint>
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          connect.mutate({ platform, display_name: name });
        }}
      >
        <NativeSelect aria-label="Platform" value={platform} onChange={(e) => setPlatform(e.target.value)}>
          {stubs.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </NativeSelect>
        <Input aria-label="Display name" placeholder="Display name (e.g. @handle)" required value={name} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" className="sm:justify-self-start" disabled={connect.isPending}>
          {connect.isPending ? 'Adding…' : 'Add placeholder account'}
        </Button>
      </form>
    </ConnectCard>
  );
}

function ConnectOptionsSection({ options }: { options: ConnectOptions }) {
  const { data: boot } = useBootstrap();
  const { platforms, enabledIds, lockedIds } = options;
  const isLocked = (id: string) => lockedIds.includes(id);
  const isOn = (id: string) => enabledIds.includes(id) && !isLocked(id);
  const fbOn = isOn('facebook');
  const igOn = isOn('instagram');
  const locked = lockedIds.map((id) => platforms.find((p) => p.id === id)).filter((p): p is ConnectPlatform => !!p);
  const oauth = platforms.filter((p) => p.connect === 'oauth' && p.connectPath && p.id !== 'facebook' && !isLocked(p.id));
  const stubs = platforms.filter((p) => p.status === 'stub' && p.connect === 'manual');
  const unsupported = platforms.filter((p) => p.status === 'unsupported');
  const lapsed = boot?.planBanner === 'lapsed';
  const fbLabel = fbOn && igOn ? 'Facebook & Instagram' : fbOn ? 'Facebook' : 'Instagram';

  return (
    <section className="grid gap-4">
      <h2 className="text-lg font-semibold">Connect a platform</h2>
      <div className="grid gap-4 lg:grid-cols-2">
        {isOn('mastodon') && <MastodonConnect />}
        {(fbOn || igOn) && (
          <ConnectCard id="connect-facebook" platform={fbOn ? 'facebook' : 'instagram'} title={fbLabel}>
            <Hint>
              {fbOn && igOn
                ? 'Connects any Facebook Pages you manage, and their linked Instagram business accounts.'
                : fbOn
                  ? 'Connects any Facebook Pages you manage.'
                  : 'Connects the Instagram business accounts linked to Facebook Pages you manage (you log in with Facebook).'}
            </Hint>
            <Button asChild className="sm:justify-self-start">
              <a href="/api/facebook/connect">Connect {fbOn && igOn ? 'Facebook / Instagram' : fbLabel}</a>
            </Button>
          </ConnectCard>
        )}
        {isOn('telegram') && <TelegramConnect />}
        {isOn('bluesky') && <BlueskyConnect />}
        {oauth.map((p) => (
          <ConnectCard key={p.id} id={`connect-${p.id}`} platform={p.id} title={p.label}>
            {p.hint && <Hint>{p.hint}</Hint>}
            {p.id === 'youtube' && (
              <Hint>
                Postfalcon uses YouTube API Services. By connecting, you agree to the{' '}
                <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener" className={link}>
                  YouTube Terms of Service
                </a>
                ; see also the{' '}
                <a href="https://policies.google.com/privacy" target="_blank" rel="noopener" className={link}>
                  Google Privacy Policy
                </a>
                .
              </Hint>
            )}
            <Button asChild className="sm:justify-self-start">
              <a href={p.connectPath}>Connect {p.label}</a>
            </Button>
          </ConnectCard>
        ))}
        {locked.length > 0 && (
          <ConnectCard id="connect-paid" title="With a paid plan">
            <Hint>
              {lapsed
                ? 'Renew your plan to connect these again. Your Mastodon, Bluesky and Telegram accounts keep working either way.'
                : 'Your free plan covers Mastodon, Bluesky and Telegram. Try any paid plan free for 7 days to add these too.'}
            </Hint>
            <div className="flex flex-wrap gap-2">
              {locked.map((p) => (
                <span key={p.id} className="inline-flex items-center gap-2 rounded-md border px-2 py-1 text-sm">
                  <span className="flex size-5 items-center justify-center rounded text-white" style={{ background: p.color }}>
                    <PlatformGlyph platform={p.id} className="size-3" />
                  </span>
                  {p.label}
                </span>
              ))}
            </div>
            <Button asChild className="sm:justify-self-start">
              <a href="/pricing">{lapsed ? 'See plans' : 'Start free trial'}</a>
            </Button>
          </ConnectCard>
        )}
        {stubs.length > 0 && <PlaceholderConnect stubs={stubs} />}
        {unsupported.length > 0 && (
          <ConnectCard title="Not yet available">
            <Hint>These platforms have no public content-publishing API to schedule against.</Hint>
            <ul className="grid gap-1 text-sm">
              {unsupported.map((p) => (
                <li key={p.id}>
                  <strong>{p.label}</strong>
                  {p.hint ? `: ${p.hint}` : ''}
                </li>
              ))}
            </ul>
          </ConnectCard>
        )}
      </div>
    </section>
  );
}

// ?error= from a connect flow's callback (routes/<platform>.js).
function useConnectErrors() {
  useEffect(() => {
    const error = new URLSearchParams(location.search).get('error');
    if (!error) return;
    if (error === 'plan_limit') {
      toast.error(
        "Not connected: this platform needs a plan (Mastodon, Bluesky and Telegram are free), or your plan's channel limit was reached. Start a free trial or upgrade.",
        { action: { label: 'See plans', onClick: () => (window.location.href = '/pricing') } }
      );
    } else if (error === 'facebook_no_pages') {
      toast.error("Facebook didn't share any Pages. Connect again and tick at least one Page (and its Instagram account) when Facebook asks which to allow.");
    }
    history.replaceState(null, '', location.pathname);
  }, []);
}

export default function AccountsPage() {
  const options = useConnectOptions();
  useConnectErrors();
  return (
    <AppShell title="Accounts" wide>
      <ConnectedAccounts options={options.data} />
      {options.isPending && <Skeleton className="h-40" />}
      {options.isError && (
        <p className="text-sm text-muted-foreground">Couldn't load the platforms. Try reloading the page.</p>
      )}
      {options.data && <ConnectOptionsSection options={options.data} />}
    </AppShell>
  );
}
