import './notification-nav.css';
import { getAchievementDefinition, getAchievementLevel } from '@mistboard/game/achievements';
import { botLadderByFamilyId, botLadderForGameSpec } from '@mistboard/game/bot-ladders';
import { readAccountPreferences } from './account-preferences.js';
import { loginHrefForCurrentPage } from './auth-redirect.js';
import { startFormPrefillHref } from './correspondence-model.js';
import { ladderEngineOffered } from './duck-xiangqi-engine-access.js';
import { terminationLabel, terminationVariant, variantDisplayLabel } from './game-display.js';
import {
  type GuestBotLadderUnlock,
  markGuestBotLadderUnlocksSeen,
  readGuestBotLadderUnlocks,
} from './guest-bot-ladder.js';
import { type I18nKey, t } from './i18n/catalog.js';
import { finishedGameHref } from './variant-tenant/registry.js';

// A reusable nav notification button: a bell + count badge that aggregates every
// registered source. account-nav owns signed-in detection and the nav
// MutationObserver, so it mounts the bell (via mountNotificationBell) and tears
// it down on sign-out; this module owns the registry, rendering, and refresh.
//
// Sources used to fetch independently, which meant every new notification kind
// cost each signed-in client another request on every poll. They now read out
// of one /api/notifications snapshot: a source is a pure function from counts
// to rows, so adding a kind costs one server field and one closure and no extra
// network traffic.

// The panel groups rows by what they ask of the user. 'waiting' is live state
// that stays until acted on (your move, a challenge, unread messages); 'new' is
// a watermarked feed told once (followers, forum replies, lapsed seeks). Left
// unset, a row takes 'new' from a source that has markSeen and 'waiting' from
// one that does not. The footer is one fixed link to /notifications, the full
// history; idle shortcuts (Inbox, Correspondence with nothing pending) left it
// on 2026-12-07, since the nav already reaches both.
export type NotificationSection = 'waiting' | 'new';
export const NOTIFICATIONS_PAGE_HREF = '/notifications';
// Picks the row's icon.
export type NotificationKind =
  | 'move'
  | 'challenge'
  | 'message'
  | 'follower'
  | 'reply'
  | 'quote'
  | 'mention'
  | 'expired'
  | 'ended'
  | 'achievement';

export type NotificationEntry = {
  label: string;
  href: string;
  // A muted second line, clamped to one line (a forum topic's title).
  detail?: string;
  kind?: NotificationKind;
  section?: NotificationSection;
};
export type NotificationSnapshot = { count: number; entries: NotificationEntry[] };

// A row as the panel draws it: section and icon resolved against its source,
// and the unread dot set. The dot marks rows from a watermarked source, which
// the open clears: it shows for the open that first sees the row, and the row
// is gone on the next.
type PanelEntry = NotificationEntry & {
  section: NotificationSection;
  unread: boolean;
};
type PanelSnapshot = { count: number; entries: PanelEntry[] };

// One new follower, newest first. handle is null when their profile may not be
// linked (private or closed): the row names them and links to your Followers
// list instead.
export type NewFollowerNotification = {
  handle: string | null;
  displayName: string;
};

// The private Followers list (the Followers tab of /following).
export const FOLLOWERS_LIST_HREF = '/following?tab=followers';

export type ForumWatchNotification = {
  topicId: string;
  slug: string;
  title: string;
  unread: number;
  firstUnreadPostId: string;
  // Set when one of the unread posts quotes the user: the row says who and
  // links to the quoting post instead of the oldest unread reply.
  quote: { postId: string; by: string | null } | null;
  // The same when the newest such post tags them. Never set beside quote.
  mention: { postId: string; by: string | null } | null;
};

// One public board seek of yours that lapsed with no taker, with its terms so
// the row can offer to post it again prefilled.
export type SeekExpiryNotification = {
  seekId: string;
  gameSpecId: string;
  daysPerMove: number;
  preferredColor: 'first' | 'second' | 'random';
  rated: boolean;
  ttlDays: number;
};

// One correspondence game that ended since the player last looked, not by
// their own act. Only the result, how it ended, the variant and the opponent's
// name: never a board, so a fog game says nothing its replay would hide.
export type CorrespondenceEndedNotification = {
  roomId: string;
  gameSpecId: string;
  outcome: 'won' | 'lost' | 'draw';
  termination: string;
  // handle is null when the opponent's profile may not be linked.
  opponent: { handle: string | null; displayName: string } | null;
};

// One newly earned achievement (or the highest unseen rung of a bot ladder /
// leveling family), linking straight to the player's achievements page.
export type AchievementNotification = {
  achievementId: string;
  awardedAt: string;
  handle: string;
};

// Mirrors the payload of GET /api/notifications (apps/server/src/routes/notifications.ts).
export type NotificationCounts = {
  inboxUnread: number;
  correspondenceYourMove: number;
  newFollowers: number;
  // The newest of them (capped server-side), one bell row each.
  followedBy: NewFollowerNotification[];
  // Watched forum topics with unread replies: topics, not replies, so one
  // busy thread is a 1 on the badge, not a 40.
  forumTopics: number;
  // The rows behind forumTopics, capped server-side, most recent first.
  forumWatched: ForumWatchNotification[];
  incomingChallenges: number;
  // Lapsed board seeks not yet seen, and the newest of them (capped server-side).
  seekExpiries: number;
  seekExpired: SeekExpiryNotification[];
  // Correspondence games that ended unseen, and the newest of them (capped
  // server-side). Same watermark as the /correspondence page's "New" tag.
  correspondenceFinished: number;
  correspondenceFinishedGames: CorrespondenceEndedNotification[];
  // Newly earned achievements since achievements_seen_at (223), collapsed per
  // leveling family so skipping levels counts as 1.
  newAchievements: number;
  achievementsUnlocked: AchievementNotification[];
};

const EMPTY_COUNTS: NotificationCounts = {
  inboxUnread: 0,
  correspondenceYourMove: 0,
  newFollowers: 0,
  followedBy: [],
  forumTopics: 0,
  forumWatched: [],
  incomingChallenges: 0,
  seekExpiries: 0,
  seekExpired: [],
  correspondenceFinished: 0,
  correspondenceFinishedGames: [],
  newAchievements: 0,
  achievementsUnlocked: [],
};

export type NotificationSource = {
  // Pure: turns the shared snapshot into this source's badge count and panel
  // rows. Must not throw; a source that cannot read its field returns zero.
  read(counts: NotificationCounts): NotificationSnapshot;
  // Watermarked feeds (new followers, forum replies) clear when the user opens
  // the panel, which is the moment they have actually seen the rows. Live-state
  // sources (unread DMs, your-move games, pending challenges) omit this: their
  // count must survive being looked at, because the work is still outstanding.
  markSeen?(): Promise<void>;
  // The icon for rows that do not name their own kind.
  kind?: NotificationKind;
};

const sources: NotificationSource[] = [];
let lastSnapshot: PanelSnapshot = { count: 0, entries: [] };
let dismissBound = false;
let refreshTimer: number | null = null;
let visibilityBound = false;

export function registerNotificationSource(source: NotificationSource): void {
  sources.push(source);
}

// Test-only. The registry is process-wide and main.ts fills it once at boot, so
// clearNotificationBells() deliberately does NOT clear it (a sign-out must not
// leave a signed-back-in session with no sources). Tests that register their
// own sources need a way to not leak them into the next test.
export function resetNotificationSourcesForTest(): void {
  sources.length = 0;
  lastSnapshot = { count: 0, entries: [] };
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

async function markKindSeen(
  kind:
    | 'followers'
    | 'forum-replies'
    | 'seek-expiries'
    | 'correspondence-finished'
    | 'achievements',
): Promise<void> {
  await fetch('/api/notifications/seen', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind }),
  }).catch(() => null);
}

/** Mark unseen achievement notifications as seen and refresh the nav bell. */
export async function markAchievementsNotificationsSeen(): Promise<void> {
  await markKindSeen('achievements');
  await refreshNotifications();
}

// Games awaiting the player's move: a row only while one is waiting.
export const correspondenceNotificationSource: NotificationSource = {
  read: (counts) => {
    if (!readAccountPreferences().correspondenceBell) return { count: 0, entries: [] };
    const count = counts.correspondenceYourMove;
    if (count === 0) return { count: 0, entries: [] };
    return {
      count,
      entries: [
        {
          label: `${count} ${plural(count, 'game needs', 'games need')} your move`,
          href: '/correspondence',
          kind: 'move',
        },
      ],
    };
  },
};

// Unread DM threads: a row only while one is unread.
export const inboxNotificationSource: NotificationSource = {
  read: (counts) => {
    if (!readAccountPreferences().inboxBell) return { count: 0, entries: [] };
    const count = counts.inboxUnread;
    if (count === 0) return { count: 0, entries: [] };
    return {
      count,
      entries: [
        {
          label: `${count} unread ${plural(count, 'message', 'messages')}`,
          href: '/inbox',
          kind: 'message',
        },
      ],
    };
  },
};

// New followers since the user last opened the bell: one row per follower
// (the server caps them), naming them and linking to their profile, plus one
// overflow row to the private Followers list when there are more. Only the
// followed account sees these (2026-10-08); there is still no public
// followers list or count.
export const followersNotificationSource: NotificationSource = {
  read: (counts) => {
    if (!readAccountPreferences().followersBell) return { count: 0, entries: [] };
    const count = counts.newFollowers;
    if (count === 0) return { count: 0, entries: [] };
    const entries: NotificationEntry[] = counts.followedBy.slice(0, count).map(followerRow);
    const more = count - entries.length;
    if (more > 0) {
      const key: I18nKey =
        entries.length > 0
          ? more === 1
            ? 'following.bellMoreOne'
            : 'following.bellMoreMany'
          : more === 1
            ? 'following.bellNewOne'
            : 'following.bellNewMany';
      entries.push({
        label: t(key, { count: more }),
        href: FOLLOWERS_LIST_HREF,
        kind: 'follower',
      });
    }
    return { count, entries };
  },
  markSeen: () => markKindSeen('followers'),
  kind: 'follower',
};

export function followerRow(follower: NewFollowerNotification): NotificationEntry {
  return {
    label: t('following.bellFollowedYou', { name: follower.displayName }),
    href: follower.handle ? `/@/${encodeURIComponent(follower.handle)}` : FOLLOWERS_LIST_HREF,
    kind: 'follower',
  };
}

// Unread replies in topics the user watches (their own threads, threads they
// replied in, threads they chose to follow). One row per topic, deep-linked to
// the first unread reply, plus a single overflow row when the server capped
// the list. Never a row per reply.
export const forumNotificationSource: NotificationSource = {
  read: (counts) => {
    if (!readAccountPreferences().forumBell) return { count: 0, entries: [] };
    const count = counts.forumTopics;
    if (count === 0) return { count: 0, entries: [] };
    // The action leads and the topic title sits under it, muted and clamped,
    // so a long title never wraps the row to three bold lines.
    const entries: NotificationEntry[] = counts.forumWatched.map((row) => {
      const addressed = row.quote ?? row.mention;
      const name = addressed?.by ?? t('notifications.someone');
      return {
        label: row.quote
          ? t('notifications.forumQuoted', { name })
          : row.mention
            ? t('notifications.forumTagged', { name })
            : `${row.unread} new ${plural(row.unread, 'reply', 'replies')}`,
        detail: row.title,
        href: `/forum/redirect/post/${encodeURIComponent(addressed?.postId ?? row.firstUnreadPostId)}`,
        kind: row.quote ? 'quote' : row.mention ? 'mention' : 'reply',
      };
    });
    const more = count - entries.length;
    if (more > 0) {
      entries.push({
        label: `${more} ${entries.length > 0 ? 'more ' : ''}${plural(more, 'topic', 'topics')} with new replies`,
        href: '/forum',
      });
    }
    return { count, entries };
  },
  markSeen: () => markKindSeen('forum-replies'),
  kind: 'reply',
};

// Direct challenges waiting on an answer. Live state, so no markSeen: an
// unanswered challenge keeps its badge until it is accepted, declined, or
// expires.
export const challengesNotificationSource: NotificationSource = {
  read: (counts) => {
    if (!readAccountPreferences().challengesBell) return { count: 0, entries: [] };
    const count = counts.incomingChallenges;
    if (count === 0) return { count: 0, entries: [] };
    return {
      count,
      entries: [
        {
          label: `${count} ${plural(count, 'challenge', 'challenges')} waiting for you`,
          // The "Challenges for you" section, which lists the same rows
          // (correspondence.ts INCOMING_ANCHOR).
          href: '/correspondence#incoming',
          kind: 'challenge',
        },
      ],
    };
  },
};

// Public board seeks that lapsed with no taker. One row per seek (the server
// caps them), each linking to /correspondence with the start form prefilled so
// posting it again is one click. Seen on open like the other feeds, so a lapsed
// seek is told once and never nags.
export const seekExpiryNotificationSource: NotificationSource = {
  read: (counts) => {
    if (!readAccountPreferences().correspondenceBell) return { count: 0, entries: [] };
    const count = counts.seekExpiries;
    if (count === 0) return { count: 0, entries: [] };
    const entries: NotificationEntry[] = counts.seekExpired.map(seekExpiryRow);
    const more = count - entries.length;
    if (more > 0) {
      entries.push({
        label: `${more} more open ${plural(more, 'game', 'games')} expired with no taker`,
        href: '/correspondence',
      });
    }
    return { count, entries };
  },
  markSeen: () => markKindSeen('seek-expiries'),
  kind: 'expired',
};

export function seekExpiryRow(notice: SeekExpiryNotification): NotificationEntry {
  return {
    label: `Your open ${variantDisplayLabel(notice.gameSpecId)} game expired`,
    detail: `No taker in ${notice.ttlDays} days. Post it again`,
    href: startFormPrefillHref(notice),
  };
}

// Correspondence games that ended while the player was away (Brian,
// 2026-10-14: a lost game simply vanished). One row per game (the server caps
// them), saying who it was against and whether they won, lost or drew, with how
// it ended and the variant under it, linked to the finished game. Never for a
// game the player ended themselves (resigned, or made the winning move). Seen
// on open, and opening /correspondence clears it too: one watermark for both.
export const correspondenceFinishedNotificationSource: NotificationSource = {
  read: (counts) => {
    if (!readAccountPreferences().correspondenceBell) return { count: 0, entries: [] };
    const count = counts.correspondenceFinished;
    if (count === 0) return { count: 0, entries: [] };
    const entries: NotificationEntry[] = counts.correspondenceFinishedGames
      .slice(0, count)
      .map(correspondenceEndedRow);
    const more = count - entries.length;
    if (more > 0) {
      const key: I18nKey =
        entries.length > 0
          ? more === 1
            ? 'correspondence.bellEndedMoreOne'
            : 'correspondence.bellEndedMoreMany'
          : more === 1
            ? 'correspondence.bellEndedOne'
            : 'correspondence.bellEndedMany';
      entries.push({ label: t(key, { count: more }), href: '/correspondence' });
    }
    return { count, entries };
  },
  markSeen: () => markKindSeen('correspondence-finished'),
  kind: 'ended',
};

export function correspondenceEndedRow(game: CorrespondenceEndedNotification): NotificationEntry {
  const opponent = game.opponent
    ? game.opponent.handle
      ? `@${game.opponent.handle}`
      : game.opponent.displayName
    : t('correspondence.bellEndedOpponent');
  const key: I18nKey =
    game.outcome === 'won'
      ? 'correspondence.bellEndedWon'
      : game.outcome === 'lost'
        ? 'correspondence.bellEndedLost'
        : 'correspondence.bellEndedDraw';
  const reason = terminationLabel(game.termination, terminationVariant(game.gameSpecId));
  const variant = variantDisplayLabel(game.gameSpecId);
  return {
    label: t(key, { opponent }),
    detail: reason ? `${reason} · ${variant}` : variant,
    href: finishedGameHref(game.roomId, game.gameSpecId),
  };
}

export function achievementBellRow(row: AchievementNotification): NotificationEntry | null {
  const href = `/@/${encodeURIComponent(row.handle)}/achievements`;
  const level = getAchievementLevel(row.achievementId);
  if (level) {
    if (level.family.kind === 'bot-ladder') {
      const ladder = botLadderByFamilyId(level.family.id);
      const rung = ladder?.rungs[level.index];
      if (!ladder || !rung) return null;
      const variant = variantDisplayLabel(ladder.gameSpecId);
      const mastered = level.index === ladder.rungs.length - 1;
      return {
        label: mastered
          ? t('profile.bellBotLadderMastered', { variant })
          : t('profile.bellBotLadderCleared', { variant, bot: rung.shortLabel }),
        detail: t('profile.achievementBotLadderDesc', { variant, bot: rung.name }),
        href,
        kind: 'achievement',
      };
    }
    return {
      label: t(level.family.titleKey as I18nKey, { count: level.level.threshold }),
      detail: t('profile.bellAchievementUnlocked'),
      href,
      kind: 'achievement',
    };
  }
  const definition = getAchievementDefinition(row.achievementId);
  if (!definition) return null;
  return {
    label: t(definition.titleKey as I18nKey),
    detail: t('profile.bellAchievementUnlocked'),
    href,
    kind: 'achievement',
  };
}

// Newly earned achievements since the player last opened the bell or visited
// their achievements page. Simultaneous levels of the same family collapse on
// the server to one row for the highest level reached.
export const achievementsNotificationSource: NotificationSource = {
  read: (counts) => {
    const count = counts.newAchievements;
    if (count === 0) return { count: 0, entries: [] };
    const entries: NotificationEntry[] = [];
    for (const row of counts.achievementsUnlocked.slice(0, count)) {
      const entry = achievementBellRow(row);
      if (entry) entries.push(entry);
    }
    const more = count - entries.length;
    if (more > 0) {
      const handle = counts.achievementsUnlocked[0]?.handle;
      const href = handle ? `/@/${encodeURIComponent(handle)}/achievements` : '/account';
      const key: I18nKey =
        entries.length > 0
          ? more === 1
            ? 'profile.bellAchievementsMoreOne'
            : 'profile.bellAchievementsMoreMany'
          : more === 1
            ? 'profile.bellAchievementsNewOne'
            : 'profile.bellAchievementsNewMany';
      entries.push({ label: t(key, { count: more }), href, kind: 'achievement' });
    }
    return { count, entries };
  },
  markSeen: () => markKindSeen('achievements'),
  kind: 'achievement',
};

export function mountNotificationBell(nav: HTMLElement): void {
  if (sources.length === 0) return;
  const utilities = nav.querySelector<HTMLElement>('.site-nav-utilities');
  if (!utilities) return;
  // Through the nav, not the utilities: site-shell can move the account
  // container, and the bell with it, up onto the bar (placeNavAccount).
  if (nav.querySelector('[data-notification-nav]')) return;

  const control = document.createElement('div');
  control.className = 'notif-nav';
  control.dataset.notificationNav = '';

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'notif-nav-trigger';
  trigger.setAttribute('aria-label', 'Notifications');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.innerHTML = BELL_ICON;

  const badge = document.createElement('span');
  badge.className = 'notif-nav-badge';
  badge.hidden = true;
  trigger.append(badge);

  const panel = document.createElement('div');
  panel.className = 'notif-nav-panel';
  panel.setAttribute('role', 'menu');
  panel.setAttribute('aria-label', 'Notifications');

  trigger.addEventListener('click', () => {
    if (control.classList.contains('notif-nav-open')) {
      closeBell(control);
      return;
    }
    for (const other of document.querySelectorAll<HTMLElement>('.notif-nav-open')) {
      if (other !== control) closeBell(other);
    }
    control.classList.add('notif-nav-open');
    trigger.setAttribute('aria-expanded', 'true');
    void markOpenedSourcesSeen();
  });

  control.append(trigger, panel);

  // Sit just left of the account menu. The account slot lives inside the
  // .site-nav-account container (site-shell.ts), which sits in the utilities
  // on desktop and phones and up on the bar on tablets, so look through the
  // whole nav and insert as the account's sibling rather than assuming the
  // utilities are its parent (that assumption threw NotFoundError and left
  // the signed-in menu unmounted).
  const scope = utilities.closest<HTMLElement>('.site-nav') ?? utilities;
  const account = scope.querySelector<HTMLElement>('[data-account-nav], [data-account-slot]');
  if (account) account.before(control);
  else utilities.append(control);

  ensureDismiss();
  ensureRefreshLoop();
  applySnapshot(control);
  void refreshNotifications();
}

export function clearNotificationBells(): void {
  for (const el of document.querySelectorAll('[data-notification-nav]')) el.remove();
  if (refreshTimer !== null) {
    window.clearInterval(refreshTimer);
    refreshTimer = null;
  }
}

// Fetch the shared counts once and repaint every mounted bell. Called on mount;
// callers (e.g. after a move) can re-invoke to refresh without a page load.
export async function refreshNotifications(): Promise<void> {
  if (sources.length === 0) return;
  const counts = await fetchNotificationCounts();
  const snapshots = sources.map((source) => {
    try {
      return { source, snapshot: source.read(counts) };
    } catch {
      return { source, snapshot: { count: 0, entries: [] } as NotificationSnapshot };
    }
  });
  lastSnapshot = {
    count: snapshots.reduce((total, { snapshot }) => total + snapshot.count, 0),
    entries: snapshots.flatMap(({ source, snapshot }) =>
      snapshot.entries.map((entry) => panelEntry(entry, source)),
    ),
  };
  for (const control of document.querySelectorAll<HTMLElement>('[data-notification-nav]')) {
    applySnapshot(control);
  }
}

function panelEntry(entry: NotificationEntry, source: NotificationSource): PanelEntry {
  const watermarked = typeof source.markSeen === 'function';
  const section = entry.section ?? (watermarked ? 'new' : 'waiting');
  const kind = entry.kind ?? source.kind;
  return {
    ...entry,
    ...(kind ? { kind } : {}),
    section,
    unread: watermarked,
  };
}

async function fetchNotificationCounts(): Promise<NotificationCounts> {
  const resp = await fetch('/api/notifications').catch(() => null);
  // A 401 (signed out) or a transient failure reads as "nothing pending"
  // rather than leaving the last counts on screen, so a stale badge never
  // outlives the session it belonged to.
  if (!resp?.ok) return EMPTY_COUNTS;
  const data = (await resp.json().catch(() => null)) as Partial<NotificationCounts> | null;
  if (!data) return EMPTY_COUNTS;
  const read = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  return {
    inboxUnread: read(data.inboxUnread),
    correspondenceYourMove: read(data.correspondenceYourMove),
    newFollowers: read(data.newFollowers),
    followedBy: readFollowedBy(data.followedBy),
    forumTopics: read(data.forumTopics),
    forumWatched: readForumWatched(data.forumWatched),
    incomingChallenges: read(data.incomingChallenges),
    seekExpiries: read(data.seekExpiries),
    seekExpired: readSeekExpired(data.seekExpired),
    correspondenceFinished: read(data.correspondenceFinished),
    correspondenceFinishedGames: readCorrespondenceFinished(data.correspondenceFinishedGames),
    newAchievements: read(data.newAchievements),
    achievementsUnlocked: readAchievementsUnlocked(data.achievementsUnlocked),
  };
}

function readAchievementsUnlocked(value: unknown): AchievementNotification[] {
  if (!Array.isArray(value)) return [];
  const rows: AchievementNotification[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (
      typeof row.achievementId !== 'string' ||
      row.achievementId === '' ||
      typeof row.handle !== 'string' ||
      row.handle === ''
    ) {
      continue;
    }
    rows.push({
      achievementId: row.achievementId,
      awardedAt: typeof row.awardedAt === 'string' ? row.awardedAt : '',
      handle: row.handle,
    });
  }
  return rows;
}

// Defensive parse of the ended-game rows, same posture as readForumWatched: a
// row with no room or variant is dropped rather than linked to nowhere.
function readCorrespondenceFinished(value: unknown): CorrespondenceEndedNotification[] {
  if (!Array.isArray(value)) return [];
  const rows: CorrespondenceEndedNotification[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (typeof row.roomId !== 'string' || row.roomId === '' || typeof row.gameSpecId !== 'string')
      continue;
    const outcome = row.outcome;
    if (outcome !== 'won' && outcome !== 'lost' && outcome !== 'draw') continue;
    const seat = row.opponent as Record<string, unknown> | null | undefined;
    const opponent =
      seat && typeof seat === 'object' && typeof seat.displayName === 'string'
        ? {
            handle: typeof seat.handle === 'string' && seat.handle !== '' ? seat.handle : null,
            displayName: seat.displayName,
          }
        : null;
    rows.push({
      roomId: row.roomId,
      gameSpecId: row.gameSpecId,
      outcome,
      termination: typeof row.termination === 'string' ? row.termination : '',
      opponent,
    });
  }
  return rows;
}

// Defensive parse of the new-follower rows, same posture as readForumWatched:
// a row with no name is dropped, and a handle that is not a string reads as
// "do not link".
function readFollowedBy(value: unknown): NewFollowerNotification[] {
  if (!Array.isArray(value)) return [];
  const rows: NewFollowerNotification[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (typeof row.displayName !== 'string' || row.displayName.trim() === '') continue;
    rows.push({
      handle: typeof row.handle === 'string' && row.handle !== '' ? row.handle : null,
      displayName: row.displayName,
    });
  }
  return rows;
}

// Defensive parse of the expired-seek rows, same posture as readForumWatched.
function readSeekExpired(value: unknown): SeekExpiryNotification[] {
  if (!Array.isArray(value)) return [];
  const rows: SeekExpiryNotification[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (
      typeof row.seekId !== 'string' ||
      typeof row.gameSpecId !== 'string' ||
      typeof row.daysPerMove !== 'number' ||
      !Number.isFinite(row.daysPerMove) ||
      typeof row.ttlDays !== 'number' ||
      !Number.isFinite(row.ttlDays)
    ) {
      continue;
    }
    const side = row.preferredColor;
    rows.push({
      seekId: row.seekId,
      gameSpecId: row.gameSpecId,
      daysPerMove: row.daysPerMove,
      preferredColor: side === 'first' || side === 'second' ? side : 'random',
      rated: row.rated === true,
      ttlDays: row.ttlDays,
    });
  }
  return rows;
}

// Defensive parse of the per-topic rows: a malformed row is dropped rather
// than rendered as a link to nowhere.
function readForumWatched(value: unknown): ForumWatchNotification[] {
  if (!Array.isArray(value)) return [];
  const rows: ForumWatchNotification[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (
      typeof row.topicId !== 'string' ||
      typeof row.slug !== 'string' ||
      typeof row.title !== 'string' ||
      typeof row.firstUnreadPostId !== 'string' ||
      typeof row.unread !== 'number' ||
      !Number.isFinite(row.unread) ||
      row.unread <= 0
    ) {
      continue;
    }
    rows.push({
      topicId: row.topicId,
      slug: row.slug,
      title: row.title,
      unread: Math.floor(row.unread),
      firstUnreadPostId: row.firstUnreadPostId,
      quote: readPostBy(row.quote),
      mention: readPostBy(row.mention),
    });
  }
  return rows;
}

function readPostBy(value: unknown): { postId: string; by: string | null } | null {
  if (!value || typeof value !== 'object') return null;
  const post = value as Record<string, unknown>;
  if (typeof post.postId !== 'string') return null;
  return { postId: post.postId, by: typeof post.by === 'string' ? post.by : null };
}

// Opening the panel is the read receipt for every watermarked source. Fires
// once per open, then refreshes so the cleared counts leave the badge.
async function markOpenedSourcesSeen(): Promise<void> {
  const pending = sources.filter((source) => source.markSeen).map((source) => source.markSeen?.());
  if (pending.length === 0) return;
  await Promise.all(pending);
  await refreshNotifications();
}

function applySnapshot(control: HTMLElement): void {
  const badge = control.querySelector<HTMLElement>('.notif-nav-badge');
  if (badge) {
    badge.textContent = String(lastSnapshot.count);
    badge.hidden = lastSnapshot.count === 0;
  }
  // An open panel keeps the rows it opened with. Opening is the read receipt,
  // and the refresh that follows must not pull a row out from under the cursor
  // before it can be clicked; closing re-renders from the latest snapshot, so
  // the next open starts fresh.
  if (control.classList.contains('notif-nav-open')) return;
  const panel = control.querySelector<HTMLElement>('.notif-nav-panel');
  if (!panel) return;
  panel.replaceChildren(...renderPanel(lastSnapshot.entries));
}

const SECTION_TITLES: Record<NotificationSection, string> = {
  waiting: 'Waiting on you',
  new: 'New',
};

function renderPanel(entries: PanelEntry[]): HTMLElement[] {
  const header = document.createElement('div');
  header.className = 'notif-nav-header';
  header.setAttribute('aria-hidden', 'true');
  header.textContent = 'Notifications';
  const nodes: HTMLElement[] = [header];

  for (const section of ['waiting', 'new'] as const) {
    const rows = entries.filter((entry) => entry.section === section);
    if (rows.length === 0) continue;
    const group = document.createElement('div');
    group.className = 'notif-nav-section';
    group.dataset.section = section;
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', SECTION_TITLES[section]);
    const title = document.createElement('div');
    title.className = 'notif-nav-section-title';
    title.setAttribute('aria-hidden', 'true');
    title.textContent = SECTION_TITLES[section];
    group.append(title, ...rows.map(renderRow));
    nodes.push(group);
  }

  if (nodes.length === 1) {
    const empty = document.createElement('p');
    empty.className = 'notif-nav-empty';
    empty.textContent = "You're all caught up";
    nodes.push(empty);
  }

  nodes.push(renderFooter([{ label: t('notifications.allLink'), href: NOTIFICATIONS_PAGE_HREF }]));
  return nodes;
}

function renderFooter(links: Array<{ label: string; href: string }>): HTMLElement {
  const footer = document.createElement('div');
  footer.className = 'notif-nav-footer';
  footer.setAttribute('role', 'group');
  footer.setAttribute('aria-label', 'Shortcuts');
  for (const entry of links) {
    const link = document.createElement('a');
    link.className = 'notif-nav-link';
    link.href = entry.href;
    link.setAttribute('role', 'menuitem');
    link.textContent = entry.label;
    footer.append(link);
  }
  return footer;
}

// The bell's row, for the /notifications page: same icon, label, detail and
// unread dot, without the menu role.
export function renderNotificationRow(
  entry: NotificationEntry & { unread: boolean },
): HTMLAnchorElement {
  const row = renderRow({ ...entry, section: entry.section ?? 'new' });
  row.removeAttribute('role');
  return row;
}

function renderRow(entry: PanelEntry): HTMLAnchorElement {
  const link = document.createElement('a');
  link.className = 'notif-nav-item';
  link.href = entry.href;
  link.setAttribute('role', 'menuitem');
  if (entry.kind) link.dataset.kind = entry.kind;

  const glyph = document.createElement('span');
  glyph.className = 'notif-nav-icon';
  glyph.innerHTML = KIND_ICONS[entry.kind ?? 'generic'];

  const text = document.createElement('span');
  text.className = 'notif-nav-text';
  const label = document.createElement('span');
  label.className = 'notif-nav-label';
  label.textContent = entry.label;
  text.append(label);
  if (entry.detail) {
    const detail = document.createElement('span');
    detail.className = 'notif-nav-detail';
    detail.textContent = entry.detail;
    detail.title = entry.detail;
    text.append(detail);
  }
  link.append(glyph, text);

  if (entry.unread) {
    link.dataset.unread = '';
    const dot = document.createElement('span');
    dot.className = 'notif-nav-dot';
    dot.setAttribute('aria-hidden', 'true');
    link.append(dot);
  }
  return link;
}

function closeBell(control: HTMLElement): void {
  control.classList.remove('notif-nav-open');
  control.querySelector('.notif-nav-trigger')?.setAttribute('aria-expanded', 'false');
  if (control.dataset.guestNotificationNav !== undefined) applyGuestPanel(control);
  else applySnapshot(control);
}

// The guest bell (decided 2026-12-07). A signed-out player has no account bell;
// after they beat a ladder bot, this session gets one: a trophy row per ladder
// (the highest rung beaten) linking to the next bot, and a sign-in link to keep
// progress. It reads only sessionStorage (guest-bot-ladder.ts), never the
// network, and account-nav removes it on sign-in.
export function guestBotLadderRow(unlock: GuestBotLadderUnlock): NotificationEntry | null {
  const ladder = botLadderForGameSpec(unlock.gameSpecId);
  const rung = ladder?.rungs[unlock.rungIndex];
  if (!ladder || !rung) return null;
  const variant = variantDisplayLabel(ladder.gameSpecId);
  const next = ladder.rungs[unlock.rungIndex + 1];
  const challenge = next && ladderEngineOffered(next.engineId) ? next : undefined;
  const base = `/?play=computer&gameSpecId=${encodeURIComponent(ladder.gameSpecId)}`;
  return {
    label: next
      ? t('profile.bellBotLadderCleared', { variant, bot: rung.shortLabel })
      : t('profile.bellBotLadderMastered', { variant }),
    ...(challenge ? { detail: t('live.botLadderChallengeNext', { bot: challenge.name }) } : {}),
    href: challenge ? `${base}&engineId=${encodeURIComponent(challenge.engineId)}` : base,
    kind: 'achievement',
  };
}

export function guestSignInHref(): string {
  return loginHrefForCurrentPage();
}

export function mountGuestNotificationBell(nav: HTMLElement): void {
  const utilities = nav.querySelector<HTMLElement>('.site-nav-utilities');
  if (!utilities) return;
  const scope = utilities.closest<HTMLElement>('.site-nav') ?? utilities;
  // Idempotent and silent: account-nav calls this on every DOM mutation while
  // signed out, so it changes nothing unless a bell is missing and owed.
  if (scope.querySelector('[data-guest-notification-nav]')) return;
  if (readGuestBotLadderUnlocks().length === 0) return;

  const control = document.createElement('div');
  control.className = 'notif-nav';
  control.dataset.guestNotificationNav = '';

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'notif-nav-trigger';
  trigger.setAttribute('aria-label', 'Notifications');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.innerHTML = BELL_ICON;
  const badge = document.createElement('span');
  badge.className = 'notif-nav-badge';
  badge.hidden = true;
  trigger.append(badge);

  const panel = document.createElement('div');
  panel.className = 'notif-nav-panel';
  panel.setAttribute('role', 'menu');
  panel.setAttribute('aria-label', 'Notifications');

  trigger.addEventListener('click', () => {
    if (control.classList.contains('notif-nav-open')) {
      closeBell(control);
      return;
    }
    for (const other of document.querySelectorAll<HTMLElement>('.notif-nav-open')) {
      if (other !== control) closeBell(other);
    }
    control.classList.add('notif-nav-open');
    trigger.setAttribute('aria-expanded', 'true');
    // Opening is the read receipt: the badge clears now, the dots on close.
    markGuestBotLadderUnlocksSeen();
    badge.hidden = true;
    badge.textContent = '0';
  });

  control.append(trigger, panel);
  const account = scope.querySelector<HTMLElement>('[data-account-nav], [data-account-slot]');
  if (account) account.before(control);
  else utilities.append(control);
  // The phone bar has no room for the wordmark beside this bell (site-shell.css).
  scope.classList.add('site-nav--guest-bell');
  ensureDismiss();
  applyGuestPanel(control);
}

// Repaint mounted guest bells and mount any that are now owed (after a guest
// wins a ladder game).
export function refreshGuestNotificationBells(): void {
  for (const nav of document.querySelectorAll<HTMLElement>('.site-nav')) {
    mountGuestNotificationBell(nav);
  }
  for (const control of document.querySelectorAll<HTMLElement>('[data-guest-notification-nav]')) {
    applyGuestPanel(control);
  }
}

export function clearGuestNotificationBells(): void {
  for (const el of document.querySelectorAll('[data-guest-notification-nav]')) el.remove();
  for (const nav of document.querySelectorAll('.site-nav--guest-bell')) {
    nav.classList.remove('site-nav--guest-bell');
  }
}

function applyGuestPanel(control: HTMLElement): void {
  const unlocks = readGuestBotLadderUnlocks();
  const unseen = unlocks.filter((unlock) => !unlock.seen).length;
  const badge = control.querySelector<HTMLElement>('.notif-nav-badge');
  if (badge) {
    badge.textContent = String(unseen);
    badge.hidden = unseen === 0;
  }
  if (control.classList.contains('notif-nav-open')) return;
  const panel = control.querySelector<HTMLElement>('.notif-nav-panel');
  if (!panel) return;
  const header = document.createElement('div');
  header.className = 'notif-nav-header';
  header.setAttribute('aria-hidden', 'true');
  header.textContent = 'Notifications';
  const group = document.createElement('div');
  group.className = 'notif-nav-section';
  group.dataset.section = 'new';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', t('notifications.guestSession'));
  const title = document.createElement('div');
  title.className = 'notif-nav-section-title';
  title.setAttribute('aria-hidden', 'true');
  title.textContent = t('notifications.guestSession');
  group.append(title);
  for (const unlock of unlocks) {
    const entry = guestBotLadderRow(unlock);
    if (entry) group.append(renderRow({ ...entry, section: 'new', unread: !unlock.seen }));
  }
  panel.replaceChildren(
    header,
    group,
    renderFooter([{ label: t('live.botLadderGuestSignIn'), href: guestSignInHref() }]),
  );
}

function ensureDismiss(): void {
  if (dismissBound) return;
  dismissBound = true;
  document.addEventListener('click', (event) => {
    const target = event.target as Node;
    for (const control of document.querySelectorAll<HTMLElement>('.notif-nav-open')) {
      if (!control.contains(target)) closeBell(control);
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    for (const control of document.querySelectorAll<HTMLElement>('.notif-nav-open'))
      closeBell(control);
  });
}

function ensureRefreshLoop(): void {
  if (refreshTimer === null) {
    refreshTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshNotifications();
    }, 60_000);
  }
  if (visibilityBound) return;
  visibilityBound = true;
  document.addEventListener('visibilitychange', () => {
    if (
      document.visibilityState === 'visible' &&
      document.querySelector('[data-notification-nav]')
    ) {
      void refreshNotifications();
    }
  });
}

// Bell drawn for the nav: knob, flared rim and a round clapper. The usual
// arc clapper read as a stray "U" under the bell at 18px.
const BELL_SHAPE =
  '<path d="M12 2.75v1.75"/><path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z"/><circle cx="12" cy="21" r="1.6" fill="currentColor" stroke="none"/>';
const BELL_ICON = `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${BELL_SHAPE}</svg>`;

// Row icons are line glyphs (the generic row gets the bell outline): 24px
// grid, 2px round strokes, currentColor, drawn at 16px.
const icon = (body: string): string =>
  `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;

const KIND_ICONS: Record<NotificationKind | 'generic', string> = {
  move: icon('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  challenge: icon(
    '<path d="M14.5 17.5 3 6V3h3l11.5 11.5"/><path d="m13 19 6-6"/><path d="m16 16 4 4"/><path d="m19 21 2-2"/><path d="M14.5 6.5 18 3h3v3l-3.5 3.5"/><path d="m5 14 4 4"/><path d="m7 17-3 3"/><path d="m3 19 2 2"/>',
  ),
  message: icon('<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>'),
  follower: icon(
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6"/><path d="M22 11h-6"/>',
  ),
  reply: icon('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>'),
  quote: icon(
    '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 8v3"/><path d="M12 8v3"/>',
  ),
  // An at sign.
  mention: icon(
    '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
  ),
  expired: icon(
    '<path d="M5 22h14"/><path d="M5 2h14"/><path d="M17 22v-4.17a2 2 0 0 0-.59-1.42L12 12l-4.41 4.41A2 2 0 0 0 7 17.83V22"/><path d="M7 2v4.17a2 2 0 0 0 .59 1.42L12 12l4.41-4.41A2 2 0 0 0 17 6.17V2"/>',
  ),
  // A flag: the game is over.
  ended: icon('<path d="M4 22V4"/><path d="M4 4h12l-2 4 2 4H4"/>'),
  // A trophy: an achievement or bot-ladder rung was unlocked.
  achievement: icon(
    '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
  ),
  generic: icon(BELL_SHAPE),
};
