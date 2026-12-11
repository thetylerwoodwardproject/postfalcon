import path from 'node:path';
import { pool } from '../db/pool.js';
import { copyMedia, mediaUrl, deleteMedia, storeUploadedFiles } from './storage.js';
import { logger } from './logger.js';

// The team's media library (migration 038). Files in it are their own copies, never shared with a
// post, so deleting a post or the 30-day media cleanup can't take a library file away, and removing
// a library item can't break a post that used it.

const mediaTypeOf = (mimetype) => (String(mimetype).startsWith('video/') ? 'video' : 'image');

// Keeps a copy of each already-stored file (multer-shaped: filename, originalname, mimetype, size)
// in the library. Best effort: a failure is logged and never fails the post that triggered it.
export async function addFilesToLibrary(userId, files, altTexts = []) {
  const added = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    try {
      const copy = await copyMedia(f.filename);
      const { rows } = await pool.query(
        `INSERT INTO media_library (user_id, url, media_type, name, alt_text, size_bytes)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [userId, mediaUrl(copy), mediaTypeOf(f.mimetype), String(f.originalname || f.filename).slice(0, 200), altTexts[i] || null, f.size ?? null]
      );
      added.push(rows[0]);
    } catch (err) {
      logger.error({ err }, 'could not add a file to the media library');
    }
  }
  return added;
}

// Library uploads go straight in: the staged multer file becomes the library's own file.
export async function addUploadsToLibrary(userId, files) {
  await storeUploadedFiles(files);
  const added = [];
  for (const f of files) {
    const { rows } = await pool.query(
      `INSERT INTO media_library (user_id, url, media_type, name, size_bytes)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [userId, mediaUrl(f.filename), mediaTypeOf(f.mimetype), String(f.originalname || f.filename).slice(0, 200), f.size ?? null]
    );
    added.push(rows[0]);
  }
  return added;
}

// Library items by id, in the order asked for, each as a fresh copy ready to attach to a post:
// { url, media_type, alt_text }. Throws a 400 for an id that doesn't exist.
export async function copyLibraryItems(ids, altTexts = []) {
  if (ids.length === 0) return [];
  const { rows } = await pool.query('SELECT * FROM media_library WHERE id = ANY($1)', [ids]);
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  const copies = [];
  try {
    for (let i = 0; i < ids.length; i++) {
      const item = byId.get(ids[i]);
      if (!item) throw Object.assign(new Error('That media library item no longer exists.'), { status: 400 });
      const name = await copyMedia(path.basename(item.url));
      copies.push({ filename: name, url: mediaUrl(name), media_type: item.media_type, alt_text: (altTexts[i] ?? '').trim() || item.alt_text || null });
    }
  } catch (err) {
    await Promise.all(copies.map((c) => deleteMedia(c.filename)));
    throw err;
  }
  return copies;
}
