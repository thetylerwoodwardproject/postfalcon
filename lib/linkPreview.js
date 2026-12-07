import { guardedGet, parseUrl } from './remoteMedia.js';

// The composer's link card: the title, description, image and site name a platform shows when
// a post's first link unfurls, read from the page's Open Graph / Twitter / plain <meta> tags.
// Fetched through remoteMedia's guarded request, so it refuses private and loopback addresses
// (and re-checks every redirect) the same way media URLs do. Only the start of the page is
// read, since the tags live in <head>. Results, misses included, are cached for an hour.

const MAX_BYTES = 512 * 1024;
const MAX_REDIRECTS = 4;
const TIMEOUT_MS = 6000;
const CACHE_MS = 60 * 60 * 1000;
const CACHE_MAX = 500;
const cache = new Map();

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

// Some sites escape twice ("&amp;#39;" in the HTML for an apostrophe), so a second pass tidies
// what the first leaves; a third would start eating text that really is about entities.
export function decodeEntities(text) {
  return decodeOnce(decodeOnce(text));
}

function decodeOnce(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

function attributes(tag) {
  const attrs = {};
  for (const m of tag.matchAll(/([a-z:_-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? '');
  }
  return attrs;
}

const clean = (value, max) => {
  const text = (value ?? '').replace(/\s+/g, ' ').trim();
  return text ? (text.length > max ? `${text.slice(0, max - 1)}…` : text) : null;
};

/** Reads the card fields out of a page's HTML. `pageUrl` resolves a relative image. */
export function parseLinkPreview(html, pageUrl) {
  const head = html.split(/<\/head\s*>/i)[0];
  const meta = {};
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attributes(m[0]);
    const key = (a.property || a.name || '').toLowerCase();
    if (key && a.content !== undefined && !(key in meta)) meta[key] = a.content;
  }
  const titleTag = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  let image = meta['og:image:secure_url'] || meta['og:image'] || meta['og:image:url'] || meta['twitter:image'] || meta['twitter:image:src'] || null;
  if (image) {
    try {
      image = new URL(image, pageUrl).href;
      if (!/^https?:/.test(image)) image = null;
    } catch {
      image = null;
    }
  }
  const url = new URL(pageUrl);
  return {
    url: url.href,
    domain: url.hostname.replace(/^www\./, ''),
    siteName: clean(meta['og:site_name'], 80),
    title: clean(meta['og:title'] || meta['twitter:title'] || (titleTag ? decodeEntities(titleTag[1]) : ''), 200),
    description: clean(meta['og:description'] || meta['twitter:description'] || meta.description, 300),
    image,
    largeImage: meta['twitter:card'] ? meta['twitter:card'] === 'summary_large_image' : Boolean(image),
  };
}

async function readHead(res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= MAX_BYTES || /<\/head\s*>/i.test(chunk.toString('latin1'))) break;
  }
  res.destroy();
  const charset = /charset=([\w-]+)/i.exec(String(res.headers['content-type'] || ''))?.[1];
  let decoder;
  try {
    decoder = new TextDecoder(charset || 'utf-8');
  } catch {
    decoder = new TextDecoder('utf-8');
  }
  return decoder.decode(Buffer.concat(chunks));
}

async function fetchPreview(raw) {
  let url = parseUrl(raw);
  for (let hop = 0; ; hop++) {
    const res = await guardedGet(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PostcasterLinkPreview/1.0)', Accept: 'text/html,application/xhtml+xml' },
      timeout: TIMEOUT_MS,
    });
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      if (hop >= MAX_REDIRECTS) return null;
      url = parseUrl(new URL(res.headers.location, url).href);
      continue;
    }
    const type = String(res.headers['content-type'] || '');
    if (res.statusCode !== 200 || !/text\/html|application\/xhtml/i.test(type)) {
      res.resume();
      return null;
    }
    const preview = parseLinkPreview(await readHead(res), url.href);
    return preview.title || preview.image ? preview : null;
  }
}

/** The card for a URL, or null when the page has nothing to show or can't be reached. */
export async function linkPreview(raw) {
  const hit = cache.get(raw);
  if (hit && hit.at > Date.now() - CACHE_MS) return hit.value;
  let value = null;
  try {
    value = await fetchPreview(raw);
  } catch {
    value = null;
  }
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(raw, { at: Date.now(), value });
  return value;
}

const IMAGE_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Downloads a card's image (for platforms like Bluesky that need it uploaded with the post),
 * through the same guarded request. Returns { buffer, type } or null.
 */
export async function linkPreviewImage(raw) {
  try {
    let url = parseUrl(raw);
    for (let hop = 0; ; hop++) {
      const res = await guardedGet(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PostcasterLinkPreview/1.0)', Accept: 'image/*' },
        timeout: TIMEOUT_MS,
      });
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (hop >= MAX_REDIRECTS) return null;
        url = parseUrl(new URL(res.headers.location, url).href);
        continue;
      }
      const type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (res.statusCode !== 200 || !type.startsWith('image/')) {
        res.resume();
        return null;
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of res) {
        size += chunk.length;
        if (size > IMAGE_MAX_BYTES) {
          res.destroy();
          return null;
        }
        chunks.push(chunk);
      }
      return { buffer: Buffer.concat(chunks), type };
    }
  } catch {
    return null;
  }
}

export function clearLinkPreviewCache() {
  cache.clear();
}
