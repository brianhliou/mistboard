-- 227_chat_translations.sql
-- Lobby chat lines share the forum's translation cache (#1373): same table,
-- same content-addressed key, so identical text is translated once wherever it
-- was written. source_kind only records which surface asked first.

ALTER TABLE forum_translations
  DROP CONSTRAINT IF EXISTS forum_translations_source_kind_check;

ALTER TABLE forum_translations
  ADD CONSTRAINT forum_translations_source_kind_check
  CHECK (source_kind IN ('topic', 'post', 'chat'));
