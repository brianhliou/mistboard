-- 226_allow_go_rating_bucket.sql
-- Add the Go pool (#1231), preserving every historical rating bucket.
-- Live human PvP and rated correspondence on Go 9x9; the pool stays off public
-- rating surfaces while the spec is hidden (rating-buckets.ts PRIVATE_RATING_POOLS).

ALTER TABLE user_ratings
  DROP CONSTRAINT IF EXISTS user_ratings_variant_check;

ALTER TABLE user_ratings
  ADD CONSTRAINT user_ratings_variant_check
  CHECK (variant IN ('fog', 'fog_draft960', 'dark_mini_xiangqi', 'drop_mini_xiangqi', 'dark_xiangqi', 'crossroads_chess_open', 'crossroads_chess', 'jieqi', 'banqi', 'reveal_chess', 'dark_shogi', 'dark_crazyhouse', 'kriegspiel', 'jungle', 'jungle_flip', 'fortress_xiangqi', 'xiangqi', 'duck_xiangqi', 'atomic_xiangqi', 'crazyhouse_xiangqi', 'xiangqi_mahjong', 'gomoku', 'three_kingdoms_banqi', 'chinese_checkers', 'go'));
