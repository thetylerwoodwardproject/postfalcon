import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import interactionPlugin, { Draggable } from '@fullcalendar/interaction';
import type { DateClickArg, EventReceiveArg } from '@fullcalendar/interaction';
import type { EventClickArg, EventContentArg, EventDropArg, EventInput } from '@fullcalendar/core';
import { AlertTriangleIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon, Loader2Icon, PlusIcon, RepeatIcon, RotateCwIcon, XIcon } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { useSocialAccounts } from '@/lib/accounts';
import { useBootstrap, useCan } from '@/lib/bootstrap';
import { connectionIssue } from '@/lib/platforms';
import { expandOccurrences } from '@/lib/recurrence';
import { moveProblem } from '@/lib/schedule';
import { RescheduleDialog } from '@/components/reschedule-dialog';
import { DuplicateDialog } from '@/components/duplicate-dialog';
import { FailedPostDialog } from '@/components/failed-post-dialog';
import { ONBOARDING_KEY, platformName, postsQuery, readablePostError, refreshDashboard, type Post, type PostStatus } from '@/lib/posts';
import { usePostingSlots } from '@/lib/slots';
import { AppShell, AppLink } from '@/components/app-shell';
import { useConfirm } from '@/components/confirm';
import { PlatformBadge } from '@/components/account-avatar';
import { Composer, type ComposerResult } from '@/components/composer/composer';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';

// The React version of views/dashboard.ejs + public/dashboard.js: the calendar (drag to
// reschedule, drop a draft to schedule it), the drafts rail, banners, the two setup checklists
// and the composer, plus live updates while posts publish.

const STATUS_KEY = 'postfalcon-calendar-statuses-v2';
const VIEW_KEY = 'postfalcon-calendar-view';
const CAL_STATUSES = ['scheduled', 'failed', 'posted', 'canceled'] as const;
const VIEWS = ['timeGridDay', 'timeGridWeek', 'dayGridMonth'] as const;
const FAILED_DISMISSED_KEY = 'postfalcon-failed-banner-dismissed';

function savedStatuses(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(STATUS_KEY) ?? 'null');
    if (Array.isArray(saved)) return saved.filter((s) => (CAL_STATUSES as readonly string[]).includes(s));
  } catch {
    // malformed: fall back to the default
  }
  return ['scheduled', 'failed', 'posted'];
}

function savedView(): (typeof VIEWS)[number] {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if ((VIEWS as readonly string[]).includes(v ?? '')) return v as (typeof VIEWS)[number];
  } catch {
    // storage unavailable
  }
  return 'dayGridMonth';
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage unavailable (private browsing): the choice just won't persist
  }
}

const shorten = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}…` : s);

type Onboarding = {
  account: boolean;
  post: boolean;
  agent: boolean;
  complete: boolean;
  show: boolean;
  quickPlatforms: string[];
  adminSetup: { steps: { id: string; done: boolean }[]; doneCount: number; show: boolean } | null;
};

const ADMIN_STEPS: Record<string, [string, string, string, string]> = {
  signups: [
    'Choose who can sign up',
    'Anyone can sign up right now. That is fine on a private network; on a public address, pick invite-only or closed.',
    '/admin/team',
    'Sign-up settings',
  ],
  email: [
    'Turn on email',
    'Needed for password resets and for alerts when something breaks. Add your SMTP details to .env, then send a test email from Admin.',
    '/admin/overview',
    'Email settings',
  ],
  platforms: [
    'Add more platforms',
    'Mastodon, Bluesky, Telegram, Pixelfed and Lemmy work already. The others need a free developer app; Admin → Platforms walks you through each.',
    '/admin/platforms',
    'Set up platforms',
  ],
  backup: ['Take your first backup', 'Backups run every night at 03:30. Take the first one now so you have one from day one.', '/admin/overview', 'Back up now'],
};

const link = 'font-medium text-primary underline underline-offset-4';

function StepMark({ n, done, next }: { n: number; done: boolean; next: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold',
        done ? 'border-transparent bg-success/15 text-success' : next ? 'border-primary text-primary' : 'text-muted-foreground'
      )}
    >
      {done ? <CheckIcon className="size-4" /> : n}
    </span>
  );
}

function Step({ n, done, next, title, detail, action }: { n: number; done: boolean; next: boolean; title: string; detail: string; action?: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-3 sm:flex-nowrap">
      <StepMark n={n} done={done} next={next} />
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span className={cn('text-sm font-medium', done && 'text-muted-foreground line-through')}>{title}</span>
        <span className="text-sm text-muted-foreground">{done ? 'Done.' : detail}</span>
      </div>
      {action && !done && <div className="w-full pl-10 sm:w-auto sm:pl-0">{action}</div>}
    </li>
  );
}

function Checklist({
  title,
  lead,
  progress,
  onDismiss,
  children,
  footer,
}: {
  title: string;
  lead: string;
  progress: string;
  onDismiss: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <Card aria-label={title}>
      <CardHeader className="flex flex-row items-start gap-3">
        <div className="grid flex-1 gap-1.5">
          <CardTitle>{title}</CardTitle>
          <CardDescription>{lead}</CardDescription>
        </div>
        <span className="mt-0.5 text-sm whitespace-nowrap text-muted-foreground">{progress}</span>
        <Button variant="ghost" size="icon" className="-mt-1 -mr-2 size-9 md:size-8" aria-label="Hide this checklist" title="Hide this checklist" onClick={onDismiss}>
          <XIcon />
        </Button>
      </CardHeader>
      <CardContent className="grid gap-4">
        <ol className="grid gap-4">{children}</ol>
        {footer}
      </CardContent>
    </Card>
  );
}

function Onboarding({ onWrite, siteName }: { onWrite: () => void; siteName: string }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ONBOARDING_KEY, queryFn: () => api<Onboarding>('/api/onboarding') });
  // A card that wasn't showing when the page opened never appears mid-visit; one that was stays
  // (ticking steps off, then "You're all set") until it's dismissed.
  const [shown, setShown] = useState<{ user: boolean; admin: boolean } | null>(null);
  const [hidden, setHidden] = useState({ user: false, admin: false });
  useEffect(() => {
    if (data && !shown) setShown({ user: data.show, admin: !!data.adminSetup?.show });
  }, [data, shown]);
  if (!data || !shown) return null;

  const dismiss = (which: 'user' | 'admin') => {
    setHidden((h) => ({ ...h, [which]: true }));
    api(which === 'user' ? '/api/onboarding/dismiss' : '/api/onboarding/admin/dismiss', { method: 'POST' })
      .then(() => qc.invalidateQueries({ queryKey: ONBOARDING_KEY }))
      .catch(() => {
        // hidden for this visit; it comes back next time if saving the choice failed
      });
  };

  const next = !data.account ? 'account' : !data.post ? 'post' : '';
  const quick = data.quickPlatforms;
  const admin = data.adminSetup;

  return (
    <>
      {shown.admin && !hidden.admin && admin && (
        <Checklist
          title="Finish setting up your server"
          lead="Only admins see this. Each step takes a few minutes."
          progress={`${admin.doneCount} of ${admin.steps.length} done`}
          onDismiss={() => dismiss('admin')}
        >
          {admin.steps.map((step, i) => {
            const [title, detail, href, action] = ADMIN_STEPS[step.id] ?? [step.id, '', '/admin/overview', 'Open'];
            return (
              <Step
                key={step.id}
                n={i + 1}
                done={step.done}
                next={!step.done}
                title={title}
                detail={detail}
                action={
                  <Button asChild variant="outline" size="sm">
                    <AppLink href={href}>{action}</AppLink>
                  </Button>
                }
              />
            );
          })}
        </Checklist>
      )}
      {shown.user && !hidden.user && (
        <Checklist
          title={data.complete ? "You're all set" : 'Get started'}
          lead={data.complete ? 'Your first post is scheduled. It goes out on time, even while you are logged out.' : 'Two quick steps and your first post is on its way.'}
          progress={`${1 + Number(data.account) + Number(data.post)} of 3 done`}
          onDismiss={() => dismiss('user')}
          footer={
            <p className="text-sm text-muted-foreground">
              {data.agent ? (
                <>
                  ✓ Your AI assistant is set up.{' '}
                  <a className={link} href="/api-docs">
                    What it can do →
                  </a>
                </>
              ) : (
                <>
                  Optional: let Claude, ChatGPT or Cursor write and schedule posts for you.{' '}
                  <AppLink className={link} href="/settings#api-access">
                    Set up an AI assistant →
                  </AppLink>
                </>
              )}
            </p>
          }
        >
          <Step n={1} done next={false} title="Create your account" detail={`Welcome to ${siteName}!`} />
          <Step
            n={2}
            done={data.account}
            next={next === 'account'}
            title="Connect a social account"
            detail={
              quick.length
                ? `${quick.join(', ').replace(/, ([^,]*)$/, ' or $1')} take${quick.length > 1 ? '' : 's'} about a minute.`
                : 'Pick a platform and sign in to it.'
            }
            action={
              <Button asChild size="sm" variant={next === 'account' ? 'default' : 'outline'}>
                <AppLink href="/accounts">Connect an account</AppLink>
              </Button>
            }
          />
          <Step
            n={3}
            done={data.post}
            next={next === 'post'}
            title="Schedule your first post"
            detail="Write it once, pick your accounts and a time, and it goes out by itself."
            action={
              <Button size="sm" variant={next === 'post' ? 'default' : 'outline'} onClick={onWrite}>
                Write a post
              </Button>
            }
          />
        </Checklist>
      )}
    </>
  );
}

function Banner({ children, onDismiss, href, action }: { children: React.ReactNode; onDismiss?: () => void; href?: string; action?: React.ReactNode }) {
  const body = (
    <>
      <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 flex-1 break-words">{children}</span>
    </>
  );
  return (
    <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
      {href ? (
        <AppLink href={href} className="flex min-w-0 flex-1 items-start gap-2 hover:underline">
          {body}
        </AppLink>
      ) : (
        body
      )}
      {action}
      {onDismiss && (
        <button type="button" aria-label="Dismiss" title="Dismiss until another post fails" onClick={onDismiss} className="-my-0.5 rounded-sm p-0.5 opacity-70 hover:opacity-100">
          <XIcon className="size-4" />
        </button>
      )}
    </div>
  );
}

const STATUS_BADGE: Record<string, string> = {
  draft: 'bg-status-draft text-status-draft-foreground',
  scheduled: 'bg-status-scheduled text-status-scheduled-foreground',
  posting: 'bg-status-posting text-status-posting-foreground',
  posted: 'bg-status-posted text-status-posted-foreground',
  failed: 'bg-status-failed text-status-failed-foreground',
  canceled: 'bg-status-canceled text-status-canceled-foreground',
};

// --- Live publishing updates ---------------------------------------------------------------
// The scheduler publishes server-side, so this polls the scheduled/publishing posts: every 15s
// while one is due within two minutes or mid-upload, otherwise every minute, and not at all while
// the tab is hidden. When a post leaves that set (published or failed) it refreshes everything
// and says what happened. "Post now" and retries register their posts straight away, so a post
// the scheduler sends before the next check still gets noticed.
const LIVE_FAST_MS = 15000;
const LIVE_SLOW_MS = 60000;
const LIVE_DUE_WINDOW_MS = 2 * 60 * 1000;

function usePublishingWatcher(nameFor: (post: Post) => string) {
  const qc = useQueryClient();
  const active = useRef(new Map<number, string>());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const nameRef = useRef(nameFor);
  nameRef.current = nameFor;

  const check = useCallback(async () => {
    clearTimeout(timer.current);
    if (document.hidden) return;
    try {
      const pending = await api<Post[]>('/api/v1/posts?status=scheduled,posting');
      const now = Date.now();
      const next = new Map(
        pending
          .filter((p) => p.status === 'posting' || new Date(p.scheduled_for ?? 0).getTime() - now <= LIVE_DUE_WINDOW_MS)
          .map((p) => [p.id, p.status] as const)
      );
      const finished = [...active.current.keys()].filter((id) => !next.has(id));
      const startedPosting = [...next].some(([id, status]) => status === 'posting' && active.current.get(id) !== 'posting');
      for (const id of finished) {
        try {
          const post = await api<Post>(`/api/v1/posts/${id}`);
          if (post.status === 'posted') toast.success(`Published to ${nameRef.current(post)}.`);
          else if (post.status === 'failed') toast.error(`Couldn't publish to ${nameRef.current(post)}: ${readablePostError(post.error_message)}`);
        } catch {
          // deleted meanwhile: nothing to report
        }
      }
      if (finished.length || startedPosting) refreshDashboard(qc);
      active.current = next;
    } catch {
      // transient network error: try again next tick
    }
    timer.current = setTimeout(check, active.current.size ? LIVE_FAST_MS : LIVE_SLOW_MS);
  }, [qc]);

  useEffect(() => {
    check();
    const onVisible = () => !document.hidden && check();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [check]);

  const watch = useCallback(
    (posts: { id: number }[], message = 'Posting now — this usually takes under a minute.') => {
      for (const p of posts) if (p?.id) active.current.set(Number(p.id), 'scheduled');
      refreshDashboard(qc);
      toast.success(message);
      clearTimeout(timer.current);
      timer.current = setTimeout(check, LIVE_FAST_MS);
    },
    [qc, check]
  );

  // A post just scheduled for the next couple of minutes should switch to fast polling now.
  const soon = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(check, 1500);
  }, [check]);

  return { watch, soon };
}

type ComposerState = { editing: Post | null; prefillDate: Date | null; key: number; accountId?: number | null };

export default function DashboardPage() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data: boot } = useBootstrap();
  // A viewer sees the calendar and drafts but can't change them (the server refuses it anyway).
  const canEdit = useCan('editor');
  const [params] = useSearchParams();
  const accountFilter = params.get('account');
  const { data: accounts = [], isPending: accountsLoading } = useSocialAccounts();
  const [statuses, setStatuses] = useState<string[]>(savedStatuses);
  const [view, setView] = useState(savedView);
  const [title, setTitle] = useState('');
  // The dates the calendar is showing, so repeating posts can be drawn across them.
  const [range, setRange] = useState<{ start: Date; end: Date } | null>(null);
  const [composer, setComposer] = useState<ComposerState | null>(null);
  const [duplicating, setDuplicating] = useState<Post | null>(null);
  // The scheduled post whose Reschedule card is open.
  const [quick, setQuick] = useState<Post | null>(null);
  // The failed post whose card is open.
  const [failedCard, setFailedCard] = useState<Post | null>(null);
  const [failedDismissedAt, setFailedDismissedAt] = useState(() => {
    try {
      return localStorage.getItem(FAILED_DISMISSED_KEY);
    } catch {
      return null;
    }
  });
  const [search, setSearch] = useState('');
  const [platformFilter, setPlatformFilter] = useState('');
  const calendarRef = useRef<FullCalendar>(null);
  const filterAccount = accounts.find((a) => String(a.id) === accountFilter);

  const nameFor = useCallback((post: Post) => accounts.find((a) => a.id === post.social_account_id)?.display_name || 'your channel', [accounts]);
  const { watch, soon } = usePublishingWatcher(nameFor);

  // 'posting' (mid-upload) has no chip of its own: it shows with Scheduled, so a post doesn't
  // vanish from the calendar while the scheduler is publishing it.
  const wanted = useMemo(() => {
    const list = CAL_STATUSES.filter((s) => statuses.includes(s)) as string[];
    if (list.includes('scheduled')) list.push('posting');
    return list.join(',');
  }, [statuses]);

  const calendarQuery = useQuery({
    queryKey: ['posts', 'calendar', accountFilter, wanted],
    queryFn: () => (wanted ? api<Post[]>(postsQuery({ status: wanted, social_account_id: accountFilter })) : Promise.resolve([])),
  });
  const statsQuery = useQuery({
    queryKey: ['posts', 'stats', accountFilter],
    queryFn: () => api<Post[]>(postsQuery({ status: 'draft,scheduled,failed', social_account_id: accountFilter })),
  });
  const draftsQuery = useQuery({
    queryKey: ['posts', 'drafts', accountFilter],
    queryFn: () => api<Post[]>(postsQuery({ status: 'draft', social_account_id: accountFilter })),
  });

  const counts = useMemo(() => {
    const c = { draft: 0, scheduled: 0, failed: 0 };
    for (const p of statsQuery.data ?? []) if (p.status in c) c[p.status as keyof typeof c]++;
    return c;
  }, [statsQuery.data]);

  const failed = useMemo(() => (statsQuery.data ?? []).filter((p) => p.status === 'failed'), [statsQuery.data]);
  const latestFailed = failed.reduce<Post | null>((a, b) => (!a || new Date(b.updated_at) > new Date(a.updated_at) ? b : a), null);
  const showFailed = latestFailed && !(failedDismissedAt && new Date(latestFailed.updated_at) <= new Date(failedDismissedAt));

  const broken = accounts.filter((a) => connectionIssue(a) === 'reconnect');
  const expiring = accounts.filter((a) => connectionIssue(a) === 'expiring');
  const names = (list: typeof accounts) => list.map((a) => a.display_name).join(', ');

  // Free posting-schedule slots, drawn as faded "+ Add" blocks on the Day and Week views.
  const slotsShown = canEdit && view !== 'dayGridMonth';
  const slotsQuery = usePostingSlots(range?.start ?? null, range?.end ?? null, accountFilter ? Number(accountFilter) : null, slotsShown);

  const events: EventInput[] = useMemo(() => {
    const posts = (calendarQuery.data ?? []).filter((p) => p.scheduled_for);
    const real: EventInput[] = posts.map((p) => ({
      id: String(p.id),
      title: shorten(p.content),
      start: p.scheduled_for!,
      classNames: [`cal-status-${p.status}`],
      // Only a still-scheduled post can move; a posted (or failed) one's slot is history.
      editable: canEdit && p.status === 'scheduled',
      extendedProps: { post: p },
    }));
    // A repeating post only has its next date saved (the one after it is created when it
    // publishes), so draw the dates after that as read-only ghosts. Clicking one opens the post.
    const ghosts: EventInput[] = range
      ? posts.flatMap((p) =>
          expandOccurrences(p, range.start, range.end).map((d, n) => ({
            id: `ghost-${p.id}-${d.getTime()}-${n}`,
            title: shorten(p.content),
            start: d,
            classNames: ['cal-status-scheduled', 'cal-ghost'],
            editable: false,
            extendedProps: { post: p, ghost: true },
          }))
        )
      : [];
    const names = new Map(accounts.map((a) => [a.id, a.display_name]));
    const open: EventInput[] = slotsShown
      ? (slotsQuery.data?.slots ?? [])
          .filter((sl) => !sl.taken && Date.parse(sl.at) > Date.now() && names.has(sl.social_account_id))
          .map((sl) => ({
            id: `slot-${sl.social_account_id}-${sl.at}`,
            title: `+ ${names.get(sl.social_account_id)}`,
            start: sl.at,
            classNames: ['cal-slot'],
            editable: false,
            extendedProps: { slot: true, accountId: sl.social_account_id },
          }))
      : [];
    return [...real, ...ghosts, ...open];
  }, [calendarQuery.data, canEdit, range, slotsShown, slotsQuery.data, accounts]);

  const drafts = draftsQuery.data ?? [];
  const draftPlatforms = [...new Set(drafts.map((p) => p.platform))].sort();
  const shownDrafts = drafts.filter(
    (p) => (!search.trim() || p.content.toLowerCase().includes(search.trim().toLowerCase())) && (!platformFilter || p.platform === platformFilter)
  );
  useEffect(() => {
    if (platformFilter && !draftPlatforms.includes(platformFilter)) setPlatformFilter('');
  }, [draftPlatforms, platformFilter]);

  // Drafts in the rail can be dragged onto the calendar (eventReceive below). Delegated, so
  // cards rendered later are covered too.
  // (A callback ref: the list only mounts once the app shell has its startup data.)
  const draggable = useRef<Draggable | null>(null);
  const draftsRef = useCallback((el: HTMLUListElement | null) => {
    draggable.current?.destroy();
    draggable.current = el && canEdit
      ? new Draggable(el, {
          itemSelector: '[data-draft-id]',
          eventData: (item) => ({ title: shorten(item.dataset.content ?? ''), duration: '00:30' }),
        })
      : null;
  }, [canEdit]);

  const openNew = (prefillDate: Date | null = null, accountId: number | null = null) => {
    if (!accountsLoading && accounts.length === 0) {
      toast.warning('Connect a social account before scheduling a post.', {
        action: { label: 'Accounts', onClick: () => (window.location.href = '/accounts') },
      });
      return;
    }
    setComposer({ editing: null, prefillDate, key: Date.now(), accountId });
  };
  const openEdit = (post: Post) => setComposer({ editing: post, prefillDate: null, key: Date.now() });

  const onSaved = ({ posts, postNow, tiktokScheduled }: ComposerResult) => {
    setComposer(null);
    if (postNow) watch(posts);
    else {
      if (tiktokScheduled) toast.success('Scheduled. Once it publishes, TikTok can take a few minutes to process the video before it shows on your profile.');
      soon();
    }
  };

  const toggleStatus = (status: string) => {
    const next = statuses.includes(status) ? statuses.filter((s) => s !== status) : [...statuses, status];
    setStatuses(next);
    store(STATUS_KEY, JSON.stringify(next));
  };

  const dismissFailed = () => {
    if (!latestFailed) return;
    setFailedDismissedAt(latestFailed.updated_at);
    store(FAILED_DISMISSED_KEY, latestFailed.updated_at);
  };

  const patch = (id: number | string, json: Record<string, unknown>) => api<Post>(`/api/v1/posts/${id}`, { method: 'PATCH', json });
  const del = (id: number | string) => api(`/api/v1/posts/${id}`, { method: 'DELETE' });

  // A failed post's scheduled_for is already past, so going back to 'scheduled' makes it due on
  // the scheduler's next run.
  const retry = async (id: string) => {
    if (!(await confirm('Retry this failed post? It will be sent again on the next scheduling run.', { confirmText: 'Retry' }))) return;
    await retryPosts([Number(id)]);
  };
  const retryPosts = async (ids: number[]) => {
    const results = await Promise.allSettled(ids.map((id) => patch(id, { status: 'scheduled' })));
    const ok = ids.filter((_, i) => results[i].status === 'fulfilled');
    const bad = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (bad) toast.error(errorMessage(bad.reason));
    if (ok.length) watch(ok.map((id) => ({ id })), ok.length === 1 ? 'Retrying — this usually takes under a minute.' : `Retrying ${ok.length} posts — this usually takes under a minute.`);
    else refreshDashboard(qc);
  };

  const isPastDay = (d: Date) => {
    const now = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()) < new Date(now.getFullYear(), now.getMonth(), now.getDate());
  };

  // A whole day means 9am that day; a time slot means that time. Neither may be in the past.
  const pickedStart = (date: Date, allDay: boolean) => {
    if (allDay) {
      if (isPastDay(date)) {
        toast.error("Can't schedule a post on a day that's already passed.");
        return null;
      }
      const d = new Date(date);
      d.setHours(9, 0, 0, 0);
      return d;
    }
    if (date.getTime() < Date.now()) {
      toast.error("Can't schedule a post in the past.");
      return null;
    }
    return date;
  };

  const onDateClick = (info: DateClickArg) => {
    if (!canEdit) return;
    const start = pickedStart(info.date, info.allDay);
    if (start) openNew(start);
  };

  const onEventDrop = async (info: EventDropArg) => {
    if (info.event.extendedProps.ghost) return info.revert();
    const problem = moveProblem(info.event.start!);
    if (problem) {
      info.revert();
      toast.error(problem);
      return;
    }
    try {
      await patch(info.event.id, { scheduled_for: info.event.start!.toISOString() });
      refreshDashboard(qc);
    } catch (err) {
      info.revert();
      toast.error(errorMessage(err));
    }
  };

  const onEventReceive = async (info: EventReceiveArg) => {
    const id = info.draggedEl.dataset.draftId;
    const start = pickedStart(info.event.start!, info.event.allDay);
    info.event.remove();
    if (!start || !id) return;
    try {
      await patch(id, { scheduled_for: start.toISOString(), status: 'scheduled' });
      toast.success('Draft scheduled.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      refreshDashboard(qc);
    }
  };

  // Duplicating asks which channels to make drafts on (any, not only the original's). One draft
  // opens in the composer; several are just listed on the calendar's drafts.
  const duplicate = async (post: Post) => setDuplicating(post);
  const duplicated = (copies: Post[]) => {
    setDuplicating(null);
    refreshDashboard(qc);
    if (copies.length === 1) {
      toast.success('Draft created from a copy of the post.');
      openEdit(copies[0]);
    } else {
      setComposer(null);
      toast.success(`${copies.length} drafts created from a copy of the post.`);
    }
  };
  const duplicateQuietly = (post: Post) => void duplicate(post).catch(() => {});

  const onEventClick = async (info: EventClickArg) => {
    if (info.event.extendedProps.slot) return void openNew(info.event.start, info.event.extendedProps.accountId as number);
    const post = info.event.extendedProps.post as Post;
    const ghost = Boolean(info.event.extendedProps.ghost);
    if (!canEdit) {
      const when = (ghost && info.event.start ? info.event.start : new Date(post.posted_at || post.scheduled_for!)).toLocaleString();
      await confirm(`${post.account_display_name || platformName(post.platform)} · ${when}\n\n${post.content}`, {
        title: `${post.status[0].toUpperCase()}${post.status.slice(1)} post`,
        confirmText: 'Close',
        cancelText: null,
      });
      return;
    }
    if (post.status === 'posting') return void toast.warning('This post is being published right now.');
    if (post.status === 'failed') return void setFailedCard(post);
    if (post.status === 'scheduled') {
      try {
        setQuick({ ...post, ...(await api<Post>(`/api/v1/posts/${post.id}`)) });
      } catch (err) {
        toast.error(errorMessage(err));
      }
      return;
    }
    if (post.status === 'posted') {
      const when = new Date(post.posted_at || post.scheduled_for!).toLocaleString();
      const ok = await confirm(
        `Posted to ${post.account_display_name || 'this channel'} on ${when}.\n\n${post.content}\n\nPublished posts can't be edited. Removing it here only clears it from ${boot?.siteName ?? 'here'}. It stays live on the platform.`,
        { title: 'Published post', confirmText: `Remove from ${boot?.siteName ?? 'here'}`, cancelText: 'Close', destructive: true, extra: { label: 'Duplicate', onSelect: () => duplicateQuietly(post) } }
      );
      if (!ok) return;
    } else {
      const ok = await confirm(`${post.content}\n${new Date(post.scheduled_for!).toLocaleString()}\n\nDelete this post?`, {
        title: 'Canceled post',
        confirmText: 'Delete',
        destructive: true,
        extra: { label: 'Duplicate', onSelect: () => duplicateQuietly(post) },
      });
      if (!ok) return;
    }
    try {
      await del(post.id);
      refreshDashboard(qc);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const eventContent = (arg: EventContentArg) => {
    if (arg.event.extendedProps.slot) {
      return (
        <div className="flex min-w-0 items-center gap-1 overflow-hidden" title="Open slot in the posting schedule. Click to write a post for it.">
          {arg.timeText && <span className="hidden shrink-0 font-normal opacity-80 sm:inline">{arg.timeText}</span>}
          <span className="min-w-0 truncate">{arg.event.title}</span>
        </div>
      );
    }
    const post = arg.event.extendedProps.post as Post;
    return (
      <div className="flex min-w-0 items-center gap-1 overflow-hidden" title={post.content}>
        <PlatformBadge platform={post.platform} size="size-4" glyph="size-2.5" />
        {arg.timeText && <span className="hidden shrink-0 font-normal opacity-80 sm:inline">{arg.timeText}</span>}
        <span className="min-w-0 truncate">{arg.event.title}</span>
        {post.repeat_interval && <RepeatIcon className="hidden size-3 shrink-0 opacity-80 sm:block" aria-label={`Repeats ${post.repeat_interval}`} />}
        {post.status === 'posted' && <CheckIcon className="size-3.5 shrink-0" aria-label="Posted" />}
        {post.status === 'posting' && <Loader2Icon className="size-3.5 shrink-0 animate-spin" aria-label="Publishing now" />}
        {post.status === 'failed' && canEdit && (
          <button
            type="button"
            title="Retry this post"
            aria-label="Retry this post"
            className="ml-auto shrink-0 rounded-sm p-0.5 hover:bg-black/10"
            onClick={(e) => {
              e.stopPropagation();
              retry(arg.event.id);
            }}
          >
            <RotateCwIcon className="size-3.5" />
          </button>
        )}
      </div>
    );
  };

  const deleteDraft = async (post: Post) => {
    if (!(await confirm('Delete this draft post?', { confirmText: 'Delete', destructive: true }))) return;
    try {
      await del(post.id);
      refreshDashboard(qc);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const api_ = () => calendarRef.current?.getApi();

  return (
    <AppShell
      title="Calendar"
      wide="full"
      actions={
        canEdit && (
          <Button size="sm" className="h-9 md:h-8" onClick={() => openNew()}>
            <PlusIcon /> New post
          </Button>
        )
      }
    >
      {showFailed && latestFailed && (
        <Banner
          onDismiss={dismissFailed}
          action={
            canEdit && (
              <Button type="button" size="sm" variant="outline" className="h-7 shrink-0 border-destructive/40 bg-transparent text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => void retryPosts(failed.map((p) => Number(p.id)))}>
                {failed.length === 1 ? 'Retry' : `Retry all ${failed.length}`}
              </Button>
            )
          }
        >
          {failed.length === 1
            ? `A post failed to send. ${latestFailed.account_display_name || nameFor(latestFailed)}: ${readablePostError(latestFailed.error_message)}`
            : `${failed.length} posts failed to send (Failed filter on the calendar). Latest: ${latestFailed.account_display_name || nameFor(latestFailed)}: ${readablePostError(latestFailed.error_message)}`}
        </Banner>
      )}
      {(broken.length > 0 || expiring.length > 0) && (
        <Banner href="/accounts">
          {broken.length
            ? `${names(broken)} ${broken.length === 1 ? 'needs' : 'need'} reconnecting. Posts to ${broken.length === 1 ? 'it' : 'them'} will fail until you do. Reconnect →`
            : `The connection to ${names(expiring)} expires within a week. Reconnect →`}
        </Banner>
      )}

      <Onboarding onWrite={() => openNew()} siteName={boot?.siteName ?? ''} />

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-muted-foreground" aria-label="Post counts">
        <span>
          <strong className="text-foreground tabular-nums">{counts.scheduled}</strong> scheduled
        </span>
        <span>
          <strong className="text-foreground tabular-nums">{counts.draft}</strong> drafts
        </span>
        <span>
          <strong className={cn('tabular-nums', counts.failed ? 'text-destructive' : 'text-foreground')}>{counts.failed}</strong> failed
        </span>
        {accountFilter && (
          <span className="flex items-center gap-1 rounded-full border bg-card py-0.5 pr-1 pl-2.5 text-foreground">
            Showing {filterAccount?.display_name ?? 'one account'}
            <Button asChild variant="ghost" size="icon" className="size-6 rounded-full">
              <AppLink href="/dashboard" aria-label="Show all accounts">
                <XIcon />
              </AppLink>
            </Button>
          </span>
        )}
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <Card className="gap-4">
          <CardHeader className="gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1">
                <Button variant="outline" size="icon" className="size-9 md:size-8" aria-label="Previous" onClick={() => api_()?.prev()}>
                  <ChevronLeftIcon />
                </Button>
                <Button variant="outline" size="icon" className="size-9 md:size-8" aria-label="Next" onClick={() => api_()?.next()}>
                  <ChevronRightIcon />
                </Button>
                <Button variant="outline" size="sm" className="h-9 md:h-8" onClick={() => api_()?.today()}>
                  Today
                </Button>
              </div>
              <h2 className="order-first w-full min-w-0 truncate text-lg font-semibold sm:order-none sm:w-auto sm:flex-1" aria-live="polite">
                {title}
              </h2>
              {calendarQuery.isFetching && <Loader2Icon className="size-4 animate-spin text-muted-foreground" aria-label="Loading calendar" />}
              <ToggleGroup
                type="single"
                className="ml-auto"
                value={view}
                aria-label="Calendar view"
                onValueChange={(v) => {
                  if (!v) return;
                  setView(v as typeof view);
                  store(VIEW_KEY, v);
                  api_()?.changeView(v);
                }}
              >
                <ToggleGroupItem value="timeGridDay">Day</ToggleGroupItem>
                <ToggleGroupItem value="timeGridWeek">Week</ToggleGroupItem>
                <ToggleGroupItem value="dayGridMonth">Month</ToggleGroupItem>
              </ToggleGroup>
            </div>
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show posts that are">
              <span className="text-sm text-muted-foreground">Show</span>
              {CAL_STATUSES.map((s) => {
                const on = statuses.includes(s);
                return (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleStatus(s)}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm capitalize transition-colors',
                      on ? cn('border-transparent', STATUS_BADGE[s]) : 'text-muted-foreground hover:bg-accent'
                    )}
                  >
                    {on && <CheckIcon className="size-3.5" />}
                    {s}
                  </button>
                );
              })}
            </div>
            <CardDescription>
              {canEdit
                ? 'Click a day or time slot to schedule a post there. Drag a scheduled post to move it, or click it to pick a new day and time. Drag a draft onto a date to schedule it.'
                : "The team's posts. Click one to read it."}
            </CardDescription>
          </CardHeader>
          <CardContent className="postfalcon-calendar">
            <FullCalendar
              ref={calendarRef}
              plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin]}
              initialView={view}
              headerToolbar={false}
              height="auto"
              dayMaxEvents={3}
              nowIndicator
              editable={canEdit}
              eventDurationEditable={false}
              droppable={canEdit}
              allDaySlot={false}
              snapDuration="00:15:00"
              longPressDelay={300}
              eventLongPressDelay={300}
              eventAllow={(drop, dragged) => {
                const post = dragged?.extendedProps.post as Post | undefined;
                // A post that's already on the calendar may only land on a future time; a draft
                // being dropped gets the same check in onEventReceive.
                return post ? post.status === 'scheduled' && !moveProblem(drop.start) : true;
              }}
              dayCellClassNames={(arg) => (arg.isPast ? ['fc-day-past'] : [])}
              datesSet={(info) => {
                setTitle(info.view.title);
                setRange({ start: info.start, end: info.end });
              }}
              events={events}
              eventContent={eventContent}
              dateClick={onDateClick}
              eventDrop={onEventDrop}
              eventReceive={onEventReceive}
              eventClick={onEventClick}
            />
          </CardContent>
        </Card>

        <Card className="gap-4 self-start">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Drafts
              {drafts.length > 0 && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">{drafts.length}</span>}
            </CardTitle>
            <CardDescription>{canEdit ? 'Drag a draft onto the calendar to schedule it.' : 'Posts the team is still writing.'}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 xl:grid-cols-1">
              <Input type="search" placeholder="Search drafts…" aria-label="Search drafts" value={search} onChange={(e) => setSearch(e.target.value)} />
              <NativeSelect aria-label="Filter drafts by platform" value={platformFilter} onChange={(e) => setPlatformFilter(e.target.value)}>
                <option value="">All platforms</option>
                {draftPlatforms.map((p) => (
                  <option key={p} value={p}>
                    {platformName(p)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            {draftsQuery.isPending && <Skeleton className="h-24 w-full" />}
            {draftsQuery.isError && <p className="text-sm text-destructive">Failed to load drafts.</p>}
            <ul ref={draftsRef} className="grid gap-2">
              {shownDrafts.map((p) => (
                <li
                  key={p.id}
                  data-draft-id={p.id}
                  data-content={p.content}
                  className={cn('grid gap-2 rounded-lg border bg-card p-3 shadow-xs', canEdit && 'cursor-grab active:cursor-grabbing')}
                >
                  <div className="flex items-center gap-2">
                    <PlatformBadge platform={p.platform} size="size-5" glyph="size-3" />
                    <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', STATUS_BADGE[p.status as PostStatus])}>{p.status}</span>
                    {p.media && p.media.length > 0 && (
                      <span className="ml-auto flex items-center -space-x-1.5">
                        {p.media.slice(0, 3).map((m) =>
                          m.media_type === 'video' ? (
                            <video key={m.id} src={m.url} muted className="size-7 rounded border-2 border-card object-cover" />
                          ) : (
                            <img key={m.id} src={m.url} alt={m.alt_text ?? ''} className="size-7 rounded border-2 border-card object-cover" />
                          )
                        )}
                        {p.media.length > 3 && <span className="pl-2 text-xs text-muted-foreground">+{p.media.length - 3}</span>}
                      </span>
                    )}
                  </div>
                  <p className="line-clamp-3 text-sm break-words whitespace-pre-wrap">{p.content}</p>
                  <div className="flex items-center gap-1">
                    <span className="flex-1 text-xs text-muted-foreground">Created {new Date(p.created_at).toLocaleDateString()}</span>
                    {canEdit && (
                      <>
                        <Button variant="ghost" size="sm" className="h-8" onClick={() => openEdit(p)}>
                          Edit
                        </Button>
                        <Button variant="ghost" size="sm" className="h-8" onClick={() => duplicateQuietly(p)}>
                          Duplicate
                        </Button>
                        <Button variant="ghost" size="sm" className="h-8 text-destructive hover:text-destructive" onClick={() => deleteDraft(p)}>
                          Delete
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              ))}
              {draftsQuery.isSuccess && shownDrafts.length === 0 && (
                <li className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
                  {drafts.length ? 'No drafts match your search.' : canEdit ? 'No drafts. Use New post above to start one.' : 'No drafts.'}
                </li>
              )}
            </ul>
          </CardContent>
        </Card>
      </div>

      {quick && (
        <RescheduleDialog
          post={quick}
          onClose={() => setQuick(null)}
          onMoved={() => {
            setQuick(null);
            soon();
          }}
          onEdit={(p) => {
            setQuick(null);
            openEdit(p);
          }}
          onDuplicate={(p) => {
            setQuick(null);
            duplicateQuietly(p);
          }}
        />
      )}
      {failedCard && (
        <FailedPostDialog
          post={failedCard}
          canEdit={canEdit}
          onClose={() => setFailedCard(null)}
          onRetry={async (p) => {
            setFailedCard(null);
            await retryPosts([Number(p.id)]);
          }}
          onEdit={(p) => {
            setFailedCard(null);
            openEdit(p);
          }}
          onDuplicate={(p) => {
            setFailedCard(null);
            duplicateQuietly(p);
          }}
          onDelete={async (p) => {
            if (!(await confirm('Delete this failed post?', { confirmText: 'Delete', destructive: true }))) return;
            try {
              await del(p.id);
              setFailedCard(null);
              refreshDashboard(qc);
            } catch (err) {
              toast.error(errorMessage(err));
            }
          }}
        />
      )}

      {duplicating && <DuplicateDialog post={duplicating} accounts={accounts} onClose={() => setDuplicating(null)} onDone={duplicated} />}
      {composer && (
        <Composer
          key={composer.key}
          accounts={accounts}
          editing={composer.editing}
          prefillDate={composer.prefillDate}
          defaultAccountId={composer.accountId ?? (accountFilter ? Number(accountFilter) : null)}
          onClose={() => {
            setComposer(null);
            soon();
          }}
          onSaved={onSaved}
          onDuplicate={duplicate}
        />
      )}
    </AppShell>
  );
}
