import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { PencilIcon, PlusIcon, RefreshCwIcon, RssIcon, SearchIcon, Trash2Icon, ZapIcon } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { useCan } from '@/lib/bootstrap';
import { useSocialAccounts } from '@/lib/accounts';
import { ACTION_LABELS, FEEDS_KEY, feedStatus, itemsPath, shareText, siteHost, useFeeds, whenLabel, type Feed, type FeedItem, type FeedRule, type ItemFilters } from '@/lib/feeds';
import { AppShell } from '@/components/app-shell';
import { useConfirm } from '@/components/confirm';
import { AddFeedDialog, FeedIcon, FeedSettingsDialog, ItemCard, RuleDialog } from '@/components/feeds';
import { Composer } from '@/components/composer/composer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

// Feeds (routes/feeds.js, lib/feeds.js): the blogs, news sites and podcasts the team follows.
// One page: every article from every feed, or one feed on its own (?feed=ID) with its settings
// and auto-share rules. Share opens the composer on the article.

const PAGE = 30;

function FeedList({ feeds, selected, onSelect }: { feeds: Feed[]; selected: number | null; onSelect: (id: number | null) => void }) {
  const total = feeds.reduce((n, f) => n + f.item_count, 0);
  const row = 'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition-colors hover:bg-accent data-[active=true]:bg-accent data-[active=true]:font-medium';
  return (
    <nav aria-label="Feeds" className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
      <button type="button" className={row} data-active={selected === null} aria-current={selected === null ? 'page' : undefined} onClick={() => onSelect(null)}>
        <span className="flex size-5 items-center justify-center rounded-sm bg-primary text-primary-foreground">
          <RssIcon className="size-3" />
        </span>
        <span className="min-w-0 flex-1 truncate">All feeds</span>
        <span className="text-xs text-muted-foreground tabular-nums">{total}</span>
      </button>
      {feeds.map((f) => {
        const status = feedStatus(f);
        return (
          <button key={f.id} type="button" className={row} data-active={selected === f.id} aria-current={selected === f.id ? 'page' : undefined} onClick={() => onSelect(f.id)}>
            <FeedIcon src={f.favicon_url} className="size-5" />
            <span className={cn('min-w-0 flex-1 truncate', status.tone !== 'ok' && 'text-muted-foreground')} title={f.display_name}>
              {f.display_name}
            </span>
            {status.tone === 'warn' && <span className="size-2 shrink-0 rounded-full bg-warning" title={f.last_error ?? status.label} />}
            {f.rule_count > 0 && <ZapIcon className="size-3.5 shrink-0 text-primary" aria-label="Has auto-share rules" />}
            <span className="text-xs text-muted-foreground tabular-nums">{f.item_count}</span>
          </button>
        );
      })}
    </nav>
  );
}

function FeedHeader({ feed, canEdit, onSettings, onRemoved }: { feed: Feed; canEdit: boolean; onSettings: () => void; onRemoved: () => void }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const status = feedStatus(feed);
  const refresh = useMutation({
    mutationFn: () => api<{ ok: boolean; added: number; shared?: number; error?: string }>(`/api/v1/feeds/${feed.id}/refresh`, { method: 'POST' }),
    onSuccess: (r) => {
      if (!r.ok) toast.error(r.error ?? 'Could not read that feed.');
      else if (r.added === 0) toast.success('Nothing new.');
      else toast.success(`${r.added} new ${r.added === 1 ? 'article' : 'articles'}${r.shared ? `, ${r.shared} shared` : ''}.`);
      qc.invalidateQueries({ queryKey: FEEDS_KEY });
      qc.invalidateQueries({ queryKey: ['feed-items'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = async () => {
    if (!(await confirm(`${feed.display_name} and its saved articles are removed. Posts already made from them stay.`, { title: 'Stop following this feed?', confirmText: 'Stop following', destructive: true }))) return;
    try {
      await api(`/api/v1/feeds/${feed.id}`, { method: 'DELETE' });
      toast.success('Feed removed.');
      qc.invalidateQueries({ queryKey: FEEDS_KEY });
      qc.invalidateQueries({ queryKey: ['feed-items'] });
      onRemoved();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return (
    <Card>
      <CardContent className="grid gap-3">
        <div className="flex items-start gap-3">
          <FeedIcon src={feed.favicon_url} className="mt-0.5 size-10" />
          <div className="min-w-0 flex-1">
            <h2 className="text-lg leading-tight font-semibold break-words">{feed.display_name}</h2>
            <a href={feed.site_url ?? feed.url} target="_blank" rel="noreferrer noopener" className="text-sm text-primary hover:underline">
              {siteHost(feed)}
            </a>
          </div>
          <Badge variant={status.tone === 'ok' ? 'success' : status.tone === 'warn' ? 'destructive' : 'secondary'}>{status.label}</Badge>
        </div>
        {feed.description && <p className="text-sm text-muted-foreground">{feed.description}</p>}
        {feed.last_error && (
          <p className="text-sm text-destructive">
            Last check failed: {feed.last_error}
            {feed.error_count > 1 ? ` (${feed.error_count} times in a row, so checks are spaced out)` : ''}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Checked {whenLabel(feed.last_checked_at)} · {feed.item_count} saved · {feed.shared_count} shared
        </p>
        {feed.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {feed.tags.map((t) => (
              <Badge key={t} variant="outline" className="font-normal">
                {t}
              </Badge>
            ))}
          </div>
        )}
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => refresh.mutate()} disabled={refresh.isPending}>
              <RefreshCwIcon className={cn(refresh.isPending && 'animate-spin')} /> {refresh.isPending ? 'Checking…' : 'Check now'}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={onSettings}>
              <PencilIcon /> Settings
            </Button>
            <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={remove}>
              <Trash2Icon /> Stop following
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function RulesCard({ feed, canManage }: { feed: Feed; canManage: boolean }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data: accounts = [] } = useSocialAccounts();
  const { data: rules, isPending } = useQuery({ queryKey: ['feed-rules', feed.id], queryFn: () => api<FeedRule[]>(`/api/v1/feeds/${feed.id}/rules`) });
  const [editing, setEditing] = useState<FeedRule | 'new' | null>(null);
  const changed = () => {
    qc.invalidateQueries({ queryKey: ['feed-rules', feed.id] });
    qc.invalidateQueries({ queryKey: FEEDS_KEY });
  };
  const toggle = useMutation({
    mutationFn: (rule: FeedRule) => api<FeedRule>(`/api/v1/feeds/rules/${rule.id}`, { method: 'PATCH', json: { active: !rule.active } }),
    onSuccess: changed,
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = async (rule: FeedRule) => {
    if (!(await confirm('New articles will no longer be shared by this rule. Posts it already made stay.', { title: 'Delete this rule?', confirmText: 'Delete', destructive: true }))) return;
    try {
      await api(`/api/v1/feeds/rules/${rule.id}`, { method: 'DELETE' });
      changed();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const channelNames = (rule: FeedRule) => {
    const names = rule.social_account_ids.map((id) => accounts.find((a) => Number(a.id) === id)?.display_name).filter(Boolean);
    return names.length ? names.join(', ') : 'no connected channels';
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Auto-share</CardTitle>
        <CardDescription>Turn new articles into posts on their own, when they match. Good for new podcast episodes or a blog you always want to pass along.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {isPending && <Skeleton className="h-16 w-full" />}
        {rules?.length === 0 && <p className="text-sm text-muted-foreground">No rules yet. Articles from this feed are only shared when someone picks Share.</p>}
        {rules?.map((rule) => (
          <div key={rule.id} className={cn('grid gap-1.5 rounded-lg border p-3', !rule.active && 'opacity-60')}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 font-medium break-words">{rule.name || (rule.keywords.length ? `Mentions ${rule.keywords.join(', ')}` : 'Every new article')}</span>
              {!rule.active && <Badge variant="secondary">Off</Badge>}
              {canManage && (
                <span className="flex gap-1">
                  <Button type="button" variant="ghost" size="sm" onClick={() => toggle.mutate(rule)}>
                    {rule.active ? 'Turn off' : 'Turn on'}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(rule)}>
                    Edit
                  </Button>
                  <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => remove(rule)}>
                    Delete
                  </Button>
                </span>
              )}
            </div>
            <p className="text-sm text-muted-foreground">
              {rule.keywords.length ? `Mentions ${rule.keywords.join(', ')}` : 'Every new article'}
              {rule.exclude_keywords.length ? `, skipping ${rule.exclude_keywords.join(', ')}` : ''}. {ACTION_LABELS[rule.action]} on {channelNames(rule)}.
            </p>
            <p className="text-xs text-muted-foreground">{rule.fired_count > 0 ? `Shared ${rule.fired_count} so far, last ${whenLabel(rule.last_fired_at)}.` : 'Hasn’t shared anything yet.'}</p>
          </div>
        ))}
        {canManage ? (
          <div>
            <Button type="button" variant="outline" size="sm" onClick={() => setEditing('new')} disabled={accounts.length === 0}>
              <PlusIcon /> Add a rule
            </Button>
            {accounts.length === 0 && <span className="ml-2 text-xs text-muted-foreground">Connect an account first.</span>}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Managers and admins set up auto-share rules.</p>
        )}
      </CardContent>
      {editing && <RuleDialog feed={feed} rule={editing === 'new' ? null : editing} accounts={accounts} onClose={() => setEditing(null)} />}
    </Card>
  );
}

export default function FeedsPage() {
  const canEdit = useCan('editor');
  const canManage = useCan('manager');
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const { data: feeds, isPending: feedsLoading, error: feedsError } = useFeeds();
  const { data: accounts = [] } = useSocialAccounts();

  const requested = Number(params.get('feed')) || null;
  const selected = feeds?.find((f) => f.id === requested) ?? null;
  const select = (id: number | null) => setParams(id ? { feed: String(id) } : {}, { replace: false });

  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 300);
    return () => clearTimeout(t);
  }, [search]);
  const [tag, setTag] = useState('');
  const [unshared, setUnshared] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  // Back to the first page whenever the question changes.
  useEffect(() => setLimit(PAGE), [requested, debounced, tag, unshared]);

  const filters: ItemFilters = { feed: selected?.id ?? null, q: debounced, tag, unshared };
  const items = useQuery({
    queryKey: ['feed-items', filters, limit],
    queryFn: () => api<{ items: FeedItem[]; has_more: boolean }>(itemsPath(filters, limit)),
    placeholderData: keepPreviousData,
  });

  const [adding, setAdding] = useState(false);
  const [settings, setSettings] = useState(false);
  const [sharing, setSharing] = useState<{ item: FeedItem; key: number } | null>(null);

  const tags = [...new Set((feeds ?? []).flatMap((f) => f.tags))].sort();
  const share = (item: FeedItem) => {
    if (accounts.length === 0) {
      toast.warning('Connect a social account before sharing.', { action: { label: 'Accounts', onClick: () => (window.location.href = '/accounts') } });
      return;
    }
    setSharing({ item, key: Date.now() });
  };

  const empty = feeds?.length === 0;
  const title = selected ? `Feeds — ${selected.display_name}` : 'Feeds';

  return (
    <AppShell
      title={title}
      wide
      actions={
        canEdit ? (
          <Button type="button" size="sm" onClick={() => setAdding(true)}>
            <PlusIcon /> Follow a feed
          </Button>
        ) : undefined
      }
    >
      {feedsError && <p className="text-sm text-destructive">Couldn't load feeds: {errorMessage(feedsError)}</p>}
      {feedsLoading && <Skeleton className="h-64 w-full" />}

      {empty && (
        <Card>
          <CardContent className="grid justify-items-start gap-3">
            <span className="flex size-10 items-center justify-center rounded-lg bg-muted">
              <RssIcon className="size-5" />
            </span>
            <div className="grid gap-1">
              <h2 className="text-lg font-semibold">Follow blogs, news and podcasts</h2>
              <p className="max-w-prose text-sm text-muted-foreground">
                Add a feed and its stories show up here with a picture and a short summary. Share one with a click, or set a rule so new podcast episodes and matching stories become posts on their own.
              </p>
            </div>
            {canEdit ? (
              <Button type="button" onClick={() => setAdding(true)}>
                <PlusIcon /> Follow your first feed
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">Ask an editor to add one.</p>
            )}
          </CardContent>
        </Card>
      )}

      {feeds && feeds.length > 0 && (
        <div className="grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
          {/* Phones pick a feed from a menu; wider screens keep the list beside the articles. */}
          <div className="lg:hidden">
            <NativeSelect aria-label="Feed" value={selected?.id ?? ''} onChange={(e) => select(Number(e.target.value) || null)}>
              <option value="">All feeds</option>
              {feeds.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.display_name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <aside className="hidden min-w-0 self-start lg:sticky lg:top-4 lg:block lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto">
            <FeedList feeds={feeds} selected={selected?.id ?? null} onSelect={select} />
          </aside>

          <div className="grid min-w-0 content-start gap-4">
            {selected && (
              <>
                <FeedHeader feed={selected} canEdit={canEdit} onSettings={() => setSettings(true)} onRemoved={() => select(null)} />
                <RulesCard feed={selected} canManage={canManage} />
              </>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-48 flex-1">
                <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input type="search" aria-label="Search articles" placeholder="Search titles and summaries" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
              {tags.length > 0 && (
                <div className="w-36">
                  <NativeSelect aria-label="Tag" value={tag} onChange={(e) => setTag(e.target.value)}>
                    <option value="">Any tag</option>
                    {tags.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              )}
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 accent-primary" checked={unshared} onChange={(e) => setUnshared(e.target.checked)} />
                Not shared yet
              </label>
            </div>

            {items.isPending && (
              <div className="grid gap-3">
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-28 w-full" />
                ))}
              </div>
            )}
            {items.error && <p className="text-sm text-destructive">Couldn't load articles: {errorMessage(items.error)}</p>}
            {items.data && items.data.items.length === 0 && (
              <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                {debounced || tag || unshared ? 'No articles match.' : selected ? 'No articles yet. Try Check now.' : 'No articles yet.'}
              </p>
            )}
            {items.data && items.data.items.length > 0 && (
              <div className={cn('grid gap-3', items.isPlaceholderData && 'opacity-60')}>
                {items.data.items.map((item) => (
                  <ItemCard key={item.id} item={item} showFeed={!selected} canShare={canEdit} onShare={share} />
                ))}
              </div>
            )}
            {items.data?.has_more && (
              <div className="flex justify-center">
                <Button type="button" variant="outline" onClick={() => setLimit((n) => n + PAGE)} disabled={items.isFetching}>
                  {items.isFetching ? 'Loading…' : 'Show more'}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {adding && <AddFeedDialog onClose={() => setAdding(false)} onAdded={(feed) => { setAdding(false); select(feed.id); }} />}
      {settings && selected && <FeedSettingsDialog feed={selected} onClose={() => setSettings(false)} />}
      {sharing && (
        <Composer
          key={sharing.key}
          accounts={accounts}
          editing={null}
          prefillDate={null}
          defaultAccountId={null}
          prefillContent={shareText(sharing.item)}
          feedItemId={sharing.item.id}
          onClose={() => setSharing(null)}
          onSaved={({ posts, postNow }) => {
            setSharing(null);
            qc.invalidateQueries({ queryKey: ['feed-items'] });
            qc.invalidateQueries({ queryKey: FEEDS_KEY });
            const first = posts[0];
            toast.success(postNow ? 'On its way. It goes out within a minute.' : first?.status === 'scheduled' ? 'Scheduled.' : 'Saved as a draft.', {
              action: { label: 'Calendar', onClick: () => (window.location.href = '/dashboard') },
            });
          }}
        />
      )}
    </AppShell>
  );
}
