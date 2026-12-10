import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AudioLinesIcon, CheckIcon, ExternalLinkIcon, RssIcon, SendIcon } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { ACTION_LABELS, CHECK_INTERVALS, DEFAULT_TEMPLATE, FEEDS_KEY, splitList, whenLabel, type Feed, type FeedItem, type FeedRule, type RuleAction } from '@/lib/feeds';
import type { SocialAccount } from '@/lib/platforms';
import { AccountAvatar } from '@/components/account-avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';

// Account ids reach the browser as strings (BIGSERIAL) while a rule's are numbers, so they're compared as numbers.
// The pieces of the Feeds page (pages/feeds.tsx): the site icon, an article card, and the
// dialogs for following a feed, its settings and auto-share rules.

/** A site's icon (kept on our own storage), or the RSS mark when there isn't one. */
export function FeedIcon({ src, className }: { src: string | null | undefined; className?: string }) {
  const [broken, setBroken] = useState(false);
  if (src && !broken) {
    return <img src={src} alt="" className={cn('shrink-0 rounded-sm object-contain', className)} onError={() => setBroken(true)} />;
  }
  return (
    <span className={cn('flex shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground', className)}>
      <RssIcon className="size-[60%]" aria-hidden="true" />
    </span>
  );
}

/** One article: thumbnail, title, a short summary, where it's from, and Share. */
export function ItemCard({ item, showFeed, canShare, onShare }: { item: FeedItem; showFeed: boolean; canShare: boolean; onShare: (item: FeedItem) => void }) {
  const [thumbBroken, setThumbBroken] = useState(false);
  const thumb = item.image_url && !thumbBroken ? item.image_url : null;
  return (
    <article className="flex gap-3 rounded-lg border bg-card p-3 text-card-foreground sm:gap-4 sm:p-4">
      {/* Every card gets the same tile, so the text lines up whether or not the article has a picture:
          the site's icon sits behind the picture and shows when there is none, while it loads, or when it fails. */}
      <a
        href={item.url ?? undefined}
        target="_blank"
        rel="noreferrer noopener"
        className="relative flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted sm:h-24 sm:w-36"
        tabIndex={-1}
        aria-hidden="true"
      >
        <FeedIcon src={item.feed_favicon_url} className="size-8 opacity-70 sm:size-10" />
        {/* Remote pictures never get our address (the CSP allows https images). */}
        {thumb && <img src={thumb} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setThumbBroken(true)} className="absolute inset-0 size-full object-cover" />}
      </a>
      <div className="grid min-w-0 flex-1 content-start gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {showFeed && (
            <span className="flex min-w-0 items-center gap-1.5">
              <FeedIcon src={item.feed_favicon_url} className="size-4" />
              <span className="truncate font-medium text-foreground/80">{item.feed_name}</span>
            </span>
          )}
          <time dateTime={item.published_at} title={new Date(item.published_at).toLocaleString()}>
            {whenLabel(item.published_at)}
          </time>
          {item.author && <span className="truncate">by {item.author}</span>}
        </div>
        <h3 className="text-base leading-snug font-semibold break-words">
          {item.url ? (
            <a href={item.url} target="_blank" rel="noreferrer noopener" className="hover:underline">
              {item.title}
            </a>
          ) : (
            item.title
          )}
        </h3>
        {item.summary && <p className="line-clamp-3 text-sm break-words text-muted-foreground">{item.summary}</p>}
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {item.audio_url && (
            <Badge variant="secondary">
              <AudioLinesIcon /> Episode
            </Badge>
          )}
          {item.post_count > 0 && (
            <Badge variant="success">
              <CheckIcon /> Shared{item.post_count > 1 ? ` ${item.post_count}×` : ''}
            </Badge>
          )}
          {item.categories.slice(0, 3).map((c) => (
            <Badge key={c} variant="outline" className="font-normal">
              {c}
            </Badge>
          ))}
          <span className="ml-auto flex gap-1.5">
            {item.url && (
              <Button asChild variant="ghost" size="icon" className="size-8">
                <a href={item.url} target="_blank" rel="noreferrer noopener" aria-label="Open the article" title="Open the article">
                  <ExternalLinkIcon />
                </a>
              </Button>
            )}
            {canShare && (
              <Button type="button" size="sm" onClick={() => onShare(item)}>
                <SendIcon /> Share
              </Button>
            )}
          </span>
        </div>
      </div>
    </article>
  );
}

function IntervalSelect({ id, value, onChange }: { id: string; value: number; onChange: (n: number) => void }) {
  return (
    <NativeSelect id={id} value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {CHECK_INTERVALS.map((i) => (
        <option key={i.minutes} value={i.minutes}>
          {i.label}
        </option>
      ))}
    </NativeSelect>
  );
}

/** Follow a feed: paste a feed link or just the site's address. */
export function AddFeedDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (feed: Feed) => void }) {
  const qc = useQueryClient();
  const [url, setUrl] = useState('');
  const [tags, setTags] = useState('');
  const [every, setEvery] = useState(60);
  const add = useMutation({
    mutationFn: () => api<Feed>('/api/v1/feeds', { method: 'POST', json: { url: url.trim(), tags: splitList(tags), check_every_minutes: every } }),
    onSuccess: (feed) => {
      qc.invalidateQueries({ queryKey: FEEDS_KEY });
      qc.invalidateQueries({ queryKey: ['feed-items'] });
      toast.success(`Following ${feed.display_name}.`);
      onAdded(feed);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && !add.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <div className="grid gap-1 pr-6">
          <DialogTitle>Follow a feed</DialogTitle>
          <DialogDescription>Paste the link to a blog, news site or podcast. If it isn't the feed itself, Postcaster looks for one.</DialogDescription>
        </div>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (url.trim() && !add.isPending) add.mutate();
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor="feed-url">Feed or site address</Label>
            <Input id="feed-url" type="text" inputMode="url" autoFocus placeholder="https://example.com/feed" value={url} onChange={(e) => setUrl(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="feed-tags">Tags (optional)</Label>
            <Input id="feed-tags" placeholder="podcast, news" value={tags} onChange={(e) => setTags(e.target.value)} />
            <p className="text-xs text-muted-foreground">Separate with commas. You can filter articles by a feed's tags.</p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="feed-every">Check for new articles</Label>
            <IntervalSelect id="feed-every" value={every} onChange={setEvery} />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose} disabled={add.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={!url.trim() || add.isPending}>
              {add.isPending ? 'Looking…' : 'Follow'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A feed's name, tags, how often it's checked, and whether it's paused. */
export function FeedSettingsDialog({ feed, onClose }: { feed: Feed; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(feed.name ?? '');
  const [tags, setTags] = useState(feed.tags.join(', '));
  const [every, setEvery] = useState(feed.check_every_minutes);
  const [active, setActive] = useState(feed.active);
  const save = useMutation({
    mutationFn: () => api<Feed>(`/api/v1/feeds/${feed.id}`, { method: 'PATCH', json: { name: name.trim() || null, tags: splitList(tags), check_every_minutes: every, active } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: FEEDS_KEY });
      qc.invalidateQueries({ queryKey: ['feed-items'] });
      toast.success('Feed saved.');
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <div className="grid gap-1 pr-6">
          <DialogTitle>Feed settings</DialogTitle>
          <DialogDescription className="break-all">{feed.url}</DialogDescription>
        </div>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor="feed-name">Name</Label>
            <Input id="feed-name" placeholder={feed.title} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="feed-edit-tags">Tags</Label>
            <Input id="feed-edit-tags" placeholder="podcast, news" value={tags} onChange={(e) => setTags(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="feed-edit-every">Check for new articles</Label>
            <IntervalSelect id="feed-edit-every" value={every} onChange={setEvery} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-primary" checked={!active} onChange={(e) => setActive(!e.target.checked)} />
            Pause this feed (no checks, no auto-sharing)
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const TEMPLATE_VARS = ['{title}', '{url}', '{summary}', '{author}', '{site}', '{tags}'];

/** Create or change an auto-share rule. `rule` null = a new one. */
export function RuleDialog({ feed, rule, accounts, onClose }: { feed: Feed; rule: FeedRule | null; accounts: SocialAccount[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(rule?.name ?? '');
  const [keywords, setKeywords] = useState(rule?.keywords.join(', ') ?? '');
  const [exclude, setExclude] = useState(rule?.exclude_keywords.join(', ') ?? '');
  const [picked, setPicked] = useState<number[]>(rule?.social_account_ids.filter((id) => accounts.some((a) => Number(a.id) === id)) ?? []);
  const [action, setAction] = useState<RuleAction>(rule?.action ?? 'draft');
  const [template, setTemplate] = useState(rule?.template ?? DEFAULT_TEMPLATE);
  const save = useMutation({
    mutationFn: () => {
      const json = { name: name.trim(), keywords: splitList(keywords), exclude_keywords: splitList(exclude), social_account_ids: picked, action, template: template.trim() || DEFAULT_TEMPLATE };
      return rule ? api<FeedRule>(`/api/v1/feeds/rules/${rule.id}`, { method: 'PATCH', json }) : api<FeedRule>(`/api/v1/feeds/${feed.id}/rules`, { method: 'POST', json });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['feed-rules', feed.id] });
      qc.invalidateQueries({ queryKey: FEEDS_KEY });
      toast.success(rule ? 'Rule saved.' : 'Rule added. It applies to articles that arrive from now on.');
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <div className="grid gap-1 pr-6">
          <DialogTitle>{rule ? 'Edit auto-share rule' : 'New auto-share rule'}</DialogTitle>
          <DialogDescription>
            When a new article in {feed.display_name} matches, Postcaster makes a post from it. Articles already in the feed are never shared.
          </DialogDescription>
        </div>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (picked.length) save.mutate();
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor="rule-name">Name (optional)</Label>
            <Input id="rule-name" placeholder="New episodes" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="rule-keywords">Only articles that mention</Label>
            <Input id="rule-keywords" placeholder="synth, modular" value={keywords} onChange={(e) => setKeywords(e.target.value)} />
            <p className="text-xs text-muted-foreground">Any of these words, in the title, summary, author or the article's own tags. Leave empty to share every new article, like new podcast episodes.</p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="rule-exclude">Skip articles that mention</Label>
            <Input id="rule-exclude" placeholder="sponsored, giveaway" value={exclude} onChange={(e) => setExclude(e.target.value)} />
          </div>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">Share to</legend>
            {accounts.length === 0 && <p className="text-sm text-muted-foreground">Connect a social account first (Accounts).</p>}
            <div className="grid gap-1.5">
              {accounts.map((a) => (
                <label key={a.id} className="flex cursor-pointer items-center gap-2.5 rounded-md border p-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                  <input type="checkbox" className="size-4 accent-primary" checked={picked.includes(Number(a.id))} onChange={() => toggle(Number(a.id))} />
                  <AccountAvatar account={a} className="size-7" />
                  <span className="min-w-0 truncate">{a.display_name}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid gap-2">
            <Label htmlFor="rule-action">What happens</Label>
            <NativeSelect id="rule-action" value={action} onChange={(e) => setAction(e.target.value as RuleAction)}>
              {(Object.keys(ACTION_LABELS) as RuleAction[]).map((a) => (
                <option key={a} value={a}>
                  {ACTION_LABELS[a]}
                </option>
              ))}
            </NativeSelect>
            {action === 'now' && <p className="text-xs font-medium text-destructive">Matching articles go out within a minute of arriving, with nobody checking them first.</p>}
            {action === 'queue' && <p className="text-xs text-muted-foreground">Uses each channel's posting schedule. A channel with no schedule or no free slot gets a draft instead.</p>}
          </div>
          <div className="grid gap-2">
            <Label htmlFor="rule-template">Post text</Label>
            <textarea
              id="rule-template"
              rows={3}
              value={template}
              onChange={(e) => setTemplate(e.target.value)}
              className="min-h-20 w-full rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:text-sm dark:bg-input/30"
            />
            <p className="text-xs text-muted-foreground">
              Fills in {TEMPLATE_VARS.join(' ')}. Long titles and summaries are shortened to keep the post under 280 characters.
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={picked.length === 0 || save.isPending}>
              {save.isPending ? 'Saving…' : 'Save rule'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
