-- 228_classical_time_class.sql
-- A Classical rating ladder (decided 2026-12-10, #1375). The 30+20 preset is
-- rated wherever live play is, and its games rate in their own 'classical' pool
-- per variant.
--
-- Same drop-and-re-add shape as 026 and 160: a CHECK cannot be extended in
-- place. Every stored row already satisfies the wider set.
-- bot_rating_snapshots (052) keeps its three-class CHECK: bot ratings come from
-- engine-vs-engine ladders, and none is run at a classical pace.

ALTER TABLE user_ratings
  DROP CONSTRAINT IF EXISTS user_ratings_time_class_check;

ALTER TABLE user_ratings
  ADD CONSTRAINT user_ratings_time_class_check
  CHECK (time_class IN ('bullet', 'blitz', 'rapid', 'classical', 'correspondence'));
