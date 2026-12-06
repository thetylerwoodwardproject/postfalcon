import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { overflowAt, shortUrl, textRules, tokenize, type TextToken } from '@/lib/post-text';
import { Globe } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

// The preview's caption with links, #tags and @mentions styled as each platform shows them
// (lib/post-text.ts has the rules), and the link card a platform builds from the first URL.

export type LinkPreviewData = {
  url: string;
  domain: string;
  siteName: string | null;
  title: string | null;
  description: string | null;
  image: string | null;
  largeImage: boolean;
};

function Over({ over, children }: { over: boolean; children: ReactNode }) {
  return over ? <mark className="rounded-sm bg-destructive/20 text-foreground">{children}</mark> : <>{children}</>;
}

/** Post text as the platform renders it, with whatever runs past its limit highlighted. */
export function RichCaption({ platform, content, limit }: { platform: string; content: string; limit?: number }) {
  const rules = textRules(platform);
  const cut = overflowAt(platform, content, limit);
  const colors = { '--link': rules.color[0], '--link-dark': rules.color[1] } as CSSProperties;
  let tagsShown = 0;

  const styled = (token: TextToken, key: number) => {
    const over = cut !== null && token.start >= cut;
    if (token.kind === 'text') {
      if (cut === null || token.end <= cut || token.start >= cut) return <Over key={key} over={over}>{token.text}</Over>;
      return (
        <span key={key}>
          {token.text.slice(0, cut - token.start)}
          <Over over>{token.text.slice(cut - token.start)}</Over>
        </span>
      );
    }
    const linked =
      (token.kind === 'url' && rules.links) ||
      (token.kind === 'tag' && (rules.tags === true || (rules.tags === 'first' && tagsShown++ === 0))) ||
      (token.kind === 'mention' && rules.mentions);
    if (!linked) return <Over key={key} over={over}>{token.text}</Over>;
    const label = token.kind === 'url' && rules.shortenUrls ? shortUrl(token.text) : token.text;
    return (
      <Over key={key} over={over}>
        <span className="text-[var(--link)] dark:text-[var(--link-dark)]" title={token.kind === 'url' ? token.text : undefined} data-token={token.kind}>
          {label}
        </span>
      </Over>
    );
  };

  return <span style={colors}>{tokenize(content).map(styled)}</span>;
}

function useDebounced<T>(value: T, ms: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return debounced;
}

/** The card for a URL, looked up once typing settles. null while there's nothing to show. */
export function useLinkPreview(url: string | null) {
  const settled = useDebounced(url, 700);
  const query = useQuery({
    queryKey: ['link-preview', settled],
    queryFn: () => api<{ preview: LinkPreviewData | null }>(`/api/app/link-preview?url=${encodeURIComponent(settled!)}`),
    enabled: Boolean(settled),
    staleTime: Infinity,
    retry: false,
  });
  return { preview: settled && settled === url ? (query.data?.preview ?? null) : null, loading: Boolean(url) && (settled !== url || query.isPending) };
}

function CardImage({ src, className }: { src: string; className?: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return <img src={src} alt="" referrerPolicy="no-referrer" className={cn('w-full bg-muted object-cover', className)} onError={() => setBroken(true)} />;
}

export function LinkCardSkeleton() {
  return (
    <div className="grid gap-2 rounded-lg border p-3" aria-label="Loading link preview">
      <Skeleton className="aspect-[1.91/1] w-full" />
      <Skeleton className="h-3 w-1/3" />
      <Skeleton className="h-4 w-4/5" />
    </div>
  );
}

/** The first link's card, drawn roughly the way the platform draws it. */
export function LinkCard({ platform, preview }: { platform: string; preview: LinkPreviewData }) {
  const style = textRules(platform).card;
  const title = preview.title ?? preview.domain;
  const big = Boolean(preview.image) && preview.largeImage;

  if (style === 'telegram') {
    const [light, dark] = textRules(platform).color;
    return (
      <div
        className="grid gap-1 rounded-md border-l-[3px] border-[var(--link)] bg-muted/50 py-1.5 pr-2 pl-2.5 text-sm dark:border-[var(--link-dark)]"
        style={{ '--link': light, '--link-dark': dark } as CSSProperties}
        data-testid="link-card"
      >
        <span className="font-semibold text-[var(--link)] dark:text-[var(--link-dark)]">
          {preview.siteName ?? preview.domain}
        </span>
        <span className="font-semibold">{title}</span>
        {preview.description && <span className="line-clamp-3 text-muted-foreground">{preview.description}</span>}
        {preview.image && <CardImage src={preview.image} className="mt-1 max-h-56 rounded-md" />}
      </div>
    );
  }

  if (style === 'facebook') {
    return (
      <div className="-mx-4 overflow-hidden border-y" data-testid="link-card">
        {preview.image && <CardImage src={preview.image} className="aspect-[1.91/1]" />}
        <div className="grid gap-0.5 bg-muted/60 px-4 py-2.5">
          <span className="text-xs text-muted-foreground uppercase">{preview.domain}</span>
          <span className="line-clamp-2 font-semibold">{title}</span>
          {preview.description && <span className="line-clamp-1 text-sm text-muted-foreground">{preview.description}</span>}
        </div>
      </div>
    );
  }

  if (style === 'x') {
    return (
      <div className="overflow-hidden rounded-2xl border" data-testid="link-card">
        {preview.image ? (
          <div className="relative">
            <CardImage src={preview.image} className="aspect-[1.91/1]" />
            <span className="absolute bottom-2 left-2 max-w-[80%] truncate rounded bg-black/70 px-1.5 py-0.5 text-xs text-white">{title}</span>
          </div>
        ) : (
          <div className="p-3 font-semibold">{title}</div>
        )}
        <span className="block px-3 py-1.5 text-xs text-muted-foreground">From {preview.domain}</span>
      </div>
    );
  }

  if (style === 'bluesky') {
    return (
      <div className="overflow-hidden rounded-xl border" data-testid="link-card">
        {preview.image && <CardImage src={preview.image} className="aspect-[1.91/1]" />}
        <div className="grid gap-1 px-3 pt-2.5 pb-2 text-sm">
          <span className="line-clamp-2 font-semibold">{title}</span>
          {preview.description && <span className="line-clamp-2 text-muted-foreground">{preview.description}</span>}
          <span className="mt-1 flex min-w-0 items-center gap-1 border-t pt-2 text-xs text-muted-foreground">
            <Globe className="size-3 shrink-0" aria-hidden />
            <span className="truncate">{preview.domain}</span>
          </span>
        </div>
      </div>
    );
  }

  if (style === 'threads') {
    return (
      <div className="overflow-hidden rounded-xl border" data-testid="link-card">
        {preview.image && <CardImage src={preview.image} className="aspect-[1.91/1]" />}
        <div className="grid gap-0.5 px-3 py-2">
          <span className="text-xs text-muted-foreground">{preview.domain}</span>
          <span className="line-clamp-2 text-sm font-semibold">{title}</span>
        </div>
      </div>
    );
  }

  // Mastodon: a large image on top for a summary_large_image page, a thumbnail beside the text
  // otherwise.
  return (
    <div className={cn('overflow-hidden rounded-lg border', !big && 'flex')} data-testid="link-card">
      {preview.image && (big ? <CardImage src={preview.image} className="aspect-[1.91/1]" /> : <CardImage src={preview.image} className="aspect-square w-24 shrink-0 self-stretch" />)}
      <div className="grid min-w-0 content-center gap-0.5 p-3 text-sm">
        <span className="truncate text-xs text-muted-foreground">{preview.siteName ?? preview.domain}</span>
        <span className="line-clamp-2 font-semibold">{title}</span>
        {preview.description && <span className="line-clamp-2 text-muted-foreground">{preview.description}</span>}
      </div>
    </div>
  );
}
