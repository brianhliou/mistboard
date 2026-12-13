-- Lobby chat lines hold up to 280 characters (CHAT_POLICY.maxLineChars), up
-- from 140: a two-sentence reply did not fit. The constraint was created
-- unnamed in 072, so drop it by the name Postgres gave it.
ALTER TABLE chat_lines DROP CONSTRAINT IF EXISTS chat_lines_body_text_check;
ALTER TABLE chat_lines
  ADD CONSTRAINT chat_lines_body_text_check
  CHECK (char_length(btrim(body_text)) BETWEEN 1 AND 280);
