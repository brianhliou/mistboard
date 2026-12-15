-- 240_retire_profile_visibility.sql
-- Decided 2026-12-15 (#1435): the profile visibility setting is retired, both
-- private and unlisted. Every open account's profile is public; closed accounts
-- stay hidden by their closed_at gates, which never depended on this column.
--
-- Every row moves to 'public'. The CHECK keeps its old values: a server still
-- on the previous release sets 'private' when an account closes, and a
-- narrowed CHECK would fail that request during a rolling deploy. The later
-- migration that drops the column (#1438) removes the CHECK with it.

UPDATE users
SET profile_visibility = 'public'
WHERE profile_visibility <> 'public';

DROP INDEX IF EXISTS users_profile_visibility_idx;
