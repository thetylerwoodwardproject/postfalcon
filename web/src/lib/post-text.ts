// How each platform shows and counts a post's text, for the composer's preview and its
// character counter: which links, #tags and @mentions turn into links, how a long URL is
// displayed, how much a URL counts toward the limit, and whether the first link unfurls into
// a card. Mirrors what Postcaster's adapters actually send (lib/platforms/*.js): Bluesky gets
// link and tag facets and a link card the adapter builds itself, LinkedIn and Instagram get
// plain text.

export type TextToken =
  | { kind: 'text'; text: string; start: number; end: number }
  | { kind: 'url'; text: string; start: number; end: number; href: string }
  | { kind: 'tag' | 'mention'; text: string; start: number; end: number };

type Rules = {
  /** URLs become links (otherwise plain text, like an Instagram caption). */
  links: boolean;
  /** #tags become links; 'first' = only the first (Threads turns one into the post's topic). */
  tags: boolean | 'first';
  mentions: boolean;
  /** Long URLs are shown cut down, the way Mastodon and X display them. */
  shortenUrls: boolean;
  /** Every URL counts as this many characters, whatever its length. */
  urlWeight?: number;
  /** Count user-perceived characters (Bluesky's 300 is graphemes), not code points. */
  graphemes?: boolean;
  /** The first link unfurls into a card when the post has no media. */
  card: false | 'mastodon' | 'bluesky' | 'facebook' | 'threads' | 'telegram' | 'x';
  /** Link colour on a light and a dark background. */
  color: [string, string];
};

const RULES: Record<string, Rules> = {
  mastodon: { links: true, tags: true, mentions: true, shortenUrls: true, urlWeight: 23, card: 'mastodon', color: ['#563acc', '#8c8dff'] },
  bluesky: { links: true, tags: true, mentions: false, shortenUrls: false, graphemes: true, card: 'bluesky', color: ['#1083fe', '#4fa3ff'] },
  facebook: { links: true, tags: true, mentions: false, shortenUrls: false, card: 'facebook', color: ['#0866ff', '#4599ff'] },
  threads: { links: true, tags: 'first', mentions: true, shortenUrls: false, card: 'threads', color: ['#0095f6', '#3cb0ff'] },
  telegram: { links: true, tags: true, mentions: true, shortenUrls: false, card: 'telegram', color: ['#2481cc', '#5eb5f7'] },
  linkedin: { links: true, tags: true, mentions: false, shortenUrls: false, card: false, color: ['#0a66c2', '#71b7fb'] },
  x: { links: true, tags: true, mentions: true, shortenUrls: true, urlWeight: 23, card: 'x', color: ['#1d9bf0', '#1d9bf0'] },
  twitter: { links: true, tags: true, mentions: true, shortenUrls: true, urlWeight: 23, card: 'x', color: ['#1d9bf0', '#1d9bf0'] },
  instagram: { links: false, tags: true, mentions: true, shortenUrls: false, card: false, color: ['#00376b', '#e0f1ff'] },
  tiktok: { links: false, tags: true, mentions: true, shortenUrls: false, card: false, color: ['#2b5db9', '#8ab4ff'] },
  youtube: { links: true, tags: true, mentions: false, shortenUrls: false, card: false, color: ['#065fd4', '#3ea6ff'] },
  // Pixelfed is a Mastodon-style caption on a photo: links, #tags and @mentions, no card.
  pixelfed: { links: true, tags: true, mentions: true, shortenUrls: false, card: false, color: ['#0c7a52', '#4fd1a0'] },
  // Lemmy's body is markdown; only bare links are worth highlighting in the preview.
  lemmy: { links: true, tags: false, mentions: false, shortenUrls: false, card: false, color: ['#087f5b', '#4fd1a0'] },
};
const PLAIN: Rules = { links: false, tags: false, mentions: false, shortenUrls: false, card: false, color: ['inherit', 'inherit'] };

export const textRules = (platform: string): Rules => RULES[platform] ?? PLAIN;

const URL_RE = /https?:\/\/[^\s<>"]+/gi;
const TRAILING = /[.,;:!?'")\]}]+$/;
// Mastodon's remote mention: @user@instance.social (only "@user" counts toward the limit).
const MENTION_RE = /(^|[^\w@/])(@[a-z0-9_]+(?:\.[a-z0-9_]+)*(?:@[a-z0-9-]+(?:\.[a-z0-9-]+)+)?)/gi;
const TAG_RE = /(^|[^\p{L}\p{N}_&/#])(#[\p{L}\p{N}_]*[\p{L}_][\p{L}\p{N}_]*)/gu;

type Span = { kind: 'url' | 'tag' | 'mention'; start: number; end: number; href?: string };

function findUrls(text: string): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const raw = m[0].replace(TRAILING, '');
    const start = m.index!;
    spans.push({ kind: 'url', start, end: start + raw.length, href: raw });
  }
  return spans;
}

/** Splits text into plain runs, URLs, #tags and @mentions. Spans inside a URL are left alone. */
export function tokenize(text: string): TextToken[] {
  const urls = findUrls(text);
  const inUrl = (i: number) => urls.some((u) => i >= u.start && i < u.end);
  const spans: Span[] = [...urls];
  for (const m of text.matchAll(TAG_RE)) {
    const start = m.index! + m[1].length;
    if (!inUrl(start)) spans.push({ kind: 'tag', start, end: start + m[2].length });
  }
  for (const m of text.matchAll(MENTION_RE)) {
    const start = m.index! + m[1].length;
    if (!inUrl(start)) spans.push({ kind: 'mention', start, end: start + m[2].length });
  }
  spans.sort((a, b) => a.start - b.start);

  const tokens: TextToken[] = [];
  let at = 0;
  for (const s of spans) {
    if (s.start < at) continue;
    if (s.start > at) tokens.push({ kind: 'text', text: text.slice(at, s.start), start: at, end: s.start });
    const piece = text.slice(s.start, s.end);
    tokens.push(s.kind === 'url' ? { kind: 'url', text: piece, start: s.start, end: s.end, href: s.href! } : { kind: s.kind, text: piece, start: s.start, end: s.end });
    at = s.end;
  }
  if (at < text.length) tokens.push({ kind: 'text', text: text.slice(at), start: at, end: text.length });
  return tokens;
}

/** A URL as Mastodon and X display it: no scheme or www., cut to 30 characters with an ellipsis. */
export function shortUrl(url: string) {
  const bare = url.replace(/^https?:\/\/(www\.)?/i, '');
  return bare.length > 30 ? `${bare.slice(0, 30)}…` : bare;
}

let segmenter: Intl.Segmenter | null | undefined;
function units(text: string, graphemes: boolean) {
  if (graphemes) {
    if (segmenter === undefined) segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter() : null;
    if (segmenter) return Array.from(segmenter.segment(text), (s) => s.segment);
  }
  return Array.from(text);
}

/** How much a token counts toward the platform's limit. */
function weight(token: TextToken, rules: Rules) {
  if (token.kind === 'url' && rules.urlWeight) return rules.urlWeight;
  if (token.kind === 'mention' && rules === RULES.mastodon) return units(token.text.replace(/^(@[^@]+)@.*$/, '$1'), false).length;
  return units(token.text, Boolean(rules.graphemes)).length;
}

/** The post's length as the platform counts it. */
export function postLength(platform: string, text: string) {
  const rules = textRules(platform);
  return tokenize(text).reduce((n, t) => n + weight(t, rules), 0);
}

/**
 * Where in `text` the platform's limit runs out (a string index), or null when it fits. A URL or
 * mention that crosses the limit counts as over from its start.
 */
export function overflowAt(platform: string, text: string, limit: number | undefined) {
  if (!limit) return null;
  const rules = textRules(platform);
  let used = 0;
  for (const token of tokenize(text)) {
    const w = weight(token, rules);
    if (used + w <= limit) {
      used += w;
      continue;
    }
    if (token.kind !== 'text') return token.start;
    const parts = units(token.text, Boolean(rules.graphemes));
    let offset = token.start;
    for (const part of parts) {
      if (used + 1 > limit) return offset;
      used += 1;
      offset += part.length;
    }
  }
  return null;
}

/** The first URL in the post, which is the one platforms unfurl. */
export function firstUrl(text: string) {
  return findUrls(text)[0]?.href ?? null;
}
