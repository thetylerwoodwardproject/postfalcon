import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { useBootstrap, type Bootstrap } from '@/lib/bootstrap';
import { formatDate, formatDateTime } from '@/lib/utils';
import { AppShell } from '@/components/app-shell';
import { AppearanceCard } from '@/components/appearance-card';
import { useConfirm } from '@/components/confirm';
import { CopyField } from '@/components/copy-field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';

// The React version of views/settings.ejs + public/settings.js.

type BillingStatus = {
  planName: string;
  planStatus: string;
  renewsAt: string | null;
  cancelsAt: string | null;
  billingConfigured: boolean;
  hasBillingAccount: boolean;
  capabilities: Record<string, boolean>;
  limits: { accounts: number | null; scheduledPosts: number | null };
  usage: { accounts: number; scheduledPosts: number };
};

type TokenStatus = { exists: boolean; created_at?: string; last_used_at?: string | null };
type OAuthApp = { client_id: string; client_name: string | null; connected_at: string; last_used_at: string | null };
type Webhook = { id: number; url: string; events: string[]; last_delivery_at: string | null; last_delivery_status: number | null };

const ENTITLED = new Set(['active', 'trialing', 'past_due']);

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 py-2 sm:grid-cols-[10rem_1fr] sm:gap-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="flex flex-wrap items-center gap-2 text-sm break-all">{children}</dd>
    </div>
  );
}

function AccountCard({ boot }: { boot: Bootstrap }) {
  const { user } = boot;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Account</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="divide-y">
          <Row label="Email">
            {user.email}
            {user.emailVerified ? <Badge variant="success">Verified</Badge> : <Badge variant="destructive">Unverified</Badge>}
          </Row>
          <Row label="Member since">{formatDate(user.createdAt)}</Row>
          {user.hasGoogle && <Row label="Sign-in">Google{user.hasPassword ? ' + password' : ''}</Row>}
        </dl>
      </CardContent>
    </Card>
  );
}

// Where the subscription stands, in words (same wording as public/settings.js).
function billingStatusLine(s: BillingStatus) {
  if (s.cancelsAt) return `Cancelled. You keep access until ${formatDate(s.cancelsAt)}, and won't be charged again.`;
  switch (s.planStatus) {
    case 'trialing':
      return s.renewsAt ? `Free trial. Your first payment is on ${formatDate(s.renewsAt)}.` : 'Free trial.';
    case 'active':
      return s.renewsAt ? `Renews ${formatDate(s.renewsAt)}.` : '';
    case 'past_due':
      return 'Your last payment failed. Update your card in Manage billing to keep publishing.';
    case 'incomplete':
      return 'Free plan: Mastodon, Bluesky and Telegram. Choose a plan to add other platforms (7-day free trial).';
    case 'canceled':
      return 'Your subscription has ended. Mastodon, Bluesky and Telegram are still free; choose a plan for the rest.';
    default:
      return '';
  }
}

function useBillingStatus() {
  return useQuery({ queryKey: ['billing-status'], queryFn: () => api<BillingStatus>('/api/billing/status') });
}

function PlanCard({ boot }: { boot: Bootstrap }) {
  const queryClient = useQueryClient();
  const { data: s, isPending, isError } = useBillingStatus();

  // Back from Stripe Checkout: the webhook usually lands a moment after the redirect, so the
  // first status can still be the old one. Look again shortly.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('checkout') !== 'success') return;
    toast.success('Subscription active, thanks!');
    history.replaceState(null, '', location.pathname);
    const refetch = () => queryClient.invalidateQueries({ queryKey: ['billing-status'] });
    const timers = [setTimeout(refetch, 3000), setTimeout(refetch, 8000)];
    return () => timers.forEach(clearTimeout);
  }, [queryClient]);

  const portal = useMutation({
    mutationFn: () => api<{ url: string }>('/api/billing/portal', { method: 'POST' }),
    onSuccess: ({ url }) => {
      window.location.href = url;
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  let summary: string | null = null;
  if (s && !s.billingConfigured) summary = 'Self-hosted: no limits on connected accounts or scheduled posts.';
  else if (s && !ENTITLED.has(s.planStatus)) summary = billingStatusLine(s);
  else if (s) {
    const accounts = s.limits.accounts ?? 'unlimited';
    const posts = s.limits.scheduledPosts ?? 'unlimited';
    summary = `${s.planName} plan: ${s.usage.accounts}/${accounts} connected accounts, ${s.usage.scheduledPosts}/${posts} scheduled posts. ${billingStatusLine(s)}`.trim();
  }

  const showPortal = s?.billingConfigured && s.hasBillingAccount;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Plan</CardTitle>
        {isPending && <Skeleton className="h-4 w-2/3" />}
        {isError && <CardDescription>Failed to load plan details.</CardDescription>}
        {summary && <CardDescription>{summary}</CardDescription>}
      </CardHeader>
      {(boot.billingEnabled || showPortal) && (
        <CardFooter>
          {boot.billingEnabled && (
            <Button variant="outline" asChild>
              <a href="/pricing">See plans</a>
            </Button>
          )}
          {showPortal && (
            <Button onClick={() => portal.mutate()} disabled={portal.isPending}>
              {portal.isPending ? 'Opening…' : 'Manage billing'}
            </Button>
          )}
        </CardFooter>
      )}
    </Card>
  );
}

function ListRow({ title, detail, action }: { title: string; detail: string; action: React.ReactNode }) {
  return (
    <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <div className="truncate text-sm font-medium">{title}</div>
        <div className="text-xs text-muted-foreground">{detail}</div>
      </div>
      {action}
    </li>
  );
}

function ApiAccessCard() {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const [newToken, setNewToken] = useState<string | null>(null);

  const token = useQuery({ queryKey: ['api-token'], queryFn: () => api<TokenStatus>('/api/auth/api-token') });
  const apps = useQuery({ queryKey: ['oauth-apps'], queryFn: () => api<OAuthApp[]>('/api/oauth/apps') });

  const generate = useMutation({
    mutationFn: () => api<{ token: string }>('/api/auth/api-token', { method: 'POST' }),
    onSuccess: ({ token: value }) => {
      setNewToken(value);
      queryClient.invalidateQueries({ queryKey: ['api-token'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const revoke = useMutation({
    mutationFn: () => api('/api/auth/api-token', { method: 'DELETE' }),
    onSuccess: () => {
      setNewToken(null);
      queryClient.invalidateQueries({ queryKey: ['api-token'] });
      toast.success('Token revoked.');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const disconnect = useMutation({
    mutationFn: (clientId: string) => api(`/api/oauth/apps/${encodeURIComponent(clientId)}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['oauth-apps'] });
      toast.success('App disconnected.');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const exists = token.data?.exists;
  const onGenerate = async () => {
    if (exists) {
      const ok = await confirm('This invalidates the current token, so any connected agent will need the new one.', {
        title: 'Regenerate token?',
        confirmText: 'Regenerate',
      });
      if (!ok) return;
    }
    generate.mutate();
  };
  const onRevoke = async () => {
    const ok = await confirm('Any connected agent will stop working until you generate a new one.', {
      title: 'Revoke your API token?',
      confirmText: 'Revoke',
      destructive: true,
    });
    if (ok) revoke.mutate();
  };
  const onDisconnect = async (clientId: string) => {
    const ok = await confirm('It loses access straight away.', { title: 'Disconnect this app?', confirmText: 'Disconnect', destructive: true });
    if (ok) disconnect.mutate(clientId);
  };

  let status = 'Checking…';
  if (token.isError) status = 'Failed to load token status.';
  else if (token.data && !exists) status = 'No API token yet.';
  else if (token.data?.created_at) {
    const used = token.data.last_used_at ? `last used ${formatDateTime(token.data.last_used_at)}` : 'not used yet';
    status = `Token active. Created ${formatDate(token.data.created_at)}, ${used}.`;
  }

  return (
    <Card id="api-access">
      <CardHeader>
        <CardTitle>API access for agents</CardTitle>
        <CardDescription>
          Generate a personal API token so AI agents (via MCP) or scripts can create and manage posts on your behalf. See the{' '}
          <a href="/api-docs" className="font-medium text-primary underline underline-offset-4">
            API docs
          </a>{' '}
          for endpoints and examples.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <p className="text-sm">{status}</p>
        {newToken && <CopyField id="api-token-value" label="Your new token" value={newToken} />}
        <div className="flex flex-wrap gap-2">
          <Button onClick={onGenerate} disabled={generate.isPending || token.isPending}>
            {generate.isPending ? 'Generating…' : exists ? 'Regenerate token' : 'Generate API token'}
          </Button>
          {exists && (
            <Button variant="outline" className="text-destructive" onClick={onRevoke} disabled={revoke.isPending}>
              {revoke.isPending ? 'Revoking…' : 'Revoke token'}
            </Button>
          )}
        </div>

        <div className="grid gap-1 border-t pt-4">
          <h3 className="text-sm font-medium">Connected apps</h3>
          <p className="text-sm text-muted-foreground">
            Apps you connected by signing in instead of pasting a token, such as a Claude or ChatGPT connector.
          </p>
          {apps.isPending && <Skeleton className="mt-2 h-10" />}
          {apps.isError && <p className="text-sm text-muted-foreground">Failed to load connected apps.</p>}
          {apps.data?.length === 0 && <p className="py-2 text-sm text-muted-foreground">No connected apps.</p>}
          {!!apps.data?.length && (
            <ul className="divide-y">
              {apps.data.map((a) => (
                <ListRow
                  key={a.client_id}
                  title={a.client_name || 'Unnamed app'}
                  detail={`Connected ${formatDate(a.connected_at)}, ${a.last_used_at ? `last used ${formatDateTime(a.last_used_at)}` : 'not used yet'}`}
                  action={
                    <Button size="sm" variant="outline" className="text-destructive" onClick={() => onDisconnect(a.client_id)}>
                      Disconnect
                    </Button>
                  }
                />
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function WebhooksCard() {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const hooks = useQuery({ queryKey: ['webhooks'], queryFn: () => api<Webhook[]>('/api/v1/webhooks') });

  const add = useMutation({
    mutationFn: (value: string) => api<Webhook & { secret: string }>('/api/v1/webhooks', { method: 'POST', json: { url: value } }),
    onSuccess: (hook) => {
      setSecret(hook.secret);
      setUrl('');
      queryClient.invalidateQueries({ queryKey: ['webhooks'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/v1/webhooks/${id}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['webhooks'] }),
    onError: (err) => toast.error(errorMessage(err)),
  });

  const onRemove = async (id: number) => {
    if (await confirm('Deliveries to it stop straight away.', { title: 'Remove this webhook?', confirmText: 'Remove', destructive: true })) {
      remove.mutate(id);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Outbound webhooks</CardTitle>
        <CardDescription>
          Postfalcon POSTs a JSON payload to your endpoint when a post is published or fails. Each delivery is signed with{' '}
          <code className="rounded bg-muted px-1 font-mono text-xs">X-Postfalcon-Signature: sha256=&lt;hex&gt;</code>, an HMAC-SHA256 of the raw
          body using the signing secret.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {hooks.isPending && <Skeleton className="h-10" />}
        {hooks.isError && <p className="text-sm text-muted-foreground">Failed to load webhooks.</p>}
        {hooks.data?.length === 0 && <p className="text-sm text-muted-foreground">No webhooks yet.</p>}
        {!!hooks.data?.length && (
          <ul className="divide-y">
            {hooks.data.map((h) => (
              <ListRow
                key={h.id}
                title={h.url}
                detail={`${h.events.join(', ')}, ${
                  h.last_delivery_at ? `last delivery ${formatDateTime(h.last_delivery_at)} (HTTP ${h.last_delivery_status ?? '?'})` : 'no deliveries yet'
                }`}
                action={
                  <Button size="sm" variant="outline" className="text-destructive" onClick={() => onRemove(h.id)}>
                    Remove
                  </Button>
                }
              />
            ))}
          </ul>
        )}
        {secret && <CopyField id="webhook-secret-value" label="Signing secret" value={secret} />}
        <form
          className="grid gap-2 sm:flex sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate(url);
          }}
        >
          <div className="grid flex-1 gap-2">
            <Label htmlFor="webhook-url">Endpoint URL</Label>
            <Input
              id="webhook-url"
              type="url"
              required
              placeholder="https://example.com/hooks/postfalcon"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={add.isPending}>
            {add.isPending ? 'Adding…' : 'Add webhook'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function Field({ id, label, ...props }: { id: string; label: string } & React.ComponentProps<typeof Input>) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} {...props} />
    </div>
  );
}

function PasswordCard({ boot }: { boot: Bootstrap }) {
  const { hasPassword } = boot.user;
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const change = useMutation({
    mutationFn: () =>
      api('/api/auth/change-password', {
        method: 'POST',
        json: { currentPassword: hasPassword ? current : undefined, newPassword: next },
      }),
    onSuccess: () => {
      setCurrent('');
      setNext('');
      setAgain('');
      toast.success('Password updated. Other logged-in sessions have been signed out.');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (next !== again) {
      toast.error("New password and confirmation don't match.");
      return;
    }
    change.mutate();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{hasPassword ? 'Change password' : 'Set a password'}</CardTitle>
        <CardDescription>
          {hasPassword
            ? 'Update the password you use to log in.'
            : "You signed up with Google, so there's no password yet. Set one so you can also log in directly, in case you ever lose access to that Google account."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form className="grid max-w-sm gap-4" onSubmit={submit}>
          {hasPassword && (
            <Field id="current-password" label="Current password" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
          )}
          <Field id="new-password" label="New password" type="password" autoComplete="new-password" required minLength={8} value={next} onChange={(e) => setNext(e.target.value)} />
          <Field id="confirm-password" label="Confirm new password" type="password" autoComplete="new-password" required minLength={8} value={again} onChange={(e) => setAgain(e.target.value)} />
          <Button type="submit" className="justify-self-start" disabled={change.isPending}>
            {change.isPending ? 'Updating…' : hasPassword ? 'Update password' : 'Set password'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function DeleteAccountCard({ boot }: { boot: Bootstrap }) {
  const confirm = useConfirm();
  const [password, setPassword] = useState('');
  const del = useMutation({
    mutationFn: () => api('/api/auth/delete-account', { method: 'POST', json: { password: boot.user.hasPassword ? password : undefined } }),
    onSuccess: () => {
      window.location.href = '/login';
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await confirm('This permanently deletes your account and everything in it.', {
      title: 'Delete your account?',
      confirmText: 'Delete my account',
      destructive: true,
    });
    if (ok) del.mutate();
  };

  return (
    <Card className="border-destructive/40">
      <CardHeader>
        <CardTitle className="text-destructive">Delete account</CardTitle>
        <CardDescription>Permanently deletes your account, connected social accounts, and all scheduled posts. This cannot be undone.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="grid max-w-sm gap-4" onSubmit={submit}>
          {boot.user.hasPassword && (
            <Field id="delete-password" label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          )}
          <Button type="submit" variant="destructive" className="justify-self-start" disabled={del.isPending}>
            {del.isPending ? 'Deleting…' : 'Delete my account'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export default function SettingsPage() {
  const { data: boot } = useBootstrap();
  const billing = useBillingStatus();
  // Webhooks are a Team/Pro capability; a self-hosted server has every capability.
  const webhooks = billing.data && (!billing.data.billingConfigured || billing.data.capabilities?.webhooks);

  return (
    <AppShell title="Settings">
      {boot && (
        <>
          <AccountCard boot={boot} />
          <AppearanceCard />
          <PlanCard boot={boot} />
          <ApiAccessCard />
          {webhooks && <WebhooksCard />}
          <PasswordCard boot={boot} />
          <DeleteAccountCard boot={boot} />
        </>
      )}
    </AppShell>
  );
}
