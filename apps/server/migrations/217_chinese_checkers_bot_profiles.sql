-- 217_chinese_checkers_bot_profiles.sql
-- Bot profiles for the two-player Chinese checkers bot (#1232), levels 1 to 7.
--
-- The bot is Mistboard's own search. Its live seats already read "Bot Level N"
-- (chinese-checkers-tenant.ts), so the profiles keep that name. Level 8 is a
-- known engine id reserved for a later bot and gets no profile.
--
-- Public discovery and play still need the spec's publicSurface and the launch
-- flag: while the spec is hidden, routes/bots.ts leaves these bots with no play
-- option, so /api/bots and /bot/:id omit them. Casual only: no rating
-- snapshots are seeded and no ladder is published.
INSERT INTO bot_profiles
  (id, display_name, bio, active_engine_id, default_game_spec_id,
   supported_game_spec_ids, play_initial_ms, play_increment_ms, visibility)
SELECT
  'chinese-checkers-level-' || level,
  'Bot Level ' || level,
  'Mistboard''s own search bot, playing two-player Chinese checkers at level ' || level || ' of 7.',
  'chinese-checkers-level-' || level,
  'chinese-checkers',
  ARRAY['chinese-checkers'],
  300000,
  5000,
  'public'
FROM generate_series(1, 7) AS levels(level)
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
-- migration 191 did for Rapfi. Level 8 and EvE seats stay engine subjects.
UPDATE game_participants AS participant
SET subject_type = 'bot',
    engine_id = participant.subject_id
FROM games
WHERE games.room_id = participant.game_id
  AND games.variant = 'chinese-checkers'
  AND games.mode = 'pve'
  AND participant.subject_type = 'engine-version'
  AND participant.subject_id ~ '^chinese-checkers-level-[1-7]$';
