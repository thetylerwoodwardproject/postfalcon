import { useState, type ReactNode } from 'react';
import { AccountAvatar, PlatformBadge } from '@/components/account-avatar';
import { PLATFORM_CHAR_LIMITS, platformName } from '@/lib/posts';
import { firstUrl, postLength, textRules } from '@/lib/post-text';
import { LinkCard, LinkCardSkeleton, RichCaption, useLinkPreview } from '@/components/composer/rich-text';
import type { SocialAccount } from '@/lib/platforms';
import { cn } from '@/lib/utils';

// The composer's live preview: one tab per picked channel, each laid out roughly the way that
// platform shows a post. A 16:9 player for YouTube, a 9:16 frame for TikTok, media first for
// Instagram and Pinterest (image only), and a feed post for everything else. Text past the
// platform's character limit is highlighted, and a platform that needs media it doesn't have
// yet says so. React keeps each <video> by its URL, so typing doesn't reload or reset playback.

export type PreviewMedia = { url: string; video: boolean };

// Instagram shows a photo in its own shape within 4:5 to 1.91:1; one outside that is centred on a
// blurred copy of itself when it publishes (lib/imageFit.js), which the backdrop here shows.
const IG_MIN_RATIO = 4 / 5;
const IG_MAX_RATIO = 1.91;
const MEDIA_MAX_HEIGHT = 460;

function Placeholder({ children }: { children: ReactNode }) {
  return <div className="flex size-full min-h-32 items-center justify-center p-4 text-center text-sm text-muted-foreground">{children}</div>;
}

function MediaEl({ item, controls = true, onRatio }: { item: PreviewMedia; controls?: boolean; onRatio?: (r: number) => void }) {
  const [broken, setBroken] = useState(false);
  if (item.video && broken) return <Placeholder>This browser can't preview this video format, but it will still upload.</Placeholder>;
  return item.video ? (
    <video
      src={item.url}
      muted
      playsInline
      preload="metadata"
      controls={controls}
      className="size-full object-cover"
      onError={() => setBroken(true)}
      onLoadedMetadata={(e) => onRatio?.(e.currentTarget.videoWidth / e.currentTarget.videoHeight)}
    />
  ) : (
    <img src={item.url} alt="" className="size-full object-cover" onLoad={(e) => onRatio?.(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)} />
  );
}


function Head({ account, meta }: { account: SocialAccount; meta?: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <AccountAvatar account={account} className="[&>span:last-child]:ring-card" />
      <div className="grid min-w-0">
        <span className="truncate text-sm font-semibold">{account.display_name}</span>
        {meta && <span className="truncate text-xs text-muted-foreground">{meta}</span>}
      </div>
    </div>
  );
}

function MediaFirst({ account, content, media, limit, needs }: { account: SocialAccount; content: string; media: PreviewMedia[]; limit?: number; needs: 'image' | 'media' }) {
  const first = media.find((m) => (needs === 'image' ? !m.video : true));
  const [ratio, setRatio] = useState<number | null>(null);
  const shown = ratio && account.platform === 'instagram' && first && !first.video ? Math.min(IG_MAX_RATIO, Math.max(IG_MIN_RATIO, ratio)) : ratio;
  return (
    <div className="grid gap-3">
      <Head account={account} />
      <div
        className="relative mx-auto aspect-square w-full overflow-hidden rounded-md bg-muted"
        style={shown ? { aspectRatio: String(shown), maxWidth: `${Math.round(MEDIA_MAX_HEIGHT * shown)}px` } : undefined}
      >
        {first && account.platform === 'instagram' && !first.video && (
          <img src={first.url} alt="" aria-hidden="true" className="absolute inset-0 size-full scale-110 object-cover blur-xl" />
        )}
        {first ? (
          <div className="relative size-full [&>img]:object-contain">
            <MediaEl key={first.url} item={first} onRatio={setRatio} />
          </div>
        ) : (
          <Placeholder>
            {platformName(account.platform)} needs {needs === 'image' ? 'an image' : 'a photo or video'}
          </Placeholder>
        )}
      </div>
      {content && (
        <p className="text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">
          <strong>{account.display_name}</strong> <RichCaption platform={account.platform} content={content} limit={limit} />
        </p>
      )}
    </div>
  );
}

function Feed({ account, content, media, limit, when }: { account: SocialAccount; content: string; media: PreviewMedia[]; limit?: number; when: string }) {
  const shown = media.slice(0, 4);
  const extra = media.length - shown.length;
  // Platforms unfurl the first link only on a post without media.
  const cardUrl = textRules(account.platform).card && media.length === 0 ? firstUrl(content) : null;
  const card = useLinkPreview(cardUrl);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <Head account={account} meta={`${when} · ${platformName(account.platform)}`} />
      <p className={cn('text-sm [overflow-wrap:anywhere] whitespace-pre-wrap', !content && 'text-muted-foreground')}>
        {content ? <RichCaption platform={account.platform} content={content} limit={limit} /> : 'Your caption will appear here.'}
      </p>
      {cardUrl && (card.preview ? <LinkCard platform={account.platform} preview={card.preview} /> : card.loading && <LinkCardSkeleton />)}
      {shown.length > 0 && (
        <div className={cn('grid gap-1 overflow-hidden rounded-md', shown.length > 1 && 'grid-cols-2')}>
          {shown.map((m, i) => (
            <div key={m.url} className={cn('relative bg-muted', shown.length === 1 ? 'aspect-video' : 'aspect-square', shown.length === 3 && i === 0 && 'row-span-2 aspect-auto')}>
              <MediaEl item={m} />
              {i === shown.length - 1 && extra > 0 && (
                <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-xl font-semibold text-white">+{extra}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function YouTube({ account, content, media, title, visibility }: { account: SocialAccount; content: string; media: PreviewMedia[]; title: string; visibility: string | null }) {
  const video = media.find((m) => m.video);
  return (
    <div className="grid gap-3">
      <div className="aspect-video overflow-hidden rounded-md bg-black text-white">
        {video ? <MediaEl key={video.url} item={video} /> : <Placeholder>YouTube needs a video</Placeholder>}
      </div>
      <p className={cn('font-semibold [overflow-wrap:anywhere]', !title && 'text-muted-foreground')}>{title || 'Add a title in YouTube settings'}</p>
      <div className="flex items-center gap-2">
        <Head account={account} />
        {visibility && <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{visibility}</span>}
      </div>
      {content && (
        <p className="line-clamp-3 text-sm [overflow-wrap:anywhere] whitespace-pre-wrap text-muted-foreground">
          <RichCaption platform={account.platform} content={content} />
        </p>
      )}
    </div>
  );
}

function TikTok({ account, content, media, limit }: { account: SocialAccount; content: string; media: PreviewMedia[]; limit?: number }) {
  const video = media.find((m) => m.video);
  return (
    <div className="relative mx-auto aspect-[9/16] w-full max-w-64 overflow-hidden rounded-xl bg-black text-white">
      {video ? <MediaEl key={video.url} item={video} controls={false} /> : <Placeholder>TikTok needs a video</Placeholder>}
      <div className="absolute inset-x-0 bottom-0 grid gap-1 bg-gradient-to-t from-black/80 to-transparent p-3 text-sm">
        <span className="font-semibold">{account.display_name}</span>
        {content && (
          <p className="line-clamp-4 [overflow-wrap:anywhere] whitespace-pre-wrap">
            <RichCaption platform={account.platform} content={content} limit={limit} />
          </p>
        )}
      </div>
    </div>
  );
}

export function PostPreview({
  accounts,
  content,
  media,
  when,
  youtubeTitle,
  youtubeVisibility,
}: {
  accounts: SocialAccount[];
  content: string;
  media: PreviewMedia[];
  when: string;
  youtubeTitle: string;
  youtubeVisibility: string | null;
}) {
  const [tab, setTab] = useState<number | null>(null);
  if (accounts.length === 0) {
    return (
      <div className="rounded-lg border bg-card">
        <Placeholder>Pick a channel to see a preview</Placeholder>
      </div>
    );
  }
  const account = accounts.find((a) => a.id === tab) ?? accounts[0];
  const text = content.trim();
  const limit = PLATFORM_CHAR_LIMITS[account.platform];
  const over = limit ? postLength(account.platform, text) - limit : 0;

  let body: ReactNode;
  if (account.platform === 'youtube') body = <YouTube account={account} content={text} media={media} title={youtubeTitle.trim()} visibility={youtubeVisibility} />;
  else if (account.platform === 'tiktok') body = <TikTok account={account} content={text} media={media} limit={limit} />;
  else if (account.platform === 'instagram' || account.platform === 'pinterest' || account.platform === 'pixelfed') {
    body = <MediaFirst key={account.id} account={account} content={text} media={media} limit={limit} needs={account.platform === 'instagram' ? 'media' : 'image'} />;
  } else body = <Feed account={account} content={text} media={media} limit={limit} when={when} />;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      {accounts.length > 1 && (
        <div className="flex gap-1 overflow-x-auto pb-1" role="tablist" aria-label="Preview for">
          {accounts.map((a) => (
            <button
              key={a.id}
              type="button"
              role="tab"
              aria-selected={a.id === account.id}
              title={a.display_name}
              onClick={() => setTab(a.id)}
              className={cn(
                'flex h-9 max-w-40 shrink-0 items-center gap-1.5 rounded-md border px-2 text-sm transition-colors hover:bg-accent sm:h-8',
                a.id === account.id ? 'border-primary bg-accent font-medium' : 'text-muted-foreground'
              )}
            >
              <PlatformBadge platform={a.platform} size="size-5" glyph="size-3" />
              <span className="truncate">{a.display_name}</span>
            </button>
          ))}
        </div>
      )}
      <div className="min-w-0 overflow-hidden rounded-lg border bg-card p-4">{body}</div>
      {over > 0 && (
        <p className="text-sm font-medium text-destructive">
          {over} character{over === 1 ? '' : 's'} over {platformName(account.platform)}'s {limit} limit.
        </p>
      )}
    </div>
  );
}
