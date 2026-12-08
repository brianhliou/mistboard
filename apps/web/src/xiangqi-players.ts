import { personNameForLocale } from '@mistboard/game';
// Player pages over the broadcast archive (docs-private/players/
// players-surface-spec.md): /players, the index, and /players/<slug>, one
// player with every board they sat at. Both read the derived index the server
// builds from finished A-level boards; nothing here is authored.
//
// Styled with the broadcast surface's own classes (xqb-*): a player page is the
// same kind of page as an event page, and the reader crosses between them.
import './seat-disc-ink.css';
import './xiangqi-broadcast.css';
import './xiangqi-players.css';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale, localizedHref } from './i18n/locale.js';
import {
  cxaGroupFor,
  cxaPointsFor,
  cxaRatingsFor,
  type PlayerGroup,
} from './players/cxa-coverage.js';
import { CXA_POINTS_LISTS } from './players/cxa-points.js';
import { CXA_LISTS } from './players/cxa-ratings.js';
import { eccoEnglish } from './players/ecco-english.js';
import {
  type BoardFilter,
  type Colour,
  ECCO_FAMILY_KEYS,
  filterBoards,
  filterFromSearch,
  type Opening,
  type OpeningRow,
  openingsOf,
  opponentsOf,
  type Record3,
  recordByColour,
  recordOf,
  searchFromFilter,
} from './players/player-stats.js';
import { playerTitleFor } from './players/player-title.js';
import { PLAYER_PROFILES, PLAYER_TITLES, type PlayerTitle } from './players/profiles.js';
import { ratingHistoryFigure } from './players/rating-history-chart.js';
import { MATCH_FIXING_ARTICLE_PATH, sanctionFor, sanctionSentence } from './players/sanctions.js';
import {
  type SourcedPlayerPhoto,
  XIANGQIQIPU_CREDIT,
  XIANGQIQIPU_PHOTOS,
} from './players/xiangqiqipu-photos.js';
import { seatDiscEl } from './seat-disc.js';
import { buildLoadingState, buildNav, buildNotice } from './site-shell.js';
import { countText, localName, localTitle } from './xiangqi-broadcast-names.js';
import {
  type BroadcastRailItem,
  broadcastCount,
  broadcastRoundName,
  broadcastSecondaryName,
  broadcastSectionLayout,
  rightsContactNote,
} from './xiangqi-broadcast-pages.js';

export type PlayerEventRecord = {
  tourSlug: string;
  tourName: string;
  tourNameEn: string | null;
  level: 'A' | 'B' | 'C' | null;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  firstPlayedOn: string | null;
  lastPlayedOn: string | null;
};

export type PlayerRecord = {
  slug: string;
  name: string;
  nameEn: string | null;
  /** The name in the characters the player writes it in, when the source's
   *  simplified spelling is not that (趙奕帆, #605). Shown on every locale;
   *  `name` stays the key the CXA lists are read by. */
  nameOwn?: string;
  federation: string | null;
  federationEn: string | null;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  events: PlayerEventRecord[];
  firstPlayedOn: string | null;
  lastPlayedOn: string | null;
  /** On a CXA list with no game in the archive, listed by the server
   *  (cxa-listed-players.ts): the page is the list's facts and an empty games
   *  state. Absent on every player with games. */
  cxaOnly?: boolean;
  puzzleCount?: number;
};

export type PlayerBoardRecord = {
  boardId: string;
  tourSlug: string;
  tourName: string;
  tourNameEn: string | null;
  roundId: string;
  roundName: string;
  roundNameEn?: string | null;
  playedOn: string | null;
  colour: 'red' | 'black';
  opponent: { name: string; nameEn: string | null; nameOwn?: string; slug: string | null };
  result: '1-0' | '0-1' | '1/2-1/2' | '*';
  outcome: 'win' | 'draw' | 'loss';
  plyCount: number;
  sourceUrl: string | null;
  /** "C70 五七炮对屏风马进３卒"; absent from responses that predate the field. */
  opening?: string | null;
};

type PlayersIndexResponse = { players: PlayerRecord[] };
type PlayerResponse = { player: PlayerRecord; boards: PlayerBoardRecord[] };

export async function mountXiangqiPlayersIndex(root: HTMLElement): Promise<void> {
  setRoot(root, t('broadcast.loadingPlayers'));
  try {
    const data = await fetchJson<PlayersIndexResponse>('/api/xiangqi/players');
    root.replaceChildren(buildNav(), renderIndex(data.players).main);
  } catch (err) {
    renderError(root, err);
  }
}

export async function mountXiangqiPlayer(root: HTMLElement, slug: string): Promise<void> {
  setRoot(root, t('broadcast.loadingPlayer'));
  try {
    const data = await fetchJson<PlayerResponse>(
      `/api/xiangqi/players/${encodeURIComponent(slug)}`,
    );
    document.title = `${displayName(data.player)} · Mistboard`;
    const page = renderPlayer(data.player, data.boards);
    page.append(rightsContactNote(playerHref(data.player), 'corrections'));
    root.replaceChildren(buildNav(), page.main);
  } catch (err) {
    renderError(root, err);
  }
}

export async function mountXiangqiTeamsIndex(root: HTMLElement): Promise<void> {
  setRoot(root, t('broadcast.loadingTeams'));
  try {
    const data = await fetchJson<PlayersIndexResponse>('/api/xiangqi/players');
    root.replaceChildren(buildNav(), renderTeams(data.players).main);
  } catch (err) {
    renderError(root, err);
  }
}

export async function mountXiangqiTeam(root: HTMLElement, key: string): Promise<void> {
  setRoot(root, t('broadcast.loadingTeam'));
  try {
    const data = await fetchJson<PlayersIndexResponse>('/api/xiangqi/players');
    const canonical = TEAM_KEY_ALIASES[key] ?? key;
    const team = teamsOf(data.players).find((entry) => entry.key === canonical);
    if (!team) throw new Error(t('broadcast.noSuchTeam'));
    if (canonical !== key) history.replaceState(history.state, '', teamHref(canonical));
    document.title = `${teamLabel(team)} · Mistboard`;
    const page = renderTeam(team);
    page.append(rightsContactNote(teamHref(team.key), 'corrections'));
    root.replaceChildren(buildNav(), page.main);
  } catch (err) {
    renderError(root, err);
  }
}

function setRoot(root: HTMLElement, loadingLabel: string): void {
  root.classList.add('landing-page', 'xiangqi-broadcast-route');
  root.replaceChildren(buildNav(), buildLoadingState(loadingLabel));
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    if (response.status === 404) throw new Error(t('broadcast.playerNotFound'));
    throw new Error(t('broadcast.playersApiFailed', { status: response.status }));
  }
  return (await response.json()) as T;
}

function renderError(root: HTMLElement, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  root.replaceChildren(buildNav(), buildNotice(t('broadcast.playersUnavailable'), message));
}

/** Person display follows the page script (2026-11-06). */
export function chineseName(
  player: Pick<PlayerRecord, 'name' | 'nameOwn'>,
  locale: Locale = currentLocale(),
): string {
  return personNameForLocale(player, locale);
}

/** English with the Chinese beside it for an English reader; the Chinese
 *  alone for a Chinese one, who never needs the romanisation. */
export function displayName(
  player: Pick<PlayerRecord, 'name' | 'nameEn' | 'nameOwn'>,
  locale: Locale = currentLocale(),
): string {
  if (locale !== 'en') return chineseName(player, locale);
  const en = player.nameEn?.trim();
  return en && en !== player.name
    ? `${en} ${chineseName(player, locale)}`
    : chineseName(player, locale);
}

/** The one name the locale reads: English for `en`, the player's own Chinese otherwise. */
function playerName(player: Pick<PlayerRecord, 'name' | 'nameEn' | 'nameOwn'>): string {
  const locale = currentLocale();
  if (locale !== 'en') return chineseName(player, locale);
  return player.nameEn?.trim() || chineseName(player, locale);
}

export function recordText(r: { wins: number; draws: number; losses: number }): string {
  return `${r.wins}-${r.draws}-${r.losses}`;
}

export function scorePercent(r: { games: number; wins: number; draws: number }): number {
  return r.games === 0 ? 0 : Math.round(((r.wins + r.draws / 2) / r.games) * 100);
}

// ---------------------------------------------------------------------------
// The index, lichess's FIDE players page: one panel with the title and a
// search, then one row per player, sortable by the column headers. The CXA's
// current points list leads, the way lichess leads with classical rating.

/** The player's entry on the latest CXA points list they appear on. */
export function latestPoints(name: string): { points: number; rank: number } | null {
  const entries = cxaPointsFor(name);
  const last = entries[entries.length - 1];
  return last ? { points: last.points, rank: last.rank } : null;
}

/** The player's last CXA rating (the series closed in 2026). */
export function latestRating(name: string): number | null {
  const entries = cxaRatingsFor(name);
  return entries[entries.length - 1]?.rating ?? null;
}

function byNullableDesc(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

export type IndexSort = 'points' | 'rating' | 'games' | 'score' | 'name';

function listOrder(player: PlayerRecord): number {
  const entries = cxaPointsFor(player.name);
  const group = entries[entries.length - 1]?.group;
  return group === 'men' ? 0 : group === 'women' ? 1 : 2;
}

export function sortPlayers(players: readonly PlayerRecord[], sort: IndexSort): PlayerRecord[] {
  const out = [...players];
  const byGames = (a: PlayerRecord, b: PlayerRecord) =>
    b.games - a.games || displayName(a).localeCompare(displayName(b), currentLocale());
  if (sort === 'name')
    out.sort((a, b) => displayName(a).localeCompare(displayName(b), currentLocale()));
  else if (sort === 'score')
    out.sort(
      (a, b) =>
        byNullableDesc(
          a.games > 0 ? scorePercent(a) : null,
          b.games > 0 ? scorePercent(b) : null,
        ) || b.games - a.games,
    );
  else if (sort === 'points')
    // The men's and women's lists are separate rankings on their own scales,
    // so the men's list comes first and the women's after it, never interleaved.
    out.sort(
      (a, b) =>
        listOrder(a) - listOrder(b) ||
        byNullableDesc(
          latestPoints(a.name)?.points ?? null,
          latestPoints(b.name)?.points ?? null,
        ) ||
        byNullableDesc(latestRating(a.name), latestRating(b.name)) ||
        byGames(a, b),
    );
  else if (sort === 'rating')
    out.sort((a, b) => byNullableDesc(latestRating(a.name), latestRating(b.name)) || byGames(a, b));
  else out.sort(byGames);
  return out;
}

/** Does the query match the player, in either script or by team? */
export function matchesQuery(player: PlayerRecord, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [
    player.name,
    player.nameOwn,
    personNameForLocale(player, 'zh-Hant'),
    personNameForLocale(player, 'zh-Hans'),
    player.nameEn,
    player.federation,
    player.federationEn,
  ].some((s) => s?.toLowerCase().includes(q));
}

/** Men's or women's: the CXA list the player is on, else the events they
 *  played (a 女子 event, or one whose slug says women; a 男子 event).
 *  Null when neither says, rather than a guess. */
export function playerGroup(
  player: Pick<PlayerRecord, 'name'> & {
    events: readonly Pick<PlayerEventRecord, 'tourSlug' | 'tourName'>[];
  },
): PlayerGroup | null {
  const listed = cxaGroupFor(player.name);
  if (listed) return listed;
  if (
    player.events.some((e) => e.tourName.includes('女子') || /(^|-)womens?(-|$)/.test(e.tourSlug))
  )
    return 'women';
  if (player.events.some((e) => e.tourName.includes('男子') || /(^|-)men(-|$)/.test(e.tourSlug)))
    return 'men';
  return null;
}

/** The season the index calls current: the latest year any player played in.
 *  From the data, not the clock, so the filter never empties on New Year's Day. */
export function currentSeason(
  players: readonly Pick<PlayerRecord, 'lastPlayedOn'>[],
): string | null {
  let latest: string | null = null;
  for (const p of players)
    if (p.lastPlayedOn && (!latest || p.lastPlayedOn > latest)) latest = p.lastPlayedOn;
  return latest ? latest.slice(0, 4) : null;
}

export type IndexFilter = {
  title?: PlayerTitle | 'none';
  group?: PlayerGroup;
  /** Only players with a game in this season (a year, "2026"). */
  season?: string;
};

export function matchesFilter(player: PlayerRecord, filter: IndexFilter): boolean {
  if (filter.title) {
    const title = playerTitle(player);
    if (filter.title === 'none' ? title !== null : title !== filter.title) return false;
  }
  if (filter.group && playerGroup(player) !== filter.group) return false;
  if (filter.season && !player.lastPlayedOn?.startsWith(filter.season)) return false;
  return true;
}

/** ?title=GM&list=women&active=2026, keeping only values that mean something. */
export function indexFilterFromSearch(search: string): IndexFilter {
  const params = new URLSearchParams(search);
  const filter: IndexFilter = {};
  const title = params.get('title');
  if (title === 'none' || PLAYER_TITLES.includes(title as PlayerTitle)) {
    filter.title = title as PlayerTitle | 'none';
  }
  const group = params.get('list');
  if (group === 'men' || group === 'women') filter.group = group;
  const season = params.get('active');
  if (season && /^\d{4}$/.test(season)) filter.season = season;
  return filter;
}

export function indexSearchFromFilter(filter: IndexFilter): string {
  const params = new URLSearchParams();
  if (filter.title) params.set('title', filter.title);
  if (filter.group) params.set('list', filter.group);
  if (filter.season) params.set('active', filter.season);
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** The title tag for a player (precedence: players/player-title.ts). */
export function playerTitle(player: Pick<PlayerRecord, 'slug' | 'name'>): PlayerTitle | null {
  return playerTitleFor(player);
}

const SEARCH_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M15.5 15.5 21 21" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';

/** The panel's head: a light title on the left, lichess's search on the right. */
function boardHead(title: HTMLElement, search?: HTMLInputElement): HTMLElement {
  const head = document.createElement('header');
  head.className = 'xqp-board-head';
  head.append(title);
  if (search) {
    const form = document.createElement('form');
    form.className = 'xqp-search-form';
    form.setAttribute('role', 'search');
    const button = document.createElement('button');
    button.type = 'submit';
    button.className = 'xqp-search-button';
    button.setAttribute('aria-label', t('broadcast.search'));
    button.innerHTML = SEARCH_ICON;
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      search.dispatchEvent(new Event('input'));
    });
    form.append(search, button);
    head.append(form);
  }
  return head;
}

function searchInput(label: string): HTMLInputElement {
  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'xqp-search';
  search.placeholder = t('broadcast.playersSearchShort');
  search.setAttribute('aria-label', label);
  return search;
}

type Column<T, K extends string> = {
  label: string;
  sort?: K;
  className?: string;
  hint?: string;
  value: (row: T) => HTMLTableCellElement;
};

/** A sortable, searchable table in the panel; returns the table and a repaint. */
function sortableTable<T, K extends string>(input: {
  rows: readonly T[];
  columns: Column<T, K>[];
  sort: K;
  order: (rows: readonly T[], sort: K) => T[];
  matches: (row: T, query: string) => boolean;
  href: (row: T) => string;
  search?: HTMLInputElement;
  /** Filters beyond the search box; call `repaint` after changing them. */
  filter?: (row: T) => boolean;
  onPaint?: (shown: number) => void;
}): HTMLElement & { repaint: () => void } {
  const wrap = document.createElement('div');
  wrap.className = 'xqp-table-wrap';
  const table = document.createElement('table');
  table.className = 'xqp-index';
  const headRow = document.createElement('tr');
  let sort = input.sort;
  const sortHeaders = new Map<K, HTMLElement>();
  for (const column of input.columns) {
    const th = document.createElement('th');
    if (column.className) th.className = column.className;
    if (column.hint) th.title = column.hint;
    if (column.sort) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'xqp-sort';
      button.textContent = column.label;
      const key = column.sort;
      button.addEventListener('click', () => {
        sort = key;
        paint();
      });
      th.append(button);
      sortHeaders.set(key, th);
    } else {
      th.textContent = column.label;
    }
    headRow.append(th);
  }
  const thead = document.createElement('thead');
  thead.append(headRow);
  const tbody = document.createElement('tbody');
  table.append(thead, tbody);
  const empty = document.createElement('p');
  empty.className = 'xqp-empty';
  empty.hidden = true;

  function paint(): void {
    const query = input.search?.value ?? '';
    tbody.replaceChildren();
    for (const [key, th] of sortHeaders) th.classList.toggle('xqp-sorted', key === sort);
    const shown = input
      .order(input.rows, sort)
      .filter((row) => input.matches(row, query) && (input.filter?.(row) ?? true));
    for (const row of shown) {
      const tr = document.createElement('tr');
      tr.className = 'xqp-row';
      for (const column of input.columns) {
        const td = column.value(row);
        if (column.sort === sort) td.classList.add('xqp-sorted-cell');
        tr.append(td);
      }
      tr.addEventListener('click', (event) => {
        if ((event.target as HTMLElement).closest('a')) return;
        window.location.href = input.href(row);
      });
      tbody.append(tr);
    }
    empty.hidden = shown.length > 0;
    empty.textContent =
      shown.length > 0
        ? ''
        : query.trim()
          ? t('broadcast.nothingMatchesQuery', { query: query.trim() })
          : t('broadcast.nothingMatches');
    input.onPaint?.(shown.length);
  }
  input.search?.addEventListener('input', paint);
  paint();
  wrap.append(table, empty);
  return Object.assign(wrap, { repaint: paint });
}

function numberCell(value: number | null | undefined, suffix = ''): HTMLTableCellElement {
  return cell(value === null || value === undefined ? '' : `${value}${suffix}`);
}

function playerColumns(showTeam: boolean): Column<PlayerRecord, IndexSort>[] {
  return [
    {
      label: t('broadcast.playersColName'),
      sort: 'name',
      className: 'xqp-col-name',
      value: (p) => nameCell(p, showTeam),
    },
    {
      label: t('broadcast.playersColPoints'),
      sort: 'points',
      hint: t('broadcast.playersHintPoints'),
      value: (p) => numberCell(latestPoints(p.name)?.points),
    },
    {
      label: t('broadcast.playersColRating'),
      sort: 'rating',
      hint: t('broadcast.playersHintRating'),
      value: (p) => numberCell(latestRating(p.name)),
    },
    // A CXA-only player has no games to count, which is not the same as none won.
    {
      label: t('broadcast.games'),
      sort: 'games',
      value: (p) => numberCell(p.cxaOnly ? null : p.games),
    },
    {
      label: t('broadcast.playerScorePct'),
      sort: 'score',
      value: (p) => numberCell(p.games > 0 ? scorePercent(p) : null, '%'),
    },
  ];
}

function playersTable(
  players: readonly PlayerRecord[],
  search: HTMLInputElement | undefined,
  showTeam: boolean,
  extra?: Pick<Parameters<typeof sortableTable<PlayerRecord, IndexSort>>[0], 'filter' | 'onPaint'>,
): HTMLElement & { repaint: () => void } {
  return sortableTable<PlayerRecord, IndexSort>({
    rows: players,
    columns: playerColumns(showTeam),
    sort: 'points',
    order: sortPlayers,
    matches: matchesQuery,
    href: playerHref,
    search,
    ...extra,
  });
}

function renderIndex(players: PlayerRecord[]): HTMLElement & { main: HTMLElement } {
  document.title = `${t('broadcast.playersTitle')} · Mistboard`;
  const main = shell('players');
  const title = document.createElement('h1');
  title.className = 'xqp-board-title';
  title.textContent = t('broadcast.playersHeading');
  const search = searchInput(t('broadcast.playersSearch'));
  const panel = document.createElement('section');
  panel.className = 'xqp-board';
  const season = currentSeason(players);
  const state: { filter: IndexFilter } = { filter: indexFilterFromSearch(window.location.search) };
  const count = document.createElement('span');
  count.className = 'xqp-filter-count';
  const table = playersTable(players, search, true, {
    filter: (p) => matchesFilter(p, state.filter),
    onPaint: (shown) => {
      count.textContent = broadcastCount(shown, 'player');
    },
  });
  const apply = (next: IndexFilter): void => {
    state.filter = next;
    const url = `${window.location.pathname}${indexSearchFromFilter(next)}${window.location.hash}`;
    window.history.replaceState(window.history.state, '', url);
    table.repaint();
  };
  const bar = document.createElement('div');
  bar.className = 'xqp-filters';
  bar.append(
    filterSelect(
      t('broadcast.playersFilterTitle'),
      [
        ['', t('broadcast.playersAnyTitle')],
        ...PLAYER_TITLES.map((title): [string, string] => [title, title]),
        ['none', t('broadcast.playersUntitled')],
      ],
      state.filter.title ?? '',
      (value) => apply({ ...state.filter, title: (value || undefined) as IndexFilter['title'] }),
    ),
    filterSelect(
      t('broadcast.playersFilterGroup'),
      [
        ['', t('broadcast.playersMenAndWomen')],
        ['men', t('broadcast.playersMen')],
        ['women', t('broadcast.playersWomen')],
      ],
      state.filter.group ?? '',
      (value) => apply({ ...state.filter, group: (value || undefined) as IndexFilter['group'] }),
    ),
  );
  if (season) {
    const label = document.createElement('label');
    label.className = 'xqp-filter xqp-filter-check';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = state.filter.season === season;
    box.addEventListener('change', () =>
      apply({ ...state.filter, season: box.checked ? season : undefined }),
    );
    label.append(box, t('broadcast.playersActive', { year: season }));
    bar.append(label);
  }
  bar.append(count);
  panel.append(boardHead(title, search), bar, table);
  // At the foot of the list, below the last row, as on a team page.
  const credit = sourcedPhotosCredit(players);
  if (credit) panel.append(credit);
  main.append(panel);
  return main;
}

/** One labelled select in a filter bar. */
function filterSelect(
  label: string,
  options: readonly (readonly [string, string])[],
  value: string,
  onChange: (value: string) => void,
): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'xqp-filter';
  const caption = document.createElement('span');
  caption.className = 'xqp-filter-label';
  caption.textContent = label;
  const select = document.createElement('select');
  select.className = 'xqp-filter-select';
  for (const [optionValue, optionLabel] of options) {
    const option = document.createElement('option');
    option.value = optionValue;
    option.textContent = optionLabel;
    select.append(option);
  }
  select.value = value;
  select.addEventListener('change', () => onChange(select.value));
  wrap.append(caption, select);
  return wrap;
}

// ---------------------------------------------------------------------------
// Teams, lichess's FIDE federations: the clubs and provinces the players sit
// for, each from the players' latest team. The badge stands in for a flag.

export type TeamRecord = {
  key: string;
  name: string;
  nameEn: string | null;
  players: PlayerRecord[];
  games: number;
  wins: number;
  draws: number;
  losses: number;
};

// Taiwan is one team whatever a source calls its federation (#605): 台湾
// ("Taiwan"), 中华台北 and 中国台北 ("Chinese Taipei"), 台北. Event rows keep the
// name the source printed; only the team is merged. Its Chinese name is the
// locale's: 台灣 in traditional, 中华台北 (the sports name both sides use) in
// simplified. Mirrored in apps/server/src/player-pages.ts.
const TAIWAN_FEDERATION = /台湾|台灣|臺灣|台北|臺北/;
const TEAM_KEY_ALIASES: Readonly<Record<string, string>> = { 'chinese-taipei': 'taiwan' };

type TeamName = { key: string; name: string; nameEn: string | null };

/** The team a player's latest federation puts them on, or null with none. */
export function teamOf(
  player: Pick<PlayerRecord, 'federation' | 'federationEn'>,
  locale: Locale = currentLocale(),
): TeamName | null {
  if (!player.federation) return null;
  if (TAIWAN_FEDERATION.test(player.federation)) {
    return { key: 'taiwan', name: locale === 'zh-Hans' ? '中华台北' : '台灣', nameEn: 'Taiwan' };
  }
  const slug = (player.federationEn ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return { key: slug || player.federation, name: player.federation, nameEn: player.federationEn };
}

/** A URL-safe key for a team: its English name slugged, else the Chinese. */
export function teamKey(player: Pick<PlayerRecord, 'federation' | 'federationEn'>): string | null {
  return teamOf(player, 'en')?.key ?? null;
}

export function teamsOf(
  players: readonly PlayerRecord[],
  locale: Locale = currentLocale(),
): TeamRecord[] {
  const teams = new Map<string, TeamRecord>();
  for (const player of players) {
    const of = teamOf(player, locale);
    if (!of) continue;
    const key = of.key;
    let team = teams.get(key);
    if (!team) {
      team = {
        key,
        name: of.name,
        nameEn: of.nameEn,
        players: [],
        games: 0,
        wins: 0,
        draws: 0,
        losses: 0,
      };
      teams.set(key, team);
    }
    team.players.push(player);
    team.games += player.games;
    team.wins += player.wins;
    team.draws += player.draws;
    team.losses += player.losses;
  }
  return [...teams.values()];
}

/** The points of the team's five best players added up, lichess's "top 10
 *  average" for a list where most players have no points: a mean over the
 *  ranked few would put a team with one ranked player first. */
export function teamStrength(team: Pick<TeamRecord, 'players'>): number | null {
  const best = team.players
    .map((p) => latestPoints(p.name)?.points)
    .filter((x): x is number => x !== undefined)
    .sort((a, b) => b - a)
    .slice(0, 5);
  if (best.length === 0) return null;
  return best.reduce((a, b) => a + b, 0);
}

export type TeamSort = 'name' | 'players' | 'strength' | 'games' | 'score';

export function sortTeams(teams: readonly TeamRecord[], sort: TeamSort): TeamRecord[] {
  const out = [...teams];
  const byPlayers = (a: TeamRecord, b: TeamRecord) =>
    b.players.length - a.players.length || b.games - a.games;
  if (sort === 'name')
    out.sort((a, b) => teamLabel(a).localeCompare(teamLabel(b), currentLocale()));
  else if (sort === 'players') out.sort(byPlayers);
  else if (sort === 'games') out.sort((a, b) => b.games - a.games);
  else if (sort === 'score')
    out.sort((a, b) => scorePercent(b) - scorePercent(a) || byPlayers(a, b));
  else out.sort((a, b) => byNullableDesc(teamStrength(a), teamStrength(b)) || byPlayers(a, b));
  return out;
}

function teamLabel(team: Pick<TeamRecord, 'name' | 'nameEn'>): string {
  return currentLocale() === 'en' ? (team.nameEn ?? team.name) : team.name;
}

function teamHref(key: string): string {
  return localizedHref(`/players/teams/${encodeURIComponent(key)}`);
}

const TEAM_INKS = ['#a63328', '#237960', '#3b4f8f', '#9a6419', '#7a3b69'] as const;

/** The team's badge: its first character on an ink hashed from the key. */
function teamBadge(
  team: { key: string; name: string },
  size: 'row' | 'mini' | 'page',
): HTMLElement {
  const badge = document.createElement('span');
  badge.className = `xqp-team-badge xqp-team-badge-${size}`;
  badge.setAttribute('aria-hidden', 'true');
  let hash = 0;
  for (const char of team.key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  badge.style.setProperty('--xqp-team-ink', TEAM_INKS[hash % TEAM_INKS.length]!);
  badge.textContent = Array.from(team.name)[0] ?? '';
  return badge;
}

function teamNameCell(team: TeamRecord): HTMLTableCellElement {
  const td = document.createElement('td');
  td.className = 'xqp-col-name';
  const wrap = document.createElement('span');
  wrap.className = 'xqp-name';
  const link = document.createElement('a');
  link.className = 'xqp-name-link';
  link.href = teamHref(team.key);
  link.textContent = teamLabel(team);
  wrap.append(link);
  if (currentLocale() === 'en' && team.nameEn && team.nameEn !== team.name) {
    const zh = document.createElement('span');
    zh.className = 'xqp-team';
    zh.textContent = broadcastSecondaryName(team);
    wrap.append(zh);
  }
  td.append(teamBadge(team, 'row'), wrap);
  return td;
}

function renderTeams(players: PlayerRecord[]): HTMLElement & { main: HTMLElement } {
  document.title = `${t('broadcast.teamsTitle')} · Mistboard`;
  const main = shell('teams');
  const title = document.createElement('h1');
  title.className = 'xqp-board-title';
  title.textContent = t('broadcast.teamsHeading');
  const search = searchInput(t('broadcast.teamsSearch'));
  const panel = document.createElement('section');
  panel.className = 'xqp-board';
  panel.append(
    boardHead(title, search),
    sortableTable<TeamRecord, TeamSort>({
      rows: teamsOf(players),
      columns: [
        {
          label: t('broadcast.teamsColTeam'),
          sort: 'name',
          className: 'xqp-col-name',
          value: teamNameCell,
        },
        {
          label: t('broadcast.teamsColPlayers'),
          sort: 'players',
          value: (team) => numberCell(team.players.length),
        },
        {
          label: t('broadcast.teamsColTop5'),
          sort: 'strength',
          hint: t('broadcast.teamsHintTop5'),
          value: (t) => numberCell(teamStrength(t)),
        },
        { label: t('broadcast.games'), sort: 'games', value: (team) => numberCell(team.games) },
        {
          label: t('broadcast.playerScorePct'),
          sort: 'score',
          value: (t) => numberCell(scorePercent(t), '%'),
        },
      ],
      sort: 'strength',
      order: sortTeams,
      matches: (team, query) => {
        const q = query.trim().toLowerCase();
        return !q || [team.name, team.nameEn].some((s) => s?.toLowerCase().includes(q));
      },
      href: (team) => teamHref(team.key),
      search,
    }),
  );
  main.append(panel);
  return main;
}

function renderTeam(team: TeamRecord): HTMLElement & { main: HTMLElement } {
  const main = shell('teams');
  const title = document.createElement('div');
  title.className = 'xqp-team-head';
  const copy = document.createElement('div');
  const h1 = document.createElement('h1');
  h1.className = 'xqp-board-title';
  h1.textContent = teamLabel(team);
  copy.append(h1);
  const meta = document.createElement('p');
  meta.className = 'xqp-team-meta';
  meta.textContent = [
    currentLocale() === 'en' && team.nameEn && team.nameEn !== team.name ? team.name : null,
    t(team.players.length === 1 ? 'broadcast.teamPlayersOne' : 'broadcast.teamPlayers', {
      n: team.players.length,
    }),
    t('broadcast.teamGamesRecord', {
      games: countText(team.games, 'broadcast.gameCount'),
      record: recordText(team),
    }),
  ]
    .filter(Boolean)
    .join(' · ');
  copy.append(meta);
  title.append(teamBadge(team, 'page'), copy);
  const panel = document.createElement('section');
  panel.className = 'xqp-board';
  panel.append(boardHead(title), playersTable(team.players, undefined, false));
  const credit = sourcedPhotosCredit(team.players);
  if (credit) panel.append(credit);
  main.append(panel);
  return main;
}

function playerHref(player: Pick<PlayerRecord, 'slug'>): string {
  return localizedHref(`/players/${encodeURIComponent(player.slug)}`);
}

const XIANGQIQIPU_SITE = 'https://www.xiangqiqipu.com/';

const SOURCED_PHOTOS: ReadonlyMap<string, SourcedPlayerPhoto> = new Map(
  XIANGQIQIPU_PHOTOS.map((photo) => [photo.slug, photo]),
);

/** A portrait from xiangqiqipu.com (players/xiangqiqipu-photos.ts), or null.
 *  The authored photo in profiles.ts wins over it. */
export function sourcedPhotoFor(slug: string): SourcedPlayerPhoto | null {
  if (PLAYER_PROFILES[slug]?.photo) return null;
  return SOURCED_PHOTOS.get(slug) ?? null;
}

/** The authored photo when we have one, else (in a list row) a sourced
 *  photo, else a tile with the surname character. A list that shows sourced
 *  photos carries one credit line for them (`sourcedPhotosCredit`); the page
 *  hero credits its own (`playerPortrait`). */
export function avatar(
  player: Pick<PlayerRecord, 'slug' | 'name' | 'nameOwn'>,
  size: 'row' | 'page',
): HTMLElement {
  const profile = PLAYER_PROFILES[player.slug];
  // A list row shows only xiangqiqipu photos: the list carries one credit line,
  // to that site, so an authored photo from another source (尹昇's Sohu photo)
  // would sit under the wrong credit. Authored photos stay on the player page.
  const src = size === 'row' ? sourcedPhotoFor(player.slug)?.photo : profile?.photo;
  if (src) {
    const img = document.createElement('img');
    img.className = `xqp-avatar xqp-avatar-${size}`;
    img.src = src;
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    return img;
  }
  const tile = document.createElement('span');
  tile.className = `xqp-avatar xqp-avatar-${size} xqp-avatar-tile`;
  tile.textContent = Array.from(chineseName(player))[0] ?? '';
  tile.setAttribute('aria-hidden', 'true');
  return tile;
}

/** The page hero's portrait: the authored photo with its credit, else a
 *  sourced photo with the credit line its owner asked for (the site name,
 *  linked to the player's page there), else the character tile. */
export function playerPortrait(
  player: Pick<PlayerRecord, 'slug' | 'name' | 'nameEn' | 'nameOwn'>,
): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'xqp-portrait';
  const profile = PLAYER_PROFILES[player.slug];
  const sourced = sourcedPhotoFor(player.slug);
  if (!sourced) {
    figure.append(avatar(player, 'page'));
    if (profile?.photoCredit) {
      const cap = document.createElement('figcaption');
      cap.textContent = t('broadcast.playerCredit', { source: profile.photoCredit });
      figure.append(cap);
    }
    return figure;
  }
  const img = document.createElement('img');
  img.className = 'xqp-avatar xqp-avatar-page';
  img.src = sourced.photo;
  img.width = sourced.width;
  img.height = sourced.height;
  img.alt = t('broadcast.playerPhotoAlt', {
    name: currentLocale() === 'en' ? displayName(player) : chineseName(player),
  });
  img.decoding = 'async';
  const cap = document.createElement('figcaption');
  cap.className = 'xqp-photo-credit';
  cap.append(...creditNodes('broadcast.playerPhotoCredit', sourced.credit, sourced.sourceUrl));
  figure.append(img, cap);
  return figure;
}

/** A credit template with the site name linked into its {source} slot; the
 *  template carries the word order. */
function creditNodes(
  key: 'broadcast.playerPhotoCredit' | 'broadcast.playersPhotosCredit',
  source: string,
  href: string,
): (string | HTMLElement)[] {
  const link = document.createElement('a');
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = source;
  const MARK = '\u0001';
  const [before = '', after = ''] = t(key, { source: MARK }).split(MARK);
  return [before, link, after];
}

/** The one credit line a list of players carries for the xiangqiqipu.com
 *  photos in its rows, or null when none of its players has one. */
export function sourcedPhotosCredit(
  players: readonly Pick<PlayerRecord, 'slug'>[],
): HTMLElement | null {
  if (!players.some((p) => sourcedPhotoFor(p.slug))) return null;
  const line = document.createElement('p');
  line.className = 'xqp-photo-credit xqp-list-credit';
  line.append(
    ...creditNodes('broadcast.playersPhotosCredit', XIANGQIQIPU_CREDIT, XIANGQIQIPU_SITE),
  );
  return line;
}

function titleTag(title: PlayerTitle | null): HTMLElement | null {
  if (!title) return null;
  const tag = document.createElement('span');
  tag.className = 'xqp-title';
  tag.textContent = localTitle(title);
  tag.title = t(
    (
      {
        GM: 'title.xgm',
        IM: 'title.xim',
        FM: 'broadcast.titleFm',
        NM: 'broadcast.titleNm',
      } as const
    )[title],
  );
  return tag;
}

function nameCell(player: PlayerRecord, showTeam = true): HTMLTableCellElement {
  const td = document.createElement('td');
  td.className = 'xqp-col-name';
  const wrap = document.createElement('span');
  wrap.className = 'xqp-name';
  const link = document.createElement('a');
  link.className = 'xqp-name-link';
  link.href = playerHref(player);
  const tag = titleTag(playerTitle(player));
  if (tag) link.append(tag, ' ');
  link.append(displayName(player));
  wrap.append(link);
  const of = showTeam ? teamOf(player) : null;
  if (of) {
    // The team under the name, lichess's flag and country.
    const team = document.createElement('a');
    team.className = 'xqp-team';
    team.href = teamHref(of.key);
    team.append(teamBadge(of, 'mini'), teamLabel(of));
    wrap.append(team);
  } else if (showTeam && player.cxaOnly) {
    // No team to show: the list the player is on stands in, and says why the
    // row has no games.
    const group = cxaGroupFor(player.name);
    if (group) {
      const line = document.createElement('span');
      line.className = 'xqp-team';
      line.textContent = t(
        group === 'women' ? 'broadcast.playerListWomen' : 'broadcast.playerListMen',
      );
      wrap.append(line);
    }
  }
  td.append(avatar(player, 'row'), wrap);
  return td;
}

function cell(text: string, className?: string): HTMLTableCellElement {
  const td = document.createElement('td');
  if (className) td.className = className;
  td.textContent = text;
  return td;
}

// ---------------------------------------------------------------------------
// One player: photo and facts, the official rating and its history, the
// record cut by colour, opponent and opening, events, every board.

function renderPlayer(
  player: PlayerRecord,
  boards: PlayerBoardRecord[],
): HTMLElement & { main: HTMLElement } {
  const main = shell('players');
  const profile = PLAYER_PROFILES[player.slug];

  const header = document.createElement('section');
  header.className = 'xqp-header';
  const figure = playerPortrait(player);
  const copy = document.createElement('div');
  copy.className = 'xqp-header-copy';
  const h1 = document.createElement('h1');
  h1.className = 'xqp-h1';
  const tag = titleTag(playerTitle(player));
  if (tag) h1.append(tag, ' ');
  h1.append(playerName(player));
  if (currentLocale() === 'en' && player.nameEn && player.nameEn !== player.name) {
    const zh = document.createElement('span');
    zh.className = 'xqp-h1-zh';
    zh.textContent = broadcastSecondaryName(player);
    h1.append(' ', zh);
  }
  // The key facts as one strip of label-over-value pairs, from data the page
  // already has: the current CXA standing first, then team, list, the archive.
  const facts = document.createElement('dl');
  facts.className = 'xqp-facts';
  const fact = (label: string, value: string | Node | null | undefined, title?: string): void => {
    if (!value) return;
    const item = document.createElement('div');
    item.className = 'xqp-fact';
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.append(value);
    if (title) item.title = title;
    item.append(dt, dd);
    facts.append(item);
  };
  const rankText = (rank: number, size: number | null | undefined): string =>
    size ? t('broadcast.playerFactRankOf', { rank, size }) : `#${rank}`;
  const points = cxaPointsFor(player.name);
  const ratings = cxaRatingsFor(player.name);
  const lastPoints = points[points.length - 1];
  const lastRating = ratings[ratings.length - 1];
  if (lastPoints) {
    const list = CXA_POINTS_LISTS.find((l) => l.id === lastPoints.list);
    const size = list ? (lastPoints.group === 'women' ? list.women : list.men) : null;
    fact(t('broadcast.playerFactPoints'), String(lastPoints.points));
    fact(t('broadcast.playerFactRank'), rankText(lastPoints.rank, size));
  } else if (lastRating) {
    const list = CXA_LISTS.find((l) => l.id === lastRating.list);
    fact(
      t('broadcast.playerFactLastRating'),
      String(lastRating.rating),
      list
        ? t('broadcast.lastRatingList', { list: list.label })
        : t('broadcast.playerFactLastRating'),
    );
    if (lastRating.rank !== null) {
      fact(t('broadcast.playerFactRank'), rankText(lastRating.rank, list?.size ?? null));
    }
  }
  const of = teamOf(player);
  if (of) {
    const team = document.createElement('a');
    team.className = 'xqp-fact-link';
    team.href = teamHref(of.key);
    team.textContent = currentLocale() === 'en' ? teamLabel(of) : of.name;
    fact(t('broadcast.playerFactTeam'), team);
  }
  const group = cxaGroupFor(player.name);
  if (player.cxaOnly && group) {
    fact(
      t('broadcast.playerListLabel'),
      t(group === 'women' ? 'broadcast.playerListWomen' : 'broadcast.playerListMen'),
    );
  }
  fact(t('broadcast.playerFactBorn'), profile?.born);
  if (player.games > 0) {
    fact(t('broadcast.playerFactGames'), String(player.games), recordText(player));
    fact(t('broadcast.playerFactScore'), `${scorePercent(player)}%`);
  }
  if (player.firstPlayedOn && player.lastPlayedOn) {
    const from = player.firstPlayedOn.slice(0, 4);
    const to = player.lastPlayedOn.slice(0, 4);
    fact(
      t('broadcast.playerFactSeen'),
      from === to ? from : t('broadcast.playerFactSeenRange', { from, to }),
      t('broadcast.playerFactSeenRange', { from: player.firstPlayedOn, to: player.lastPlayedOn }),
    );
  }
  // No "All players" link: the rail's Pro players entry is the way back.
  copy.append(h1);
  if (facts.childElementCount > 0) copy.append(facts);
  // A player the match-fixing rulings named: the ruling in one neutral
  // sentence, linked to the account of the case, and nothing beyond it.
  const sanction = sanctionFor(player.name);
  if (sanction) {
    const note = document.createElement('p');
    note.className = 'xqp-sanction';
    note.setAttribute('role', 'note');
    const link = document.createElement('a');
    link.href = localizedHref(MATCH_FIXING_ARTICLE_PATH);
    link.textContent = t('broadcast.playerAboutCase');
    note.append(`${sanctionSentence(sanction)} `, link);
    copy.append(note);
  }
  const actions = document.createElement('div');
  actions.className = 'xqb-hero-actions xqp-header-actions';
  if ((player.puzzleCount ?? 0) > 0) {
    const puzzles = document.createElement('a');
    puzzles.className = 'xqb-link';
    puzzles.href = `/puzzles?player=${encodeURIComponent(player.slug)}`;
    puzzles.textContent = t('puzzle.fromPlayer');
    actions.append(puzzles);
  }
  if (profile?.profileHref) {
    const link = document.createElement('a');
    link.className = 'xqb-link xqb-link-primary';
    link.href = localizedHref(profile.profileHref);
    link.textContent = t('broadcast.playerReadProfile');
    actions.append(link);
  }
  copy.append(actions);
  header.append(figure, copy);
  main.append(header);

  const officialRating = [pointsCard(player), ratingCard(player)].filter(
    (x): x is HTMLElement => x !== null,
  );
  if (officialRating.length > 0) {
    const cards = document.createElement('div');
    cards.className = 'xqp-rating-row';
    cards.append(...officialRating);
    main.append(section(t('broadcast.playerOfficialRating'), cards));
  }

  const history = ratingHistoryFigure(cxaRatingsFor(player.name), cxaPointsFor(player.name));
  if (history) main.append(section(t('broadcast.playerRatingHistory'), history));

  if (boards.length === 0) {
    // A CXA-listed player the archive has not seen play: say so plainly
    // rather than show an empty record.
    const empty = document.createElement('div');
    empty.className = 'xqp-no-games';
    const title = document.createElement('p');
    title.className = 'xqp-no-games-title';
    title.textContent = t('broadcast.playerNoGames');
    const body = document.createElement('p');
    body.textContent = t('broadcast.playerNoGamesBody', { name: playerName(player) });
    empty.append(title, body);
    main.append(section(t('broadcast.playerGamesHeading', { n: 0 }), empty));
    return main;
  }

  const view = gamesView(player, boards);
  main.append(recordSection(boards, view));
  const openings = openingsSection(boards, view);
  if (openings) main.append(openings);

  if (player.events.length > 0) {
    const grid = document.createElement('div');
    grid.className = 'xqp-events';
    for (const event of player.events) grid.append(eventCard(event));
    main.append(section(t('broadcast.playerEvents'), grid));
  }
  main.append(view.section);
  return main;
}

function section(title: string, ...body: Node[]): HTMLElement {
  const wrap = document.createElement('section');
  wrap.className = 'xqb-section';
  const h2 = document.createElement('h2');
  h2.textContent = title;
  wrap.append(h2, ...body);
  return wrap;
}

/** The games list and the one filter every control on the page drives: the
 *  record rows, the head-to-head picker, the opening rows and the bar above
 *  the list. Kept in the URL (?colour=red&vs=<opponent>&opening=C70) so a
 *  filtered list is a link. */
type GamesView = {
  section: HTMLElement;
  filter: () => BoardFilter;
  set: (next: BoardFilter, scroll?: boolean) => void;
  subscribe: (paint: (filter: BoardFilter) => void) => void;
  href: (filter: BoardFilter) => string;
};

function gamesView(player: PlayerRecord, boards: readonly PlayerBoardRecord[]): GamesView {
  let filter = filterFromSearch(window.location.search, boards);
  const listeners: ((filter: BoardFilter) => void)[] = [];
  const wrap = section(t('broadcast.playerGamesHeading', { n: boards.length }));
  wrap.id = 'games';
  const href = (next: BoardFilter): string =>
    `${window.location.pathname}${searchFromFilter(next)}#games`;
  const view: GamesView = {
    section: wrap,
    filter: () => filter,
    set: (next, scroll = false) => {
      filter = next;
      window.history.replaceState(
        window.history.state,
        '',
        `${window.location.pathname}${searchFromFilter(next)}${window.location.hash}`,
      );
      for (const paint of listeners) paint(filter);
      if (scroll) wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    subscribe: (paint) => {
      listeners.push(paint);
      paint(filter);
    },
    href,
  };

  const bar = document.createElement('div');
  bar.className = 'xqp-filters xqp-games-filters';
  const colours = document.createElement('div');
  colours.className = 'xqp-segmented';
  colours.setAttribute('role', 'group');
  colours.setAttribute('aria-label', t('broadcast.playerFilterColour'));
  const colourButtons = (
    [
      [undefined, t('broadcast.playerFilterAll')],
      ['red', t('broadcast.playerFilterRed')],
      ['black', t('broadcast.playerFilterBlack')],
    ] as const
  ).map(([colour, label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'xqp-segment';
    button.textContent = label;
    button.addEventListener('click', () => view.set({ ...filter, colour }));
    colours.append(button);
    return { colour, button };
  });

  const opponents = opponentsOf(boards);
  const opponentSelect = filterSelect(
    t('broadcast.playerFilterOpponent'),
    [
      ['', t('broadcast.playerFilterAnyOpponent')],
      ...opponents.map(
        (o) =>
          [
            o.key,
            `${currentLocale() === 'en' ? o.nameEn?.trim() || o.name : personNameForLocale(o, currentLocale())} (${o.record.games})`,
          ] as [string, string],
      ),
    ],
    filter.opponent ?? '',
    (value) => view.set({ ...filter, opponent: value || undefined }),
  );
  const openingOptions = openingChoices(boards);
  const openingSelect =
    openingOptions.length > 0
      ? filterSelect(
          t('broadcast.playerFilterOpening'),
          [
            ['', t('broadcast.playerFilterAnyOpening')],
            ...openingOptions.map(
              (o) =>
                [
                  o.key,
                  `${o.code ? `${o.code} ` : ''}${openingLabel(o).name} (${o.record.games})`,
                ] as [string, string],
            ),
          ],
          filter.opening ?? '',
          (value) => view.set({ ...filter, opening: value || undefined }),
        )
      : null;
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'xqp-filter-clear';
  clear.textContent = t('broadcast.playerFilterClear');
  clear.addEventListener('click', () => view.set({}));
  bar.append(colours, opponentSelect, ...(openingSelect ? [openingSelect] : []), clear);

  const summary = document.createElement('p');
  summary.className = 'xqp-games-summary';
  const list = document.createElement('div');
  list.className = 'xqp-games';
  wrap.append(bar, summary, list);

  view.subscribe((current) => {
    for (const { colour, button } of colourButtons) {
      const on = current.colour === colour;
      button.classList.toggle('xqp-segment-on', on);
      button.setAttribute('aria-pressed', String(on));
    }
    const opponentInput = opponentSelect.querySelector('select')!;
    opponentInput.value = current.opponent ?? '';
    const openingInput = openingSelect?.querySelector('select');
    if (openingInput) openingInput.value = current.opening ?? '';
    const active = Boolean(current.colour || current.opponent || current.opening);
    clear.hidden = !active;
    const shown = filterBoards(boards, current);
    const r = recordOf(shown);
    summary.textContent = [
      active ? t('broadcast.playerGamesShown', { n: shown.length, total: boards.length }) : null,
      active && shown.length > 0 ? `${recordText(r)} · ${scorePercent(r)}%` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    summary.hidden = !active;
    list.replaceChildren(...shown.map((board) => boardRow(board, player)));
  });
  return view;
}

/** Every opening in the games, both colours together, for the bar's select. */
function openingChoices(boards: readonly PlayerBoardRecord[]): OpeningRow[] {
  const byKey = new Map<string, OpeningRow>();
  for (const row of [...openingsOf(boards, 'red'), ...openingsOf(boards, 'black')]) {
    const seen = byKey.get(row.key);
    if (!seen) byKey.set(row.key, { ...row, record: { ...row.record } });
    else {
      seen.record.games += row.record.games;
      seen.record.wins += row.record.wins;
      seen.record.draws += row.record.draws;
      seen.record.losses += row.record.losses;
    }
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/** A W/D/L bar: the shares of the record, lichess's result strip. */
function resultBar(r: Record3): HTMLElement {
  const bar = document.createElement('span');
  bar.className = 'xqp-result-bar';
  bar.setAttribute('aria-hidden', 'true');
  for (const [kind, n] of [
    ['win', r.wins],
    ['draw', r.draws],
    ['loss', r.losses],
  ] as const) {
    if (n === 0) continue;
    const part = document.createElement('span');
    part.className = `xqp-result-${kind}`;
    part.style.flexGrow = String(n);
    bar.append(part);
  }
  return bar;
}

/** Overall, as red, as black, each row a link to those games. A single
 *  opponent's games are the games list's opponent filter. */
function recordSection(boards: readonly PlayerBoardRecord[], view: GamesView): HTMLElement {
  const byColour = recordByColour(boards);
  const table = document.createElement('table');
  table.className = 'xqp-stats';
  const head = document.createElement('tr');
  for (const label of [
    '',
    t('broadcast.games'),
    t('broadcast.playerWon'),
    t('broadcast.playerDrawn'),
    t('broadcast.playerLost'),
    t('broadcast.playerScorePct'),
    '',
  ]) {
    const th = document.createElement('th');
    th.textContent = label;
    head.append(th);
  }
  const thead = document.createElement('thead');
  thead.append(head);
  const tbody = document.createElement('tbody');
  const rows: [Colour | undefined, string, Record3][] = [
    [undefined, t('broadcast.playerOverall'), byColour.all],
    ['red', t('broadcast.playerAsRed'), byColour.red],
    ['black', t('broadcast.playerAsBlack'), byColour.black],
  ];
  for (const [colour, label, r] of rows) {
    const tr = document.createElement('tr');
    tr.className = 'xqp-stats-row';
    const name = document.createElement('th');
    name.scope = 'row';
    const link = document.createElement('a');
    link.href = view.href({ colour });
    link.className = 'xqp-stats-link';
    if (colour) link.append(seatDiscEl(colour, 'xqp-colour-dot'));
    link.append(label);
    link.addEventListener('click', (event) => {
      event.preventDefault();
      view.set({ colour }, true);
    });
    name.append(link);
    tr.append(
      name,
      cell(String(r.games)),
      cell(String(r.wins)),
      cell(String(r.draws)),
      cell(String(r.losses)),
      cell(r.games > 0 ? `${scorePercent(r)}%` : ''),
    );
    const barCell = document.createElement('td');
    barCell.className = 'xqp-stats-bar';
    if (r.games > 0) barCell.append(resultBar(r));
    tr.append(barCell);
    if (r.games > 0) {
      tr.addEventListener('click', (event) => {
        if ((event.target as HTMLElement).closest('a')) return;
        view.set({ colour }, true);
      });
    }
    tbody.append(tr);
  }
  table.append(thead, tbody);
  const wrap = document.createElement('div');
  wrap.className = 'xqp-stats-wrap';
  wrap.append(table);
  return section(t('broadcast.playerRecord'), wrap);
}

const OPENINGS_SHOWN = 6;

/** An opening's name as the page shows it: English on an English page when
 *  the glossary names every term, else the source's Chinese. The title is
 *  always the source's full string (code and Chinese), for a tooltip. */
function openingLabel(opening: Opening): { name: string; title: string } {
  const title = opening.code ? `${opening.code} ${opening.name}` : opening.name;
  if (currentLocale() !== 'en') return { name: opening.name, title };
  return { name: eccoEnglish(title).en ?? opening.name, title };
}

/** Openings by colour, as the source classifies each game, each row a link
 *  to those games. Null when no game names an opening. */
function openingsSection(
  boards: readonly PlayerBoardRecord[],
  view: GamesView,
): HTMLElement | null {
  const columns = (['red', 'black'] as const).map((colour) => ({
    colour,
    rows: openingsOf(boards, colour),
  }));
  if (columns.every((c) => c.rows.length === 0)) return null;
  const grid = document.createElement('div');
  grid.className = 'xqp-openings';
  for (const { colour, rows } of columns) {
    const column = document.createElement('div');
    column.className = 'xqp-openings-col';
    const h3 = document.createElement('h3');
    h3.className = 'xqp-openings-head';
    h3.append(
      seatDiscEl(colour, 'xqp-colour-dot'),
      t(colour === 'red' ? 'broadcast.playerAsRed' : 'broadcast.playerAsBlack'),
    );
    column.append(h3);
    const list = document.createElement('ol');
    list.className = 'xqp-opening-list';
    rows.forEach((row, index) => {
      const item = document.createElement('li');
      item.className = 'xqp-opening';
      if (index >= OPENINGS_SHOWN) item.hidden = true;
      const link = document.createElement('a');
      link.className = 'xqp-opening-link';
      link.href = view.href({ colour, opening: row.key });
      link.addEventListener('click', (event) => {
        event.preventDefault();
        view.set({ colour, opening: row.key }, true);
      });
      const name = document.createElement('span');
      name.className = 'xqp-opening-name';
      if (row.code) {
        const code = document.createElement('span');
        code.className = 'xqp-opening-code';
        code.textContent = row.code;
        const family = ECCO_FAMILY_KEYS[row.code[0] as keyof typeof ECCO_FAMILY_KEYS];
        if (family) code.title = t(family);
        name.append(code, ' ');
      }
      const shown = openingLabel(row);
      name.append(shown.name);
      link.title = shown.title;
      const numbers = document.createElement('span');
      numbers.className = 'xqp-opening-numbers';
      numbers.textContent = `${row.record.games} · ${scorePercent(row.record)}%`;
      link.append(name, numbers, resultBar(row.record));
      item.append(link);
      list.append(item);
    });
    column.append(list);
    if (rows.length > OPENINGS_SHOWN) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'xqp-more';
      let open = false;
      const label = (): void => {
        more.textContent = open
          ? t('broadcast.playerShowFewer')
          : t('broadcast.playerShowAll', { n: rows.length });
      };
      label();
      more.addEventListener('click', () => {
        open = !open;
        list.querySelectorAll<HTMLElement>('.xqp-opening').forEach((item, index) => {
          item.hidden = !open && index >= OPENINGS_SHOWN;
        });
        label();
      });
      column.append(more);
    }
    grid.append(column);
  }
  const note = document.createElement('p');
  note.className = 'xqp-section-note';
  note.textContent = t('broadcast.playerOpeningsNote');
  return section(t('broadcast.playerOpenings'), note, grid);
}

function eventCard(event: PlayerEventRecord): HTMLElement {
  const card = document.createElement('a');
  card.className = 'xqp-event';
  card.href = localizedHref(`/broadcast/xiangqi/${encodeURIComponent(event.tourSlug)}`);
  const dates = document.createElement('span');
  dates.className = 'xqp-event-dates';
  dates.textContent =
    event.firstPlayedOn && event.lastPlayedOn
      ? event.firstPlayedOn === event.lastPlayedOn
        ? event.firstPlayedOn
        : t('broadcast.playerFactSeenRange', { from: event.firstPlayedOn, to: event.lastPlayedOn })
      : '';
  const name = document.createElement('span');
  name.className = 'xqp-event-name';
  name.textContent = localName({ name: event.tourName, nameEn: event.tourNameEn });
  const record = document.createElement('span');
  record.className = 'xqp-event-record';
  record.textContent = `${countText(event.games, 'broadcast.gameCount')} · ${recordText(event)} · ${scorePercent(event)}%`;
  card.append(dates, name, record);
  return card;
}

/** The current CXA 竞赛积分排名: tournament points over a rolling window,
 *  replacing 等级分 since January 2026. One list published so far, so no
 *  sparkline yet — the series grows every time the CXA posts a new one. */
function pointsCard(player: Pick<PlayerRecord, 'name'>): HTMLElement | null {
  const entries = cxaPointsFor(player.name);
  if (entries.length === 0) return null;
  const last = entries[entries.length - 1];
  const list = CXA_POINTS_LISTS.find((l) => l.id === last.list);
  const size = list ? (last.group === 'men' ? list.men : list.women) : null;
  const card = document.createElement('div');
  card.className = 'xqp-rating';
  const head = document.createElement('div');
  head.className = 'xqp-rating-head';
  const label = document.createElement('span');
  label.className = 'xqp-rating-label';
  label.textContent = t('broadcast.playerPointsLabel');
  const value = document.createElement('span');
  value.className = 'xqp-rating-value';
  value.textContent = String(last.points);
  head.append(label, value);
  const sub = document.createElement('p');
  sub.className = 'xqp-rating-sub';
  sub.textContent = [
    size !== null ? t('broadcast.playerFactRankOf', { rank: last.rank, size }) : `#${last.rank}`,
    t('broadcast.playerPointsEvents', { events: last.events, best: last.best }),
    list?.window ? t('broadcast.playerPointsWindow', { date: list.window[0] }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  card.append(head, sub);
  return card;
}

/** The CXA 等级分 series, when the player was on the lists: the last value,
 *  the last rank, and the shape of the series behind it. Closed history —
 *  the CXA replaced it with tournament points in January 2026. */
function ratingCard(player: Pick<PlayerRecord, 'name'>): HTMLElement | null {
  const entries = cxaRatingsFor(player.name);
  if (entries.length === 0) return null;
  const last = entries[entries.length - 1];
  const lastList = CXA_LISTS.find((l) => l.id === last.list);
  const card = document.createElement('div');
  card.className = 'xqp-rating';
  const head = document.createElement('div');
  head.className = 'xqp-rating-head';
  const label = document.createElement('span');
  label.className = 'xqp-rating-label';
  label.textContent = t('broadcast.playerRatingLabel');
  const value = document.createElement('span');
  value.className = 'xqp-rating-value';
  value.textContent = String(last.rating);
  head.append(label, value);
  const sub = document.createElement('p');
  sub.className = 'xqp-rating-sub';
  sub.textContent = [
    last.rank !== null && lastList
      ? t('broadcast.playerFactRankOf', { rank: last.rank, size: lastList.size })
      : null,
    lastList ? t('broadcast.playerRatingLastList', { label: lastList.label }) : null,
    t('broadcast.playerRatingReplaced'),
  ]
    .filter(Boolean)
    .join(' · ');
  card.append(
    head,
    sparkline(
      entries.map((e) => e.rating),
      entries.map((e) => CXA_LISTS.find((l) => l.id === e.list)?.label ?? e.list),
    ),
    sub,
  );
  return card;
}

/** An area sparkline, lichess-style: no axes, the series is the shape. */
export function sparkline(values: readonly number[], labels: readonly string[]): SVGSVGElement {
  const width = 300;
  const height = 80;
  const pad = 4;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('class', 'xqp-spark');
  svg.setAttribute('role', 'img');
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(1, max - min);
  const x = (i: number): number =>
    values.length === 1 ? width / 2 : pad + (i * (width - 2 * pad)) / (values.length - 1);
  const y = (v: number): number => height - pad - ((v - min) / span) * (height - 2 * pad);
  const points = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  const area = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  area.setAttribute(
    'd',
    `M${x(0).toFixed(1)},${height} L${points.join(' L')} L${x(values.length - 1).toFixed(1)},${height} Z`,
  );
  area.setAttribute('class', 'xqp-spark-area');
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  line.setAttribute('d', `M${points.join(' L')}`);
  line.setAttribute('class', 'xqp-spark-line');
  svg.append(area, line);
  const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
  title.textContent = values.map((v, i) => `${labels[i] ?? ''}: ${v}`).join(', ');
  svg.append(title);
  return svg;
}

function boardRow(board: PlayerBoardRecord, player: PlayerRecord): HTMLElement {
  const row = document.createElement('a');
  row.className = `xqp-game xqp-game-${board.outcome}`;
  row.href = localizedHref(`/broadcast/xiangqi/board/${encodeURIComponent(board.boardId)}`);

  const outcome = document.createElement('span');
  outcome.className = 'xqp-outcome';
  outcome.textContent = t(
    board.outcome === 'win'
      ? 'broadcast.playerOutcomeWin'
      : board.outcome === 'loss'
        ? 'broadcast.playerOutcomeLoss'
        : 'broadcast.playerOutcomeDraw',
  );

  const who = document.createElement('span');
  who.className = 'xqp-who';
  const me = document.createElement('span');
  me.textContent = playerName(player);
  const vs = document.createElement('span');
  vs.className = 'xqp-vs';
  vs.textContent = t('broadcast.vs');
  const them = document.createElement('span');
  them.textContent =
    currentLocale() === 'en'
      ? board.opponent.nameEn?.trim() || personNameForLocale(board.opponent, 'en')
      : personNameForLocale(board.opponent, currentLocale());
  // Red is listed first on every board on the site; keep that order here.
  if (board.colour === 'red') who.append(me, vs, them);
  else who.append(them, vs, me);

  const colour = document.createElement('span');
  colour.className = `xqp-colour xqp-colour-${board.colour}`;
  colour.textContent = t(
    board.colour === 'red' ? 'broadcast.playerSeatRed' : 'broadcast.playerSeatBlack',
  );

  const meta = document.createElement('span');
  meta.className = 'xqp-game-meta';
  meta.textContent = [
    localName({ name: board.tourName, nameEn: board.tourNameEn }),
    broadcastRoundName({ name: board.roundName, nameEn: board.roundNameEn }),
    board.playedOn ?? '',
    board.plyCount > 0 ? t('broadcast.playerMoves', { n: Math.ceil(board.plyCount / 2) }) : '',
    board.result,
  ]
    .filter(Boolean)
    .join(' · ');

  row.append(outcome, who, colour, meta);
  return row;
}

// ---------------------------------------------------------------------------

/** The broadcast section's frame: its rail (Broadcasts … Pro players, Pro
 *  teams) and the page in the panel beside it. Returns the column; callers
 *  append sections to it and mount `main` on the root. */
function shell(active: BroadcastRailItem): HTMLElement & { main: HTMLElement } {
  const column = document.createElement('div');
  column.className = 'xqp-column';
  const main = broadcastSectionLayout(active, column);
  main.classList.add('xqp-page');
  return Object.assign(column, { main });
}
