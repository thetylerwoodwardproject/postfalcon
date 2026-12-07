import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

// GET /api/app/bootstrap (routes/app.js): what every page needs before it can draw.
export type Bootstrap = {
  user: {
    id: number;
    email: string;
    emailVerified: boolean;
    isAdmin: boolean;
    role: Role;
    createdAt: string;
    hasPassword: boolean;
    hasGoogle: boolean;
  };
  siteName: string;
  logoUrl: string | null;
  domain: string | null;
  emailEnabled: boolean;
  /** An Anthropic key is set, so the composer shows the AI Assist panel. */
  aiEnabled: boolean;
  /** Team timezone (IANA), which posting-schedule times are read in. */
  timezone: string;
};

// Team roles (lib/roles.js on the server, which enforces them; the UI only hides what a role
// can't use). viewer reads; editor writes posts; manager also connects accounts, webhooks and
// manages editors/viewers; admin does everything.
export type Role = 'viewer' | 'editor' | 'manager' | 'admin';
export const ROLE_LABELS: Record<Role, string> = { viewer: 'Viewer', editor: 'Editor', manager: 'Manager', admin: 'Admin' };
const RANK: Record<Role, number> = { viewer: 0, editor: 1, manager: 2, admin: 3 };

export function roleAtLeast(role: Role | undefined, min: Role) {
  return role !== undefined && RANK[role] >= RANK[min];
}

/** Whether the signed-in person's role is at least `min` (false until startup data loads). */
export function useCan(min: Role) {
  const { data } = useBootstrap();
  return roleAtLeast(data?.user.role, min);
}

export function useBootstrap() {
  return useQuery({ queryKey: ['bootstrap'], queryFn: () => api<Bootstrap>('/api/app/bootstrap'), staleTime: Infinity });
}
