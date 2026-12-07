// Badge colour + a text fallback per platform; mirrors PLATFORM_META in public/common.js.
export const PLATFORM_META: Record<string, { label: string; color: string; name: string }> = {
  facebook: { label: 'f', color: '#1877F2', name: 'Facebook' },
  instagram: { label: 'IG', color: '#E1306C', name: 'Instagram' },
  mastodon: { label: 'M', color: '#6364FF', name: 'Mastodon' },
  youtube: { label: 'YT', color: '#FF0000', name: 'YouTube' },
  tiktok: { label: 'TT', color: '#111111', name: 'TikTok' },
  telegram: { label: 'TG', color: '#26A5E4', name: 'Telegram' },
  bluesky: { label: 'BS', color: '#1185FE', name: 'Bluesky' },
  threads: { label: '@', color: '#111111', name: 'Threads' },
  pinterest: { label: 'P', color: '#E60023', name: 'Pinterest' },
  reddit: { label: 'R', color: '#FF4500', name: 'Reddit' },
  twitter: { label: 'X', color: '#111111', name: 'X' },
  x: { label: 'X', color: '#111111', name: 'X' },
  linkedin: { label: 'in', color: '#0A66C2', name: 'LinkedIn' },
  pixelfed: { label: 'PX', color: '#212121', name: 'Pixelfed' },
  lemmy: { label: 'LM', color: '#00BC8C', name: 'Lemmy' },
};

export type ScheduleSlot = { day: number; time: string };

export type SocialAccount = {
  id: number;
  platform: string;
  display_name: string;
  avatar_url: string | null;
  needs_reconnect_at: string | null;
  reconnect_reason?: string | null;
  token_expires_at?: string | null;
  expires_soon?: boolean;
  /** Weekly posting slots (Sunday = 0), read in the team timezone. */
  posting_schedule?: ScheduleSlot[];
};

// 'reconnect' when the platform rejected the account's credentials (lib/reconnect.js),
// 'expiring' when a token with no refresh token runs out within a week.
export function connectionIssue(a: SocialAccount): 'reconnect' | 'expiring' | null {
  if (a.needs_reconnect_at) return 'reconnect';
  if (a.expires_soon) return 'expiring';
  return null;
}
