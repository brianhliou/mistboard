// GET  /api/notifications          every bell count in one round-trip
// POST /api/notifications/seen     advance a watermark ({ kind })
// GET  /api/notifications/history  the /notifications page: recent rows, read or not
//
// The bell used to poll one endpoint per source, so each new notification kind
// cost every signed-in client another request on every refresh. This aggregates
// them: the client fetches once and each registered source reads its field out
// of the shared snapshot. Adding a source is now a field here plus a closure in
// notification-nav.ts, with no extra network cost.
//
// Counts are computed concurrently and each one degrades to 0 on failure rather
// than failing the whole payload — a bell that under-reports is a nuisance, a
// bell that 500s takes the nav down with it.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { DAY_MS } from '@mistboard/game';
import { currentAccountUser } from './../account-session.js';
import * as persistence from './../persistence.js';
import {
  type CorrespondenceEndedNotificationJson,
  correspondenceEndedHistory,
  unseenFinishedCorrespondenceGames,
} from './correspondence-games.js';
import { readJsonBody, requireMethod, requirePersistence, writeJson } from './lib.js';

export type NotificationCounts = {
  inboxUnread: number;
  correspondenceYourMove: number;
  newFollowers: number;
  // Watched forum topics with unread replies (123). Topics, not replies, so
  // one busy thread cannot swamp the badge.
  forumTopics: number;
  incomingChallenges: number;
  // Public board seeks of yours that lapsed with no taker, not yet seen (161).
  seekExpiries: number;
  // Correspondence games that ended since the player last looked, and not by
  // their own act (167; the /correspondence page's "New" tag, same watermark).
  correspondenceFinished: number;
  // Newly earned achievements since users.achievements_seen_at (223), collapsed
  // per leveling family so skipping levels counts as 1.
  newAchievements: number;
};

export type AchievementNotificationJson = {
  achievementId: string;
  awardedAt: string;
  /** The signed-in recipient's handle, so the bell row links directly to /@/<handle>/achievements. */
  handle: string;
};

// One lapsed board seek, with its terms so the bell can offer to post it again.
export type SeekExpiryNotificationJson = {
  seekId: string;
  gameSpecId: string;
  daysPerMove: number;
  preferredColor: 'first' | 'second' | 'random';
  rated: boolean;
  expiredAt: string;
  // How long a board seek stays up, so the copy never drifts from the rule.
  ttlDays: number;
};

// One new follower, newest first. handle is null when the follower's profile
// may not be linked (linkableHandleSql); the row then names them without a link.
export type NewFollowerNotificationJson = {
  handle: string | null;
  displayName: string;
  followedAt: string;
};

export type ForumWatchNotificationJson = {
  topicId: string;
  slug: string;
  title: string;
  unread: number;
  firstUnreadPostId: string;
  quote: { postId: string; by: string | null } | null;
  mention: { postId: string; by: string | null } | null;
};

// The bell payload: every count, plus the per-topic rows behind forumTopics
// (capped, most recently active first) so the panel can deep-link each one,
// and the newest followers behind newFollowers (capped the same way).
export type NotificationsPayload = NotificationCounts & {
  followedBy: NewFollowerNotificationJson[];
  forumWatched: ForumWatchNotificationJson[];
  seekExpired: SeekExpiryNotificationJson[];
  correspondenceFinishedGames: CorrespondenceEndedNotificationJson[];
  achievementsUnlocked: AchievementNotificationJson[];
};

// One row of the /notifications history. Every kind carries when it happened
// and whether it is still past its watermark; the fields after that are the
// bell row's own, so the page renders with the bell's row builders.
export type NotificationHistoryItemJson = { at: string; unread: boolean } & (
  | ({ kind: 'achievement' } & AchievementNotificationJson)
  | ({ kind: 'follower' } & NewFollowerNotificationJson)
  | {
      kind: 'forum-post';
      postId: string;
      topicId: string;
      title: string;
      by: string | null;
      quotesMe: boolean;
      tagsMe: boolean;
    }
  | ({ kind: 'seek-expired' } & SeekExpiryNotificationJson)
  | ({ kind: 'correspondence-ended' } & CorrespondenceEndedNotificationJson)
);

export type NotificationHistoryPayload = {
  windowDays: number;
  // Live state, as on the bell: still waiting, so never "read".
  waiting: {
    correspondenceYourMove: number;
    incomingChallenges: number;
    inboxUnread: number;
  };
  // Newest first, capped at NOTIFICATION_HISTORY_LIMIT.
  items: NotificationHistoryItemJson[];
};

const FORUM_BELL_ROWS = 5;
const FOLLOWER_BELL_ROWS = 5;
const SEEK_EXPIRY_BELL_ROWS = 3;
const FINISHED_BELL_ROWS = 3;
const ACHIEVEMENT_BELL_ROWS = 5;
const SEEK_TTL_DAYS = Math.round(persistence.CORRESPONDENCE_SEEK_TTL_MS / DAY_MS);

// Read receipts the bell can send: the users.*_seen_at watermarks, plus the
// expired-seek notices, which carry their own per-row seen_at.
type SeenKind = persistence.NotificationWatermarkKind | 'seek-expiries';

async function countOrZero(work: Promise<number>): Promise<number> {
  try {
    return await work;
  } catch {
    return 0;
  }
}

export async function tryHandle(
  _ctx: unknown,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (pathname === '/api/notifications') {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const user = await currentAccountUser(request);
    if (!user) {
      writeJson(response, 401, { error: 'not_signed_in' });
      return true;
    }

    const [
      inboxUnread,
      correspondenceYourMove,
      newFollowers,
      forumWatched,
      incomingChallenges,
      seekExpired,
      correspondenceFinished,
      achievementsUnlocked,
    ] = await Promise.all([
      countOrZero(persistence.countUnreadDmThreads(user.id)),
      countOrZero(
        persistence
          .listCorrespondenceGamesForUser(user.id)
          .then((games) => games.reduce((count, game) => count + (game.isYourMove ? 1 : 0), 0)),
      ),
      persistence
        .unseenNewFollowers(user.id, { limit: FOLLOWER_BELL_ROWS })
        .catch((): persistence.UnseenNewFollowers => ({ total: 0, followers: [] })),
      persistence
        .unreadWatchedForumTopics(user.id, { limit: FORUM_BELL_ROWS })
        .catch((): persistence.UnreadWatchedForumTopics => ({ total: 0, topics: [] })),
      countOrZero(persistence.countIncomingChallenges(user.id)),
      persistence
        .unseenSeekExpiryNotices(user.id, { limit: SEEK_EXPIRY_BELL_ROWS })
        .catch(() => ({ total: 0, notices: [] as persistence.SeekExpiryNotice[] })),
      unseenFinishedCorrespondenceGames(user.id, { limit: FINISHED_BELL_ROWS }).catch(() => ({
        total: 0,
        games: [] as CorrespondenceEndedNotificationJson[],
      })),
      persistence
        .unseenAchievements(user.id, { limit: ACHIEVEMENT_BELL_ROWS })
        .catch((): persistence.UnseenAchievements => ({ total: 0, achievements: [] })),
    ]);

    const payload: NotificationsPayload = {
      inboxUnread,
      correspondenceYourMove,
      newFollowers: newFollowers.total,
      followedBy: newFollowers.followers.map((follower) => ({
        handle: follower.handle,
        displayName: follower.displayName,
        followedAt: follower.followedAt.toISOString(),
      })),
      forumTopics: forumWatched.total,
      incomingChallenges,
      forumWatched: forumWatched.topics,
      seekExpiries: seekExpired.total,
      seekExpired: seekExpired.notices.map((notice) => ({
        seekId: notice.seekId,
        gameSpecId: notice.gameSpecId,
        daysPerMove: notice.daysPerMove,
        preferredColor: notice.preferredColor,
        rated: notice.rated,
        expiredAt: notice.expiredAt.toISOString(),
        ttlDays: SEEK_TTL_DAYS,
      })),
      correspondenceFinished: correspondenceFinished.total,
      correspondenceFinishedGames: correspondenceFinished.games,
      newAchievements: achievementsUnlocked.total,
      achievementsUnlocked: achievementsUnlocked.achievements.map((award) => ({
        achievementId: award.achievementId,
        awardedAt: award.awardedAt.toISOString(),
        handle: user.handle,
      })),
    };
    writeJson(response, 200, payload);
    return true;
  }

  if (pathname === '/api/notifications/history') {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const user = await currentAccountUser(request);
    if (!user) {
      writeJson(
        response,
        401,
        { error: 'not_signed_in' },
        { 'cache-control': 'private, no-store' },
      );
      return true;
    }
    writeJson(response, 200, await notificationHistoryFor(user), {
      'cache-control': 'private, no-store',
    });
    return true;
  }

  if (pathname === '/api/notifications/seen') {
    if (!requireMethod(request, response, 'POST')) return true;
    if (!requirePersistence(response)) return true;
    const user = await currentAccountUser(request);
    if (!user) {
      writeJson(response, 401, { error: 'not_signed_in' });
      return true;
    }
    const body = await readJsonBody(request);
    const kind = body.kind as SeenKind;
    if (kind === 'seek-expiries') {
      await persistence.markSeekExpiryNoticesSeen(user.id);
      writeJson(response, 200, { ok: true });
      return true;
    }
    if (!persistence.isNotificationWatermarkKind(kind)) {
      writeJson(response, 400, { error: 'invalid_kind' });
      return true;
    }
    await persistence.markNotificationsSeen(user.id, kind);
    writeJson(response, 200, { ok: true });
    return true;
  }

  return false;
}

export async function notificationHistoryFor(
  user: { id: string; handle: string },
  now: Date = new Date(),
): Promise<NotificationHistoryPayload> {
  const windowDays = persistence.NOTIFICATION_HISTORY_WINDOW_DAYS;
  const limit = persistence.NOTIFICATION_HISTORY_LIMIT;
  const since = new Date(now.getTime() - windowDays * DAY_MS);
  const emptyFeeds: persistence.NotificationHistoryFeeds = {
    achievements: [],
    followers: [],
    forumPosts: [],
    seekExpiries: [],
  };
  const [inboxUnread, correspondenceYourMove, incomingChallenges, feeds, ended] = await Promise.all(
    [
      countOrZero(persistence.countUnreadDmThreads(user.id)),
      countOrZero(
        persistence
          .listCorrespondenceGamesForUser(user.id)
          .then((games) => games.reduce((count, game) => count + (game.isYourMove ? 1 : 0), 0)),
      ),
      countOrZero(persistence.countIncomingChallenges(user.id)),
      persistence.notificationHistoryFeeds(user.id, { limit, windowDays }).catch(() => emptyFeeds),
      correspondenceEndedHistory(user.id, { since, limit }).catch(
        () => [] as Array<CorrespondenceEndedNotificationJson & { unread: boolean }>,
      ),
    ],
  );

  const items: NotificationHistoryItemJson[] = [
    ...feeds.achievements.map(
      (award): NotificationHistoryItemJson => ({
        kind: 'achievement',
        at: award.awardedAt.toISOString(),
        unread: award.unread,
        achievementId: award.achievementId,
        awardedAt: award.awardedAt.toISOString(),
        handle: user.handle,
      }),
    ),
    ...feeds.followers.map(
      (follower): NotificationHistoryItemJson => ({
        kind: 'follower',
        at: follower.followedAt.toISOString(),
        unread: follower.unread,
        handle: follower.handle,
        displayName: follower.displayName,
        followedAt: follower.followedAt.toISOString(),
      }),
    ),
    ...feeds.forumPosts.map(
      (post): NotificationHistoryItemJson => ({
        kind: 'forum-post',
        at: post.createdAt.toISOString(),
        unread: post.unread,
        postId: post.postId,
        topicId: post.topicId,
        title: post.title,
        by: post.by,
        quotesMe: post.quotesMe,
        tagsMe: post.tagsMe,
      }),
    ),
    ...feeds.seekExpiries.map(
      (notice): NotificationHistoryItemJson => ({
        kind: 'seek-expired',
        at: notice.expiredAt.toISOString(),
        unread: notice.unread,
        seekId: notice.seekId,
        gameSpecId: notice.gameSpecId,
        daysPerMove: notice.daysPerMove,
        preferredColor: notice.preferredColor,
        rated: notice.rated,
        expiredAt: notice.expiredAt.toISOString(),
        ttlDays: SEEK_TTL_DAYS,
      }),
    ),
    ...ended.map(
      ({ unread, ...game }): NotificationHistoryItemJson => ({
        kind: 'correspondence-ended',
        at: game.endedAt,
        unread,
        ...game,
      }),
    ),
  ];
  items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  return {
    windowDays,
    waiting: { correspondenceYourMove, incomingChallenges, inboxUnread },
    items: items.slice(0, limit),
  };
}
