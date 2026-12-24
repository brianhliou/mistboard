-- migrate:no-transaction
-- 244_puzzle_quality_guest_import.sql
-- A guest who registers brings the last day's puzzles with them: solves and
-- misses the server graded while they were signed out count toward the new
-- account's puzzle rating (importGuestPuzzleAttempts).
--
--   attempt_rated  set by the server the first time /attempt or /reveal grades
--                  this session, to the rated choice that request carried. NULL
--                  is a session no trainer request graded: Streak and Storm
--                  puzzles, puzzles only opened, and every row before this
--                  migration. Those are never imported.
--   claimed_at     when an account imported this session. One guest puzzle is
--                  claimed once, by one account. It is a time and not an
--                  account id, so nothing here links a browser to an account,
--                  and user_id stays NULL so /metrics still counts the solver
--                  once, as the guest browser they were.
--
-- Both are nullable with no default, so adding them rewrites nothing and code
-- that does not know them keeps working. The import reads one browser's rows;
-- the index is built CONCURRENTLY so it does not block puzzle writes. The DROP
-- clears an invalid index left by an interrupted build.
ALTER TABLE puzzle_quality_sessions
  ADD COLUMN IF NOT EXISTS attempt_rated BOOLEAN,
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;

DROP INDEX CONCURRENTLY IF EXISTS puzzle_quality_sessions_device_idx;

CREATE INDEX CONCURRENTLY IF NOT EXISTS puzzle_quality_sessions_device_idx
  ON puzzle_quality_sessions (device_id, viewed_at)
  WHERE device_id IS NOT NULL;
