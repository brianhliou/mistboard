-- 235_go_bots_all_katago.sql
-- Go 9x9 bot levels 1 to 3 now ask KataGo's human-style model, like 4 and 5
-- (decided 2026-12-13: one KataGo family from level 1 to 8, packages/game
-- go-katago.ts). Profile ids, names and engine ids stay; only the bio that
-- said "Mistboard's own search" changes.
UPDATE bot_profiles
SET bio = 'KataGo''s human-style model, playing 9x9 Go at level '
      || substring(id FROM '^go-bot-level-([1-3])$') || ' of 8.',
    updated_at = now()
WHERE id ~ '^go-bot-level-[1-3]$';
