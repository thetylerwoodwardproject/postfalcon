import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CopyIcon, ExternalLinkIcon } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { AppShell } from '@/components/app-shell';
import { useConfirm } from '@/components/confirm';
import { PlatformBadge } from '@/components/account-avatar';
import { Bad, Code } from '@/components/admin';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

// The React version of views/admin-platforms.ejs + public/admin-platforms.js: switch each
// platform on or off (routes/admin.js /api/admin/platforms), with its "How to set up" notes.

type AdminPlatform = {
  id: string;
  label: string;
  built: boolean;
  enabled: boolean;
  defaultEnabled: boolean;
  switchedAt: string | null;
  sharesConnectWith: string | null;
  credentialsNeeded: string | null;
  credentialsSet: boolean;
  connectedAccounts: number;
  scheduledPosts: number;
  setup: { console: string | null; callbackUrls: string[]; env: { name: string; set: boolean; optional: boolean }[]; steps: string } | null;
};

const KEY = ['admin', 'platforms'];

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Copied.');
  } catch {
    toast.warning('Select the URL and copy it with Ctrl+C.');
  }
}

function SetupNotes({ setup }: { setup: NonNullable<AdminPlatform['setup']> }) {
  return (
    <details className="rounded-lg border p-3 text-sm">
      <summary className="cursor-pointer font-medium">How to set up</summary>
      <div className="mt-2 grid gap-2">
        <p>{setup.steps}</p>
        {setup.console && (
          <p>
            Developer console:{' '}
            <a href={setup.console} target="_blank" rel="noopener" className="inline-flex items-center gap-1 break-all font-medium text-primary underline underline-offset-4">
              {setup.console} <ExternalLinkIcon className="size-3.5 shrink-0" />
            </a>
          </p>
        )}
        {setup.callbackUrls.length > 0 && (
          <div className="grid gap-2">
            <p>Callback URL{setup.callbackUrls.length > 1 ? 's' : ''} to register:</p>
            {setup.callbackUrls.map((url) => (
              <div key={url} className="flex items-start gap-2">
                <span className="min-w-0 flex-1">
                  <Code>{url}</Code>
                </span>
                <Button variant="outline" size="sm" onClick={() => copy(url)}>
                  <CopyIcon /> Copy
                </Button>
              </div>
            ))}
          </div>
        )}
        {setup.env.length > 0 && (
          <p className="leading-relaxed">
            In <Code>.env</Code>:{' '}
            {setup.env.map((v, i) => (
              <span key={v.name}>
                {i > 0 && ', '}
                <Code>{v.name}</Code>{' '}
                {v.set ? '✓' : v.optional ? <span className="text-muted-foreground">(optional)</span> : <Bad>not set</Bad>}
              </span>
            ))}
          </p>
        )}
      </div>
    </details>
  );
}

function PlatformRow({ p, onSwitch, onReset }: { p: AdminPlatform; onSwitch: (p: AdminPlatform) => void; onReset: (p: AdminPlatform) => void }) {
  return (
    <li className="grid gap-3 py-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <PlatformBadge platform={p.id} size="size-9" glyph="size-5" />
          <div className="grid min-w-0 gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{p.label}</span>
              {!p.built ? (
                <Badge variant="secondary">Not built yet</Badge>
              ) : (
                <Badge variant={p.enabled ? 'success' : 'secondary'}>{p.enabled ? 'On' : 'Off'}</Badge>
              )}
              {p.built && !p.switchedAt && <span className="text-xs text-muted-foreground">(default)</span>}
            </div>
            {p.sharesConnectWith && <span className="text-xs text-muted-foreground">Connects with {p.sharesConnectWith}</span>}
            {p.built && (
              <span className="text-sm text-muted-foreground">
                Credentials:{' '}
                {!p.credentialsNeeded ? (
                  'not needed'
                ) : p.credentialsSet ? (
                  'set'
                ) : (
                  <>
                    <Bad>missing</Bad> <Code>{p.credentialsNeeded}</Code>
                  </>
                )}
                {' · '}
                {p.connectedAccounts} account{p.connectedAccounts === 1 ? '' : 's'} · {p.scheduledPosts} scheduled
              </span>
            )}
          </div>
        </div>
        {p.built && (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button variant={p.enabled ? 'outline' : 'default'} onClick={() => onSwitch(p)}>
              {p.enabled ? 'Turn off' : 'Turn on'}
            </Button>
            {p.switchedAt && (
              <Button variant="outline" onClick={() => onReset(p)}>
                Reset to default
              </Button>
            )}
          </div>
        )}
      </div>
      {p.built && p.setup && <SetupNotes setup={p.setup} />}
    </li>
  );
}

export default function AdminPlatformsPage() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data, error } = useQuery({ queryKey: KEY, queryFn: () => api<AdminPlatform[]>('/api/admin/platforms') });

  const send = async (p: AdminPlatform, payload: object, message: string | null, confirmText: string, destructive = false) => {
    if (message && !(await confirm(message, { confirmText, destructive }))) return;
    try {
      const result = await api<{ enabled: boolean }>(`/api/admin/platforms/${encodeURIComponent(p.id)}`, { method: 'POST', json: payload });
      toast.success(`${p.label} is now ${result.enabled ? 'on' : 'off'}.`);
      qc.invalidateQueries({ queryKey: KEY });
      qc.invalidateQueries({ queryKey: ['connect-options'] });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const onSwitch = (p: AdminPlatform) => {
    const enable = !p.enabled;
    let message: string | null = null;
    if (enable && !p.credentialsSet) {
      message = `${p.label} has no app credentials in .env yet, so connecting will fail until they're added. Turn it on anyway?`;
    } else if (!enable && (p.connectedAccounts || p.scheduledPosts)) {
      message = `Turn off ${p.label}? ${p.connectedAccounts} connected account(s) will stop publishing, and ${p.scheduledPosts} scheduled post(s) will fail when due.`;
    } else if (!enable) {
      message = `Turn off ${p.label}? It will be hidden and can't be connected.`;
    }
    send(p, { enabled: enable }, message, enable ? 'Turn on' : 'Turn off', !enable);
  };

  const onReset = (p: AdminPlatform) =>
    send(p, { reset: true }, `Reset ${p.label} to its default (${p.defaultEnabled ? 'on' : 'off'})?`, 'Reset');

  return (
    <AppShell title="Admin — Platforms">
      <Card>
        <CardHeader>
          <CardTitle>Which platforms this server offers</CardTitle>
          <CardDescription className="grid gap-2">
            <span>
              <strong>On</strong>: shown on the Accounts page and the website, and people can connect it. <strong>Off</strong>: hidden, its
              connect link stops working, and scheduled posts to it are paused (they fail with a "temporarily unavailable" message and can be
              retried once it's back on).
            </span>
            <span>
              A platform needs its app credentials in <Code>.env</Code> before turning it on is useful — open <strong>How to set up</strong>{' '}
              under each one for where to get them and the callback URL to register (restart the app after editing <Code>.env</Code>). Changes
              apply immediately, with no deploy.
            </span>
          </CardDescription>
        </CardHeader>
        <CardContent>
          {error && <p className="text-sm text-destructive">Failed to load: {errorMessage(error)}</p>}
          {!data && !error && <Skeleton className="h-64 w-full" />}
          {data && (
            <ul className="divide-y border-t">
              {data.map((p) => (
                <PlatformRow key={p.id} p={p} onSwitch={onSwitch} onReset={onReset} />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </AppShell>
  );
}
