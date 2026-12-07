-- A channel's posting schedule, like Buffer's: the days and times it posts at each week, as
-- [{"day": 0-6 (Sunday = 0), "time": "HH:MM"}] in the team timezone (instance setting
-- "timezone"). A post can take the next free slot ("queue") instead of a hand-picked time.
ALTER TABLE social_accounts ADD COLUMN posting_schedule JSONB NOT NULL DEFAULT '[]'::jsonb;
