-- Nightly fair-play scan reports (#1459). The scan files a report into the
-- same admin queue as a player's report (migration 232), with no reporter and
-- the signal that tripped it. A report is a prompt for a person to judge:
-- nothing reads this column to lock an account or change a rating.
--
--   overlapping_games  three or more live games at the same time
--   fast_moves         median think time under the human floor over enough
--                      moves, in variants with no premove
--   fast_puzzles       puzzle solves faster than a person can read the board
ALTER TABLE player_reports
  ADD COLUMN signal TEXT CHECK (
    signal IS NULL OR signal IN ('overlapping_games', 'fast_moves', 'fast_puzzles')
  );

-- One open scan report per account and signal: a second night's finding waits
-- behind the first until an admin closes it.
CREATE UNIQUE INDEX player_reports_one_open_signal
  ON player_reports (reported_id, signal) WHERE status = 'open' AND signal IS NOT NULL;
