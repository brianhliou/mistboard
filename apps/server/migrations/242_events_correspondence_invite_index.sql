-- migrate:no-transaction
-- #1466: the correspondence invite sweep (listExpiredCorrespondenceInvites,
-- every 60 s) filtered events with no usable index and read the whole table.
-- This partial index holds only correspondence room-created rows. Its WHERE is
-- the sweep's static predicate in the same expression text, so the planner can
-- prove the query implies it; keep the two in step (the persistent test
-- persistence-correspondence-invite-sweep-index fails if they drift).
-- CONCURRENTLY, so the build does not block event inserts (moves) in live
-- games; the runner runs this file outside its transaction. The DROP clears an
-- invalid index left by an interrupted build: the file is recorded only after
-- both statements succeed, so a rerun starts from the top.
DROP INDEX CONCURRENTLY IF EXISTS events_correspondence_invites_idx;

CREATE INDEX CONCURRENTLY IF NOT EXISTS events_correspondence_invites_idx
  ON events (((payload->>'at')::double precision), room_id)
  WHERE seq = 0
    AND type = 'room-created'
    AND (payload->'timeControl'->>'daysPerMove')::double precision > 0;
