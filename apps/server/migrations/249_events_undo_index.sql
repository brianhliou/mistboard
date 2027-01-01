-- migrate:no-transaction
-- "Did this game use undo" (usedUndo, persistence-counted-games.ts) looked for
-- a position-restored event in each game and, with no index on type, read every
-- stored event of the game to find none. The admin numbers ask it for every
-- game of the last 90 days, several times over, and stopped loading.
-- This partial index holds only the undo events. Its WHERE is usedUndo's
-- predicate in the same text, so the planner can use it; keep the two in step
-- (persistence-undo-index.test.ts fails if they drift).
-- CONCURRENTLY, so the build does not block event inserts (moves) in live
-- games; the DROP clears an invalid index left by an interrupted build.
DROP INDEX CONCURRENTLY IF EXISTS events_position_restored_idx;

CREATE INDEX CONCURRENTLY IF NOT EXISTS events_position_restored_idx
  ON events (room_id)
  WHERE type = 'position-restored';
