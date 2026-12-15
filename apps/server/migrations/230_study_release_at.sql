-- 230_study_release_at.sql
-- A release time for a study, so the study an article embeds goes public with
-- the article instead of ahead of it.
--
-- The study stays stored as `unlisted` with release_at set: embeds and direct
-- links work, no list shows it. Once release_at has passed, readers treat it as
-- public (effectivelyPublicStudySql and mapStudy in persistence-studies.ts); no
-- job rewrites the row. A reader that ignores this column sees an unlisted
-- study, so a miss hides a released study and never shows one early.
-- release_at means nothing on a `private` study. NULL: no scheduled release.

ALTER TABLE studies
  ADD COLUMN IF NOT EXISTS release_at timestamptz;
