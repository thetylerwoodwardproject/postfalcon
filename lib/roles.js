// Team roles (migration 034). One shared team per server: everyone sees the same calendar,
// accounts and analytics, and their role decides what they may change.
//   viewer   reads everything, changes nothing
//   editor   writes, schedules and publishes posts
//   manager  also connects social accounts, manages webhooks and feed auto-share rules, and
//            manages editors, viewers and invite links
//   admin    everything (users.is_admin; role is ignored while it's set)
export const ROLES = ['viewer', 'editor', 'manager', 'admin'];
export const MEMBER_ROLES = ['viewer', 'editor', 'manager'];

export const ROLE_LABELS = { viewer: 'Viewer', editor: 'Editor', manager: 'Manager', admin: 'Admin' };

export function roleOf(user) {
  if (!user) return null;
  if (user.is_admin) return 'admin';
  return MEMBER_ROLES.includes(user.role) ? user.role : 'viewer';
}

export function hasRole(user, min) {
  const role = roleOf(user);
  return role !== null && ROLES.indexOf(role) >= ROLES.indexOf(min);
}

const NEEDS = {
  editor: 'write or change posts',
  manager: 'connect or change social accounts, webhooks, auto-share rules or team members',
  admin: 'do that',
};

export function roleError(user, min) {
  return {
    error: 'forbidden',
    message: `Your role (${ROLE_LABELS[roleOf(user)] ?? 'none'}) can't ${NEEDS[min] ?? 'do that'}. Ask a manager or admin.`,
  };
}
