import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { SocialAccount } from '@/lib/platforms';

// One query for the signed-in user's accounts, shared by the sidebar and every page, so a
// change made anywhere (connect, remove) shows everywhere once it's invalidated.
export const ACCOUNTS_KEY = ['social-accounts'];

export function useSocialAccounts() {
  return useQuery({ queryKey: ACCOUNTS_KEY, queryFn: () => api<SocialAccount[]>('/api/v1/social-accounts') });
}
