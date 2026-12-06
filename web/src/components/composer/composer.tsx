import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ImagePlusIcon, XIcon } from 'lucide-react';
import { api, apiUpload, errorMessage } from '@/lib/api';
import { PLATFORM_CHAR_LIMITS, refreshDashboard, type Post, type PostMedia } from '@/lib/posts';
import type { SocialAccount } from '@/lib/platforms';
import { QUICK_PICK_HOUR, quickPickDate, scheduleSummary, timeLabel, timeOptions, toDateValue, toTimeValue, type QuickPick } from '@/lib/schedule';
import { useConfirm } from '@/components/confirm';
import { AccountAvatar } from '@/components/account-avatar';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import { Hint } from '@/components/composer/fields';
import { PostPreview, type PreviewMedia } from '@/components/composer/preview';
import { TikTokPanel, tiktokPayload, tiktokPublishProblem, useTikTok } from '@/components/composer/tiktok';
import {
  NO_YOUTUBE_CHOICES,
  YOUTUBE_VISIBILITY,
  YouTubePanel,
  youtubeChoicesFromSaved,
  youtubePayload,
  youtubePublishProblem,
  type YouTubeChoices,
} from '@/components/composer/youtube';

// The post composer (views/dashboard.ejs's dialog + public/dashboard.js). A new post can go to
// several channels at once (cross-posting); editing is locked to the post's one channel. "When"
// is a draft, post now (the scheduler's next run, within a minute) or a scheduled time with an
// optional repeat. Unsaved work is never thrown away without asking.

const MAX_MEDIA = 10;

type Mode = 'draft' | 'now' | 'schedule';
type SavedItem = PostMedia & { altText: string };
type NewItem = { key: string; file: File; previewUrl: string; altText: string; duration: number | null };

export type ComposerResult = { posts: Post[]; postNow: boolean; tiktokScheduled: boolean };

function readVideoDuration(file: File) {
  return new Promise<number | null>((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
      URL.revokeObjectURL(video.src);
      resolve(Number.isFinite(video.duration) ? video.duration : null);
    };
    video.onerror = () => resolve(null);
    video.src = URL.createObjectURL(file);
  });
}

function Section({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn('grid gap-3', className)}>
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

export function Composer({
  accounts,
  editing,
  prefillDate,
  defaultAccountId,
  onClose,
  onSaved,
}: {
  accounts: SocialAccount[];
  editing: Post | null;
  prefillDate: Date | null;
  defaultAccountId: number | null;
  onClose: () => void;
  onSaved: (result: ComposerResult) => void;
}) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const startAt = editing?.scheduled_for ? new Date(editing.scheduled_for) : prefillDate;

  const [selected, setSelected] = useState<number[]>(() =>
    editing ? [editing.social_account_id] : defaultAccountId && accounts.some((a) => a.id === defaultAccountId) ? [defaultAccountId] : accounts[0] ? [accounts[0].id] : []
  );
  const [content, setContent] = useState(editing?.content ?? '');
  const [saved, setSaved] = useState<SavedItem[]>(() => (editing?.media ?? []).map((m) => ({ ...m, altText: m.alt_text ?? '' })));
  const [removedIds, setRemovedIds] = useState<number[]>([]);
  const [added, setAdded] = useState<NewItem[]>([]);
  const [mode, setMode] = useState<Mode>(startAt ? 'schedule' : 'draft');
  const [date, setDate] = useState(startAt ? toDateValue(startAt) : '');
  const [time, setTime] = useState(startAt ? toTimeValue(startAt) : '');
  const [extraTime] = useState(startAt ? toTimeValue(startAt) : null);
  const [repeat, setRepeat] = useState<string>(editing?.repeat_interval ?? '');
  const [repeatUntil, setRepeatUntil] = useState(editing?.repeat_until ? toDateValue(new Date(editing.repeat_until)) : '');
  const [youtube, setYoutube] = useState<YouTubeChoices>(NO_YOUTUBE_CHOICES);
  const youtubeSaved = useRef(editing?.platform_options?.youtube ?? null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const touch = () => setDirty(true);

  const picked = accounts.filter((a) => selected.includes(a.id));
  const tiktokIds = picked.filter((a) => a.platform === 'tiktok').map((a) => a.id);
  const tiktok = useTikTok(tiktokIds, editing?.platform_options?.tiktok);
  const youtubeShown = picked.some((a) => a.platform === 'youtube');

  // An edited post's YouTube choices fill the panel the first time it shows.
  useEffect(() => {
    if (youtubeShown && youtubeSaved.current) {
      setYoutube(youtubeChoicesFromSaved(youtubeSaved.current));
      youtubeSaved.current = null;
    }
  }, [youtubeShown]);

  // Object URLs for picked files live until the composer closes.
  const addedRef = useRef(added);
  addedRef.current = added;
  useEffect(() => () => addedRef.current.forEach((m) => URL.revokeObjectURL(m.previewUrl)), []);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const mediaItems: PreviewMedia[] = useMemo(
    () => [
      ...saved.map((m) => ({ url: m.url, video: m.media_type === 'video' })),
      ...added.map((m) => ({ url: m.previewUrl, video: m.file.type.startsWith('video/') })),
    ],
    [saved, added]
  );
  const hasVideo = mediaItems.some((m) => m.video);
  const publishing = mode !== 'draft';
  const tiktokState = { accountCount: tiktok.accountCount, creator: tiktok.creator, choices: tiktok.choices, durations: added.map((m) => m.duration), hasVideo };
  const problem =
    tiktokPublishProblem(tiktokState, publishing) || youtubePublishProblem(youtube, { shown: youtubeShown, publishing, hasVideo });

  const scheduledLocal = mode === 'schedule' && date && time ? `${date}T${time}` : '';
  const summary = mode === 'schedule' ? scheduleSummary(date, time) : null;
  const today = toDateValue(new Date());
  const nowTime = toTimeValue(new Date());
  const whenLabel = scheduledLocal
    ? new Date(scheduledLocal).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    : 'Draft';

  const first = picked[0];
  const limit = first ? PLATFORM_CHAR_LIMITS[first.platform] : undefined;
  const remaining = limit ? limit - content.length : null;

  const toggleAccount = (id: number) => {
    if (editing) return;
    touch();
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  };

  const changeMode = (next: Mode) => {
    if (!next) return;
    touch();
    setMode(next);
    if (next !== 'schedule') {
      setDate('');
      setTime('');
      setRepeat('');
      setRepeatUntil('');
    }
  };

  const pickQuick = (kind: QuickPick) => {
    touch();
    const d = quickPickDate(kind);
    setDate(toDateValue(d));
    setTime(toTimeValue(d));
  };

  const addFiles = (files: FileList | null) => {
    if (!files) return;
    const room = MAX_MEDIA - saved.length - added.length;
    if (files.length > room) toast.warning(`You can attach up to ${MAX_MEDIA} files per post.`);
    const items = Array.from(files)
      .slice(0, Math.max(0, room))
      .map((file) => ({ key: crypto.randomUUID(), file, previewUrl: URL.createObjectURL(file), altText: '', duration: null }));
    if (!items.length) return;
    touch();
    setAdded((a) => [...a, ...items]);
    // Feeds the TikTok panel's maximum-duration check once the metadata loads.
    for (const item of items) {
      if (!item.file.type.startsWith('video/')) continue;
      readVideoDuration(item.file).then((duration) => setAdded((a) => a.map((m) => (m.key === item.key ? { ...m, duration } : m))));
    }
  };

  const requestClose = async () => {
    if (busy) return;
    if (
      dirty &&
      !(await confirm(editing ? 'Discard your changes to this post?' : 'Discard this post? It hasn’t been saved.', {
        title: 'Discard changes?',
        confirmText: 'Discard',
        cancelText: 'Keep editing',
        destructive: true,
      }))
    )
      return;
    onClose();
  };

  const remove = async () => {
    if (!editing || !(await confirm('Delete this post?', { confirmText: 'Delete', destructive: true }))) return;
    try {
      setBusy('Deleting…');
      await api(`/api/v1/posts/${editing.id}`, { method: 'DELETE' });
      refreshDashboard(qc);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  // The edit dialog's media changes go first: removals, alt text, then uploads, so a "post now"
  // never goes out with half its media. State follows each step that succeeds, so retrying after
  // a failure doesn't repeat what already went through.
  const saveMedia = async (postId: number) => {
    let removed = [...removedIds];
    while (removed.length) {
      await api(`/api/v1/posts/${postId}/media/${removed[0]}`, { method: 'DELETE' });
      removed = removed.slice(1);
      setRemovedIds(removed);
    }
    let current = saved;
    for (const m of saved) {
      const altText = m.altText.trim();
      if (altText === (m.alt_text ?? '')) continue;
      const updated = await api<PostMedia>(`/api/v1/posts/${postId}/media/${m.id}`, { method: 'PATCH', json: { alt_text: altText || null } });
      current = current.map((x) => (x.id === m.id ? { ...x, alt_text: updated.alt_text } : x));
      setSaved(current);
    }
    if (added.length) {
      const body = new FormData();
      added.forEach((m) => body.append('media', m.file));
      body.set('alt_texts', JSON.stringify(added.map((m) => m.altText)));
      const post = await apiUpload<Post>(`/api/v1/posts/${postId}/media`, body, (pct) => setBusy(`Uploading… ${pct}%`));
      const typed = new Map(current.map((m) => [m.id, m.altText]));
      setSaved((post.media ?? []).map((m) => ({ ...m, altText: typed.get(m.id) ?? m.alt_text ?? '' })));
      added.forEach((m) => URL.revokeObjectURL(m.previewUrl));
      setAdded([]);
      setBusy('Saving…');
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (selected.length === 0) return void toast.error('Choose at least one channel to post to.');
    if (!content.trim()) return void toast.error('Write something to post.');
    const postNow = mode === 'now';
    const repeatInterval = mode === 'schedule' ? repeat : '';
    // "Until" is a date; repeats run through the end of that day.
    const repeatUntilLocal = repeatInterval && repeatUntil ? `${repeatUntil}T23:59` : '';
    if (mode === 'schedule') {
      if (!scheduledLocal) return void toast.error('Pick a date and time to schedule for.');
      if (new Date(scheduledLocal).getTime() <= Date.now()) return void toast.error('Scheduled time must be in the future.');
      if (repeatUntilLocal && new Date(repeatUntilLocal).getTime() <= new Date(scheduledLocal).getTime()) {
        return void toast.error('The repeat end date must be after the first post.');
      }
    }
    if (problem) return void toast.error(problem);
    const tiktokOptions = tiktokPayload(tiktokState);
    const youtubeOptions = youtubePayload(youtube, youtubeShown);
    const tiktokScheduled = Boolean(tiktokOptions) && publishing;

    setBusy('Saving…');
    try {
      let posts: Post[];
      if (editing) {
        await saveMedia(editing.id);
        const updated = await api<Post>(`/api/v1/posts/${editing.id}`, {
          method: 'PATCH',
          json: {
            content,
            ...(postNow
              ? { publish_now: true }
              : { status: mode === 'schedule' ? 'scheduled' : 'draft', scheduled_for: scheduledLocal ? new Date(scheduledLocal).toISOString() : null }),
            repeat_interval: repeatInterval || null,
            repeat_until: repeatUntilLocal ? new Date(repeatUntilLocal).toISOString() : null,
            ...(tiktokOptions ? { tiktok_options: tiktokOptions } : {}),
            ...(youtubeOptions ? { youtube_options: youtubeOptions } : {}),
          },
        });
        posts = [updated];
      } else {
        const body = new FormData();
        if (selected.length > 1) selected.forEach((id) => body.append('social_account_ids', String(id)));
        else body.set('social_account_id', String(selected[0]));
        body.set('content', content);
        if (postNow) body.set('publish_now', 'true');
        else if (scheduledLocal) body.set('scheduled_for', new Date(scheduledLocal).toISOString());
        if (repeatInterval) {
          body.set('repeat_interval', repeatInterval);
          if (repeatUntilLocal) body.set('repeat_until', new Date(repeatUntilLocal).toISOString());
        }
        if (added.length) {
          added.forEach((m) => body.append('media', m.file));
          body.set('alt_texts', JSON.stringify(added.map((m) => m.altText)));
        }
        if (tiktokOptions) body.set('tiktok_options', JSON.stringify(tiktokOptions));
        if (youtubeOptions) body.set('youtube_options', JSON.stringify(youtubeOptions));
        const created = added.length
          ? await apiUpload<Post | { posts: Post[] }>('/api/v1/posts', body, (pct) => setBusy(`Uploading… ${pct}%`))
          : await api<Post | { posts: Post[] }>('/api/v1/posts', { method: 'POST', body });
        posts = 'posts' in created ? created.posts : [created];
      }
      refreshDashboard(qc);
      onSaved({ posts, postNow, tiktokScheduled });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const tiles = [
    ...saved.map((m, i) => ({ key: `s${m.id}`, url: m.url, video: m.media_type === 'video', altText: m.altText, source: 'saved' as const, i })),
    ...added.map((m, i) => ({ key: m.key, url: m.previewUrl, video: m.file.type.startsWith('video/'), altText: m.altText, source: 'new' as const, i })),
  ];

  const setAlt = (source: 'saved' | 'new', i: number, value: string) => {
    if (source === 'saved') setSaved((s) => s.map((m, j) => (j === i ? { ...m, altText: value } : m)));
    else setAdded((a) => a.map((m, j) => (j === i ? { ...m, altText: value } : m)));
  };

  const removeTile = (source: 'saved' | 'new', i: number) => {
    touch();
    if (source === 'saved') {
      setRemovedIds((r) => [...r, saved[i].id]);
      setSaved((s) => s.filter((_, j) => j !== i));
    } else {
      URL.revokeObjectURL(added[i].previewUrl);
      setAdded((a) => a.filter((_, j) => j !== i));
    }
  };

  const morning = timeLabel(`${String(QUICK_PICK_HOUR).padStart(2, '0')}:00`);
  const youtubeVisibility = youtube.privacy ? YOUTUBE_VISIBILITY[youtube.privacy] : null;

  return (
    <Dialog open onOpenChange={(open) => !open && requestClose()}>
      <DialogContent
        showClose={false}
        aria-describedby={undefined}
        className="top-0 left-0 flex h-dvh w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 p-0 md:top-1/2 md:left-1/2 md:h-[min(60rem,calc(100dvh-2rem))] md:w-[calc(100%-2rem)] md:max-w-6xl md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-xl md:border"
      >
        <form onSubmit={submit} onChange={touch} className="flex min-h-0 flex-1 flex-col">
          <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b px-4 pt-[env(safe-area-inset-top)] md:pt-0">
            <DialogTitle className="text-base">{editing ? 'Edit post' : 'New post'}</DialogTitle>
            <DialogDescription className="sr-only">Write the post, pick channels and choose when it goes out.</DialogDescription>
            <Button type="button" variant="ghost" size="icon" className="size-10 md:size-8" aria-label="Close" onClick={requestClose}>
              <XIcon />
            </Button>
          </header>

          <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] overflow-y-auto md:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] md:overflow-hidden">
            <div className="grid content-start gap-6 p-4 md:overflow-y-auto md:p-6">
              <Section title="Post to">
                {!editing && <Hint>Pick one or more channels. Posting to several cross-posts the same content.</Hint>}
                {accounts.length === 0 && <Hint>No connected accounts yet.</Hint>}
                <div className="flex flex-wrap gap-2" role="group" aria-label="Channels">
                  {accounts.map((a) => {
                    const on = selected.includes(a.id);
                    return (
                      <button
                        key={a.id}
                        type="button"
                        aria-pressed={on}
                        disabled={!!editing && !on}
                        title={a.display_name}
                        onClick={() => toggleAccount(a.id)}
                        className={cn(
                          'flex h-10 max-w-56 items-center gap-2 rounded-full border py-1 pr-3 pl-1 text-sm transition-colors hover:bg-accent disabled:hidden',
                          on ? 'border-primary bg-accent font-medium' : 'text-muted-foreground'
                        )}
                      >
                        <AccountAvatar account={a} className="size-7 [&>span:last-child]:ring-background" />
                        <span className="truncate">{a.display_name}</span>
                      </button>
                    );
                  })}
                </div>
              </Section>

              <Section title="Caption">
                <Label htmlFor="post-content" className="sr-only">
                  Caption
                </Label>
                <textarea
                  id="post-content"
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="What do you want to post?"
                  rows={7}
                  className="min-h-36 w-full rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm dark:bg-input/30"
                />
                <p
                  className={cn(
                    'text-right text-xs text-muted-foreground',
                    remaining !== null && remaining < 0 && 'font-medium text-destructive',
                    remaining !== null && remaining >= 0 && limit && remaining < limit * 0.1 && 'text-warning'
                  )}
                  aria-live="polite"
                >
                  {remaining !== null ? `${remaining} characters left` : `${content.length} characters`}
                </p>
              </Section>

              <Section title="Media">
                {tiles.length > 0 && (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                    {tiles.map((t) => (
                      <div key={t.key} className="grid gap-1.5">
                        <div className="relative aspect-square overflow-hidden rounded-md border bg-muted">
                          {t.video ? <video src={t.url} muted className="size-full object-cover" /> : <img src={t.url} alt="" className="size-full object-cover" />}
                          <Button
                            type="button"
                            size="icon"
                            variant="secondary"
                            className="absolute top-1.5 right-1.5 size-8 rounded-full shadow"
                            aria-label="Remove"
                            onClick={() => removeTile(t.source, t.i)}
                          >
                            <XIcon />
                          </Button>
                        </div>
                        <Input aria-label="Alt text" placeholder="Alt text (optional)" value={t.altText} onChange={(e) => setAlt(t.source, t.i, e.target.value)} />
                      </div>
                    ))}
                  </div>
                )}
                {tiles.length < MAX_MEDIA && (
                  <>
                    <input ref={fileInput} type="file" accept="image/*,video/*" multiple hidden onChange={(e) => {
                      addFiles(e.target.files);
                      e.target.value = '';
                    }} />
                    <Button type="button" variant="outline" className="w-fit" onClick={() => fileInput.current?.click()}>
                      <ImagePlusIcon /> Add photo or video <span className="text-muted-foreground">(up to {MAX_MEDIA})</span>
                    </Button>
                  </>
                )}
              </Section>

              {tiktokIds.length > 0 && (
                <TikTokPanel tiktok={tiktok} displayName={picked.find((a) => a.platform === 'tiktok')?.display_name ?? ''} durations={added.map((m) => m.duration)} />
              )}
              {youtubeShown && <YouTubePanel choices={youtube} onChange={setYoutube} />}
            </div>

            <aside className="grid content-start gap-6 border-t bg-muted/30 p-4 md:overflow-y-auto md:border-t-0 md:border-l md:p-6">
              <Section title="Preview">
                <PostPreview accounts={picked} content={content} media={mediaItems} when={whenLabel} youtubeTitle={youtube.title} youtubeVisibility={youtubeVisibility} />
              </Section>

              <Section title="When">
                <ToggleGroup type="single" value={mode} onValueChange={(v) => changeMode(v as Mode)} className="w-full" aria-label="When">
                  <ToggleGroupItem value="draft">Save as draft</ToggleGroupItem>
                  <ToggleGroupItem value="now">Post now</ToggleGroupItem>
                  <ToggleGroupItem value="schedule">Schedule</ToggleGroupItem>
                </ToggleGroup>

                {mode === 'schedule' && (
                  <div className="grid gap-3">
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" variant="outline" size="sm" onClick={() => pickQuick('hour')}>
                        In 1 hour
                      </Button>
                      <Button type="button" variant="outline" size="sm" onClick={() => pickQuick('tomorrow')}>
                        Tomorrow, {morning}
                      </Button>
                      <Button type="button" variant="outline" size="sm" onClick={() => pickQuick('monday')}>
                        Next Monday, {morning}
                      </Button>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="grid gap-2">
                        <Label htmlFor="schedule-date">Date</Label>
                        <Input id="schedule-date" type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} />
                      </div>
                      <div className="grid gap-2">
                        <Label htmlFor="schedule-time">Time</Label>
                        <NativeSelect id="schedule-time" value={time} onChange={(e) => setTime(e.target.value)}>
                          <option value="">Select time</option>
                          {timeOptions(extraTime).map((v) => (
                            <option key={v} value={v} disabled={date === today && v <= nowTime}>
                              {timeLabel(v)}
                            </option>
                          ))}
                        </NativeSelect>
                      </div>
                    </div>
                    {summary && (
                      <p className={cn('text-sm', summary.warning ? 'font-medium text-destructive' : 'text-muted-foreground')} aria-live="polite">
                        {summary.text}
                      </p>
                    )}
                    <div className="grid grid-cols-2 gap-3">
                      <div className="grid gap-2">
                        <Label htmlFor="repeat">Repeat</Label>
                        <NativeSelect
                          id="repeat"
                          value={repeat}
                          onChange={(e) => {
                            setRepeat(e.target.value);
                            if (!e.target.value) setRepeatUntil('');
                          }}
                        >
                          <option value="">Don't repeat</option>
                          <option value="daily">Every day</option>
                          <option value="weekly">Every week</option>
                          <option value="monthly">Every month</option>
                        </NativeSelect>
                      </div>
                      {repeat && (
                        <div className="grid gap-2">
                          <Label htmlFor="repeat-until">Until (end of day)</Label>
                          <Input id="repeat-until" type="date" min={today} value={repeatUntil} onChange={(e) => setRepeatUntil(e.target.value)} />
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </Section>
            </aside>
          </div>

          <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {problem && <p className="w-full text-sm text-destructive md:w-auto md:flex-1">{problem}</p>}
            {editing && (
              <Button type="button" variant="ghost" className="text-destructive hover:text-destructive" onClick={remove} disabled={!!busy}>
                Delete
              </Button>
            )}
            <div className="ml-auto flex gap-2">
              <Button type="button" variant="outline" onClick={requestClose} disabled={!!busy}>
                Cancel
              </Button>
              <Button type="submit" disabled={!!busy} aria-disabled={!!problem} className={cn(problem && 'opacity-60')}>
                {busy ?? (mode === 'now' ? 'Post now' : mode === 'schedule' ? 'Schedule' : 'Save draft')}
              </Button>
            </div>
          </footer>
        </form>
      </DialogContent>
    </Dialog>
  );
}
