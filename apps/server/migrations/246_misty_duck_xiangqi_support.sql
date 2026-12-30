-- Misty plays Duck Xiangqi on her own engine, one level beside the
-- Fairy-Stockfish ladder. Keep in step with her engines map in
-- apps/server/src/first-party-bots.ts (first-party-bots-supported-specs.test.ts).
UPDATE bot_profiles
SET supported_game_spec_ids = array_append(supported_game_spec_ids, 'duck-xiangqi'),
    updated_at = now()
WHERE id = 'misty'
  AND NOT ('duck-xiangqi' = ANY (supported_game_spec_ids));
