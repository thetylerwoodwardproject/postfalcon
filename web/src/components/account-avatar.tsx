import { useState } from 'react';
import { PLATFORM_GLYPH_SVG } from '@/lib/platform-glyphs';
import { PLATFORM_META, type SocialAccount } from '@/lib/platforms';
import { cn } from '@/lib/utils';

export function PlatformGlyph({ platform, className }: { platform: string; className?: string }) {
  const svg = PLATFORM_GLYPH_SVG[platform];
  if (!svg) return <span className={className}>{PLATFORM_META[platform]?.label ?? '?'}</span>;
  // A fixed, trusted constant (Simple Icons paths), not user content.
  return <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="currentColor" dangerouslySetInnerHTML={{ __html: svg }} />;
}

function initial(name: string) {
  const first = Array.from(String(name || '').replace(/^@+/, '').trim())[0];
  return first ? first.toUpperCase() : '?';
}

// The account's picture (or its initial on the platform colour) with the platform's mark in the
// corner. A broken picture (TikTok's signed CDN links expire within days) falls back too.
export function AccountAvatar({ account, className }: { account: SocialAccount; className?: string }) {
  const meta = PLATFORM_META[account.platform] ?? { color: '#666666' };
  const [broken, setBroken] = useState(false);
  return (
    <span className={cn('relative inline-flex size-8 shrink-0', className)}>
      {account.avatar_url && !broken ? (
        <img
          src={account.avatar_url}
          alt=""
          referrerPolicy="no-referrer"
          className="size-full rounded-full object-cover"
          onError={() => setBroken(true)}
        />
      ) : (
        <span
          aria-hidden="true"
          className="flex size-full items-center justify-center rounded-full text-sm font-semibold text-white"
          style={{ background: meta.color }}
        >
          {initial(account.display_name)}
        </span>
      )}
      <span
        className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full text-[8px] font-bold text-white ring-2 ring-sidebar"
        style={{ background: meta.color }}
      >
        <PlatformGlyph platform={account.platform} className="size-2.5" />
      </span>
    </span>
  );
}
