import type { IconDefinition } from '@fortawesome/free-brands-svg-icons';
import {
  faBluesky,
  faFacebook,
  faGoogle,
  faInstagram,
  faLinkedin,
  faMastodon,
  faPinterest,
  faReddit,
  faTelegram,
  faThreads,
  faTiktok,
  faXTwitter,
  faYoutube,
} from '@fortawesome/free-brands-svg-icons';
import { GlobeIcon } from 'lucide-react';
import { PLATFORM_GLYPH_SVG } from '@/lib/platform-glyphs';
import { cn } from '@/lib/utils';

// Font Awesome's brand marks, drawn in the text colour at icon size, for places that sit beside
// lucide icons (the sidebar). Only the icons named here end up in the bundle.
const ICONS: Record<string, IconDefinition> = {
  facebook: faFacebook,
  instagram: faInstagram,
  mastodon: faMastodon,
  youtube: faYoutube,
  tiktok: faTiktok,
  telegram: faTelegram,
  bluesky: faBluesky,
  threads: faThreads,
  pinterest: faPinterest,
  reddit: faReddit,
  twitter: faXTwitter,
  x: faXTwitter,
  linkedin: faLinkedin,
  google_business: faGoogle,
};

export function PlatformIcon({ platform, className }: { platform: string; className?: string }) {
  const def = ICONS[platform];
  if (!def) {
    // No Font Awesome mark (Pixelfed, Lemmy): use the brand mark the avatars already carry.
    const glyph = PLATFORM_GLYPH_SVG[platform];
    if (!glyph) return <GlobeIcon className={className} aria-hidden="true" />;
    return (
      <svg
        viewBox="0 0 24 24"
        fill="currentColor"
        className={cn('size-4', className)}
        aria-hidden="true"
        focusable="false"
        // A fixed, trusted constant (Simple Icons paths), not user content.
        dangerouslySetInnerHTML={{ __html: glyph }}
      />
    );
  }
  const [width, height, , , path] = def.icon;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} fill="currentColor" className={cn('size-4', className)} aria-hidden="true" focusable="false">
      {(Array.isArray(path) ? path : [path]).map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
