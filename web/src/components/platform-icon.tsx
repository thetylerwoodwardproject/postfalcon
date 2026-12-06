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
  if (!def) return <GlobeIcon className={className} aria-hidden="true" />;
  const [width, height, , , path] = def.icon;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} fill="currentColor" className={cn('size-4', className)} aria-hidden="true" focusable="false">
      {(Array.isArray(path) ? path : [path]).map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
