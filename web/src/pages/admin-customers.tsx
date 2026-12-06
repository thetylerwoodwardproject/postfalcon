import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRightIcon, CopyIcon, ExternalLinkIcon } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { useBootstrap } from '@/lib/bootstrap';
import { AppShell } from '@/components/app-shell';
import { useConfirm } from '@/components/confirm';
import { Bad, DataTable, day, EmptyRow, Field, FilterBar, td, tdNowrap, when } from '@/components/admin';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { Separator } from '@/components/ui/separator';

// The React version of views/admin-customers.ejs + public/admin-customers.js: search, one
// customer's details and account actions, and sign-ups (routes/admin.js /api/admin/users*,
// /api/admin/signups, /api/admin/invites).

type UserRow = { id: number; email: string; is_admin: boolean; suspended_at: string | null; plan: string; plan_status: string; created_at: string };
type Customer = {
  user: UserRow & {
    email_verified_at: string | null;
    google_login: boolean;
    plan_interval: string | null;
    plan_renews_at: string | null;
    plan_cancels_at: string | null;
    stripe_customer_id: string | null;
    stripeDashboardUrl: string | null;
  };
  accounts: { id: number; platform: string; display_name: string | null; needs_reconnect_at: string | null; reconnect_reason: string | null; created_at: string }[];
  recentPosts: { id: number; status: string; content: string; updated_at: string; error_message: string | null; platform: string }[];
  postCounts: Record<string, number>;
  apiToken: { created_at: string; last_used_at: string | null } | null;
};
type Invite = { id: number; note: string | null; created_at: string; expires_at: string; used_at: string | null; used_by_email: string | null };
type Signups = { mode: 'open' | 'invite' | 'closed'; invites: Invite[] };

// A link made for the admin to pass on (invite, password reset), shown once with a Copy button.
function LinkField({ id, label, value }: { id: string; label: string; value: string }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.select(), [value]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success('Link copied.');
    } catch {
      input.current?.select();
      toast.warning('Select the link and copy it with Ctrl+C.');
    }
  };
  return (
    <div className="grid gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input ref={input} id={id} value={value} readOnly className="font-mono" onFocus={(e) => e.currentTarget.select()} />
        <Button type="button" variant="outline" onClick={copy}>
          <CopyIcon /> Copy
        </Button>
      </div>
    </div>
  );
}

function SearchCard({ onOpen, selectedId }: { onOpen: (id: number) => void; selectedId: number | null }) {
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const { data, error, isFetching } = useQuery({
    queryKey: ['admin', 'users', q],
    queryFn: () => api<UserRow[]>(`/api/admin/users?q=${encodeURIComponent(q)}`),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Find a customer</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <FilterBar onSubmit={() => setQ(input.trim())}>
          <Field wide>
            <Label htmlFor="customer-q">Email</Label>
            <Input id="customer-q" placeholder="contains…" autoComplete="off" value={input} onChange={(e) => setInput(e.target.value)} />
          </Field>
          <Button type="submit" disabled={isFetching}>
            Search
          </Button>
        </FilterBar>
        {error && <p className="text-sm text-destructive">Search failed: {errorMessage(error)}</p>}
        {data && data.length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">No customers match.</p>}
        {data && data.length > 0 && (
          <ul className="-mx-4 divide-y border-y sm:-mx-6">
            {data.map((u) => (
              <li key={u.id}>
                <button
                  type="button"
                  onClick={() => onOpen(u.id)}
                  aria-current={selectedId === u.id ? 'true' : undefined}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-accent aria-[current]:bg-accent sm:px-6"
                >
                  <span className="grid min-w-0 flex-1 gap-1">
                    <span className="flex flex-wrap items-center gap-2 font-medium break-all">
                      {u.email}
                      {u.is_admin && <Badge variant="secondary">admin</Badge>}
                      {u.suspended_at && <Badge variant="destructive">suspended</Badge>}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {u.plan} · {u.plan_status} · signed up {day(u.created_at)}
                    </span>
                  </span>
                  <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function SignupsCard() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data } = useQuery({ queryKey: ['admin', 'signups'], queryFn: () => api<Signups>('/api/admin/signups') });
  const [mode, setMode] = useState<Signups['mode'] | ''>('');
  const [note, setNote] = useState('');
  const [created, setCreated] = useState('');
  useEffect(() => {
    if (data) setMode(data.mode);
  }, [data]);

  const saveMode = useMutation({
    mutationFn: () => api<{ mode: Signups['mode'] }>('/api/admin/signups', { method: 'POST', json: { mode } }),
    onSuccess: ({ mode }) => {
      const labels = { open: 'Anyone can sign up.', invite: 'Sign-ups need an invite link.', closed: 'Sign-ups are closed.' };
      toast.success(labels[mode]);
      qc.invalidateQueries({ queryKey: ['admin', 'signups'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const createInvite = useMutation({
    mutationFn: () => api<{ url: string }>('/api/admin/invites', { method: 'POST', json: { note: note.trim() || undefined } }),
    onSuccess: (invite) => {
      setCreated(invite.url);
      setNote('');
      qc.invalidateQueries({ queryKey: ['admin', 'signups'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const revoke = async (id: number) => {
    if (!(await confirm('Revoke this invite link? Nobody will be able to sign up with it.', { confirmText: 'Revoke', destructive: true }))) return;
    try {
      await api(`/api/admin/invites/${id}`, { method: 'DELETE' });
      qc.invalidateQueries({ queryKey: ['admin', 'signups'] });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const now = Date.now();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign-ups</CardTitle>
        <CardDescription>Who can create an account on this server. The first account on a fresh install is always allowed.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <FilterBar onSubmit={() => saveMode.mutate()}>
          <Field wide>
            <Label htmlFor="signup-mode">New accounts</Label>
            <NativeSelect id="signup-mode" value={mode} disabled={!data} onChange={(e) => setMode(e.target.value as Signups['mode'])}>
              <option value="open">Anyone can sign up</option>
              <option value="invite">Invite link only</option>
              <option value="closed">Closed — no new accounts</option>
            </NativeSelect>
          </Field>
          <Button type="submit" disabled={!data || saveMode.isPending}>
            Save
          </Button>
        </FilterBar>

        <Separator />
        <div className="grid gap-1">
          <h3 className="text-sm font-semibold">Invite links</h3>
          <p className="text-sm text-muted-foreground">
            Each link creates one account and expires after 14 days. Copy it when it's created — it isn't shown again.
          </p>
        </div>
        <FilterBar onSubmit={() => createInvite.mutate()}>
          <Field wide>
            <Label htmlFor="invite-note">Note (optional)</Label>
            <Input id="invite-note" maxLength={200} placeholder="who it's for" autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <Button type="submit" disabled={createInvite.isPending}>
            Create invite link
          </Button>
        </FilterBar>
        {created && <LinkField id="invite-url" label="New invite link — copy it now" value={created} />}
        <DataTable head={['Note', 'Created', 'Expires', 'Status', '']} minWidth="36rem">
          {data && data.invites.length === 0 && <EmptyRow columns={5}>No invite links yet.</EmptyRow>}
          {data?.invites.map((i) => (
            <tr key={i.id}>
              <td className={`${td} break-words`}>{i.note || ''}</td>
              <td className={tdNowrap}>{day(i.created_at)}</td>
              <td className={tdNowrap}>{day(i.expires_at)}</td>
              <td className={td}>
                {i.used_at
                  ? `Used by ${i.used_by_email || 'a deleted account'} ${day(i.used_at)}`
                  : new Date(i.expires_at).getTime() < now
                    ? 'Expired'
                    : 'Unused'}
              </td>
              <td className={tdNowrap}>
                {!i.used_at && (
                  <Button variant="outline" size="sm" onClick={() => revoke(i.id)}>
                    Revoke
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </DataTable>
      </CardContent>
    </Card>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5 py-2 sm:grid-cols-[11rem_1fr] sm:gap-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm break-all">{children}</dd>
    </div>
  );
}

function Group({ title, note, children }: { title: string; note?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid gap-3">
      <Separator />
      <h3 className="text-sm font-semibold">{title}</h3>
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      {children}
    </div>
  );
}

function Actions({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">{children}</div>;
}

function CustomerCard({ id, onDeleted }: { id: number; onDeleted: () => void }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data: boot } = useBootstrap();
  const card = useRef<HTMLDivElement>(null);
  const [resetUrl, setResetUrl] = useState('');
  const [plan, setPlan] = useState('pro');
  const key = ['admin', 'user', id];
  const { data, error } = useQuery({ queryKey: key, queryFn: () => api<Customer>(`/api/admin/users/${id}`) });

  useEffect(() => {
    setResetUrl('');
    card.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [id]);

  if (error) return <p className="text-sm text-destructive">Couldn't load this customer: {errorMessage(error)}</p>;
  if (!data) return null;
  const { user, accounts, recentPosts, postCounts, apiToken } = data;

  const reload = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ['admin', 'users'] });
  };

  // Runs an account action, then reloads the panel (or, for a deletion, closes it).
  async function action<T>(opts: {
    confirm?: string;
    confirmText?: string;
    destructive?: boolean;
    path: string;
    method: string;
    body?: unknown;
    success?: string | ((result: T) => string);
    after?: (result: T) => void;
  }) {
    if (opts.confirm && !(await confirm(opts.confirm, { confirmText: opts.confirmText, destructive: opts.destructive }))) return;
    try {
      const result = await api<T>(`/api/admin/users/${user.id}${opts.path}`, { method: opts.method, json: opts.body });
      if (opts.success) toast.success(typeof opts.success === 'function' ? opts.success(result) : opts.success);
      if (opts.after) opts.after(result);
      else reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  const counts =
    Object.entries(postCounts)
      .map(([s, n]) => `${n} ${s}`)
      .join(', ') || 'none';
  const suspend = !user.suspended_at;

  return (
    <Card ref={card} className="scroll-mt-20">
      <CardHeader>
        <CardTitle className="break-all">{user.email}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <dl className="divide-y">
          <Fact label="Plan">
            {user.plan}
            {user.plan_interval ? ` (${user.plan_interval})` : ''}
          </Fact>
          <Fact label="Status">{user.plan_status}</Fact>
          <Fact label="Renews / trial ends">{day(user.plan_renews_at)}</Fact>
          <Fact label="Cancels">{day(user.plan_cancels_at)}</Fact>
          <Fact label="Stripe">
            {user.stripeDashboardUrl ? (
              <a href={user.stripeDashboardUrl} target="_blank" rel="noopener" className="inline-flex items-center gap-1 font-medium text-primary underline underline-offset-4">
                {user.stripe_customer_id} <ExternalLinkIcon className="size-3.5" />
              </a>
            ) : (
              'No Stripe customer'
            )}
          </Fact>
          <Fact label="Signed up">{when(user.created_at)}</Fact>
          <Fact label="Email verified">{user.email_verified_at ? day(user.email_verified_at) : 'No'}</Fact>
          <Fact label="Login">{user.google_login ? 'Google' : 'Email & password'}</Fact>
          <Fact label="Posts">{counts}</Fact>
        </dl>

        <Group
          title="Account"
          note={`${suspend ? 'Active.' : `Suspended since ${day(user.suspended_at)}: can't sign in, nothing of theirs publishes.`} ${
            user.email_verified_at ? 'Email verified.' : 'Email not verified yet.'
          }`}
        >
          <Actions>
            <Button
              variant="outline"
              onClick={() => action<{ url: string }>({ path: '/password-reset-link', method: 'POST', after: ({ url }) => setResetUrl(url) })}
            >
              Password reset link
            </Button>
            {!user.email_verified_at && (
              <>
                <Button
                  variant="outline"
                  onClick={() =>
                    action<{ emailConfigured: boolean }>({
                      path: '/verification-email',
                      method: 'POST',
                      success: ({ emailConfigured }) =>
                        emailConfigured
                          ? `Verification email sent to ${user.email}.`
                          : "Email isn't set up on this server, so it was only logged. Use Mark email verified instead.",
                    })
                  }
                >
                  Resend verification email
                </Button>
                <Button
                  variant="outline"
                  onClick={() =>
                    action({
                      confirm: `Mark ${user.email}'s email as verified without them clicking a link?`,
                      confirmText: 'Mark verified',
                      path: '/verify-email',
                      method: 'POST',
                      success: 'Email marked as verified.',
                    })
                  }
                >
                  Mark email verified
                </Button>
              </>
            )}
            <Button
              variant="outline"
              onClick={() =>
                action({
                  confirm: suspend
                    ? `Suspend ${user.email}? They're signed out at once, can't sign in or use their API token, and their scheduled posts fail instead of publishing. Nothing is deleted.`
                    : `Unsuspend ${user.email}? They can sign in again; posts that failed while suspended stay failed until retried.`,
                  confirmText: suspend ? 'Suspend' : 'Unsuspend',
                  destructive: suspend,
                  path: '/suspend',
                  method: 'POST',
                  body: { suspended: suspend },
                  success: suspend ? 'Account suspended.' : 'Account unsuspended.',
                })
              }
            >
              {suspend ? 'Suspend' : 'Unsuspend'}
            </Button>
            <Button
              variant="destructive"
              onClick={() =>
                action({
                  confirm: `Delete ${user.email} permanently? Their connected accounts, posts and media go too${
                    user.stripe_customer_id ? ', and their Stripe subscription is cancelled' : ''
                  }. This can't be undone.`,
                  confirmText: 'Delete account',
                  destructive: true,
                  path: '',
                  method: 'DELETE',
                  success: 'Account deleted.',
                  after: () => {
                    qc.invalidateQueries({ queryKey: ['admin', 'users'] });
                    onDeleted();
                  },
                })
              }
            >
              Delete account
            </Button>
          </Actions>
          {resetUrl && (
            <LinkField id="customer-reset-url" label="Password reset link — works once, for 24 hours. Send it to them yourself." value={resetUrl} />
          )}
        </Group>

        <Group
          title="API token"
          note={
            apiToken
              ? `Has an API token, created ${day(apiToken.created_at)}, last used ${
                  apiToken.last_used_at ? when(apiToken.last_used_at) : 'never'
                }. Revoke it if it may have leaked; they can make a new one in Settings.`
              : 'No API token.'
          }
        >
          {apiToken && (
            <Actions>
              <Button
                variant="outline"
                onClick={() =>
                  action({
                    confirm: `Revoke ${user.email}'s API token? Anything using it (scripts, AI agents) stops working until they make a new one.`,
                    confirmText: 'Revoke',
                    destructive: true,
                    path: '/api-token',
                    method: 'DELETE',
                    success: 'API token revoked.',
                  })
                }
              >
                Revoke API token
              </Button>
            </Actions>
          )}
        </Group>

        {/* Self-hosted mode has no plans to give: every account already has full access. */}
        {boot?.billingEnabled && (
          <Group
            title="Access"
            note={
              user.stripe_customer_id
                ? 'If this customer has a Stripe subscription, change their plan in Stripe instead — these buttons are refused for them.'
                : 'For review and test logins: gives the chosen plan without a Stripe subscription, or removes it.'
            }
          >
            <FilterBar>
              <Field>
                <Label htmlFor="customer-access-plan">Plan</Label>
                <NativeSelect id="customer-access-plan" value={plan} onChange={(e) => setPlan(e.target.value)}>
                  <option value="standard">Standard</option>
                  <option value="team">Team</option>
                  <option value="pro">Pro</option>
                </NativeSelect>
              </Field>
              <Button
                onClick={() =>
                  action({
                    confirm: `Give ${user.email} free ${plan} access, without a subscription?`,
                    confirmText: 'Give access',
                    path: '/access',
                    method: 'POST',
                    body: { grant: true, plan },
                    success: 'Access given.',
                  })
                }
              >
                Give free access
              </Button>
              <Button
                variant="outline"
                onClick={() =>
                  action({
                    confirm: `Remove ${user.email}'s access? They won't be able to publish until they subscribe.`,
                    confirmText: 'Remove access',
                    destructive: true,
                    path: '/access',
                    method: 'POST',
                    body: { grant: false, plan },
                    success: 'Access removed.',
                  })
                }
              >
                Remove access
              </Button>
            </FilterBar>
          </Group>
        )}

        <Group
          title="Admin"
          note={
            user.is_admin
              ? 'Can open these admin pages, switch platforms, and give access or admin rights to others.'
              : 'Admins can open these admin pages, switch platforms, and give access or admin rights to others.'
          }
        >
          <Actions>
            <Button
              variant="outline"
              onClick={() =>
                action({
                  confirm: user.is_admin
                    ? `Remove ${user.email}'s admin rights?`
                    : `Make ${user.email} an admin? They'll see every customer and can change platform and access settings.`,
                  confirmText: user.is_admin ? 'Remove admin' : 'Make admin',
                  path: '/admin',
                  method: 'POST',
                  body: { admin: !user.is_admin },
                  success: user.is_admin ? 'Admin rights removed.' : 'Admin rights given.',
                })
              }
            >
              {user.is_admin ? 'Remove admin' : 'Make admin'}
            </Button>
          </Actions>
        </Group>

        <Group title="Connected accounts">
          <DataTable head={['Platform', 'Name', 'Connected', 'Status']} minWidth="32rem">
            {accounts.length === 0 && <EmptyRow columns={4}>No connected accounts.</EmptyRow>}
            {accounts.map((a) => (
              <tr key={a.id}>
                <td className={tdNowrap}>{a.platform}</td>
                <td className={td}>{a.display_name || ''}</td>
                <td className={tdNowrap}>{day(a.created_at)}</td>
                <td className={`${td} break-words`}>
                  {a.needs_reconnect_at ? (
                    <>
                      <Bad>Needs reconnect</Bad> {a.reconnect_reason || ''}
                    </>
                  ) : (
                    'OK'
                  )}
                </td>
              </tr>
            ))}
          </DataTable>
        </Group>

        <Group title="Recent posts">
          <DataTable head={['Updated', 'Platform', 'Status', 'Text', 'Error']} minWidth="48rem">
            {recentPosts.length === 0 && <EmptyRow columns={5}>No posts.</EmptyRow>}
            {recentPosts.map((p) => (
              <tr key={p.id}>
                <td className={tdNowrap}>{when(p.updated_at)}</td>
                <td className={tdNowrap}>{p.platform}</td>
                <td className={tdNowrap}>{p.status === 'failed' ? <Bad>failed</Bad> : p.status}</td>
                <td className={`${td} break-words`}>{p.content}</td>
                <td className={`${td} break-words`}>{(p.error_message || '').slice(0, 200)}</td>
              </tr>
            ))}
          </DataTable>
        </Group>
      </CardContent>
    </Card>
  );
}

export default function AdminCustomersPage() {
  const [selected, setSelected] = useState<number | null>(null);
  return (
    <AppShell title="Admin — Customers" wide>
      <SearchCard onOpen={setSelected} selectedId={selected} />
      {selected != null && <CustomerCard id={selected} onDeleted={() => setSelected(null)} />}
      <SignupsCard />
    </AppShell>
  );
}
