// Friends in the site header (lichess parity, lila#21916): a people icon just
// left of the notification bell that opens a panel of the followed players who
// are online right now. It replaced the bottom-corner friends-online pill, which
// sat on the phone move-nav bar (#674).
//
// #1427 reworked it into the Friends surface's front door:
// - The icon sits bare like the bell, with a green count of friends online.
//   The count comes from a cheap summary read on mount (?summary=1); the full
//   list is fetched when the panel opens, not polled: presence is a five-minute
//   window on the server, and a closed panel shows nothing.
// - Each row says what the friend is doing (the game they are playing, your
//   record against them, or their best rating) and carries one action: Watch
//   if they are in a live game, else Challenge (the profile's challenge picker).
// - The footer counts the friend correspondence games waiting on your move.
// - With nobody online it names the friend seen most recently and up to three
//   recent opponents you do not follow, each with Follow.
//
// - account-nav owns signed-in detection, so it mounts this (mountFriendsNav)
//   beside the bell and clears it on sign-out (clearFriendsNavs). account-nav
//   never runs in an embed, so neither does this.
// - Phones (600px and under) have no header icon (friends-nav.css hides it);
//   the site menu's Community > Friends item carries the count instead
//   (decorateSiteMenuFriends).
//
// The avatar, activity line and action helpers are shared with the Friends
// page (following.ts).

import './friends-nav.css';
import { compactPaceLabel } from '@mistboard/game/time-controls';
import { track } from './analytics.js';
import { correspondenceEnabled } from './feature-flags.js';
import { buildFlairIconIfSet } from './flair.js';
import { variantDisplayLabel } from './game-display.js';
import { t } from './i18n/catalog.js';
import { currentLocale, LOCALE_META, type Locale, localizedHref } from './i18n/locale.js';
import { prependTitleBadge } from './player-titles.js';
import { attachUserCard } from './user-card.js';
import { ratingVariantLabel } from './variants.js';

export type FriendRecord = { wins: number; draws: number; losses: number };

export type FriendGame = {
  gameSpecId: string;
  timeControl: { initialMs: number; incrementMs: number; daysPerMove?: number } | null;
};

export type OnlineFriend = {
  handle: string;
  displayName: string;
  title?: string | null;
  flair?: string | null;
  rating: { variant: string; eloRating: number; provisional: boolean } | null;
  playing: boolean;
  // The live room's page, set only while the friend is seated in a playing game.
  roomUrl: string | null;
  // The live game's variant and pace, beside roomUrl.
  game?: FriendGame | null;
  // The viewer's record against this friend (counted games), when any.
  record?: FriendRecord | null;
};

export type RecentOpponent = {
  handle: string;
  displayName: string;
  title?: string | null;
  flair?: string | null;
  games: number;
  lastGameAt: string;
};

export type LastSeenFriend = { handle: string; displayName: string; lastSeenAt: string };

export type OnlineFriendsAnswer = {
  players: OnlineFriend[];
  yourMoveCount: number;
  lastSeen: LastSeenFriend | null;
  recentOpponents: RecentOpponent[];
};

export type FriendsSurface = 'header' | 'menu' | 'following';

const ENDPOINT = '/api/relations/online-following';

// The followed players online now plus the menu's extras, or null when the
// list could not be read (signed out, network, server). Callers treat null as
// "say nothing".
export async function fetchOnlineFriendsAnswer(): Promise<OnlineFriendsAnswer | null> {
  try {
    const resp = await fetch(ENDPOINT, { credentials: 'same-origin' });
    if (!resp.ok) return null;
    const data = (await resp.json()) as Record<string, unknown>;
    if (!Array.isArray(data.players)) return null;
    return {
      players: data.players.filter(isOnlineFriend).map((friend) => ({
        ...friend,
        roomUrl: safeRoomUrl(friend.roomUrl),
      })),
      yourMoveCount: typeof data.yourMoveCount === 'number' ? data.yourMoveCount : 0,
      lastSeen: isLastSeen(data.lastSeen) ? data.lastSeen : null,
      recentOpponents: Array.isArray(data.recentOpponents)
        ? data.recentOpponents.filter(isRecentOpponent)
        : [],
    };
  } catch {
    return null;
  }
}

export async function fetchOnlineFriends(): Promise<OnlineFriend[] | null> {
  return (await fetchOnlineFriendsAnswer())?.players ?? null;
}

// How many friends are online, for the header badge. Null on any failure.
async function fetchOnlineCount(): Promise<number | null> {
  try {
    const resp = await fetch(`${ENDPOINT}?summary=1`, { credentials: 'same-origin' });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { count?: unknown };
    return typeof data.count === 'number' ? data.count : null;
  } catch {
    return null;
  }
}

function isOnlineFriend(value: unknown): value is OnlineFriend {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.handle === 'string' && typeof row.displayName === 'string';
}

function isRecentOpponent(value: unknown): value is RecentOpponent {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.handle === 'string' &&
    typeof row.displayName === 'string' &&
    typeof row.games === 'number'
  );
}

function isLastSeen(value: unknown): value is LastSeenFriend {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.handle === 'string' &&
    typeof row.displayName === 'string' &&
    typeof row.lastSeenAt === 'string'
  );
}

// Only a same-site room page becomes a link.
export function safeRoomUrl(value: unknown): string | null {
  return typeof value === 'string' && value.startsWith('/room/') ? value : null;
}

function countLabel(count: number, locale: Locale): string {
  return t(count === 1 ? 'friends.online.countOne' : 'friends.online.countMany', { count }, locale);
}

// ---------------------------------------------------------------------------
// Shared pieces (the menu and the Friends page)

// The person's flair in a round disc, or the first letter of their name when
// they have none (or the viewer turned flairs off).
export function buildFriendAvatar(
  person: { displayName: string; handle?: string | null; flair?: string | null },
  locale: Locale,
): HTMLElement {
  const avatar = document.createElement('span');
  avatar.className = 'friend-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  const flair = buildFlairIconIfSet(person.flair, { locale });
  if (flair) {
    avatar.classList.add('friend-avatar-flair');
    avatar.append(flair);
  } else {
    avatar.classList.add('friend-avatar-letter');
    const source = person.displayName.trim() || person.handle || '?';
    avatar.textContent = Array.from(source)[0]?.toLocaleUpperCase() ?? '?';
  }
  return avatar;
}

// A game's pace in one word: "10+5", or "3 days" for correspondence.
export function paceLabel(tc: FriendGame['timeControl'], locale: Locale): string | null {
  if (!tc) return null;
  if (tc.daysPerMove != null && tc.daysPerMove > 0) {
    return tc.daysPerMove === 1
      ? t('live.oneDayShort', {}, locale)
      : t('live.daysShort', { count: tc.daysPerMove }, locale);
  }
  if (!Number.isFinite(tc.initialMs) || !Number.isFinite(tc.incrementMs)) return null;
  return compactPaceLabel(tc.initialMs, tc.incrementMs);
}

export function recordLabel(record: FriendRecord, locale: Locale): string {
  return t('friends.online.record', record, locale);
}

export function ratingLabel(rating: NonNullable<OnlineFriend['rating']>): string {
  const value = `${rating.eloRating}${rating.provisional ? '?' : ''}`;
  const variant = ratingVariantLabel(rating.variant);
  return variant ? `${value} ${variant}` : value;
}

// What an online friend is doing, in one line: the game they are in, else the
// viewer's record against them, else their best rating, else just "Online".
export function friendActivity(friend: OnlineFriend, locale: Locale): string {
  if (friend.playing && friend.game) {
    const game = variantDisplayLabel(friend.game.gameSpecId, locale);
    const pace = paceLabel(friend.game.timeControl, locale);
    return t('friends.online.playing', { game: pace ? `${game} · ${pace}` : game }, locale);
  }
  if (friend.playing) return t('friends.online.playingUnknown', {}, locale);
  const record = friend.record;
  if (record && record.wins + record.draws + record.losses > 0) return recordLabel(record, locale);
  if (friend.rating) return ratingLabel(friend.rating);
  return t('friends.online.online', {}, locale);
}

// "Challenge": the profile page's challenge picker. Null when correspondence
// (which the picker offers) is switched off for this build.
export function buildChallengeButton(
  person: { handle: string; displayName: string },
  locale: Locale,
  surface: FriendsSurface,
): HTMLButtonElement | null {
  if (!correspondenceEnabled()) return null;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'friends-nav-action friends-nav-challenge';
  button.textContent = t('friends.online.challenge', {}, locale);
  button.setAttribute(
    'aria-label',
    t('friends.online.challengeLabel', { name: person.displayName }, locale),
  );
  button.addEventListener('click', (event) => {
    event.preventDefault();
    track('friends_challenge_clicked', { surface });
    void import('./challenge-dialog.js').then((m) =>
      m.openChallengeDialog({ displayName: person.displayName, handle: person.handle, locale }),
    );
  });
  return button;
}

// "Watch" for a friend seated in a live game; null otherwise.
export function buildWatchLink(
  friend: OnlineFriend,
  locale: Locale,
  surface: FriendsSurface,
): HTMLAnchorElement | null {
  if (!friend.playing || !friend.roomUrl) return null;
  const watch = document.createElement('a');
  watch.className = 'friends-nav-action friends-nav-watch';
  watch.href = friend.roomUrl;
  watch.textContent = t('friends.online.watch', {}, locale);
  watch.setAttribute(
    'aria-label',
    t('friends.online.watchLabel', { name: friend.displayName }, locale),
  );
  watch.addEventListener('click', () => track('friends_watch_clicked', { surface }));
  return watch;
}

// The one action for a friend: Watch when they are in a live game, else
// Challenge.
export function buildFriendAction(
  friend: OnlineFriend,
  locale: Locale,
  surface: FriendsSurface,
): HTMLElement | null {
  return buildWatchLink(friend, locale, surface) ?? buildChallengeButton(friend, locale, surface);
}

// "Follow" for a recent opponent; turns into a quiet "Following" once it lands.
export function buildFollowButton(
  person: { handle: string; displayName: string },
  locale: Locale,
  surface: FriendsSurface,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'friends-nav-action friends-nav-follow';
  button.textContent = t('friends.online.follow', {}, locale);
  button.setAttribute(
    'aria-label',
    t('friends.online.followLabel', { name: person.displayName }, locale),
  );
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    button.disabled = true;
    void fetch(`/api/users/${encodeURIComponent(person.handle)}/follow`, { method: 'POST' })
      .then((resp) => {
        if (!resp.ok) {
          button.disabled = false;
          return;
        }
        button.textContent = t('friends.online.followed', {}, locale);
        button.removeAttribute('aria-label');
        button.dataset.followed = '';
        track('friends_follow_clicked', { surface });
      })
      .catch(() => {
        button.disabled = false;
      });
  });
  return button;
}

// A past time as a coarse relative phrase ("3 hours ago"), or null when the
// timestamp is missing or unreadable. Intl.RelativeTimeFormat handles every
// locale without catalog plumbing.
export function formatAgo(
  iso: string | null | undefined,
  locale: Locale,
  now = Date.now(),
): string | null {
  if (!iso) return null;
  const timestamp = new Date(iso).getTime();
  if (!Number.isFinite(timestamp)) return null;
  const rtf = new Intl.RelativeTimeFormat(LOCALE_META[locale].dateLocale, { numeric: 'auto' });
  const minutes = Math.floor(Math.max(0, now - timestamp) / 60_000);
  if (minutes < 60) return rtf.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return rtf.format(-hours, 'hour');
  const days = Math.floor(hours / 24);
  if (days < 30) return rtf.format(-days, 'day');
  if (days < 365) return rtf.format(-Math.floor(days / 30), 'month');
  return rtf.format(-Math.floor(days / 365), 'year');
}

// ---------------------------------------------------------------------------
// Header control

let dismissBound = false;
// Each open bumps the control's request number, so a slow answer to an earlier
// open never paints over a newer one.
const requestByControl = new WeakMap<HTMLElement, number>();

export function mountFriendsNav(nav: HTMLElement): void {
  if (nav.querySelector('[data-friends-nav]')) return;
  const locale = currentLocale();

  const control = document.createElement('div');
  control.className = 'notif-nav friends-nav';
  control.dataset.friendsNav = '';

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'notif-nav-trigger friends-nav-trigger';
  trigger.setAttribute('aria-label', t('friends.online.aria', {}, locale));
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.innerHTML = FRIENDS_ICON;

  const panel = document.createElement('div');
  panel.className = 'notif-nav-panel friends-nav-panel';
  panel.id = `friends-nav-panel-${Math.random().toString(36).slice(2, 8)}`;
  panel.setAttribute('role', 'menu');
  panel.setAttribute('aria-label', t('friends.online.aria', {}, locale));
  trigger.setAttribute('aria-controls', panel.id);

  trigger.addEventListener('click', () => {
    if (control.classList.contains('friends-nav-open')) {
      closeFriendsNav(control);
      return;
    }
    for (const other of document.querySelectorAll<HTMLElement>('.friends-nav-open')) {
      if (other !== control) closeFriendsNav(other);
    }
    control.classList.add('friends-nav-open');
    trigger.setAttribute('aria-expanded', 'true');
    void loadPanel(control, panel, locale);
  });

  control.append(trigger, panel);

  // Immediately left of the bell; left of the account menu when there is no
  // bell. Looked up through the whole nav: the account container moves between
  // the utilities and the bar with the breakpoint (site-shell placeNavAccount).
  const anchor = nav.querySelector<HTMLElement>(
    '[data-notification-nav], [data-account-nav], [data-account-slot]',
  );
  if (anchor) anchor.before(control);
  else nav.querySelector('.site-nav-utilities')?.append(control);

  ensureDismiss();
  void fetchOnlineCount().then((count) => {
    // An open panel's full answer is newer than this summary.
    if (count == null || control.dataset.online != null) return;
    renderTriggerCount(control, count, locale);
  });
}

export function clearFriendsNavs(): void {
  for (const el of document.querySelectorAll('[data-friends-nav]')) el.remove();
}

async function loadPanel(control: HTMLElement, panel: HTMLElement, locale: Locale): Promise<void> {
  const request = (requestByControl.get(control) ?? 0) + 1;
  requestByControl.set(control, request);
  const loading = panelNote('loading');
  loading.textContent = t('friends.online.loading', {}, locale);
  panel.replaceChildren(panelHeader(t('friends.online.aria', {}, locale)), loading);

  const answer = await fetchOnlineFriendsAnswer();
  if (requestByControl.get(control) !== request) return;
  if (!control.classList.contains('friends-nav-open')) return;

  if (!answer) {
    const failed = panelNote('error');
    failed.textContent = t('friends.online.loadFailed', {}, locale);
    panel.replaceChildren(
      panelHeader(t('friends.online.aria', {}, locale)),
      failed,
      footer(0, locale),
    );
    return;
  }
  renderTriggerCount(control, answer.players.length, locale);
  panel.replaceChildren(...renderPanel(answer, locale));
  track('friends_menu_opened', { online: answer.players.length, surface: 'header' });
}

// The trigger's green count of friends online; nothing at zero.
function renderTriggerCount(control: HTMLElement, count: number, locale: Locale): void {
  control.dataset.online = String(count);
  const trigger = control.querySelector<HTMLElement>('.friends-nav-trigger');
  if (!trigger) return;
  let badge = trigger.querySelector<HTMLElement>('.friends-nav-count');
  if (count <= 0) {
    badge?.remove();
    trigger.setAttribute('aria-label', t('friends.online.aria', {}, locale));
    return;
  }
  if (!badge) {
    badge = document.createElement('span');
    badge.className = 'friends-nav-count';
    badge.setAttribute('aria-hidden', 'true');
    trigger.append(badge);
  }
  badge.textContent = count > 99 ? '99+' : String(count);
  trigger.setAttribute('aria-label', countLabel(count, locale));
}

function panelHeader(text: string): HTMLElement {
  const header = document.createElement('div');
  header.className = 'notif-nav-header friends-nav-header';
  header.setAttribute('aria-hidden', 'true');
  header.textContent = text;
  return header;
}

function panelNote(state: 'loading' | 'error'): HTMLElement {
  const note = document.createElement('p');
  note.className = 'notif-nav-empty friends-nav-note';
  note.dataset.state = state;
  return note;
}

export function renderPanel(answer: OnlineFriendsAnswer, locale: Locale): HTMLElement[] {
  const friends = answer.players;
  const nodes: HTMLElement[] = [panelHeader(countLabel(friends.length, locale))];
  if (friends.length === 0) {
    nodes.push(renderEmpty(answer, locale));
  } else {
    const list = document.createElement('div');
    list.className = 'friends-nav-list';
    list.setAttribute('role', 'group');
    for (const friend of friends) list.append(renderRow(friend, locale));
    nodes.push(list);
  }
  nodes.push(footer(answer.yourMoveCount, locale));
  return nodes;
}

function renderEmpty(answer: OnlineFriendsAnswer, locale: Locale): HTMLElement {
  const empty = document.createElement('div');
  empty.className = 'friends-nav-empty';
  const title = document.createElement('p');
  title.className = 'friends-nav-empty-title';
  title.textContent = t('friends.online.empty', {}, locale);
  empty.append(title);

  const lastSeen = answer.lastSeen;
  const ago = formatAgo(lastSeen?.lastSeenAt, locale);
  if (lastSeen && ago) {
    const line = document.createElement('p');
    line.className = 'friends-nav-last-seen';
    const link = document.createElement('a');
    link.href = `/@/${encodeURIComponent(lastSeen.handle)}`;
    link.setAttribute('role', 'menuitem');
    link.textContent = lastSeen.displayName;
    const [before, after] = t('friends.online.lastSeen', { name: '\u0000', ago }, locale).split(
      '\u0000',
    );
    line.append(before ?? '', link, after ?? '');
    empty.append(line);
  }

  if (answer.recentOpponents.length > 0) {
    const heading = document.createElement('p');
    heading.className = 'friends-nav-subhead';
    heading.textContent = t('friends.online.recentOpponents', {}, locale);
    const list = document.createElement('div');
    list.className = 'friends-nav-list friends-nav-recent';
    list.setAttribute('role', 'group');
    for (const opponent of answer.recentOpponents.slice(0, 3)) {
      list.append(renderRecentRow(opponent, locale));
    }
    empty.append(heading, list);
  } else if (!lastSeen) {
    const hint = document.createElement('p');
    hint.className = 'friends-nav-empty-hint';
    hint.textContent = t('friends.online.emptyHint', {}, locale);
    empty.append(hint);
  }
  return empty;
}

function personLink(
  person: { handle: string; displayName: string; title?: string | null; flair?: string | null },
  secondLine: string,
  locale: Locale,
  online: boolean,
): HTMLAnchorElement {
  const link = document.createElement('a');
  link.className = 'friends-nav-link';
  link.href = `/@/${encodeURIComponent(person.handle)}`;
  link.setAttribute('role', 'menuitem');
  const avatar = buildFriendAvatar(person, locale);
  if (online) avatar.append(onlineDot(locale));
  const text = document.createElement('span');
  text.className = 'friends-nav-text';
  const nameLine = document.createElement('span');
  nameLine.className = 'friends-nav-name-line';
  prependTitleBadge(nameLine, person.title, locale);
  const name = document.createElement('span');
  name.className = 'friends-nav-name';
  name.textContent = person.displayName;
  nameLine.append(name);
  const activity = document.createElement('span');
  activity.className = 'friends-nav-activity';
  activity.textContent = secondLine;
  text.append(nameLine, activity);
  link.append(avatar, text);
  return link;
}

function renderRow(friend: OnlineFriend, locale: Locale): HTMLElement {
  const row = document.createElement('div');
  row.className = 'friends-nav-row';
  row.dataset.handle = friend.handle;
  const link = personLink(friend, friendActivity(friend, locale), locale, true);
  attachUserCard(link, friend.handle, { online: true, playing: friend.playing });
  row.append(link);

  const action = buildFriendAction(friend, locale, 'header');
  if (action) {
    action.setAttribute('role', 'menuitem');
    row.append(action);
  }
  return row;
}

function renderRecentRow(opponent: RecentOpponent, locale: Locale): HTMLElement {
  const row = document.createElement('div');
  row.className = 'friends-nav-row';
  row.dataset.handle = opponent.handle;
  const games = t(
    opponent.games === 1 ? 'friends.online.gamesOne' : 'friends.online.gamesMany',
    { count: opponent.games },
    locale,
  );
  const link = personLink(opponent, games, locale, false);
  attachUserCard(link, opponent.handle);
  const follow = buildFollowButton(opponent, locale, 'header');
  follow.setAttribute('role', 'menuitem');
  row.append(link, follow);
  return row;
}

function footer(yourMoveCount: number, locale: Locale): HTMLElement {
  const footer = document.createElement('div');
  footer.className = 'notif-nav-footer friends-nav-footer';
  if (yourMoveCount > 0) {
    const yourMove = document.createElement('a');
    yourMove.className = 'notif-nav-link friends-nav-your-move';
    yourMove.href = localizedHref('/correspondence', locale);
    yourMove.setAttribute('role', 'menuitem');
    yourMove.textContent = t(
      yourMoveCount === 1 ? 'friends.online.yourMoveOne' : 'friends.online.yourMoveMany',
      { count: yourMoveCount },
      locale,
    );
    footer.append(yourMove);
  }
  const all = document.createElement('a');
  all.className = 'notif-nav-link friends-nav-all';
  all.href = localizedHref('/following', locale);
  all.setAttribute('role', 'menuitem');
  all.textContent = t('friends.online.all', {}, locale);
  footer.append(all);
  return footer;
}

export function onlineDot(locale: Locale): HTMLElement {
  const dot = document.createElement('span');
  dot.className = 'friends-nav-dot';
  dot.title = t('friends.online.online', {}, locale);
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

function closeFriendsNav(control: HTMLElement, { restoreFocus = false } = {}): void {
  control.classList.remove('friends-nav-open');
  const trigger = control.querySelector<HTMLElement>('.friends-nav-trigger');
  trigger?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) trigger?.focus();
}

function ensureDismiss(): void {
  if (dismissBound) return;
  dismissBound = true;
  document.addEventListener('click', (event) => {
    const target = event.target as Node;
    // A click on a node a re-render already removed is not "outside".
    if (!target.isConnected) return;
    for (const control of document.querySelectorAll<HTMLElement>('.friends-nav-open')) {
      if (!control.contains(target)) closeFriendsNav(control);
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    for (const control of document.querySelectorAll<HTMLElement>('.friends-nav-open')) {
      closeFriendsNav(control, { restoreFocus: control.contains(document.activeElement) });
    }
  });
}

// ---------------------------------------------------------------------------
// Phone site menu: Community > Friends reads "Friends  2 online" when any are.

export async function decorateSiteMenuFriends(panel: HTMLElement, locale: Locale): Promise<void> {
  const link = panel.querySelector<HTMLElement>('a[data-nav-href="/following"]');
  if (!link) return;
  const friends = await fetchOnlineFriends();
  if (!friends || !link.isConnected) return;
  track('friends_menu_opened', { online: friends.length, surface: 'menu' });
  if (friends.length === 0) return;
  link.querySelector('.site-menu-count')?.remove();
  const count = document.createElement('span');
  count.className = 'site-menu-count';
  count.textContent = t('friends.online.menuCount', { count: friends.length }, locale);
  const label = link.querySelector('span');
  if (label) label.after(count);
  else link.append(count);
}

// Lucide "users": two heads, the nav's 18px outline weight.
const FRIENDS_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>';
