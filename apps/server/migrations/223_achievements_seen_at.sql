-- 223_achievements_seen_at.sql
-- Notification-bell watermark for newly earned achievements (bot ladders and
-- other awards). Existing accounts start at now() so backfilled or prior
-- awards never flood the bell on rollout.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS achievements_seen_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS user_achievements_user_awarded_idx
  ON user_achievements (user_id, awarded_at DESC);
