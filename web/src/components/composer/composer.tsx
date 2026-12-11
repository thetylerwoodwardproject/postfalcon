import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { blueskyPublishProblem } from './bluesky';
import { usePostingSlots, nextFreeByAccount } from '@/lib/slots';
import { toast } from 'sonner';
import { XIcon } from 'lucide-react';
import { api, apiUpload, errorMessage } from '@/lib/api';
import { PLATFORM_CHAR_LIMITS, platformName, refreshDashboard, type Post, type PostMedia } from '@/lib/posts';
import { postLength } from '@/lib/post-text';
import type { SocialAccount } from '@/lib/platforms';
import type { LibraryMedia } from '@/lib/media-library';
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
import { AiAssist } from '@/components/composer/ai-assist';
import {
  MAX_MEDIA,
  MediaEditor,
  fileProgress,
  isVideo,
  itemUrl,
  libraryItem,
  linkLooksLikeVideo,
  newItemsInUploadOrder,
  orderToSave,
  savedItem,
  type FileItem,
  type LibraryItem,
  type LinkItem,
  type MediaItem,
  type NewItem,
  type UploadProgress,
} from '@/components/composer/media';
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
import {
  LemmyPanel,
  NO_LEMMY_CHOICES,
  lemmyChoicesFromSaved,
  lemmyPayload,
  lemmyPublishProblem,
  type LemmyChoices,
} from '@/components/composer/lemmy';

// The post composer (views/dashboard.ejs's dialog + public/dashboard.js). A new post can go to
// several channels at once (cross-posting); editing is locked to the post's one channel. "When"
// is a draft, post now (the scheduler's next run, within a minute) or a scheduled time with an
// optional repeat. Unsaved work is never thrown away without asking.

type Mode = 'draft' | 'now' | 'schedule' | 'queue';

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
  prefillContent,
  feedItemId,
  onClose,
  onSaved,
  onDuplicate,
}: {
  accounts: SocialAccount[];
  editing: Post | null;
  prefillDate: Date | null;
  defaultAccountId: number | null;
  // A new post that starts with this text (the Feeds page's Share), and the feed article it shares.
  prefillContent?: string;
  feedItemId?: number;
  onClose: () => void;
  onSaved: (result: ComposerResult) => void;
  // Copies the saved post into a new draft and reopens the composer on it (the caller does both).
  onDuplicate?: (post: Post) => Promise<void>;
}) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const startAt = editing?.scheduled_for ? new Date(editing.scheduled_for) : prefillDate;

  const [selected, setSelected] = useState<number[]>(() =>
    editing ? [editing.social_account_id] : defaultAccountId && accounts.some((a) => a.id === defaultAccountId) ? [defaultAccountId] : accounts[0] ? [accounts[0].id] : []
  );
  const [content, setContent] = useState(editing?.content ?? prefillContent ?? '');
  const [items, setItems] = useState<MediaItem[]>(() => (editing?.media ?? []).map((m) => savedItem(m)));
  // Removed items wait here for Save like every other change, so the newest can be undone.
  const [trash, setTrash] = useState<{ item: MediaItem; index: number }[]>([]);
  const [progress, setProgress] = useState<UploadProgress>({});
  const [mode, setMode] = useState<Mode>(startAt ? 'schedule' : 'draft');
  const [date, setDate] = useState(startAt ? toDateValue(startAt) : '');
  const [time, setTime] = useState(startAt ? toTimeValue(startAt) : '');
  const [extraTime] = useState(startAt ? toTimeValue(startAt) : null);
  const [repeat, setRepeat] = useState<string>(editing?.repeat_interval ?? '');
  const [repeatUntil, setRepeatUntil] = useState(editing?.repeat_until ? toDateValue(new Date(editing.repeat_until)) : '');
  const [youtube, setYoutube] = useState<YouTubeChoices>(NO_YOUTUBE_CHOICES);
  const youtubeSaved = useRef(editing?.platform_options?.youtube ?? null);
  const [lemmy, setLemmy] = useState<LemmyChoices>(NO_LEMMY_CHOICES);
  const lemmySaved = useRef(editing?.platform_options?.lemmy ?? null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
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

  const lemmyShown = picked.some((a) => a.platform === 'lemmy');
  useEffect(() => {
    if (lemmyShown && lemmySaved.current) {
      setLemmy(lemmyChoicesFromSaved(lemmySaved.current));
      lemmySaved.current = null;
    }
  }, [lemmyShown]);

  // Object URLs for picked files live until the composer closes, since a removal can be undone.
  const objectUrls = useRef<string[]>([]);
  useEffect(() => () => objectUrls.current.forEach((url) => URL.revokeObjectURL(url)), []);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const mediaItems: PreviewMedia[] = useMemo(() => items.map((m) => ({ url: itemUrl(m), video: isVideo(m) })), [items]);
  const hasVideo = mediaItems.some((m) => m.video);
  const publishing = mode !== 'draft';
  // "Add to queue": each channel takes its next free posting-schedule slot (server picks it).
  const queueing = mode === 'queue' && !editing;
  const slotWindow = useMemo(() => {
    const from = new Date();
    from.setSeconds(0, 0);
    return { from, to: new Date(from.getTime() + 62 * 86_400_000) };
  }, []);
  const slotsQuery = usePostingSlots(slotWindow.from, slotWindow.to, null, queueing);
  const nextSlots = nextFreeByAccount(slotsQuery.data?.slots ?? []);
  const durations = items.filter((m): m is FileItem => m.kind === 'file').map((m) => m.duration);
  const tiktokState = { accountCount: tiktok.accountCount, creator: tiktok.creator, choices: tiktok.choices, durations, hasVideo };
  const problem =
    tiktokPublishProblem(tiktokState, publishing) ||
    youtubePublishProblem(youtube, { shown: youtubeShown, publishing, hasVideo }) ||
    lemmyPublishProblem(lemmy, { shown: lemmyShown, publishing, content }) ||
    blueskyPublishProblem(
      items.map((m) => ({ video: isVideo(m), bytes: m.kind === 'file' ? m.file.size : m.kind === 'library' ? m.media.size_bytes : null, seconds: m.kind === 'file' ? m.duration : null })),
      picked.some((a) => a.platform === 'bluesky')
    );

  const scheduledLocal = mode === 'schedule' && date && time ? `${date}T${time}` : '';
  const summary = mode === 'schedule' ? scheduleSummary(date, time) : null;
  const today = toDateValue(new Date());
  const nowTime = toTimeValue(new Date());
  const queuedAt = queueing && picked[0] ? nextSlots.get(picked[0].id) : undefined;
  const whenLabel = queuedAt || scheduledLocal
    ? new Date(queuedAt ?? scheduledLocal).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    : 'Draft';

  // The counter follows the channel with the least room, counted the way that platform counts
  // (Mastodon takes any URL as 23 characters, Bluesky counts graphemes; lib/post-text.ts).
  const tightest = picked
    .filter((a) => PLATFORM_CHAR_LIMITS[a.platform])
    .map((a) => ({ platform: a.platform, limit: PLATFORM_CHAR_LIMITS[a.platform], remaining: PLATFORM_CHAR_LIMITS[a.platform] - postLength(a.platform, content) }))
    .sort((a, b) => a.remaining - b.remaining)[0];
  const limit = tightest?.limit;
  const remaining = tightest ? tightest.remaining : null;
  const limitPlatforms = new Set(picked.filter((a) => PLATFORM_CHAR_LIMITS[a.platform]).map((a) => a.platform));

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
    const room = MAX_MEDIA - items.length;
    if (files.length > room) toast.warning(`You can attach up to ${MAX_MEDIA} files per post.`);
    const picked: FileItem[] = Array.from(files)
      .slice(0, Math.max(0, room))
      .map((file) => ({ key: crypto.randomUUID(), kind: 'file', file, previewUrl: URL.createObjectURL(file), altText: '', duration: null }));
    if (!picked.length) return;
    objectUrls.current.push(...picked.map((m) => m.previewUrl));
    touch();
    setItems((list) => [...list, ...picked]);
    // Feeds the TikTok panel's maximum-duration check once the metadata loads.
    for (const item of picked) {
      if (!item.file.type.startsWith('video/')) continue;
      readVideoDuration(item.file).then((duration) => setItems((list) => list.map((m) => (m.key === item.key ? { ...m, duration } : m))));
    }
  };

  const addLink = (url: string) => {
    if (items.length >= MAX_MEDIA) return;
    touch();
    setItems((list) => [...list, { key: crypto.randomUUID(), kind: 'link', url, altText: '', video: linkLooksLikeVideo(url) }]);
  };

  const addLibrary = (picked: LibraryMedia[]) => {
    const room = MAX_MEDIA - items.length;
    if (picked.length > room) toast.warning(`You can attach up to ${MAX_MEDIA} files per post.`);
    if (room <= 0) return;
    touch();
    setItems((list) => [...list, ...picked.slice(0, room).map(libraryItem)]);
  };

  const changeItems = (next: MediaItem[]) => {
    touch();
    setItems(next);
  };

  const removeItem = (key: string) => {
    const index = items.findIndex((m) => m.key === key);
    if (index < 0) return;
    touch();
    setTrash((t) => [...t, { item: items[index], index }]);
    setItems((list) => list.filter((m) => m.key !== key));
  };

  const undoRemove = () => {
    const last = trash.at(-1);
    if (!last || items.length >= MAX_MEDIA) return;
    setTrash((t) => t.slice(0, -1));
    setItems((list) => [...list.slice(0, last.index), last.item, ...list.slice(last.index)]);
  };

  // Sends a request's new files and links, showing each file's share of the upload on its tile and
  // the links as fetching once the files are through. Returns the new items in the server's order.
  const uploadNew = async <T,>(path: string, body: FormData) => {
    const fresh = newItemsInUploadOrder(items);
    const files = fresh.filter((m): m is FileItem => m.kind === 'file');
    files.forEach((m) => body.append('media', m.file));
    const links = fresh.filter((m): m is LinkItem => m.kind === 'link');
    if (links.length) body.set('media_urls', JSON.stringify(links.map((m) => m.url)));
    const fromLibrary = fresh.filter((m): m is LibraryItem => m.kind === 'library');
    if (fromLibrary.length) body.set('library_media_ids', JSON.stringify(fromLibrary.map((m) => m.media.id)));
    body.set('alt_texts', JSON.stringify(fresh.map((m) => m.altText.trim())));
    const sizes = files.map((m) => m.file.size);
    const show = (fraction: number) => {
      const parts = fileProgress(sizes, fraction);
      const next: UploadProgress = {};
      files.forEach((m, i) => (next[m.key] = parts[i]));
      [...links, ...fromLibrary].forEach((m) => (next[m.key] = fraction >= 1 ? 'fetch' : 0));
      setProgress(next);
    };
    show(0);
    try {
      const result = await apiUpload<T>(path, body, (pct) => {
        setBusy(files.length ? `Uploading… ${pct}%` : 'Fetching media…');
        show(pct / 100);
      });
      return { result, fresh };
    } finally {
      setProgress({});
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

  const duplicate = async () => {
    if (!editing || !onDuplicate) return;
    if (dirty && !(await confirm('Duplicate the saved version of this post? Your unsaved changes won’t be copied.', { confirmText: 'Duplicate', title: 'Duplicate post' }))) return;
    try {
      setBusy('Duplicating…');
      await onDuplicate(editing);
    } finally {
      setBusy(null);
    }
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

  // Puts a post's media in the order of the list. `ids` maps item keys to the post's media ids.
  const saveOrder = async (postId: number | string, list: MediaItem[], ids: Map<string, number | string>, server: PostMedia[]) => {
    const order = orderToSave(list, ids, server);
    if (!order) return server;
    const post = await api<Post>(`/api/v1/posts/${postId}/media/order`, { method: 'PUT', json: { media_ids: order } });
    return post.media ?? [];
  };

  // The edit dialog's media changes go first: removals, alt text, uploads, then the order, so a
  // "post now" never goes out with half its media. State follows each step that succeeds, so
  // retrying after a failure doesn't repeat what already went through.
  const saveMedia = async (postId: number) => {
    const removedIds = trash.flatMap((t) => (t.item.kind === 'saved' ? [t.item.media.id] : []));
    for (const id of removedIds) {
      await api(`/api/v1/posts/${postId}/media/${id}`, { method: 'DELETE' });
      setTrash((t) => t.filter((x) => x.item.kind !== 'saved' || x.item.media.id !== id));
    }
    let list = items;
    for (const m of items) {
      if (m.kind !== 'saved') continue;
      const altText = m.altText.trim();
      if (altText === (m.media.alt_text ?? '')) continue;
      const updated = await api<PostMedia>(`/api/v1/posts/${postId}/media/${m.media.id}`, { method: 'PATCH', json: { alt_text: altText || null } });
      list = list.map((x) => (x.key === m.key ? savedItem({ ...m.media, alt_text: updated.alt_text }, m.altText) : x));
      setItems(list);
    }
    // What the server holds now, as far as this dialog knows. If that's stale (a retry after a
    // failed save), orderToSave sees the mismatch and sends the order anyway, which is harmless.
    const gone = new Set(removedIds.map(String));
    let server = (editing?.media ?? []).filter((m) => !gone.has(String(m.id)));
    if (list.some((m) => m.kind !== 'saved')) {
      const known = new Set(server.map((m) => String(m.id)));
      const { result: post, fresh } = await uploadNew<Post>(`/api/v1/posts/${postId}/media`, new FormData());
      server = post.media ?? [];
      const created = server.filter((m) => !known.has(String(m.id)));
      const byKey = new Map<string, PostMedia>(fresh.map((m, i) => [m.key, created[i]]));
      list = list.map((m) => (m.kind === 'saved' ? m : savedItem(byKey.get(m.key)!, m.altText)));
      setItems(list);
      setBusy('Saving…');
    }
    const ids = new Map(list.flatMap((m) => (m.kind === 'saved' ? [[m.key, m.media.id] as const] : [])));
    await saveOrder(postId, list, ids, server);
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
    if (mode === 'queue' && !editing) {
      const missing = picked.filter((a) => !nextSlots.has(a.id));
      if (slotsQuery.isSuccess && missing.length) {
        return void toast.error(`${missing.map((a) => a.display_name).join(', ')} ${missing.length === 1 ? 'has' : 'have'} no free slot. Set a posting schedule on Accounts.`);
      }
    }
    if (problem) return void toast.error(problem);
    const tiktokOptions = tiktokPayload(tiktokState);
    const youtubeOptions = youtubePayload(youtube, youtubeShown);
    const lemmyOptions = lemmyPayload(lemmy, lemmyShown);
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
            ...(lemmyOptions ? { lemmy_options: lemmyOptions } : {}),
          },
        });
        posts = [updated];
      } else {
        const body = new FormData();
        if (selected.length > 1) selected.forEach((id) => body.append('social_account_ids', String(id)));
        else body.set('social_account_id', String(selected[0]));
        body.set('content', content);
        if (postNow) body.set('publish_now', 'true');
        else if (queueing) body.set('queue', 'true');
        else if (scheduledLocal) body.set('scheduled_for', new Date(scheduledLocal).toISOString());
        if (repeatInterval) {
          body.set('repeat_interval', repeatInterval);
          if (repeatUntilLocal) body.set('repeat_until', new Date(repeatUntilLocal).toISOString());
        }
        if (tiktokOptions) body.set('tiktok_options', JSON.stringify(tiktokOptions));
        if (youtubeOptions) body.set('youtube_options', JSON.stringify(youtubeOptions));
        if (lemmyOptions) body.set('lemmy_options', JSON.stringify(lemmyOptions));
        if (feedItemId) body.set('feed_item_id', String(feedItemId));
        let created: Post | { posts: Post[] };
        let fresh: NewItem[] = [];
        if (items.length) ({ result: created, fresh } = await uploadNew<Post | { posts: Post[] }>('/api/v1/posts', body));
        else created = await api<Post | { posts: Post[] }>('/api/v1/posts', { method: 'POST', body });
        posts = 'posts' in created ? created.posts : [created];
        // The server stores files before links; put each channel's copy in the order picked.
        if (fresh.length > 1) {
          setBusy('Saving…');
          posts = await Promise.all(
            posts.map(async (post) => {
              const server = post.media ?? [];
              const ids = new Map(fresh.map((m, i) => [m.key, server[i]?.id]).filter((e): e is [string, number] => e[1] !== undefined));
              return { ...post, media: await saveOrder(post.id, items, ids, server) };
            })
          );
        }
      }
      refreshDashboard(qc);
      onSaved({ posts, postNow, tiktokScheduled });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const morning = timeLabel(`${String(QUICK_PICK_HOUR).padStart(2, '0')}:00`);
  const youtubeVisibility = youtube.privacy ? YOUTUBE_VISIBILITY[youtube.privacy] : null;

  return (
    <Dialog open onOpenChange={(open) => !open && requestClose()}>
      <DialogContent
        showClose={false}
        aria-describedby={undefined}
        onEscapeKeyDown={(e) => {
          if (e.target instanceof HTMLElement && e.target.closest('[data-local-escape]')) e.preventDefault();
        }}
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
                  {remaining === null
                    ? `${content.length} characters`
                    : `${remaining < 0 ? `${-remaining} characters over` : `${remaining} characters left`}${limitPlatforms.size > 1 ? ` on ${platformName(tightest!.platform)}` : ''}`}
                </p>
                <AiAssist content={content} setContent={setContent} accountIds={picked.map((a) => a.id)} limit={limit} disabled={!!busy} />
              </Section>

              <Section title="Media">
                <MediaEditor
                  items={items}
                  progress={progress}
                  disabled={!!busy}
                  onChange={changeItems}
                  onAddFiles={addFiles}
                  onAddLink={addLink}
                  onAddLibrary={addLibrary}
                  onRemove={removeItem}
                  removed={trash.at(-1)?.item ?? null}
                  removedCount={trash.length}
                  onUndo={undoRemove}
                />
              </Section>

              {tiktokIds.length > 0 && (
                <TikTokPanel tiktok={tiktok} displayName={picked.find((a) => a.platform === 'tiktok')?.display_name ?? ''} durations={durations} />
              )}
              {youtubeShown && <YouTubePanel choices={youtube} onChange={setYoutube} />}
              {lemmyShown && <LemmyPanel choices={lemmy} onChange={setLemmy} />}
            </div>

            <aside className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-6 border-t bg-muted/30 p-4 md:overflow-x-hidden md:overflow-y-auto md:border-t-0 md:border-l md:p-6">
              <Section title="Preview">
                <PostPreview accounts={picked} content={content} media={mediaItems} when={whenLabel} youtubeTitle={youtube.title} youtubeVisibility={youtubeVisibility} />
              </Section>

              <Section title="When">
                <ToggleGroup type="single" value={mode} onValueChange={(v) => changeMode(v as Mode)} className="w-full" aria-label="When">
                  <ToggleGroupItem value="draft" className="min-w-0 px-2">Save as draft</ToggleGroupItem>
                  <ToggleGroupItem value="now" className="min-w-0 px-2">Post now</ToggleGroupItem>
                  <ToggleGroupItem value="schedule" className="min-w-0 px-2">Schedule</ToggleGroupItem>
                  {!editing && <ToggleGroupItem value="queue" className="min-w-0 px-2">Add to queue</ToggleGroupItem>}
                </ToggleGroup>

                {queueing && (
                  <div className="grid gap-1.5 text-sm" aria-live="polite">
                    {picked.length === 0 && <p className="text-muted-foreground">Pick a channel to see its next slot.</p>}
                    {picked.map((a) => {
                      const at = nextSlots.get(a.id);
                      return (
                        <p key={a.id} className={at || slotsQuery.isPending ? 'text-muted-foreground' : 'font-medium text-destructive'}>
                          <span className="text-foreground">{a.display_name}</span>:{' '}
                          {slotsQuery.isPending
                            ? 'finding the next slot…'
                            : at
                              ? new Date(at).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
                              : 'no free slot. Set a posting schedule on Accounts.'}
                        </p>
                      );
                    })}
                    <p className="text-xs text-muted-foreground">Each post takes its channel's next free slot from its posting schedule.</p>
                  </div>
                )}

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
            {editing && onDuplicate && (
              <Button type="button" variant="ghost" onClick={duplicate} disabled={!!busy}>
                Duplicate
              </Button>
            )}
            <div className="ml-auto flex gap-2">
              <Button type="button" variant="outline" onClick={requestClose} disabled={!!busy}>
                Cancel
              </Button>
              <Button type="submit" disabled={!!busy} aria-disabled={!!problem} className={cn(problem && 'opacity-60')}>
                {busy ?? (mode === 'now' ? 'Post now' : mode === 'schedule' ? 'Schedule' : mode === 'queue' ? 'Add to queue' : 'Save draft')}
              </Button>
            </div>
          </footer>
        </form>
      </DialogContent>
    </Dialog>
  );
}
