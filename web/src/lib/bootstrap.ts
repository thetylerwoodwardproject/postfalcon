import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

// GET /api/app/bootstrap (routes/app.js): what every page needs before it can draw.
export type Bootstrap = {
  user: {
    id: number;
    email: string;
    emailVerified: boolean;
    isAdmin: boolean;
    createdAt: string;
    hasPassword: boolean;
    hasGoogle: boolean;
  };
  siteName: string;
  logoUrl: string | null;
  domain: string | null;
  billingEnabled: boolean;
  emailEnabled: boolean;
  planBanner: 'start' | 'lapsed' | null;
};

export function useBootstrap() {
  return useQuery({ queryKey: ['bootstrap'], queryFn: () => api<Bootstrap>('/api/app/bootstrap'), staleTime: Infinity });
}
