import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { firstUrl, overflowAt, postLength, shortUrl, tokenize } from '@/lib/post-text';
import { LinkCard, RichCaption } from '@/components/composer/rich-text';
import { textRules } from '@/lib/post-text';

const EPISODE = 'https://podcast.id10t.fm/2664033/episodes/20228667-how-radio-gets-audio-to-the-tower-over-fiber';

describe('post text', () => {
  it('finds URLs, tags and mentions, leaving a URL whole', () => {
    const tokens = tokenize(`New #ID10TTechcast with @falcon@mastodon.social: ${EPISODE}#t=30.`);
    expect(tokens.filter((t) => t.kind !== 'text').map((t) => [t.kind, t.text])).toEqual([
      ['tag', '#ID10TTechcast'],
      ['mention', '@falcon@mastodon.social'],
      ['url', `${EPISODE}#t=30`],
    ]);
    expect(tokenize('Issue #1 and email me@example.com').filter((t) => t.kind !== 'text')).toEqual([]);
  });

  it('shortens URLs the way Mastodon shows them', () => {
    expect(shortUrl(EPISODE)).toBe('podcast.id10t.fm/2664033/episo…');
    expect(shortUrl('https://www.example.com/a')).toBe('example.com/a');
  });

  it('counts the way each platform does', () => {
    const text = `Listen: ${EPISODE}`;
    expect(postLength('mastodon', text)).toBe('Listen: '.length + 23);
    expect(postLength('bluesky', text)).toBe(text.length);
    expect(postLength('mastodon', 'hi @falcon@mastodon.social')).toBe('hi @falcon'.length);
    // A family emoji is one grapheme on Bluesky, several code points elsewhere.
    expect(postLength('bluesky', '👨‍👩‍👧')).toBe(1);
    expect(postLength('facebook', '👨‍👩‍👧')).toBe(5);
  });

  it('finds where the limit runs out', () => {
    expect(overflowAt('bluesky', 'abcdef', 4)).toBe(4);
    expect(overflowAt('bluesky', 'abcd', 4)).toBeNull();
    // On Mastodon the long URL fits as 23 characters.
    expect(overflowAt('mastodon', `${'a'.repeat(470)} ${EPISODE}`, 500)).toBeNull();
    expect(overflowAt('mastodon', `${'a'.repeat(480)} ${EPISODE}`, 500)).toBe(481);
    expect(firstUrl(`see ${EPISODE} and https://example.com`)).toBe(EPISODE);
  });
});

describe('preview caption', () => {
  it('links and shortens URLs on Mastodon', () => {
    render(<RichCaption platform="mastodon" content={`Out now #Podcast ${EPISODE}`} />);
    expect(screen.getByText('podcast.id10t.fm/2664033/episo…')).toHaveAttribute('data-token', 'url');
    expect(screen.getByText('#Podcast')).toHaveAttribute('data-token', 'tag');
  });

  it('shows the full URL on Bluesky, and plain text on Instagram', () => {
    const { unmount } = render(<RichCaption platform="bluesky" content={`Out now ${EPISODE}`} />);
    expect(screen.getByText(EPISODE)).toHaveAttribute('data-token', 'url');
    unmount();
    render(<RichCaption platform="instagram" content={`Out now ${EPISODE} #Podcast`} />);
    expect(screen.queryByText(EPISODE)).not.toBeInTheDocument();
    expect(screen.getByText('#Podcast')).toHaveAttribute('data-token', 'tag');
  });

  it('links only the first tag on Threads', () => {
    render(<RichCaption platform="threads" content="#one and #two" />);
    expect(screen.getByText('#one')).toHaveAttribute('data-token', 'tag');
    expect(screen.queryByText('#two')).not.toBeInTheDocument();
  });

  it('highlights what runs past the limit', () => {
    const { container } = render(<RichCaption platform="bluesky" content="abcdef" limit={4} />);
    expect(container.querySelector('mark')).toHaveTextContent('ef');
  });
});

describe('link card', () => {
  it('draws the Bluesky card the adapter now attaches', () => {
    expect(textRules('bluesky').card).toBe('bluesky');
    render(
      <LinkCard
        platform="bluesky"
        preview={{ url: EPISODE, domain: 'podcast.id10t.fm', siteName: null, title: 'Audio over fiber', description: 'Lit vs. dark.', image: null, largeImage: false }}
      />
    );
    expect(screen.getByTestId('link-card')).toHaveTextContent('Audio over fiberLit vs. dark.podcast.id10t.fm');
  });
});
