-- The fair-play scorer's admin switch and the analysis queue's wait record
-- (decided 2026-12-13: build the monitoring before the scorer is switched on).
--
-- fair_play_switch holds one row: what the scorer does on its next tick.
--   off     nothing runs (the default, and what a missing row means);
--   timing  timing signals only, no engine analysis is queued;
--   full    timing, then engine agreement through the analysis queue.
-- Only admins read or change it (routes/fair-play-admin.ts). The env var
-- MISTBOARD_FAIR_PLAY_SCORER=off stays a hard kill above it: the scorer never
-- starts, whatever this row says.
--
-- on_since is when it last went from off to timing or full; the Flagged tab's
-- summary compares player analysis waits after it with the 7 days before.
CREATE TABLE fair_play_switch (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  mode TEXT NOT NULL CHECK (mode IN ('off', 'timing', 'full')),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  changed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  on_since TIMESTAMPTZ
);

-- One row per analysis job the in-memory queue ran or gave up, written as it
-- finishes. Before this the queue's wait and run times went only to PostHog
-- and the log, so there is no record before this migration ships. requester is
-- who asked ('player', 'fair_play' or 'system'), never an account id.
CREATE TABLE analysis_job_waits (
  id BIGSERIAL PRIMARY KEY,
  variant TEXT NOT NULL,
  kind TEXT NOT NULL,
  lane TEXT NOT NULL,
  requester TEXT NOT NULL CHECK (requester IN ('player', 'fair_play', 'system')),
  outcome TEXT NOT NULL,
  enqueued_at TIMESTAMPTZ NOT NULL,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ NOT NULL,
  wait_ms INTEGER,
  run_ms INTEGER
);

CREATE INDEX analysis_job_waits_finished_idx ON analysis_job_waits (finished_at);
