// /notifications: the bell's full history (decided 2026-12-07). The bell shows
// what is unread now; this page keeps the last 30 days, read or not, newest
// first, so a row the player opened the bell past is still findable.
//
// Signed in, it reads GET /api/notifications/history (self-only, never
// cached) and draws every row with the bell's own row builders (same label,
// detail and link), laid out as an inbox: rows grouped by day (Today,
// Yesterday, Earlier this week, Older), a tinted icon tile on the left (an
// achievement's own glyph or its variant's marker, in its metal), a compact
// relative time and the unread dot on the right, and the whole row as the
// link. Opening the page advances no watermark, so the bell keeps its badge;
// "Mark all as read" does, through the bell's own POST /api/notifications/seen.
// Signed out, it shows a sign-in card and this session's guest bot-ladder
// unlocks, if any.

import './notification-nav.css';
import './seat-disc-ink.css';
import './notifications-page.css';
import {
  botLadderByFamilyId,
  collapseAchievementNotifications,
  getAchievementDefinition,
  getAchievementLevel,
} from '@mistboard/game';
import { readGuestBotLadderUnlocks } from './guest-bot-ladder.js';
import { type I18nKey, t } from './i18n/catalog.js';
import { currentLocale, LOCALE_META, type Locale } from './i18n/locale.js';
import {
  achievementBellRow,
  challengesNotificationSource,
  correspondenceEndedRow,
  correspondenceNotificationSource,
  followerRow,
  guestBotLadderRow,
  guestSignInHref,
  inboxNotificationSource,
  type NotificationCounts,
  type NotificationEntry,
  refreshNotifications,
  renderNotificationRow,
  seekExpiryRow,
} from './notification-nav.js';
import {
  compactRelativeTime,
  type DayBucket,
  groupByDay,
  spokenRelativeTime,
} from './notifications-when.js';
import { buildLoadingState, buildNav } from './site-shell.js';
import { buildUiIcon, type UiIconName } from './ui-icon.js';
import { isVariantMarkerId, renderVariantMarker } from './variant-markers.js';

// Mirrors NotificationHistoryPayload (apps/server/src/routes/notifications.ts).
type HistoryItem = { at: string; unread: boolean } & (
  | { kind: 'achievement'; achievementId: string; awardedAt: string; handle: string }
  | { kind: 'follower'; handle: string | null; displayName: string; followedAt: string }
  | {
      kind: 'forum-post';
      postId: string;
      topicId: string;
      title: string;
      by: string | null;
      quotesMe: boolean;
      tagsMe: boolean;
    }
  | {
      kind: 'seek-expired';
      seekId: string;
      gameSpecId: string;
      daysPerMove: number;
      preferredColor: 'first' | 'second' | 'random';
      rated: boolean;
      expiredAt: string;
      ttlDays: number;
    }
  | {
      kind: 'correspondence-ended';
      roomId: string;
      gameSpecId: string;
      outcome: 'won' | 'lost' | 'draw';
      termination: string;
      endedAt: string;
      opponent: { handle: string | null; displayName: string } | null;
    }
);

export type NotificationHistory = {
  windowDays: number;
  waiting: { correspondenceYourMove: number; incomingChallenges: number; inboxUnread: number };
  items: HistoryItem[];
};

type FetchResult =
  | { kind: 'ok'; history: NotificationHistory }
  | { kind: 'signed-out' }
  | { kind: 'error' };

// The window the server keeps (persistence.NOTIFICATION_HISTORY_WINDOW_DAYS);
// the signed-out card names it without a request.
const GUEST_WINDOW_DAYS = 30;

// The watermark each history kind clears through POST /api/notifications/seen.
const SEEN_KIND: Record<HistoryItem['kind'], string> = {
  achievement: 'achievements',
  follower: 'followers',
  'forum-post': 'forum-replies',
  'seek-expired': 'seek-expiries',
  'correspondence-ended': 'correspondence-finished',
};

const DAY_TITLE_KEY: Record<DayBucket, I18nKey> = {
  today: 'notifications.dayToday',
  yesterday: 'notifications.dayYesterday',
  'this-week': 'notifications.dayThisWeek',
  older: 'notifications.dayOlder',
};

async function fetchHistory(): Promise<FetchResult> {
  const resp = await fetch('/api/notifications/history', {
    headers: { accept: 'application/json' },
  }).catch(() => null);
  if (!resp) return { kind: 'error' };
  if (resp.status === 401) return { kind: 'signed-out' };
  if (!resp.ok) return { kind: 'error' };
  try {
    const history = (await resp.json()) as NotificationHistory;
    if (!history || !Array.isArray(history.items)) return { kind: 'error' };
    return { kind: 'ok', history };
  } catch {
    return { kind: 'error' };
  }
}

export async function mountNotificationsPage(
  root: HTMLElement,
  options: { now?: Date } = {},
): Promise<void> {
  const locale = currentLocale();
  root.replaceChildren();
  root.classList.add('landing-page', 'notifications-route');
  root.append(buildNav(locale), buildLoadingState(t('notifications.title', {}, locale)));

  const result = await fetchHistory();
  const now = options.now ?? new Date();

  const shell = document.createElement('main');
  shell.className = 'site-section notifications-shell';
  root.replaceChildren(buildNav(locale), shell);

  if (result.kind === 'signed-out') {
    shell.append(buildHeader(locale, null), ...buildSignedOut(locale, now));
    return;
  }
  if (result.kind === 'error') {
    const failed = document.createElement('p');
    failed.className = 'notifications-empty';
    failed.textContent = t('notifications.loadFailed', {}, locale);
    shell.append(buildHeader(locale, null), failed);
    return;
  }
  const { history } = result;
  const header = buildHeader(locale, history);
  shell.append(header, ...buildSignedIn(history, locale, now));
  wireMarkAllRead(shell, header, history, locale);
}

function buildHeader(locale: Locale, history: NotificationHistory | null): HTMLElement {
  const header = document.createElement('header');
  header.className = 'notifications-header';
  const titles = document.createElement('div');
  titles.className = 'notifications-titles';
  const heading = document.createElement('h1');
  heading.className = 'site-section-heading notifications-heading';
  heading.textContent = t('notifications.title', {}, locale);
  titles.append(heading);
  if (history) {
    const unread = unreadBellCount(history.items);
    if (unread > 0) {
      const pill = document.createElement('span');
      pill.className = 'notifications-new-pill';
      pill.textContent = t('notifications.newCount', { count: unread }, locale);
      heading.append(pill);
    }
    const subtitle = document.createElement('p');
    subtitle.className = 'notifications-subtitle';
    subtitle.textContent = t('notifications.subtitle', { days: history.windowDays }, locale);
    titles.append(subtitle);
  }
  header.append(titles);
  return header;
}

// The "N new" pill counts in the bell's units, so the two never disagree:
// unseen levels of one achievement family are 1 (the bell's collapse), and
// unread replies in one forum topic are 1 (the bell counts topics). The rows
// below still list every award and every post.
export function unreadBellCount(items: readonly HistoryItem[]): number {
  const unread = items.filter((item) => item.unread);
  const achievements = collapseAchievementNotifications(
    unread.flatMap((item) =>
      item.kind === 'achievement'
        ? [{ achievementId: item.achievementId, awardedAt: new Date(item.awardedAt) }]
        : [],
    ),
  ).length;
  const topics = new Set(
    unread.flatMap((item) => (item.kind === 'forum-post' ? [item.topicId] : [])),
  ).size;
  const rest = unread.filter(
    (item) => item.kind !== 'achievement' && item.kind !== 'forum-post',
  ).length;
  return achievements + topics + rest;
}

function buildSignedOut(locale: Locale, now: Date): HTMLElement[] {
  const card = document.createElement('section');
  card.className = 'notifications-signed-out notifications-state-card';
  const art = document.createElement('span');
  art.className = 'notifications-state-art';
  art.append(buildUiIcon('notification'));
  const title = document.createElement('h2');
  title.className = 'notifications-state-title';
  title.textContent = t('notifications.signedOutTitle', {}, locale);
  const hint = document.createElement('p');
  hint.className = 'notifications-state-hint';
  hint.textContent = t('notifications.signedOutHint', { days: GUEST_WINDOW_DAYS }, locale);
  const signIn = document.createElement('a');
  signIn.className = 'notifications-sign-in notifications-button notifications-button-primary';
  signIn.href = guestSignInHref();
  signIn.textContent = t('notifications.signIn', {}, locale);
  card.append(art, title, hint, signIn);

  const rows: Row[] = readGuestBotLadderUnlocks().flatMap((unlock) => {
    const entry = guestBotLadderRow(unlock);
    if (!entry) return [];
    return [{ entry, unread: !unlock.seen, at: null, art: guestLadderArt(unlock.gameSpecId) }];
  });
  if (rows.length === 0) return [card];
  return [
    buildSection(t('notifications.guestSession', {}, locale), rows, locale, now, {
      section: 'new',
    }),
    card,
  ];
}

function buildSignedIn(history: NotificationHistory, locale: Locale, now: Date): HTMLElement[] {
  const nodes: HTMLElement[] = [];

  // Live state reads through the bell's own sources, so their preferences and
  // wording match the bell exactly.
  const counts = { ...emptyCounts(), ...history.waiting };
  const waiting: Row[] = [
    correspondenceNotificationSource,
    challengesNotificationSource,
    inboxNotificationSource,
  ].flatMap((source) =>
    source.read(counts).entries.map((entry) => ({ entry, unread: false, at: null })),
  );
  if (waiting.length > 0) {
    nodes.push(
      buildSection(t('notifications.waiting', {}, locale), waiting, locale, now, {
        section: 'waiting',
      }),
    );
  }

  const recent: Row[] = history.items.flatMap((item) => {
    const entry = historyEntry(item, locale);
    return entry ? [{ entry, unread: item.unread, at: item.at, ...rowLook(item) }] : [];
  });
  if (recent.length === 0) {
    nodes.push(buildEmpty(history.windowDays, locale));
    return nodes;
  }
  for (const group of groupByDay(recent, now)) {
    nodes.push(
      buildSection(t(DAY_TITLE_KEY[group.bucket], {}, locale), group.rows, locale, now, {
        section: 'new',
        day: group.bucket,
      }),
    );
  }
  return nodes;
}

function buildEmpty(windowDays: number, locale: Locale): HTMLElement {
  const card = document.createElement('section');
  card.className = 'notifications-empty notifications-state-card';
  const art = document.createElement('span');
  art.className = 'notifications-state-art';
  art.append(buildUiIcon('notification'));
  const title = document.createElement('h2');
  title.className = 'notifications-state-title';
  title.textContent = t('notifications.emptyTitle', {}, locale);
  const hint = document.createElement('p');
  hint.className = 'notifications-state-hint';
  hint.textContent = t('notifications.emptyHint', { days: windowDays }, locale);
  const play = document.createElement('a');
  play.className = 'notifications-button notifications-button-secondary';
  play.href = '/';
  play.textContent = t('notifications.emptyCta', {}, locale);
  card.append(art, title, hint, play);
  return card;
}

export function historyEntry(
  item: HistoryItem,
  locale: Locale = currentLocale(),
): NotificationEntry | null {
  switch (item.kind) {
    case 'achievement':
      return achievementBellRow(item);
    case 'follower':
      return followerRow(item);
    case 'forum-post': {
      const name = item.by ?? t('notifications.someone', {}, locale);
      return {
        label: item.quotesMe
          ? t('notifications.forumQuoted', { name }, locale)
          : item.tagsMe
            ? t('notifications.forumTagged', { name }, locale)
            : t('notifications.forumReplied', { name }, locale),
        detail: item.title,
        href: `/forum/redirect/post/${encodeURIComponent(item.postId)}`,
        kind: item.quotesMe ? 'quote' : item.tagsMe ? 'mention' : 'reply',
      };
    }
    case 'seek-expired':
      return { ...seekExpiryRow(item), kind: 'expired' };
    case 'correspondence-ended':
      return { ...correspondenceEndedRow(item), kind: 'ended' };
    default:
      return null;
  }
}

// What the icon tile shows beyond the bell's kind glyph: an achievement's own
// glyph or its ladder variant's marker, in the tier's metal, and a finished
// game's outcome for its tint.
type RowLook = {
  art?: Element;
  metal?: string;
  outcome?: 'won' | 'lost' | 'draw';
  historyKind?: HistoryItem['kind'];
};

type Row = { entry: NotificationEntry; unread: boolean; at: string | null } & RowLook;

function rowLook(item: HistoryItem): RowLook {
  if (item.kind === 'correspondence-ended') {
    return { outcome: item.outcome, historyKind: item.kind };
  }
  if (item.kind !== 'achievement') return { historyKind: item.kind };
  const level = getAchievementLevel(item.achievementId);
  if (level) {
    const art =
      level.family.kind === 'bot-ladder'
        ? ladderMarker(level.family.id)
        : buildUiIcon(`achievement-${level.family.icon}` as UiIconName);
    return { art, metal: level.level.metal, historyKind: item.kind };
  }
  const definition = getAchievementDefinition(item.achievementId);
  if (!definition) return { historyKind: item.kind };
  return {
    art: buildUiIcon(`achievement-${definition.icon}` as UiIconName),
    metal: definition.tier === 'badge' ? 'gold' : undefined,
    historyKind: item.kind,
  };
}

// The ladder's variant marker, the art the achievements page seats in the
// card's medallion.
function ladderMarker(familyId: string): Element {
  const gameSpecId = botLadderByFamilyId(familyId)?.gameSpecId;
  return (gameSpecId && guestLadderArt(gameSpecId)) || buildUiIcon('achievement-bot-ladder');
}

function guestLadderArt(gameSpecId: string): Element | undefined {
  if (!isVariantMarkerId(gameSpecId)) return undefined;
  const holder = document.createElement('span');
  holder.className = 'notifications-row-marker';
  holder.innerHTML = renderVariantMarker(gameSpecId, { size: 26, label: '' });
  return holder;
}

function buildSection(
  title: string,
  rows: Row[],
  locale: Locale,
  now: Date,
  options: { section: 'waiting' | 'new'; day?: DayBucket },
): HTMLElement {
  const group = document.createElement('section');
  group.className = 'notifications-section';
  group.dataset.section = options.section;
  if (options.day) group.dataset.day = options.day;
  const heading = document.createElement('h2');
  heading.className = 'notifications-section-title';
  heading.textContent = title;
  const list = document.createElement('ul');
  list.className = 'notifications-list';
  for (const row of rows) {
    const item = document.createElement('li');
    item.className = 'notifications-item';
    item.append(buildRow(row, locale, now));
    list.append(item);
  }
  group.append(heading, list);
  return group;
}

function buildRow(row: Row, locale: Locale, now: Date): HTMLAnchorElement {
  const link = renderNotificationRow({ ...row.entry, unread: row.unread });
  link.classList.add('notifications-row');
  if (row.metal) link.dataset.metal = row.metal;
  if (row.outcome) link.dataset.outcome = row.outcome;
  if (row.historyKind) link.dataset.historyKind = row.historyKind;

  const icon = link.querySelector<HTMLElement>('.notif-nav-icon');
  if (icon && row.art) {
    icon.replaceChildren(row.art);
    icon.dataset.art = '';
  }

  if (row.unread) {
    const marker = document.createElement('span');
    marker.className = 'visually-hidden notifications-unread-marker';
    marker.textContent = `${t('notifications.unread', {}, locale)}: `;
    link.querySelector('.notif-nav-text')?.prepend(marker);
  }

  // Time and dot share one right-hand column, so a read row's time lines up
  // with an unread one's.
  const meta = document.createElement('span');
  meta.className = 'notifications-meta';
  if (row.at) meta.append(buildTime(row.at, locale, now));
  const dot = link.querySelector('.notif-nav-dot');
  if (dot) meta.append(dot);
  link.append(meta);
  return link;
}

function buildTime(iso: string, locale: Locale, now: Date): HTMLElement {
  const time = document.createElement('time');
  time.className = 'notifications-time';
  time.dateTime = iso;
  const date = new Date(iso);
  if (!Number.isNaN(date.getTime())) {
    const intl = LOCALE_META[locale].dateLocale;
    time.textContent = compactRelativeTime(date, now, intl, t('notifications.justNow', {}, locale));
    time.title = date.toLocaleString(intl, { dateStyle: 'medium', timeStyle: 'short' });
    time.setAttribute('aria-label', spokenRelativeTime(date, now, intl));
  }
  return time;
}

// "Mark all as read" advances every watermark that still has an unread row
// here (the same POST the bell sends when it opens), then clears the dots in
// place and refreshes the bell. Shown only when something is unread.
function wireMarkAllRead(
  shell: HTMLElement,
  header: HTMLElement,
  history: NotificationHistory,
  locale: Locale,
): void {
  const kinds = new Set(history.items.filter((item) => item.unread).map((i) => SEEN_KIND[i.kind]));
  if (kinds.size === 0) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'notifications-mark-all';
  button.textContent = t('notifications.markAllRead', {}, locale);
  button.addEventListener('click', async () => {
    button.disabled = true;
    const results = await Promise.all(
      [...kinds].map((kind) =>
        fetch('/api/notifications/seen', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ kind }),
        })
          .then((resp) => resp.ok)
          .catch(() => false),
      ),
    );
    if (results.some((ok) => !ok)) {
      button.disabled = false;
      return;
    }
    for (const row of shell.querySelectorAll<HTMLElement>('.notifications-row[data-unread]')) {
      if (row.closest('[data-section="waiting"]')) continue;
      delete row.dataset.unread;
      row.querySelector('.notif-nav-dot')?.remove();
      row.querySelector('.notifications-unread-marker')?.remove();
    }
    header.querySelector('.notifications-new-pill')?.remove();
    button.remove();
    void refreshNotifications();
  });
  header.append(button);
}

function emptyCounts(): NotificationCounts {
  return {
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
}
