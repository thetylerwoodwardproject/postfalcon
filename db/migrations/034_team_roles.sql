-- One shared team per server. Posts, connected accounts and webhooks belong to the team;
-- their user_id now only records who created them. What each person may do comes from their
-- role: viewer (read only), editor (write, schedule, publish), manager (also connects
-- accounts, webhooks and manages editors/viewers and invites). Admins keep users.is_admin
-- and can do everything, so role only matters while is_admin is false.
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'viewer'
  CHECK (role IN ('viewer', 'editor', 'manager'));

-- Everyone already here could post before; they keep that.
UPDATE users SET role = 'editor';

-- Invite links say which role the new account gets.
ALTER TABLE invites ADD COLUMN role TEXT NOT NULL DEFAULT 'editor'
  CHECK (role IN ('viewer', 'editor', 'manager'));

-- Two people may have connected the same social account separately. Now that accounts are
-- shared, keep the most recently connected copy (the freshest token), move the other copies'
-- posts onto it, then drop the copies.
CREATE TEMP TABLE social_account_dupes ON COMMIT DROP AS
SELECT id, keep_id FROM (
  SELECT id,
         first_value(id) OVER (PARTITION BY platform, external_account_id ORDER BY created_at DESC, id DESC) AS keep_id
  FROM social_accounts
  WHERE external_account_id IS NOT NULL
) ranked
WHERE id <> keep_id;

UPDATE posts SET social_account_id = d.keep_id FROM social_account_dupes d WHERE posts.social_account_id = d.id;
DELETE FROM social_accounts WHERE id IN (SELECT id FROM social_account_dupes);

ALTER TABLE social_accounts DROP CONSTRAINT social_accounts_user_id_platform_external_account_id_key;
ALTER TABLE social_accounts ADD CONSTRAINT social_accounts_platform_external_account_id_key
  UNIQUE (platform, external_account_id);
