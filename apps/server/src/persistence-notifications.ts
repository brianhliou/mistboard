// Notification-bell counts (121_notification_watermarks.sql).
//
// Every count here answers one question: "how many things have happened to me
// since I last looked?" Two shapes appear:
//   - watermarked feeds (new followers, forum replies) are append-only, so the
//     count is rows-after-users.<kind>_seen_at and "reading" them is a single
//     timestamp write. Forum replies add a second, per-topic watermark on the
//     watch row (123) so reading one thread clears just that thread.
//   - live-state counts (unread DMs, your-move games, incoming challenges) have
//     no watermark: the thing itself is either still pending or it is not, so a
//     watermark would let a badge lie about work that is still outstanding.
//
// The watermark columns deliberately stay out of USER_COLUMNS. They change on
// a different cadence from account identity and are read only by this module,
// so putting them on the row every session-load fetches would add width to the
// hottest query in the app for no reader.

import { ACHIEVEMENT_AWARD_IDS, collapseAchievementNotifications } from '@mistboard/game';
import {
  linkableHandleSql,
  type SeekExpiryNotice,
  seekExpirySql,
} from './persistence-correspondence-seeks.js';
import { getPool } from './persistence-db.js';
import { visibleFollowerSql } from './persistence-relations.js';

// 'correspondence-finished' (167) marks games that ended since the player last
// looked: the /correspondence page's "New" tag and the bell's "your game ended"
// rows read it, and opening either advances it.
// 'achievements' (223) marks newly earned achievements (bot ladders and other
// awards); opening the bell or visiting your own achievements page advances it.
export type NotificationWatermarkKind =
  | 'followers'
  | 'forum-replies'
  | 'correspondence-finished'
  | 'achievements';

const WATERMARK_COLUMNS: Record<NotificationWatermarkKind, string> = {
  followers: 'followers_seen_at',
  'forum-replies': 'forum_replies_seen_at',
  'correspondence-finished': 'correspondence_finished_seen_at',
  achievements: 'achievements_seen_at',
};

export function isNotificationWatermarkKind(value: unknown): value is NotificationWatermarkKind {
  return typeof value === 'string' && Object.hasOwn(WATERMARK_COLUMNS, value);
}

// The watermark itself, or null for an unknown account.
export async function notificationsSeenAt(
  userId: string,
  kind: NotificationWatermarkKind,
): Promise<Date | null> {
  // Column name from the closed map, as in markNotificationsSeen.
  const column = WATERMARK_COLUMNS[kind];
  const { rows } = await getPool().query<{ seen_at: Date }>(
    `SELECT ${column} AS seen_at FROM users WHERE id = $1`,
    [userId],
  );
  return rows[0]?.seen_at ?? null;
}

// Follows pointed AT this user since they last opened the bell. Only the
// followed account ever reads this (the private Followers list, 2026-10-08),
// and it counts exactly the accounts that list would show (visibleFollowerSql).
export async function countNewFollowers(userId: string): Promise<number> {
  return (await unseenNewFollowers(userId, { limit: 1 })).total;
}

export type NewFollowerNotification = {
  // Null unless the follower's profile may be linked (linkableHandleSql).
  handle: string | null;
  displayName: string;
  followedAt: Date;
};

export type UnseenNewFollowers = {
  // Every unseen follow; the badge counts these.
  total: number;
  // The newest of them, capped by the caller, for one bell row each.
  followers: NewFollowerNotification[];
};

// The bell's new-follower rows: follows since the followers watermark, newest
// first, filtered like the Followers list so a row never names someone the
// list hides (blocked or closed accounts).
export async function unseenNewFollowers(
  userId: string,
  options: { limit?: number } = {},
): Promise<UnseenNewFollowers> {
  const limit = Math.max(1, Math.min(20, Math.floor(options.limit ?? 5)));
  const { rows } = await getPool().query<{
    handle: string | null;
    display_name: string;
    created_at: Date;
    total: number;
  }>(
    `SELECT ${linkableHandleSql('f')} AS handle,
            COALESCE(NULLIF(f.display_name, ''), f.handle) AS display_name,
            r.created_at, (count(*) OVER ())::int AS total
     FROM user_relations r
     JOIN users u ON u.id = $1
     JOIN users f ON f.id = r.actor_id
     WHERE r.target_id = $1
       AND r.relation = 'follow'
       AND r.created_at > u.followers_seen_at
       AND ${visibleFollowerSql('r', 'f')}
     ORDER BY r.created_at DESC, f.handle ASC
     LIMIT $2::int`,
    [userId, limit],
  );
  return {
    total: rows[0]?.total ?? 0,
    followers: rows.map((row) => ({
      handle: row.handle,
      displayName: row.display_name,
      followedAt: row.created_at,
    })),
  };
}

export type ForumWatchNotification = {
  topicId: string;
  slug: string;
  title: string;
  unread: number;
  // The oldest unread reply: the bell row deep-links to it through the post
  // redirect route, so one click lands where the reader left off.
  firstUnreadPostId: string;
  // The newest unread post that quotes one of this user's posts (124), with
  // the quoter's display name (null if that account is gone). When set, the
  // row says "X quoted you" and links to the quoting post instead.
  quote: { postId: string; by: string | null } | null;
  // The same for the newest unread post that tags this user (248). At most one
  // of quote and mention is set: the newer event names the row, and a post that
  // does both at once is a quote.
  mention: { postId: string; by: string | null } | null;
};

export type UnreadWatchedForumTopics = {
  // Topics with at least one unread reply. The badge counts THESE, not
  // replies: one busy thread is a 1, not a 40.
  total: number;
  // The most recently active of them, capped by the caller.
  topics: ForumWatchNotification[];
};

// Unread activity older than this drops off the bell by itself. The watch row
// stays; a thread the user walked away from simply stops asking for them.
export const FORUM_UNREAD_WINDOW_DAYS = 30;

// The ways a post reaches someone, folded to one row per post. A post that
// arrives by several of them is one thing that happened: it adds 1 to every
// count and names itself after its newest event, a quote on a tie. The query
// must define candidate(post_id, kind, event_at, unread); event_at is when it
// reached them, which for a tag added by an edit is later than the post.
const FORUM_EVENT_PER_POST_SQL = `
  SELECT post_id,
         (array_agg(kind ORDER BY (kind = 'reply'), event_at DESC, (kind = 'quote') DESC))[1]
           AS kind,
         max(event_at) AS event_at,
         bool_or(unread) AS unread
  FROM candidate
  GROUP BY post_id`;

type ForumEventKind = 'reply' | 'quote' | 'mention';

// Unread forum activity for this user, grouped per topic, from three sources:
// replies by other people in topics they watch (123), posts anywhere that
// quote one of their posts (124), and posts anywhere that tag them (248). A
// quote or a tag does NOT subscribe them to the thread; it is a one-off row. A
// post is unread when it postdates the bell watermark (opening the panel) and,
// if the topic is watched, its seen_at (visiting the thread). A tag goes by the
// time it was written and its own seen_at instead. Left out so the badge never points at something the
// user cannot see or does not want: hidden posts and topics, their own posts,
// posts from accounts they block, and anything older than the window.
export async function unreadWatchedForumTopics(
  userId: string,
  options: { limit?: number } = {},
): Promise<UnreadWatchedForumTopics> {
  const limit = Math.max(1, Math.min(20, Math.floor(options.limit ?? 5)));
  const { rows } = await getPool().query<{
    topic_id: string;
    slug: string;
    title: string;
    unread: number;
    first_unread_post_id: string;
    addressed_kind: ForumEventKind;
    addressed_post_id: string;
    addressed_by: string | null;
    total: number;
  }>(
    `WITH candidate AS (
       SELECT p.id AS post_id, 'reply' AS kind, p.created_at AS event_at, true AS unread
       FROM forum_topic_watches w
       JOIN users u ON u.id = w.account_id
       JOIN forum_posts p ON p.topic_id = w.topic_id
         AND p.created_at > w.seen_at
         AND p.created_at > u.forum_replies_seen_at
       WHERE w.account_id = $1
       UNION ALL
       SELECT p.id, 'quote', p.created_at, true
       FROM forum_post_quotes fq
       JOIN users u ON u.id = $1
       JOIN forum_posts q ON q.id = fq.quoted_post_id AND q.author_account_id = $1
       JOIN forum_posts p ON p.id = fq.post_id AND p.created_at > u.forum_replies_seen_at
       LEFT JOIN forum_topic_watches w ON w.account_id = $1 AND w.topic_id = p.topic_id
       WHERE w.topic_id IS NULL OR p.created_at > w.seen_at
       UNION ALL
       SELECT m.post_id, 'mention', m.created_at, true
       FROM forum_post_mentions m
       JOIN users u ON u.id = m.account_id
       WHERE m.account_id = $1
         AND m.removed_at IS NULL
         AND m.seen_at IS NULL
         AND m.created_at > u.forum_replies_seen_at
     ),
     per_post AS (${FORUM_EVENT_PER_POST_SQL}),
     unread AS (
       SELECT t.id AS topic_id, t.slug, t.title,
              GREATEST(t.last_post_at, max(e.event_at)) AS active_at,
              count(*)::int AS unread,
              (array_agg(p.id ORDER BY p.created_at ASC, p.id ASC))[1] AS first_unread_post_id,
              -- The newest post addressed to them, or just the newest reply.
              (array_agg(e.kind ORDER BY (e.kind = 'reply'), e.event_at DESC, p.id DESC))[1]
                AS addressed_kind,
              (array_agg(p.id ORDER BY (e.kind = 'reply'), e.event_at DESC, p.id DESC))[1]
                AS addressed_post_id,
              (array_agg(COALESCE(pu.display_name, pu.handle)
                           ORDER BY (e.kind = 'reply'), e.event_at DESC, p.id DESC))[1]
                AS addressed_by
       FROM per_post e
       JOIN forum_posts p ON p.id = e.post_id
         AND p.hidden_at IS NULL
         AND p.author_account_id IS DISTINCT FROM $1
         AND e.event_at > now() - make_interval(days => $2::int)
         AND NOT EXISTS (
           SELECT 1
           FROM user_relations b
           WHERE b.actor_id = $1
             AND b.target_id = p.author_account_id
             AND b.relation = 'block'
         )
       JOIN forum_topics t ON t.id = p.topic_id AND t.hidden_at IS NULL
       LEFT JOIN users pu ON pu.id = p.author_account_id
       GROUP BY t.id, t.slug, t.title, t.last_post_at
     )
     SELECT topic_id, slug, title, unread, first_unread_post_id,
            addressed_kind, addressed_post_id, addressed_by,
            (count(*) OVER ())::int AS total
     FROM unread
     ORDER BY active_at DESC, topic_id ASC
     LIMIT $3::int`,
    [userId, FORUM_UNREAD_WINDOW_DAYS, limit],
  );
  return {
    total: rows[0]?.total ?? 0,
    topics: rows.map((row) => {
      const addressed = { postId: row.addressed_post_id, by: row.addressed_by };
      return {
        topicId: row.topic_id,
        slug: row.slug,
        title: row.title,
        unread: row.unread,
        firstUnreadPostId: row.first_unread_post_id,
        quote: row.addressed_kind === 'quote' ? addressed : null,
        mention: row.addressed_kind === 'mention' ? addressed : null,
      };
    }),
  };
}

// Directed correspondence challenges still awaiting this user's answer. Live
// state, not a feed: an unanswered challenge stays counted until it is accepted,
// declined, or expires. Same live filter as listChallengesForUser (the
// /correspondence "Challenges for you" list the bell links to), so the badge
// never counts a challenge the list leaves out.
export async function countIncomingChallenges(userId: string): Promise<number> {
  const { rows } = await getPool().query<{ count: string }>(
    `SELECT count(*)::text AS count
     FROM correspondence_seeks
     WHERE target_user_id = $1
       AND ${seekExpirySql()} > now()`,
    [userId],
  );
  return Number(rows[0]?.count ?? 0);
}

export type AchievementNotification = {
  achievementId: string;
  awardedAt: Date;
};

export type UnseenAchievements = {
  /** Collapsed count: multiple unseen levels of the same family count as 1. */
  total: number;
  /** Newest first, capped by limit. */
  achievements: AchievementNotification[];
};

// Achievements awarded after users.achievements_seen_at (223). Multiple
// simultaneous or back-to-back levels of the same family (e.g. skipping to
// Level 5 and earning :1..:5 at once) collapse to one row for the highest rung.
export async function unseenAchievements(
  userId: string,
  options: { limit?: number } = {},
): Promise<UnseenAchievements> {
  const limit = Math.max(1, Math.min(20, Math.floor(options.limit ?? 5)));
  const { rows } = await getPool().query<{ achievement_id: string; awarded_at: Date }>(
    `SELECT ua.achievement_id, ua.awarded_at
     FROM user_achievements ua
     JOIN users u ON u.id = ua.user_id
     WHERE ua.user_id = $1
       AND ua.achievement_id = ANY($2::text[])
       AND ua.awarded_at > u.achievements_seen_at
     ORDER BY ua.awarded_at DESC, ua.achievement_id DESC`,
    [userId, ACHIEVEMENT_AWARD_IDS],
  );
  const collapsed = collapseAchievementNotifications(
    rows.map((row) => ({
      achievementId: row.achievement_id,
      awardedAt: row.awarded_at,
    })),
  );
  return {
    total: collapsed.length,
    achievements: collapsed.slice(0, limit),
  };
}

export async function markNotificationsSeen(
  userId: string,
  kind: NotificationWatermarkKind,
  at: Date = new Date(),
): Promise<void> {
  // Column name comes from the closed map above, never from the request, so
  // the interpolation cannot carry caller-controlled SQL.
  const column = WATERMARK_COLUMNS[kind];
  await getPool().query(`UPDATE users SET ${column} = $2 WHERE id = $1`, [userId, at]);
}

// ---------------------------------------------------------------------------
// The /notifications history page (GET /api/notifications/history)
// ---------------------------------------------------------------------------
//
// The bell shows what is new and forgets it once read; the history page lists
// the same feeds over a fixed window, read rows included, so a notification
// opened by accident can still be found (decided 2026-12-07). Read vs unread
// comes from the same watermarks the bell uses, never a new table. Each feed
// keeps the bell's privacy filters: followers through visibleFollowerSql and
// linkableHandleSql, forum replies minus hidden topics, hidden posts, the
// reader's own posts and blocked authors.
export const NOTIFICATION_HISTORY_WINDOW_DAYS = 30;
export const NOTIFICATION_HISTORY_LIMIT = 50;

export type NotificationHistoryAchievement = AchievementNotification & { unread: boolean };
export type NotificationHistoryFollower = NewFollowerNotification & { unread: boolean };
export type NotificationHistoryForumPost = {
  postId: string;
  topicId: string;
  title: string;
  by: string | null;
  // Which of the two names the row; at most one, as on the bell.
  quotesMe: boolean;
  tagsMe: boolean;
  // When it reached them: the post, or the later edit that tagged them.
  createdAt: Date;
  unread: boolean;
};
export type NotificationHistorySeekExpiry = SeekExpiryNotice & { unread: boolean };

export type NotificationHistoryFeeds = {
  achievements: NotificationHistoryAchievement[];
  followers: NotificationHistoryFollower[];
  forumPosts: NotificationHistoryForumPost[];
  seekExpiries: NotificationHistorySeekExpiry[];
};

export async function notificationHistoryFeeds(
  userId: string,
  options: { limit?: number; windowDays?: number } = {},
): Promise<NotificationHistoryFeeds> {
  const limit = Math.max(1, Math.min(100, Math.floor(options.limit ?? NOTIFICATION_HISTORY_LIMIT)));
  const windowDays = Math.max(
    1,
    Math.floor(options.windowDays ?? NOTIFICATION_HISTORY_WINDOW_DAYS),
  );
  const pool = getPool();
  const [achievements, followers, forumPosts, seekExpiries] = await Promise.all([
    pool.query<{ achievement_id: string; awarded_at: Date; unread: boolean }>(
      `SELECT ua.achievement_id, ua.awarded_at, ua.awarded_at > u.achievements_seen_at AS unread
       FROM user_achievements ua
       JOIN users u ON u.id = ua.user_id
       WHERE ua.user_id = $1
         AND ua.achievement_id = ANY($2::text[])
         AND ua.awarded_at > now() - make_interval(days => $3::int)
       ORDER BY ua.awarded_at DESC, ua.achievement_id DESC
       LIMIT $4::int`,
      // Levels earned together collapse to one row below, so read past the cap.
      [userId, ACHIEVEMENT_AWARD_IDS, windowDays, limit * 4],
    ),
    pool.query<{ handle: string | null; display_name: string; created_at: Date; unread: boolean }>(
      `SELECT ${linkableHandleSql('f')} AS handle,
              COALESCE(NULLIF(f.display_name, ''), f.handle) AS display_name,
              r.created_at, r.created_at > u.followers_seen_at AS unread
       FROM user_relations r
       JOIN users u ON u.id = $1
       JOIN users f ON f.id = r.actor_id
       WHERE r.target_id = $1
         AND r.relation = 'follow'
         AND r.created_at > now() - make_interval(days => $2::int)
         AND ${visibleFollowerSql('r', 'f')}
       ORDER BY r.created_at DESC, f.handle ASC
       LIMIT $3::int`,
      [userId, windowDays, limit],
    ),
    pool.query<{
      post_id: string;
      topic_id: string;
      title: string;
      by: string | null;
      kind: ForumEventKind;
      event_at: Date;
      unread: boolean;
    }>(
      // Replies by others in topics the reader watches (since the watch began),
      // plus posts anywhere that quote or tag the reader: the bell's sources,
      // one row per post here instead of one per topic.
      `WITH candidate AS (
         SELECT p.id AS post_id, 'reply' AS kind, p.created_at AS event_at,
                (p.created_at > u.forum_replies_seen_at AND p.created_at > w.seen_at) AS unread
         FROM forum_topic_watches w
         JOIN users u ON u.id = w.account_id
         JOIN forum_posts p ON p.topic_id = w.topic_id AND p.created_at > w.created_at
         WHERE w.account_id = $1
         UNION ALL
         SELECT p.id, 'quote', p.created_at,
                (p.created_at > u.forum_replies_seen_at
                  AND (w.seen_at IS NULL OR p.created_at > w.seen_at))
         FROM forum_post_quotes fq
         JOIN users u ON u.id = $1
         JOIN forum_posts q ON q.id = fq.quoted_post_id AND q.author_account_id = $1
         JOIN forum_posts p ON p.id = fq.post_id
         LEFT JOIN forum_topic_watches w ON w.account_id = $1 AND w.topic_id = p.topic_id
         UNION ALL
         SELECT m.post_id, 'mention', m.created_at,
                (m.created_at > u.forum_replies_seen_at AND m.seen_at IS NULL)
         FROM forum_post_mentions m
         JOIN users u ON u.id = m.account_id
         WHERE m.account_id = $1 AND m.removed_at IS NULL
       ),
       per_post AS (${FORUM_EVENT_PER_POST_SQL})
       SELECT p.id AS post_id, p.topic_id, t.title,
              COALESCE(NULLIF(pu.display_name, ''), pu.handle) AS by,
              e.kind, e.event_at, e.unread
       FROM per_post e
       JOIN forum_posts p ON p.id = e.post_id
         AND p.hidden_at IS NULL
         AND p.author_account_id IS DISTINCT FROM $1
         AND e.event_at > now() - make_interval(days => $2::int)
       JOIN forum_topics t ON t.id = p.topic_id AND t.hidden_at IS NULL
       LEFT JOIN users pu ON pu.id = p.author_account_id
       WHERE NOT EXISTS (
         SELECT 1
         FROM user_relations b
         WHERE b.actor_id = $1
           AND b.target_id = p.author_account_id
           AND b.relation = 'block'
       )
       ORDER BY e.event_at DESC, p.id DESC
       LIMIT $3::int`,
      [userId, windowDays, limit],
    ),
    pool.query<{
      seek_id: string;
      game_spec_id: string;
      days_per_move: number;
      preferred_color: SeekExpiryNotice['preferredColor'];
      rated: boolean;
      expired_at: Date;
      unread: boolean;
    }>(
      `SELECT seek_id, game_spec_id, days_per_move, preferred_color, rated, expired_at,
              seen_at IS NULL AS unread
       FROM correspondence_seek_expiry_notices
       WHERE user_id = $1
         AND expired_at > now() - make_interval(days => $2::int)
       ORDER BY expired_at DESC, seek_id ASC
       LIMIT $3::int`,
      [userId, windowDays, limit],
    ),
  ]);

  // Collapse only levels earned at the same moment (skipping straight to a
  // rung awards every rung under it at once); separate wins stay separate rows.
  const byMoment = new Map<number, NotificationHistoryAchievement[]>();
  for (const row of achievements.rows) {
    const key = row.awarded_at.getTime();
    const group = byMoment.get(key) ?? [];
    group.push({
      achievementId: row.achievement_id,
      awardedAt: row.awarded_at,
      unread: row.unread,
    });
    byMoment.set(key, group);
  }
  const collapsed = [...byMoment.values()]
    .flatMap((group) => collapseAchievementNotifications(group))
    .sort(
      (a, b) =>
        b.awardedAt.getTime() - a.awardedAt.getTime() ||
        b.achievementId.localeCompare(a.achievementId),
    )
    .slice(0, limit);

  return {
    achievements: collapsed,
    followers: followers.rows.map((row) => ({
      handle: row.handle,
      displayName: row.display_name,
      followedAt: row.created_at,
      unread: row.unread,
    })),
    forumPosts: forumPosts.rows.map((row) => ({
      postId: row.post_id,
      topicId: row.topic_id,
      title: row.title,
      by: row.by,
      quotesMe: row.kind === 'quote',
      tagsMe: row.kind === 'mention',
      createdAt: row.event_at,
      unread: row.unread,
    })),
    seekExpiries: seekExpiries.rows.map((row) => ({
      seekId: row.seek_id,
      gameSpecId: row.game_spec_id,
      daysPerMove: row.days_per_move,
      preferredColor: row.preferred_color,
      rated: row.rated,
      expiredAt: row.expired_at,
      unread: row.unread,
    })),
  };
}
