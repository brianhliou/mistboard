-- 223_rename_xnm_title_to_xfm.sql
-- Rename the xiangqi title 'xnm' ("Xiangqi National Master") to 'xfm'
-- (Xiangqi Federation Master, the WXF's FM). Decided 2026-12-08: 'xnm' matched
-- no World Xiangqi Federation title. The account titles are the WXF ladder
-- X-prefixed (XGM = IGM, XIM = IM, XFM = FM) plus the women's XWGM and XWIM;
-- apps/server/src/persistence-titles.ts documents the set.
--
-- Stored rows move with the rename rather than being dropped: a user holding
-- 'xnm' now holds 'xfm', and every request row (pending or decided) that
-- claimed 'xnm' now reads 'xfm'. The counts are raised as a NOTICE so the
-- migration log says whether anyone was moved. As of 2026-12-01 no account
-- held any title, so this is expected to move nothing.
--
-- 088's CHECK lists are replaced, not edited (088 has landed). The request
-- table's CHECK was declared inline in 088, so it is dropped by looking it up
-- rather than by a guessed name.

DO $$
DECLARE
  held integer;
  requested integer;
  con record;
BEGIN
  SELECT count(*) INTO held FROM users WHERE title = 'xnm';
  SELECT count(*) INTO requested FROM title_verification_requests WHERE title = 'xnm';
  RAISE NOTICE '223: renaming xnm to xfm on % user(s) and % title request(s)', held, requested;

  ALTER TABLE users DROP CONSTRAINT IF EXISTS users_title_check;
  FOR con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'title_verification_requests'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%xnm%'
  LOOP
    EXECUTE format('ALTER TABLE title_verification_requests DROP CONSTRAINT %I', con.conname);
  END LOOP;

  UPDATE users SET title = 'xfm' WHERE title = 'xnm';
  UPDATE title_verification_requests SET title = 'xfm' WHERE title = 'xnm';
END $$;

ALTER TABLE users ADD CONSTRAINT users_title_check CHECK (
  title IS NULL OR title IN (
    'xgm', 'xim', 'xfm', 'xwgm', 'xwim',
    'gm', 'im', 'fm', 'cm', 'wgm', 'wim', 'wfm', 'wcm'
  )
);

ALTER TABLE title_verification_requests ADD CONSTRAINT title_verification_requests_title_check CHECK (
  title IN (
    'xgm', 'xim', 'xfm', 'xwgm', 'xwim',
    'gm', 'im', 'fm', 'cm', 'wgm', 'wim', 'wfm', 'wcm'
  )
);
