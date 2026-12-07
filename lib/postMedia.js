import path from 'node:path';
import { pool } from '../db/pool.js';
import { copyMedia, mediaUrl } from './storage.js';

// Copy a post's media files (so the daily cleanup job can't delete a file a live post still
// references) and attach them to the new post. Shared by the scheduler's next-occurrence clone
// and the duplicate-post route.
export async function cloneMedia(fromPostId, toPostId) {
  const { rows } = await pool.query(
    'SELECT url, media_type, alt_text, position FROM post_media WHERE post_id = $1 ORDER BY position',
    [fromPostId]
  );
  for (const m of rows) {
    let newName;
    try {
      newName = await copyMedia(path.basename(m.url));
    } catch {
      continue;
    }
    await pool.query(
      'INSERT INTO post_media (post_id, url, media_type, alt_text, position) VALUES ($1, $2, $3, $4, $5)',
      [toPostId, mediaUrl(newName), m.media_type, m.alt_text, m.position]
    );
  }
}
