import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCwIcon } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { PLATFORM_META } from '@/lib/platforms';
import { AppShell } from '@/components/app-shell';
import { useConfirm } from '@/components/confirm';
import {
  ago,
  Bad,
  bytes,
  Check,
  CheckList,
  Code,
  DataTable,
  EmptyRow,
  Field,
  FilterBar,
  td,
  tdNowrap,
  Tile,
  Tiles,
  when,
  type CheckLevel,
} from '@/components/admin';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { Skeleton } from '@/components/ui/skeleton';

// The React version of views/admin-overview.ejs + public/admin-overview.js: GET /api/admin/overview
// (lib/adminStatus.js), whose parts can each come back as { error } on their own, plus alerts,
// failed posts, version and backups from their own endpoints.

type Part<T> = T | { error: string };
type SetupCheck = { level: CheckLevel; title: string; detail?: string };
type Setup = { checks: SetupCheck[]; platforms: { name: string; enabled: boolean; configured: boolean }[] };
type Scheduler = {
  startedAt: string | null;
  lastTickAt: string | null;
  lastError: string | null;
  overduePosts: number;
  oldestOverdue: string | null;
  stuckPosting: number;
};
type Publishing = {
  byPlatform: { platform: string; posted: number; failed: number }[];
  needsReconnect: { needs_reconnect_at: string; platform: string; display_name: string | null; email: string; reconnect_reason: string | null }[];
};
type Business = {
  mrrUsd: number;
  planMix: Record<string, number>;
  paying: number;
  past_due: number;
  trialing: number;
  trials: { conversionRate: number | null; converted: number; ended: number };
  signups_7d: number;
  signups_30d: number;
  canceledThisMonth: number;
  cancelling: number;
  accounts_total: number;
  never_started: number;
};
type Storage = {
  local: { bytes: number; files: number };
  bucket: { bytes: number; files: number; checkedAt: string } | null;
  bucketFreeBytes: number;
  mediaRows: number;
  retentionDays: number;
};
type Overview = { setup: Part<Setup>; scheduler: Part<Scheduler>; publishing: Part<Publishing>; business: Part<Business>; storage: Part<Storage> };
type Alert = { title: string; detail: string | null; active_since: string };
type Alerts = { alerts: Alert[]; emailsOn: boolean; emailConfigured: boolean };
type FailedPost = { id: number; updated_at: string; platform: string; display_name: string | null; email: string; error_message: string | null };
type Version = {
  version: string | null;
  commit: string | null;
  upstream: { disabled?: boolean; error?: string; repo?: string; behindBy?: number | null; latestCommit?: string; latestDate?: string };
  pendingMigrations: string[];
};
type Backups = { dir: string; copiedToBucket: boolean; backups: { name: string; at: string; bytes: number }[] };

function failed<T>(part: Part<T> | undefined): part is { error: string } {
  return Boolean(part && typeof part === 'object' && 'error' in part);
}

function Section({ title, description, children }: { title: string; description?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className="grid gap-4">{children}</CardContent>
    </Card>
  );
}

function Subhead({ children }: { children: React.ReactNode }) {
  return <h3 className="mt-2 text-sm font-semibold">{children}</h3>;
}

function AlertsSection() {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['admin', 'alerts'], queryFn: () => api<Alerts>('/api/admin/alerts') });
  const check = useMutation({
    mutationFn: () => api<{ alerts: Alert[]; emailedTo: string[] }>('/api/admin/alerts/check', { method: 'POST' }),
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ['admin', 'alerts'] });
      const sent = result.emailedTo.length ? ` Emailed ${result.emailedTo.length} admin(s).` : '';
      const msg = `${result.alerts.length ? `${result.alerts.length} problem(s) found.` : 'No problems found.'}${sent}`;
      if (result.alerts.length) toast.warning(msg);
      else toast.success(msg);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  let note = 'Checked every 10 minutes; admins are emailed when a problem starts, daily while it lasts, and when it clears.';
  if (data && !data.emailsOn) note = 'Checked every 10 minutes. Alert emails are off (Admin → Settings), so problems only show here.';
  else if (data && !data.emailConfigured) note += " Email isn't set up on this server, so they're only written to the log.";

  return (
    <Section title="Alerts" description={note}>
      <CheckList>
        {error && <Check level="warn" title="Couldn't load alerts" detail={errorMessage(error)} />}
        {data &&
          (data.alerts.length ? (
            data.alerts.map((a, i) => <Check key={i} level="error" title={a.title} detail={`${a.detail || ''} Since ${when(a.active_since)}.`} />)
          ) : (
            <Check level="ok" title="No problems right now" />
          ))}
      </CheckList>
      <div>
        <Button variant="outline" onClick={() => check.mutate()} disabled={check.isPending}>
          {check.isPending ? 'Checking…' : 'Check now'}
        </Button>
      </div>
    </Section>
  );
}

function SetupSection({ setup }: { setup: Part<Setup> }) {
  return (
    <Section title="Setup" description="Settings to fix before (or after) launch. Red is broken now; amber is a test or temporary setting.">
      {failed(setup) ? (
        <CheckList>
          <Check level="error" title="Setup checks failed" detail={`Couldn't load: ${setup.error}`} />
        </CheckList>
      ) : (
        <>
          <CheckList>
            {setup.checks.map((c, i) => (
              <Check key={i} level={c.level} title={c.title} detail={c.detail} />
            ))}
          </CheckList>
          <Subhead>Platforms</Subhead>
          <div className="flex flex-wrap gap-2">
            {setup.platforms.map((p) => {
              const note = !p.enabled ? ' (off)' : !p.configured ? ' (no credentials)' : '';
              const on = p.enabled && p.configured;
              return (
                <Badge key={p.name} variant={on ? 'success' : 'secondary'}>
                  {p.enabled ? '✓' : '✕'} {p.name}
                  {note}
                </Badge>
              );
            })}
          </div>
        </>
      )}
    </Section>
  );
}

function SchedulerSection({ s }: { s: Part<Scheduler> }) {
  if (failed(s)) {
    return (
      <Section title="Scheduler">
        <CheckList>
          <Check level="error" title="Scheduler status failed" detail={`Couldn't load: ${s.error}`} />
        </CheckList>
      </Section>
    );
  }
  const lastTickMs = s.lastTickAt ? Date.now() - new Date(s.lastTickAt).getTime() : null;
  return (
    <Section title="Scheduler">
      <CheckList>
        {!s.startedAt ? (
          <Check level="error" title="Scheduler is not running in this process" detail="Posts will not publish. Check pm2 for the app process." />
        ) : lastTickMs === null || lastTickMs > 3 * 60 * 1000 ? (
          <Check
            level={s.lastTickAt ? 'error' : 'warn'}
            title={`Last run ${ago(s.lastTickAt)}`}
            detail={`It should run every minute. Started ${when(s.startedAt)}.`}
          />
        ) : (
          <Check level="ok" title={`Running — last run ${ago(s.lastTickAt)}`} detail={`Started ${when(s.startedAt)}.`} />
        )}
        {s.lastError && <Check level="error" title="Last run failed" detail={s.lastError} />}
        {s.overduePosts > 0 && (
          <Check level="error" title={`${s.overduePosts} post(s) overdue`} detail={`Scheduled but not sent; oldest due ${when(s.oldestOverdue)}.`} />
        )}
        {s.stuckPosting > 0 && (
          <Check
            level="warn"
            title={`${s.stuckPosting} post(s) stuck publishing`}
            detail='In "posting" for over 15 minutes, usually after a restart mid-upload.'
          />
        )}
      </CheckList>
    </Section>
  );
}

function BackupsSection() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data, error } = useQuery({ queryKey: ['admin', 'backups'], queryFn: () => api<Backups>('/api/admin/backups') });
  const reload = () => qc.invalidateQueries({ queryKey: ['admin', 'backups'] });

  const backupNow = useMutation({
    mutationFn: () => api<{ bytes: number; uploaded: boolean }>('/api/admin/backups', { method: 'POST' }),
    onSuccess: (r) => {
      toast.success(`Backed up (${bytes(r.bytes)})${r.uploaded ? ', and copied to the bucket' : ''}.`);
      reload();
    },
    onError: (err) => toast.error(`Backup failed: ${errorMessage(err)}`),
  });

  const remove = async (name: string) => {
    const count = data?.backups.length ?? 0;
    const warning =
      count <= 1
        ? `Delete ${name}? It's your only backup: until the next one (tonight at 03:30, or Back up now) there's nothing to restore from.`
        : `Delete ${name}? Its copy in the bucket goes too. This can't be undone.`;
    if (!(await confirm(warning, { confirmText: 'Delete backup', destructive: true }))) return;
    try {
      await api(`/api/admin/backups/${encodeURIComponent(name)}`, { method: 'DELETE' });
      toast.success('Backup deleted.');
      reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const note = data
    ? `Nightly at 03:30 (server time); the last 7 are kept in ${data.dir}${
        data.copiedToBucket ? ' and copied to the bucket' : ' on this server only — set S3_BUCKET to keep copies off it too'
      }.`
    : 'Nightly at 03:30 (server time); the last 7 are kept.';

  return (
    <Section title="Backups" description={note}>
      <div>
        <Button onClick={() => backupNow.mutate()} disabled={backupNow.isPending}>
          {backupNow.isPending ? 'Backing up…' : 'Back up now'}
        </Button>
      </div>
      <DataTable head={['File', 'Taken', 'Size', '']} minWidth="36rem">
        {error && <EmptyRow columns={4}>Couldn't list backups: {errorMessage(error)}</EmptyRow>}
        {data && data.backups.length === 0 && <EmptyRow columns={4}>No backups yet. Take one now.</EmptyRow>}
        {data?.backups.map((b) => (
          <tr key={b.name}>
            <td className={td}>
              <Code>{b.name}</Code>
            </td>
            <td className={tdNowrap}>
              {when(b.at)} ({ago(b.at)})
            </td>
            <td className={tdNowrap}>{bytes(b.bytes)}</td>
            <td className={tdNowrap}>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" asChild>
                  <a href={`/api/admin/backups/${encodeURIComponent(b.name)}`} download>
                    Download
                  </a>
                </Button>
                <Button variant="outline" size="sm" onClick={() => remove(b.name)}>
                  Delete
                </Button>
              </div>
            </td>
          </tr>
        ))}
      </DataTable>
      <details className="rounded-lg border p-3 text-sm [&_p]:mt-2">
        <summary className="cursor-pointer font-medium">How to restore a backup</summary>
        <p>
          Download the file (or use it where it is, in <Code>{data?.dir ?? 'backups/'}</Code>), stop the app, then run:
        </p>
        <p>
          <Code>pg_restore --clean --if-exists --no-owner --single-transaction -d "$DATABASE_URL" &lt;file&gt;.dump</Code>
        </p>
        <p>
          With Docker: <Code>docker compose stop app</Code>, then{' '}
          <Code>
            docker compose exec -T db pg_restore --clean --if-exists --no-owner --single-transaction -U postfalcon -d postfalcon &lt;
            &lt;file&gt;.dump
          </Code>
          , then <Code>docker compose start app</Code>. Everything since the backup was taken is replaced.
        </p>
        <p>
          <strong>Before starting the app again</strong>, turn overdue posts into drafts. Posts due after the backup was taken may already be
          live, and the scheduler would publish them a second time:
        </p>
        <p>
          <Code>
            psql "$DATABASE_URL" -c "UPDATE posts SET status = 'draft' WHERE status IN ('scheduled','posting') AND scheduled_for &lt; now();"
          </Code>
        </p>
        <p>
          With Docker: <Code>docker compose exec -T db psql -U postfalcon -d postfalcon -c "…same UPDATE…"</Code>. Then check those drafts
          against each platform and reschedule only the ones that didn't go out.
        </p>
        <p>
          The dump doesn't hold uploaded media (the uploads folder or bucket) or <Code>.env</Code>; back those up too. Connected accounts'
          tokens are inside the dump, so keep backup files private.
        </p>
      </details>
    </Section>
  );
}

function EmailSection() {
  const [to, setTo] = useState('');
  const [result, setResult] = useState('');
  const send = useMutation({
    mutationFn: () =>
      api<{ from: string; to: string; response?: string }>('/api/admin/email/test', { method: 'POST', json: to.trim() ? { to: to.trim() } : {} }),
    onMutate: () => setResult(''),
    onSuccess: (sent) =>
      setResult(`Sent from ${sent.from} to ${sent.to}. The mail server said: ${sent.response || 'OK'}. Check that inbox (and its spam folder).`),
    onError: (err) => setResult(`Not sent: ${errorMessage(err)}`),
  });
  return (
    <Section
      title="Email"
      description="Sends a real test message and shows what the mail server answered, so a wrong From address or unverified domain shows up here instead of as emails that never arrive."
    >
      <FilterBar onSubmit={() => send.mutate()}>
        <Field wide>
          <Label htmlFor="test-email-to">Send to</Label>
          <Input id="test-email-to" type="email" placeholder="your email" autoComplete="off" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Button type="submit" disabled={send.isPending}>
          {send.isPending ? 'Sending…' : 'Send test email'}
        </Button>
      </FilterBar>
      {result && (
        <p className="text-sm text-muted-foreground break-words" role="status">
          {result}
        </p>
      )}
    </Section>
  );
}

const PLATFORM_IDS = Object.keys(PLATFORM_META).filter((id) => id !== 'twitter');

function FailedPosts() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [hours, setHours] = useState('24');
  const [platform, setPlatform] = useState('');
  const params = new URLSearchParams({ hours });
  if (platform) params.set('platform', platform);
  const key = ['admin', 'failed-posts', hours, platform];
  const { data, error } = useQuery({ queryKey: key, queryFn: () => api<FailedPost[]>(`/api/admin/failed-posts?${params}`) });

  const retry = async (ids: number[], confirmMessage?: string) => {
    if (confirmMessage && !(await confirm(confirmMessage, { confirmText: 'Retry' }))) return;
    try {
      const { retried } = await api<{ retried: number[] }>('/api/admin/failed-posts/retry', { method: 'POST', json: { ids: ids.map(Number) } });
      toast.success(`${retried.length} post${retried.length === 1 ? '' : 's'} queued again; they go out within a minute.`);
      qc.invalidateQueries({ queryKey: ['admin', 'failed-posts'] });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const posts = data ?? [];
  return (
    <>
      <Subhead>Failed posts</Subhead>
      <p className="text-sm text-muted-foreground">
        Every customer's. After an outage (a platform down for a while), retry them all at once: each goes out on the next scheduler run, and
        one still failing for its own reason just fails again.
      </p>
      <FilterBar>
        <Field>
          <Label htmlFor="failed-hours">In the last</Label>
          <NativeSelect id="failed-hours" value={hours} onChange={(e) => setHours(e.target.value)}>
            <option value="1">hour</option>
            <option value="24">24 hours</option>
            <option value="168">7 days</option>
          </NativeSelect>
        </Field>
        <Field>
          <Label htmlFor="failed-platform">Platform</Label>
          <NativeSelect id="failed-platform" value={platform} onChange={(e) => setPlatform(e.target.value)}>
            <option value="">All</option>
            {PLATFORM_IDS.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Button
          disabled={posts.length === 0}
          onClick={() =>
            retry(
              posts.map((p) => p.id),
              `Retry all ${posts.length} failed posts shown? They go out on the next scheduler run, for every customer they belong to.`
            )
          }
        >
          {posts.length ? `Retry all ${posts.length} shown` : 'Retry all shown'}
        </Button>
      </FilterBar>
      <DataTable head={['Time', 'Platform', 'Account', 'Customer', 'Reason', '']} minWidth="52rem">
        {error && <EmptyRow columns={6}>Couldn't load failed posts: {errorMessage(error)}</EmptyRow>}
        {data && posts.length === 0 && <EmptyRow columns={6}>No failed posts in this window.</EmptyRow>}
        {posts.map((f) => (
          <tr key={f.id}>
            <td className={tdNowrap}>{when(f.updated_at)}</td>
            <td className={tdNowrap}>{f.platform}</td>
            <td className={td}>{f.display_name || ''}</td>
            <td className={td}>{f.email}</td>
            <td className={`${td} break-words`}>{(f.error_message || '').slice(0, 300)}</td>
            <td className={tdNowrap}>
              <Button variant="outline" size="sm" onClick={() => retry([f.id])}>
                Retry
              </Button>
            </td>
          </tr>
        ))}
      </DataTable>
    </>
  );
}

function PublishingSection({ p }: { p: Part<Publishing> }) {
  return (
    <Section title="Publishing — last 24 hours">
      <DataTable head={['Platform', 'Published', 'Failed']} minWidth="20rem">
        {failed(p) ? (
          <EmptyRow columns={3}>Couldn't load: {p.error}</EmptyRow>
        ) : p.byPlatform.length === 0 ? (
          <EmptyRow columns={3}>Nothing published or failed in the last 24 hours.</EmptyRow>
        ) : (
          p.byPlatform.map((r) => (
            <tr key={r.platform}>
              <td className={td}>{r.platform}</td>
              <td className={`${tdNowrap} tabular-nums`}>{r.posted}</td>
              <td className={`${tdNowrap} tabular-nums`}>{r.failed ? <Bad>{r.failed}</Bad> : 0}</td>
            </tr>
          ))
        )}
      </DataTable>
      <FailedPosts />
      {!failed(p) && (
        <>
          <Subhead>Accounts needing reconnect</Subhead>
          <DataTable head={['Since', 'Platform', 'Account', 'Customer', 'Reason']} minWidth="46rem">
            {p.needsReconnect.length === 0 && <EmptyRow columns={5}>None.</EmptyRow>}
            {p.needsReconnect.map((a, i) => (
              <tr key={i}>
                <td className={tdNowrap}>{when(a.needs_reconnect_at)}</td>
                <td className={tdNowrap}>{a.platform}</td>
                <td className={td}>{a.display_name || ''}</td>
                <td className={td}>{a.email}</td>
                <td className={`${td} break-words`}>{(a.reconnect_reason || '').slice(0, 200)}</td>
              </tr>
            ))}
          </DataTable>
        </>
      )}
    </Section>
  );
}

function shortCommit(sha: string | null | undefined) {
  return sha ? sha.slice(0, 7) : 'unknown';
}

function VersionSection() {
  const { data: v, error } = useQuery({ queryKey: ['admin', 'version'], queryFn: () => api<Version>('/api/admin/version') });
  let upstream = null;
  if (v) {
    const up = v.upstream;
    const running = v.version ? `${v.version} (${shortCommit(v.commit)})` : shortCommit(v.commit);
    if (up.disabled) upstream = <Check level="ok" title={`Running ${running}`} detail="Update check is off (UPDATE_CHECK=false)." />;
    else if (up.error)
      upstream = <Check level="warn" title={`Running ${running}`} detail={`Couldn't check ${up.repo} for updates: ${up.error}.`} />;
    else if (up.behindBy === 0) upstream = <Check level="ok" title={`Up to date: ${running}`} detail={`Same as ${up.repo} main.`} />;
    else {
      const behind = up.behindBy ? `${up.behindBy} commit${up.behindBy === 1 ? '' : 's'} behind` : 'Not the latest version';
      upstream = (
        <Check
          level="warn"
          title={`${behind}: running ${running}, latest is ${shortCommit(up.latestCommit)} (${when(up.latestDate)})`}
          detail="To update: git pull, then docker compose up -d --build (Docker) or scripts/deploy.sh (pm2). See README → Updating."
        />
      );
    }
  }
  return (
    <Section title="Version">
      <CheckList>
        {error && <Check level="warn" title="Couldn't read the version" detail={errorMessage(error)} />}
        {v && upstream}
        {v &&
          (v.pendingMigrations.length ? (
            <Check
              level="error"
              title="Database changes not applied"
              detail={`${v.pendingMigrations.join(', ')}. Run npm run migrate, then restart.`}
            />
          ) : (
            <Check level="ok" title="Database is up to date" detail="Every migration is applied." />
          ))}
      </CheckList>
    </Section>
  );
}

function BusinessSection({ b }: { b: Part<Business> }) {
  if (failed(b)) {
    return (
      <Section title="Business">
        <CheckList>
          <Check level="error" title="Couldn't load" detail={b.error} />
        </CheckList>
      </Section>
    );
  }
  const rate = b.trials.conversionRate == null ? '—' : `${Math.round(b.trials.conversionRate * 100)}%`;
  const mix = Object.entries(b.planMix)
    .map(([name, n]) => `${name} ${n}`)
    .join(' · ');
  return (
    <Section title="Business">
      <Tiles>
        <Tile label="Est. monthly revenue" value={`$${b.mrrUsd.toFixed(2)}`} sub={mix || 'No paying customers yet'} />
        <Tile label="Paying customers" value={String(b.paying)} sub={b.past_due ? `${b.past_due} with a failed payment` : ''} />
        <Tile label="On free trial" value={String(b.trialing)} />
        <Tile label="Trial → paid" value={rate} sub={`${b.trials.converted} of ${b.trials.ended} finished trials (90 days)`} />
        <Tile label="Signups" value={String(b.signups_7d)} sub={`last 7 days · ${b.signups_30d} in 30 days`} />
        <Tile
          label="Cancellations"
          value={String(b.canceledThisMonth)}
          sub={`ended this month · ${b.cancelling} cancelling at period end`}
        />
      </Tiles>
      <p className="text-sm text-muted-foreground">
        {b.accounts_total} accounts in total, {b.never_started} never started a trial. Counts exclude admins and logins given access by hand;
        revenue uses list prices (a yearly plan counts as a twelfth).
      </p>
    </Section>
  );
}

function StorageSection({ s }: { s: Part<Storage> }) {
  if (failed(s)) {
    return (
      <Section title="Storage">
        <CheckList>
          <Check level="error" title="Couldn't load" detail={s.error} />
        </CheckList>
      </Section>
    );
  }
  return (
    <Section title="Storage">
      <Tiles>
        <Tile label="On the server disk" value={bytes(s.local.bytes)} sub={`${s.local.files} files`} />
        {s.bucket && (
          <Tile
            label="In the bucket"
            value={bytes(s.bucket.bytes)}
            sub={`${s.bucket.files} files · ${Math.round((s.bucket.bytes / s.bucketFreeBytes) * 100)}% of the free 10 GB`}
          />
        )}
        <Tile label="Media attached to posts" value={String(s.mediaRows)} sub={`kept ${s.retentionDays} days after posting`} />
      </Tiles>
      <p className="text-sm text-muted-foreground">
        {s.bucket
          ? `Bucket size is checked at most once an hour (last ${when(s.bucket.checkedAt)}). Daily download use isn't available through the storage API — see Caps & Alerts in Backblaze.`
          : 'No bucket configured: media lives on the server disk.'}
      </p>
    </Section>
  );
}

export default function AdminOverviewPage() {
  const qc = useQueryClient();
  const { data, error, isFetching } = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api<Overview>('/api/admin/overview') });

  return (
    <AppShell title="Admin — Overview" wide>
      <div className="flex justify-end md:-mt-14">
        <Button variant="outline" onClick={() => qc.invalidateQueries({ queryKey: ['admin'] })} disabled={isFetching}>
          <RefreshCwIcon className={isFetching ? 'animate-spin' : undefined} /> {isFetching ? 'Refreshing…' : 'Refresh'}
        </Button>
      </div>
      <AlertsSection />
      {error && <p className="text-sm text-destructive">Failed to load the overview: {errorMessage(error)}</p>}
      {!data && !error && <Skeleton className="h-64 w-full" />}
      {data && (
        <>
          <SetupSection setup={data.setup} />
          <SchedulerSection s={data.scheduler} />
        </>
      )}
      <BackupsSection />
      <EmailSection />
      {data && <PublishingSection p={data.publishing} />}
      <VersionSection />
      {data && (
        <>
          <BusinessSection b={data.business} />
          <StorageSection s={data.storage} />
        </>
      )}
    </AppShell>
  );
}
