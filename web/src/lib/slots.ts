import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

export type PostingSlot = { social_account_id: number; at: string; taken: boolean };
type SlotsResponse = { timezone: string; slots: PostingSlot[] };

/**
 * Posting-schedule slots between two instants (GET /api/v1/posting-slots, which does the
 * timezone math). Keyed under 'posts' so refreshDashboard() reloads them after any post change.
 */
export function usePostingSlots(from: Date | null, to: Date | null, accountId?: number | null, enabled = true) {
  const f = from?.toISOString();
  const t = to?.toISOString();
  return useQuery({
    queryKey: ['posts', 'slots', f, t, accountId ?? 'all'],
    enabled: enabled && !!f && !!t,
    queryFn: () => api<SlotsResponse>(`/api/v1/posting-slots?from=${encodeURIComponent(f!)}&to=${encodeURIComponent(t!)}${accountId ? `&social_account_id=${accountId}` : ''}`),
    staleTime: 30_000,
  });
}

/** Each channel's first slot that is still free, by account id. */
export function nextFreeByAccount(slots: PostingSlot[], after = Date.now()): Map<number, string> {
  const out = new Map<number, string>();
  for (const s of slots) {
    if (s.taken || Date.parse(s.at) <= after || out.has(s.social_account_id)) continue;
    out.set(s.social_account_id, s.at);
  }
  return out;
}
