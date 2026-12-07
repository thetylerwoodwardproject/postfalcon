-- Pixelfed (Mastodon-compatible API, lib/platforms/pixelfed.js) and Lemmy (lib/platforms/lemmy.js)
-- get real adapters. Pixelfed reuses mastodon_apps for its per-server OAuth app registration.
ALTER TABLE social_accounts DROP CONSTRAINT IF EXISTS social_accounts_platform_check;

ALTER TABLE social_accounts ADD CONSTRAINT social_accounts_platform_check CHECK (
  platform IN (
    'facebook', 'instagram', 'mastodon',
    'youtube', 'tiktok', 'telegram', 'bluesky', 'threads',
    'pinterest', 'linkedin', 'reddit', 'google_business',
    'twitter', 'x', 'pixelfed', 'lemmy'
  )
);
