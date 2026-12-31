// @handle tags in forum posts (248_forum_post_mentions.sql): who a post tags,
// written with the post, and read by the bell and the notifications page in
// persistence-notifications.ts.

import { forumMentionedHandles } from '@mistboard/game';
import type pg from 'pg';

// How many different accounts one post may notify, so neither one long post nor
// a series of edits can ring everybody's bell. Any further @handle is still a
// profile link.
export const MAX_MENTIONS_PER_POST = 5;

type Queryable = Pick<pg.PoolClient, 'query'>;

// Runs inside the transaction that wrote the post, with the post row locked on
// an edit. Only the difference between the two texts counts: a tag already in
// the old text is never new, so editing a post from before 248, or fixing a
// typo beside a tag, notifies nobody.
export async function syncForumPostMentions(
  client: Queryable,
  input: {
    postId: string;
    authorAccountId: string | null;
    // Whoever made this write. Differs from the author when an admin edits.
    editorAccountId: string;
    // '' for a new post.
    previousBodyText: string;
    bodyText: string;
    now: Date;
  },
): Promise<void> {
  const before = forumMentionedHandles(input.previousBodyText);
  const after = forumMentionedHandles(input.bodyText);
  const removed = before.filter((handle) => !after.includes(handle));
  const added = after.filter((handle) => !before.includes(handle));

  if (removed.length > 0) {
    // Never seen: gone as if it had not been written. Seen: kept as removed.
    await client.query(
      `DELETE FROM forum_post_mentions m
       USING users u
       WHERE m.post_id = $1
         AND u.id = m.account_id
         AND lower(u.handle) = ANY($2::text[])
         AND m.seen_at IS NULL
         AND m.created_at > u.forum_replies_seen_at`,
      [input.postId, removed],
    );
    await client.query(
      `UPDATE forum_post_mentions m
       SET removed_at = $3
       FROM users u
       WHERE m.post_id = $1
         AND u.id = m.account_id
         AND lower(u.handle) = ANY($2::text[])
         AND m.removed_at IS NULL`,
      [input.postId, removed, input.now],
    );
  }

  if (added.length > 0) {
    // A tag put back keeps its first created_at and seen_at: still read.
    await client.query(
      `UPDATE forum_post_mentions m
       SET removed_at = NULL
       FROM users u
       WHERE m.post_id = $1
         AND u.id = m.account_id
         AND lower(u.handle) = ANY($2::text[])`,
      [input.postId, added],
    );
    // Blocks and hidden posts are checked when the bell reads, as for quotes,
    // so a block made or lifted later still applies.
    await client.query(
      `INSERT INTO forum_post_mentions (post_id, account_id, created_at)
       SELECT $1, u.id, $5
       FROM users u
       WHERE lower(u.handle) = ANY($2::text[])
         AND u.closed_at IS NULL
         AND u.id IS DISTINCT FROM $3
         AND u.id <> $4
         AND NOT EXISTS (
           SELECT 1 FROM forum_post_mentions m WHERE m.post_id = $1 AND m.account_id = u.id
         )
       ORDER BY array_position($2::text[], lower(u.handle))
       LIMIT GREATEST(
         0,
         $6::int - (SELECT count(*)::int FROM forum_post_mentions m WHERE m.post_id = $1)
       )`,
      [
        input.postId,
        added,
        input.authorAccountId,
        input.editorAccountId,
        input.now,
        MAX_MENTIONS_PER_POST,
      ],
    );
  }
}

// Reading a thread reads every tag in it, whether or not the reader watches it.
export async function markForumMentionsSeen(
  client: Queryable,
  input: { accountId: string; topicId: string; now: Date },
): Promise<void> {
  await client.query(
    `UPDATE forum_post_mentions m
     SET seen_at = $3
     FROM forum_posts p
     WHERE m.account_id = $1
       AND p.id = m.post_id
       AND p.topic_id = $2
       AND m.seen_at IS NULL
       AND m.created_at <= $3`,
    [input.accountId, input.topicId, input.now],
  );
}
