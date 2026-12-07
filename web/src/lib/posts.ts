import type { QueryClient } from '@tanstack/react-query';
import { PLATFORM_META } from '@/lib/platforms';

// A post as GET /api/v1/posts returns it (the fields the dashboard uses).
export type PostMedia = { id: number; url: string; media_type: 'image' | 'video'; alt_text: string | null };

export type TikTokOptions = {
  privacy_level?: string;
  allow_comment?: boolean;
  allow_duet?: boolean;
  allow_stitch?: boolean;
  brand_organic?: boolean;
  brand_content?: boolean;
};

export type YouTubeOptions = { title?: string; privacy_status?: string; made_for_kids?: boolean };
export type LemmyOptions = { title?: string; url?: string; nsfw?: boolean };

export type PostStatus = 'draft' | 'scheduled' | 'posting' | 'posted' | 'failed' | 'canceled';

export type Post = {
  id: number;
  social_account_id: number;
  platform: string;
  account_display_name?: string | null;
  content: string;
  status: PostStatus;
  scheduled_for: string | null;
  posted_at: string | null;
  created_at: string;
  updated_at: string;
  error_message: string | null;
  media?: PostMedia[];
  repeat_interval: 'daily' | 'weekly' | 'monthly' | null;
  repeat_until: string | null;
  repeat_parent_id?: number | null;
  crosspost_group_id?: string | null;
  platform_options?: { tiktok?: TikTokOptions; youtube?: YouTubeOptions; lemmy?: LemmyOptions } | null;
};

export const PLATFORM_CHAR_LIMITS: Record<string, number> = {
  twitter: 280,
  x: 280,
  mastodon: 500,
  threads: 500,
  bluesky: 300,
  facebook: 63206,
  instagram: 2200,
  linkedin: 3000,
  tiktok: 2200,
  pinterest: 500,
  pixelfed: 500,
  // Lemmy's body limit is far above the title's 200; the title is checked in its own panel.
  lemmy: 10000,
};

export function platformName(platform: string | null | undefined) {
  if (!platform) return 'Unknown';
  return PLATFORM_META[platform]?.name ?? platform.charAt(0).toUpperCase() + platform.slice(1);
}

// Adapters store errors as "<what failed> (<status>): <platform's raw response>". When that
// response is JSON with a message in it (Meta's {"error":{"message","error_user_msg"}}, and most
// other platforms' similar shapes), show the prefix plus that message instead of the JSON.
export function readablePostError(message: string | null | undefined) {
  if (!message) return 'No reason was given.';
  const start = message.indexOf('{');
  if (start !== -1) {
    try {
      const body = JSON.parse(message.slice(start));
      const err = body.error && typeof body.error === 'object' ? body.error : body;
      const detail = err.error_user_msg || err.message || err.error_description || err.error_msg;
      if (detail) return `${message.slice(0, start).replace(/[:\s]+$/, '')}: ${detail}`.slice(0, 300);
    } catch {
      // not JSON after all: fall through to the raw text
    }
  }
  return message.length > 300 ? `${message.slice(0, 300)}…` : message;
}

// Every dashboard query (calendar, drafts, stats, failed banner, onboarding) starts with 'posts'
// or is the onboarding status, so one call refreshes everything a save can change.
export const POSTS_KEY = ['posts'];
export const ONBOARDING_KEY = ['onboarding'];

export function refreshDashboard(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: POSTS_KEY });
  qc.invalidateQueries({ queryKey: ONBOARDING_KEY });
}

export function postsQuery(params: Record<string, string | null | undefined>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
  const s = qs.toString();
  return `/api/v1/posts${s ? `?${s}` : ''}`;
}
