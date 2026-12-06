import { useState, type ReactNode } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeftIcon, ChevronRightIcon, RefreshCwIcon } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { AppShell } from '@/components/app-shell';
import { Code, DataTable, EmptyRow, Field, FilterBar, td, tdNowrap } from '@/components/admin';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';

// The React version of views/admin-activity.ejs + public/admin-activity.js: server errors, the
// billing table and the activity logs (routes/admin.js), each log paged and filtered on its own.

const PAGE_SIZE = 25;

type Row = Record<string, unknown>;
type Page = { rows: Row[]; total: number; page: number; pageSize: number };
type FilterSpec = { name: string; label: string; type?: 'text' | 'datetime-local'; options?: string[]; suggestions?: string[] };
type Column = { label: string; key?: string; render?: (row: Row) => ReactNode; nowrap?: boolean };

function formatCell(value: unknown) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

const time = (r: Row) => new Date(String(r.created_at)).toLocaleString();
const dayOf = (v: unknown) => (v ? new Date(String(v)).toLocaleDateString() : '');

// One paged, filtered log table. The query key carries the page and the applied filters, so a
// slow response for an older page can never overwrite a newer one.
function LogSection({
  title,
  description,
  apiPath,
  filters,
  columns,
  extra,
  minWidth = '56rem',
}: {
  title: string;
  description?: string;
  apiPath: string;
  filters: FilterSpec[];
  columns: Column[];
  extra?: ReactNode;
  minWidth?: string;
}) {
  const id = apiPath.split('/').pop()!;
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [applied, setApplied] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);

  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(applied)) if (v) params.set(k, v);
  params.set('page', String(page));
  params.set('pageSize', String(PAGE_SIZE));

  const { data, error, isFetching } = useQuery({
    queryKey: ['admin', 'log', apiPath, applied, page],
    queryFn: () => api<Page>(`${apiPath}?${params}`),
    placeholderData: keepPreviousData,
  });
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className="grid gap-4">
        <FilterBar
          onSubmit={() => {
            setApplied(draft);
            setPage(1);
          }}
        >
          {filters.map((f) => {
            const fid = `${id}-${f.name}`;
            return (
              <Field key={f.name}>
                <Label htmlFor={fid}>{f.label}</Label>
                {f.options ? (
                  <NativeSelect id={fid} value={draft[f.name] ?? ''} onChange={(e) => setDraft({ ...draft, [f.name]: e.target.value })}>
                    <option value="">All</option>
                    {f.options.map((o) => (
                      <option key={o}>{o}</option>
                    ))}
                  </NativeSelect>
                ) : (
                  <>
                    <Input
                      id={fid}
                      type={f.type ?? 'text'}
                      placeholder={f.type ? undefined : 'contains…'}
                      list={f.suggestions ? `${fid}-list` : undefined}
                      value={draft[f.name] ?? ''}
                      onChange={(e) => setDraft({ ...draft, [f.name]: e.target.value })}
                    />
                    {f.suggestions && (
                      <datalist id={`${fid}-list`}>
                        {f.suggestions.map((s) => (
                          <option key={s} value={s} />
                        ))}
                      </datalist>
                    )}
                  </>
                )}
              </Field>
            );
          })}
          <Button type="submit">Filter</Button>
          {extra}
        </FilterBar>
        <DataTable head={columns.map((c) => c.label)} minWidth={minWidth}>
          {error && <EmptyRow columns={columns.length}>Failed to load: {errorMessage(error)}</EmptyRow>}
          {!data && !error && <EmptyRow columns={columns.length}>Loading…</EmptyRow>}
          {data && data.rows.length === 0 && <EmptyRow columns={columns.length}>No results.</EmptyRow>}
          {data?.rows.map((row, i) => (
            <tr key={i} className={isFetching ? 'opacity-60' : undefined}>
              {columns.map((c, j) => (
                <td key={j} className={c.nowrap ? tdNowrap : `${td} break-words`}>
                  {c.render ? c.render(row) : formatCell(row[c.key!])}
                </td>
              ))}
            </tr>
          ))}
        </DataTable>
        <div className="flex items-center justify-between gap-2">
          <Button variant="outline" size="sm" disabled={!data || data.page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
            <ChevronLeftIcon /> Prev
          </Button>
          <span className="text-center text-sm text-muted-foreground" aria-live="polite">
            {data ? `Page ${data.page} of ${totalPages} (${data.total} total)` : ''}
          </span>
          <Button variant="outline" size="sm" disabled={!data || data.page >= totalPages} onClick={() => setPage((p) => p + 1)}>
            Next <ChevronRightIcon />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

type ServerError = {
  created_at: string;
  method: string | null;
  url: string | null;
  message: string | null;
  error_message: string | null;
  error_type: string | null;
  stack: string | null;
};

function ServerErrors() {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['admin', 'errors'],
    queryFn: () => api<ServerError[]>('/api/admin/errors?limit=200'),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Server errors</CardTitle>
        <CardDescription>
          Everything the app logged as an error in the last 30 days, newest first: failed requests, scheduler and platform problems, failed
          backups. Open one for the full technical detail.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div>
          <Button variant="outline" onClick={() => refetch()} disabled={isFetching}>
            <RefreshCwIcon className={isFetching ? 'animate-spin' : undefined} /> {isFetching ? 'Refreshing…' : 'Refresh'}
          </Button>
        </div>
        {error && <p className="text-sm text-destructive">Couldn't load errors: {errorMessage(error)}</p>}
        {!data && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
        {data && data.length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">No errors in the last 30 days.</p>}
        {data && data.length > 0 && (
          <ul className="-mx-4 divide-y border-y sm:-mx-6">
            {data.map((e, i) => {
              const where = e.method ? `${e.method} ${e.url}` : 'Background job';
              const summary = [e.message, e.error_message].filter(Boolean).join(': ') || 'Error';
              const detail = [e.error_type, e.stack].filter(Boolean).join('\n');
              return (
                <li key={i} className="grid gap-1 px-4 py-3 text-sm sm:px-6">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span>{new Date(e.created_at).toLocaleString()}</span>
                    <Code>{where}</Code>
                  </div>
                  {detail ? (
                    <details>
                      <summary className="cursor-pointer break-words">{summary}</summary>
                      <pre className="mt-2 max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre">{detail}</pre>
                    </details>
                  ) : (
                    <span className="break-words">{summary}</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function ReconcileButton() {
  const qc = useQueryClient();
  const run = useMutation({
    mutationFn: () => api<{ checked: number; corrected: number; failed: number }>('/api/admin/billing/reconcile', { method: 'POST' }),
    onSuccess: ({ checked, corrected, failed }) => {
      const summary = `Checked ${checked} subscriber${checked === 1 ? '' : 's'} against Stripe: ${corrected} corrected${
        failed ? `, ${failed} failed (see logs)` : ''
      }.`;
      if (failed) toast.warning(summary);
      else toast.success(summary);
      qc.invalidateQueries({ queryKey: ['admin', 'log', '/api/admin/billing'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Button type="button" variant="outline" onClick={() => run.mutate()} disabled={run.isPending}>
      {run.isPending ? 'Checking…' : 'Run billing check now'}
    </Button>
  );
}

const DATES: FilterSpec[] = [
  { name: 'from', label: 'From', type: 'datetime-local' },
  { name: 'to', label: 'To', type: 'datetime-local' },
];

export default function AdminActivityPage() {
  return (
    <AppShell title="Admin — Activity & billing" wide>
      <ServerErrors />
      <LogSection
        title="Billing"
        description="Each account's plan as Postfalcon holds it. The billing check re-reads every subscriber from Stripe and corrects any that disagree (it also runs nightly). Accounts with no Stripe subscription, like a review login set to active by hand, are left alone."
        apiPath="/api/admin/billing"
        filters={[
          { name: 'email', label: 'Email' },
          { name: 'status', label: 'Status', options: ['trialing', 'active', 'past_due', 'canceled', 'incomplete'] },
        ]}
        extra={<ReconcileButton />}
        minWidth="48rem"
        columns={[
          { label: 'Email', render: (r) => (r.is_admin ? `${r.email} (admin)` : String(r.email)) },
          { label: 'Plan', key: 'plan', nowrap: true },
          { label: 'Status', key: 'plan_status', nowrap: true },
          { label: 'Renews / trial ends', render: (r) => dayOf(r.plan_renews_at), nowrap: true },
          { label: 'Cancels', render: (r) => dayOf(r.plan_cancels_at), nowrap: true },
          { label: 'Stripe customer', render: (r) => String(r.stripe_customer_id || '—'), nowrap: true },
        ]}
      />
      <LogSection
        title="Auth events"
        apiPath="/api/admin/auth-events"
        filters={[
          { name: 'email', label: 'Email' },
          {
            name: 'eventType',
            label: 'Event type',
            options: [
              'login_success',
              'login_failure',
              'logout',
              'signup',
              'password_change',
              'password_reset_request',
              'password_reset_complete',
              'account_deleted',
              'email_verified',
              'api_token_created',
              'api_token_revoked',
            ],
          },
          ...DATES,
        ]}
        columns={[
          { label: 'Time', render: time, nowrap: true },
          { label: 'Event', key: 'event_type', nowrap: true },
          { label: 'Email', key: 'email' },
          { label: 'User ID', key: 'user_id', nowrap: true },
          { label: 'IP', key: 'ip_address', nowrap: true },
          { label: 'User agent', key: 'user_agent' },
        ]}
      />
      <LogSection
        title="Page visits"
        apiPath="/api/admin/page-visits"
        filters={[{ name: 'email', label: 'Email' }, { name: 'path', label: 'Path' }, ...DATES]}
        columns={[
          { label: 'Time', render: time, nowrap: true },
          { label: 'Path', key: 'path', nowrap: true },
          { label: 'Email', key: 'email' },
          { label: 'User ID', key: 'user_id', nowrap: true },
          { label: 'IP', key: 'ip_address', nowrap: true },
          { label: 'User agent', key: 'user_agent' },
        ]}
      />
      <LogSection
        title="Product events"
        apiPath="/api/admin/product-events"
        filters={[
          { name: 'email', label: 'Email' },
          {
            name: 'eventName',
            label: 'Event name',
            suggestions: [
              'social_account_connected',
              'social_account_disconnected',
              'post_created',
              'post_scheduled',
              'post_deleted',
              'post_published',
              'post_failed',
              'signup_attempt_failed',
            ],
          },
          ...DATES,
        ]}
        columns={[
          { label: 'Time', render: time, nowrap: true },
          { label: 'Event', key: 'event_name', nowrap: true },
          { label: 'Email', key: 'email' },
          { label: 'User ID', key: 'user_id', nowrap: true },
          { label: 'Metadata', key: 'metadata' },
        ]}
      />
    </AppShell>
  );
}
