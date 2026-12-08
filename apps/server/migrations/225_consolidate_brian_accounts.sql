-- 225_consolidate_brian_accounts.sql
-- One-off identity change (decided 2026-12-08): the site owner uses one
-- account, @brianhliou, almost all the time, plus test accounts. The active
-- account was @brianhliou-dev (forum, chat, play, the correspondence host,
-- signing in with test1@mistboard.com); a dormant account held @brianhliou and
-- the owner's own address.
--
-- The active row is kept, so its games, forum posts, chat, studies, sessions
-- and correspondence history stay attached by user id. In order:
--   1. The two accounts swap sign-in addresses: the active account signs in
--      with brianhliou@gmail.com, the dormant one with test1@mistboard.com.
--      users.email is unique on lower(email), so the dormant row parks on a
--      placeholder first; the DO block is one transaction, so no reader sees
--      the placeholder. email_verified_at travels with its address. Unused
--      sign-in codes for either address are voided (a code asked for before
--      the swap would otherwise land on the other account), and so are open
--      email-change challenges of either account (one could undo the swap).
--   2. The dormant account becomes the test account: @brianhliou-test,
--      display name "Brian (test)", excluded from stats (users.stats_excluded_at,
--      as scripts/account-flags.mjs --exclude-from-stats sets it; its browsers
--      join stats_excluded_devices when it next connects). It is not
--      play-locked, and its 8 unrated PvE test games from May stay on it.
--   3. Its four public studies move to the active account, so they keep
--      reading "by @brianhliou" (they were published under that handle).
--   4. The active account becomes @brianhliou, display name "Brian H. Liou".
--   5. @brianhliou-dev is reserved for the active account for ten years, so
--      nobody else can register it, and the correspondence host lookup (which
--      follows a reservation when a handle names no account) keeps finding
--      the active account until the host env var names the new handle.
--
-- What stays with the user id, not the address: sessions (each browser stays
-- signed in to the account it was), the admin role, stats_excluded_devices,
-- email preferences and unsubscribe links (account_preferences; the DM
-- unsubscribe key is derived from the user id), the Stripe customer. What
-- stays with the address: delivery status and suppression
-- (email_delivery_addresses/events), login_email_requests telemetry, and
-- feedback_submissions, which record mail and messages, not accounts.
--
-- Keyed by user id, read from production on 2026-12-08. Every guard runs
-- before any write: a database without both accounts (local, test), or one
-- where a third account holds a target handle or address, gets a NOTICE and
-- no change. A second run is a no-op.

DO $$
DECLARE
  active_id    CONSTANT TEXT := 'user_106669be-0010-41a1-8621-6729e58dbcf0';
  dormant_id   CONSTANT TEXT := 'user_b79a0321-1318-478a-9443-0ce79196da64';
  owner_email  CONSTANT TEXT := 'brianhliou@gmail.com';
  test_email   CONSTANT TEXT := 'test1@mistboard.com';
  test_handle  CONSTANT TEXT := 'brianhliou-test';
  test_name    CONSTANT TEXT := 'Brian (test)';
  active_row   users%ROWTYPE;
  dormant_row  users%ROWTYPE;
  holder       TEXT;
  moved        INTEGER;
BEGIN
  SELECT * INTO active_row FROM users WHERE id = active_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE NOTICE 'migration 225: active account % not found, nothing changed', active_id;
    RETURN;
  END IF;
  SELECT * INTO dormant_row FROM users WHERE id = dormant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE NOTICE 'migration 225: dormant account % not found, nothing changed', dormant_id;
    RETURN;
  END IF;

  -- Guards: a third account holding any target stops the whole migration.
  SELECT id INTO holder FROM users
   WHERE lower(email) IN (owner_email, test_email) AND id NOT IN (active_id, dormant_id)
   LIMIT 1;
  IF holder IS NOT NULL THEN
    RAISE NOTICE 'migration 225: % holds one of the two addresses, nothing changed', holder;
    RETURN;
  END IF;
  SELECT id INTO holder FROM users WHERE lower(handle) = test_handle AND id <> dormant_id;
  IF holder IS NOT NULL THEN
    RAISE NOTICE 'migration 225: @% is taken by %, nothing changed', test_handle, holder;
    RETURN;
  END IF;
  SELECT id INTO holder FROM users
   WHERE lower(handle) = 'brianhliou' AND id NOT IN (active_id, dormant_id);
  IF holder IS NOT NULL THEN
    RAISE NOTICE 'migration 225: @brianhliou is held by %, nothing changed', holder;
    RETURN;
  END IF;

  -- 1. Swap the sign-in addresses, through a placeholder.
  IF lower(active_row.email) <> owner_email OR lower(dormant_row.email) <> test_email THEN
    UPDATE users
       SET email = 'migration-225-swap+' || dormant_id || '@invalid'
     WHERE id = dormant_id;
    UPDATE users
       SET email = owner_email,
           email_verified_at = CASE
             WHEN lower(dormant_row.email) = owner_email THEN dormant_row.email_verified_at
             WHEN lower(active_row.email) = owner_email THEN active_row.email_verified_at
           END,
           updated_at = now()
     WHERE id = active_id;
    UPDATE users
       SET email = test_email,
           email_verified_at = CASE
             WHEN lower(active_row.email) = test_email THEN active_row.email_verified_at
             WHEN lower(dormant_row.email) = test_email THEN dormant_row.email_verified_at
           END,
           updated_at = now()
     WHERE id = dormant_id;
    UPDATE email_login_challenges
       SET consumed_at = now()
     WHERE lower(email) IN (owner_email, test_email) AND consumed_at IS NULL;
    DELETE FROM account_email_change_challenges
     WHERE user_id IN (active_id, dormant_id) AND consumed_at IS NULL;
    RAISE NOTICE 'migration 225: swapped the sign-in addresses';
  END IF;

  -- 2. The dormant account becomes the test account.
  IF lower(dormant_row.handle) <> test_handle OR dormant_row.display_name <> test_name THEN
    DELETE FROM user_handle_reservations
     WHERE lower(handle) = test_handle AND user_id <> dormant_id;
    UPDATE users
       SET handle = test_handle,
           display_name = test_name,
           handle_changed_at = now(),
           display_name_changed_at = now(),
           updated_at = now()
     WHERE id = dormant_id;
  END IF;
  UPDATE users
     SET stats_excluded_at = now(), updated_at = now()
   WHERE id = dormant_id AND stats_excluded_at IS NULL;

  -- 3. Its studies follow the handle they were published under.
  UPDATE studies SET owner_id = active_id WHERE owner_id = dormant_id;
  GET DIAGNOSTICS moved = ROW_COUNT;
  IF moved > 0 THEN
    RAISE NOTICE 'migration 225: moved % studies to the active account', moved;
  END IF;

  -- 4. The active account takes @brianhliou (the dormant row left it in 2).
  IF lower(active_row.handle) <> 'brianhliou' THEN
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

  -- 5. The old handle stays his.
  INSERT INTO user_handle_reservations (handle, user_id, reserved_at, expires_at)
  VALUES ('brianhliou-dev', active_id, now(), now() + interval '10 years')
  ON CONFLICT (handle) DO UPDATE
    SET user_id = EXCLUDED.user_id,
        expires_at = GREATEST(user_handle_reservations.expires_at, EXCLUDED.expires_at)
  WHERE user_handle_reservations.user_id = EXCLUDED.user_id
     OR user_handle_reservations.expires_at <= now();
END $$;
