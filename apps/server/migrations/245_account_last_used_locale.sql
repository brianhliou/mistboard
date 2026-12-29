-- 245_account_last_used_locale.sql
-- The language a player last used the site in, for the language of their email.
-- Kept apart from users.locale, which is only ever the player's own choice: that
-- value is applied to every device they sign in on, so a guess must not go there.
ALTER TABLE users
  ADD COLUMN last_used_locale TEXT
    CHECK (last_used_locale IS NULL OR last_used_locale IN ('en', 'zh-Hans', 'zh-Hant')),
  -- Set when an unread-message email is reserved, cleared by the next page the
  -- player opens. While it is set the account gets no other unread-message email.
  ADD COLUMN inbox_email_awaiting_visit BOOLEAN NOT NULL DEFAULT false,
  -- After the provider refuses an unread-message email: no attempt before this.
  ADD COLUMN inbox_email_retry_at TIMESTAMPTZ;
