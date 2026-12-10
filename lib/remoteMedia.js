import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { uploadDir, MAX_UPLOAD_BYTES } from '../middleware/upload.js';
import { EXTENSIONS, mediaTypeForName } from './mediaTypes.js';

// Downloads media an API/MCP caller names by URL (media_urls on POST /api/v1/posts and
// POST /api/v1/posts/:id/media) into the same staging directory multer uses, and returns
// multer-shaped file objects so the rest of the upload path (storeUploadedFiles, post_media
// rows) can't tell the difference.
//
// The server makes the request, so it refuses anything that resolves to a private, loopback,
// link-local or otherwise non-public address: without that, a caller could point it at the
// host's own services or a cloud metadata endpoint. The check runs inside the socket's DNS
// lookup, so the address that was checked is the one connected to (no DNS-rebinding gap),
// and again for every redirect. MEDIA_URL_ALLOW_PRIVATE=true turns it off, for a self-hosted
// instance that pulls media from its own LAN (and the test suite, which serves from 127.0.0.1).

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 60_000;

export class RemoteMediaError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RemoteMediaError';
    this.status = 400;
  }
}

const blockedV4 = new net.BlockList();
for (const [addr, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]) {
  blockedV4.addSubnet(addr, prefix, 'ipv4');
}

const blockedV6 = new net.BlockList();
for (const [addr, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
]) {
  blockedV6.addSubnet(addr, prefix, 'ipv6');
}

export function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return !blockedV4.check(address, 'ipv4');
  if (family === 6) {
    // IPv4-mapped (::ffff:10.0.0.1) and the deprecated IPv4-compatible forms carry a v4 address.
    const mapped = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return isPublicAddress(mapped[1]);
    if (/^::ffff:/i.test(address)) return false;
    return !blockedV6.check(address, 'ipv6');
  }
  return false;
}

function allowPrivate() {
  return process.env.MEDIA_URL_ALLOW_PRIVATE === 'true';
}

function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const bad = addresses.find((a) => !isPublicAddress(a.address));
    if (bad) {
      return callback(new RemoteMediaError(`${hostname} is not a public address`));
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

function extensionFor(type, url) {
  if (EXTENSIONS[type]) return EXTENSIONS[type];
  const fromUrl = path.extname(url.pathname).toLowerCase();
  if (/^\.[a-z0-9]{1,10}$/.test(fromUrl)) return fromUrl;
  const sub = type.split('/')[1]?.replace(/[^a-z0-9]/g, '').slice(0, 10);
  return sub ? `.${sub}` : '.bin';
}

// Identifies the formats Postcaster accepts from a file's first bytes.
export function sniffMediaType(b) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.subarray(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return 'video/webm';
  if (b.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = b.subarray(8, 12).toString('latin1');
    if (brand === 'qt  ') return 'video/quicktime';
    if (brand === 'M4V ') return 'video/x-m4v';
    if (/^(heic|heix|mif1)/.test(brand)) return 'image/heic';
    if (brand === 'avif') return 'image/avif';
    return 'video/mp4';
  }
  return null;
}

// Also used by lib/linkPreview.js, with its own headers and a shorter timeout.
export function guardedGet(url, { headers = { 'User-Agent': 'Postcaster media fetcher', Accept: 'image/*,video/*,*/*;q=0.5' }, timeout = TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const req = client.get(
      url,
      {
        lookup: allowPrivate() ? undefined : guardedLookup,
        headers,
        timeout,
      },
      resolve
    );
    req.on('timeout', () => req.destroy(new RemoteMediaError(`Timed out fetching ${url.href}`)));
    req.on('error', reject);
  });
}

export function parseUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new RemoteMediaError(`Not a valid URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new RemoteMediaError(`Only http and https media URLs are supported: ${raw}`);
  }
  if (url.username || url.password) throw new RemoteMediaError('Media URLs cannot contain credentials');
  // An IP literal never goes through the lookup, so it's checked here.
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !allowPrivate() && !isPublicAddress(host)) {
    throw new RemoteMediaError(`${url.hostname} is not a public address`);
  }
  return url;
}

// Fetches one URL to the staging directory. Throws RemoteMediaError (status 400) for anything
// the caller got wrong: unreachable, not media, too large, a private address.
export async function downloadMedia(raw) {
  let url = parseUrl(raw);
  let res;
  for (let hop = 0; ; hop++) {
    try {
      res = await guardedGet(url);
    } catch (err) {
      if (err instanceof RemoteMediaError) throw err;
      throw new RemoteMediaError(`Couldn't fetch ${url.href}: ${err.code || err.message}`);
    }
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      if (hop >= MAX_REDIRECTS) throw new RemoteMediaError(`Too many redirects fetching ${raw}`);
      url = parseUrl(new URL(res.headers.location, url).href);
      continue;
    }
    break;
  }

  if (res.statusCode !== 200) {
    res.resume();
    throw new RemoteMediaError(`Couldn't fetch ${url.href}: the server answered ${res.statusCode}`);
  }

  let type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const isMedia = (t) => t.startsWith('image/') || t.startsWith('video/');
  // Download links (a Buzzsprout soundbite's, a CDN's signed URL) often have no extension and
  // answer application/octet-stream, so also try the Content-Disposition name, then the
  // file's own first bytes once it's on disk.
  let sniff = false;
  if (!isMedia(type)) {
    const disposition = String(res.headers['content-disposition'] || '');
    const named = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
    const guess = mediaTypeForName(url.pathname) || (named && mediaTypeForName(decodeURIComponent(named[1])));
    if (guess) type = guess;
    else if (!type || type === 'application/octet-stream' || type === 'binary/octet-stream') sniff = true;
  }
  if (!isMedia(type) && !sniff) {
    res.resume();
    throw new RemoteMediaError(`${url.href} is not an image or video (${type || 'no content type'})`);
  }
  const declared = Number(res.headers['content-length']);
  if (declared > MAX_UPLOAD_BYTES) {
    res.resume();
    throw new RemoteMediaError(`${url.href} is larger than the ${MAX_UPLOAD_BYTES / 1024 / 1024}MB limit`);
  }

  let filename = `${crypto.randomUUID()}${sniff ? '.tmp' : extensionFor(type, url)}`;
  let filePath = path.join(uploadDir, filename);
  let size = 0;
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) {
        cb(new RemoteMediaError(`${url.href} is larger than the ${MAX_UPLOAD_BYTES / 1024 / 1024}MB limit`));
        return;
      }
      cb(null, chunk);
    },
  });
  try {
    await pipeline(res, counter, fs.createWriteStream(filePath));
  } catch (err) {
    await fs.promises.unlink(filePath).catch(() => {});
    if (err instanceof RemoteMediaError) throw err;
    throw new RemoteMediaError(`Couldn't fetch ${url.href}: ${err.code || err.message}`);
  }
  if (size === 0) {
    await fs.promises.unlink(filePath).catch(() => {});
    throw new RemoteMediaError(`${url.href} returned an empty file`);
  }

  if (sniff) {
    const head = Buffer.alloc(16);
    const fh = await fs.promises.open(filePath, 'r');
    try {
      await fh.read(head, 0, 16, 0);
    } finally {
      await fh.close();
    }
    const sniffed = sniffMediaType(head);
    if (!sniffed) {
      await fs.promises.unlink(filePath).catch(() => {});
      throw new RemoteMediaError(`${url.href} is not an image or video (${type || 'no content type'})`);
    }
    type = sniffed;
    filename = `${crypto.randomUUID()}${EXTENSIONS[type]}`;
    const renamed = path.join(uploadDir, filename);
    await fs.promises.rename(filePath, renamed);
    filePath = renamed;
  }

  return {
    fieldname: 'media_urls',
    originalname: path.basename(url.pathname) || filename,
    filename,
    path: filePath,
    mimetype: type,
    size,
  };
}

// All or nothing, like storeUploadedFiles(): if one URL fails, the ones already downloaded
// are removed again.
export async function downloadAllMedia(urls) {
  const files = [];
  try {
    for (const url of urls) files.push(await downloadMedia(url));
  } catch (err) {
    await discardStagedFiles(files);
    throw err;
  }
  return files;
}

// Removes staged (multer or downloaded) files of a request that was turned down.
export async function discardStagedFiles(files) {
  await Promise.all((files || []).map((f) => fs.promises.unlink(f.path).catch(() => {})));
}
