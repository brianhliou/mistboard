-- 234_chinese_checkers_bots_named_misty.sql
-- The two-player Chinese checkers bots are Mistboard's own search, so they take
-- the first-party name: "Bot Level N" becomes "Misty Level N" (decided
-- 2026-12-13). Profiles keep their ids (chinese-checkers-level-N); only the
-- name changes, on the profiles migration 217 seeded and on the seats of games
-- already played. Re-running is a no-op.
UPDATE bot_profiles
SET display_name = 'Misty Level ' || substring(id FROM '^chinese-checkers-level-([1-8])$'),
    updated_at = now()
WHERE id ~ '^chinese-checkers-level-[1-8]$'
  AND display_name = 'Bot Level ' || substring(id FROM '^chinese-checkers-level-([1-8])$');

UPDATE game_participants AS participant
SET display_name = 'Misty Level ' || substring(participant.display_name FROM '^Bot Level ([1-8])$')
FROM games
WHERE games.room_id = participant.game_id
  AND games.variant = 'chinese-checkers'
  AND participant.subject_type IN ('bot', 'engine-version')
  AND participant.subject_id ~ '^chinese-checkers-level-[1-8]$'
  AND participant.display_name ~ '^Bot Level [1-8]$';
