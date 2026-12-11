// Profile + leaderboard pages — extracted from landing.ts.

import {
  FORTRESS_XIANGQI_SPEC_ID,
  type GameSpecId,
  hasOwnKey,
  isCorrespondenceRatedSpec,
  JUNGLE_SPEC_ID,
} from '@mistboard/game';
import './account-profile.css';
import './profile-page.css';
import { browserTimeZone } from './browser-time-zone.js';
import {
  buildChampionCrowns,
  type Championship,
  RATING_VARIANT_LABEL_KEY,
} from './champion-crowns.js';
import { buildCommunityLayout } from './community-rail.js';
import type { FeaturedGame } from './game-display.js';
import { t } from './i18n/catalog.js';
import { currentLocale, LOCALE_META, type Locale, localizedHref } from './i18n/locale.js';
import {
  buildOnlineLine,
  type OnlinePlayersResult,
  renderOnlineLine,
} from './leaderboard-online-line.js';
import { prependTitleBadge } from './player-titles.js';
import { buildProfileActivity } from './profile-activity.js';
import { buildProfileChart } from './profile-chart.js';
import { el } from './profile-dom.js';
import { fetchProfileFollows, type ProfileFollowEntry } from './profile-follows.js';
import {
  buildProfileGamesToolbar,
  hasProfileGamesFilter,
  NO_PROFILE_GAMES_FILTER,
  type ProfileGamesFilter,
  type ProfileGamesVariant,
  profileGamesApiParams,
  profileGamesFilterFromSearch,
  profileUrlWithFilter,
} from './profile-games-tools.js';
import {
  buildProfileHeader,
  buildProfileSide,
  buildProfileStrip,
  hydrateProfilePresence,
} from './profile-header.js';
import {
  DEFAULT_LEADERBOARD_TIME_CLASS,
  LEADERBOARD_TIME_CLASSES,
  type ProfileRatingHistory,
  type ProfileRatingTimeClass,
  type ProfileRatingVariant,
  profileVariantLabel,
  type UserProfile,
} from './profile-model.js';
import {
  createPublicProfilePuzzleHistory,
  PROFILE_PUZZLE_HISTORY_VARIANT,
  profilePuzzleRatingPoints,
} from './profile-puzzles.js';
import { buildProfileRail } from './profile-rail.js';
import { buildProfileGameRow, buildProfileTabsShell } from './profile-ui.js';
import { isCorrespondenceRatedModeEnabled, onRatedModeChange } from './rated-flag.js';
import { buildLoadingState, buildNav, buildNotice } from './site-shell.js';
import { renderVariantMarker } from './variant-markers.js';
import type { VariantMiniId } from './variant-mini-boards.js';
import { leaderboardVariants, profileActivityVariants, profileRatingVariants } from './variants.js';

// First page is delivered with the profile; "Load more" pulls subsequent pages.
const PROFILE_GAMES_PAGE = 15;
const FAVORITE_GAMES_PAGE = 15;

type LeaderboardEntry = {
  champions?: readonly Championship[];
  rank: number;
  handle: string;
  displayName: string;
  title?: string | null;
  eloRating: number;
  gamesPlayed: number;
  provisional: boolean;
};

type LeaderboardSummaryLadder = { variant: string; leaderboard: LeaderboardEntry[] };

type ActivePlayerEntry = {
  rank: number;
  handle: string;
  displayName: string;
  title?: string | null;
  gamesPlayed: number;
};

type LeaderboardSummary = {
  // The speeds the server keeps public ladders for.
  timeClasses?: string[];
  ladders: LeaderboardSummaryLadder[];
  activePlayers?: ActivePlayerEntry[];
} | null;

type LeaderboardResult = {
  leaderboard: LeaderboardEntry[];
  bucket: { variant: string; timeClass: string };
} | null;

// One row of a compact ladder table: the value column is a rating for variant
// ladders and a games count for the active-players ladder.
type LeaderboardTableRow = {
  champions?: readonly Championship[];
  rank: number;
  handle: string;
  displayName: string;
  title?: string | null;
  value: number;
  provisional: boolean;
};

type RatingHistogramBin = { min: number; max: number; count: number };

const LEADERBOARD_BUCKETS: {
  variant: ProfileRatingVariant;
  miniId: VariantMiniId;
  gameSpecId: GameSpecId;
}[] = leaderboardVariants.map((v) => ({
  variant: v.id,
  miniId: v.miniId,
  gameSpecId: v.gameSpecId,
}));

// Profile rating grid is subject-scoped and follows the baseline rating variant
// registry.
const PROFILE_VARIANT_ORDER: ProfileRatingVariant[] = profileRatingVariants.map((v) => v.id);

function isProfileRatingVariant(value: string): value is ProfileRatingVariant {
  return hasOwnKey(RATING_VARIANT_LABEL_KEY, value);
}

function isProfileGamesVariant(value: string): value is ProfileGamesVariant {
  return isProfileRatingVariant(value) || profileActivityVariants.some((v) => v.id === value);
}

class ProfileNotFound extends Error {}

// Puzzle pools that stay off profiles.
const HIDDEN_PROFILE_PUZZLE_VARIANTS: ReadonlySet<string> = new Set([
  FORTRESS_XIANGQI_SPEC_ID,
  JUNGLE_SPEC_ID,
]);

export async function mountProfile(root: HTMLElement, handle: string): Promise<void> {
  const locale = currentLocale();
  root.classList.add('landing-page', 'profile-route');
  root.replaceChildren(buildNav(locale), buildLoadingState(t('profile.loading', {}, locale)));

  let profile: UserProfile;
  try {
    profile = await fetchUserProfile(handle);
  } catch (err) {
    console.warn(err);
    const missing = err instanceof ProfileNotFound;
    const title = t(missing ? 'profile.notFoundTitle' : 'profile.loadFailedTitle', {}, locale);
    const body = t(missing ? 'profile.notFoundBody' : 'profile.loadFailedBody', {}, locale);
    document.title = `${title} · Mistboard`;
    const shell = el('main', 'profile-shell', buildNotice(title, body));
    root.replaceChildren(buildNav(locale), shell);
    return;
  }
  root.replaceChildren(buildNav(locale), buildProfilePage(profile, locale));
}

// The whole page for one player: the rail of games at the left, and the card
// holding identity, chart, activity and games at the right.
export function buildProfilePage(
  profile: UserProfile,
  locale: Locale = currentLocale(),
): HTMLElement {
  const { handle } = profile.user;
  // The Games filters live in the URL (?variant=&result=&vs=), so a filtered
  // list survives a reload and can be linked. A variant in the URL also selects
  // that row of the rail and the series the chart opens on.
  const initialFilter = profileGamesFilterFromSearch(window.location.search, isProfileGamesVariant);
  // A retired game, or one whose flag is off, leaves the rail and the chart
  // whatever the payload holds.
  const ratings = profile.ratings.filter((bucket) =>
    PROFILE_VARIANT_ORDER.includes(bucket.variant),
  );
  const activity = (profile.activity ?? []).filter((entry) =>
    profileActivityVariants.some((v) => v.id === entry.variant),
  );
  const puzzleRatings = (profile.puzzleRatings ?? []).filter(
    (entry) => !HIDDEN_PROFILE_PUZZLE_VARIANTS.has(entry.variant),
  );

  const puzzleHistory = createPublicProfilePuzzleHistory(handle);
  const chart = buildProfileChart({
    ratings,
    puzzleRatings,
    locale,
    initialVariant: initialFilter.variant,
    loadGameHistory: async (variant, timeClass) =>
      (await fetchUserRatingHistory(handle, variant, timeClass))?.points ?? [],
    // The public read covers one puzzle pool; the others have no line to draw.
    loadPuzzleHistory: async (variant) =>
      variant === PROFILE_PUZZLE_HISTORY_VARIANT
        ? profilePuzzleRatingPoints(await puzzleHistory()).map(({ createdAt, ...point }) => ({
            ...point,
            endedAt: createdAt,
          }))
        : [],
  });

  const rail = buildProfileRail({
    ratings,
    activity,
    puzzleRatings,
    puzzleModes: profile.puzzleModes ?? null,
    puzzleStreak: profile.puzzleStreak ?? null,
    locale,
    // A game in the rail moves the chart to its rating and scopes the games
    // list to it; picking the one already on lists every game again.
    onVariant: (variant) => {
      chart.showVariant(variant);
      tabs.openGames(tabs.shownVariant() === variant ? null : variant);
    },
    onPuzzles: (variant) => {
      chart.showPuzzles(variant);
    },
  });

  const tabs = buildProfileTabs(
    profile,
    locale,
    initialFilter,
    // Follow edges are private (#1318): only the owner's view reads them.
    profile.isViewer ? fetchProfileFollows() : null,
    (variant) => rail.select(variant),
  );

  const header = buildProfileHeader(profile, locale);
  void hydrateProfilePresence(header, handle, fetchOnlinePlayers(), locale);
  return el(
    'main',
    'pf-page',
    rail.rail,
    el(
      'div',
      'pf-box',
      header,
      buildProfileStrip(profile, { onSavedGames: tabs.openSaved }, locale),
      rail.chips,
      el('div', 'pf-prof', chart.el, buildProfileSide(profile, locale)),
      tabs.el,
    ),
  );
}

// Static frame of the players page: community rail, heading and intro, the
// online line, and the ladder area, which holds one loading line until the
// summaries land. Everything derives from build-time data, so both the client
// mount and the build-time prerender can render it.
function buildLeaderboardFrame(locale: Locale): {
  shell: HTMLElement;
  onlineBody: HTMLElement;
  ladders: HTMLElement;
} {
  const heading = document.createElement('h1');
  heading.className = 'site-section-heading leaderboard-heading';
  heading.textContent = t('profile.leaderboard', {}, locale);

  const sub = document.createElement('p');
  sub.className = 'leaderboard-sub';
  sub.textContent = t('profile.leaderboardIntro', {}, locale);

  const online = buildOnlineLine(locale);

  const ladders = document.createElement('div');
  ladders.className = 'leaderboard-ladders';
  const loading = document.createElement('p');
  loading.className = 'leaderboard-awaiting';
  loading.textContent = t('profile.loadingRatings', {}, locale);
  ladders.append(loading);

  const body = document.createElement('div');
  body.className = 'leaderboard-body';
  body.append(heading, sub, online.line, ladders);

  const shell = document.createElement('main');
  shell.className = 'site-section community-shell leaderboard-shell';
  shell.append(buildCommunityLayout('/player', body, locale));
  return { shell, onlineBody: online.body, ladders };
}

// Stands in for every ladder while none has a rated game. Points at the thing
// a visitor can actually do about it instead of restating the absence.
function buildLeaderboardAwaitingRatedGames(locale: Locale): HTMLElement {
  const empty = document.createElement('p');
  empty.className = 'leaderboard-awaiting';
  empty.append(t('profile.leaderboardAwaiting', {}, locale), ' ');
  const link = document.createElement('a');
  link.href = localizedHref('/', locale);
  link.textContent = t('profile.leaderboardAwaitingCta', {}, locale);
  empty.append(link);
  return empty;
}

// Build-time static render of the players page frame (nav + rail + headings +
// loading line), baked by the prerender so first paint gets the full layout
// instead of the empty SPA shell. Live data (ladder rows, online list) stays a
// client fetch. Returns the inner HTML for `#app`.
export function renderLeaderboardShellForPrerender(): string {
  const nav = buildNav();
  const frame = buildLeaderboardFrame(currentLocale());
  return `${nav.outerHTML}${frame.shell.outerHTML}`;
}

type PaceLadders = { timeClass: ProfileRatingTimeClass; summary: LeaderboardSummary };

export type LeaderboardVariantGroup = {
  variant: ProfileRatingVariant;
  miniId: VariantMiniId;
  // `entries` is null when that pace's summary failed to load.
  pools: { timeClass: ProfileRatingTimeClass; entries: LeaderboardEntry[] | null }[];
};

// One group per launched leaderboard variant, in the canonical variant order
// (#137), each holding all five speeds in the same order. A speed the variant
// has no ladder at (not rated there, or not requested) is an empty pool.
export function groupLeaderboardByVariant(
  paces: readonly PaceLadders[],
): LeaderboardVariantGroup[] {
  const byPace = new Map(
    paces.map(({ timeClass, summary }) => [
      timeClass,
      summary
        ? new Map(summary.ladders.map((ladder) => [ladder.variant, ladder.leaderboard]))
        : null,
    ]),
  );
  return LEADERBOARD_BUCKETS.map((bucket) => ({
    variant: bucket.variant,
    miniId: bucket.miniId,
    pools: LEADERBOARD_TIME_CLASSES.map(({ id: timeClass }) => {
      const ladders = byPace.get(timeClass);
      const rated = timeClass !== 'correspondence' || isCorrespondenceRatedSpec(bucket.gameSpecId);
      if (!rated || ladders === undefined) return { timeClass, entries: [] };
      return { timeClass, entries: ladders ? (ladders.get(bucket.variant) ?? []) : null };
    }),
  }));
}

// A variant whose every pool loaded and holds no player. A pool that failed to
// load is unknown, not empty, so it keeps the variant's panels.
export function isLeaderboardGroupEmpty(group: LeaderboardVariantGroup): boolean {
  return group.pools.every((pool) => pool.entries !== null && pool.entries.length === 0);
}

// One section per launched variant with a rated player, lichess /player style
// but grouped by variant: a variant heading over one panel per speed, so a
// speed keeps its column down the page. An empty pool of a listed variant shows
// a dash instead of disappearing; a variant with no player in any pool is left
// off the page (decided 2026-12-01). Only when no pool anywhere has a player
// does the wall collapse to the single "be the first" line.
//
// Every panel is always in the page. Where five columns do not fit, the
// stylesheet shows only the speed `applyLeaderboardSpeed` picked.
function renderVariantSections(
  container: HTMLElement,
  groups: readonly LeaderboardVariantGroup[],
  onlineHandles: Set<string>,
  locale: Locale,
): void {
  const anyPlayers = groups.some((group) =>
    group.pools.some((pool) => (pool.entries?.length ?? 0) > 0),
  );
  if (!anyPlayers) {
    if (groups.some((group) => group.pools.some((pool) => pool.entries === null))) {
      const failed = document.createElement('p');
      failed.className = 'leaderboard-awaiting';
      failed.textContent = t('profile.ratingsLoadFailed', {}, locale);
      container.replaceChildren(failed);
      return;
    }
    container.replaceChildren(buildLeaderboardAwaitingRatedGames(locale));
    return;
  }
  const sections: HTMLElement[] = [];
  for (const group of groups) {
    if (isLeaderboardGroupEmpty(group)) continue;
    const variantLabel = profileVariantLabel(group.variant, locale);
    const section = document.createElement('section');
    section.className = 'leaderboard-variant-section';
    section.dataset.variant = group.variant;
    const heading = document.createElement('h2');
    heading.className = 'leaderboard-variant-heading';
    heading.append(
      buildVariantThumb(
        group.miniId,
        22,
        'leaderboard-variant-thumb',
        t('profile.variantBoard', { variant: variantLabel }, locale),
      ),
    );
    const name = document.createElement('span');
    name.textContent = variantLabel;
    heading.append(name);
    const grid = document.createElement('div');
    grid.className = 'leaderboard-grid';
    for (const pool of group.pools) {
      const label = LEADERBOARD_TIME_CLASSES.find((pace) => pace.id === pool.timeClass)?.label;
      const panelShell = buildLeaderboardPanelShell(
        label ? t(label, {}, locale) : pool.timeClass,
        null,
        locale,
      );
      panelShell.panel.dataset.timeClass = pool.timeClass;
      renderLeaderboardPanelBody(
        panelShell.body,
        pool.entries?.map((entry) => ({
          rank: entry.rank,
          handle: entry.handle,
          displayName: entry.displayName,
          title: entry.title,
          champions: entry.champions,
          value: entry.eloRating,
          provisional: entry.provisional,
        })) ?? null,
        onlineHandles,
        locale,
      );
      grid.append(panelShell.panel);
    }
    section.append(heading, grid);
    sections.push(section);
  }
  container.replaceChildren(...sections);
}

// The speed with the most ranked players across the groups, which the picker
// opens on.
function busiestLeaderboardSpeed(
  groups: readonly LeaderboardVariantGroup[],
): ProfileRatingTimeClass {
  return ratingStatsDefaultPace(
    LEADERBOARD_TIME_CLASSES.map(({ id: timeClass }) => ({
      timeClass,
      players: groups.reduce(
        (sum, group) =>
          sum + (group.pools.find((pool) => pool.timeClass === timeClass)?.entries?.length ?? 0),
        0,
      ),
    })),
  );
}

// Marks the picked speed's panels, the sections with nobody at that speed, and
// the line that stands in when that is every section. Only the narrow layout
// reads the marks; the five-column layout shows everything.
function applyLeaderboardSpeed(
  container: HTMLElement,
  status: HTMLElement,
  groups: readonly LeaderboardVariantGroup[],
  speed: ProfileRatingTimeClass,
  locale: Locale,
): void {
  const pools = new Map(
    groups.map((group) => [
      group.variant as string,
      group.pools.find((pool) => pool.timeClass === speed)?.entries ?? null,
    ]),
  );
  let shown = 0;
  let failed = false;
  for (const section of container.querySelectorAll<HTMLElement>('.leaderboard-variant-section')) {
    const entries = pools.get(section.dataset.variant ?? '') ?? null;
    if (!entries) failed = true;
    const unplayed = !entries || entries.length === 0;
    if (!unplayed) shown += 1;
    section.classList.toggle('leaderboard-variant-section-unplayed', unplayed);
    for (const panel of section.querySelectorAll<HTMLElement>('.leaderboard-panel')) {
      panel.classList.toggle('leaderboard-panel-picked', panel.dataset.timeClass === speed);
    }
  }
  status.textContent =
    shown > 0
      ? ''
      : t(failed ? 'profile.ratingsLoadFailed' : 'profile.leaderboardNoPlayers', {}, locale);
}

const LEADERBOARD_SPEED_PARAM = 'speed';

// The speed named in the address (`?speed=rapid`), or null when it names none.
function leaderboardSpeedFromUrl(): ProfileRatingTimeClass | null {
  const value = new URLSearchParams(window.location.search).get(LEADERBOARD_SPEED_PARAM);
  return LEADERBOARD_TIME_CLASSES.find((speed) => speed.id === value)?.id ?? null;
}

// The narrow layout's speed picker: one radio per speed, so arrow keys move the
// choice and a screen reader says "2 of 5".
function buildLeaderboardSpeedPicker(
  onPick: (speed: ProfileRatingTimeClass) => void,
  locale: Locale,
): { picker: HTMLElement; select: (speed: ProfileRatingTimeClass) => void } {
  const picker = document.createElement('div');
  picker.className = 'leaderboard-speed-picker';
  picker.setAttribute('role', 'radiogroup');
  picker.setAttribute('aria-label', t('setup.timeControl', {}, locale));
  const inputs = LEADERBOARD_TIME_CLASSES.map(({ id, label }) => {
    const option = document.createElement('label');
    option.className = 'leaderboard-speed-option';
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'leaderboard-speed';
    input.value = id;
    input.addEventListener('change', () => {
      if (input.checked) onPick(id);
    });
    const text = document.createElement('span');
    text.textContent = t(label, {}, locale);
    option.append(input, text);
    picker.append(option);
    return input;
  });
  return {
    picker,
    select: (speed) => {
      for (const input of inputs) input.checked = input.value === speed;
    },
  };
}

// The speeds the page always asks for: the live three, plus correspondence once
// rated correspondence is switched on (its own pool per variant).
function leaderboardPaces(): ProfileRatingTimeClass[] {
  return LEADERBOARD_TIME_CLASSES.map((pace) => pace.id).filter(
    (id) => id !== 'classical' && (id !== 'correspondence' || isCorrespondenceRatedModeEnabled()),
  );
}

// Every requested pace's ladders, plus classical when the server lists a
// classical ladder. It answers an unknown speed with an error, so asking first
// keeps "no ladder yet" (a dash) apart from "failed to load".
async function loadLeaderboardPaces(paces: ProfileRatingTimeClass[]): Promise<PaceLadders[]> {
  const requests = new Map(paces.map((pace) => [pace, fetchLeaderboardSummary(pace)]));
  const classical = requests
    .get(DEFAULT_LEADERBOARD_TIME_CLASS)
    ?.then((summary) =>
      summary?.timeClasses?.includes('classical')
        ? fetchLeaderboardSummary('classical')
        : undefined,
    );
  const loaded = await Promise.all(
    [...requests].map(async ([timeClass, summary]) => ({ timeClass, summary: await summary })),
  );
  const classicalSummary = await classical;
  return classicalSummary === undefined
    ? loaded
    : [...loaded, { timeClass: 'classical', summary: classicalSummary }];
}

export async function mountLeaderboard(root: HTMLElement): Promise<void> {
  const locale = currentLocale();
  root.replaceChildren();
  root.classList.add('landing-page');

  // Playstrategy-style players page: the frame renders immediately; the
  // fetches below only fill in the ladders, so no layout waits on the network.
  const { shell, onlineBody, ladders } = buildLeaderboardFrame(locale);
  root.append(buildNav(locale), shell);

  // The speed a link or the visitor chose; null follows the busiest speed.
  let chosenSpeed = leaderboardSpeedFromUrl();
  let groups: LeaderboardVariantGroup[] = [];
  const status = document.createElement('p');
  status.className = 'leaderboard-awaiting leaderboard-speed-status';
  status.setAttribute('role', 'status');
  const { picker, select } = buildLeaderboardSpeedPicker((speed) => {
    chosenSpeed = speed;
    const url = new URL(window.location.href);
    url.searchParams.set(LEADERBOARD_SPEED_PARAM, speed);
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`,
    );
    applyLeaderboardSpeed(ladders, status, groups, speed, locale);
  }, locale);

  const renderLadders = (paceLadders: PaceLadders[], onlineHandles: Set<string>): void => {
    groups = groupLeaderboardByVariant(paceLadders);
    renderVariantSections(ladders, groups, onlineHandles, locale);
    if (!ladders.querySelector('.leaderboard-variant-section')) {
      // No ladder anywhere: one line says so, and there is no speed to pick.
      picker.remove();
      status.remove();
      return;
    }
    if (!picker.parentElement) ladders.before(picker, status);
    const speed = chosenSpeed ?? busiestLeaderboardSpeed(groups);
    select(speed);
    applyLeaderboardSpeed(ladders, status, groups, speed, locale);
  };

  const requestedPaces = leaderboardPaces();
  const [paceLadders, onlinePlayers] = await Promise.all([
    loadLeaderboardPaces(requestedPaces),
    fetchOnlinePlayers(),
  ]);

  // Presence circles on every ladder row cross-reference the online set.
  const onlineHandles = new Set(
    (onlinePlayers?.players ?? []).map((player) => player.handle.toLowerCase()),
  );

  renderLadders(paceLadders, onlineHandles);
  renderOnlineLine(onlineBody, onlinePlayers, locale);

  // The rated switch lands with /api/server-status, before, during or after the
  // fetches above: re-render when it adds (or removes) the correspondence pace.
  // The check also runs once now, since a switch that landed during the fetches
  // fired before this listener existed.
  let renderedPaces = requestedPaces.join(',');
  const syncPaces = (): void => {
    const paces = leaderboardPaces();
    if (paces.join(',') === renderedPaces) return;
    renderedPaces = paces.join(',');
    void loadLeaderboardPaces(paces).then((next) => {
      if (renderedPaces !== paces.join(',')) return;
      renderLadders(next, onlineHandles);
    });
  };
  onRatedModeChange(syncPaces);
  syncPaces();
}

// The pace /player/rating-stats opens on for a variant: the pool with the most
// rated players, so the page does not open on an empty blitz chart while bullet
// has the players. Ties (all empty included) keep the leaderboard default, then
// the canonical pace order.
export function ratingStatsDefaultPace(
  pools: readonly { timeClass: ProfileRatingTimeClass; players: number }[],
): ProfileRatingTimeClass {
  let best: { timeClass: ProfileRatingTimeClass; players: number } | null = null;
  for (const pool of pools) {
    if (
      !best ||
      pool.players > best.players ||
      (pool.players === best.players &&
        pool.timeClass === DEFAULT_LEADERBOARD_TIME_CLASS &&
        best.timeClass !== DEFAULT_LEADERBOARD_TIME_CLASS)
    ) {
      best = pool;
    }
  }
  return best?.timeClass ?? DEFAULT_LEADERBOARD_TIME_CLASS;
}

export async function mountRatingStats(root: HTMLElement): Promise<void> {
  const locale = currentLocale();
  root.replaceChildren();
  root.classList.add('landing-page');

  const body = document.createElement('div');
  body.className = 'rating-stats-body';

  const title = document.createElement('h1');
  title.className = 'site-section-heading rating-stats-heading';
  title.append(t('profile.ratingStatsPeriod', {}, locale), ' ');

  const select = document.createElement('select');
  select.className = 'rating-stats-select';
  select.setAttribute('aria-label', t('profile.ratingStatsVariant', {}, locale));
  for (const bucket of LEADERBOARD_BUCKETS) {
    const option = document.createElement('option');
    option.value = bucket.variant;
    option.textContent = profileVariantLabel(bucket.variant, locale);
    select.append(option);
  }
  if (LEADERBOARD_BUCKETS.some((bucket) => bucket.variant === 'fog')) {
    select.value = 'fog';
  }
  title.append(select, ` ${t('profile.ratingStatsSuffix', {}, locale)}`);

  // One chip per rated pace (1+1 bullet, 3+2 blitz, 5+5 rapid; correspondence
  // once its rated pool is on): each is its own Glicko pool, like the ladders.
  const paces = leaderboardPaces();
  const paceGroup = document.createElement('div');
  paceGroup.className = 'rating-stats-paces';
  paceGroup.setAttribute('role', 'group');
  paceGroup.setAttribute('aria-label', t('setup.timeControl', {}, locale));
  const paceButtons = paces.map((pace) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'rating-stats-pace';
    button.dataset.timeClass = pace;
    const label = LEADERBOARD_TIME_CLASSES.find((entry) => entry.id === pace)?.label;
    button.textContent = label ? t(label, {}, locale) : pace;
    paceGroup.append(button);
    return button;
  });

  const chartShell = document.createElement('section');
  chartShell.className = 'rating-stats-chart-shell';
  chartShell.setAttribute('aria-live', 'polite');

  body.append(title, paceGroup, chartShell);

  const shell = document.createElement('main');
  shell.className = 'site-section community-shell leaderboard-shell';
  shell.append(buildCommunityLayout('/player/rating-stats', body, locale));
  root.append(buildNav(locale), shell);

  // Each variant x pace is fetched once; a failed fetch is dropped so a later
  // click retries it.
  const cache = new Map<string, Promise<LeaderboardResult>>();
  const load = (variant: ProfileRatingVariant, pace: ProfileRatingTimeClass) => {
    const key = `${variant}:${pace}`;
    let pending = cache.get(key);
    if (!pending) {
      pending = fetchLeaderboard(variant, pace).then((result) => {
        if (!result) cache.delete(key);
        return result;
      });
      cache.set(key, pending);
    }
    return pending;
  };

  let pace: ProfileRatingTimeClass = DEFAULT_LEADERBOARD_TIME_CLASS;
  let renderToken = 0;
  const markPace = () => {
    for (const button of paceButtons) {
      const active = button.dataset.timeClass === pace;
      button.classList.toggle('rating-stats-pace-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  };

  const renderSelected = async (pickDefaultPace: boolean) => {
    const token = ++renderToken;
    const variant = select.value as ProfileRatingVariant;
    chartShell.replaceChildren(buildRatingStatsLoading(locale));
    if (pickDefaultPace) {
      const results = await Promise.all(paces.map((candidate) => load(variant, candidate)));
      if (token !== renderToken) return;
      pace = ratingStatsDefaultPace(
        paces.map((candidate, index) => ({
          timeClass: candidate,
          players: results[index]?.leaderboard.length ?? 0,
        })),
      );
    }
    markPace();
    const result = await load(variant, pace);
    if (token !== renderToken) return;
    renderRatingStatsChart(chartShell, result, variant, locale);
  };

  select.addEventListener('change', () => {
    void renderSelected(true);
  });
  for (const button of paceButtons) {
    button.addEventListener('click', () => {
      pace = button.dataset.timeClass as ProfileRatingTimeClass;
      void renderSelected(false);
    });
  }
  await renderSelected(true);
}

async function fetchLeaderboardSummary(
  timeClass: ProfileRatingTimeClass = DEFAULT_LEADERBOARD_TIME_CLASS,
): Promise<LeaderboardSummary> {
  try {
    const resp = await fetch(
      `/api/leaderboard/summary?limit=10&timeClass=${encodeURIComponent(timeClass)}`,
    );
    if (!resp.ok) throw new Error(`leaderboard summary failed: ${resp.status}`);
    return (await resp.json()) as NonNullable<LeaderboardSummary>;
  } catch (err) {
    console.warn(err);
    return null;
  }
}

async function fetchLeaderboard(
  variant: ProfileRatingVariant,
  timeClass: ProfileRatingTimeClass,
): Promise<LeaderboardResult> {
  try {
    const resp = await fetch(
      `/api/leaderboard?variant=${encodeURIComponent(variant)}&timeClass=${encodeURIComponent(timeClass)}&limit=500`,
    );
    if (!resp.ok) throw new Error(`leaderboard failed: ${resp.status}`);
    return (await resp.json()) as NonNullable<LeaderboardResult>;
  } catch (err) {
    console.warn(err);
    return null;
  }
}

function buildRatingStatsLoading(locale: Locale): HTMLElement {
  const loading = document.createElement('p');
  loading.className = 'rating-stats-empty';
  loading.textContent = t('profile.loadingRatings', {}, locale);
  return loading;
}

function renderRatingStatsChart(
  shell: HTMLElement,
  result: LeaderboardResult,
  variant: ProfileRatingVariant,
  locale: Locale,
): void {
  if (!result) {
    const msg = document.createElement('p');
    msg.className = 'rating-stats-empty';
    msg.textContent = t('profile.ratingsLoadFailed', {}, locale);
    shell.replaceChildren(msg);
    return;
  }

  const ratings = result.leaderboard.map((entry) => entry.eloRating).filter(Number.isFinite);
  if (ratings.length === 0) {
    // An empty pool says so and points at the one thing that fills it.
    const msg = document.createElement('p');
    msg.className = 'rating-stats-empty';
    msg.append(t('profile.ratingStatsEmptyPool', {}, locale), ' ');
    const gameSpecId = LEADERBOARD_BUCKETS.find((bucket) => bucket.variant === variant)?.gameSpecId;
    const link = document.createElement('a');
    link.className = 'rating-stats-empty-cta';
    link.href = localizedHref(
      gameSpecId ? `/?play=lobby&gameSpecId=${encodeURIComponent(gameSpecId)}` : '/?play=lobby',
      locale,
    );
    link.textContent = t('play.findOpponent', {}, locale);
    msg.append(link);
    shell.replaceChildren(msg);
    return;
  }

  const bins = ratingHistogram(ratings);
  const maxCount = Math.max(...bins.map((bin) => bin.count), 1);
  const chart = document.createElement('div');
  chart.className = 'rating-stats-chart';
  chart.setAttribute('role', 'img');
  chart.setAttribute(
    'aria-label',
    t('profile.ratingStatsChartLabel', { variant: profileVariantLabel(variant, locale) }, locale),
  );

  const average = Math.round(ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length);
  const intro = document.createElement('p');
  intro.className = 'rating-stats-summary';
  intro.textContent = t(
    'profile.ratingStatsSummary',
    { count: String(ratings.length), variant: profileVariantLabel(variant, locale), average },
    locale,
  );

  for (const bin of bins) {
    const bar = document.createElement('div');
    bar.className = 'rating-stats-bar';
    bar.style.height = `${Math.max(4, (bin.count / maxCount) * 100)}%`;
    bar.title = `${bin.min}-${bin.max}: ${bin.count}`;
    const label = document.createElement('span');
    label.className = 'rating-stats-bar-label';
    label.textContent = String(bin.min);
    bar.append(label);
    chart.append(bar);
  }

  shell.replaceChildren(intro, chart);
}

function ratingHistogram(ratings: number[]): RatingHistogramBin[] {
  const step = 100;
  const min = Math.floor(Math.min(...ratings) / step) * step;
  const max = Math.ceil(Math.max(...ratings) / step) * step;
  const bins: RatingHistogramBin[] = [];
  for (let start = min; start <= max; start += step) {
    bins.push({ min: start, max: start + step - 1, count: 0 });
  }
  for (const rating of ratings) {
    const index = Math.min(Math.floor((rating - min) / step), bins.length - 1);
    bins[index]!.count += 1;
  }
  return bins;
}

async function fetchOnlinePlayers(): Promise<OnlinePlayersResult> {
  try {
    const resp = await fetch('/api/players/online');
    if (!resp.ok) throw new Error(`online players failed: ${resp.status}`);
    return (await resp.json()) as NonNullable<OnlinePlayersResult>;
  } catch (err) {
    console.warn(err);
    return null;
  }
}

// Decorative variant marker (the same one-colour art as the picker/articles).
// aria-hidden because every call site already renders the variant name in text.
function buildVariantThumb(
  miniId: VariantMiniId,
  px: number,
  className: string,
  label: string,
): HTMLElement {
  const thumb = document.createElement('span');
  thumb.className = className;
  thumb.setAttribute('aria-hidden', 'true');
  thumb.innerHTML = renderVariantMarker(miniId, { size: px, label });
  return thumb;
}

// Panel shell shared by the active-players ladder (no board thumb) and the
// per-variant ladders. The body starts in a loading state and is filled by
// renderLeaderboardPanelBody once the summary lands.
function buildLeaderboardPanelShell(
  title: string,
  miniId: VariantMiniId | null,
  locale: Locale = currentLocale(),
): { panel: HTMLElement; body: HTMLElement } {
  const header = document.createElement('header');
  header.className = 'leaderboard-panel-header';

  const titleEl = document.createElement('h2');
  titleEl.className = 'leaderboard-panel-title';
  titleEl.textContent = title;

  if (miniId) {
    header.append(
      buildVariantThumb(
        miniId,
        22,
        'leaderboard-panel-thumb',
        t('profile.variantBoard', { variant: title }, locale),
      ),
    );
  }
  header.append(titleEl);

  const body = document.createElement('div');
  body.className = 'leaderboard-panel-body';
  const loading = document.createElement('p');
  loading.className = 'leaderboard-panel-empty';
  loading.textContent = t('profile.loadingRatings', {}, locale);
  body.append(loading);

  const panel = document.createElement('section');
  panel.className = 'leaderboard-panel';
  panel.append(header, body);
  return { panel, body };
}

function renderLeaderboardPanelBody(
  body: HTMLElement,
  rows: LeaderboardTableRow[] | null,
  onlineHandles: Set<string>,
  locale: Locale = currentLocale(),
): void {
  if (rows && rows.length > 0) {
    body.replaceChildren(renderLeaderboardTable(rows, onlineHandles, locale));
    return;
  }
  const msg = document.createElement('p');
  msg.className = 'leaderboard-panel-empty';
  if (rows) {
    // A speed nobody has a rating at: a dash, with the words for a screen reader.
    const dash = document.createElement('span');
    dash.setAttribute('aria-hidden', 'true');
    dash.textContent = '–';
    const words = document.createElement('span');
    words.className = 'visually-hidden';
    words.textContent = t('profile.leaderboardNoPlayers', {}, locale);
    msg.append(dash, words);
  } else {
    msg.textContent = t('profile.ratingsLoadFailed', {}, locale);
  }
  body.replaceChildren(msg);
}

function renderLeaderboardTable(
  rows: LeaderboardTableRow[],
  onlineHandles: Set<string>,
  locale: Locale = currentLocale(),
): HTMLTableElement {
  // Compact, header-less list in the lichess/playstrategy idiom: rank, player,
  // value only — no column headings. Every row carries a presence circle
  // (filled = online now), so the whole wall doubles as a who's-online surface.
  const table = document.createElement('table');
  table.className = 'leaderboard-table';

  const tbody = document.createElement('tbody');
  for (const row of rows) {
    const tr = document.createElement('tr');

    const rankTd = document.createElement('td');
    rankTd.className = 'leaderboard-rank';
    rankTd.textContent = String(row.rank);

    const nameTd = document.createElement('td');
    nameTd.className = 'leaderboard-player';
    const link = document.createElement('a');
    link.href = `/@/${encodeURIComponent(row.handle)}`;
    const presence = document.createElement('span');
    presence.className = 'leaderboard-presence';
    if (onlineHandles.has(row.handle.toLowerCase())) {
      presence.classList.add('leaderboard-presence-online');
    }
    presence.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'leaderboard-player-name';
    name.textContent = row.displayName;
    link.append(presence);
    prependTitleBadge(link, row.title, locale);
    link.append(name);
    const crowns = buildChampionCrowns(row.champions, { size: 16, locale });
    if (crowns) link.append(crowns);
    nameTd.append(link);

    const valueTd = document.createElement('td');
    valueTd.className = 'leaderboard-rating';
    valueTd.textContent = String(row.value);
    if (row.provisional) {
      // "?" marks a provisional rating (RD still high) — shown so the board isn't
      // empty at low liquidity, but flagged as not yet settled.
      valueTd.classList.add('leaderboard-rating-provisional');
      const q = document.createElement('span');
      q.className = 'leaderboard-rating-q';
      q.textContent = '?';
      valueTd.append(q);
    }

    tr.append(rankTd, nameTd, valueTd);
    tbody.append(tr);
  }
  table.append(tbody);
  return table;
}

async function fetchUserProfile(handle: string): Promise<UserProfile> {
  // The play streak counts days on the viewer's calendar (play-streak.ts).
  const query = new URLSearchParams({ tz: browserTimeZone() });
  if (profileBoardsView()) query.set('boards', '1');
  const resp = await fetch(`/api/users/${encodeURIComponent(handle)}/profile?${query}`);
  if (resp.status === 404) throw new ProfileNotFound();
  if (!resp.ok) throw new Error(`failed to load profile: ${resp.status}`);
  const data = (await resp.json()) as { profile: UserProfile };
  return data.profile;
}

async function fetchUserRatingHistory(
  handle: string,
  variant: ProfileRatingVariant,
  timeClass: ProfileRatingTimeClass = DEFAULT_LEADERBOARD_TIME_CLASS,
): Promise<ProfileRatingHistory | null> {
  const resp = await fetch(
    `/api/users/${encodeURIComponent(handle)}/rating-history?variant=${encodeURIComponent(
      variant,
    )}&timeClass=${encodeURIComponent(timeClass)}`,
  );
  if (resp.status === 404) return null;
  if (!resp.ok) throw new Error(`rating history failed: ${resp.status}`);
  const data = (await resp.json()) as { history: ProfileRatingHistory };
  return data.history;
}

// The merged overview card (lichess parity): identity + actions run across the
// top, then the body splits into the rating graph (left two-thirds) and the
// stat readouts (right third). The `spotlight` slot is the graph column; it is

type ProfileTabsHandle = {
  el: HTMLElement;
  // Opens the Games tab scoped to a variant, or to all of them.
  openGames(variant: ProfileGamesVariant | null): void;
  // Owner only: opens the saved games in the Games tab.
  openSaved?: () => void;
  // The variant the open Games tab is scoped to; null on any other tab.
  shownVariant(): ProfileGamesVariant | null;
};

// Activity and Games are the profile's tabs. The owner's saved games sit inside
// Games: the All / Saved switch appears once Saved is opened from the header's
// More menu, so it never takes room from a list most visits don't need.
function buildProfileTabs(
  profile: UserProfile,
  locale: Locale,
  initialFilter: ProfileGamesFilter,
  follows: Promise<ProfileFollowEntry[]> | null,
  // The rail lives outside this block; it marks the variant the list shows.
  onShownVariant: (variant: ProfileGamesVariant | null) => void,
): ProfileTabsHandle {
  const activityPanel = buildProfileActivity(profile, locale, {
    follows,
    hiddenPuzzleVariants: HIDDEN_PROFILE_PUZZLE_VARIANTS,
  });
  let gamesOpen = false;
  let filtered = initialFilter.variant;
  const shownVariant = () => (gamesOpen ? filtered : null);
  const games = buildProfileGames(profile, locale, initialFilter, (variant) => {
    filtered = variant;
    onShownVariant(shownVariant());
  });
  const gamesGroup = el('section', 'profile-games-group', games.el);
  activityPanel.id = `profile-activity-${profile.user.handle}`;
  gamesGroup.id = `profile-games-${profile.user.handle}`;
  games.el.id = `profile-games-all-${profile.user.handle}`;

  const setGamesOpen = (open: boolean) => {
    gamesOpen = open;
    onShownVariant(shownVariant());
  };
  const tabs = buildProfileTabsShell([
    {
      label: t('profile.activity', {}, locale),
      panel: activityPanel,
      onActivate: () => setGamesOpen(false),
    },
    {
      // The lifetime total: it labels the tab, while the list says what is
      // currently shown.
      label: t(
        profile.gamesTotal === 1 ? 'profile.gamesTabOne' : 'profile.gamesTabMany',
        { count: profile.gamesTotal },
        locale,
      ),
      panel: gamesGroup,
      onActivate: () => setGamesOpen(true),
    },
  ]);
  const openGamesTab = () =>
    Array.from(tabs.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .find((tab) => tab.id === `${gamesGroup.id}-tab`)
      ?.click();
  const saved = profile.isViewer ? buildSavedGamesSwitch(profile, locale, games.el) : null;
  if (saved) {
    gamesGroup.prepend(saved.list);
    gamesGroup.append(saved.panel);
  }
  // A link that carries a filter opens on the Games tab it filters.
  if (hasProfileGamesFilter(initialFilter)) openGamesTab();

  return {
    el: tabs,
    shownVariant,
    openGames: (variant) => {
      saved?.show(false);
      games.setVariant(variant);
      filtered = variant;
      openGamesTab();
    },
    openSaved: saved
      ? () => {
          saved.show(true);
          openGamesTab();
          tabs.scrollIntoView?.({ block: 'start' });
        }
      : undefined,
  };
}

function buildSavedGamesSwitch(
  profile: UserProfile,
  locale: Locale,
  gamesPanel: HTMLElement,
): { list: HTMLElement; panel: HTMLElement; show(saved: boolean): void } {
  const saved = buildSavedGamesPanel(locale);
  saved.panel.id = `profile-saved-${profile.user.handle}`;
  saved.panel.hidden = true;
  const list = el('div', 'profile-games-subtab-list');
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', t('profile.games', {}, locale));
  list.hidden = true;
  const allTab = buildProfileGamesSubtab(
    t('profile.games', {}, locale),
    gamesPanel.id,
    true,
    profile.gamesTotal,
  );
  const savedTab = buildProfileGamesSubtab(
    t('profile.savedGames', {}, locale),
    saved.panel.id,
    false,
  );
  const show = (showSaved: boolean) => {
    if (showSaved) {
      list.hidden = false;
      void saved.load((total) => setProfileGamesSubtabCount(savedTab, total));
    }
    allTab.setAttribute('aria-selected', String(!showSaved));
    savedTab.setAttribute('aria-selected', String(showSaved));
    gamesPanel.hidden = showSaved;
    saved.panel.hidden = !showSaved;
  };
  allTab.addEventListener('click', () => show(false));
  savedTab.addEventListener('click', () => show(true));
  list.append(allTab, savedTab);
  return { list, panel: saved.panel, show };
}

// The handles of the other signed-in seats in these games, for the opponent
// field's suggestions. Only a linkable handle (open, non-private account) is
// ever present on a participant, which is also all the filter can match.
function opponentHandles(games: readonly FeaturedGame[], self: string): string[] {
  const handles: string[] = [];
  for (const game of games) {
    for (const participant of game.participants ?? []) {
      const handle = participant.handle;
      if (handle && handle.toLowerCase() !== self.toLowerCase()) handles.push(handle);
    }
  }
  return handles;
}

// The variants the Games tab's select offers: every one the player has a
// finished game in (any pace, rated or casual), in rail order, then casual
// activity. Not only rated pools: a casual-only player still filters.
function profileGamesVariantsPlayed(profile: UserProfile): ProfileGamesVariant[] {
  const played = new Set<string>(
    profile.ratings.filter((rating) => rating.totalGamesPlayed > 0).map((rating) => rating.variant),
  );
  const variants: ProfileGamesVariant[] = PROFILE_VARIANT_ORDER.filter((variant) =>
    played.has(variant),
  );
  for (const entry of profile.activity ?? []) {
    if (entry.totalGamesPlayed > 0 && isProfileGamesVariant(entry.variant)) {
      variants.push(entry.variant);
    }
  }
  return variants;
}

// A filter day (YYYY-MM-DD) in the locale's medium date ("Dec 9, 2026"). Read
// at UTC midnight so the day printed is the day picked, in any zone.
function profileGamesDayLabel(day: string, locale: Locale): string {
  return new Intl.DateTimeFormat(LOCALE_META[locale].dateLocale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00.000Z`));
}

/** The chip's words: "Jieqi · Wins · vs bob · Dec 1, 2026 to Dec 9, 2026", in the locale. */
function profileGamesFilterLabel(filter: ProfileGamesFilter, locale: Locale): string {
  const parts: string[] = [];
  if (filter.variant) parts.push(profileVariantLabel(filter.variant, locale));
  if (filter.result === 'win') parts.push(t('profile.filterWins', {}, locale));
  if (filter.result === 'loss') parts.push(t('profile.filterLosses', {}, locale));
  if (filter.result === 'draw') parts.push(t('profile.filterDraws', {}, locale));
  if (filter.vs) parts.push(t('profile.filterVs', { handle: filter.vs }, locale));
  const from = filter.from ? profileGamesDayLabel(filter.from, locale) : null;
  const to = filter.to ? profileGamesDayLabel(filter.to, locale) : null;
  if (from && to) {
    parts.push(
      filter.from === filter.to ? from : t('profile.filterDateRange', { from, to }, locale),
    );
  } else if (from) {
    parts.push(t('profile.filterDateFrom', { date: from }, locale));
  } else if (to) {
    parts.push(t('profile.filterDateTo', { date: to }, locale));
  }
  return parts.join(' · ');
}

function setProfileGamesSubtabCount(button: HTMLButtonElement, count: number): void {
  const existing = button.querySelector<HTMLElement>('.profile-games-subtab-count');
  if (existing) {
    existing.textContent = String(count);
    return;
  }
  const badge = document.createElement('span');
  badge.className = 'profile-games-subtab-count';
  badge.textContent = String(count);
  button.prepend(badge, document.createTextNode(' '));
}

function buildSavedGamesPanel(locale: Locale): {
  panel: HTMLElement;
  load(onTotal: (total: number) => void): Promise<void>;
} {
  const panel = document.createElement('section');
  panel.className = 'profile-games profile-saved-games';
  const status = document.createElement('p');
  status.className = 'landing-games-empty';
  status.textContent = t('profile.loading', {}, locale);
  panel.append(status);

  let loaded = false;
  const load = async (onTotal: (total: number) => void): Promise<void> => {
    if (loaded) return;
    loaded = true;
    let firstPage: { games: FeaturedGame[]; total: number };
    try {
      firstPage = await fetchFavoriteGamesPage(0, FAVORITE_GAMES_PAGE);
    } catch {
      loaded = false;
      status.textContent = t('profile.loadFailedBody', {}, locale);
      return;
    }
    onTotal(firstPage.total);
    if (firstPage.games.length === 0) {
      status.textContent = t('profile.noSavedGames', {}, locale);
      return;
    }

    const list = document.createElement('ol');
    list.className = 'profile-game-list';
    const appendGames = (games: FeaturedGame[]): void => {
      for (const game of games) list.append(buildProfileGameRow(game, { locale, neutral: true }));
    };
    appendGames(firstPage.games);
    panel.replaceChildren(list);

    let rendered = firstPage.games.length;
    if (rendered >= firstPage.total) return;
    const moreWrap = document.createElement('div');
    moreWrap.className = 'profile-games-more';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'profile-games-more-btn';
    button.textContent = t('profile.loadMore', {}, locale);
    button.addEventListener('click', async () => {
      button.disabled = true;
      button.textContent = t('profile.loadingMore', {}, locale);
      try {
        const page = await fetchFavoriteGamesPage(rendered, FAVORITE_GAMES_PAGE);
        appendGames(page.games);
        rendered += page.games.length;
        onTotal(page.total);
        if (rendered >= page.total || page.games.length === 0) {
          moreWrap.remove();
        } else {
          button.disabled = false;
          button.textContent = t('profile.loadMore', {}, locale);
        }
      } catch {
        button.disabled = false;
        button.textContent = t('profile.loadMore', {}, locale);
      }
    });
    moreWrap.append(button);
    panel.append(moreWrap);
  };
  return { panel, load };
}

async function fetchFavoriteGamesPage(
  offset: number,
  limit: number,
): Promise<{ games: FeaturedGame[]; total: number }> {
  const response = await fetch(`/api/games/favorites?offset=${offset}&limit=${limit}`);
  if (!response.ok) throw new Error(`failed to load saved games: ${response.status}`);
  return (await response.json()) as { games: FeaturedGame[]; total: number };
}

function buildProfileGamesSubtab(
  label: string,
  controls: string,
  selected: boolean,
  count?: number,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'profile-games-subtab';
  button.setAttribute('role', 'tab');
  button.setAttribute('aria-controls', controls);
  button.setAttribute('aria-selected', String(selected));
  if (count != null) {
    const badge = document.createElement('span');
    badge.className = 'profile-games-subtab-count';
    badge.textContent = String(count);
    button.append(badge, document.createTextNode(' '));
  }
  const text = document.createElement('span');
  text.className = 'profile-games-subtab-label';
  text.textContent = label;
  button.append(text);
  return button;
}

// Local calendar day used to group activity rows under one header.
function dayKey(value: string | undefined): string {
  if (!value) return 'unknown';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'unknown';
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function dayLabel(value: string | undefined, locale: Locale = currentLocale()): string {
  if (!value) return t('profile.earlier', {}, locale);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return t('profile.earlier', {}, locale);
  return new Intl.DateTimeFormat(LOCALE_META[locale].dateLocale, { dateStyle: 'medium' }).format(
    date,
  );
}

// Day-grouped game rows appended into `list`. The day cursor lives with the
// closure so an appended "Load more" page that continues the same day does not
// repeat its header.
function profileGameAppender(list: HTMLElement, locale: Locale): (games: FeaturedGame[]) => void {
  let lastDay = '';
  return (games: FeaturedGame[]) => {
    for (const game of games) {
      const day = dayKey(game.endedAt);
      if (day !== lastDay) {
        lastDay = day;
        const header = document.createElement('li');
        header.className = 'profile-activity-day';
        header.textContent = dayLabel(game.endedAt, locale);
        list.append(header);
      }
      list.append(
        buildProfileGameRow(game, { timeOnly: true, locale, boards: profileBoardsView() }),
      );
    }
  };
}

// The games list with each game's final position (#509), on trial behind
// `?boards=1` until it is judged against the plain list.
function profileBoardsView(): boolean {
  return new URLSearchParams(window.location.search).get('boards') === '1';
}

// A "Load more" control for a games list, wired to one page fetch. Shared so the
// filtered and unfiltered panels continue before the last row. A short page
// exhausts the list, independently of totals that change as games finish.
function profileGamesMore(
  handle: string,
  locale: Locale,
  filter: ProfileGamesFilter,
  lastGame: FeaturedGame,
  appendGames: (games: FeaturedGame[]) => void,
): HTMLElement {
  let before = JSON.stringify([lastGame.endedAt, lastGame.roomId]);
  const moreWrap = document.createElement('div');
  moreWrap.className = 'profile-games-more';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'profile-games-more-btn';
  button.textContent = t('profile.loadMore', {}, locale);
  button.addEventListener('click', async () => {
    button.disabled = true;
    button.textContent = t('profile.loadingMore', {}, locale);
    const page = await fetchUserGamesPage(handle, before, PROFILE_GAMES_PAGE, filter).catch(
      (err) => {
        console.warn(err);
        return null;
      },
    );
    if (!page) {
      button.disabled = false;
      button.textContent = t('profile.loadMore', {}, locale);
      return;
    }
    appendGames(page.games);
    const last = page.games[page.games.length - 1];
    if (last) before = JSON.stringify([last.endedAt, last.roomId]);
    if (page.games.length < PROFILE_GAMES_PAGE) {
      moreWrap.remove();
    } else {
      button.disabled = false;
      button.textContent = t('profile.loadMore', {}, locale);
    }
  });
  moreWrap.append(button);
  return moreWrap;
}

// The Games panel under a filter. Renders immediately with a placeholder so
// the click feels instant, then fills in from the server-filtered first page.
function buildFilteredProfileGames(
  profile: UserProfile,
  locale: Locale,
  filter: ProfileGamesFilter,
  // Reports the FILTERED total once it lands, so counts rendered outside this
  // panel (the All-games sub-tab) follow the list instead of sitting on the
  // lifetime figure above a shorter list.
  onTotal?: (total: number) => void,
  onGames?: (games: FeaturedGame[]) => void,
): HTMLElement {
  const section = document.createElement('section');
  section.className = 'profile-games';

  const body = document.createElement('div');
  const loading = document.createElement('p');
  loading.className = 'landing-games-empty';
  loading.textContent = t('profile.loadingMore', {}, locale);
  body.append(loading);
  section.append(body);

  void (async () => {
    const page = await fetchUserGamesPage(
      profile.user.handle,
      null,
      PROFILE_GAMES_PAGE,
      filter,
    ).catch((err) => {
      console.warn(err);
      return null;
    });
    body.replaceChildren();
    onTotal?.(page?.total ?? 0);
    if (!page || page.games.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'landing-games-empty';
      // Names the variant: a bare "no games" under a variant selector reads as
      // "this player has never played", which is a different claim.
      empty.textContent =
        filter.variant && !filter.result && !filter.vs
          ? t(
              'profile.noVariantGames',
              { variant: profileVariantLabel(filter.variant, locale) },
              locale,
            )
          : t('profile.noFilteredGames', {}, locale);
      body.append(empty);
      return;
    }
    const list = document.createElement('ol');
    list.className = 'profile-game-list profile-activity';
    const appendRows = profileGameAppender(list, locale);
    const appendGames = (games: FeaturedGame[]) => {
      appendRows(games);
      onGames?.(games);
    };
    appendGames(page.games);
    body.append(list);
    if (page.games.length === PROFILE_GAMES_PAGE) {
      body.append(
        profileGamesMore(
          profile.user.handle,
          locale,
          filter,
          page.games[page.games.length - 1],
          appendGames,
        ),
      );
    }
  })();

  return section;
}

// The Games panel, optionally filtered by pool, result and opponent.
//
// No filter renders the profile's own first page with no fetch (the common
// case, and what the initial mount does). A filter renders a placeholder and
// then swaps in the server-filtered first page: the list is paginated, so the
// filter has to be a query, not a client-side narrowing of a page that may not
// contain the matching games at all.
function buildProfileGamesList(
  profile: UserProfile,
  locale: Locale = currentLocale(),
  filter: ProfileGamesFilter = NO_PROFILE_GAMES_FILTER,
  onTotal?: (total: number) => void,
  onGames?: (games: FeaturedGame[]) => void,
): HTMLElement {
  if (hasProfileGamesFilter(filter)) {
    return buildFilteredProfileGames(profile, locale, filter, onTotal, onGames);
  }
  const section = document.createElement('section');
  section.className = 'profile-games';
  // No heading: the Games tab (with its count) is this panel's label.

  if (profile.gamesTotal === 0) {
    const empty = document.createElement('p');
    empty.className = 'landing-games-empty';
    empty.textContent = t('profile.noAccountGames', {}, locale);
    section.append(empty);
    return section;
  }

  const list = document.createElement('ol');
  list.className = 'profile-game-list profile-activity';
  const appendGames = profileGameAppender(list, locale);
  appendGames(profile.games);
  section.append(list);

  if (profile.games.length < PROFILE_GAMES_PAGE) return section;
  section.append(
    profileGamesMore(
      profile.user.handle,
      locale,
      NO_PROFILE_GAMES_FILTER,
      profile.games[profile.games.length - 1],
      appendGames,
    ),
  );
  return section;
}

// The Games tab's filters, the chip naming what the list is scoped to, and the
// list itself. `setVariant` is the rail's way in; `onVariantChange` tells the
// rail when the filter here picked another variant.
function buildProfileGames(
  profile: UserProfile,
  locale: Locale,
  initialFilter: ProfileGamesFilter,
  onVariantChange: (variant: ProfileGamesVariant | null) => void,
): { el: HTMLElement; setVariant(variant: ProfileGamesVariant | null): void } {
  let filter = initialFilter;
  const controls = el('div', 'profile-games-controls');
  let list = buildProfileGamesList(profile, locale, filter);
  const panel = el('section', 'profile-games-panel', controls, list);

  // A visible, clearable chip. Without it the list would silently be a subset --
  // the same "is this filtered or broken?" ambiguity this change is fixing.
  const filterLabel = el('span', 'profile-games-filter-label');
  const clearButton = el(
    'button',
    'profile-games-filter-clear',
    t('profile.showAllGames', {}, locale),
  );
  clearButton.type = 'button';
  const filterBar = el('div', 'profile-games-filter', filterLabel, clearButton);

  const apply = (next: ProfileGamesFilter) => {
    filter = next;
    const nextList = buildProfileGamesList(profile, locale, filter, undefined, (games) =>
      toolbar.suggestOpponents(opponentHandles(games, profile.user.handle)),
    );
    list.replaceWith(nextList);
    list = nextList;
    toolbar.sync(filter);
    syncChip();
    window.history.replaceState(
      window.history.state,
      '',
      profileUrlWithFilter(window.location.href, filter),
    );
  };
  const pick = (next: ProfileGamesFilter) => {
    apply(next);
    onVariantChange(next.variant);
  };
  const toolbar = buildProfileGamesToolbar({
    handle: profile.user.handle,
    filter,
    locale,
    variants: profileGamesVariantsPlayed(profile),
    variantLabel: (variant) => profileVariantLabel(variant, locale),
    onChange: pick,
  });
  const syncChip = () => {
    filterBar.hidden = !hasProfileGamesFilter(filter);
    filterLabel.textContent = profileGamesFilterLabel(filter, locale);
  };
  controls.append(toolbar.el, filterBar);
  toolbar.suggestOpponents(opponentHandles(profile.games, profile.user.handle));
  syncChip();
  clearButton.addEventListener('click', () => pick(NO_PROFILE_GAMES_FILTER));

  return {
    el: panel,
    setVariant: (variant) => {
      if (variant !== filter.variant) apply({ ...filter, variant });
    },
  };
}

async function fetchUserGamesPage(
  handle: string,
  before: string | null,
  limit: number,
  filter: ProfileGamesFilter = NO_PROFILE_GAMES_FILTER,
): Promise<{ games: FeaturedGame[]; total: number } | null> {
  // `total` labels the first filtered page; pagination uses only its last row.
  const filterQuery = profileGamesApiParams(filter).toString();
  const query = `${filterQuery ? `&${filterQuery}` : ''}${profileBoardsView() ? '&boards=1' : ''}`;
  const cursor = before ? `&before=${encodeURIComponent(before)}` : '';
  const resp = await fetch(
    `/api/users/${encodeURIComponent(handle)}/games?limit=${limit}${cursor}${query}`,
  );
  if (!resp.ok) throw new Error(`failed to load games: ${resp.status}`);
  return (await resp.json()) as { games: FeaturedGame[]; total: number };
}
