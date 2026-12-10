import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

// RSS / Atom / JSON feeds (routes/feeds.js). Feeds, articles and auto-share rules are the team's.

export type Feed = {
  id: number;
  url: string;
  site_url: string | null;
  title: string;
  name: string | null;
  display_name: string;
  description: string | null;
  favicon_url: string | null;
  tags: string[];
  active: boolean;
  check_every_minutes: number;
  last_checked_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  error_count: number;
  item_count: number;
  shared_count: number;
  rule_count: number;
  latest_item_at: string | null;
};

export type FeedItem = {
  id: number;
  feed_id: number;
  feed_name: string;
  feed_favicon_url: string | null;
  url: string | null;
  title: string;
  summary: string | null;
  image_url: string | null;
  author: string | null;
  categories: string[];
  audio_url: string | null;
  published_at: string;
  post_count: number;
};

export type RuleAction = 'draft' | 'queue' | 'now';

export type FeedRule = {
  id: number;
  feed_id: number;
  name: string;
  keywords: string[];
  exclude_keywords: string[];
  social_account_ids: number[];
  action: RuleAction;
  template: string;
  active: boolean;
  last_fired_at: string | null;
  fired_count: number;
};

export const FEEDS_KEY = ['feeds'];
export const DEFAULT_TEMPLATE = '{title}\n\n{url}';

export const CHECK_INTERVALS: { minutes: number; label: string }[] = [
  { minutes: 15, label: 'Every 15 minutes' },
  { minutes: 30, label: 'Every 30 minutes' },
  { minutes: 60, label: 'Every hour' },
  { minutes: 180, label: 'Every 3 hours' },
  { minutes: 360, label: 'Every 6 hours' },
  { minutes: 720, label: 'Every 12 hours' },
  { minutes: 1440, label: 'Once a day' },
];

export const ACTION_LABELS: Record<RuleAction, string> = {
  draft: 'Save as a draft for review',
  queue: "Add to the channel's queue",
  now: 'Publish right away',
};

export function useFeeds() {
  return useQuery({ queryKey: FEEDS_KEY, queryFn: () => api<Feed[]>('/api/v1/feeds') });
}

export type ItemFilters = { feed: number | null; q: string; tag: string; unshared: boolean };

export function itemsPath(filters: ItemFilters, limit: number) {
  const p = new URLSearchParams({ limit: String(limit) });
  if (filters.feed) p.set('feed', String(filters.feed));
  if (filters.q.trim()) p.set('q', filters.q.trim());
  if (filters.tag) p.set('tag', filters.tag);
  if (filters.unshared) p.set('shared', 'no');
  return `/api/v1/feeds/items?${p}`;
}

/** "a, b ,c" -> ['a', 'b', 'c'] (blank pieces dropped, repeats ignoring case dropped). */
export function splitList(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[,\n]/)) {
    const word = part.trim();
    if (word && !seen.has(word.toLowerCase())) {
      seen.add(word.toLowerCase());
      out.push(word);
    }
  }
  return out;
}

/** The text Share starts the composer with: title, then the link. */
export function shareText(item: Pick<FeedItem, 'title' | 'url'>) {
  return [item.title, item.url].filter(Boolean).join('\n\n');
}

/** The best address to show for a feed's site: its own host, never the feed's path. */
export function siteHost(feed: Pick<Feed, 'site_url' | 'url'>) {
  try {
    return new URL(feed.site_url || feed.url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** "3 h ago", "2 days ago", or a date once it's more than a month old. */
export function whenLabel(value: string | null | undefined, now = Date.now()) {
  if (!value) return 'never';
  const minutes = Math.round((now - new Date(value).getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days <= 30 ? `${days} days ago` : new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** What a feed's health reads as on its card. */
export function feedStatus(feed: Pick<Feed, 'active' | 'error_count' | 'last_error'>): { label: string; tone: 'ok' | 'warn' | 'paused' } {
  if (!feed.active) return { label: 'Paused', tone: 'paused' };
  if (feed.error_count > 0) return { label: feed.error_count > 2 ? 'Failing' : 'Trouble', tone: 'warn' };
  return { label: 'Working', tone: 'ok' };
}
