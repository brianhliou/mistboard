-- 246_weekly_email_deliveries.sql
-- One row per player per weekly issue, written before the provider is called.
-- The primary key is what makes an issue go out at most once to a player, across
-- passes and across instances. retry_at is set only when the provider definitely
-- refused the email: nothing went out, so a later pass may try again.
CREATE TABLE IF NOT EXISTS weekly_email_deliveries (
  issue_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reserved_at TIMESTAMPTZ NOT NULL,
  retry_at TIMESTAMPTZ,
  PRIMARY KEY (issue_id, user_id)
);

CREATE INDEX IF NOT EXISTS weekly_email_deliveries_user_idx
  ON weekly_email_deliveries (user_id);
