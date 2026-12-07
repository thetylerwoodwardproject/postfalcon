import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { PlatformGlyph } from '@/components/account-avatar';
import { PlatformIcon } from '@/components/platform-icon';
import { PLATFORM_GLYPH_SVG } from '@/lib/platform-glyphs';
import { PLATFORM_META } from '@/lib/platforms';

// Every platform a user can connect needs a brand mark; without one the avatar badge shows the
// "?" fallback. Add new live platforms here when they're added to lib/platforms.js.
const CONNECTABLE = [
  'facebook', 'instagram', 'mastodon', 'youtube', 'tiktok', 'telegram', 'bluesky',
  'threads', 'pinterest', 'linkedin', 'x', 'pixelfed', 'lemmy',
];

describe('platform marks', () => {
  it.each(CONNECTABLE)('%s has a glyph and a badge', (id) => {
    expect(PLATFORM_GLYPH_SVG[id]).toBeTruthy();
    expect(PLATFORM_META[id]).toBeTruthy();
  });

  it('draws the glyph, not a question mark, on the avatar badge', () => {
    const { container } = render(<PlatformGlyph platform="pixelfed" />);
    expect(container.querySelector('svg path')).not.toBeNull();
    expect(container.textContent).not.toContain('?');
  });

  it('shows a mark in the sidebar for platforms Font Awesome lacks', () => {
    for (const id of ['pixelfed', 'lemmy']) {
      const { container } = render(<PlatformIcon platform={id} />);
      expect(container.querySelector('svg path')).not.toBeNull();
    }
  });
});
