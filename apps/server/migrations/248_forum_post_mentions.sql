-- 248_forum_post_mentions.sql
-- Which accounts a forum post tags with @handle, recorded in the transaction
-- that writes the post. The tagged account is told "X tagged you" in the bell,
-- even in a thread it does not watch. A tag never subscribes anyone.
--
-- created_at is when the tag was written, not when the post was: a tag added
-- by a later edit is new to its reader however old the post is.
--
-- seen_at is stamped when the tagged account reads the thread. It lives here
-- because that account may have no watch row (123) to carry a watermark.
-- Opening the bell still clears everything through users.forum_replies_seen_at.
--
-- removed_at marks a tag that was edited out after its reader saw it. The row
-- stays, so putting the tag back does not notify a second time and the account
-- still counts toward the post's limit. A tag edited out unread is deleted.
--
-- No backfill: tags in posts older than this table notify nobody.

CREATE TABLE IF NOT EXISTS forum_post_mentions (
  post_id TEXT NOT NULL REFERENCES forum_posts(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  seen_at TIMESTAMPTZ,
  removed_at TIMESTAMPTZ,
  PRIMARY KEY (post_id, account_id)
);

-- "Posts that tag me" walks from the account side.
CREATE INDEX IF NOT EXISTS forum_post_mentions_account_idx
  ON forum_post_mentions (account_id, created_at DESC);
