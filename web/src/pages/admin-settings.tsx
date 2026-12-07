import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { AppShell, AppLink } from '@/components/app-shell';
import { useConfirm } from '@/components/confirm';
import { Code, Field, FilterBar } from '@/components/admin';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { Skeleton } from '@/components/ui/skeleton';

// The React version of views/admin-settings.ejs + public/admin-settings.js: site name, logo,
// public website and alert emails (routes/admin.js /api/admin/settings).

type InstanceSettings = {
  siteName: string;
  siteNameDefault: string;
  logoUrl: string | null;
  publicSite: boolean;
  publicSiteSaved: boolean;
  publicSiteDefault: boolean;
  alertEmails: boolean;
  timezone: string;
  timezoneSaved: boolean;
  timezoneDefault: string;
};

const KEY = ['admin', 'settings'];

const link = 'font-medium text-primary underline underline-offset-4';

export default function AdminSettingsPage() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data, error } = useQuery({ queryKey: KEY, queryFn: () => api<InstanceSettings>('/api/admin/settings') });
  const [name, setName] = useState('');
  const [publicSite, setPublicSite] = useState('default');
  const [alertEmails, setAlertEmails] = useState('on');
  const [timezone, setTimezone] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);

  useEffect(() => {
    if (!data) return;
    setName(data.siteName === data.siteNameDefault ? '' : data.siteName);
    setPublicSite(data.publicSiteSaved ? (data.publicSite ? 'on' : 'off') : 'default');
    setAlertEmails(data.alertEmails ? 'on' : 'off');
    setTimezone(data.timezoneSaved ? data.timezone : '');
  }, [data]);

  // The sidebar and tab title read the bootstrap, so a new name or logo shows at once.
  const applied = (settings: InstanceSettings, message: string) => {
    qc.setQueryData(KEY, settings);
    qc.invalidateQueries({ queryKey: ['bootstrap'] });
    toast.success(message);
  };

  const save = useMutation({
    mutationFn: ({ payload }: { payload: Record<string, unknown>; message: string }) =>
      api<InstanceSettings>('/api/admin/settings', { method: 'POST', json: payload }),
    onSuccess: (settings, { message }) => applied(settings, message),
    onError: (err) => toast.error(errorMessage(err)),
  });

  const upload = useMutation({
    mutationFn: (f: File) => {
      const body = new FormData();
      body.append('logo', f);
      return api<InstanceSettings>('/api/admin/settings/logo', { method: 'POST', body });
    },
    onSuccess: (settings) => {
      applied(settings, 'Logo updated.');
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const removeLogo = async () => {
    if (!(await confirm('Remove the logo and go back to the default mark?', { confirmText: 'Remove', destructive: true }))) return;
    try {
      applied(await api<InstanceSettings>('/api/admin/settings/logo', { method: 'DELETE' }), 'Logo removed.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <AppShell title="Admin — Settings">
      {error && <p className="text-sm text-destructive">Couldn't load the settings: {errorMessage(error)}</p>}
      {!data && !error && <Skeleton className="h-64 w-full" />}
      {data && (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Site name</CardTitle>
              <CardDescription>Shown in the header, the sidebar and browser tabs. Leave it empty to use the default.</CardDescription>
            </CardHeader>
            <CardContent>
              <FilterBar
                onSubmit={() => {
                  const n = name.trim();
                  save.mutate({ payload: { site_name: n || null }, message: n ? `Site name is now “${n}”.` : 'Site name reset to the default.' });
                }}
              >
                <Field wide>
                  <Label htmlFor="site-name">Name</Label>
                  <Input id="site-name" maxLength={40} autoComplete="off" placeholder={data.siteNameDefault} value={name} onChange={(e) => setName(e.target.value)} />
                </Field>
                <Button type="submit" disabled={save.isPending}>
                  Save
                </Button>
              </FilterBar>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Logo</CardTitle>
              <CardDescription>
                Shown in the header and sidebar and as the browser-tab icon, in place of the default mark. A square PNG, JPEG or WebP works best
                (up to 2&nbsp;MB); it's resized to 256×256.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              <div className="flex items-center gap-3">
                <img src={data.logoUrl || '/favicon.svg'} alt={data.logoUrl ? 'Current logo' : 'Default mark'} className="size-14 rounded-lg border object-cover" />
                <span className="text-sm text-muted-foreground">{data.logoUrl ? 'Your logo.' : 'Using the default mark.'}</span>
              </div>
              <FilterBar
                onSubmit={() => {
                  if (file) upload.mutate(file);
                }}
              >
                <Field wide>
                  <Label htmlFor="logo-file">Image</Label>
                  <Input
                    ref={fileInput}
                    id="logo-file"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    required
                    onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                  />
                </Field>
                <Button type="submit" disabled={!file || upload.isPending}>
                  {upload.isPending ? 'Uploading…' : 'Upload logo'}
                </Button>
                {data.logoUrl && (
                  <Button type="button" variant="outline" onClick={removeLogo}>
                    Remove logo
                  </Button>
                )}
              </FilterBar>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Public website</CardTitle>
              <CardDescription>
                <strong>On</strong>: the home page is the marketing landing page, and the blog is published (unless <Code>ENABLE_BLOG=false</Code>).{' '}
                <strong>Off</strong>: the home page goes straight to log in, and there's no blog — usually what a private, self-hosted server
                wants. Sign-up, log in, the API docs and the legal pages work either way.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              <FilterBar onSubmit={() => save.mutate({ payload: { public_site: publicSite }, message: 'Public website setting saved.' })}>
                <Field wide>
                  <Label htmlFor="public-site">Public website</Label>
                  <NativeSelect id="public-site" value={publicSite} onChange={(e) => setPublicSite(e.target.value)}>
                    <option value="default">
                      Default ({data.publicSiteDefault ? 'on' : 'off'})
                    </option>
                    <option value="on">On</option>
                    <option value="off">Off</option>
                  </NativeSelect>
                </Field>
                <Button type="submit" disabled={save.isPending}>
                  Save
                </Button>
              </FilterBar>
              <p className="text-sm text-muted-foreground">
                {data.publicSite
                  ? 'Currently on: visitors to the home page see the landing page.'
                  : 'Currently off: the home page goes to log in.'}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Alert emails</CardTitle>
              <CardDescription>
                Every admin gets an email when something needs a person: posts overdue or stuck, the scheduler failing, backups stopping, a burst of
                failed posts on one platform, or a spike in server errors. Once when it starts, daily while it lasts, and once when it clears.
                Problems show on{' '}
                <AppLink href="/admin/overview" className={link}>
                  Overview
                </AppLink>{' '}
                either way.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <FilterBar
                onSubmit={() =>
                  save.mutate({
                    payload: { alert_emails: alertEmails },
                    message: alertEmails === 'on' ? 'Alert emails are on.' : 'Alert emails are off.',
                  })
                }
              >
                <Field>
                  <Label htmlFor="alert-emails">Alert emails</Label>
                  <NativeSelect id="alert-emails" value={alertEmails} onChange={(e) => setAlertEmails(e.target.value)}>
                    <option value="on">On</option>
                    <option value="off">Off</option>
                  </NativeSelect>
                </Field>
                <Button type="submit" disabled={save.isPending}>
                  Save
                </Button>
              </FilterBar>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Timezone</CardTitle>
              <CardDescription>
                The team's clock. Each channel's posting schedule (set on Accounts) is read in this timezone, so “Monday 9:00 AM” means the same
                moment for everyone, and it follows daylight saving. Leave it empty for {data.timezoneDefault}.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <FilterBar
                onSubmit={() => {
                  const z = timezone.trim();
                  save.mutate({ payload: { timezone: z || null }, message: z ? `Timezone is now ${z}.` : `Timezone reset to ${data.timezoneDefault}.` });
                }}
              >
                <Field wide>
                  <Label htmlFor="timezone">Timezone</Label>
                  <Input
                    id="timezone"
                    list="timezone-options"
                    autoComplete="off"
                    placeholder={data.timezoneDefault}
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                  />
                  <datalist id="timezone-options">
                    {(typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []).map((z) => (
                      <option key={z} value={z} />
                    ))}
                  </datalist>
                </Field>
                <Button type="button" variant="outline" onClick={() => setTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone)}>
                  Use this browser's
                </Button>
                <Button type="submit" disabled={save.isPending}>
                  Save
                </Button>
              </FilterBar>
              <p className="mt-3 text-sm text-muted-foreground">Currently {data.timezone}.</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Elsewhere</CardTitle>
              <CardDescription>
                Who can sign up, invite links and admin rights:{' '}
                <AppLink href="/admin/team" className={link}>
                  Team
                </AppLink>
                . Which social platforms are offered, and how to set each one up:{' '}
                <AppLink href="/admin/platforms" className={link}>
                  Platforms
                </AppLink>
                . Anything still to configure:{' '}
                <AppLink href="/admin/overview" className={link}>
                  Overview
                </AppLink>
                .
              </CardDescription>
            </CardHeader>
          </Card>
        </>
      )}
    </AppShell>
  );
}
