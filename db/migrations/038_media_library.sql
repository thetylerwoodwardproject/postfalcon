-- The media library: every photo or video that goes into a post is also kept here (as its own copy
-- of the file, so the daily post-media cleanup can't delete it), and can be attached to later posts.
-- Shared by the whole team, like posts; user_id only records who added it.
CREATE TABLE media_library (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  url TEXT NOT NULL,
  media_type TEXT NOT NULL CHECK (media_type IN ('image', 'video')),
  name TEXT NOT NULL,
  alt_text TEXT,
  size_bytes BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_media_library_created ON media_library (created_at DESC, id DESC);
