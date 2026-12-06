import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { ROLE_LABELS, type Role } from '@/lib/bootstrap';
import { AppShell } from '@/components/app-shell';
import { useConfirm } from '@/components/confirm';
import { DataTable, day, EmptyRow, Field, FilterBar, LinkField, td, tdNowrap } from '@/components/admin';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { Skeleton } from '@/components/ui/skeleton';

// Team (routes/team.js): one shared team per server. Everyone works on the same calendar and
// accounts; a role decides what each person may change. Managers and admins see this page.

type Member = { id: number; email: string; role: Role; createdAt: string; suspended: boolean; editable: boolean };
type Invite = { id: number; note: string | null; role: Role; created_at: string; expires_at: string; used_at: string | null; used_by_email: string | null };
type Team = { me: { id: number; role: Role; grantable: Role[] }; members: Member[]; invites: Invite[] };

export const ROLE_HELP: Record<Role, string> = {
  viewer: 'Sees the calendar, accounts and analytics. Changes nothing.',
  editor: 'Writes, schedules and publishes posts.',
  manager: 'Also connects accounts, sets up webhooks, and manages editors, viewers and invites.',
  admin: 'Everything, including server settings and other admins.',
};

const ROLE_ORDER: Role[] = ['viewer', 'editor', 'manager', 'admin'];

function RolesCard() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Roles</CardTitle>
        <CardDescription>Everyone on this server is one team, working on the same calendar and accounts.</CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-3 sm:grid-cols-2">
          {ROLE_ORDER.map((r) => (
            <div key={r} className="grid gap-0.5 rounded-lg border p-3">
              <dt className="text-sm font-medium">{ROLE_LABELS[r]}</dt>
              <dd className="text-sm text-muted-foreground">{ROLE_HELP[r]}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}

function MembersCard({ team }: { team: Team }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const change = useMutation({
    mutationFn: ({ id, role }: { id: number; role: Role }) => api<{ email: string; role: Role }>(`/api/team/members/${id}`, { method: 'PATCH', json: { role } }),
    onSuccess: ({ email, role }) => toast.success(`${email} is now ${role === 'admin' ? 'an' : 'a'} ${ROLE_LABELS[role]}.`),
    onError: (err) => toast.error(errorMessage(err)),
    onSettled: () => qc.invalidateQueries({ queryKey: ['team'] }),
  });

  const onChange = async (m: Member, role: Role) => {
    if (role === m.role) return;
    if (role === 'admin' && !(await confirm(`${m.email} will be able to change every setting on this server, and other people's roles.`, { title: 'Make them an admin?', confirmText: 'Make admin' }))) return;
    change.mutate({ id: m.id, role });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Members</CardTitle>
        <CardDescription>
          {team.me.role === 'admin'
            ? 'You can give anyone any role except yourself, so there is always an admin.'
            : 'You can switch people between Viewer and Editor. An admin handles managers and admins.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="px-0 sm:px-0">
        <ul className="divide-y border-y">
          {team.members.map((m) => (
            <li key={m.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:px-6">
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="flex flex-wrap items-center gap-2 text-sm font-medium break-all">
                  {m.email}
                  {m.id === team.me.id && <Badge variant="secondary">you</Badge>}
                  {m.suspended && <Badge variant="destructive">suspended</Badge>}
                </span>
                <span className="text-xs text-muted-foreground">Joined {day(m.createdAt)}</span>
              </div>
              {m.editable ? (
                <div className="sm:w-40 sm:shrink-0">
                  <NativeSelect
                    aria-label={`Role for ${m.email}`}
                    value={m.role}
                    disabled={change.isPending && change.variables?.id === m.id}
                    onChange={(e) => onChange(m, e.target.value as Role)}
                  >
                    {team.me.grantable.map((r) => (
                      <option key={r} value={r}>
                        {ROLE_LABELS[r]}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              ) : (
                <span className="text-sm text-muted-foreground sm:w-40 sm:shrink-0 sm:px-3">{ROLE_LABELS[m.role]}</span>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function InvitesCard({ team }: { team: Team }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const roles = team.me.grantable.filter((r) => r !== 'admin');
  const [note, setNote] = useState('');
  const [role, setRole] = useState<Role>('editor');
  const [created, setCreated] = useState('');

  const create = useMutation({
    mutationFn: () => api<{ url: string }>('/api/team/invites', { method: 'POST', json: { note: note.trim() || undefined, role } }),
    onSuccess: (invite) => {
      setCreated(invite.url);
      setNote('');
      qc.invalidateQueries({ queryKey: ['team'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const revoke = async (id: number) => {
    if (!(await confirm('Revoke this invite link? Nobody will be able to sign up with it.', { confirmText: 'Revoke', destructive: true }))) return;
    try {
      await api(`/api/team/invites/${id}`, { method: 'DELETE' });
      qc.invalidateQueries({ queryKey: ['team'] });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const now = Date.now();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Invite links</CardTitle>
        <CardDescription>
          Each link creates one account with the role you pick, and expires after 14 days. Copy it when it's made; it isn't
          shown again. Invites work even when sign-ups are invite-only.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <FilterBar onSubmit={() => create.mutate()}>
          <Field wide>
            <Label htmlFor="invite-note">Who it's for (optional)</Label>
            <Input id="invite-note" maxLength={200} placeholder="Sam, social team" autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="invite-role">Joins as</Label>
            <NativeSelect id="invite-role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {roles.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Button type="submit" disabled={create.isPending}>
            Create invite link
          </Button>
        </FilterBar>
        {created && <LinkField id="invite-url" label="New invite link. Copy it now." value={created} />}
        <DataTable head={['For', 'Role', 'Created', 'Expires', 'Status', '']} minWidth="40rem">
          {team.invites.length === 0 && <EmptyRow columns={6}>No invite links yet.</EmptyRow>}
          {team.invites.map((i) => (
            <tr key={i.id}>
              <td className={`${td} break-words`}>{i.note || ''}</td>
              <td className={tdNowrap}>{ROLE_LABELS[i.role]}</td>
              <td className={tdNowrap}>{day(i.created_at)}</td>
              <td className={tdNowrap}>{day(i.expires_at)}</td>
              <td className={td}>
                {i.used_at
                  ? `Used by ${i.used_by_email || 'a deleted account'} ${day(i.used_at)}`
                  : new Date(i.expires_at).getTime() < now
                    ? 'Expired'
                    : 'Unused'}
              </td>
              <td className={tdNowrap}>
                {!i.used_at && (
                  <Button variant="outline" size="sm" onClick={() => revoke(i.id)}>
                    Revoke
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </DataTable>
      </CardContent>
    </Card>
  );
}

export default function TeamPage() {
  const { data, error } = useQuery({ queryKey: ['team'], queryFn: () => api<Team>('/api/team') });
  return (
    <AppShell title="Team" wide>
      {error && <p className="text-sm text-destructive">Couldn't load the team: {errorMessage(error)}</p>}
      {!data && !error && <Skeleton className="h-48 w-full" />}
      {data && (
        <>
          <MembersCard team={data} />
          <InvitesCard team={data} />
        </>
      )}
      <RolesCard />
    </AppShell>
  );
}
