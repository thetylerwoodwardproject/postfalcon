import { pool } from '../db/pool.js';
import { logger } from './logger.js';
import { getAdapter, PLATFORM_IDS, isPlatformPaused } from './platforms.js';

// Daily avatar resync for every account whose adapter exports fetchAvatar(account): pictures
// change, and some links (TikTok's signed CDN URLs) expire within days. A lookup that fails or
// finds no picture leaves the stored one alone, so a bad day never blanks an avatar. Same
// per-account isolation as the other refreshes.
export async function refreshAvatars() {
  const platforms = PLATFORM_IDS.filter((id) => getAdapter(id)?.fetchAvatar && !isPlatformPaused(id));
  if (platforms.length === 0) return { checked: 0, updated: 0, failed: 0 };
  const { rows: accounts } = await pool.query(
    `SELECT id, platform, external_account_id, access_token, refresh_token, token_expires_at, metadata, avatar_url
     FROM social_accounts WHERE platform = ANY($1) ORDER BY id`,
    [platforms]
  );

  let updated = 0;
  let failed = 0;
  for (const account of accounts) {
    try {
      const url = await getAdapter(account.platform).fetchAvatar(account);
      if (url && url !== account.avatar_url) {
        await pool.query('UPDATE social_accounts SET avatar_url = $2 WHERE id = $1', [account.id, url]);
        updated++;
      }
    } catch (err) {
      failed++;
      logger.warn({ err, socialAccountId: account.id, platform: account.platform }, 'avatar refresh failed');
    }
  }
  return { checked: accounts.length, updated, failed };
}
