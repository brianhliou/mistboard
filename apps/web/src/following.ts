// /following (also /friends): the Friends page, the signed-in viewer's own
// people. Self-only surface: every list is keyed by the session, and anonymous
// visitors get a sign-in prompt instead of a redirect so the deep link explains
// itself.
//
// Three tabs (#1427), each its own URL:
// - Following (default): who is online now (a card each, Watch or Challenge),
//   the friend correspondence games waiting on your move, then everyone you
//   follow, most recently active first: player and best rating, your W·D·L
//   against them with a small bar, your last game together, last active, and
//   Watch or Challenge. Unfollow sits in each row's "···" menu. A search box
//   filters by handle or name, client-side (the list is capped at the follow
//   cap, so it arrives whole).
// - Followers (?tab=followers, 2026-10-08): who follows the viewer, newest
//   first.
// - Recent opponents (?tab=recent): accounts the viewer played in the last 30
//   days and does not follow, each with Follow.
//
// Online state comes from /api/relations/online-following, the list the header
// Friends menu reads; the rest from /api/relations/friends.

import './following.css';
import { loginHrefForCurrentPage } from './auth-redirect.js';
import {
  buildFollowButton,
  buildFriendAction,
  buildFriendAvatar,
  type FriendRecord,
  fetchOnlineFriends,
  formatAgo,
  friendActivity,
  type OnlineFriend,
  onlineDot,
  type RecentOpponent,
  ratingLabel,
  safeRoomUrl,
} from './friends-nav.js';
import { variantDisplayLabel } from './game-display.js';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale, localizedHref } from './i18n/locale.js';
import { prependTitleBadge } from './player-titles.js';
import { rivalryHref } from './rivalry-link.js';
import { buildLoadingState, buildNav, buildNotice, fetchCurrentUser } from './site-shell.js';
import { attachUserCard, type UserCardLiveness } from './user-card.js';

export type FollowingEntry = {
  handle: string;
  displayName: string;
  title?: string | null;
  flair?: string | null;
  createdAt: string;
  bestRating: { variant: string; eloRating: number; provisional: boolean } | null;
  gamesTotal: number;
  lastSeenAt: string | null;
  // The viewer's record against this player, counted games only; null when
  // they have not played.
  record: FriendRecord | null;
  lastGameAt: string | null;
};

type YourMoveGame = {
  roomUrl: string;
  gameSpecId: string;
  opponentName: string;
  opponentHandle: string | null;
  opponentFlair: string | null;
  dueAt: string;
};

type FriendsData = {
  following: FollowingEntry[];
  total: number;
  yourMove: YourMoveGame[];
  recentOpponents: RecentOpponent[];
};

// handle is null when the follower's profile may not be linked (private or
// closed): the row shows the name without a link.
type FollowerEntry = {
  handle: string | null;
  displayName: string;
  title?: string | null;
  flair?: string | null;
  createdAt: string;
};

type FollowersPage = {
  entries: FollowerEntry[];
  total: number;
};

type FriendsTab = 'following' | 'followers' | 'recent';

const PAGE_SIZE = 50;

function currentTab(): FriendsTab {
  const tab = new URLSearchParams(window.location.search).get('tab');
  return tab === 'followers' || tab === 'recent' ? tab : 'following';
}

// Most recently active first; never-seen players last; ties by handle so the
// order is stable between loads.
export function sortByLastActive<T extends { handle: string; lastSeenAt: string | null }>(
  entries: readonly T[],
): T[] {
  const time = (iso: string | null) => {
    const value = iso ? new Date(iso).getTime() : Number.NaN;
    return Number.isFinite(value) ? value : null;
  };
  return [...entries].sort((a, b) => {
    const ta = time(a.lastSeenAt);
    const tb = time(b.lastSeenAt);
    if (ta !== tb) {
      if (ta === null) return 1;
      if (tb === null) return -1;
      return tb - ta;
    }
    return a.handle.localeCompare(b.handle);
  });
}

// Handle or display name contains the query, case-insensitive.
export function matchesFriendSearch(
  entry: { handle: string; displayName: string },
  query: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    entry.handle.toLowerCase().includes(needle) || entry.displayName.toLowerCase().includes(needle)
  );
}

export async function mountFollowing(root: HTMLElement): Promise<void> {
  const locale = currentLocale();
  const tab = currentTab();
  root.replaceChildren();
  root.classList.add('landing-page', 'following-route');
  root.append(buildNav(locale), buildLoadingState(t(loadingKey(tab), {}, locale)));

  const user = await fetchCurrentUser().catch(() => null);

  const shell = document.createElement('main');
  shell.className = 'site-section following-shell';
  root.replaceChildren(buildNav(locale), shell);

  if (!user) {
    shell.append(buildSignedOutPrompt(locale));
    return;
  }

  const header = document.createElement('header');
  header.className = 'following-header';

  const heading = document.createElement('h1');
  heading.className = 'site-section-heading';
  heading.textContent = t('following.title', {}, locale);

  const sub = document.createElement('p');
  sub.className = 'following-sub';
  sub.textContent = t(introKey(tab), {}, locale);

  header.append(heading, buildTabs(tab, locale), sub);

  const body = document.createElement('section');
  body.className = 'following-body';
  shell.append(header, body);

  if (tab === 'followers') {
    const firstFollowers = await fetchFollowersPage(0);
    if (!firstFollowers) {
      body.append(
        buildNotice(
          t('following.tabFollowers', {}, locale),
          t('following.followersLoadFailed', {}, locale),
        ),
      );
      return;
    }
    renderFollowers(body, sub, firstFollowers, locale);
    return;
  }

  // Who is online, fetched beside the lists.
  const [data, online] = await Promise.all([fetchFriends(), fetchOnlineFriends()]);
  if (!data) {
    body.append(
      buildNotice(t('following.title', {}, locale), t('following.loadFailed', {}, locale)),
    );
    return;
  }
  if (tab === 'recent') {
    renderRecent(body, data.recentOpponents, locale, user.handle);
    return;
  }
  renderFollowing(body, sub, data, online ?? [], locale, user.handle);
}

function loadingKey(tab: FriendsTab) {
  if (tab === 'followers') return 'following.followersLoading' as const;
  return 'following.loading' as const;
}

function introKey(tab: FriendsTab) {
  if (tab === 'followers') return 'following.followersIntro' as const;
  if (tab === 'recent') return 'following.recentIntro' as const;
  return 'following.intro' as const;
}

function renderFollowing(
  body: HTMLElement,
  countLine: HTMLElement,
  data: FriendsData,
  online: readonly OnlineFriend[],
  locale: Locale,
  viewer: string,
): void {
  let total = data.total;
  const updateCount = () => {
    countLine.textContent = t(
      total === 1 ? 'following.countOne' : 'following.countMany',
      { count: total },
      locale,
    );
  };

  const sections: HTMLElement[] = [];
  if (online.length > 0) sections.push(buildOnlineSection(online, locale));
  if (data.yourMove.length > 0) sections.push(buildYourMoveSection(data.yourMove, locale));

  if (total === 0 || data.following.length === 0) {
    body.replaceChildren(...sections, emptyNote(t('following.empty', {}, locale)));
    return;
  }
  updateCount();

  const onlineByHandle = new Map(online.map((friend) => [friend.handle.toLowerCase(), friend]));

  const listSection = document.createElement('section');
  listSection.className = 'following-list';

  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'following-search';
  search.placeholder = t('following.searchPlaceholder', {}, locale);
  search.setAttribute('aria-label', t('following.searchLabel', {}, locale));
  search.autocomplete = 'off';
  search.spellcheck = false;

  const table = document.createElement('table');
  table.className = 'following-table';
  table.append(buildHead(locale));
  const tbody = document.createElement('tbody');
  table.append(tbody);

  const noMatches = emptyNote('');
  noMatches.classList.add('following-no-matches');
  noMatches.hidden = true;

  const onUnfollowed = (row: HTMLTableRowElement) => {
    row.remove();
    total = Math.max(0, total - 1);
    updateCount();
    if (tbody.childElementCount === 0) {
      listSection.replaceChildren(emptyNote(t('following.empty', {}, locale)));
    }
  };

  for (const entry of sortByLastActive(data.following)) {
    const friend = onlineByHandle.get(entry.handle.toLowerCase()) ?? null;
    tbody.append(buildRow(entry, friend, locale, onUnfollowed, viewer));
  }

  search.addEventListener('input', () => {
    const query = search.value;
    let shown = 0;
    for (const row of tbody.querySelectorAll<HTMLTableRowElement>('tr[data-handle]')) {
      const match = matchesFriendSearch(
        { handle: row.dataset.handle ?? '', displayName: row.dataset.name ?? '' },
        query,
      );
      row.hidden = !match;
      if (match) shown += 1;
    }
    noMatches.hidden = shown > 0;
    noMatches.textContent =
      shown > 0 ? '' : t('following.noMatches', { query: query.trim() }, locale);
  });

  listSection.append(search, table, noMatches);
  body.replaceChildren(...sections, listSection);
}

function emptyNote(text: string): HTMLElement {
  const empty = document.createElement('p');
  empty.className = 'following-empty';
  empty.textContent = text;
  return empty;
}

function sectionShell(className: string, title: string): HTMLElement {
  const section = document.createElement('section');
  section.className = `following-section ${className}`;
  const heading = document.createElement('h2');
  heading.className = 'following-section-title';
  heading.textContent = title;
  section.append(heading);
  return section;
}

// Name link with title badge, for every surface on the page. A null handle
// (a private profile) renders the name unlinked, with no hover card.
function playerLink(
  person: { handle: string | null; displayName: string; title?: string | null },
  locale: Locale,
  live: UserCardLiveness = {},
): HTMLElement {
  const holder = document.createElement(person.handle ? 'a' : 'span');
  holder.className = 'following-player-link';
  if (person.handle && holder instanceof HTMLAnchorElement) {
    holder.href = `/@/${encodeURIComponent(person.handle)}`;
  }
  prependTitleBadge(holder, person.title, locale);
  const name = document.createElement('span');
  name.className = 'following-player-name';
  name.textContent = person.displayName;
  holder.append(name);
  if (person.handle) attachUserCard(holder, person.handle, live);
  return holder;
}

function buildOnlineSection(online: readonly OnlineFriend[], locale: Locale): HTMLElement {
  const section = sectionShell('following-online', t('following.onlineNow', {}, locale));
  const grid = document.createElement('div');
  grid.className = 'following-online-grid';
  for (const friend of online) {
    const card = document.createElement('div');
    card.className = 'following-online-card';
    card.dataset.handle = friend.handle;
    // A card has room for the larger disc.
    const avatar = buildFriendAvatar(friend, locale, 40);
    avatar.append(onlineDot(locale));
    const text = document.createElement('div');
    text.className = 'following-online-text';
    const activity = document.createElement('span');
    activity.className = 'following-online-activity';
    activity.textContent = friendActivity(friend, locale);
    text.append(playerLink(friend, locale, { online: true, playing: friend.playing }), activity);
    card.append(avatar, text);
    const action = buildFriendAction(friend, locale, 'following');
    if (action) card.append(action);
    grid.append(card);
  }
  section.append(grid);
  return section;
}

function buildYourMoveSection(games: readonly YourMoveGame[], locale: Locale): HTMLElement {
  const section = sectionShell('following-your-move', t('following.yourMove', {}, locale));
  const list = document.createElement('ul');
  list.className = 'following-your-move-list';
  for (const game of games) {
    const roomUrl = safeRoomUrl(game.roomUrl);
    if (!roomUrl) continue;
    const item = document.createElement('li');
    item.className = 'following-your-move-row';
    const avatar = buildFriendAvatar(
      { displayName: game.opponentName, handle: game.opponentHandle, flair: game.opponentFlair },
      locale,
    );
    const text = document.createElement('div');
    text.className = 'following-online-text';
    const variant = document.createElement('span');
    variant.className = 'following-online-activity';
    variant.textContent = variantDisplayLabel(game.gameSpecId, locale);
    text.append(
      playerLink({ handle: game.opponentHandle, displayName: game.opponentName }, locale),
      variant,
    );
    const play = document.createElement('a');
    play.className = 'friends-nav-action following-play';
    play.href = roomUrl;
    play.textContent = t('following.play', {}, locale);
    play.setAttribute('aria-label', t('following.playLabel', { name: game.opponentName }, locale));
    item.append(avatar, text, play);
    list.append(item);
  }
  section.append(list);
  return section;
}

// Following | Followers | Recent opponents. Plain links rather than script
// tabs, so each list has its own URL (the bell's overflow row deep-links the
// Followers one).
function buildTabs(active: FriendsTab, locale: Locale): HTMLElement {
  const nav = document.createElement('nav');
  nav.className = 'following-tabs';
  nav.setAttribute('aria-label', t('following.tabsLabel', {}, locale));
  const tabs: Array<[FriendsTab, string, string]> = [
    ['following', '/following', t('following.tabFollowing', {}, locale)],
    ['followers', '/following?tab=followers', t('following.tabFollowers', {}, locale)],
    ['recent', '/following?tab=recent', t('following.tabRecent', {}, locale)],
  ];
  for (const [tab, href, label] of tabs) {
    const link = document.createElement('a');
    link.className = 'following-tab';
    link.href = href;
    link.textContent = label;
    link.dataset.tab = tab;
    if (tab === active) link.setAttribute('aria-current', 'page');
    nav.append(link);
  }
  return nav;
}

function renderRecent(
  body: HTMLElement,
  opponents: RecentOpponent[],
  locale: Locale,
  viewer: string,
): void {
  if (opponents.length === 0) {
    body.replaceChildren(emptyNote(t('following.recentEmpty', {}, locale)));
    return;
  }
  const table = document.createElement('table');
  table.className = 'following-table following-table-recent';
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const key of [
    'following.colPlayer',
    'following.colGamesTogether',
    'following.colLastGame',
  ] as const) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = t(key, {}, locale);
    headRow.append(th);
  }
  const actions = document.createElement('th');
  actions.scope = 'col';
  actions.setAttribute('aria-label', t('friends.online.follow', {}, locale));
  headRow.append(actions);
  thead.append(headRow);
  const tbody = document.createElement('tbody');
  for (const opponent of opponents) {
    const row = document.createElement('tr');
    row.className = 'following-row recent-row';
    row.dataset.handle = opponent.handle;
    const playerCell = document.createElement('td');
    playerCell.className = 'following-player';
    const player = document.createElement('div');
    player.className = 'following-player-cell';
    player.append(buildFriendAvatar(opponent, locale), playerLink(opponent, locale));
    playerCell.append(player);
    const gamesCell = document.createElement('td');
    gamesCell.className = 'following-games';
    // The count opens the rivalry page (#1428).
    const gamesLink = document.createElement('a');
    gamesLink.className = 'following-rivalry-link';
    gamesLink.href = localizedHref(rivalryHref(viewer, opponent.handle, 'friends'), locale);
    gamesLink.textContent = String(opponent.games);
    gamesLink.title = t('rivalry.link', {}, locale);
    gamesCell.append(gamesLink);
    const lastGameCell = document.createElement('td');
    lastGameCell.className = 'following-last-game';
    lastGameCell.textContent = formatAgo(opponent.lastGameAt, locale) ?? '–';
    const actionCell = document.createElement('td');
    actionCell.className = 'following-actions';
    actionCell.append(buildFollowButton(opponent, locale, 'following'));
    row.append(playerCell, gamesCell, lastGameCell, actionCell);
    tbody.append(row);
  }
  table.append(thead, tbody);
  body.replaceChildren(table);
}

function renderFollowers(
  body: HTMLElement,
  countLine: HTMLElement,
  first: FollowersPage,
  locale: Locale,
): void {
  let total = first.total;
  let loaded = first.entries.length;

  if (total === 0) {
    body.replaceChildren(emptyNote(t('following.followersEmpty', {}, locale)));
    return;
  }
  const updateCount = () => {
    countLine.textContent = t(
      total === 1 ? 'following.countOne' : 'following.countMany',
      { count: total },
      locale,
    );
  };
  updateCount();

  const table = document.createElement('table');
  table.className = 'following-table following-table-followers';
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const key of ['following.colPlayer', 'following.colFollowed'] as const) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = t(key, {}, locale);
    headRow.append(th);
  }
  thead.append(headRow);
  const tbody = document.createElement('tbody');
  table.append(thead, tbody);
  for (const entry of first.entries) tbody.append(buildFollowerRow(entry, locale));
  body.replaceChildren(table);

  if (loaded < total) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'following-load-more';
    more.textContent = t('following.loadMore', {}, locale);
    more.addEventListener('click', () => {
      more.disabled = true;
      void fetchFollowersPage(loaded).then((page) => {
        if (!page) {
          more.disabled = false;
          return;
        }
        total = page.total;
        loaded += page.entries.length;
        for (const entry of page.entries) tbody.append(buildFollowerRow(entry, locale));
        updateCount();
        if (loaded < total && page.entries.length > 0) more.disabled = false;
        else more.remove();
      });
    });
    body.append(more);
  }
}

function buildFollowerRow(entry: FollowerEntry, locale: Locale): HTMLTableRowElement {
  const row = document.createElement('tr');
  row.className = 'following-row follower-row';

  const playerCell = document.createElement('td');
  playerCell.className = 'following-player';
  const player = document.createElement('div');
  player.className = 'following-player-cell';
  // A follower whose profile may not be linked gets the same look without
  // the link (or the hover card, which would fetch that profile).
  player.append(buildFriendAvatar(entry, locale), playerLink(entry, locale));
  playerCell.append(player);

  const followedCell = document.createElement('td');
  followedCell.className = 'follower-since';
  followedCell.textContent = formatLastSeen(entry.createdAt, locale);

  row.append(playerCell, followedCell);
  return row;
}

function buildHead(locale: Locale): HTMLTableSectionElement {
  const thead = document.createElement('thead');
  const row = document.createElement('tr');
  for (const [key, className] of [
    ['following.colPlayer', 'following-col-player'],
    ['following.colRecord', 'following-col-record'],
    ['following.colLastGame', 'following-col-last-game'],
    ['following.colLastSeen', 'following-col-last-seen'],
  ] as const) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.className = className;
    th.textContent = t(key, {}, locale);
    row.append(th);
  }
  // The action and "···" columns carry no header text.
  const actions = document.createElement('th');
  actions.scope = 'col';
  actions.colSpan = 2;
  actions.setAttribute('aria-label', t('following.colActions', {}, locale));
  row.append(actions);
  thead.append(row);
  return thead;
}

function buildRecordCell(
  record: FriendRecord | null,
  locale: Locale,
  href: string,
): HTMLTableCellElement {
  const cell = document.createElement('td');
  cell.className = 'following-record';
  const played = record ? record.wins + record.draws + record.losses : 0;
  if (!record || played === 0) {
    cell.textContent = '–';
    return cell;
  }
  const text = document.createElement('span');
  text.className = 'following-record-text';
  text.textContent = `${record.wins} · ${record.draws} · ${record.losses}`;
  const bar = document.createElement('span');
  bar.className = 'following-record-bar';
  bar.setAttribute('aria-hidden', 'true');
  for (const [part, count] of [
    ['win', record.wins],
    ['draw', record.draws],
    ['loss', record.losses],
  ] as const) {
    if (count === 0) continue;
    const segment = document.createElement('span');
    segment.className = `following-record-${part}`;
    segment.style.flexGrow = String(count);
    bar.append(segment);
  }
  // The record opens the rivalry page (#1428).
  const link = document.createElement('a');
  link.className = 'following-record-link following-rivalry-link';
  link.href = href;
  link.title = t('following.recordTitle', record, locale);
  link.append(text, bar);
  cell.append(link);
  return cell;
}

function buildRow(
  entry: FollowingEntry,
  online: OnlineFriend | null,
  locale: Locale,
  onUnfollowed: (row: HTMLTableRowElement) => void,
  viewer: string,
): HTMLTableRowElement {
  const rivalry = localizedHref(rivalryHref(viewer, entry.handle, 'friends'), locale);
  const row = document.createElement('tr');
  row.className = 'following-row';
  row.dataset.handle = entry.handle;
  row.dataset.name = entry.displayName;
  if (online) row.dataset.online = '';

  const playerCell = document.createElement('td');
  playerCell.className = 'following-player';
  const player = document.createElement('div');
  player.className = 'following-player-cell';
  const avatar = buildFriendAvatar(entry, locale);
  if (online) avatar.append(onlineDot(locale));
  const text = document.createElement('div');
  text.className = 'following-player-text';
  const rating = document.createElement('span');
  rating.className = 'following-rating';
  rating.textContent = entry.bestRating ? ratingLabel(entry.bestRating) : '–';
  text.append(
    playerLink(entry, locale, online ? { online: true, playing: online.playing } : {}),
    rating,
  );
  player.append(avatar, text);
  playerCell.append(player);

  const lastGameCell = document.createElement('td');
  lastGameCell.className = 'following-last-game';
  lastGameCell.textContent = formatAgo(entry.lastGameAt, locale) ?? '–';

  const lastSeenCell = document.createElement('td');
  lastSeenCell.className = 'following-last-seen';
  lastSeenCell.textContent = online
    ? t('friends.online.online', {}, locale)
    : formatLastSeen(entry.lastSeenAt, locale);

  const actionCell = document.createElement('td');
  actionCell.className = 'following-actions';
  const friend: OnlineFriend = online ?? {
    handle: entry.handle,
    displayName: entry.displayName,
    rating: entry.bestRating,
    playing: false,
    roomUrl: null,
  };
  const action = buildFriendAction(friend, locale, 'following');
  if (action) actionCell.append(action);

  const moreCell = document.createElement('td');
  moreCell.className = 'following-more-cell';
  moreCell.append(buildMoreMenu(entry, row, locale, onUnfollowed, rivalry));

  row.append(
    playerCell,
    buildRecordCell(entry.record, locale, rivalry),
    lastGameCell,
    lastSeenCell,
    actionCell,
    moreCell,
  );
  return row;
}

// "···": the row's quieter actions: the games together, and Unfollow.
function buildMoreMenu(
  entry: FollowingEntry,
  row: HTMLTableRowElement,
  locale: Locale,
  onUnfollowed: (row: HTMLTableRowElement) => void,
  rivalryLink: string,
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'following-more';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'following-more-toggle';
  toggle.textContent = '···';
  toggle.setAttribute('aria-label', t('following.moreLabel', { name: entry.displayName }, locale));
  toggle.setAttribute('aria-haspopup', 'menu');
  toggle.setAttribute('aria-expanded', 'false');

  const menu = document.createElement('div');
  menu.className = 'following-more-menu';
  menu.setAttribute('role', 'menu');
  menu.hidden = true;

  const unfollow = document.createElement('button');
  unfollow.type = 'button';
  unfollow.className = 'following-unfollow';
  unfollow.setAttribute('role', 'menuitem');
  unfollow.textContent = t('following.unfollow', {}, locale);
  unfollow.addEventListener('click', () => {
    unfollow.disabled = true;
    void fetch(`/api/users/${encodeURIComponent(entry.handle)}/follow`, { method: 'DELETE' })
      .then((resp) => {
        if (resp.ok) onUnfollowed(row);
        else unfollow.disabled = false;
      })
      .catch(() => {
        unfollow.disabled = false;
      });
  });
  const together = document.createElement('a');
  together.className = 'following-menu-link';
  together.setAttribute('role', 'menuitem');
  together.href = rivalryLink;
  together.textContent = t('rivalry.link', {}, locale);
  menu.append(together, unfollow);

  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    const opening = menu.hidden;
    closeMoreMenus();
    if (opening) {
      menu.hidden = false;
      toggle.setAttribute('aria-expanded', 'true');
    }
  });
  wrap.append(toggle, menu);
  ensureMoreDismiss();
  return wrap;
}

function closeMoreMenus(): void {
  for (const menu of document.querySelectorAll<HTMLElement>('.following-more-menu')) {
    menu.hidden = true;
  }
  for (const toggle of document.querySelectorAll<HTMLElement>('.following-more-toggle')) {
    toggle.setAttribute('aria-expanded', 'false');
  }
}

let moreDismissBound = false;
function ensureMoreDismiss(): void {
  if (moreDismissBound) return;
  moreDismissBound = true;
  document.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    if (target?.closest?.('.following-more')) return;
    closeMoreMenus();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeMoreMenus();
  });
}

function buildSignedOutPrompt(locale: Locale): HTMLElement {
  const notice = buildNotice(
    t('following.signedOutTitle', {}, locale),
    t('following.signedOutBody', {}, locale),
  );
  notice.classList.add('following-signed-out');
  const signIn = document.createElement('a');
  signIn.className = 'landing-cta-primary following-sign-in';
  signIn.href = loginHrefForCurrentPage(locale);
  signIn.textContent = t('nav.signIn', {}, locale);
  notice.append(signIn);
  return notice;
}

async function fetchFriends(): Promise<FriendsData | null> {
  const resp = await fetch('/api/relations/friends').catch(() => null);
  if (!resp?.ok) return null;
  try {
    const data = (await resp.json()) as Partial<FriendsData>;
    if (!Array.isArray(data.following)) return null;
    return {
      following: data.following,
      total: typeof data.total === 'number' ? data.total : data.following.length,
      yourMove: Array.isArray(data.yourMove) ? data.yourMove : [],
      recentOpponents: Array.isArray(data.recentOpponents) ? data.recentOpponents : [],
    };
  } catch {
    return null;
  }
}

async function fetchFollowersPage(offset: number): Promise<FollowersPage | null> {
  const resp = await fetch(`/api/relations/followers?offset=${offset}&limit=${PAGE_SIZE}`).catch(
    () => null,
  );
  if (!resp?.ok) return null;
  try {
    return (await resp.json()) as FollowersPage;
  } catch {
    return null;
  }
}

// Last-active as a coarse relative time. NULL (no durable activity recorded)
// renders the quiet "a while ago" fallback rather than an error or a blank.
function formatLastSeen(iso: string | null, locale: Locale): string {
  return formatAgo(iso, locale) ?? t('following.lastSeenUnknown', {}, locale);
}
