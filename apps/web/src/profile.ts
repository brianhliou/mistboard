// Profile + leaderboard pages — extracted from landing.ts.

import {
  canonicalVariantOrderIndex,
  FORTRESS_XIANGQI_SPEC_ID,
  type GameSpecId,
  hasOwnKey,
  isCorrespondenceRatedSpec,
  JUNGLE_SPEC_ID,
  type RatingVariant,
} from '@mistboard/game';
import './account-profile.css';
import { browserTimeZone } from './browser-time-zone.js';
import { openChallengeDialog } from './challenge-dialog.js';
import {
  buildChampionCrowns,
  buildProfileChampionships,
  type Championship,
  RATING_VARIANT_LABEL_KEY,
} from './champion-crowns.js';
import { buildCommunityLayout } from './community-rail.js';
import { correspondenceEnabled } from './feature-flags.js';
import { buildFlairIconIfSet } from './flair.js';
import type { FeaturedGame } from './game-display.js';
import { type I18nKey, t } from './i18n/catalog.js';
import { currentLocale, LOCALE_META, type Locale, localizedHref } from './i18n/locale.js';
import {
  buildOnlineLine,
  type OnlinePlayersResult,
  renderOnlineLine,
} from './leaderboard-online-line.js';
import {
  buildTitleBadge,
  isPlayerTitle,
  prependTitleBadge,
  titleFullName,
} from './player-titles.js';
import {
  buildProfileAchievementsSummary,
  type ProfileAchievement,
} from './profile-achievements.js';
import {
  fetchProfileFollows,
  type ProfileFollowDay,
  type ProfileFollowEntry,
  profileFollowDays,
} from './profile-follows.js';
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
  createProfilePuzzleHistory,
  createPublicProfilePuzzleHistory,
  PROFILE_PUZZLE_HISTORY_VARIANT,
  type ProfilePuzzleDay,
  type ProfilePuzzleHistory,
  profilePuzzleDays,
  profilePuzzleRatingPoints,
} from './profile-puzzles.js';
import {
  buildProfileDashboard,
  buildProfileGameRow,
  buildProfileOverviewShell,
  buildProfileTabsShell,
  profileGameSpecLabel,
  profileResultTone,
} from './profile-ui.js';
import { isCorrespondenceRatedModeEnabled, onRatedModeChange } from './rated-flag.js';
import { buildLoadingState, buildNav, buildNotice } from './site-shell.js';
import { buildUiIcon, type UiIconName } from './ui-icon.js';
import { renderVariantMarker } from './variant-markers.js';
import type { VariantMiniId } from './variant-mini-boards.js';
import {
  isProfileActivityVariantId,
  leaderboardVariants,
  PROFILE_ACTIVITY_VARIANT_DEFS,
  type ProfileActivityVariantId,
  profileActivityVariants,
  profileRatingVariants,
  variantMiniIdForRating,
} from './variants.js';

type ProfileRatingVariant = RatingVariant;
// 'correspondence' is its own pool per variant (rated correspondence, 2026-10-02),
// listed after the live paces; it never shares a ladder with them.
type ProfileRatingTimeClass = 'bullet' | 'blitz' | 'rapid' | 'classical' | 'correspondence';
// The pace a rating surface opens on when the URL/user has not picked one.
// Mirrors the server's PUBLIC_RATING_TIME_CLASS.
const DEFAULT_LEADERBOARD_TIME_CLASS: ProfileRatingTimeClass = 'blitz';
type ProfileBucketRating = {
  variant: ProfileRatingVariant;
  timeClass: ProfileRatingTimeClass;
  eloRating: number | null;
  ratedGamesPlayed: number;
  totalGamesPlayed: number;
  provisional: boolean;
};

type ProfileVariantActivity = {
  variant: ProfileActivityVariantId;
  totalGamesPlayed: number;
  wins: number;
  draws: number;
  losses: number;
};

type ProfileRatingHistoryPoint = {
  endedAt: string;
  ratingBefore: number;
  ratingAfter: number;
  // Daily snapshots mark boundaries so missing puzzle ratings stay gaps.
  startsSegment?: boolean;
};

type ProfileRatingHistory = {
  variant: ProfileRatingVariant;
  timeClass: ProfileRatingTimeClass;
  points: ProfileRatingHistoryPoint[];
};

type ProfilePuzzleRating = {
  variant: string;
  rating: number;
  provisional: boolean;
  solved: number;
  attempts: number;
};

type ProfileRelation = { following: boolean; blocked: boolean };

type UserProfile = {
  isViewer?: boolean;
  // The signed-in viewer's edge toward this profile; null/absent for anonymous
  // viewers and on your own profile (no buttons in either case).
  relation?: ProfileRelation | null;
  user: {
    handle: string;
    displayName: string;
    bio?: string;
    location?: string;
    profileLinks?: string[];
    profileVisibility: 'private' | 'unlisted' | 'public';
    accountRole: 'player' | 'admin';
    isFounder?: boolean;
    // Verified title key ('xgm', 'gm', ...). Absent/null = untitled. Granted
    // only through the /verify-title pipeline (see routes/titles.ts); unknown
    // values render no badge (fail-closed in player-titles.ts).
    title?: string | null;
    flair?: string | null;
    // Set while a donation is active; drives the cosmetic Patron badge. Absent
    // /null = not a patron. Server-derived (see routes/patron.ts).
    patronSince?: string | null;
    champions?: readonly Championship[];
    createdAt: string;
  };
  ratings: ProfileBucketRating[];
  activity?: ProfileVariantActivity[];
  // Per-variant puzzle ratings; absent/empty when the user has solved no puzzles.
  puzzleRatings?: ProfilePuzzleRating[];
  // Consecutive days with a completed game, on the viewer's calendar; absent
  // from older payloads.
  // Consecutive days with a puzzle solved, on the viewer's calendar; absent
  // from older payloads.
  puzzleStreak?: { current: number; best: number };
  // Puzzle Storm and Puzzle Streak bests with their answered-run counts;
  // absent from older payloads.
  puzzleModes?: ProfilePuzzleModes;
  // Earned achievements, oldest first; absent from older payloads.
  achievements?: ProfileAchievement[];
  games: FeaturedGame[];
  gamesTotal: number;
};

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

export async function mountProfile(root: HTMLElement, handle: string): Promise<void> {
  const locale = currentLocale();
  root.replaceChildren();
  root.classList.add('landing-page', 'profile-route');
  root.append(buildNav(locale), buildLoadingState(t('profile.loading', {}, locale)));

  const shell = document.createElement('main');
  shell.className = 'profile-shell';
  root.replaceChildren(buildNav(locale), shell);

  let profile: UserProfile;
  try {
    profile = await fetchUserProfile(handle);
  } catch (err) {
    console.warn(err);
    if (!(err instanceof ProfileNotFound)) {
      document.title = `${t('profile.loadFailedTitle', {}, locale)} · Mistboard`;
      shell.append(
        buildNotice(
          t('profile.loadFailedTitle', {}, locale),
          t('profile.loadFailedBody', {}, locale),
        ),
      );
      return;
    }
    document.title = `${t('profile.notFoundTitle', {}, locale)} · Mistboard`;
    shell.append(
      buildNotice(t('profile.notFoundTitle', {}, locale), t('profile.notFoundBody', {}, locale)),
    );
    return;
  }

  // The Games filters live in the URL (?variant=&result=&vs=), so a filtered
  // list survives a reload and can be linked. A variant in the URL also selects
  // that row of the rating rail, the control that sets it.
  const initialFilter = profileGamesFilterFromSearch(window.location.search, isProfileGamesVariant);
  const activity = (profile.activity ?? []).filter((entry) =>
    profileActivityVariants.some((v) => v.id === entry.variant),
  );
  const selectedVariant =
    initialFilter.variant ?? defaultSelectedProfileVariant(profile.ratings, activity);
  const selectedTimeClass =
    (isProfileRatingVariant(selectedVariant)
      ? preferredBucketForVariant(profile.ratings, selectedVariant)?.timeClass
      : undefined) ?? DEFAULT_LEADERBOARD_TIME_CLASS;
  const selectedSpotlight = (variant: ProfileGamesVariant, timeClass: ProfileRatingTimeClass) => {
    if (isProfileActivityVariantId(variant)) {
      return buildProfileActivitySpotlight(
        variant,
        activity.find((entry) => entry.variant === variant),
        locale,
      );
    }
    const next = buildProfileRatingSpotlight(profile.ratings, variant, locale, timeClass);
    void hydrateProfileRatingSpotlight(next, profile.user.handle, variant, locale, timeClass);
    return next;
  };
  let spotlight = selectedSpotlight(selectedVariant, selectedTimeClass);

  // The overview merges the identity banner and the rating graph into one card
  // (lichess parity): identity + actions across the top, the graph on the left
  // two-thirds, and the stat readouts on the right third.
  const overview = buildProfileOverview(profile, spotlight, locale);
  void hydrateProfilePresence(overview, profile.user.handle, locale);

  // Private attempts feed only the owner's Activity rows; visitors never
  // request them. The chart below uses a separate public rating read.
  // Follow edges are private too (#1318): only the owner's view reads them.
  const puzzleHistory = profile.isViewer ? createProfilePuzzleHistory() : null;
  const follows = profile.isViewer ? fetchProfileFollows() : null;
  const showVariant = (variant: ProfileGamesVariant, timeClass: ProfileRatingTimeClass) => {
    const next = selectedSpotlight(variant, timeClass);
    spotlight.replaceWith(next);
    spotlight = next;
    syncSelectedRating(ratings, variant);
  };
  const tabs = buildProfileTabs(
    profile,
    locale,
    initialFilter,
    puzzleHistory,
    follows,
    // The Games tab's variant select moves the rail and spotlight with it,
    // as a rail click moves the list.
    (variant) =>
      showVariant(
        variant,
        (isProfileRatingVariant(variant)
          ? preferredBucketForVariant(profile.ratings, variant)?.timeClass
          : undefined) ?? DEFAULT_LEADERBOARD_TIME_CLASS,
      ),
  );
  void puzzleHistory?.load().catch(() => {});
  const ratings = buildProfileRatings(profile.ratings, locale, {
    activity,
    selectedVariant,
    onSelect: (variant, timeClass) => {
      showVariant(variant, timeClass);
      // Picking a variant scopes the games list to it as well; the spotlight
      // alone used to move while the list kept showing every variant.
      tabs.setGamesVariant(variant);
    },
  });
  const publicPuzzleHistory = createPublicProfilePuzzleHistory(handle);
  const selectPuzzle = (entry: ProfilePuzzleRating) => {
    const next = buildProfilePuzzleSpotlight(entry, locale);
    spotlight.replaceWith(next);
    spotlight = next;
    syncSelectedRating(ratings, null, entry.variant);
    void hydrateProfilePuzzleSpotlight(next, entry.variant, publicPuzzleHistory, locale);
  };
  appendProfilePuzzleRatings(
    ratings,
    profile.puzzleRatings ?? [],
    profile.puzzleStreak ?? null,
    locale,
    selectPuzzle,
    profile.puzzleModes ?? null,
  );
  // With no rated game there is no game rating to graph, so every visitor
  // opens on the player's puzzle rating. A variant in the URL still wins.
  const openingPuzzle = initialFilter.variant
    ? null
    : openingPuzzleSpotlight(profile.ratings, profile.puzzleRatings ?? []);
  if (openingPuzzle) selectPuzzle(openingPuzzle);

  const dashboard = buildProfileDashboard(ratings, overview, tabs.el);
  shell.append(dashboard);
}

// The leaderboard's columns, in order. Each speed is its own Glicko pool. Same
// keys as the live room's time-class line (live-render.ts).
const LEADERBOARD_TIME_CLASSES: readonly { id: ProfileRatingTimeClass; label: I18nKey }[] = [
  { id: 'bullet', label: 'live.timeClassBullet' },
  { id: 'blitz', label: 'live.timeClassBlitz' },
  { id: 'rapid', label: 'live.timeClassRapid' },
  { id: 'classical', label: 'live.timeClassClassical' },
  { id: 'correspondence', label: 'setup.correspondence' },
];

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
// swapped in place when the viewer picks a different variant in the rail.
export function buildProfileOverview(
  profile: UserProfile,
  spotlight: HTMLElement,
  locale: Locale = currentLocale(),
): HTMLElement {
  const actions = buildProfileActions(profile, locale);
  return buildProfileOverviewShell({
    identity: buildProfileIdentity(profile, locale),
    actions,
    primary: spotlight,
    side: buildProfileSideInfo(profile, locale),
  });
}

// Identity block for the overview top strip: the handle heading (presence dot +
// gold title abbreviation + @handle) over a dot-separated meta line (join date,
// full title, role/patron badges).
export function buildProfileIdentity(
  profile: UserProfile,
  locale: Locale = currentLocale(),
): HTMLElement {
  const identity = document.createElement('div');
  identity.className = 'profile-identity';

  // Presence dot ahead of the handle (lichess online line-icon). Rendered
  // offline-first with a fixed footprint; hydrateProfilePresence fills it once
  // the online-players fetch lands, so nothing shifts.
  const presence = document.createElement('span');
  presence.className = 'profile-presence';
  presence.setAttribute('aria-hidden', 'true');

  const heading = document.createElement('h1');
  heading.className = 'profile-identity-handle';
  heading.append(presence);
  const titleBadge = buildTitleBadge(profile.user.title, locale);
  if (titleBadge) heading.append(titleBadge);
  heading.append(document.createTextNode(`@${profile.user.handle}`));
  // Flair trails the handle (title badges lead it): an earned title qualifies
  // the name, a self-chosen flair decorates it, and the order keeps the two
  // from reading as the same kind of claim.
  const flair = buildFlairIconIfSet(profile.user.flair, { locale });
  if (flair) heading.append(flair);
  identity.append(heading);
  const championships = buildProfileChampionships(profile.user.champions, locale);
  if (championships) identity.append(championships);

  // Badge line: verified title, admin, and patron badges (the join date now
  // lives in the side column, lichess-style).
  const metaParts: HTMLElement[] = [];
  if (isPlayerTitle(profile.user.title)) {
    const titleFull = document.createElement('span');
    titleFull.className = 'profile-role-badge profile-title-full';
    titleFull.textContent = titleFullName(profile.user.title, locale);
    metaParts.push(titleFull);
  }
  const roleBadge = buildRoleBadge(profile.user.accountRole, locale);
  if (roleBadge) metaParts.push(roleBadge);
  if (profile.user.isFounder) {
    const founder = document.createElement('span');
    founder.className = 'profile-role-badge profile-role-founder';
    founder.textContent = t('profile.founder', {}, locale);
    metaParts.push(founder);
  }
  const patronBadge = buildPatronBadge(profile.user.patronSince, locale);
  if (patronBadge) metaParts.push(patronBadge);

  if (metaParts.length > 0) {
    // A row of pills: each pill is its own box, so no separator between them
    // (a ' · ' text node sat on the text baseline, not the pills' centre line).
    const meta = document.createElement('p');
    meta.className = 'profile-header-meta profile-header-badges';
    meta.append(...metaParts);
    identity.append(meta);
  }

  // Counts strip under the name (lichess user-infos row): compact activity
  // figures, not the descriptive text (which sits in the side column).
  identity.append(buildProfileCounts(profile, locale));

  // Achievements: a link to their page, plus badge-tier ones when held
  // (profile-achievements.ts). Nothing when the account holds none.
  const achievements = buildProfileAchievementsSummary(
    profile.user.handle,
    profile.achievements,
    locale,
  );
  if (achievements) identity.append(achievements);

  return identity;
}

// The top-strip action row: Follow/Challenge/Message for someone else's profile,
// Edit profile (+ coach) on your own, nothing for an anonymous viewer.
function buildProfileActions(
  profile: UserProfile,
  locale: Locale = currentLocale(),
): HTMLElement | null {
  if (profile.relation) {
    return buildRelationActions(
      profile.user.handle,
      profile.relation,
      locale,
      profile.user.displayName,
    );
  }
  if (profile.isViewer) return buildOwnerActions(locale, profile.user.title);
  return null;
}

// Your own profile offers its editor; someone else's profile offers the social
// actions assembled above. Title verification lives in settings: most players
// hold no title, so it does not earn a button here.
function buildOwnerActions(locale: Locale = currentLocale(), title?: unknown): HTMLElement {
  const row = document.createElement('div');
  row.className = 'profile-relation-actions profile-owner-actions';
  const edit = document.createElement('a');
  edit.className = 'landing-setup-back';
  edit.href = localizedHref('/account/settings', locale);
  edit.textContent = t('profile.editProfile', {}, locale);
  row.append(edit);
  // A held title unlocks the coach directory: offer the editor entry point.
  if (isPlayerTitle(title)) {
    const coach = document.createElement('a');
    coach.className = 'landing-setup-back';
    coach.href = '/coach/edit';
    coach.textContent = t('profile.coachProfile', {}, locale);
    row.append(coach);
  }
  return row;
}

// Fills the header presence dot from the same /api/players/online set the
// leaderboard uses. Fail-soft: on any fetch/shape problem the dot stays in its
// neutral offline state (we never claim "offline" from a soft signal).
async function hydrateProfilePresence(
  header: HTMLElement,
  handle: string,
  locale: Locale,
): Promise<void> {
  const dot = header.querySelector<HTMLElement>('.profile-presence');
  if (!dot) return;
  const result = await fetchOnlinePlayers();
  const players = Array.isArray(result?.players) ? result.players : [];
  const me = players.find((player) => player.handle.toLowerCase() === handle.toLowerCase());
  if (!me) return;
  dot.classList.add('profile-presence-online');
  const label = me.playing ? t('profile.playingNow', {}, locale) : t('profile.online', {}, locale);
  dot.removeAttribute('aria-hidden');
  dot.setAttribute('role', 'img');
  dot.setAttribute('aria-label', label);
  dot.title = label;
}

// Follow/block controls for a signed-in viewer on someone else's profile.
// Mutations return the fresh relation, so the row re-renders from the server's
// answer rather than an optimistic local flip.
function buildRelationActions(
  handle: string,
  relation: ProfileRelation,
  locale: Locale = currentLocale(),
  displayName?: string,
): HTMLElement {
  const row = document.createElement('div');
  row.className = 'profile-relation-actions';
  // Kept on the row so a re-render after Follow/Block still names the player.
  if (displayName) row.dataset.displayName = displayName;
  renderRelationActions(row, handle, relation, locale);
  return row;
}

function renderRelationActions(
  row: HTMLElement,
  handle: string,
  relation: ProfileRelation,
  locale: Locale,
): void {
  row.replaceChildren();

  // A blocked profile only offers Unblock; hiding Follow and Message avoids
  // the confusing follow-your-own-block overwrite.
  if (!relation.blocked) {
    const message = document.createElement('a');
    message.className = 'landing-setup-start';
    message.href = `/inbox/${encodeURIComponent(handle)}`;
    message.textContent = t('profile.message', {}, locale);
    row.append(message);

    // Directed correspondence challenge (async-loop): the one way to challenge a
    // particular player since the /correspondence form dropped "A player"
    // (2026-10-04). Gated on the correspondence flag so it only appears where
    // the challenge system is live. The row exists only for a signed-in viewer
    // on someone else's profile (relation is null otherwise), and a private
    // profile is a 404 to everyone but its owner.
    if (correspondenceEnabled()) {
      const challenge = document.createElement('button');
      challenge.type = 'button';
      challenge.className = 'landing-setup-start';
      challenge.textContent = t('challenge.button', {}, locale);
      challenge.dataset.action = 'challenge';
      challenge.addEventListener('click', () =>
        openChallengeDialog({ displayName: row.dataset.displayName, handle, locale }),
      );
      row.append(challenge);
    }

    const follow = document.createElement('button');
    follow.type = 'button';
    follow.className = relation.following ? 'landing-setup-back' : 'landing-setup-start';
    follow.textContent = relation.following
      ? t('profile.unfollow', {}, locale)
      : t('profile.follow', {}, locale);
    follow.addEventListener('click', () =>
      mutateRelation(row, handle, 'follow', relation.following ? 'DELETE' : 'POST', locale, follow),
    );
    row.append(follow);
  }

  const block = document.createElement('button');
  block.type = 'button';
  block.className = 'landing-setup-back profile-relation-block';
  block.textContent = relation.blocked
    ? t('profile.unblock', {}, locale)
    : t('profile.block', {}, locale);
  block.addEventListener('click', () =>
    mutateRelation(row, handle, 'block', relation.blocked ? 'DELETE' : 'POST', locale, block),
  );
  row.append(block);
}

async function mutateRelation(
  row: HTMLElement,
  handle: string,
  kind: 'follow' | 'block',
  method: 'POST' | 'DELETE',
  locale: Locale,
  trigger: HTMLButtonElement,
): Promise<void> {
  trigger.disabled = true;
  try {
    const resp = await fetch(`/api/users/${encodeURIComponent(handle)}/${kind}`, { method });
    if (!resp.ok) throw new Error(`relation ${kind} failed: ${resp.status}`);
    const data = (await resp.json()) as { relation: ProfileRelation };
    renderRelationActions(row, handle, data.relation, locale);
  } catch (err) {
    console.warn(err);
    trigger.disabled = false;
  }
}

// Header counts strip (the lichess social-bar analog): neutral/positive figures
// only — no win/loss record (which just accumulates losses). Everything derives
// from data the profile already loads, so nothing here needs a server aggregate.
// The join date lives on the identity meta line, not here.
function buildProfileCounts(profile: UserProfile, locale: Locale = currentLocale()): HTMLElement {
  const strip = document.createElement('div');
  strip.className = 'profile-counts';

  const items: Array<{ value: string; label: string }> = [
    {
      value: String(profile.gamesTotal),
      label:
        profile.gamesTotal === 1
          ? t('profile.gameSingular', {}, locale)
          : t('profile.gamePlural', {}, locale),
    },
  ];

  const rated = profile.ratings.reduce((sum, bucket) => sum + bucket.ratedGamesPlayed, 0);
  if (rated > 0) {
    items.push({ value: String(rated), label: t('profile.ratedGames', {}, locale) });
  }

  const best = bestRating(profile.ratings);
  if (best != null) items.push({ value: String(best), label: t('profile.bestRating', {}, locale) });

  for (const { value, label } of items) {
    const item = document.createElement('div');
    item.className = 'profile-count';
    const valueEl = document.createElement('span');
    valueEl.className = 'profile-count-value';
    valueEl.textContent = value;
    const labelEl = document.createElement('span');
    labelEl.className = 'profile-count-label';
    labelEl.textContent = label;
    item.append(valueEl, labelEl);
    strip.append(item);
  }
  return strip;
}

// The descriptive "user profile text" column (lichess right third): display
// name (when it differs from the handle), the full join date, and the player's
// most-played variant. Kept to what the profile payload already carries.
function buildProfileSideInfo(profile: UserProfile, locale: Locale = currentLocale()): HTMLElement {
  const side = document.createElement('aside');
  side.className = 'profile-overview-side';

  const displayName = profile.user.displayName?.trim();
  if (displayName && displayName.toLowerCase() !== profile.user.handle.toLowerCase()) {
    const name = document.createElement('p');
    name.className = 'profile-side-name';
    name.textContent = displayName;
    side.append(name);
  }

  const bio = profile.user.bio?.trim();
  if (bio) {
    const el = document.createElement('p');
    el.className = 'profile-side-line profile-side-bio';
    el.textContent = bio;
    side.append(el);
  }

  const location = profile.user.location?.trim();
  if (location) {
    const el = document.createElement('p');
    el.className = 'profile-side-line';
    el.textContent = location;
    side.append(el);
  }

  const links = profile.user.profileLinks ?? [];
  if (links.length > 0) {
    const list = document.createElement('ul');
    list.className = 'profile-side-links';
    for (const href of links) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = href;
      link.rel = 'nofollow noopener noreferrer';
      link.target = '_blank';
      link.textContent = profileLinkLabel(href);
      item.append(link);
      list.append(item);
    }
    side.append(list);
  }

  const joined = formatJoinedFull(profile.user.createdAt, locale);
  if (joined) {
    const el = document.createElement('p');
    el.className = 'profile-side-line';
    el.textContent = `${t('profile.memberSince', {}, locale)} ${joined}`;
    side.append(el);
  }

  const top = topVariantStat(profile.ratings, locale);
  if (top) {
    const block = document.createElement('div');
    block.className = 'profile-side-stat';
    const label = document.createElement('span');
    label.className = 'profile-side-stat-label';
    label.textContent = t('profile.topVariant', {}, locale);
    const value = document.createElement('span');
    value.className = 'profile-side-stat-value';
    if (top.miniId)
      value.append(buildVariantThumb(top.miniId, 18, 'profile-side-thumb', top.label));
    value.append(document.createTextNode(top.label));
    block.append(label, value);
    side.append(block);
  }

  return side;
}

function profileLinkLabel(href: string): string {
  try {
    const url = new URL(href);
    return `${url.hostname}${url.pathname === '/' ? '' : url.pathname}`;
  } catch {
    return href;
  }
}

function defaultSelectedProfileVariant(
  ratings: ProfileBucketRating[],
  activity: ProfileVariantActivity[],
): ProfileGamesVariant {
  const best = ratings
    .filter((rating) => rating.eloRating != null && rating.ratedGamesPlayed > 0)
    .sort((a, b) => (b.eloRating ?? 0) - (a.eloRating ?? 0))[0];
  if (best) return best.variant;

  const active = [...ratings, ...activity]
    .filter((rating) => rating.totalGamesPlayed > 0)
    .sort((a, b) => b.totalGamesPlayed - a.totalGamesPlayed)[0];
  if (active) return active.variant;

  return PROFILE_VARIANT_ORDER[0] ?? 'fog';
}

// The puzzle rating a profile opens on: only when no game rating exists to show,
// and then the variant with the most solves among those the rail lists.
export function openingPuzzleSpotlight(
  ratings: ProfileBucketRating[],
  puzzleRatings: ProfilePuzzleRating[],
): ProfilePuzzleRating | null {
  if (ratings.some((rating) => rating.eloRating != null && rating.ratedGamesPlayed > 0)) {
    return null;
  }
  return (
    puzzleRatings
      .filter((entry) => !HIDDEN_PROFILE_PUZZLE_VARIANTS.has(entry.variant))
      .sort((a, b) => b.solved - a.solved)[0] ?? null
  );
}

// Range presets for the rating graph (lichess/playstrategy parity). ALL is the
// default so a sparse history still shows every point on first paint.
type ChartRange = '1M' | '3M' | '6M' | 'YTD' | '1Y' | 'ALL';
const CHART_RANGES: ChartRange[] = ['1M', '3M', '6M', 'YTD', '1Y', 'ALL'];

// Full (unfiltered) history for each live spotlight, so a range change re-filters
// without another fetch. Keyed on the section element; the WeakMap lets a swapped
// out spotlight (variant change) get collected.
const spotlightHistory = new WeakMap<HTMLElement, ProfileRatingHistoryPoint[]>();
let chartGradientSeq = 0;

function buildProfileRatingSpotlight(
  ratings: ProfileBucketRating[],
  variant: ProfileRatingVariant,
  locale: Locale = currentLocale(),
  timeClass: ProfileRatingTimeClass = DEFAULT_LEADERBOARD_TIME_CLASS,
): HTMLElement {
  // Fall back to the variant's preferred pace so a caller that only knows the
  // variant still lands on a ladder the player has actually played.
  const bucket =
    ratings.find((rating) => rating.variant === variant && rating.timeClass === timeClass) ??
    preferredBucketForVariant(ratings, variant);
  const shownTimeClass = bucket?.timeClass ?? timeClass;
  const headline = document.createElement('div');
  headline.className = 'profile-chart-headline';

  const name = document.createElement('span');
  name.className = 'profile-chart-variant';
  name.textContent = profileVariantLabel(variant, locale);
  if (bucket && bucket.ratedGamesPlayed > 0 && shownTimeClass !== DEFAULT_LEADERBOARD_TIME_CLASS) {
    const pace = document.createElement('span');
    pace.className = 'profile-chart-pace';
    pace.textContent = timeClassLabel(shownTimeClass);
    name.append(' ', pace);
  }

  const value = document.createElement('span');
  value.className = 'profile-chart-value';

  const detail = document.createElement('span');
  detail.className = 'profile-chart-detail';

  if (bucket?.eloRating != null && bucket.ratedGamesPlayed > 0) {
    value.textContent = String(bucket.eloRating);
    if (bucket.provisional) {
      const q = document.createElement('span');
      q.className = 'profile-rating-q';
      q.textContent = '?';
      value.append(q);
    }
    detail.textContent = t(
      bucket.ratedGamesPlayed === 1 ? 'profile.ratedGameOne' : 'profile.ratedGameMany',
      { count: bucket.ratedGamesPlayed },
      locale,
    );
  } else if (bucket && bucket.totalGamesPlayed > 0) {
    detail.textContent = `${bucket.totalGamesPlayed} ${t(
      bucket.totalGamesPlayed === 1 ? 'profile.gameSingular' : 'profile.gamePlural',
      {},
      locale,
    ).toLowerCase()}`;
  } else {
    detail.textContent = t('profile.noGamesYet', {}, locale);
  }
  headline.append(name, ...(value.textContent ? [value] : []), detail);
  return buildProfileChartSpotlight(headline, locale);
}

function activityGamesLabel(activity: ProfileVariantActivity | undefined, locale: Locale): string {
  const count = activity?.totalGamesPlayed ?? 0;
  return `${count} ${t(count === 1 ? 'profile.gameSingular' : 'profile.gamePlural', {}, locale).toLowerCase()}`;
}

function activityResultsLabel(
  activity: ProfileVariantActivity | undefined,
  locale: Locale,
): string {
  const results: [number, I18nKey, I18nKey][] = [
    [activity?.wins ?? 0, 'result.win', 'profile.filterWins'],
    [activity?.draws ?? 0, 'result.draw', 'profile.filterDraws'],
    [activity?.losses ?? 0, 'result.loss', 'profile.filterLosses'],
  ];
  return results
    .map(
      ([count, one, many]) => `${count} ${t(count === 1 ? one : many, {}, locale).toLowerCase()}`,
    )
    .join(' · ');
}

function buildProfileActivitySpotlight(
  variant: ProfileActivityVariantId,
  activity: ProfileVariantActivity | undefined,
  locale: Locale,
): HTMLElement {
  const section = document.createElement('section');
  section.className = 'profile-rating-spotlight';
  const headline = document.createElement('div');
  headline.className = 'profile-chart-headline';
  const name = document.createElement('span');
  name.className = 'profile-chart-variant';
  name.textContent = profileVariantLabel(variant, locale);
  const detail = document.createElement('span');
  detail.className = 'profile-chart-detail';
  detail.textContent = activityGamesLabel(activity, locale);
  headline.append(name, detail);
  const results = document.createElement('p');
  results.className = 'profile-chart-detail';
  results.textContent = activityResultsLabel(activity, locale);
  section.append(headline, results);
  return section;
}

function buildProfilePuzzleSpotlight(entry: ProfilePuzzleRating, locale: Locale): HTMLElement {
  const headline = document.createElement('div');
  headline.className = 'profile-chart-headline';
  const name = document.createElement('span');
  name.className = 'profile-chart-variant';
  name.textContent = `${puzzleVariantLabel(entry.variant)} · ${t('nav.puzzles', {}, locale)}`;
  const value = document.createElement('span');
  value.className = 'profile-chart-value';
  value.textContent = String(entry.rating);
  if (entry.provisional) {
    const q = document.createElement('span');
    q.className = 'profile-rating-q';
    q.textContent = '?';
    value.append(q);
  }
  const detail = document.createElement('span');
  detail.className = 'profile-chart-detail';
  detail.textContent = t(
    entry.attempts === 1 ? 'profile.puzzleAttemptOne' : 'profile.puzzleAttemptMany',
    { count: entry.attempts },
    locale,
  );
  headline.append(name, value, detail);
  return buildProfileChartSpotlight(headline, locale);
}

function buildProfileChartSpotlight(headline: HTMLElement, locale: Locale): HTMLElement {
  const section = document.createElement('section');
  section.className = 'profile-rating-spotlight';
  section.dataset.chartRange = 'ALL';
  section.dataset.chartStart = '0';
  const head = document.createElement('header');
  head.className = 'profile-chart-head';

  const ranges = document.createElement('div');
  ranges.className = 'profile-chart-ranges';
  ranges.setAttribute('role', 'group');
  ranges.setAttribute('aria-label', t('profile.ratingHistory', {}, locale));
  for (const range of CHART_RANGES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'profile-chart-range';
    button.dataset.range = range;
    button.textContent = t(`profile.chartRange${range}`, {}, locale);
    const active = range === 'ALL';
    button.classList.toggle('profile-chart-range-active', active);
    button.setAttribute('aria-pressed', String(active));
    button.addEventListener('click', () => {
      section.dataset.chartRange = range;
      renderSpotlightChart(section, locale, true);
    });
    ranges.append(button);
  }

  head.append(headline, ranges);

  // Continuous range slider under the chart (lichess navigator): the handle
  // sets the window's start as a fraction of the full history span; the preset
  // buttons snap it. Year labels bracket the span.
  const slider = document.createElement('div');
  slider.className = 'profile-chart-slider';
  const input = document.createElement('input');
  input.type = 'range';
  input.min = '0';
  input.max = '100';
  input.value = '0';
  input.step = '1';
  input.className = 'profile-chart-slider-input';
  input.setAttribute('aria-label', t('profile.ratingHistory', {}, locale));
  input.addEventListener('input', () => {
    section.dataset.chartStart = input.value;
    section.dataset.chartRange = '';
    renderSpotlightChart(section, locale, false);
  });
  const axis = document.createElement('div');
  axis.className = 'profile-chart-slider-axis';
  axis.setAttribute('aria-hidden', 'true');
  slider.append(input, axis);

  section.append(head, buildRatingChartFrame(locale), slider);
  return section;
}

async function hydrateProfileRatingSpotlight(
  section: HTMLElement,
  handle: string,
  variant: ProfileRatingVariant,
  locale: Locale,
  timeClass: ProfileRatingTimeClass = DEFAULT_LEADERBOARD_TIME_CLASS,
): Promise<void> {
  const chart = section.querySelector<HTMLElement>('.profile-rating-chart');
  if (!chart) return;
  try {
    const history = await fetchUserRatingHistory(handle, variant, timeClass);
    spotlightHistory.set(section, history?.points ?? []);
  } catch (err) {
    console.warn(err);
    spotlightHistory.set(section, []);
  }
  renderSpotlightChart(section, locale, true);
}

async function hydrateProfilePuzzleSpotlight(
  section: HTMLElement,
  variant: string,
  history: ReturnType<typeof createPublicProfilePuzzleHistory>,
  locale: Locale,
): Promise<void> {
  const status = document.createElement('div');
  status.className = 'profile-puzzle-history-status';
  status.setAttribute('role', 'status');
  section.append(status);
  async function load(): Promise<void> {
    section.setAttribute('aria-busy', 'true');
    status.textContent = t('profile.loading', {}, locale);
    try {
      const ratings = (await history()).filter((entry) => entry.variant === variant);
      const points = profilePuzzleRatingPoints(ratings).map((entry) => ({
        endedAt: entry.createdAt,
        ratingBefore: entry.ratingBefore,
        ratingAfter: entry.ratingAfter,
        startsSegment: entry.startsSegment,
      }));
      spotlightHistory.set(section, points);
      renderSpotlightChart(section, locale, true);
      status.textContent = '';
    } catch {
      status.textContent = t('profile.puzzleHistoryFailed', {}, locale);
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'profile-puzzle-history-retry';
      retry.textContent = t('profile.puzzleHistoryRetry', {}, locale);
      retry.addEventListener('click', () => void load());
      status.append(retry);
    } finally {
      section.setAttribute('aria-busy', 'false');
    }
  }
  await load();
}

// Render the chart from the section's stored history for its current window. The
// window start is a fraction of the full span; a preset click derives that
// fraction and snaps the slider, a slider drag sets it directly.
function renderSpotlightChart(section: HTMLElement, locale: Locale, fromPreset: boolean): void {
  const points = spotlightHistory.get(section) ?? [];
  const input = section.querySelector<HTMLInputElement>('.profile-chart-slider-input');

  let fraction: number;
  if (fromPreset) {
    const range = (section.dataset.chartRange as ChartRange) || 'ALL';
    fraction = fractionForRange(points, range);
    section.dataset.chartStart = String(fraction);
    if (input) input.value = String(fraction);
  } else {
    fraction = Number(section.dataset.chartStart ?? '0');
  }

  const chart = section.querySelector<HTMLElement>('.profile-rating-chart');
  if (chart) renderRatingChartFrame(chart, filterPointsByStartFraction(points, fraction), locale);

  // A preset stays highlighted only until the slider moves off it.
  const activeRange = section.dataset.chartRange ?? '';
  for (const button of section.querySelectorAll<HTMLElement>('.profile-chart-range')) {
    const active = activeRange !== '' && button.dataset.range === activeRange;
    button.classList.toggle('profile-chart-range-active', active);
    button.setAttribute('aria-pressed', String(active));
  }

  // The slider is only meaningful with a span to scrub; hide it otherwise.
  const times = pointTimes(points);
  section.classList.toggle('profile-chart-no-slider', times.length < 2);
  renderSliderAxis(section, times, locale);
}

// Sorted epoch-ms timestamps of the history points (unparseable dates dropped).
function pointTimes(points: ProfileRatingHistoryPoint[]): number[] {
  return points
    .map((point) => new Date(point.endedAt).getTime())
    .filter((time) => Number.isFinite(time))
    .sort((a, b) => a - b);
}

// Epoch-ms cutoff for a range preset, or null for ALL (no lower bound).
function chartRangeCutoff(range: ChartRange): number | null {
  if (range === 'ALL') return null;
  const now = new Date();
  if (range === 'YTD') return new Date(now.getFullYear(), 0, 1).getTime();
  const cutoff = new Date(now);
  if (range === '1M') cutoff.setMonth(cutoff.getMonth() - 1);
  else if (range === '3M') cutoff.setMonth(cutoff.getMonth() - 3);
  else if (range === '6M') cutoff.setMonth(cutoff.getMonth() - 6);
  else if (range === '1Y') cutoff.setFullYear(cutoff.getFullYear() - 1);
  return cutoff.getTime();
}

// Map a range preset onto a start fraction [0,100] of the history span, so the
// slider and the presets share one coordinate.
function fractionForRange(points: ProfileRatingHistoryPoint[], range: ChartRange): number {
  const cutoff = chartRangeCutoff(range);
  if (cutoff == null) return 0;
  const times = pointTimes(points);
  if (times.length < 2) return 0;
  const t0 = times[0]!;
  const span = times[times.length - 1]! - t0 || 1;
  return Math.max(0, Math.min(100, ((cutoff - t0) / span) * 100));
}

function filterPointsByStartFraction(
  points: ProfileRatingHistoryPoint[],
  fraction: number,
): ProfileRatingHistoryPoint[] {
  if (fraction <= 0) return points;
  const times = pointTimes(points);
  if (times.length < 2) return points;
  const t0 = times[0]!;
  const span = times[times.length - 1]! - t0 || 1;
  const start = t0 + span * (fraction / 100);
  return points.filter((point) => {
    const time = new Date(point.endedAt).getTime();
    // A point with an unparseable date keeps its place rather than vanishing.
    return Number.isFinite(time) ? time >= start : true;
  });
}

// Date labels bracketing the slider (empty when there is no span to scrub): the
// year, or month and year when the whole span sits inside one year.
function renderSliderAxis(section: HTMLElement, times: number[], locale: Locale): void {
  const axis = section.querySelector<HTMLElement>('.profile-chart-slider-axis');
  if (!axis) return;
  if (times.length < 2) {
    axis.replaceChildren();
    return;
  }
  const first = new Date(times[0]!);
  const last = new Date(times[times.length - 1]!);
  const fmt = new Intl.DateTimeFormat(
    LOCALE_META[locale].dateLocale,
    first.getFullYear() === last.getFullYear()
      ? { month: 'short', year: 'numeric' }
      : { year: 'numeric' },
  );
  const start = document.createElement('span');
  start.textContent = fmt.format(first);
  const end = document.createElement('span');
  end.textContent = fmt.format(last);
  axis.replaceChildren(start, end);
}

function buildRatingChartFrame(locale: Locale = currentLocale()): HTMLElement {
  const frame = document.createElement('div');
  frame.className = 'profile-rating-chart';

  renderRatingChartFrame(frame, [], locale);
  return frame;
}

// SVG viewBox geometry for the rating graph. The plot area leaves room on the
// right for y-axis rating labels and a strip at the bottom for date labels.
const CHART_W = 600;
const CHART_H = 232;
const CHART_X0 = 14;
const CHART_X1 = 556;
const CHART_Y0 = 18;
const CHART_Y1 = 194;

function renderRatingChartFrame(
  frame: HTMLElement,
  points: ProfileRatingHistoryPoint[],
  locale: Locale = currentLocale(),
): void {
  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('viewBox', `0 0 ${CHART_W} ${CHART_H}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', t('profile.ratingHistory', {}, locale));

  // Five evenly spaced horizontal gridlines span the plot rows.
  const gridRows = 4;
  for (let i = 0; i <= gridRows; i += 1) {
    const y = CHART_Y0 + ((CHART_Y1 - CHART_Y0) * i) / gridRows;
    const line = document.createElementNS(svgNs, 'line');
    line.setAttribute('x1', String(CHART_X0));
    line.setAttribute('x2', String(CHART_X1));
    line.setAttribute('y1', y.toFixed(1));
    line.setAttribute('y2', y.toFixed(1));
    line.setAttribute('class', 'profile-rating-chart-grid');
    svg.append(line);
  }

  if (points.length > 0) {
    const dailySnapshots = points[0]!.startsSegment !== undefined;
    const samples = [
      ...(dailySnapshots ? [] : [{ ...points[0]!, rating: points[0]!.ratingBefore }]),
      ...points.map((point) => ({ ...point, rating: point.ratingAfter })),
    ];
    const ratings = samples.map((sample) => sample.rating);
    const minRating = Math.min(...ratings);
    const maxRating = Math.max(...ratings);
    const padding = Math.max(16, Math.round((maxRating - minRating) * 0.2));
    const yMin = minRating - padding;
    const yMax = maxRating + padding;
    const denominator = Math.max(1, samples.length - 1);
    const yRange = Math.max(1, yMax - yMin);
    const firstTime = Date.parse(samples[0]!.endedAt);
    const timeSpan = Date.parse(samples.at(-1)!.endedAt) - firstTime;
    const coords = samples.map((sample, index) => ({
      x:
        CHART_X0 +
        (CHART_X1 - CHART_X0) *
          (dailySnapshots
            ? timeSpan === 0
              ? 0.5
              : (Date.parse(sample.endedAt) - firstTime) / timeSpan
            : index / denominator),
      y: CHART_Y1 - ((sample.rating - yMin) / yRange) * (CHART_Y1 - CHART_Y0),
    }));

    // Gradient area fill under the line (a unique id per render so multiple
    // charts never collide on the same def).
    chartGradientSeq += 1;
    const gradientId = `profile-chart-fill-${chartGradientSeq}`;
    const defs = document.createElementNS(svgNs, 'defs');
    const gradient = document.createElementNS(svgNs, 'linearGradient');
    gradient.setAttribute('id', gradientId);
    gradient.setAttribute('x1', '0');
    gradient.setAttribute('y1', '0');
    gradient.setAttribute('x2', '0');
    gradient.setAttribute('y2', '1');
    for (const [offset, cls] of [
      ['0', 'profile-rating-chart-fill-top'],
      ['1', 'profile-rating-chart-fill-bottom'],
    ] as const) {
      const stop = document.createElementNS(svgNs, 'stop');
      stop.setAttribute('offset', offset);
      stop.setAttribute('class', cls);
      gradient.append(stop);
    }
    defs.append(gradient);
    svg.append(defs);

    const segments: (typeof coords)[] = [];
    coords.forEach((coord, index) => {
      if (index === 0 || samples[index]!.startsSegment) segments.push([]);
      segments.at(-1)!.push(coord);
    });
    for (const segment of segments) {
      const pointsAttr = segment.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
      const area = document.createElementNS(svgNs, 'polygon');
      area.setAttribute('class', 'profile-rating-chart-area');
      area.setAttribute('fill', `url(#${gradientId})`);
      area.setAttribute(
        'points',
        `${segment[0]!.x},${CHART_Y1} ${pointsAttr} ${segment.at(-1)!.x},${CHART_Y1}`,
      );
      svg.append(area);

      const ratingLine = document.createElementNS(svgNs, 'polyline');
      ratingLine.setAttribute('class', 'profile-rating-chart-line');
      ratingLine.setAttribute('points', pointsAttr);
      svg.append(ratingLine);
    }

    // Dots on every sample when the series is short; only the latest when long,
    // so a busy history stays a clean line.
    const showAllDots = coords.length <= 16;
    coords.forEach((coord, index) => {
      if (!showAllDots && index !== coords.length - 1) return;
      const dot = document.createElementNS(svgNs, 'circle');
      dot.setAttribute('class', 'profile-rating-chart-dot');
      dot.setAttribute('cx', coord.x.toFixed(1));
      dot.setAttribute('cy', coord.y.toFixed(1));
      dot.setAttribute('r', index === coords.length - 1 ? '4' : '3');
      dot.setAttribute('data-rating', String(samples[index]!.rating));
      if (dailySnapshots) {
        const sample = samples[index]!;
        const title = document.createElementNS(svgNs, 'title');
        title.textContent = `${dayLabel(sample.endedAt, locale)}: ${sample.ratingBefore} → ${sample.ratingAfter}`;
        dot.append(title);
      }
      svg.append(dot);
    });

    // Right-edge rating labels at top / middle / bottom of the plotted range.
    for (const [rating, y] of [
      [maxRating, CHART_Y0],
      [Math.round((maxRating + minRating) / 2), (CHART_Y0 + CHART_Y1) / 2],
      [minRating, CHART_Y1],
    ] as const) {
      const tick = document.createElementNS(svgNs, 'text');
      tick.setAttribute('class', 'profile-rating-chart-label');
      tick.setAttribute('x', String(CHART_X1 + 6));
      tick.setAttribute('y', (y + 4).toFixed(1));
      tick.textContent = String(rating);
      svg.append(tick);
    }

    // First and last dates along the bottom axis.
    const first = chartAxisDate(samples[0]!.endedAt, locale);
    const last = chartAxisDate(samples[samples.length - 1]!.endedAt, locale);
    if (first) svg.append(chartDateLabel(svgNs, CHART_X0, first, 'start'));
    if (last && samples.length > 1) {
      svg.append(chartDateLabel(svgNs, CHART_X1, last, 'end'));
    }
  }

  const empty = document.createElement('span');
  empty.className = 'profile-rating-chart-empty';
  empty.textContent = t('profile.noRatingHistory', {}, locale);

  frame.replaceChildren(svg, ...(points.length === 0 ? [empty] : []));
}

function chartAxisDate(value: string | undefined, locale: Locale): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat(LOCALE_META[locale].dateLocale, {
    month: 'short',
    year: 'numeric',
  }).format(date);
}

function chartDateLabel(
  svgNs: string,
  x: number,
  label: string,
  anchor: 'start' | 'end',
): SVGTextElement {
  const text = document.createElementNS(svgNs, 'text') as SVGTextElement;
  text.setAttribute('class', 'profile-rating-chart-axis');
  text.setAttribute('x', String(x));
  text.setAttribute('y', String(CHART_H - 8));
  text.setAttribute('text-anchor', anchor);
  text.textContent = label;
  return text;
}

// Activity and Games are the primary profile tabs. A profile owner gets a
// second-level Games / Saved switch inside Games, mirroring the way Lichess
// keeps bookmarks under its games area instead of making them a peer of
// Activity.
// The profile's tab block, plus a handle to re-scope the Games panel.
//
// `setGamesVariant` exists because the rating rail lives OUTSIDE this block: the
// tabs used to be built once inline and dropped, so nothing could re-render them
// and picking a variant left the games list showing every variant.
type ProfileTabsHandle = { el: HTMLElement; setGamesVariant(variant: ProfileGamesVariant): void };

function buildProfileTabs(
  profile: UserProfile,
  locale: Locale = currentLocale(),
  initialFilter: ProfileGamesFilter = NO_PROFILE_GAMES_FILTER,
  puzzleHistory: ProfilePuzzleHistory | null = null,
  follows: Promise<ProfileFollowEntry[]> | null = null,
  onVariantPicked: (variant: ProfileGamesVariant) => void = () => {},
): ProfileTabsHandle {
  const activityPanel = buildProfileActivity(profile, locale, puzzleHistory, follows);
  let filter = initialFilter;
  let gamesPanel = buildProfileGames(profile, locale, filter);
  const saved = profile.isViewer ? buildSavedGamesPanel(locale) : null;
  const gamesGroup = document.createElement('section');
  gamesGroup.className = 'profile-games-group';
  activityPanel.id = `profile-activity-${profile.user.handle}`;
  gamesGroup.id = `profile-games-${profile.user.handle}`;
  gamesPanel.id = `profile-games-all-${profile.user.handle}`;
  if (saved) saved.panel.id = `profile-saved-${profile.user.handle}`;
  if (saved) saved.panel.hidden = true;

  // Result and opponent above the list, and the chip naming
  // what the list is scoped to. They belong to the All-games list, so the
  // Saved sub-tab hides them.
  const controls = document.createElement('div');
  controls.className = 'profile-games-controls';

  let loadSaved: (() => void) | null = null;
  // Set when the viewer's own profile renders the All-games / Saved sub-tabs.
  let setAllGamesCount: (total: number) => void = () => {};
  if (saved) {
    const gameSubtabs = document.createElement('div');
    gameSubtabs.className = 'profile-games-subtab-list';
    gameSubtabs.setAttribute('role', 'tablist');
    gameSubtabs.setAttribute('aria-label', t('profile.games', {}, locale));
    const allGamesSubtab = buildProfileGamesSubtab(
      t('profile.games', {}, locale),
      gamesPanel.id,
      true,
      profile.gamesTotal,
    );
    const savedSubtab = buildProfileGamesSubtab(
      t('profile.savedGames', {}, locale),
      saved.panel.id,
      false,
    );
    const activateGamesSubtab = (button: HTMLButtonElement, panel: HTMLElement) => {
      for (const subtab of [allGamesSubtab, savedSubtab]) {
        subtab.setAttribute('aria-selected', String(subtab === button));
      }
      gamesPanel.hidden = panel !== gamesPanel;
      controls.hidden = panel !== gamesPanel;
      saved.panel.hidden = panel !== saved.panel;
    };
    setAllGamesCount = (total) => setProfileGamesSubtabCount(allGamesSubtab, total);
    allGamesSubtab.addEventListener('click', () => activateGamesSubtab(allGamesSubtab, gamesPanel));
    savedSubtab.addEventListener('click', () => activateGamesSubtab(savedSubtab, saved.panel));
    gameSubtabs.append(allGamesSubtab, savedSubtab);
    gamesGroup.append(gameSubtabs, controls, gamesPanel, saved.panel);
    loadSaved = () => {
      void saved.load((total) => setProfileGamesSubtabCount(savedSubtab, total));
    };
  } else {
    gamesGroup.append(controls, gamesPanel);
  }

  // A visible, clearable chip. Without it the list would silently be a subset --
  // the same "is this filtered or broken?" ambiguity this change is fixing.
  const filterBar = document.createElement('div');
  filterBar.className = 'profile-games-filter';
  filterBar.hidden = true;
  const filterLabel = document.createElement('span');
  filterLabel.className = 'profile-games-filter-label';
  const clearButton = document.createElement('button');
  clearButton.type = 'button';
  clearButton.className = 'profile-games-filter-clear';
  clearButton.textContent = t('profile.showAllGames', {}, locale);
  filterBar.append(filterLabel, clearButton);

  const toolbar = buildProfileGamesToolbar({
    handle: profile.user.handle,
    filter,
    locale,
    variants: profileGamesVariantsPlayed(profile),
    variantLabel: (variant) => profileVariantLabel(variant, locale),
    onChange: (next) => {
      const picked = next.variant !== filter.variant ? next.variant : null;
      renderGames(next);
      if (picked) onVariantPicked(picked);
    },
  });
  controls.append(toolbar.el, filterBar);
  toolbar.suggestOpponents(opponentHandles(profile.games, profile.user.handle));

  const syncChip = () => {
    filterBar.hidden = !hasProfileGamesFilter(filter);
    filterLabel.textContent = profileGamesFilterLabel(filter, locale);
  };
  const renderGames = (next: ProfileGamesFilter) => {
    filter = next;
    const nextPanel = buildProfileGames(profile, locale, filter, setAllGamesCount, (games) =>
      toolbar.suggestOpponents(opponentHandles(games, profile.user.handle)),
    );
    nextPanel.id = gamesPanel.id;
    nextPanel.hidden = gamesPanel.hidden;
    gamesPanel.replaceWith(nextPanel);
    gamesPanel = nextPanel;
    toolbar.sync(filter);
    syncChip();
    window.history.replaceState(
      window.history.state,
      '',
      profileUrlWithFilter(window.location.href, filter),
    );
  };
  syncChip();
  clearButton.addEventListener('click', () => {
    renderGames(NO_PROFILE_GAMES_FILTER);
    setAllGamesCount(profile.gamesTotal);
  });

  const shellEl = buildProfileTabsShell([
    { label: t('profile.activity', {}, locale), panel: activityPanel },
    {
      // The badge stays the LIFETIME total: it labels the tab ("you have N
      // games"), while the chip above the list says what is currently shown.
      label: t('profile.games', {}, locale),
      panel: gamesGroup,
      count: profile.gamesTotal > 0 ? profile.gamesTotal : undefined,
      onActivate: () => loadSaved?.(),
    },
  ]);
  // A link that carries a filter opens on the Games tab it filters.
  if (hasProfileGamesFilter(initialFilter)) {
    Array.from(shellEl.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .find((tab) => tab.id === `${gamesGroup.id}-tab`)
      ?.click();
  }

  return {
    el: shellEl,
    setGamesVariant: (variant) => {
      if (variant !== filter.variant) renderGames({ ...filter, variant });
    },
  };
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

type ProfileActivitySummary = {
  key: string;
  day: string;
  variant: string;
  // Latest game end that day, for ordering against the puzzle rows.
  time: number;
  count: number;
  wins: number;
  losses: number;
  draws: number;
};

type ProfileActivityRow = {
  day: string;
  time: number;
  title: string;
  pills: { text: string; tone: 'win' | 'loss' | 'draw'; title?: string }[];
};

// Puzzle days shown beside the games: at most this many, and when the game
// list is only its first page, none older than the oldest game loaded, so the
// feed never implies there were no games on those days.
const PROFILE_ACTIVITY_PUZZLE_DAYS = 30;

function buildProfileActivity(
  profile: UserProfile,
  locale: Locale = currentLocale(),
  puzzleHistory: ProfilePuzzleHistory | null = null,
  follows: Promise<ProfileFollowEntry[]> | null = null,
): HTMLElement {
  const section = document.createElement('section');
  section.className = 'profile-activity-panel';
  // No heading: the Activity tab is this panel's label.

  // Finished correspondence games need no rows of their own: the profile's
  // games list is every completed game, days-per-move included, so their
  // results already count in these per-day summaries (#1318).
  const gameRows = profileActivitySummaries(profile.games, locale).map((summary) =>
    profileGameActivityRow(summary, locale),
  );
  // When the game list is only its first page, owner rows older than the
  // oldest game loaded are dropped, so the feed never implies there were no
  // games on those days.
  const oldestShownDay = (() => {
    if (profile.games.length >= profile.gamesTotal) return Number.NEGATIVE_INFINITY;
    const oldestGame = Math.min(...gameRows.map((row) => row.time));
    if (!Number.isFinite(oldestGame)) return Number.NEGATIVE_INFINITY;
    const oldestDay = new Date(oldestGame);
    oldestDay.setHours(0, 0, 0, 0);
    return oldestDay.getTime();
  })();
  let puzzleRows: ProfileActivityRow[] = [];
  let followRows: ProfileActivityRow[] = [];
  const render = () => {
    const ownerRows = [...puzzleRows, ...followRows].sort((a, b) => b.time - a.time);
    const rows = mergeProfileActivityRows(gameRows, ownerRows);
    if (rows.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'landing-games-empty';
      empty.textContent = t('profile.noAccountGames', {}, locale);
      section.replaceChildren(empty);
      return;
    }
    const list = document.createElement('ol');
    list.className = 'profile-activity-summary-list';
    for (const row of rows) list.append(buildProfileActivitySummaryRow(row));
    section.replaceChildren(list);
  };
  render();

  puzzleHistory?.subscribe((attempts) => {
    puzzleRows = profilePuzzleDays(attempts, (createdAt) => dayLabel(createdAt, locale))
      .filter((day) => day.time >= oldestShownDay)
      .slice(0, PROFILE_ACTIVITY_PUZZLE_DAYS)
      .map((day) => profilePuzzleActivityRow(day, locale));
    render();
  });
  void follows?.then((entries) => {
    followRows = profileFollowDays(entries, (createdAt) => dayLabel(createdAt, locale))
      .filter((day) => day.time >= oldestShownDay)
      .map((day) => profileFollowActivityRow(day, locale));
    if (followRows.length > 0) render();
  });
  return section;
}

function profileActivitySummaries(
  games: FeaturedGame[],
  locale: Locale = currentLocale(),
): ProfileActivitySummary[] {
  const summaries = new Map<string, ProfileActivitySummary>();
  for (const game of games) {
    const day = dayLabel(game.endedAt, locale);
    const variant = profileGameSpecLabel(game, locale);
    const key = `${day}\0${variant}`;
    const endedAt = game.endedAt ? Date.parse(game.endedAt) : Number.NaN;
    const time = Number.isFinite(endedAt) ? endedAt : Number.NEGATIVE_INFINITY;
    let summary = summaries.get(key);
    if (!summary) {
      summary = { key, day, variant, time, count: 0, wins: 0, losses: 0, draws: 0 };
      summaries.set(key, summary);
    }
    summary.time = Math.max(summary.time, time);
    summary.count += 1;
    const tone = profileResultTone(game);
    if (tone === 'win') summary.wins += 1;
    else if (tone === 'loss') summary.losses += 1;
    else summary.draws += 1;
  }
  return [...summaries.values()];
}

export function profileGameActivityRow(
  summary: ProfileActivitySummary,
  locale: Locale = currentLocale(),
): ProfileActivityRow {
  const pills: ProfileActivityRow['pills'] = [];
  const pill = (count: number, one: I18nKey, many: I18nKey, tone: 'win' | 'loss' | 'draw') => {
    if (count === 0) return;
    pills.push({ text: `${count} ${t(count === 1 ? one : many, {}, locale).toLowerCase()}`, tone });
  };
  pill(summary.wins, 'result.win', 'profile.filterWins', 'win');
  pill(summary.draws, 'result.draw', 'profile.filterDraws', 'draw');
  pill(summary.losses, 'result.loss', 'profile.filterLosses', 'loss');
  return {
    day: summary.day,
    time: summary.time,
    title: t(
      summary.count === 1 ? 'profile.activityPlayedOne' : 'profile.activityPlayedMany',
      { count: summary.count, variant: summary.variant },
      locale,
    ),
    pills,
  };
}

function profilePuzzleActivityRow(
  day: ProfilePuzzleDay,
  locale: Locale = currentLocale(),
): ProfileActivityRow {
  const pills: ProfileActivityRow['pills'] = [];
  if (day.solved > 0) {
    pills.push({ text: t('profile.puzzleSolved', { count: day.solved }, locale), tone: 'win' });
  }
  if (day.failed > 0) {
    pills.push({ text: t('profile.puzzleFailed', { count: day.failed }, locale), tone: 'loss' });
  }
  // The day's net rating change, signed, beside the results (#1318). A day
  // that ends where it started shows no pill, like a zero result count.
  const delta = day.ratingDelta === null ? 0 : Math.round(day.ratingDelta);
  if (delta !== 0) {
    const text = delta > 0 ? `+${delta}` : `-${Math.abs(delta)}`;
    pills.push({
      text,
      tone: delta > 0 ? 'win' : 'loss',
      title: t('profile.puzzleRatingChange', { delta: text }, locale),
    });
  }
  return {
    day: day.day,
    time: day.time,
    title: t(
      day.count === 1 ? 'profile.activityPuzzlesOne' : 'profile.activityPuzzlesMany',
      { count: day.count },
      locale,
    ),
    pills,
  };
}

// "Followed X" / "X followed you", or a count when one day has several. The
// names are the ones the Friends page shows the owner.
function profileFollowActivityRow(
  day: ProfileFollowDay,
  locale: Locale = currentLocale(),
): ProfileActivityRow {
  const count = day.names.length;
  const following = day.direction === 'following';
  const title =
    count === 1
      ? t(
          following ? 'profile.activityFollowedOne' : 'profile.activityFollowerOne',
          { name: day.names[0]! },
          locale,
        )
      : t(
          following ? 'profile.activityFollowedMany' : 'profile.activityFollowerMany',
          { count },
          locale,
        );
  return { day: day.day, time: day.time, title, pills: [] };
}

// Game rows keep their server order (newest first); each owner row (puzzle
// day, follow day; newest first) slots in ahead of the first game row that
// ended before it.
function mergeProfileActivityRows(
  games: ProfileActivityRow[],
  puzzles: ProfileActivityRow[],
): ProfileActivityRow[] {
  const rows: ProfileActivityRow[] = [];
  let next = 0;
  for (const game of games) {
    while (next < puzzles.length && puzzles[next]!.time >= game.time) rows.push(puzzles[next++]!);
    rows.push(game);
  }
  rows.push(...puzzles.slice(next));
  return rows;
}

function buildProfileActivitySummaryRow(row: ProfileActivityRow): HTMLElement {
  const item = document.createElement('li');
  item.className = 'profile-activity-summary-row';

  const marker = document.createElement('span');
  marker.className = 'profile-activity-summary-marker';
  marker.setAttribute('aria-hidden', 'true');

  const body = document.createElement('span');
  body.className = 'profile-activity-summary-body';

  const day = document.createElement('span');
  day.className = 'profile-activity-summary-day';
  day.textContent = row.day;

  const title = document.createElement('span');
  title.className = 'profile-activity-summary-title';
  title.textContent = row.title;
  body.append(day, title);

  const record = document.createElement('span');
  record.className = 'profile-activity-record';
  for (const pill of row.pills) {
    const element = buildProfileRecordPill(pill.text, pill.tone);
    if (pill.title) element.title = pill.title;
    record.append(element);
  }

  item.append(marker, body, record);
  return item;
}

function buildProfileRecordPill(text: string, tone: 'win' | 'loss' | 'draw'): HTMLElement {
  const pill = document.createElement('span');
  pill.className = `profile-record-pill profile-record-pill-${tone}`;
  pill.textContent = text;
  return pill;
}

// Most-played variant (rated or casual) by total completed games, with its
// variant marker for the stat tile.
function topVariantStat(
  ratings: ProfileBucketRating[],
  locale: Locale = currentLocale(),
): { label: string; miniId: VariantMiniId | null } | null {
  let top: ProfileBucketRating | null = null;
  for (const r of ratings) {
    if (r.totalGamesPlayed <= 0) continue;
    if (!top || r.totalGamesPlayed > top.totalGamesPlayed) top = r;
  }
  if (!top) return null;
  return {
    label: profileVariantLabel(top.variant, locale),
    miniId: variantMiniIdForRating(top.variant),
  };
}

// Highest current rating across rated variants, or null if none are rated.
function bestRating(ratings: ProfileBucketRating[]): number | null {
  let best: number | null = null;
  for (const r of ratings) {
    if (r.eloRating == null || r.ratedGamesPlayed <= 0) continue;
    if (best == null || r.eloRating > best) best = r.eloRating;
  }
  return best;
}

function buildRoleBadge(
  role: UserProfile['user']['accountRole'],
  locale: Locale = currentLocale(),
): HTMLElement | null {
  if (role === 'admin') {
    const badge = document.createElement('span');
    badge.className = 'profile-role-badge profile-role-admin';
    badge.textContent = t('profile.admin', {}, locale);
    return badge;
  }
  return null;
}

// Cosmetic Patron badge (the mist-heart icon): shown when the account has an active
// donation. Purely a thank-you; carries no gameplay meaning. Links to /patron.
function buildPatronBadge(
  patronSince: string | null | undefined,
  locale: Locale = currentLocale(),
): HTMLElement | null {
  if (!patronSince) return null;
  const badge = document.createElement('a');
  badge.className = 'profile-role-badge profile-role-patron';
  badge.href = '/patron';
  badge.title = t('profile.patronTitle', {}, locale);
  const icon = document.createElement('span');
  icon.className = 'profile-patron-icon';
  icon.setAttribute('aria-hidden', 'true');
  badge.append(icon, document.createTextNode(t('profile.patron', {}, locale)));
  return badge;
}

// Full join date for the side column (lichess "Member since May 28, 2023").
function formatJoinedFull(
  value: string | undefined,
  locale: Locale = currentLocale(),
): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat(LOCALE_META[locale].dateLocale, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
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

export function buildProfileRatings(
  ratings: ProfileBucketRating[],
  locale: Locale = currentLocale(),
  opts: {
    activity?: ProfileVariantActivity[];
    selectedVariant?: ProfileGamesVariant;
    onSelect?: (variant: ProfileGamesVariant, timeClass: ProfileRatingTimeClass) => void;
  } = {},
): HTMLElement {
  const section = document.createElement('section');
  section.className = 'profile-ratings';

  // The rail carries no visible heading (lichess parity: the rows read as the
  // whole rail). A visually-hidden heading keeps the landmark labelled.
  const heading = document.createElement('h2');
  heading.className = 'profile-ratings-heading';
  heading.textContent = t('profile.ratings', {}, locale);
  section.append(heading);

  const variantsShown = [...profileRatingVariants, ...profileActivityVariants].sort(
    (a, b) => canonicalVariantOrderIndex(a.gameSpecId) - canonicalVariantOrderIndex(b.gameSpecId),
  );

  if (variantsShown.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'profile-ratings-empty';
    empty.textContent = t('profile.noRatedGames', {}, locale);
    section.append(empty);
    return section;
  }

  const rail = document.createElement('div');
  rail.className = 'profile-ratings-rail';

  for (const variant of variantsShown) {
    rail.append(
      isProfileActivityVariantId(variant.id)
        ? buildActivityRailRow(
            variant.id,
            opts.activity?.find((entry) => entry.variant === variant.id),
            locale,
            opts,
          )
        : buildRatingRailRow(ratings, variant.id, locale, opts),
    );
  }

  section.append(rail);
  return section;
}

function timeClassLabel(timeClass: ProfileRatingTimeClass): string {
  const key = LEADERBOARD_TIME_CLASSES.find((pace) => pace.id === timeClass)?.label;
  return key ? t(key) : timeClass;
}

// The pace a variant's rating surfaces default to for this player: the default
// ladder when they have played it, otherwise whichever rated pace they have
// played most, otherwise the activity row (casual/correspondence games, which
// belong to no ladder). Deterministic tie-break so the rail and the graph agree.
function preferredBucketForVariant(
  ratings: ProfileBucketRating[],
  variant: ProfileRatingVariant,
): ProfileBucketRating | undefined {
  const forVariant = ratings.filter((rating) => rating.variant === variant);
  const ratedAny = forVariant.filter(
    (rating) => rating.eloRating != null && rating.ratedGamesPlayed > 0,
  );
  // A live pace leads whenever the player has one; the correspondence rating then rides
  // the row as a second figure (correspondenceRailBucket). Correspondence leads only for
  // a player with no live rating in the variant.
  const live = ratedAny.filter((rating) => rating.timeClass !== 'correspondence');
  const rated = live.length > 0 ? live : ratedAny;
  const preferred = rated.find((rating) => rating.timeClass === DEFAULT_LEADERBOARD_TIME_CLASS);
  if (preferred) return preferred;
  const mostPlayed = [...rated].sort(
    (a, b) =>
      b.ratedGamesPlayed - a.ratedGamesPlayed ||
      LEADERBOARD_TIME_CLASSES.findIndex((pace) => pace.id === a.timeClass) -
        LEADERBOARD_TIME_CLASSES.findIndex((pace) => pace.id === b.timeClass),
  )[0];
  return mostPlayed ?? forVariant[0];
}

// Puzzle-variant display names (the values are GameSpecIds from the puzzle pool,
// which are not the game RatingVariant keys, so they get their own small map).
const PUZZLE_VARIANT_LABELS: Record<string, string> = {
  xiangqi: 'Xiangqi',
  'fortress-xiangqi': 'Fortress Xiangqi',
  jungle: 'Jungle',
  'mini-xiangqi': 'Mini Xiangqi',
};

const HIDDEN_PROFILE_PUZZLE_VARIANTS: ReadonlySet<string> = new Set([
  FORTRESS_XIANGQI_SPEC_ID,
  JUNGLE_SPEC_ID,
]);

function puzzleVariantLabel(variant: string): string {
  return (
    PUZZLE_VARIANT_LABELS[variant] ??
    variant
      .split('-')
      .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
      .join(' ')
  );
}

// Append a "Puzzles" block to the ratings column: one row per variant the user
// has attempted, showing the Glicko rating (with a "?" while provisional) and
// the solved count, then one row per puzzle mode with a stored score, lichess
// profile style: Puzzle Storm and Puzzle Streak bests with their run counts.
// The days-in-a-row streak rides on the heading line, never as a row (memory
// streaks_and_digest_settled). No-op when there is nothing to show.
export function appendProfilePuzzleRatings(
  section: HTMLElement,
  puzzleRatings: ProfilePuzzleRating[],
  puzzleStreak: ProfileStreak | null,
  locale: Locale,
  onSelect?: (entry: ProfilePuzzleRating) => void,
  puzzleModes: ProfilePuzzleModes | null = null,
): void {
  const visibleRatings = puzzleRatings.filter(
    (entry) => !HIDDEN_PROFILE_PUZZLE_VARIANTS.has(entry.variant),
  );
  const modeRows = profilePuzzleModeRows(puzzleModes, locale);
  const streak = puzzleStreak && puzzleStreak.best >= 1 ? puzzleStreak : null;
  if (visibleRatings.length === 0 && modeRows.length === 0 && !streak) return;

  const block = document.createElement('div');
  block.className = 'profile-puzzle-ratings';

  const heading = document.createElement('h2');
  const title = document.createElement('span');
  title.textContent = t('nav.puzzles', {}, locale);
  heading.append(title);
  // One fact about the whole surface, not a rating: right-aligned and quiet
  // on the heading, with no row of its own in the rail.
  if (streak) {
    const line = document.createElement('span');
    line.className = 'profile-puzzle-streak';
    line.textContent =
      streak.current > 0
        ? t(
            'profile.streakCurrent',
            { days: streakDays(streak.current, locale), best: streakDays(streak.best, locale) },
            locale,
          )
        : t('profile.streakLapsed', { best: streakDays(streak.best, locale) }, locale);
    heading.append(line);
  }
  block.append(heading);

  const rail = document.createElement('div');
  rail.className = 'profile-puzzle-rail';

  for (const entry of visibleRatings) {
    // Only a pool whose history was fetched can fill the chart; the others
    // stay plain rows rather than open an empty one.
    const selectable = onSelect && entry.variant === PROFILE_PUZZLE_HISTORY_VARIANT;
    const row = document.createElement(selectable ? 'button' : 'div');
    row.className = 'profile-puzzle-row';
    if (row instanceof HTMLButtonElement) {
      row.type = 'button';
      row.dataset.puzzleVariant = entry.variant;
      row.setAttribute('aria-pressed', 'false');
      row.addEventListener('click', () => onSelect?.(entry));
    }

    // Same shape as a game row above (lichess rail): a puzzle-piece glyph from
    // the same line set as the Storm and Streak rows, then the name over
    // "rating, solved count", then the chevron.
    const icon = buildUiIcon('puzzle-rating', 'profile-puzzle-thumb profile-puzzle-mode-icon');
    appendPuzzleRowParts(row, icon, puzzleVariantLabel(entry.variant), {
      score: String(entry.rating),
      provisional: entry.provisional,
      count: t('profile.puzzleSolved', { count: entry.solved }, locale),
    });
    rail.append(row);
  }

  // No puzzle rating yet: the rated pool keeps a dimmed row with its name, a
  // link to start, as Storm and Streak do below and an unplayed variant does
  // in the game rail. Only when the server sent modes (a profile it knows).
  if (visibleRatings.length === 0 && modeRows.length > 0) {
    const row = document.createElement('a');
    row.className = 'profile-puzzle-row profile-puzzle-row-empty';
    row.dataset.puzzleVariant = PROFILE_PUZZLE_HISTORY_VARIANT;
    row.href = localizedHref('/puzzles', locale);
    appendPuzzleRowParts(
      row,
      buildUiIcon('puzzle-rating', 'profile-puzzle-thumb profile-puzzle-mode-icon'),
      puzzleVariantLabel(PROFILE_PUZZLE_HISTORY_VARIANT),
      null,
    );
    rail.append(row);
  }

  for (const mode of modeRows) {
    const row = document.createElement(mode.href ? 'a' : 'div');
    row.className = 'profile-puzzle-row profile-puzzle-mode-row';
    row.dataset.puzzleMode = mode.id;
    if (row instanceof HTMLAnchorElement && mode.href) row.href = mode.href;
    // An unplayed mode keeps its row, dimmed with only its name, as an
    // unplayed variant does in the game rail above.
    if (mode.score == null) row.classList.add('profile-puzzle-row-empty');

    appendPuzzleRowParts(
      row,
      buildUiIcon(mode.icon, 'profile-puzzle-thumb profile-puzzle-mode-icon'),
      mode.name,
      mode.score == null ? null : { score: String(mode.score), count: mode.count },
    );
    rail.append(row);
  }

  block.append(rail);
  section.append(block);
}

function appendPuzzleRowParts(
  row: HTMLElement,
  icon: HTMLElement | SVGElement,
  label: string,
  figures: { score: string; provisional?: boolean; count: string } | null,
): void {
  const meta = document.createElement('div');
  meta.className = 'profile-puzzle-meta';

  const name = document.createElement('span');
  name.className = 'profile-puzzle-name';
  name.textContent = label;
  meta.append(name);

  if (figures) {
    const line = document.createElement('span');
    line.className = 'profile-puzzle-figures';
    const value = document.createElement('span');
    value.className = 'profile-puzzle-value';
    value.textContent = figures.score;
    if (figures.provisional) {
      const q = document.createElement('span');
      q.className = 'profile-rating-q';
      q.textContent = '?';
      value.append(q);
    }
    const count = document.createElement('span');
    count.className = 'profile-puzzle-games';
    count.textContent = figures.count;
    line.append(value, count);
    meta.append(line);
  }

  const chevron = document.createElement('span');
  chevron.className = 'profile-rating-chevron';
  chevron.setAttribute('aria-hidden', 'true');
  chevron.textContent = '›';

  row.append(icon, meta, chevron);
}

export type ProfilePuzzleModes = {
  storm: { best: number; runs: number };
  streak: { best: number; runs: number };
};

export type ProfilePuzzleModeRow = {
  id: 'storm' | 'streak';
  icon: UiIconName;
  name: string;
  /** null for a mode with no run yet: the row shows only its name, dimmed. */
  score: number | null;
  count: string;
  href: string | null;
};

// The puzzle-mode rows a profile shows, in lichess order (Storm, Streak). Both
// always have a row once the server sends modes (an unplayed one has a null
// score and shows dimmed).
export function profilePuzzleModeRows(
  modes: ProfilePuzzleModes | null,
  locale: Locale,
): ProfilePuzzleModeRow[] {
  const rows: ProfilePuzzleModeRow[] = [];
  const runs = (count: number) =>
    t(count === 1 ? 'profile.puzzleRunOne' : 'profile.puzzleRunMany', { count }, locale);
  if (modes) {
    rows.push({
      id: 'storm',
      icon: 'puzzle-storm',
      name: t('profile.puzzleStorm', {}, locale),
      score: modes.storm.runs > 0 ? modes.storm.best : null,
      count: runs(modes.storm.runs),
      href: localizedHref('/puzzles?mode=storm', locale),
    });
    rows.push({
      id: 'streak',
      icon: 'puzzle-streak',
      name: t('profile.puzzleStreakMode', {}, locale),
      score: modes.streak.runs > 0 ? modes.streak.best : null,
      count: runs(modes.streak.runs),
      href: localizedHref('/puzzles?mode=streak', locale),
    });
  }
  return rows;
}

type ProfileStreak = { current: number; best: number };

function streakDays(days: number, locale: Locale): string {
  return days === 1
    ? t('profile.streakDaysOne', {}, locale)
    : t('profile.streakDays', { count: days }, locale);
}

// The variant's correspondence rating when the rail row leads with a live pace, so a
// player rated both ways shows both figures (rated correspondence, 2026-10-02).
function correspondenceRailBucket(
  ratings: ProfileBucketRating[],
  variant: ProfileRatingVariant,
  shown: ProfileBucketRating | undefined,
): ProfileBucketRating | undefined {
  if (shown?.timeClass === 'correspondence') return undefined;
  return ratings.find(
    (rating) =>
      rating.variant === variant &&
      rating.timeClass === 'correspondence' &&
      rating.eloRating != null &&
      rating.ratedGamesPlayed > 0,
  );
}

// One variant row in the ratings rail: compact mini-board beside its name,
// rating, and games count.
// Never-played / unrated variants dim back so the rail reads as intentional.
function buildRatingRailRow(
  ratings: ProfileBucketRating[],
  variant: ProfileRatingVariant,
  locale: Locale = currentLocale(),
  opts: {
    activity?: ProfileVariantActivity[];
    selectedVariant?: ProfileGamesVariant;
    onSelect?: (variant: ProfileGamesVariant, timeClass: ProfileRatingTimeClass) => void;
  } = {},
): HTMLButtonElement {
  // One row per variant, not per (variant, pace): 17 variants times three
  // paces would bury the rail. The row shows the player's primary pace for
  // that variant and names it when it is not the default one.
  const bucket = preferredBucketForVariant(ratings, variant);
  const timeClass = bucket?.timeClass ?? DEFAULT_LEADERBOARD_TIME_CLASS;

  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'profile-rating-row';
  row.dataset.variant = variant;
  row.dataset.timeClass = timeClass;
  row.setAttribute('aria-pressed', String(opts.selectedVariant === variant));
  if (opts.selectedVariant === variant) row.classList.add('profile-rating-row-selected');
  row.addEventListener('click', () => opts.onSelect?.(variant, timeClass));

  // "Rated" hinges on the rating itself, not the total games count: a rated
  // player always has rated games, so this is the correct (and demo-safe) gate.
  const isRated = bucket != null && bucket.eloRating != null && bucket.ratedGamesPlayed > 0;
  // Only never-played variants dim back: casual activity is still a record, and
  // activity ordering floats played rows to the top of the rail.
  const isPlayed = bucket != null && bucket.totalGamesPlayed > 0;
  if (!isRated && !isPlayed) row.classList.add('profile-rating-row-empty');

  const miniId = variantMiniIdForRating(variant);
  if (miniId) {
    row.append(
      buildVariantThumb(
        miniId,
        32,
        'profile-rating-thumb',
        t('profile.variantBoard', { variant: profileVariantLabel(variant, locale) }, locale),
      ),
    );
  }

  const meta = document.createElement('div');
  meta.className = 'profile-rating-meta';

  const name = document.createElement('span');
  name.className = 'profile-rating-name';
  name.textContent = profileVariantLabel(variant, locale);
  // Naming the pace only when it is not the default keeps the common row
  // unchanged while making a bullet-only or rapid-only rating legible.
  if (bucket && bucket.ratedGamesPlayed > 0 && timeClass !== DEFAULT_LEADERBOARD_TIME_CLASS) {
    const pace = document.createElement('span');
    pace.className = 'profile-rating-pace';
    pace.textContent = timeClassLabel(timeClass);
    name.append(' ', pace);
  }
  meta.append(name);

  // Rating and games count share one line (lichess rail idiom).
  const figures = document.createElement('span');
  figures.className = 'profile-rating-figures';

  const value = document.createElement('span');
  value.className = 'profile-rating-value';

  if (bucket != null && bucket.eloRating != null && bucket.ratedGamesPlayed > 0) {
    value.textContent = String(bucket.eloRating);
    if (bucket.provisional) {
      // "?" marks a provisional rating (still settling). RD itself is not shown.
      const q = document.createElement('span');
      q.className = 'profile-rating-q';
      q.textContent = '?';
      value.append(q);
    }
    figures.append(value);

    const count = document.createElement('span');
    count.className = 'profile-rating-games';
    count.textContent = t(
      bucket.ratedGamesPlayed === 1 ? 'profile.ratedGameOne' : 'profile.ratedGameMany',
      { count: bucket.ratedGamesPlayed },
      locale,
    );
    figures.append(count);
  } else if (bucket != null && bucket.totalGamesPlayed > 0) {
    // Casual activity still counts as a record: show the total games figure the
    // same way rated rows show their rated-games figure.
    const count = document.createElement('span');
    count.className = 'profile-rating-games';
    count.textContent = `${bucket.totalGamesPlayed} ${t(
      bucket.totalGamesPlayed === 1 ? 'profile.gameSingular' : 'profile.gamePlural',
      {},
      locale,
    ).toLowerCase()}`;
    figures.append(count);
  }

  meta.append(figures);
  const corr = isCorrespondenceRatedModeEnabled()
    ? correspondenceRailBucket(ratings, variant, bucket)
    : undefined;
  if (corr?.eloRating != null) {
    const line = document.createElement('span');
    line.className = 'profile-rating-games profile-rating-corr';
    line.textContent = `${timeClassLabel('correspondence')} ${corr.eloRating}${
      corr.provisional ? '?' : ''
    }`;
    meta.append(line);
  }
  row.append(meta);

  // Trailing chevron (lichess rail affordance: the row opens that variant's
  // graph in the overview).
  const chevron = document.createElement('span');
  chevron.className = 'profile-rating-chevron';
  chevron.setAttribute('aria-hidden', 'true');
  chevron.textContent = '›';
  row.append(chevron);

  return row;
}

function buildActivityRailRow(
  variant: ProfileActivityVariantId,
  activity: ProfileVariantActivity | undefined,
  locale: Locale,
  opts: {
    selectedVariant?: ProfileGamesVariant;
    onSelect?: (variant: ProfileGamesVariant, timeClass: ProfileRatingTimeClass) => void;
  },
): HTMLButtonElement {
  const selected = opts.selectedVariant === variant;
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'profile-rating-row';
  row.dataset.variant = variant;
  row.setAttribute('aria-pressed', String(selected));
  row.classList.toggle('profile-rating-row-selected', selected);
  row.classList.toggle('profile-rating-row-empty', !activity?.totalGamesPlayed);
  row.addEventListener('click', () => opts.onSelect?.(variant, DEFAULT_LEADERBOARD_TIME_CLASS));
  row.append(
    buildVariantThumb(
      activityVariantMiniId(variant),
      32,
      'profile-rating-thumb',
      t('profile.variantBoard', { variant: profileVariantLabel(variant, locale) }, locale),
    ),
  );
  const meta = document.createElement('div');
  meta.className = 'profile-rating-meta';
  const name = document.createElement('span');
  name.className = 'profile-rating-name';
  name.textContent = profileVariantLabel(variant, locale);
  const count = document.createElement('span');
  count.className = 'profile-rating-games';
  count.textContent = activityGamesLabel(activity, locale);
  meta.append(name, count);
  row.append(meta);
  const chevron = document.createElement('span');
  chevron.className = 'profile-rating-chevron';
  chevron.setAttribute('aria-hidden', 'true');
  chevron.textContent = '›';
  row.append(chevron);
  return row;
}

function syncSelectedRating(
  section: HTMLElement,
  variant: ProfileGamesVariant | null,
  puzzleVariant?: string,
): void {
  for (const row of section.querySelectorAll<HTMLElement>('.profile-rating-row')) {
    const selected = row.dataset.variant === variant;
    row.classList.toggle('profile-rating-row-selected', selected);
    row.setAttribute('aria-pressed', String(selected));
  }
  for (const row of section.querySelectorAll<HTMLElement>('button.profile-puzzle-row')) {
    row.setAttribute('aria-pressed', String(row.dataset.puzzleVariant === puzzleVariant));
  }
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
function buildProfileGames(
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

function profileVariantLabel(
  variant: ProfileGamesVariant,
  locale: Locale = currentLocale(),
): string {
  return t(
    isProfileActivityVariantId(variant)
      ? activityVariantDef(variant).labelKey
      : RATING_VARIANT_LABEL_KEY[variant],
    {},
    locale,
  );
}

function activityVariantDef(variant: ProfileActivityVariantId) {
  const def = PROFILE_ACTIVITY_VARIANT_DEFS.find((entry) => entry.id === variant);
  if (!def) throw new Error(`no profile activity definition for ${variant}`);
  return def;
}

function activityVariantMiniId(variant: ProfileActivityVariantId): VariantMiniId {
  return activityVariantDef(variant).miniId;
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
