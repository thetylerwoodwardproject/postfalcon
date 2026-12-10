-- RSS / Atom / JSON feeds the team follows (lib/feeds.js). Items are ingested on a schedule
-- and can be shared as posts by hand or by auto-share rules. Feeds, items and rules belong to
-- the team; created_by only records who added them.
CREATE TABLE feeds (
  id BIGSERIAL PRIMARY KEY,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  url TEXT NOT NULL UNIQUE,
  site_url TEXT,
  title TEXT NOT NULL DEFAULT '',
  -- A name the team picked; shown in place of the feed's own title when set.
  name TEXT,
  description TEXT,
  -- Media name of the site's icon, kept on our own storage (served at /uploads/<name>).
  favicon TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}',
  active BOOLEAN NOT NULL DEFAULT true,
  check_every_minutes INT NOT NULL DEFAULT 60 CHECK (check_every_minutes BETWEEN 15 AND 10080),
  last_checked_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  last_error TEXT,
  error_count INT NOT NULL DEFAULT 0,
  etag TEXT,
  last_modified TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE feed_items (
  id BIGSERIAL PRIMARY KEY,
  feed_id BIGINT NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
  guid TEXT NOT NULL,
  url TEXT,
  title TEXT NOT NULL DEFAULT '',
  summary TEXT,
  image_url TEXT,
  author TEXT,
  categories TEXT[] NOT NULL DEFAULT '{}',
  audio_url TEXT,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (feed_id, guid)
);

CREATE INDEX idx_feed_items_feed ON feed_items (feed_id, published_at DESC, id DESC);
CREATE INDEX idx_feed_items_recent ON feed_items (published_at DESC, id DESC);

-- Auto-share: when a new item turns up in the feed and matches, it becomes posts on the chosen
-- channels. Empty keywords = every new item.
CREATE TABLE feed_rules (
  id BIGSERIAL PRIMARY KEY,
  feed_id BIGINT NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL DEFAULT '',
  keywords TEXT[] NOT NULL DEFAULT '{}',
  exclude_keywords TEXT[] NOT NULL DEFAULT '{}',
  social_account_ids BIGINT[] NOT NULL DEFAULT '{}',
  action TEXT NOT NULL DEFAULT 'draft' CHECK (action IN ('draft', 'queue', 'now')),
  template TEXT NOT NULL DEFAULT E'{title}\n\n{url}',
  active BOOLEAN NOT NULL DEFAULT true,
  last_fired_at TIMESTAMPTZ,
  fired_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_feed_rules_feed ON feed_rules (feed_id);

-- Which feed item a post was made from (by hand in the composer, or by a rule).
ALTER TABLE posts ADD COLUMN feed_item_id BIGINT REFERENCES feed_items(id) ON DELETE SET NULL;
ALTER TABLE posts ADD COLUMN feed_rule_id BIGINT REFERENCES feed_rules(id) ON DELETE SET NULL;
CREATE INDEX idx_posts_feed_item ON posts (feed_item_id) WHERE feed_item_id IS NOT NULL;
