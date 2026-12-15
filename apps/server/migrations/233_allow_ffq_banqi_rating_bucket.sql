-- 233_allow_ffq_banqi_rating_bucket.sql
-- Add the Fanfanqi pool (rated from 2026-12-12), preserving every historical
-- rating bucket. Live human PvP and rated correspondence in its own pool,
-- separate from plain banqi.

ALTER TABLE user_ratings
  DROP CONSTRAINT IF EXISTS user_ratings_variant_check;

ALTER TABLE user_ratings
  ADD CONSTRAINT user_ratings_variant_check
  CHECK (variant IN ('fog', 'fog_draft960', 'dark_mini_xiangqi', 'drop_mini_xiangqi', 'dark_xiangqi', 'crossroads_chess_open', 'crossroads_chess', 'jieqi', 'banqi', 'reveal_chess', 'dark_shogi', 'dark_crazyhouse', 'kriegspiel', 'jungle', 'jungle_flip', 'fortress_xiangqi', 'xiangqi', 'duck_xiangqi', 'atomic_xiangqi', 'crazyhouse_xiangqi', 'xiangqi_mahjong', 'gomoku', 'three_kingdoms_banqi', 'chinese_checkers', 'go', 'ffq_banqi'));
