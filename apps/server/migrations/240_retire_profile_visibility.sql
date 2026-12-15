-- 240_retire_profile_visibility.sql
-- Decided 2026-12-15 (#1435): the profile visibility setting is retired, both
-- private and unlisted. Every open account's profile is public; closed accounts
-- stay hidden by their closed_at gates, which never depended on this column.
--
-- Every row moves to 'public' and the CHECK narrows to that one value. The
-- column stays for now so a server still on the previous release can read it
-- during a rolling deploy; a later migration drops it.

UPDATE users
SET profile_visibility = 'public'
WHERE profile_visibility <> 'public';

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_profile_visibility_check;
ALTER TABLE users
  ADD CONSTRAINT users_profile_visibility_check CHECK (profile_visibility = 'public');

DROP INDEX IF EXISTS users_profile_visibility_idx;
