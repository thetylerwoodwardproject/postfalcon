import { pool } from '../db/pool.js';
import { getSignupMode } from './signups.js';
import { pendingMigrations } from './version.js';
import { schedulerHeartbeat } from './schedulerHeartbeat.js';
import { mediaUsage, s3Enabled } from './storage.js';
import { PLATFORMS as PLATFORMS_REGISTRY, PLATFORM_IDS, isPlatformEnabled, platformCredentialsReady } from './platforms.js';
import { listLocalBackups } from './backup.js';
import { aiKey, envKey } from './ai.js';

// The data behind the admin Overview page (views/admin-overview.ejs): setup warnings, publishing
// health and storage. Read-only. Nothing here returns a secret value — only
// whether a setting is present, or which mode it implies.

function isSet(value) {
  return Boolean(value && value.trim() && value.trim() !== 'change-me' && !value.includes('change-me'));
}


// level: 'error' (broken — fix it), 'warn' (temporary or test setting — fix before real
// customers), 'ok'. Ordered worst first by the caller.
export async function setupChecks() {
  const checks = [];
  const add = (level, title, detail) => checks.push({ level, title, detail });
  const env = process.env;

  if (env.NODE_ENV !== 'production') add('warn', 'Not running in production mode', 'NODE_ENV is not "production": cookies aren\'t marked secure.');
  if (!isSet(env.SESSION_SECRET) || env.SESSION_SECRET.trim().length < 16) {
    add('error', 'SESSION_SECRET is weak', 'Replace it with a long random string (openssl rand -hex 32), then restart. Everyone will be signed out once.');
  }
  if (!/^https:\/\//.test(env.BASE_URL || '')) add('error', 'BASE_URL is not https', `OAuth callbacks and media links use BASE_URL (${env.BASE_URL || 'unset'}).`);

  if (/sandbox/i.test(env.PINTEREST_API_BASE || '')) {
    add('warn', 'Pinterest is using the API sandbox', 'Pins go to the sandbox, not real boards. Remove PINTEREST_API_BASE once Standard access is approved.');
  }
  if (isSet(env.PINTEREST_SANDBOX_TOKEN)) {
    add('warn', 'Pinterest sandbox token is set', 'Every Pin uses the developer token. Remove PINTEREST_SANDBOX_TOKEN once Standard access is approved, then reconnect.');
  }

  const pending = await pendingMigrations();
  if (pending.length) {
    add(
      'error',
      'Database changes not applied',
      `${pending.join(', ')}. Run npm run migrate (Docker does this when the app starts), then restart.`
    );
  }

  const backups = await listLocalBackups();
  const newest = backups[0];
  if (!newest) {
    add('error', 'No database backup yet', 'Run npm run backup on the server once (it then runs nightly at 03:30).');
  } else if (Date.now() - newest.at.getTime() > 2 * 86400000) {
    add('error', 'Database backups have stopped', `Newest is from ${newest.at.toISOString().slice(0, 10)}. Check the logs for "database backup failed".`);
  } else {
    add('ok', 'Database is backed up', `Newest ${newest.at.toISOString().slice(0, 16).replace('T', ' ')} UTC${s3Enabled() ? ', also copied to the bucket' : ' (server disk only)'}.`);
  }

  if (isSet(env.S3_QUOTA_GB) && parseQuotaGb(env.S3_QUOTA_GB) === null) {
    add('warn', "S3_QUOTA_GB isn't a size", `It's "${String(env.S3_QUOTA_GB).slice(0, 40)}". Use a plain number of GB with no unit, like S3_QUOTA_GB=250, then restart.`);
  }

  if (!envKey() && !(await aiKey())) add('ok', 'AI assistant is off', 'Optional. Add an Anthropic key in Admin → Settings (or ANTHROPIC_API_KEY) to turn on writing help in the composer.');

  const smtp = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS'].every((k) => isSet(env[k]));
  if (!smtp) {
    add(
      'warn',
      'Email is not configured',
      'SMTP_* is incomplete: verification and password-reset emails are only logged, never sent.'
    );
  }
  if (!s3Enabled()) add('ok', 'Media is stored on the server disk', 'S3_BUCKET is unset.');

  // Live platforms, whether each is switched on (admin Platforms page) and has its app credentials.
  const platforms = PLATFORM_IDS.filter((id) => PLATFORMS_REGISTRY[id].status === 'live').map((id) => ({
    name: PLATFORMS_REGISTRY[id].label,
    enabled: isPlatformEnabled(id),
    configured: platformCredentialsReady(id),
  }));
  const waiting = platforms.filter((p) => p.enabled && !p.configured).map((p) => p.name);
  if (waiting.length) {
    add(
      'warn',
      `Hidden until their app keys are set: ${waiting.join(', ')}`,
      'Switched on, but not offered to users until their keys are in .env. Admin → Platforms → "How to set up" has the steps; or switch them off.'
    );
  }

  if ((await getSignupMode()) === 'open') {
    add(
      'warn',
      'Anyone can sign up',
      'Fine on a private network. On a public address, choose invite-only or closed in Admin → Members → Sign-ups.'
    );
  }

  const order = { error: 0, warn: 1, ok: 2 };
  checks.sort((a, b) => order[a.level] - order[b.level]);
  return { checks, platforms };
}

export async function schedulerStatus() {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS overdue, MIN(scheduled_for) AS oldest
     FROM posts WHERE status = 'scheduled' AND scheduled_for < now() - interval '5 minutes'`
  );
  const { rows: stuck } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM posts WHERE status = 'posting' AND updated_at < now() - interval '15 minutes'`
  );
  return {
    ...schedulerHeartbeat,
    overduePosts: rows[0].overdue,
    oldestOverdue: rows[0].oldest,
    stuckPosting: stuck[0].n,
  };
}

export async function publishingHealth() {
  const [byPlatform, recentFailures, reconnect] = await Promise.all([
    pool.query(
      `SELECT sa.platform,
              COUNT(*) FILTER (WHERE p.status = 'posted' AND p.posted_at > now() - interval '24 hours')::int AS posted,
              COUNT(*) FILTER (WHERE p.status = 'failed' AND p.updated_at > now() - interval '24 hours')::int AS failed
       FROM posts p JOIN social_accounts sa ON sa.id = p.social_account_id
       WHERE p.updated_at > now() - interval '24 hours'
       GROUP BY sa.platform ORDER BY failed DESC, posted DESC`
    ),
    pool.query(
      `SELECT p.id, p.updated_at, p.error_message, sa.platform, sa.display_name, u.email
       FROM posts p JOIN social_accounts sa ON sa.id = p.social_account_id JOIN users u ON u.id = p.user_id
       WHERE p.status = 'failed' AND p.updated_at > now() - interval '24 hours'
       ORDER BY p.updated_at DESC LIMIT 25`
    ),
    pool.query(
      `SELECT sa.id, sa.platform, sa.display_name, sa.needs_reconnect_at, sa.reconnect_reason, u.email
       FROM social_accounts sa JOIN users u ON u.id = sa.user_id
       WHERE sa.needs_reconnect_at IS NOT NULL ORDER BY sa.needs_reconnect_at DESC LIMIT 50`
    ),
  ]);
  return { byPlatform: byPlatform.rows, recentFailures: recentFailures.rows, needsReconnect: reconnect.rows };
}

export async function storageStatus() {
  const usage = await mediaUsage();
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM post_media');
  return {
    ...usage,
    mediaRows: rows[0].n,
    retentionDays: Number(process.env.MEDIA_RETENTION_DAYS) || 30,
    bucketQuotaBytes: bucketQuotaBytes(),
  };
}

// The S3 API can't report a bucket's quota, so the admin says what their plan includes
// (S3_QUOTA_GB, a plain number of GB, e.g. 250 for Linode's $5 plan). Unset or unreadable (such
// as "250GB"): no percentage is shown, and an unreadable value is flagged in the setup checks.
export function parseQuotaGb(value) {
  const gb = Number(String(value ?? '').trim());
  return Number.isFinite(gb) && gb > 0 ? gb : null;
}

export function bucketQuotaBytes() {
  const gb = parseQuotaGb(process.env.S3_QUOTA_GB);
  return gb === null ? null : gb * 1024 ** 3;
}
