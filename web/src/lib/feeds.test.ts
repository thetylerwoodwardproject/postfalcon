import { describe, expect, it } from 'vitest';
import { feedStatus, itemsPath, shareText, siteHost, splitList, whenLabel } from '@/lib/feeds';

describe('splitList', () => {
  it('splits on commas and new lines, trims, drops blanks and repeats', () => {
    expect(splitList(' Synth , gear,\nradio,, synth ')).toEqual(['Synth', 'gear', 'radio']);
    expect(splitList('')).toEqual([]);
  });
});

describe('shareText', () => {
  it('is the title, a blank line, then the link', () => {
    expect(shareText({ title: 'Episode 2', url: 'https://x.example/2' })).toBe('Episode 2\n\nhttps://x.example/2');
    expect(shareText({ title: 'No link', url: null })).toBe('No link');
  });
});

describe('itemsPath', () => {
  it('only sends the filters that are set', () => {
    expect(itemsPath({ feed: null, q: '', tag: '', unshared: false }, 30)).toBe('/api/v1/feeds/items?limit=30');
    expect(itemsPath({ feed: 4, q: ' synth ', tag: 'gear', unshared: true }, 60)).toBe('/api/v1/feeds/items?limit=60&feed=4&q=synth&tag=gear&shared=no');
  });
});

describe('siteHost', () => {
  it('prefers the site over the feed address and drops www', () => {
    expect(siteHost({ site_url: 'https://www.example.com/blog', url: 'https://feeds.example.net/rss' })).toBe('example.com');
    expect(siteHost({ site_url: null, url: 'https://feeds.example.net/rss' })).toBe('feeds.example.net');
  });
});

describe('whenLabel', () => {
  const now = new Date('2026-12-07T12:00:00Z').getTime();
  it('reads naturally', () => {
    expect(whenLabel(null, now)).toBe('never');
    expect(whenLabel('2026-12-07T11:59:40Z', now)).toBe('just now');
    expect(whenLabel('2026-12-07T11:15:00Z', now)).toBe('45 min ago');
    expect(whenLabel('2026-12-07T04:00:00Z', now)).toBe('8 h ago');
    expect(whenLabel('2026-12-02T12:00:00Z', now)).toBe('5 days ago');
  });
});

describe('feedStatus', () => {
  it('is paused, trouble, failing or working', () => {
    expect(feedStatus({ active: false, error_count: 0, last_error: null }).tone).toBe('paused');
    expect(feedStatus({ active: true, error_count: 1, last_error: 'x' })).toMatchObject({ label: 'Trouble', tone: 'warn' });
    expect(feedStatus({ active: true, error_count: 5, last_error: 'x' }).label).toBe('Failing');
    expect(feedStatus({ active: true, error_count: 0, last_error: null }).tone).toBe('ok');
  });
});
