-- 239_host_account_name_is_handle.sql
-- Decided 2026-12-13: the site is single-username, and the owner's account
-- names itself as a player by its handle like every other account. Migration
-- 225 gave @brianhliou the display name "Brian H. Liou", which seats, seek
-- cards and opponent labels read live, and which games finished since then
-- stored on their seats. This sets the account back to the handle, the value
-- a profile save writes (routes/account.ts), and renames those stored seats.
-- Pages that talk about the owner as a person keep the name in their own copy.
--
-- Scoped to the account holding the handle brianhliou and to the old name
-- only, so a later rename is left alone, a database without the account
-- changes nothing, and a second run is a no-op.

UPDATE games g
SET white_name = CASE WHEN g.white_name = 'Brian H. Liou' THEN u.handle ELSE g.white_name END,
    black_name = CASE WHEN g.black_name = 'Brian H. Liou' THEN u.handle ELSE g.black_name END
FROM game_participants p
JOIN users u ON u.id = p.subject_id
WHERE p.subject_type = 'user'
  AND u.handle = 'brianhliou'
  AND g.room_id = p.game_id
  AND (g.white_name = 'Brian H. Liou' OR g.black_name = 'Brian H. Liou');

UPDATE game_participants p
SET display_name = u.handle
FROM users u
WHERE p.subject_type = 'user'
  AND p.subject_id = u.id
  AND u.handle = 'brianhliou'
  AND p.display_name = 'Brian H. Liou';

UPDATE users
SET display_name = handle,
    updated_at = now()
WHERE handle = 'brianhliou'
  AND display_name = 'Brian H. Liou';
