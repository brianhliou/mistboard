-- 229_go_bot_profiles.sql
-- Bot profiles for Go 9x9 (#1231), levels 1 to 8, named as their live seats
-- read ("Go Bot Level N", go-bot.ts). Levels 1 to 3 are Mistboard's own search;
-- 4 to 8 ask KataGo.
--
-- Public discovery and play still need the spec's publicSurface and the launch
-- flag: while the spec is hidden, routes/bots.ts leaves these bots with no play
-- option, so /api/bots and /bot/:id omit them. Bot games are casual only: no
-- rating snapshots are seeded and no ladder is published.
INSERT INTO bot_profiles
  (id, display_name, bio, active_engine_id, default_game_spec_id,
   supported_game_spec_ids, play_initial_ms, play_increment_ms, visibility)
SELECT
  'go-bot-level-' || level,
  'Go Bot Level ' || level,
  CASE
    WHEN level <= 3 THEN
      'Mistboard''s own search bot, playing 9x9 Go at level ' || level || ' of 8.'
    WHEN level <= 5 THEN
      'KataGo''s human-style model, playing 9x9 Go at level ' || level || ' of 8.'
    ELSE
      'KataGo, playing 9x9 Go at level ' || level || ' of 8.'
  END,
  'go-bot-level-' || level,
  'go',
  ARRAY['go'],
  300000,
  5000,
  'public'
FROM generate_series(1, 8) AS levels(level)
ON CONFLICT (id) DO UPDATE SET
  display_name = EXCLUDED.display_name,
  bio = EXCLUDED.bio,
  active_engine_id = EXCLUDED.active_engine_id,
  default_game_spec_id = EXCLUDED.default_game_spec_id,
  supported_game_spec_ids = EXCLUDED.supported_game_spec_ids,
  play_initial_ms = EXCLUDED.play_initial_ms,
  play_increment_ms = EXCLUDED.play_increment_ms,
  visibility = EXCLUDED.visibility,
  updated_at = now();

-- Earlier playtest games stored the bot as an engine-version subject. Keep the
-- engine attribution while moving those seats onto the new profiles, as
-- migration 217 did for Chinese checkers. EvE seats stay engine subjects.
UPDATE game_participants AS participant
SET subject_type = 'bot',
    engine_id = participant.subject_id
FROM games
WHERE games.room_id = participant.game_id
  AND games.variant = 'go'
  AND games.mode = 'pve'
  AND participant.subject_type = 'engine-version'
  AND participant.subject_id ~ '^go-bot-level-[1-8]$';
