import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from "recharts";
import type { NameType, ValueType } from "recharts/types/component/DefaultTooltipContent";
import { api } from '@/lib/api';
import { PLATFORM_META } from '@/lib/platforms';
import { cn } from '@/lib/utils';
import { AppShell } from '@/components/app-shell';
import { PlatformGlyph } from '@/components/account-avatar';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

// The React version of views/analytics.ejs + public/analytics.js, over the same
// GET /api/v1/analytics/summary (routes/postAnalytics.js).

type Metrics = { views: number | null; likes: number | null; comments: number | null; shares: number | null };
type Day = { date: string; published: number; views: number; likes: number; comments: number; shares: number };
type PlatformRow = Metrics & { platform: string; posts: number };
type PostRow = {
  id: number;
  platform: string;
  content: string | null;
  account_display_name: string | null;
  posted_at: string;
  metric_views: number | null;
  metric_likes: number | null;
  metric_comments: number | null;
  metric_shares: number | null;
};
type Summary = {
  days: Day[];
  period: Metrics & { published: number; failed: number; scheduled: number; engagementRate: number | null };
  platforms: PlatformRow[];
  posts: PostRow[];
  metricsUpdatedAt: string | null;
  postsWithMetrics: number;
  postsPosted: number;
};

type Range = '7' | '30' | '90';
type Metric = 'views' | 'engagements' | 'published';

const RANGE_KEY = 'postfalcon-analytics-range';
const METRIC_KEY = 'postfalcon-analytics-metric';
const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const METRIC_TITLES: Record<Metric, string> = {
  views: 'Views by publish day',
  engagements: 'Engagements by publish day',
  published: 'Posts published per day',
};

function readPref<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return (allowed as readonly string[]).includes(v ?? '') ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage unavailable (private mode): the choice just isn't remembered
  }
}

const fmt = (n: number | null | undefined) => Number(n || 0).toLocaleString();
const compact = new Intl.NumberFormat([], { notation: 'compact', maximumFractionDigits: 1 });
// null means no post in scope reports this metric (TikTok, say): a dash, not a zero.
const metricText = (n: number | null) => (n == null ? '—' : fmt(n));
const engagementsOf = (o: { likes: number | null; comments: number | null; shares: number | null }) => (o.likes || 0) + (o.comments || 0) + (o.shares || 0);
const rateText = (engaged: number, views: number | null) => (views ? `${((engaged / views) * 100).toFixed(1)}%` : '—');
const platformName = (p: string) => PLATFORM_META[p]?.name ?? (p ? p.charAt(0).toUpperCase() + p.slice(1) : 'Unknown');

function relativeTime(date: string) {
  const minutes = Math.round((new Date(date).getTime() - Date.now()) / 60000);
  const rtf = new Intl.RelativeTimeFormat([], { numeric: 'auto' });
  if (Math.abs(minutes) < 60) return rtf.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 48) return rtf.format(hours, 'hour');
  return rtf.format(Math.round(hours / 24), 'day');
}

// The API buckets days in the viewer's timezone as plain YYYY-MM-DD: parse as a local date so
// a label can't shift a day.
function parseDay(s: string) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function niceCeil(n: number) {
  if (n <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(n));
  const f = n / exp;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * exp;
}

function PlatformBadge({ platform }: { platform: string }) {
  return (
    <span
      className="flex size-6 shrink-0 items-center justify-center rounded-md text-white"
      style={{ background: PLATFORM_META[platform]?.color ?? '#666' }}
      title={platformName(platform)}
    >
      <PlatformGlyph platform={platform} className="size-3.5" />
    </span>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <Card className="gap-1 px-4 py-4">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-2xl font-semibold tabular-nums">{value}</span>
      {sub && <span className="text-xs text-muted-foreground">{sub}</span>}
    </Card>
  );
}

function DayTooltip({ active, payload }: TooltipContentProps<ValueType, NameType>) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload as Day;
  return (
    <div className="grid gap-0.5 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <strong className="text-sm">{parseDay(d.date).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}</strong>
      <span>
        {fmt(d.published)} post{d.published === 1 ? '' : 's'} published
      </span>
      <span>{fmt(d.views)} views</span>
      <span>{fmt(engagementsOf(d))} engagements</span>
    </div>
  );
}

// One series, so one colour (--primary) and no legend: the title names it. Thin bars with
// rounded tops on a shared baseline, three recessive gridlines, a label only on the tallest
// bar, and a per-day tooltip with all of that day's numbers.
function DayChart({ days, metric }: { days: Day[]; metric: Metric }) {
  const { rows, top, maxIndex } = useMemo(() => {
    const value = (d: Day) => (metric === 'engagements' ? engagementsOf(d) : metric === 'published' ? d.published : d.views);
    const rows = days.map((d) => ({ ...d, value: value(d) }));
    const max = Math.max(0, ...rows.map((r) => r.value));
    const top = metric === 'published' ? Math.max(2, Math.ceil(max / 2) * 2) : niceCeil(max);
    return { rows, top, maxIndex: max > 0 ? rows.findIndex((r) => r.value === max) : -1 };
  }, [days, metric]);

  const short = days.length <= 7;
  const tickEvery = short ? 1 : days.length <= 30 ? 5 : 15;
  const total = rows.reduce((a, r) => a + r.value, 0);

  return (
    <div role="img" aria-label={`${METRIC_TITLES[metric]}: ${fmt(total)} in total over ${days.length} days`} className="h-64 w-full sm:h-72">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 20, right: 4, bottom: 0, left: 0 }} barCategoryGap={days.length > 30 ? 1 : '25%'}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <YAxis
            domain={[0, top]}
            ticks={[0, top / 2, top]}
            tickFormatter={(v: number) => compact.format(v)}
            axisLine={false}
            tickLine={false}
            width={36}
            tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
          />
          <XAxis
            dataKey="date"
            axisLine={false}
            tickLine={false}
            interval={0}
            tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
            tickFormatter={(s: string, i: number) =>
              i % tickEvery === 0 || i === rows.length - 1
                ? short
                  ? parseDay(s).toLocaleDateString([], { weekday: 'short' })
                  : parseDay(s).toLocaleDateString([], { day: 'numeric', month: 'short' })
                : ''
            }
          />
          <Tooltip content={DayTooltip} cursor={{ fill: 'var(--accent)' }} />
          <Bar dataKey="value" fill="var(--primary)" radius={[4, 4, 0, 0]} maxBarSize={28} minPointSize={0} isAnimationActive={false}>
            <LabelList
              dataKey="value"
              position="top"
              content={({ x, y, width, value, index }) =>
                index === maxIndex ? (
                  <text x={Number(x) + Number(width) / 2} y={Number(y) - 6} textAnchor="middle" fontSize={11} fill="var(--foreground)">
                    {compact.format(Number(value))}
                  </text>
                ) : null
              }
            />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

const th = 'px-3 py-2 text-left text-xs font-medium text-muted-foreground whitespace-nowrap';
const td = 'px-3 py-2.5 tabular-nums whitespace-nowrap';

function PlatformsTable({ rows, range }: { rows: PlatformRow[]; range: Range }) {
  return (
    <div className="-mx-4 overflow-x-auto sm:mx-0">
      <table className="w-full min-w-[34rem] text-sm">
        <thead className="border-b">
          <tr>
            {['Platform', 'Posts', 'Views', 'Likes', 'Comments', 'Shares', 'Eng. rate'].map((h) => (
              <th key={h} className={th}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.length === 0 && (
            <tr>
              <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                No posts published in the last {range} days.
              </td>
            </tr>
          )}
          {rows.map((r) => (
            <tr key={r.platform}>
              <td className={td}>
                <span className="flex items-center gap-2">
                  <PlatformBadge platform={r.platform} /> {platformName(r.platform)}
                </span>
              </td>
              <td className={td}>{fmt(r.posts)}</td>
              <td className={td}>{metricText(r.views)}</td>
              <td className={td}>{metricText(r.likes)}</td>
              <td className={td}>{metricText(r.comments)}</td>
              <td className={td}>{metricText(r.shares)}</td>
              <td className={td}>{rateText(engagementsOf(r), r.views)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function snippet(p: PostRow) {
  const raw = p.content || '';
  return raw.length > 90 ? `${raw.slice(0, 90)}…` : raw;
}

const shortDate = (iso: string) => new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' });

// A table from sm up; on phones each post is a small card, its numbers in a 4-up row.
function PostsList({ posts, range }: { posts: PostRow[]; range: Range }) {
  if (posts.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">No posts published in the last {range} days.</p>;
  return (
    <>
      <ul className="divide-y sm:hidden">
        {posts.map((p) => (
          <li key={p.id} className="grid gap-2 py-3">
            <div className="flex items-start gap-2">
              <PlatformBadge platform={p.platform} />
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 text-sm">{snippet(p)}</p>
                <p className="text-xs text-muted-foreground">
                  {p.account_display_name} · {shortDate(p.posted_at)}
                </p>
              </div>
            </div>
            <dl className="grid grid-cols-4 gap-2 text-center">
              {(
                [
                  ['Views', p.metric_views],
                  ['Likes', p.metric_likes],
                  ['Comments', p.metric_comments],
                  ['Shares', p.metric_shares],
                ] as const
              ).map(([label, v]) => (
                <div key={label} className="rounded-md bg-muted/60 py-1.5">
                  <dt className="text-[10px] text-muted-foreground uppercase">{label}</dt>
                  <dd className="text-sm font-medium tabular-nums">{metricText(v)}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto sm:block">
        <table className="w-full text-sm">
          <thead className="border-b">
            <tr>
              {['Post', 'Published', 'Views', 'Likes', 'Comments', 'Shares'].map((h) => (
                <th key={h} className={th}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {posts.map((p) => (
              <tr key={p.id}>
                <td className="px-3 py-2.5">
                  <div className="flex items-start gap-2">
                    <PlatformBadge platform={p.platform} />
                    <div className="min-w-0">
                      <p className="line-clamp-2 max-w-md">{snippet(p)}</p>
                      <p className="text-xs text-muted-foreground">{p.account_display_name}</p>
                    </div>
                  </div>
                </td>
                <td className={td}>{shortDate(p.posted_at)}</td>
                <td className={td}>{metricText(p.metric_views)}</td>
                <td className={td}>{metricText(p.metric_likes)}</td>
                <td className={td}>{metricText(p.metric_comments)}</td>
                <td className={td}>{metricText(p.metric_shares)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export default function AnalyticsPage() {
  const [range, setRange] = useState<Range>(() => readPref(RANGE_KEY, ['7', '30', '90'] as const, '7'));
  const [metric, setMetric] = useState<Metric>(() => readPref(METRIC_KEY, ['views', 'engagements', 'published'] as const, 'views'));
  const { data, isPending, isError, isFetching } = useQuery({
    queryKey: ['analytics', range],
    queryFn: () => api<Summary>(`/api/v1/analytics/summary?days=${range}&tz=${encodeURIComponent(TIME_ZONE)}`),
    placeholderData: keepPreviousData,
  });

  const empty =
    data?.postsPosted === 0
      ? 'Nothing published yet. Once Postfalcon publishes a post, its numbers show up here.'
      : data?.postsWithMetrics === 0
        ? 'Metrics are fetched every few hours after a post goes out, so check back soon.'
        : null;

  const p = data?.period;
  return (
    <AppShell title="Analytics" wide>
      <ToggleGroup
        type="single"
        value={range}
        onValueChange={(v) => {
          if (!v) return;
          setRange(v as Range);
          writePref(RANGE_KEY, v);
        }}
        aria-label="Time period"
        className="w-full sm:w-fit"
      >
        <ToggleGroupItem value="7">7 days</ToggleGroupItem>
        <ToggleGroupItem value="30">30 days</ToggleGroupItem>
        <ToggleGroupItem value="90">90 days</ToggleGroupItem>
      </ToggleGroup>

      {isError && <p className="text-sm text-destructive">Failed to load analytics.</p>}
      {isPending && (
        <div className="grid gap-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
          <Skeleton className="h-80" />
        </div>
      )}

      {data && p && (
        <div className={cn('grid grid-cols-[minmax(0,1fr)] gap-4 transition-opacity', isFetching && 'opacity-60')}>
          {empty && <p className="rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground">{empty}</p>}

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
            <Tile
              label="Posts published"
              value={fmt(p.published)}
              sub={[p.failed ? `${fmt(p.failed)} failed` : '', p.scheduled ? `${fmt(p.scheduled)} scheduled` : ''].filter(Boolean).join(' · ') || 'None failed'}
            />
            <Tile label="Views" value={metricText(p.views)} />
            <Tile label="Likes" value={metricText(p.likes)} />
            <Tile label="Comments" value={metricText(p.comments)} />
            <Tile label="Shares" value={metricText(p.shares)} />
            <Tile
              label="Engagement rate"
              value={p.engagementRate == null ? '—' : `${(p.engagementRate * 100).toFixed(1)}%`}
              sub="likes + comments + shares ÷ views"
            />
          </div>

          <Card>
            <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="grid gap-1.5">
                <CardTitle>{METRIC_TITLES[metric]}</CardTitle>
                <CardDescription>Posts are grouped by the day they were published.</CardDescription>
              </div>
              <ToggleGroup
                type="single"
                value={metric}
                onValueChange={(v) => {
                  if (!v) return;
                  setMetric(v as Metric);
                  writePref(METRIC_KEY, v);
                }}
                aria-label="Chart metric"
                className="w-full sm:w-fit"
              >
                <ToggleGroupItem value="views">Views</ToggleGroupItem>
                <ToggleGroupItem value="engagements">Engagements</ToggleGroupItem>
                <ToggleGroupItem value="published">Posts</ToggleGroupItem>
              </ToggleGroup>
            </CardHeader>
            <CardContent>
              <DayChart days={data.days} metric={metric} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>By platform</CardTitle>
            </CardHeader>
            <CardContent>
              <PlatformsTable rows={data.platforms} range={range} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Posts</CardTitle>
              <CardDescription>Published in this period, most viewed first.</CardDescription>
            </CardHeader>
            <CardContent>
              <PostsList posts={data.posts} range={range} />
            </CardContent>
          </Card>

          <p className="text-xs text-muted-foreground">
            {data.metricsUpdatedAt && `Last refreshed ${relativeTime(data.metricsUpdatedAt)}. `}
            Metrics are pulled from each connected account's API every few hours. A dash means the platform doesn't report that number: Bluesky,
            Facebook, Instagram and Mastodon report likes and comments; YouTube and Threads also report views; Telegram and TikTok don't expose
            post metrics through their APIs yet.
          </p>
        </div>
      )}
    </AppShell>
  );
}
