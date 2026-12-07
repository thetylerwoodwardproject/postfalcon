import os from 'node:os';
import { pool } from '../db/pool.js';
import { setupChecks, schedulerStatus, publishingHealth } from './adminStatus.js';
import { listServerErrors } from './errorLog.js';
import { activeAlerts } from './alerts.js';
import { appVersion, runningCommit, pendingMigrations } from './version.js';
import { readInstanceSettings } from './instanceSettings.js';
import { getSignupMode } from './signups.js';

// Admin -> Activity -> "Download diagnostics": one JSON file an admin can hand to someone helping
// troubleshoot. It carries what's needed to see why things failed (errors, failed posts with their
// platform messages, setup problems) and leaves out what isn't: no post text, no email addresses,
// no tokens or keys. Free text that came from a platform or an exception is run through redact()
// anyway, since error bodies sometimes echo a credential.

const PATTERNS = [
  [/\b(pf|pfo|pfr)_[A-Za-z0-9_-]{16,}\b/g, '$1_[redacted]'],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[redacted]'],
  [/((?:access|refresh|id)_token|client_secret|password|app_password|api[_-]?key|token)(["']?\s*[:=]\s*["']?)[^\s"'&,}]{6,}/gi, '$1$2[redacted]'],
  [/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '[email]'],
];

export function redact(text) {
  if (text === null || text === undefined) return text;
  let out = String(text);
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return out;
}

const clip = (text, n) => {
  const t = redact(text);
  return t && t.length > n ? `${t.slice(0, n)}…` : t;
};

export async function buildDiagnostics({ days = 7 } = {}) {
  const since = new Date(Date.now() - days * 86400000);
  const settled = async (load) => {
    try {
      return await load();
    } catch (err) {
      return { error: redact(err.message) };
    }
  };

  const [version, commit, pending, setup, scheduler, publishing, alerts, errors, failed, accounts, settings] = await Promise.all([
    settled(appVersion),
    settled(runningCommit),
    settled(pendingMigrations),
    settled(setupChecks),
    settled(schedulerStatus),
    settled(publishingHealth),
    settled(activeAlerts),
    settled(() => listServerErrors({ limit: 200 })),
    settled(async () =>
      (
        await pool.query(
          `SELECT p.id, p.updated_at, p.scheduled_for, p.status, p.error_message, p.repeat_interval IS NOT NULL AS repeats,
                  sa.id AS account_id, sa.platform, sa.display_name,
                  (SELECT COUNT(*)::int FROM post_media m WHERE m.post_id = p.id) AS media_count,
                  (SELECT string_agg(DISTINCT m.media_type, ',') FROM post_media m WHERE m.post_id = p.id) AS media_types
           FROM posts p JOIN social_accounts sa ON sa.id = p.social_account_id
           WHERE p.status = 'failed' AND p.updated_at > $1
           ORDER BY p.updated_at DESC LIMIT 200`,
          [since]
        )
      ).rows
    ),
    settled(async () =>
      (
        await pool.query(
          `SELECT id, platform, display_name, needs_reconnect_at, reconnect_reason, token_expires_at,
                  (avatar_url IS NOT NULL) AS has_avatar
           FROM social_accounts ORDER BY platform, id`
        )
      ).rows
    ),
    settled(async () => ({ ...(await readInstanceSettings()), signupMode: await getSignupMode() })),
  ]);

  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    generated_at: new Date().toISOString(),
    window_days: days,
    app: {
      version,
      commit,
      pending_migrations: pending,
      node: process.version,
      platform: `${os.type()} ${os.release()}`,
      uptime_seconds: Math.round(process.uptime()),
      node_env: process.env.NODE_ENV || null,
      base_url: process.env.BASE_URL || null,
    },
    instance_settings: settings && !settings.error ? { timezone: settings.timezone, signup_mode: settings.signupMode, public_site: settings.publicSite } : settings,
    setup_checks: setup?.checks ? { checks: setup.checks.map((c) => ({ ...c, detail: clip(c.detail, 400) })), platforms: setup.platforms } : setup,
    scheduler,
    alerts: Array.isArray(alerts) ? alerts.map((a) => ({ ...a, detail: clip(a.detail, 400) })) : alerts,
    publishing_last_24h: publishing?.byPlatform ? { by_platform: publishing.byPlatform } : publishing,
    accounts: Array.isArray(accounts) ? accounts.map((a) => ({ ...a, reconnect_reason: clip(a.reconnect_reason, 300) })) : accounts,
    failed_posts: Array.isArray(failed) ? failed.map((p) => ({ ...p, error_message: clip(p.error_message, 1000) })) : failed,
    server_errors: Array.isArray(errors)
      ? errors.map((e) => ({
          at: e.created_at,
          message: clip(e.message, 500),
          type: e.error_type,
          error: clip(e.error_message, 1000),
          method: e.method,
          url: clip(e.url, 300),
          stack: clip(e.stack, 3000),
        }))
      : errors,
    counts: { failed_posts: list(failed).length, server_errors: list(errors).length, accounts: list(accounts).length },
  };
}
