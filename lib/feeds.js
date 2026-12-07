import crypto from 'node:crypto';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { XMLParser } from 'fast-xml-parser';
import { pool } from '../db/pool.js';
import { logger } from './logger.js';
import { guardedGet, parseUrl } from './remoteMedia.js';
import { decodeEntities } from './linkPreview.js';
import { saveMedia, deleteMedia, isMediaName } from './storage.js';
import { readInstanceSettings, resolveSettings } from './instanceSettings.js';
import { nextFreeSlot, takenSlots } from './postingSchedule.js';

// RSS, Atom, RDF and JSON Feed ingest. Every fetch goes through remoteMedia's guardedGet, so a
// feed (or a redirect, or an icon) pointing at a private address is refused like any media URL.
//
//   discoverFeed(url)      what a person pasted (a feed, or a site's home page) -> the feed
//   parseFeed(body, url)   -> { title, description, siteUrl, items[] }
//   fetchFavicon(siteUrl)  -> media name of a 64px PNG kept on our storage, or null
//   refreshFeed(feed)      conditional GET, store new items, then run the feed's auto-share rules
//   refreshDueFeeds()      what scheduler.js runs every 5 minutes

const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 10000;
const ICON_MAX_BYTES = 1024 * 1024;
const KEEP_ITEMS_PER_FEED = 300;
// An item older than this when it first turns up (a feed's backlog, a long outage) is stored
// but never auto-shared.
const AUTO_SHARE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_AUTO_SHARES_PER_RULE_RUN = 5;
const AUTO_SHARE_MAX_CHARS = 280;
const USER_AGENT = 'Mozilla/5.0 (compatible; PostcasterFeedReader/1.0)';
const COMMON_FEED_PATHS = ['/feed', '/feed/', '/rss', '/rss.xml', '/feed.xml', '/atom.xml', '/index.xml', '/feed.json'];

export class FeedError extends Error {
  constructor(message, code = 'feed_error') {
    super(message);
    this.code = code;
  }
}

// ---------- fetching ----------

function decodeBody(buffer, contentType) {
  let charset = /charset=([\w-]+)/i.exec(contentType || '')?.[1];
  if (!charset) charset = /<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(buffer.subarray(0, 200).toString('latin1'))?.[1];
  try {
    return new TextDecoder(charset || 'utf-8').decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

async function readLimited(stream, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > max) {
      stream.destroy();
      throw new FeedError('That feed is too large to read.', 'too_large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * GET with redirects. Returns { status, headers, body (Buffer), url } — status 304 has no body.
 * `accept` and `conditional` ({ etag, lastModified }) are optional.
 */
async function get(raw, { accept = 'application/rss+xml, application/atom+xml, application/xml, text/xml, application/json;q=0.9, text/html;q=0.8, */*;q=0.5', conditional, max = MAX_BODY_BYTES } = {}) {
  let url;
  try {
    url = parseUrl(raw);
  } catch (err) {
    throw new FeedError(err.message, 'invalid_url');
  }
  for (let hop = 0; ; hop++) {
    const headers = { 'User-Agent': USER_AGENT, Accept: accept, 'Accept-Encoding': 'gzip, deflate' };
    if (conditional?.etag) headers['If-None-Match'] = conditional.etag;
    if (conditional?.lastModified) headers['If-Modified-Since'] = conditional.lastModified;
    let res;
    try {
      res = await guardedGet(url, { headers, timeout: TIMEOUT_MS });
    } catch (err) {
      throw new FeedError(err.message || 'Could not reach that address.', 'unreachable');
    }
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      if (hop >= MAX_REDIRECTS) throw new FeedError('Too many redirects.', 'unreachable');
      try {
        url = parseUrl(new URL(res.headers.location, url).href);
      } catch (err) {
        throw new FeedError(err.message, 'unreachable');
      }
      continue;
    }
    if (res.statusCode === 304) {
      res.resume();
      return { status: 304, headers: res.headers, body: Buffer.alloc(0), url: url.href };
    }
    if (res.statusCode !== 200) {
      res.resume();
      throw new FeedError(`The server answered ${res.statusCode}.`, 'unreachable');
    }
    let stream = res;
    const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
    if (encoding === 'gzip' || encoding === 'x-gzip') stream = res.pipe(zlib.createGunzip());
    else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate());
    try {
      return { status: 200, headers: res.headers, body: await readLimited(stream, max), url: url.href };
    } catch (err) {
      if (err instanceof FeedError) throw err;
      throw new FeedError('The download was cut off.', 'unreachable');
    }
  }
}

// ---------- parsing ----------

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: true,
  htmlEntities: true,
  removeNSPrefix: false,
});

const asArray = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

// An element's text, whether it parsed as a string, { '#text' }, or CDATA.
function text(node) {
  if (node === undefined || node === null) return '';
  if (typeof node === 'string') return node;
  if (typeof node === 'number' || typeof node === 'boolean') return String(node);
  if (Array.isArray(node)) return text(node[0]);
  return text(node['#text']);
}

/** Markup to plain text: tags dropped, entities decoded, whitespace collapsed. */
export function plainText(html) {
  if (!html) return '';
  const withBreaks = String(html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|blockquote)>|<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(withBreaks).replace(/\s+/g, ' ').trim();
}

function clip(value, max) {
  const t = (value ?? '').trim();
  if (!t) return null;
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:!-]+$/, '')}…`;
}

function absolute(href, base) {
  if (!href) return null;
  try {
    const u = new URL(decodeEntities(String(href).trim()), base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

// Pictures are shown from the source's own address, and the app only lets the browser load
// https images (the CSP), so a plain http picture is asked for over https instead.
function secure(url) {
  return url ? url.replace(/^http:\/\//i, 'https://') : url;
}

function firstImageIn(html, base) {
  if (!html) return null;
  for (const m of String(html).matchAll(/<img\b[^>]*>/gi)) {
    const src = /\bsrc\s*=\s*("([^"]*)"|'([^']*)')/i.exec(m[0]);
    const url = absolute(src?.[2] ?? src?.[3], base);
    // Tracking pixels and spacers aren't thumbnails.
    if (url && !/(pixel|spacer|1x1|beacon|tracking)/i.test(url) && !/\b(width|height)\s*=\s*["']?1["']?\b/i.test(m[0])) return url;
  }
  return null;
}

function parseDate(value) {
  if (!value) return null;
  const t = Date.parse(String(value).trim());
  return Number.isNaN(t) ? null : new Date(t);
}

function itemImage(item, base, html) {
  const candidates = [];
  for (const key of ['media:thumbnail', 'media:content', 'media:group']) {
    for (const node of asArray(item[key])) {
      if (key === 'media:group') {
        for (const inner of [...asArray(node?.['media:thumbnail']), ...asArray(node?.['media:content'])]) {
          if (inner?.['@_url']) candidates.push(inner);
        }
      } else if (node?.['@_url']) {
        const medium = node['@_medium'] || '';
        const type = node['@_type'] || '';
        if (key === 'media:thumbnail' || medium === 'image' || type.startsWith('image/') || (!medium && !type)) candidates.push(node);
      }
    }
  }
  for (const enc of asArray(item.enclosure)) {
    if (enc?.['@_url'] && String(enc['@_type'] || '').startsWith('image/')) candidates.push(enc);
  }
  const itunes = asArray(item['itunes:image'])[0];
  if (itunes?.['@_href']) candidates.push({ '@_url': itunes['@_href'] });
  for (const c of candidates) {
    const url = absolute(c['@_url'], base);
    if (url) return url;
  }
  return firstImageIn(html, base);
}

function audioOf(item, base) {
  for (const enc of asArray(item.enclosure)) {
    const type = String(enc?.['@_type'] || '');
    const url = enc?.['@_url'];
    if (url && (type.startsWith('audio/') || /\.(mp3|m4a|ogg|opus|wav|aac)(\?|$)/i.test(url))) return absolute(url, base);
  }
  return null;
}

function categoriesOf(item) {
  const out = [];
  for (const c of [...asArray(item.category), ...asArray(item['dc:subject']), ...asArray(item['itunes:category'])]) {
    const value = typeof c === 'object' && c ? c['@_term'] || c['@_text'] || text(c) : text(c);
    const t = plainText(value);
    if (t && t.length <= 60 && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.slice(0, 20);
}

function atomLink(links, base, rel = 'alternate') {
  const list = asArray(links).map((l) => (typeof l === 'string' ? { '@_href': l } : l));
  const match = list.find((l) => (l['@_rel'] || 'alternate') === rel && l['@_href']) || (rel === 'alternate' ? list.find((l) => l['@_href']) : null);
  return absolute(match?.['@_href'], base);
}

function finishItem(raw, feedUrl) {
  const url = raw.url;
  const guid = String(raw.guid || url || raw.title || '').trim().slice(0, 1000);
  if (!guid) return null;
  const published = raw.published && raw.published.getTime() <= Date.now() + 5 * 60 * 1000 ? raw.published : raw.published ? new Date() : null;
  return {
    guid,
    url,
    title: clip(plainText(raw.title), 300) || clip(plainText(raw.html), 120) || url || 'Untitled',
    summary: clip(plainText(raw.summaryHtml || raw.html), 400),
    image: secure(raw.image),
    author: clip(plainText(raw.author), 120),
    categories: raw.categories || [],
    audio: raw.audio,
    published,
    feedUrl,
  };
}

function parseRss(channelRoot, feedUrl, items) {
  const channel = channelRoot.channel || channelRoot;
  const siteUrl = absolute(text(channel.link), feedUrl) || absolute(asArray(channel['atom:link']).find((l) => l?.['@_rel'] === 'alternate')?.['@_href'], feedUrl);
  const base = siteUrl || feedUrl;
  const podcastImage = asArray(channel['itunes:image'])[0]?.['@_href'];
  return {
    title: clip(plainText(text(channel.title)), 200) || '',
    description: clip(plainText(text(channel.description) || text(channel.subtitle) || text(channel['itunes:summary'])), 400),
    siteUrl,
    imageUrl: absolute(podcastImage || text(channel.image?.url), base),
    items: asArray(items)
      .map((it) => {
        const html = text(it['content:encoded']) || text(it.description) || text(it['itunes:summary']) || '';
        const link = absolute(text(it.link), base) || (/^https?:\/\//.test(text(it.guid)) ? text(it.guid) : null);
        return finishItem(
          {
            guid: text(it.guid) || link,
            url: link,
            title: text(it.title) || text(it['itunes:title']),
            summaryHtml: text(it.description) || text(it['itunes:summary']) || text(it['content:encoded']),
            html,
            image: itemImage(it, base, text(it['content:encoded']) || text(it.description)),
            author: text(it['dc:creator']) || text(it.author) || text(it['itunes:author']),
            categories: categoriesOf(it),
            audio: audioOf(it, base),
            published: parseDate(text(it.pubDate) || text(it['dc:date']) || text(it.date)),
          },
          feedUrl
        );
      })
      .filter(Boolean),
  };
}

function parseAtom(feed, feedUrl) {
  const siteUrl = atomLink(feed.link, feedUrl);
  const base = siteUrl || feedUrl;
  return {
    title: clip(plainText(text(feed.title)), 200) || '',
    description: clip(plainText(text(feed.subtitle) || text(feed.tagline)), 400),
    siteUrl,
    imageUrl: absolute(text(feed.logo) || text(feed.icon), base),
    items: asArray(feed.entry)
      .map((e) => {
        const link = atomLink(e.link, base);
        const html = text(e.content) || text(e.summary);
        return finishItem(
          {
            guid: text(e.id) || link,
            url: link,
            title: text(e.title),
            summaryHtml: text(e.summary) || text(e.content),
            html,
            image: itemImage({ ...e, enclosure: asArray(e.link).filter((l) => l?.['@_rel'] === 'enclosure').map((l) => ({ '@_url': l['@_href'], '@_type': l['@_type'] })) }, base, html),
            author: text(asArray(e.author)[0]?.name) || text(e['dc:creator']),
            categories: categoriesOf(e),
            audio: audioOf({ enclosure: asArray(e.link).filter((l) => l?.['@_rel'] === 'enclosure').map((l) => ({ '@_url': l['@_href'], '@_type': l['@_type'] })) }, base),
            published: parseDate(text(e.published) || text(e.updated) || text(e['dc:date'])),
          },
          feedUrl
        );
      })
      .filter(Boolean),
  };
}

function parseJsonFeed(doc, feedUrl) {
  const siteUrl = absolute(doc.home_page_url, feedUrl);
  const base = siteUrl || feedUrl;
  return {
    title: clip(plainText(doc.title), 200) || '',
    description: clip(plainText(doc.description), 400),
    siteUrl,
    imageUrl: absolute(doc.icon || doc.favicon, base),
    items: asArray(doc.items)
      .map((it) => {
        const attachments = asArray(it.attachments);
        const audio = attachments.find((a) => String(a?.mime_type || '').startsWith('audio/'));
        const html = it.content_html || it.content_text || '';
        return finishItem(
          {
            guid: it.id || it.url,
            url: absolute(it.url || it.external_url, base),
            title: it.title,
            summaryHtml: it.summary || html,
            html,
            image: absolute(it.image || it.banner_image, base) || firstImageIn(it.content_html, base),
            author: it.author?.name || asArray(it.authors)[0]?.name,
            categories: asArray(it.tags).map(String).slice(0, 20),
            audio: audio ? absolute(audio.url, base) : null,
            published: parseDate(it.date_published || it.date_modified),
          },
          feedUrl
        );
      })
      .filter(Boolean),
  };
}

/** Parses a feed document. Throws FeedError('not_a_feed') for anything else. */
export function parseFeed(body, feedUrl) {
  const source = String(body).replace(/^﻿/, '').trim();
  let parsed;
  if (source.startsWith('{')) {
    try {
      const doc = JSON.parse(source);
      if (doc && typeof doc.version === 'string' && doc.version.includes('jsonfeed.org') && Array.isArray(doc.items)) parsed = parseJsonFeed(doc, feedUrl);
    } catch {
      /* falls through to not_a_feed */
    }
  } else if (source.startsWith('<')) {
    let doc;
    try {
      doc = xml.parse(source);
    } catch {
      throw new FeedError("That address returned something that isn't a valid feed.", 'not_a_feed');
    }
    if (doc.rss) parsed = parseRss(doc.rss, feedUrl, doc.rss.channel?.item ?? asArray(doc.rss.channel)[0]?.item);
    else if (doc.feed) parsed = parseAtom(doc.feed, feedUrl);
    else if (doc['rdf:RDF']) parsed = parseRss(doc['rdf:RDF'], feedUrl, doc['rdf:RDF'].item);
  }
  if (!parsed) throw new FeedError("That address isn't an RSS, Atom or JSON feed.", 'not_a_feed');
  return parsed;
}

// ---------- discovery ----------

/** The <link rel="alternate"> feed addresses a page advertises, best first. */
export function feedLinksIn(html, pageUrl) {
  const head = String(html).split(/<\/head\s*>/i)[0];
  const found = [];
  for (const tag of head.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = {};
    for (const m of tag[0].matchAll(/([a-z:_-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) attrs[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? '';
    if (!/\balternate\b/i.test(attrs.rel || '')) continue;
    const type = (attrs.type || '').toLowerCase();
    if (!/(rss|atom|feed\+json|application\/json)/.test(type)) continue;
    const href = absolute(attrs.href, pageUrl);
    if (href && !found.includes(href)) found.push(href);
  }
  // RSS before Atom before JSON, the order most readers prefer.
  return found;
}

function looksLikeFeed(buffer, contentType) {
  const head = buffer.subarray(0, 2048).toString('utf8').replace(/^﻿/, '').trimStart().toLowerCase();
  if (/json/.test(contentType || '') && head.startsWith('{')) return true;
  return /<rss\b|<feed\b|<rdf:rdf\b/.test(head) || (head.startsWith('{') && head.includes('jsonfeed.org'));
}

/**
 * What a person typed -> the feed. Accepts a feed address, or a web page that advertises one
 * (or serves one at a common path). Returns { feedUrl, feed (parsed), body, headers }.
 */
export async function discoverFeed(raw) {
  let input = String(raw).trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) input = `https://${input}`;
  const first = await get(input);
  if (looksLikeFeed(first.body, first.headers['content-type'])) {
    return { feedUrl: first.url, feed: parseFeed(decodeBody(first.body, first.headers['content-type']), first.url), headers: first.headers };
  }
  const html = decodeBody(first.body, first.headers['content-type']);
  const candidates = feedLinksIn(html, first.url);
  const origin = new URL(first.url).origin;
  for (const p of COMMON_FEED_PATHS) if (!candidates.includes(origin + p)) candidates.push(origin + p);
  let tried = 0;
  for (const candidate of candidates) {
    if (tried++ >= 8) break;
    try {
      const res = await get(candidate);
      if (!looksLikeFeed(res.body, res.headers['content-type'])) continue;
      return { feedUrl: res.url, feed: parseFeed(decodeBody(res.body, res.headers['content-type']), res.url), headers: res.headers };
    } catch {
      /* try the next one */
    }
  }
  throw new FeedError("Couldn't find a feed at that address. Try pasting the feed's own link (often ending in /feed or /rss).", 'not_found');
}

// ---------- favicon ----------

function iconLinksIn(html, pageUrl) {
  const head = String(html).split(/<\/head\s*>/i)[0];
  const icons = [];
  for (const tag of head.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = {};
    for (const m of tag[0].matchAll(/([a-z:_-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) attrs[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? '';
    const rel = (attrs.rel || '').toLowerCase();
    if (!/\bicon\b|apple-touch-icon/.test(rel)) continue;
    const href = absolute(attrs.href, pageUrl);
    if (!href) continue;
    const size = Number(/(\d+)x\d+/.exec(attrs.sizes || '')?.[1]) || (/apple-touch/.test(rel) ? 180 : 16);
    icons.push({ href, size });
  }
  // Closest to 64px wins, preferring bigger when equally far (they shrink well; small ones don't grow).
  return icons.sort((a, b) => Math.abs(a.size - 64) - Math.abs(b.size - 64) || b.size - a.size).map((i) => i.href);
}

async function iconFrom(url) {
  const res = await get(url, { accept: 'image/*', max: ICON_MAX_BYTES });
  const type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type && !type.startsWith('image/') && !/octet-stream/.test(type)) return null;
  // Re-encoded as a 64px PNG: normalises formats, shrinks big touch icons and, for an SVG,
  // drops anything scripted. .ico files sharp can't read are kept as they came.
  try {
    return { buffer: await sharp(res.body, { density: 192 }).resize(64, 64, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer(), ext: 'png', type: 'image/png' };
  } catch {
    if (type === 'image/x-icon' || type === 'image/vnd.microsoft.icon' || /\.ico(\?|$)/i.test(url)) {
      if (res.body.length > 0 && res.body.length <= 256 * 1024 && res.body.readUInt16LE(2) === 1) return { buffer: res.body, ext: 'ico', type: 'image/x-icon' };
    }
    return null;
  }
}

/** Downloads a site's icon onto our own storage. Returns the media name, or null. */
export async function fetchFavicon(siteUrl, hint) {
  if (!siteUrl) return null;
  const candidates = [];
  if (hint) candidates.push(hint);
  try {
    const page = await get(siteUrl, { accept: 'text/html', max: 512 * 1024 });
    if (/html/i.test(page.headers['content-type'] || 'html')) candidates.push(...iconLinksIn(decodeBody(page.body, page.headers['content-type']), page.url));
    candidates.push(new URL('/favicon.ico', page.url).href);
  } catch {
    try {
      candidates.push(new URL('/favicon.ico', siteUrl).href);
    } catch {
      return null;
    }
  }
  for (const url of [...new Set(candidates)].slice(0, 5)) {
    try {
      const icon = await iconFrom(url);
      if (!icon) continue;
      const name = `${crypto.randomUUID()}.${icon.ext}`;
      await saveMedia(name, icon.buffer, icon.type);
      return name;
    } catch {
      /* next candidate */
    }
  }
  return null;
}

export function faviconUrl(name) {
  return typeof name === 'string' && isMediaName(name) ? `/uploads/${name}` : null;
}

// ---------- storing ----------

/** Inserts the feed's items; returns the ones that are new (with their row ids). */
async function storeItems(feed, items) {
  const fresh = [];
  for (const it of items) {
    const { rows } = await pool.query(
      `INSERT INTO feed_items (feed_id, guid, url, title, summary, image_url, author, categories, audio_url, published_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10, now()))
       ON CONFLICT (feed_id, guid) DO NOTHING
       RETURNING *`,
      [feed.id, it.guid, it.url, it.title, it.summary, it.image, it.author, it.categories, it.audio, it.published]
    );
    if (rows[0]) fresh.push(rows[0]);
  }
  return fresh;
}

async function pruneItems(feedId) {
  await pool.query(
    `DELETE FROM feed_items WHERE feed_id = $1 AND id NOT IN (
       SELECT id FROM feed_items WHERE feed_id = $1 ORDER BY published_at DESC, id DESC LIMIT $2
     ) AND NOT EXISTS (SELECT 1 FROM posts WHERE posts.feed_item_id = feed_items.id)`,
    [feedId, KEEP_ITEMS_PER_FEED]
  );
}

/**
 * Saves a feed the first time it's followed: the row, its icon and whatever it holds now.
 * Those first items are the back catalogue, so nothing auto-shares them.
 */
export async function createFeed({ userId, feedUrl, feed, headers, tags = [], checkEveryMinutes = 60 }) {
  const { rows } = await pool.query(
    `INSERT INTO feeds (created_by, url, site_url, title, description, tags, check_every_minutes, etag, last_modified, last_checked_at, last_success_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), now())
     RETURNING *`,
    [userId, feedUrl, feed.siteUrl, feed.title || new URL(feedUrl).hostname, feed.description, tags, checkEveryMinutes, headers?.etag ?? null, headers?.['last-modified'] ?? null]
  );
  const row = rows[0];
  await storeItems(row, feed.items);
  await pruneItems(row.id);
  const favicon = await fetchFavicon(feed.siteUrl || new URL(feedUrl).origin, null).catch(() => null);
  if (favicon) {
    await pool.query('UPDATE feeds SET favicon = $2 WHERE id = $1', [row.id, favicon]);
    row.favicon = favicon;
  }
  return row;
}

export async function removeFeedFiles(feed) {
  if (feed.favicon) await deleteMedia(feed.favicon).catch(() => {});
}

/**
 * Checks one feed now: conditional GET, new items stored, auto-share rules run on them.
 * Never throws; the outcome lands on the feed row (last_error, error_count) and is returned.
 */
export async function refreshFeed(feed) {
  try {
    const res = await get(feed.url, { conditional: { etag: feed.etag, lastModified: feed.last_modified } });
    if (res.status === 304) {
      await pool.query('UPDATE feeds SET last_checked_at = now(), last_success_at = now(), last_error = NULL, error_count = 0 WHERE id = $1', [feed.id]);
      return { ok: true, added: 0, unchanged: true };
    }
    const parsed = parseFeed(decodeBody(res.body, res.headers['content-type']), res.url);
    const fresh = await storeItems(feed, parsed.items);
    await pool.query(
      `UPDATE feeds SET last_checked_at = now(), last_success_at = now(), last_error = NULL, error_count = 0,
         etag = $2, last_modified = $3, title = COALESCE(NULLIF($4, ''), title), description = COALESCE($5, description),
         site_url = COALESCE($6, site_url)
       WHERE id = $1`,
      [feed.id, res.headers.etag ?? null, res.headers['last-modified'] ?? null, parsed.title, parsed.description, parsed.siteUrl]
    );
    // A feed that never had an icon (or whose site moved) gets another go.
    if (!feed.favicon && (parsed.siteUrl || feed.site_url)) {
      const favicon = await fetchFavicon(parsed.siteUrl || feed.site_url, null).catch(() => null);
      if (favicon) await pool.query('UPDATE feeds SET favicon = $2 WHERE id = $1 AND favicon IS NULL', [feed.id, favicon]);
    }
    let shared = 0;
    if (fresh.length) {
      shared = await autoShare(feed, fresh).catch((err) => {
        logger.error({ err, feedId: feed.id }, 'feed auto-share failed');
        return 0;
      });
      await pruneItems(feed.id);
    }
    return { ok: true, added: fresh.length, shared };
  } catch (err) {
    const message = (err instanceof FeedError ? err.message : 'Could not read that feed.').slice(0, 300);
    if (!(err instanceof FeedError)) logger.warn({ err, feedId: feed.id }, 'feed refresh failed');
    await pool.query('UPDATE feeds SET last_checked_at = now(), last_error = $2, error_count = error_count + 1 WHERE id = $1', [feed.id, message]);
    return { ok: false, error: message };
  }
}

let refreshing = false;

/** Checks every active feed that's due (its interval, stretched after repeated errors). */
export async function refreshDueFeeds() {
  if (refreshing) return { checked: 0, added: 0, failed: 0, skipped: true };
  refreshing = true;
  try {
    const { rows } = await pool.query(
      `SELECT * FROM feeds
       WHERE active AND (last_checked_at IS NULL
         OR last_checked_at + make_interval(mins => check_every_minutes * LEAST(power(2, LEAST(error_count, 5))::int, 24)) <= now())
       ORDER BY last_checked_at NULLS FIRST LIMIT 100`
    );
    let added = 0;
    let failed = 0;
    for (const feed of rows) {
      const result = await refreshFeed(feed);
      if (result.ok) added += result.added;
      else failed++;
    }
    return { checked: rows.length, added, failed };
  } finally {
    refreshing = false;
  }
}

// ---------- auto-share ----------

const norm = (s) => String(s ?? '').toLowerCase();

/** Does a rule's keyword list match an item (title, summary, author or any category)? */
export function ruleMatches(rule, item) {
  const haystack = norm([item.title, item.summary, item.author, ...(item.categories ?? [])].join(' \n '));
  const hit = (words) => words.some((w) => w.trim() && haystack.includes(norm(w).trim()));
  if (rule.exclude_keywords?.length && hit(rule.exclude_keywords)) return false;
  return !rule.keywords?.length || hit(rule.keywords);
}

/** Fills {title} {url} {summary} {author} {site} {tags}, shortening the long parts to fit. */
export function renderTemplate(template, item, siteName, max = AUTO_SHARE_MAX_CHARS) {
  const vars = {
    title: item.title,
    url: item.url ?? '',
    summary: item.summary ?? '',
    author: item.author ?? '',
    site: siteName ?? '',
    tags: (item.categories ?? [])
      .slice(0, 3)
      .map((c) => `#${c.replace(/[^\p{L}\p{N}]+/gu, '')}`)
      .filter((t) => t.length > 1)
      .join(' '),
  };
  const render = () =>
    template
      .replace(/\{(title|url|summary|author|site|tags)\}/g, (_, k) => vars[k])
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  let out = render();
  for (const key of ['summary', 'title']) {
    if (out.length <= max) break;
    const over = out.length - max;
    const keep = Math.max(0, vars[key].length - over - 1);
    vars[key] = keep > 8 ? `${vars[key].slice(0, keep).trimEnd()}…` : '';
    out = render();
  }
  return out.slice(0, 10000);
}

async function postingUser(rule) {
  if (rule.created_by) {
    const { rows } = await pool.query('SELECT id FROM users WHERE id = $1 AND suspended_at IS NULL', [rule.created_by]);
    if (rows[0]) return rows[0].id;
  }
  const { rows } = await pool.query('SELECT id FROM users WHERE suspended_at IS NULL ORDER BY is_admin DESC, created_at, id LIMIT 1');
  return rows[0]?.id ?? null;
}

async function insertRulePost(client, { userId, accountId, content, status, when, groupId, item, rule }) {
  const { rows } = await client.query(
    `INSERT INTO posts (user_id, social_account_id, content, status, scheduled_for, crosspost_group_id, platform_options, feed_item_id, feed_rule_id)
     VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb, $7, $8) RETURNING id`,
    [userId, accountId, content, status, when, groupId, item.id, rule.id]
  );
  return rows[0].id;
}

/** Turns one new item into posts for a rule. Returns how many posts were made. */
async function shareItem(rule, item, feed, accounts, userId, timezone) {
  const content = renderTemplate(rule.template, item, feed.name || feed.title);
  if (!content) return 0;
  const groupId = accounts.length > 1 ? crypto.randomUUID() : null;
  let made = 0;
  for (const account of accounts) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let status = 'draft';
      let when = null;
      if (rule.action === 'now') {
        status = 'scheduled';
        when = new Date().toISOString();
      } else if (rule.action === 'queue') {
        // Same lock the composer's queue mode takes, so two takers can't share a slot. A channel
        // with no schedule (or no free slot) gets a draft instead of losing the item.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`queue:${account.id}`]);
        const slot = account.posting_schedule?.length ? nextFreeSlot(account.posting_schedule, timezone, await takenSlots(client, account.id)) : null;
        if (slot !== null) {
          status = 'scheduled';
          when = new Date(slot).toISOString();
        }
      }
      await insertRulePost(client, { userId, accountId: account.id, content, status, when, groupId, item, rule });
      await client.query('COMMIT');
      made++;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      logger.error({ err, ruleId: rule.id, itemId: item.id, accountId: account.id }, 'auto-share could not make a post');
    } finally {
      client.release();
    }
  }
  return made;
}

/** Runs a feed's active rules over items that have just arrived. Returns posts made. */
export async function autoShare(feed, items) {
  const { rows: rules } = await pool.query('SELECT * FROM feed_rules WHERE feed_id = $1 AND active ORDER BY id', [feed.id]);
  if (rules.length === 0) return 0;
  const recent = items.filter((i) => Date.now() - new Date(i.published_at).getTime() <= AUTO_SHARE_MAX_AGE_MS && i.url);
  if (recent.length === 0) return 0;
  const timezone = resolveSettings(await readInstanceSettings()).timezone;
  // Oldest first, so a burst of new items is posted (and queued) in the order they were published.
  recent.sort((a, b) => new Date(a.published_at) - new Date(b.published_at));
  let total = 0;
  for (const rule of rules) {
    const userId = await postingUser(rule);
    if (!userId) continue;
    const { rows: accounts } = await pool.query(
      'SELECT id, posting_schedule FROM social_accounts WHERE id = ANY($1) AND needs_reconnect_at IS NULL ORDER BY id',
      [rule.social_account_ids]
    );
    if (accounts.length === 0) continue;
    let fired = 0;
    for (const item of recent.filter((i) => ruleMatches(rule, i)).slice(0, MAX_AUTO_SHARES_PER_RULE_RUN)) {
      const made = await shareItem(rule, item, feed, accounts, userId, timezone);
      if (made) fired++;
      total += made;
    }
    if (fired) await pool.query('UPDATE feed_rules SET last_fired_at = now(), fired_count = fired_count + $2 WHERE id = $1', [rule.id, fired]);
  }
  return total;
}
