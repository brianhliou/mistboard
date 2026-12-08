-- 225_consolidate_brian_accounts.sql
-- One-off identity change (decided 2026-12-08): the site owner standardizes on
-- one account, @brianhliou. The active account was @brianhliou-dev (forum,
-- chat, play, the correspondence host); a dormant account held @brianhliou.
--
-- The active row is kept, so its games, forum posts, chat, studies and
-- correspondence history stay attached by user id; only its handle and
-- display name change. In order:
--   1. The dormant account gives up the handle: it becomes @brianhliou-old,
--      display name included, and is play-locked. Its 8 unrated PvE test games
--      from May stay on it.
--   2. Its four public studies move to the active account, so they keep
--      reading "by @brianhliou" (they were published under that handle).
--   3. The active account becomes @brianhliou, display name "Brian H. Liou".
--   4. @brianhliou-dev is reserved for the active account for ten years, so
--      nobody else can register it, and the correspondence host lookup (which
--      follows a reservation when a handle names no account) keeps finding
--      the active account until the host env var names the new handle.
--
-- Keyed by user id, read from production on 2026-12-08. Every step is
-- guarded: a database without these accounts (local, test) gets a NOTICE and
-- no change, and a second run is a no-op. Stats exclusion is untouched: the
-- active account stays excluded, the old one keeps counting.

DO $$
DECLARE
  active_id  CONSTANT TEXT := 'user_106669be-0010-41a1-8621-6729e58dbcf0';
  dormant_id CONSTANT TEXT := 'user_b79a0321-1318-478a-9443-0ce79196da64';
  active_handle  TEXT;
  dormant_handle TEXT;
  holder         TEXT;
  moved          INTEGER;
BEGIN
  SELECT handle INTO active_handle FROM users WHERE id = active_id;
  IF active_handle IS NULL THEN
    RAISE NOTICE 'migration 225: active account % not found, nothing changed', active_id;
    RETURN;
  END IF;

  SELECT handle INTO dormant_handle FROM users WHERE id = dormant_id;

  -- 1. The dormant account leaves @brianhliou.
  IF dormant_handle IS NOT NULL THEN
    IF lower(dormant_handle) = 'brianhliou' THEN
      SELECT id INTO holder FROM users WHERE lower(handle) = 'brianhliou-old';
      IF holder IS NOT NULL THEN
        RAISE NOTICE 'migration 225: @brianhliou-old is taken by %, nothing changed', holder;
        RETURN;
      END IF;
      UPDATE users
         SET handle = 'brianhliou-old',
             display_name = 'brianhliou-old',
             handle_changed_at = now(),
             display_name_changed_at = now(),
             updated_at = now()
       WHERE id = dormant_id;
    END IF;
    UPDATE users
       SET play_disabled_at = now(), updated_at = now()
     WHERE id = dormant_id AND play_disabled_at IS NULL;

    -- 2. Its studies follow the handle they were published under.
    UPDATE studies SET owner_id = active_id WHERE owner_id = dormant_id;
    GET DIAGNOSTICS moved = ROW_COUNT;
    IF moved > 0 THEN
      RAISE NOTICE 'migration 225: moved % studies to the active account', moved;
    END IF;
  END IF;

  -- 3. The active account takes @brianhliou.
  IF lower(active_handle) <> 'brianhliou' THEN
    SELECT id INTO holder FROM users WHERE lower(handle) = 'brianhliou' AND id <> active_id;
    IF holder IS NOT NULL THEN
      RAISE NOTICE 'migration 225: @brianhliou is held by %, active account NOT renamed', holder;
      RETURN;
    END IF;
    DELETE FROM user_handle_reservations
     WHERE lower(handle) = 'brianhliou' AND user_id <> active_id;
    UPDATE users
       SET handle = 'brianhliou',
           display_name = 'Brian H. Liou',
           handle_changed_at = now(),
           display_name_changed_at = now(),
           updated_at = now()
     WHERE id = active_id;
  END IF;

  -- 4. The old handle stays his.
  INSERT INTO user_handle_reservations (handle, user_id, reserved_at, expires_at)
  VALUES ('brianhliou-dev', active_id, now(), now() + interval '10 years')
  ON CONFLICT (handle) DO UPDATE
    SET user_id = EXCLUDED.user_id,
        expires_at = GREATEST(user_handle_reservations.expires_at, EXCLUDED.expires_at)
  WHERE user_handle_reservations.user_id = EXCLUDED.user_id
     OR user_handle_reservations.expires_at <= now();
END $$;
