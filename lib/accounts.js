import path from 'node:path';
import { pool } from '../db/pool.js';
import { deleteMedia } from './storage.js';

// Deleting an account, shared by the user's own "Delete account" (routes/auth.js) and an
// admin's (routes/admin.js) so the two can't drift apart.
//
// Posts, connected accounts and webhooks are the team's (lib/roles.js), so they're handed to
// whoever's left, admins first, longest-serving first, before the row goes. Only the last
// account on the server takes them with it (everything cascades) along with the media files.
// `beforeDelete(email)` runs before the row goes, for records that must be written while the
// user still exists (auth_events/product_events reference it). Returns the deleted account's
// email, or null if there was no such account.

export async function deleteUserAccount(userId, { beforeDelete } = {}) {
  const { rows } = await pool.query('SELECT email FROM users WHERE id = $1', [userId]);
  if (rows.length === 0) return null;
  const { email } = rows[0];

  if (beforeDelete) await beforeDelete(email);
  const { rows: heirs } = await pool.query(
    'SELECT id FROM users WHERE id <> $1 ORDER BY is_admin DESC, created_at, id LIMIT 1',
    [userId]
  );
  let media;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (heirs[0]) {
      for (const table of ['posts', 'social_accounts', 'webhooks']) {
        await client.query(`UPDATE ${table} SET user_id = $2 WHERE user_id = $1`, [userId, heirs[0].id]);
      }
    }
    media = await client.query(
      'SELECT pm.url FROM post_media pm JOIN posts p ON p.id = pm.post_id WHERE p.user_id = $1',
      [userId]
    );
    await client.query('DELETE FROM users WHERE id = $1', [userId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  await Promise.all(media.rows.map((row) => deleteMedia(path.basename(row.url))));
  return email;
}
