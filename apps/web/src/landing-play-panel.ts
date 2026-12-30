import type { GameSpecId, TimeControlId } from '@mistboard/game';
import { FFQ_BANQI_LADDER } from '@mistboard/game/ffq-banqi-levels';
import {
  BANQI_SPEC_ID,
  CHINESE_CHECKERS_SPEC_ID,
  canonicalVariantOrderIndex,
  DARK_CHESS_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  FFQ_BANQI_SPEC_ID,
  GO_SPEC_ID,
  GOMOKU_SPEC_ID,
  isPublicGameSpec,
  JIEQI_SPEC_ID,
  JUNGLE_SPEC_ID,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  XIANGQI_SPEC_ID,
} from '@mistboard/game/game-specs';
import {
  compactPaceLabel,
  DAYS_PER_MOVE_OPTIONS,
  DEFAULT_DAYS_PER_MOVE,
  defaultEngineTimeControl,
  RATED_TIME_CONTROLS,
  TIME_CONTROLS,
} from '@mistboard/game/time-controls';
import { track } from './analytics.js';
import { articleIsLive } from './articles/publish-time.js';
import type { Article } from './articles/types.js';
import {
  type InlineAuthSource,
  loginHrefForCurrentPage,
  loginHrefWithReferrer,
} from './auth-redirect.js';
import { type BotPlayRequest, bindBotPlayControl } from './bot-play.js';
import {
  CORRESPONDENCE_NEW_SEEK_PARAM,
  type CorrespondenceGame,
  correspondenceRatedAvailable,
  isCorrespondenceSpecFor,
} from './correspondence-model.js';
import type { CurrentGame } from './current-games-model.js';
import { setDuckXiangqiEngineOptions } from './duck-xiangqi-engine-access.js';
import { correspondenceEnabled, threeKingdomsBanqiEnabled } from './feature-flags.js';
import {
  ffqBanqiEngineOptions,
  ffqBanqiOffered,
  setFFQBanqiEngineOptions,
} from './ffq-banqi-access.js';
import type { GameStartSource } from './game-start-source.js';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale, localizedHref } from './i18n/locale.js';
import { isPlainLinkClick, openInlineSignIn } from './inline-sign-in.js';
import {
  type LandingBotRosterPlayOptions,
  type LandingBotRung,
  landingBotLadder,
  landingBotLadderIndex,
  landingBotOffer,
  playableBotIdsBySpec,
  rungEngineId,
} from './landing-bot-policy.js';
import { type YourMoveFeed, yourMoveGamesInOrder } from './landing-correspondence-moves.js';
import {
  buildPaceSliders,
  type CustomPace,
  normalizeStoredCustomPace,
  type PaceSliders,
} from './landing-pace-sliders.js';
import {
  allowedTimePresetIds,
  daysPerMoveLabel,
  enabledLandingVariantGameSpecs,
  fetchCorrespondenceSeeks,
  fetchOpenLobbyRequests,
  isSeekPromptGameSpec,
  joinLobbyFromPlay,
  LANDING_TIME_PRESETS,
  type LandingGameSpecId,
  LOBBY_JOIN_ERROR_MS,
  LOBBY_JOIN_TIMEOUT_MS,
  type LobbyCorrespondenceFeed,
  type LobbyCorrespondenceSeek,
  landingVariantSupportsPve,
  landingVariantSupportsRated,
  lobbyTakesCustomPace,
  navigateFromLanding,
  type OpenLobbyRequest,
  openAllGamesSetupDialog,
  openFriendSetupDialog,
  type PlayableEngine,
  postCorrespondenceSeekFromPlay,
  variantLabelForGameSpec,
} from './landing-play.js';
import { type ProfileTarget, playerNameEl, profileTargetFor } from './profile-link.js';
import { setJungleEngineOptions } from './variant-tenant/registry.js';
import './landing-play-panel.css';
import {
  lastPlayedVariant,
  recentlyPlayedVariants,
  withLastPlayedFirst,
} from './last-played-variant.js';
import { fetchLiveStats } from './live-stats-client.js';
import { type LastBotGame, lastBotGame, rememberedPveEngine } from './pve-memory.js';
import {
  isCorrespondenceRatedModeEnabled,
  isRatedModeEnabled,
  onRatedModeChange,
} from './rated-flag.js';
import { onRuntimeEngineRostersChanged } from './runtime-engine-rosters.js';
import { buildCorrespondenceListDeadlineNotice, buildSeekAcceptAction } from './seek-accept.js';
import { isLikelySignedIn } from './signed-in-state.js';
import {
  setThreeKingdomsBanqiEngineOptions,
  threeKingdomsBanqiEngineOptions,
} from './three-kingdoms-banqi-access.js';
import { renderVariantMarker } from './variant-markers.js';
import { rulesHrefForGameSpec } from './variant-public-surfaces.js';
import {
  type WebTenantEngineOption,
  webVariantOfferedInMenu,
  webVariantTenantForSpecId,
} from './variant-tenant/registry.js';
import { variantMiniIdForGameSpec } from './variants.js';

// The homepage's bot-first play panel (#491), replacing the lichess-shaped
// Lobby / Quick pairing / Correspondence tabs. At our liquidity almost every
// game is against a bot and the human pool rarely matches, so the default tab
// is one row per game that starts a bot game in one click, with the level and
// clock chosen inline. Humans get their own tab, and the rows that only exist
// when they are true (a player waiting, your last bot game) sit on top, so the
// panel turns into a lobby on its own as people arrive instead of showing an
// empty one now.

type PanelTab = 'computer' | 'person' | 'correspondence';
type PersonMode = 'casual' | 'rated';
/** The live pace step that opens the two sliders (#1398). */
const CUSTOM_PACE_ID = 'custom';
type PersonPace =
  | { kind: 'live'; id: TimeControlId | typeof CUSTOM_PACE_ID }
  | { kind: 'days'; days: number };
type PaceFamily = PersonPace['kind'];

type StoredPanel = {
  tab?: PanelTab;
  mode?: PersonMode;
  bots?: Record<string, { botId?: string; tc?: TimeControlId }>;
  /** Live clocks or days per move, shared by every game in Play a person. */
  personFamily?: PaceFamily;
  /** The shared pace bar's pick (a `paceKey`), used while it is in the family. */
  personPace?: string;
  /** The sliders' clock, while the pick is Custom. */
  personCustom?: CustomPace;
  /** Earlier per-row picks (`people` before 2026-11-11, `personPicks` until
   *  the shared pace bar). Ignored, and dropped on the next write. */
  personPicks?: Record<string, string>;
  people?: Record<string, string>;
  /** Before 2026-10-24 the Play again record, written only by this panel's own
   *  Play button. Read as a fallback until a bot game writes the shared one. */
  last?: { gameSpecId: string; botId: string; tc: TimeControlId };
};

/** Short names for Play a person tiles whose full name does not fit one. */
const TILE_NAME_KEYS: Partial<Record<string, Parameters<typeof t>[0]>> = {
  'three-kingdoms-banqi': 'variant.threeKingdomsBanqi.tileName',
};

// Homepage merchandising only: these games remain in the Play menu, lobby
// and setup deep links. New launches join automatically unless excluded here.
export const HOMEPAGE_HERO_EXCLUDED_GAME_SPEC_IDS: readonly GameSpecId[] = [
  DARK_XIANGQI_SPEC_ID,
  DARK_CHESS_SPEC_ID,
];

const STORAGE_KEY = 'mistboard.playPanel.v1';
const LOBBY_POLL_MS = 3_000;
// How long a Join that lost its seek reads "Offer just taken", and the most a
// join may hold the lobby rows still: a join that times out, plus its error
// notice, with room to spare.
const OFFER_TAKEN_NOTICE_MS = 2_000;
const LOBBY_REDRAW_HOLD_CAP_MS = LOBBY_JOIN_TIMEOUT_MS + LOBBY_JOIN_ERROR_MS + 4_000;

/** How many cards a grid row holds: the browser's own column tracks, or at a
 *  measured width the tab's 140px minimum and 12px gap (landing-play-panel.css).
 *  Null while the grid has no width (the tab is hidden). */
export function gridColumnCount(grid: HTMLElement): number | null {
  const tracks = getComputedStyle(grid).gridTemplateColumns.trim();
  if (/^(\d+(\.\d+)?px\s*)+$/.test(tracks)) return tracks.split(/\s+/).length;
  const width = grid.clientWidth;
  if (!(width > 0)) return null;
  return Math.max(1, Math.floor((width + CORR_GRID_GAP_PX) / (140 + CORR_GRID_GAP_PX)));
}

/** The Correspondence tab's grid gap (landing-play-panel.css). */
const CORR_GRID_GAP_PX = 12;
/** The narrowest a card may get when the row takes one extra column: a seek
 *  card still shows its name and a whole Accept button (measured at 1366,
 *  where the extra column gives 132px cards). */
export const CORR_CARD_MIN_READABLE_PX = 120;
/** The fewest cards the row shrinks to when the panel is taller than one row
 *  of the grid's own count: bigger cards fill the height, and the row still
 *  shows three seeks. */
const CORR_MIN_COLUMNS = 3;

function readStored(): StoredPanel {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    // Anything but an object (a stray `null`, an array, a number) reads as empty.
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as StoredPanel)
      : {};
  } catch {
    return {};
  }
}

function writeStored(patch: (state: StoredPanel) => void): void {
  try {
    const state = readStored();
    patch(state);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage blocked: the panel still works, it just forgets the picks.
  }
}

/** The game the Play again row marks: the last bot game this device started
 *  anywhere on the site, at a pace the panel has a preset for; else the record
 *  the panel kept before every start path wrote the shared one. */
export function playAgainPick(
  shared: LastBotGame | null,
  legacy: StoredPanel['last'],
): { gameSpecId: string; botId: string; tc: TimeControlId } | null {
  if (!shared) return legacy ?? null;
  const tc = shared.timeControl;
  const preset = tc
    ? LANDING_TIME_PRESETS.find(
        (p) => p.initialMs === tc.initialMs && p.incrementMs === tc.incrementMs,
      )
    : undefined;
  if (!preset) return null;
  return { gameSpecId: shared.gameSpecId, botId: shared.botId, tc: preset.id };
}

function paceKey(pace: PersonPace): string {
  return pace.kind === 'live' ? pace.id : `${pace.days}d`;
}

/** Which of a row's paces it opens on: its own pick while that pick is in the
 *  panel's family, else the family's default (5+5 live, 3 days per move), else
 *  the other family's default for a row that cannot play the family (Xiangqi
 *  Mahjong has no days; rated has none while rated correspondence is held). */
export function personPaceIndex(
  paces: readonly PersonPace[],
  family: PaceFamily,
  pick: string | undefined,
): number {
  const picked = paces.findIndex((p) => p.kind === family && paceKey(p) === pick);
  if (picked >= 0) return picked;
  const day = paces.findIndex((p) => p.kind === 'days' && p.days === DEFAULT_DAYS_PER_MOVE);
  const live = paces.findIndex((p) => p.kind === 'live' && p.id === '5m5');
  const [first, second] = family === 'days' ? [day, live] : [live, day];
  if (first >= 0) return first;
  const anyInFamily = paces.findIndex((p) => p.kind === family);
  if (anyInFamily >= 0) return anyInFamily;
  return second >= 0 ? second : 0;
}

function compactLabel(id: TimeControlId): string {
  return TIME_CONTROLS.find((tc) => tc.id === id)?.label.replace(/\s+/g, '') ?? id;
}

/** A variant's marker thumbnail, as the panel's rows draw it (the phone home's
 *  Play again button reuses it). */
export function playPanelMarker(gameSpecId: string, label: string): HTMLElement {
  return marker(gameSpecId, label);
}

function marker(gameSpecId: string, label: string): HTMLElement {
  const thumb = document.createElement('span');
  thumb.className = 'landing-lobby-seed-thumb pp-thumb';
  thumb.setAttribute('aria-hidden', 'true');
  const miniId = variantMiniIdForGameSpec(gameSpecId as GameSpecId);
  if (miniId) thumb.innerHTML = renderVariantMarker(miniId, { size: 40, label: `${label} marker` });
  return thumb;
}

function button(className: string, text: string): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = className;
  el.textContent = text;
  return el;
}

/** A `‹ value ›` stepper. Arrows hide (keeping their space) when there is only
 *  one value, and disable at the ends. */
function stepper(opts: {
  className: string;
  count: number;
  index: number;
  render: (index: number) => { text: string; tag?: string; sub?: string; named?: boolean };
  onChange: (index: number) => void;
  prevLabel: string;
  nextLabel: string;
}): HTMLElement {
  const wrap = document.createElement('span');
  wrap.className = `pp-step ${opts.className}`;
  if (opts.count <= 1) wrap.classList.add('is-fixed');
  const prev = button('pp-step-btn', '‹');
  prev.setAttribute('aria-label', opts.prevLabel);
  const next = button('pp-step-btn', '›');
  next.setAttribute('aria-label', opts.nextLabel);
  const value = document.createElement('span');
  value.className = 'pp-step-value';
  let index = opts.index;
  const paint = (): void => {
    const { text, tag, sub, named } = opts.render(index);
    const main = document.createElement('span');
    main.className = 'pp-step-main';
    main.textContent = text;
    value.replaceChildren(main);
    // The second line carries the level and the NNUE tag together, so the
    // engine name keeps the whole top line (Brian, 2026-10-03).
    if (sub || tag) {
      const meta = document.createElement('span');
      meta.className = 'pp-step-meta';
      if (sub) {
        const small = document.createElement('small');
        small.className = 'pp-step-sub';
        small.textContent = sub;
        meta.append(small);
      }
      if (tag) {
        const tagEl = document.createElement('span');
        tagEl.className = 'pp-step-tag';
        tagEl.textContent = tag;
        meta.append(tagEl);
      }
      value.append(meta);
    }
    value.classList.toggle('is-named', Boolean(named));
    prev.disabled = index <= 0;
    next.disabled = index >= opts.count - 1;
  };
  const move = (delta: number) => (event: Event) => {
    event.stopPropagation();
    const target = Math.min(opts.count - 1, Math.max(0, index + delta));
    if (target === index) return;
    index = target;
    paint();
    opts.onChange(index);
  };
  prev.addEventListener('click', move(-1));
  next.addEventListener('click', move(1));
  paint();
  wrap.append(prev, value, next);
  return wrap;
}

/** Game spec ids in the panel's row order: the canonical shelf order, the
 *  same as every other variant list. (Until 2026-10-02 the panel sorted by
 *  28-day play, which put every new launch last and kept it there; Brian moved
 *  it to the editorial order so Crazyhouse and Fortress sit side by side.) */
export function orderPanelSpecs(specs: readonly string[]): string[] {
  return [...specs].sort(
    (a, b) =>
      canonicalVariantOrderIndex(a as GameSpecId) - canonicalVariantOrderIndex(b as GameSpecId),
  );
}

/** How many game rows the Play the computer tab shows (decided 2026-12-11).
 *  An "A player is waiting" row takes one of them, so the card keeps one
 *  height; every other game is one click away under All games. Play again is
 *  not a row of its own: it marks the last game's row (#1461). */
export const HOME_GAME_ROWS = 8;

/** The computer tab's default rows, in order (decided 2026-12-13, from new
 *  players per game over the four weeks before; Go and Chinese checkers as the
 *  newest launches). An id the build does not offer (unlaunched, gated, no bot)
 *  is skipped and the next offered game fills its row. */
export const HOME_DEFAULT_ROW_SPECS: readonly GameSpecId[] = [
  JIEQI_SPEC_ID,
  XIANGQI_SPEC_ID,
  GOMOKU_SPEC_ID,
  GO_SPEC_ID,
  CHINESE_CHECKERS_SPEC_ID,
  JUNGLE_SPEC_ID,
  BANQI_SPEC_ID,
  FFQ_BANQI_SPEC_ID,
];

/** The games the computer tab lists, top first: the ones this browser played
 *  most recently, then the defaults, then any other offered game in the
 *  canonical order. Only ids in `offered` (already in canonical order) appear. */
export function homeComputerRows(
  offered: readonly string[],
  recent: readonly string[],
  slots: number = HOME_GAME_ROWS,
): string[] {
  const out: string[] = [];
  for (const id of [...recent, ...HOME_DEFAULT_ROW_SPECS, ...offered]) {
    if (out.length >= slots) break;
    if (offered.includes(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

/** Bot paces a variant can start, slowest last, plus its default. Naming the
 *  rung leaves out a pace that bot cannot play a whole game at (#1484). */
export function panelBotPaces(
  gameSpecId: LandingGameSpecId,
  rung?: LandingBotRung,
): {
  ids: TimeControlId[];
  defaultId: TimeControlId;
} {
  const engineId = rung && rungEngineId(gameSpecId, rung);
  const allowed = allowedTimePresetIds(gameSpecId, false, 'pve', engineId);
  const ids = TIME_CONTROLS.filter((tc) => allowed.has(tc.id)).map((tc) => tc.id);
  const preferred = defaultEngineTimeControl(gameSpecId).id;
  return { ids, defaultId: ids.includes(preferred) ? preferred : (ids.at(-1) ?? preferred) };
}

/** Paces a person can be sought at: the live clocks (rated narrows them), then
 *  days per move for the correspondence variants: casual, or rated where the
 *  variant can be rated by correspondence (correspondenceRatedAvailable). A
 *  correspondence seek needs an account, so a signed-out visitor is offered
 *  the live clocks only. */
export function panelPersonPaces(
  gameSpecId: LandingGameSpecId,
  mode: PersonMode,
  signedIn: boolean,
): PersonPace[] {
  // A casual-only variant has no rated seek, so its row drops out of Rated
  // rather than offering a Find the lobby would refuse.
  if (mode === 'rated' && !landingVariantSupportsRated(gameSpecId)) return [];
  const allowed = allowedTimePresetIds(gameSpecId, mode === 'rated', 'lobby');
  const live: PersonPace[] = TIME_CONTROLS.filter((tc) => allowed.has(tc.id)).map((tc) => ({
    kind: 'live',
    id: tc.id,
  }));
  // Custom comes last, after the slowest clock; rated takes it too, rated in
  // the class its estimated length falls in.
  if (lobbyTakesCustomPace(gameSpecId)) live.push({ kind: 'live', id: CUSTOM_PACE_ID });
  const days: PersonPace[] =
    signedIn &&
    (mode === 'casual' ||
      correspondenceRatedAvailable(gameSpecId, isCorrespondenceRatedModeEnabled())) &&
    correspondenceEnabled() &&
    isCorrespondenceSpecFor(gameSpecId, webVariantOfferedInMenu)
      ? DAYS_PER_MOVE_OPTIONS.map((d) => ({ kind: 'days', days: d }))
      : [];
  return [...live, ...days];
}

/** Every pace the shared bar can offer for one family: the union of the
 *  games' paces, fastest first. */
export function personFamilyPaces(
  specs: readonly LandingGameSpecId[],
  family: PaceFamily,
  mode: PersonMode,
  signedIn: boolean,
): PersonPace[] {
  const seen = new Map<string, PersonPace>();
  for (const gameSpecId of specs)
    for (const pace of panelPersonPaces(gameSpecId, mode, signedIn))
      if (pace.kind === family && !seen.has(paceKey(pace))) seen.set(paceKey(pace), pace);
  const order = (pace: PersonPace): number =>
    pace.kind === 'days'
      ? pace.days
      : pace.id === CUSTOM_PACE_ID
        ? TIME_CONTROLS.length
        : TIME_CONTROLS.findIndex((tc) => tc.id === pace.id);
  return [...seen.values()].sort((a, b) => order(a) - order(b));
}

// A variant name links to its rules page only once the article table says the
// page is live. That table (articles-data with its translations) is most of the
// homepage's script weight, so the homepage loads it after the board and hands
// the lookup over here; until then a name is a plain span, upgraded in place to
// the link when the lookup arrives. Same text and box, so nothing moves. The
// prerendered page already says which names link, so until the lookup lands the
// homepage passes those hrefs on as a hint and the links never drop out.
type ArticleLookup = (slug: string) => Article | undefined;
let articleLookup: ArticleLookup | null = null;
let liveRulesHint: ReadonlySet<string> = new Set();
const namesAwaitingArticles = new Map<HTMLElement, { gameSpecId: string; locale: Locale }>();

function liveRulesHref(gameSpecId: string): string | null {
  const href = rulesHrefForGameSpec(gameSpecId);
  if (!href) return null;
  if (!articleLookup) return liveRulesHint.has(href) ? href : null;
  const article = articleLookup(href.slice('/rules/'.length));
  // Playtest flags and local draft previews never publish a homepage link.
  return article?.kind === 'rules' && articleIsLive(article) ? href : null;
}

function linkGameName(name: HTMLElement, href: string, locale: Locale): HTMLAnchorElement {
  const link = document.createElement('a');
  for (const attr of [...name.attributes]) link.setAttribute(attr.name, attr.value);
  link.href = localizedHref(href, locale);
  link.classList.add('pp-rules-link');
  link.append(...name.childNodes);
  name.replaceWith(link);
  return link;
}

/** The rules hrefs (unlocalized, `/rules/<slug>`) the prerendered panel linked. */
export function setPlayPanelRulesHint(hrefs: Iterable<string>): void {
  liveRulesHint = new Set(hrefs);
}

/** Hands the panel the article lookup; names already drawn become rules links. */
export function setPlayPanelArticleLookup(lookup: ArticleLookup): void {
  articleLookup = lookup;
  const waiting = [...namesAwaitingArticles];
  namesAwaitingArticles.clear();
  for (const [name, { gameSpecId, locale }] of waiting) {
    const href = liveRulesHref(gameSpecId);
    if (href) linkGameName(name, href, locale);
  }
}

export function buildPlayPanel(
  locale: Locale = currentLocale(),
  options: {
    hydrate?: boolean;
    /** The signed-in player's correspondence games on their move, for the Correspondence tab. */
    yourMove?: YourMoveFeed;
    /** The tab to open on, when it is not the stored one: a rebuild after an
     *  in-place sign-in keeps the player where they were. */
    initialTab?: PanelTab;
    /** The playable engines the All games row hands the setup window (the
     *  homepage's live roster once it lands; the built-in fallback until then). */
    engines?: () => PlayableEngine[];
  } = {},
): HTMLElement {
  const stored = readStored();
  const signedIn = isLikelySignedIn();
  let ratedAvailable = isRatedModeEnabled();
  // Correspondence is never the opening tab, not even with games on your move
  // (as the Your move tab before it): its content loads after first paint. A
  // stored tab other than Play a person (an old 'moves') opens the computer.
  let tab: PanelTab = stored.tab === 'person' ? 'person' : 'computer';
  let mode: PersonMode = stored.mode === 'rated' && signedIn && ratedAvailable ? 'rated' : 'casual';
  let openRequests: OpenLobbyRequest[] = [];
  let corrSeeks: LobbyCorrespondenceSeek[] = [];
  let playingBySpec: Record<string, number> = {};
  let searching: (() => void) | null = null;
  // The seek this tab is sitting in. The open-seek feed lists it anonymously
  // like anyone else's, so without this the panel offers you your own game.
  let ownSeek: {
    gameSpecId: string;
    initialMs: number;
    incrementMs: number;
    rated: boolean;
  } | null = null;
  const othersRequests = (): OpenLobbyRequest[] => {
    const offered = openRequests.filter((r) =>
      variants.some((v) => v.gameSpecId === (r.gameSpecId ?? DARK_CHESS_SPEC_ID)),
    );
    if (!ownSeek) return offered;
    const own = ownSeek;
    let skipped = false;
    return offered.filter((r) => {
      const mine =
        !skipped &&
        (r.gameSpecId ?? 'dark-chess') === own.gameSpecId &&
        r.timeControl.initialMs === own.initialMs &&
        r.timeControl.incrementMs === own.incrementMs &&
        (r.rated ?? true) === own.rated;
      if (mine) skipped = true;
      return !mine;
    });
  };

  const variants = enabledLandingVariantGameSpecs('pvp', locale).filter(
    ({ gameSpecId }) =>
      isPublicGameSpec(gameSpecId) && !HOMEPAGE_HERO_EXCLUDED_GAME_SPEC_IDS.includes(gameSpecId),
  );
  const labelFor = (id: string): string =>
    variants.find((v) => v.gameSpecId === id)?.label ??
    variantLabelForGameSpec(id as LandingGameSpecId, locale);
  const gameName = (gameSpecId: string, label: string): HTMLElement => {
    const href = liveRulesHref(gameSpecId);
    const name = href ? document.createElement('a') : document.createElement('span');
    name.className = 'pp-name';
    if (name instanceof HTMLAnchorElement && href) {
      name.href = localizedHref(href, locale);
      name.classList.add('pp-rules-link');
    }
    const labelText = document.createElement('span');
    labelText.className = 'pp-name-label';
    labelText.textContent = label;
    name.append(labelText);
    if (!href && !articleLookup && rulesHrefForGameSpec(gameSpecId)) {
      namesAwaitingArticles.set(name, { gameSpecId, locale });
    }
    return name;
  };
  const ordered = (): LandingGameSpecId[] =>
    orderPanelSpecs(variants.map((v) => v.gameSpecId)) as LandingGameSpecId[];
  // A returning player's last game leads both lists (#1215; the computer list
  // from 2026-11-17); every pace lookup keeps the canonical order.
  const lastPlayed = lastPlayedVariant();
  const recentlyPlayed = recentlyPlayedVariants();
  const orderedLastFirst = (): LandingGameSpecId[] =>
    withLastPlayedFirst(
      ordered().map((gameSpecId) => ({ gameSpecId })),
      lastPlayed,
    ).map(({ gameSpecId }) => gameSpecId);

  const board = document.createElement('section');
  board.className = 'landing-lobby-board pp-board';
  board.setAttribute('aria-label', t('play.startPlaying', {}, locale));

  // Sign in over the page (#1321). A success rebuilds this panel in place, on
  // the tab the player is on, from the picks it already stores (plus any the
  // entry adds, Rated for the rated toggle), now drawn for a signed-in player.
  // The old board's poll stops itself once it is out of the document.
  const signInHere = (
    source: InlineAuthSource,
    fallbackHref: string,
    patch?: (state: StoredPanel) => void,
  ): void => {
    openInlineSignIn({
      source,
      fallbackHref,
      locale,
      onSignedIn: () => {
        if (!board.isConnected) return;
        if (patch) writeStored(patch);
        board.replaceWith(buildPlayPanel(locale, { ...options, initialTab: tab }));
      },
    });
  };

  // ── Tabs ──
  const tabBar = document.createElement('div');
  tabBar.className = 'pp-tabs';
  tabBar.setAttribute('role', 'tablist');
  const computerTab = button('pp-tab', t('lobby.panelTabComputer', {}, locale));
  const personTab = button('pp-tab', t('lobby.panelTabPerson', {}, locale));
  const badge = document.createElement('span');
  badge.className = 'pp-badge';
  badge.hidden = true;
  personTab.append(badge);
  // Correspondence (2026-12-02, lichess's tab of the same name): the open
  // days-per-move seeks, for everyone, signed in or not. Present whenever the
  // build offers correspondence; the server's own "off" shows inside the tab.
  // It took in the Your move tab the same day: its badge counts your games on
  // your move, and their cards lead the tab's row.
  const corrTab = button('pp-tab pp-tab-corr', t('lobby.tabCorrespondence', {}, locale));
  corrTab.hidden = !correspondenceEnabled();
  const corrBadge = document.createElement('span');
  corrBadge.className = 'pp-badge';
  corrBadge.hidden = true;
  corrTab.append(corrBadge);
  for (const el of [computerTab, personTab, corrTab]) el.setAttribute('role', 'tab');
  tabBar.append(computerTab, personTab, corrTab);

  const card = document.createElement('div');
  card.className = 'landing-lobby-card pp-card';
  const computerView = document.createElement('div');
  computerView.className = 'pp-view pp-view-computer';
  computerView.setAttribute('role', 'tabpanel');
  const personView = document.createElement('div');
  personView.className = 'pp-view pp-view-person';
  personView.setAttribute('role', 'tabpanel');
  // Laid over the covered computer view like the other tabs, so it takes the
  // panel's height and switching to it never moves the page.
  const corrView = document.createElement('div');
  corrView.className = 'pp-view pp-view-corr';
  corrView.setAttribute('role', 'tabpanel');
  corrView.hidden = true;
  // The /correspondence page's own pieces (2026-12-02): its Your move cards,
  // then its Open seeks cards with Accept, one row of them, and under them its New seek button and
  // start-form dialog (signed out, New seek signs in first). The page's code
  // loads the first time the tab opens (correspondence.ts).
  const corrList = document.createElement('div');
  corrList.className = 'pp-corr-list';
  const corrFoot = document.createElement('div');
  corrFoot.className = 'pp-corr-foot';
  corrView.append(corrList, corrFoot);
  card.append(computerView, personView, corrView);
  board.append(tabBar, card);
  // Set once the panel hydrates: opening the tab fetches the seeks at once.
  let onCorrespondenceOpen: (() => void) | null = null;
  let corrFeed: LobbyCorrespondenceFeed | null = null;
  let corrPage: typeof import('./correspondence.js') | null = null;
  let corrPageLoading = false;
  // One link to /correspondence in the bar: "See all N seeks" while the row
  // leaves seeks out, else (signed in) your games there; signed out with
  // nothing left out it is not shown.
  let yourMoveGames: CorrespondenceGame[] = [];
  // The public feed's boards for those cards, fetched once per games update.
  let yourMoveBoards: Map<string, CurrentGame> | null = null;
  let yourMoveBoardsLoading = false;
  const corrLink = document.createElement('a');
  corrLink.className = 'pp-corr-link';
  corrLink.href = localizedHref('/correspondence', locale);
  // One row of cards, no scroll inside the panel (2026-12-02): as many as the
  // grid has columns at the panel's width, re-counted when the panel resizes.
  // Cards are as tall as they are wide, so a row too tall for the panel (a
  // width just short of one more column) takes one more, narrower, column, at
  // most one past the grid's own count and never under the readable minimum
  // (CORR_CARD_MIN_READABLE_PX). Still too tall: the grid's own count, with
  // the cards' lower text clamped to one line (.is-tight). A panel taller than
  // the row takes fewer, bigger cards instead (CORR_MIN_COLUMNS).
  let corrPerRow: number | null = null;
  const fitCorrespondenceRow = (): void => {
    const grid = corrList.querySelector<HTMLElement>('.correspondence-grid');
    const children = grid
      ? [...grid.children].filter((el): el is HTMLElement => el instanceof HTMLElement)
      : [];
    // With games on your move the grid opens with two headings, Your move and
    // Open seeks (correspondence.ts): not cards, so not counted in the row.
    const isHead = (el: HTMLElement): boolean =>
      el.classList.contains('correspondence-section-head');
    const cards = children.filter((el) => !isHead(el));
    const [movesHead, seeksHead] = children.filter(isHead);
    const moveCount = cards.filter((el) => el.classList.contains('is-your-move')).length;
    const showRow = (count: number | null): void => {
      cards.forEach((card, i) => {
        card.hidden = count !== null && i >= count;
      });
      // Each heading spans its own cards. Open seeks goes when none shows, and
      // Your move then takes the whole line, so no card moves up beside it.
      const moves = count === null ? moveCount : Math.min(moveCount, count);
      const seeksShow = seeksHead !== undefined && (count === null || moves < count);
      if (movesHead) movesHead.style.gridColumn = `1 / ${seeksShow ? `span ${moves}` : '-1'}`;
      if (seeksHead) {
        seeksHead.hidden = !seeksShow;
        seeksHead.style.gridColumn = `${moves + 1} / -1`;
      }
    };
    const overflows = (): boolean => corrList.scrollHeight > corrList.clientHeight;
    corrList.classList.remove('is-tight');
    if (grid) grid.style.gridTemplateColumns = '';
    // A heading still spanning the last count would add columns of its own.
    for (const head of [movesHead, seeksHead]) if (head) head.style.gridColumn = '';
    // Unmeasured (the tab is hidden): keep the last count.
    const natural = grid ? gridColumnCount(grid) : null;
    let perRow = natural || corrPerRow;
    showRow(perRow);
    if (grid && natural !== null && overflows()) {
      const wider = natural + 1;
      const cardWidth = (grid.clientWidth - CORR_GRID_GAP_PX * (wider - 1)) / wider;
      if (cardWidth >= CORR_CARD_MIN_READABLE_PX) {
        grid.style.gridTemplateColumns = `repeat(${wider}, minmax(0, 1fr))`;
        perRow = wider;
        showRow(perRow);
      }
      if (overflows()) {
        grid.style.gridTemplateColumns = '';
        perRow = natural;
        showRow(perRow);
        corrList.classList.add('is-tight');
      }
    } else if (
      grid &&
      natural !== null &&
      natural > CORR_MIN_COLUMNS &&
      corrList.clientHeight > 0
    ) {
      // Room to spare under the row: fewer, bigger cards, the fewest that
      // still fit the panel's height, never under CORR_MIN_COLUMNS.
      for (let fewer = natural - 1; fewer >= CORR_MIN_COLUMNS; fewer -= 1) {
        grid.style.gridTemplateColumns = `repeat(${fewer}, minmax(0, 1fr))`;
        showRow(fewer);
        if (overflows()) break;
        perRow = fewer;
      }
      grid.style.gridTemplateColumns =
        perRow === natural ? '' : `repeat(${perRow}, minmax(0, 1fr))`;
      showRow(perRow);
    }
    corrPerRow = perRow;
    // Your move cards come first, so a hidden seek is any past the row. One
    // seek left out keeps the your-games link ("See all 1 seeks" reads wrong,
    // and the page lists it too).
    // Greyed standing host seeks are shown but not counted.
    const seekCount = cards.filter(
      (el) => el.classList.contains('is-seek') && !el.classList.contains('is-unavailable'),
    ).length;
    const seeksLeftOut = perRow !== null && cards.length > perRow && seekCount > 1;
    corrLink.textContent = seeksLeftOut
      ? t('lobby.corrSeeAllSeeks', { count: seekCount }, locale)
      : t('lobby.corrYourGames', {}, locale);
    corrLink.hidden = !seeksLeftOut && !signedIn;
  };
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      if (!corrView.hidden) fitCorrespondenceRow();
    }).observe(corrList);
  }
  const paintCorrespondence = (): void => {
    if (!corrPage || !corrFeed) return;
    const page = corrPage;
    if (yourMoveGames.length > 0 && !yourMoveBoards && !yourMoveBoardsLoading) {
      yourMoveBoardsLoading = true;
      const games = yourMoveGames;
      void page
        .fetchCurrentGames()
        .catch(() => new Map<string, CurrentGame>())
        .then((boards) => {
          yourMoveBoardsLoading = false;
          if (games !== yourMoveGames) return;
          yourMoveBoards = boards;
          paintCorrespondence();
        });
    }
    page.renderSharedOpenSeeks(corrList, corrFeed, {
      signedIn,
      surface: 'home',
      yourMove: { games: yourMoveGames, current: yourMoveBoards ?? new Map() },
    });
    corrFoot.hidden = corrFeed.status === 'disabled' && yourMoveGames.length === 0;
    fitCorrespondenceRow();
  };
  const loadCorrespondencePage = (): void => {
    if (corrPage || corrPageLoading) return;
    corrPageLoading = true;
    void import('./correspondence.js')
      .then((page) => {
        corrPage = page;
        if (signedIn) {
          // The page's form; a posted seek closes the dialog and goes to the
          // /correspondence page, where your seek is listed (2026-12-02). The
          // page itself keeps the dialog's own close.
          const launcher = page.buildSeekLauncher({
            onPosted: (posted) => {
              posted.close();
              navigateFromLanding(localizedHref('/correspondence', locale));
            },
            surface: 'home',
          });
          corrFoot.append(launcher.button, corrLink, launcher.dialog);
        } else {
          // Signed out, the same New seek, as a sign-in that comes back to
          // /correspondence with its post dialog open (?new=1, 2026-12-02).
          const newSeek = document.createElement('a');
          newSeek.className = 'correspondence-btn';
          newSeek.href = loginHrefWithReferrer(
            localizedHref(`/correspondence?${CORRESPONDENCE_NEW_SEEK_PARAM}=1`, locale),
            locale,
            'correspondence',
          );
          newSeek.textContent = t('correspondence.seekTileButton', {}, locale);
          newSeek.addEventListener('click', (event) => {
            if (!isPlainLinkClick(event)) return;
            event.preventDefault();
            signInHere('correspondence', newSeek.href);
          });
          corrFoot.append(newSeek, corrLink);
        }
        paintCorrespondence();
      })
      .catch(() => {
        corrPageLoading = false;
      });
  };

  const selectTab = (next: PanelTab, user: boolean): void => {
    const opened = next === 'correspondence' && tab !== 'correspondence';
    tab = next;
    for (const [el, id] of [
      [computerTab, 'computer'],
      [personTab, 'person'],
      [corrTab, 'correspondence'],
    ] as const) {
      el.classList.toggle('is-active', next === id);
      el.setAttribute('aria-selected', String(next === id));
    }
    // The computer view is covered, not hidden: it stays in flow so the person
    // tab gets its exact height (the site's [hidden] rule is display:none
    // !important). inert keeps the covered rows out of focus and the a11y tree.
    computerView.classList.toggle('is-covered', next !== 'computer');
    computerView.inert = next !== 'computer';
    personView.hidden = next !== 'person';
    corrView.hidden = next !== 'correspondence';
    if (opened) {
      loadCorrespondencePage();
      onCorrespondenceOpen?.();
    }
    if (user) {
      // Correspondence is not remembered: the next visit opens where it did
      // before, on a tab whose content is there at first paint.
      if (next !== 'correspondence')
        writeStored((s) => {
          s.tab = next;
        });
      track('play_panel_tab', { tab: next });
    }
  };
  computerTab.addEventListener('click', () => selectTab('computer', true));
  personTab.addEventListener('click', () => selectTab('person', true));
  corrTab.addEventListener('click', () => selectTab('correspondence', true));

  const renderYourMove = (games: readonly CorrespondenceGame[]): void => {
    yourMoveGames = yourMoveGamesInOrder(games);
    yourMoveBoards = null;
    corrBadge.hidden = yourMoveGames.length === 0;
    corrBadge.textContent = yourMoveGames.length > 0 ? String(yourMoveGames.length) : '';
    paintCorrespondence();
  };
  options.yourMove?.subscribe(board, renderYourMove);

  // ── Play the computer ──
  const featureSlot = document.createElement('div');
  featureSlot.className = 'pp-features';
  const botRows = document.createElement('div');
  botRows.className = 'pp-scroll';
  // Every game, as tiles, in the Play a game window (decided 2026-12-11): the
  // list above holds eight, so this row is how the rest are reached.
  const allGames = button('pp-all-games', t('lobby.panelAllGames', {}, locale));
  // The window's setup_dialog_opened event names this row as its source.
  allGames.addEventListener('click', () => {
    openAllGamesSetupDialog(options.engines?.() ?? [], locale);
  });
  computerView.append(featureSlot, botRows, allGames);

  const botState = new Map<
    string,
    { ladder: readonly LandingBotRung[]; at: number; tc: TimeControlId }
  >();
  const playingEls = new Map<string, HTMLElement>();
  // What GET /api/bots says each variant can seat; gated rungs (KataGo) wait for
  // it, so a box without the engine never offers a bot that cannot move.
  let playableBots = new Map<string, ReadonlySet<string>>();
  let playableEngines: ReadonlySet<string> = new Set();
  // Public TK must paint without waiting for the network, including in the
  // prerender. Levels 1-7 need no net; an explicit live list replaces this
  // fallback (even when empty), while a missing list or failed fetch keeps it.
  let threeKingdomsBanqiEngineIds: ReadonlySet<string> = new Set(
    threeKingdomsBanqiEngineOptions()?.map((engine) => engine.id) ??
      (threeKingdomsBanqiEnabled()
        ? Array.from({ length: 7 }, (_, i) => `misty-three-kingdoms-banqi-level-${i + 1}`)
        : []),
  );
  // Fanfanqi's tiers come only from the runtime roster, which answers after the
  // first paint (a minute late on a slow line). Until it does, its row paints
  // at full size with Play disabled, so the panel never grows a row under the
  // reader; the roster then enables Play, or drops the row when it lists no
  // tier or fails. The prerender bakes the same pending row.
  let ffqRosterPending = ffqBanqiOffered() && ffqBanqiEngineOptions() === undefined;
  let ffqPendingPlay: HTMLButtonElement | null = null;
  const ffqRowPending = (): boolean => ffqRosterPending && ffqBanqiEngineOptions() === undefined;
  const ladderFor = (gameSpecId: string): readonly LandingBotRung[] =>
    landingBotLadder(
      gameSpecId,
      playableBots.get(gameSpecId),
      gameSpecId === THREE_KINGDOMS_BANQI_SPEC_ID
        ? threeKingdomsBanqiEngineIds
        : gameSpecId === FFQ_BANQI_SPEC_ID && ffqRowPending()
          ? new Set(FFQ_BANQI_LADDER.map((rung) => rung.id))
          : new Set([
              ...playableEngines,
              ...(ffqBanqiEngineOptions() ?? []).map((engine) => engine.id),
            ]),
    );
  const sameLadder = (a: readonly LandingBotRung[], b: readonly LandingBotRung[]): boolean =>
    a.length === b.length &&
    a.every((rung, i) => rung.botId === b[i]?.botId && rung.engineId === b[i]?.engineId);

  const botRequest = (gameSpecId: string): BotPlayRequest => {
    const state = botState.get(gameSpecId)!;
    const preset = LANDING_TIME_PRESETS.find((p) => p.id === state.tc);
    return {
      ...state.ladder[state.at]!,
      gameSpecId,
      ...(preset
        ? { timeControl: { initialMs: preset.initialMs, incrementMs: preset.incrementMs } }
        : {}),
      preferredColor: 'random',
    };
  };
  // A game earns a row when it can seat a bot at a pace the panel offers.
  const botRowOffered = (gameSpecId: LandingGameSpecId): boolean => {
    const rosterPending = gameSpecId === FFQ_BANQI_SPEC_ID && ffqRowPending();
    if (
      !rosterPending &&
      gameSpecId !== THREE_KINGDOMS_BANQI_SPEC_ID &&
      !landingVariantSupportsPve(gameSpecId)
    )
      return false;
    return ladderFor(gameSpecId).length > 0 && panelBotPaces(gameSpecId).ids.length > 0;
  };
  // The last bot game, when its row can start it again as it was: the variant
  // has a row, its bot is on that row's ladder and its pace is one the row
  // steps through. Its row leads the list and carries Play again (#1461).
  const playAgainTarget = (): {
    gameSpecId: LandingGameSpecId;
    botId: string;
    tc: TimeControlId;
  } | null => {
    const last = playAgainPick(lastBotGame(), readStored().last);
    if (!last) return null;
    const gameSpecId = last.gameSpecId as LandingGameSpecId;
    if (!variants.some((v) => v.gameSpecId === gameSpecId) || !botRowOffered(gameSpecId))
      return null;
    const ladder = ladderFor(gameSpecId);
    const rung = ladder[landingBotLadderIndex(ladder, last.botId)];
    if (!rung || !panelBotPaces(gameSpecId, rung).ids.includes(last.tc)) return null;
    return { gameSpecId, botId: last.botId, tc: last.tc };
  };
  // Rows whose steppers the player moved in this panel: the Play again row
  // stops snapping back to the last game once its own steppers are touched.
  const steppedRows = new Set<string>();
  // Eight rows, recent games first (decided 2026-12-11). A waiting row above
  // takes the last one's place, so the list never pushes the card taller.
  const fitBotRows = (): void => {
    const room = Math.max(0, HOME_GAME_ROWS - featureSlot.childElementCount);
    Array.from(botRows.children).forEach((row, i) => {
      (row as HTMLElement).hidden = i >= room;
    });
  };
  const renderBotRows = (): void => {
    botRows.replaceChildren();
    playingEls.clear();
    const offered = ordered().filter(botRowOffered);
    const again = playAgainTarget();
    // The last bot game and the recent list are separate records, so the
    // last game is put first here rather than trusted to lead `recent`.
    const recent = again ? [again.gameSpecId, ...recentlyPlayed] : recentlyPlayed;
    for (const id of homeComputerRows(offered, recent)) {
      const gameSpecId = id as LandingGameSpecId;
      const rosterPending = gameSpecId === FFQ_BANQI_SPEC_ID && ffqRowPending();
      const ladder = ladderFor(gameSpecId);
      const paces = panelBotPaces(gameSpecId);
      const label = labelFor(gameSpecId);
      const isAgain = again?.gameSpecId === gameSpecId;
      let state = botState.get(gameSpecId);
      // A ladder that grew when the roster arrived re-resolves the pick from
      // what is stored now, so a remembered KataGo comes back once it is offered.
      if (!state || !sameLadder(state.ladder, ladder)) {
        const saved = state ? readStored().bots?.[gameSpecId] : stored.bots?.[gameSpecId];
        const fromPanel = landingBotLadderIndex(ladder, saved?.botId);
        const fromMemory = landingBotLadderIndex(ladder, rememberedPveEngine(gameSpecId));
        const setupDefault = ladder.some((rung) => rung.engineId)
          ? landingBotLadderIndex(
              ladder,
              webVariantTenantForSpecId(gameSpecId)?.landing?.defaultEngineId ??
                (gameSpecId === THREE_KINGDOMS_BANQI_SPEC_ID
                  ? 'misty-three-kingdoms-banqi-level-4'
                  : undefined),
            )
          : -1;
        const policy = landingBotLadderIndex(
          ladder,
          landingBotOffer(gameSpecId, {
            rememberedXiangqiBotId: rememberedPveEngine(gameSpecId),
            rememberedJieqiBotId: rememberedPveEngine(gameSpecId),
          })?.botId,
        );
        let at = [fromPanel, fromMemory, setupDefault, policy, 0].find((i) => i >= 0) ?? 0;
        let tc =
          state?.tc ?? (saved?.tc && paces.ids.includes(saved.tc) ? saved.tc : paces.defaultId);
        // The Play again row opens on the last game's bot and pace, over the
        // panel's own pick for the variant, until the player steps it.
        if (again && isAgain && !steppedRows.has(gameSpecId)) {
          at = landingBotLadderIndex(ladder, again.botId);
          tc = again.tc;
        }
        state = { ladder, at, tc };
        botState.set(gameSpecId, state);
      }
      const current = state;
      // Play on the Play again row reports as Play again while its steppers
      // still show the last game; stepped away, it is an ordinary row start.
      const showsLastGame = (): boolean =>
        !!again &&
        isAgain &&
        current.at === landingBotLadderIndex(current.ladder, again.botId) &&
        current.tc === again.tc;

      const row = document.createElement('div');
      row.className = isAgain ? 'pp-row pp-row-bot pp-row-again' : 'pp-row pp-row-bot';
      row.dataset.gameSpec = gameSpecId;

      const name = gameName(gameSpecId, label);
      if (isAgain) {
        // The kicker takes the count's line, so the row keeps its height.
        const kicker = document.createElement('span');
        kicker.className = 'pp-kicker';
        kicker.textContent = t('lobby.panelPlayAgain', {}, locale);
        name.prepend(kicker);
      }
      // The live count sits on its own line under the label: inline, a long
      // name (Crazyhouse Xiangqi) ellipsised it out of sight.
      const playing = document.createElement('em');
      playing.className = 'pp-playing';
      name.append(playing);
      playingEls.set(gameSpecId, playing);

      const save = (): void =>
        writeStored((s) => {
          s.bots ??= {};
          const rung = current.ladder[current.at]!;
          s.bots[gameSpecId] = { botId: rung.engineId ?? rung.botId, tc: current.tc };
        });
      const levelStep = stepper({
        className: 'pp-step-level',
        count: ladder.length,
        index: current.at,
        render: (i) => {
          const rung = ladder[i]!;
          // One grammar on every row (Brian, 2026-10-02): the top line is
          // always the engine; the second line is the level (only for an
          // engine that has levels) and a net tag on the rungs that play on
          // one (NNUE, or the general tag for KataGo's ResNet). Names stay
          // plain: gold in this panel means a person.
          const tag =
            rung.net === 'nnue'
              ? 'NNUE'
              : rung.net === 'neural'
                ? t('lobby.panelNeuralNet', {}, locale)
                : undefined;
          return rung.level === null
            ? { text: rung.name, ...(tag ? { tag } : {}) }
            : {
                text: rung.engine,
                ...(tag ? { tag } : {}),
                sub: t('lobby.panelLevel', { level: rung.level }, locale),
              };
        },
        onChange: (i) => {
          current.at = i;
          steppedRows.add(gameSpecId);
          const next = buildClockStep();
          clockStep.replaceWith(next);
          clockStep = next;
          save();
        },
        prevLabel: t('lobby.panelEasier', {}, locale),
        nextLabel: t('lobby.panelHarder', {}, locale),
      });
      // The clocks this level can play. A pick it cannot moves to the next slower
      // one, so the row never shows a pace the server would refuse (#1484).
      const buildClockStep = (): HTMLElement => {
        const { ids, defaultId } = panelBotPaces(gameSpecId, current.ladder[current.at]);
        if (!ids.includes(current.tc)) {
          const picked = paces.ids.indexOf(current.tc);
          current.tc = ids.find((id) => paces.ids.indexOf(id) > picked) ?? defaultId;
        }
        return stepper({
          className: 'pp-step-clock',
          count: ids.length,
          index: Math.max(0, ids.indexOf(current.tc)),
          render: (i) => ({ text: compactLabel(ids[i]!) }),
          onChange: (i) => {
            current.tc = ids[i]!;
            steppedRows.add(gameSpecId);
            save();
          },
          prevLabel: t('lobby.panelFaster', {}, locale),
          nextLabel: t('lobby.panelSlower', {}, locale),
        });
      };
      let clockStep = buildClockStep();

      const play = button('pp-act', `▶ ${t('lobby.panelPlay', {}, locale)}`);
      play.setAttribute('aria-label', `${t('play.playEngine', {}, locale)}: ${label}`);
      // bindBotPlayControl reads `source` once the room exists, after it has
      // asked for the request, so the request callback can settle it.
      const playOpts: { pendingLabel: string; errorLabel: string; source: GameStartSource } = {
        pendingLabel: t('lobby.botStarting', {}, locale),
        errorLabel: t('lobby.botStartFailed', {}, locale),
        source: 'panel-bot',
      };
      bindBotPlayControl(
        play,
        () => {
          playOpts.source = showsLastGame() ? 'panel-play-again' : 'panel-bot';
          return botRequest(gameSpecId);
        },
        playOpts,
      );
      if (rosterPending) {
        play.disabled = true;
        ffqPendingPlay = play;
      }
      // Only Play starts the game (Brian, 2026-10-02): a whole-row click turned
      // a near miss on a stepper into a game nobody asked for.

      row.append(marker(gameSpecId, label), name, levelStep, clockStep, play);
      botRows.append(row);
    }
    fitBotRows();
    paintPlaying();
  };

  const paintPlaying = (): void => {
    for (const [gameSpecId, el] of playingEls) {
      const count = playingBySpec[gameSpecId] ?? 0;
      el.textContent = count > 0 ? t('lobby.panelPlayingCount', { count }, locale) : '';
    }
  };

  const featureRow = (opts: {
    gameSpecId: string;
    kicker: string;
    title: string;
    detail: string;
    action: HTMLButtonElement;
  }): HTMLElement => {
    const row = document.createElement('div');
    row.className = 'pp-feature pp-feature-waiting';
    const text = document.createElement('div');
    text.className = 'pp-feature-text';
    const kicker = document.createElement('span');
    kicker.className = 'pp-kicker';
    kicker.textContent = opts.kicker;
    const title = document.createElement('span');
    title.className = 'pp-feature-title';
    title.textContent = opts.title;
    const detail = document.createElement('small');
    detail.textContent = ` · ${opts.detail}`;
    title.append(detail);
    text.append(kicker, title);
    row.append(marker(opts.gameSpecId, labelFor(opts.gameSpecId)), text, opts.action);
    return row;
  };

  const visibleRequests = (): OpenLobbyRequest[] =>
    othersRequests().filter((r) => r.rated === false || (signedIn && ratedAvailable));

  // Every open game someone else posted that this viewer can take, in either
  // mode: the Play a person badge counts exactly these and the open games list
  // shows each of them, so a count never points at nothing. A signed-out Join
  // on a correspondence seek signs in first, and says so on the control.
  const joinableOffers = (): { live: OpenLobbyRequest[]; corr: LobbyCorrespondenceSeek[] } => ({
    live: visibleRequests(),
    corr: corrSeeks.filter(
      (s) => !s.isMine && !s.isHostStanding && (s.rated !== true || ratedAvailable),
    ),
  });

  // The one row above the game list: a player waiting for an opponent. Play
  // again has no row here; it marks the last game's row (renderBotRows).
  const renderFeatures = (): void => {
    const rows: HTMLElement[] = [];
    const waiting = visibleRequests()[0];
    if (waiting) {
      rows.push(waitingFeature(waiting));
      noteSeekPromptShown(waiting);
    }
    featureSlot.replaceChildren(...rows);
    fitBotRows();
  };

  // The "A player is waiting" row is the play panel's seek prompt (#1194): for
  // a casual jieqi or xiangqi seek it reports shown and accepted like the bot
  // setup line does, so the two surfaces read as one funnel. The public lobby
  // list carries no seek id, so a row counts once per variant and clock.
  const shownSeekPrompts = new Set<string>();
  const seekPromptProps = (request: OpenLobbyRequest): Record<string, unknown> | null => {
    const gameSpecId = request.gameSpecId ?? DARK_CHESS_SPEC_ID;
    if (request.rated !== false || !isSeekPromptGameSpec(gameSpecId)) return null;
    return { surface: 'play-panel', gameSpecId, ...request.timeControl };
  };
  const noteSeekPromptShown = (request: OpenLobbyRequest): void => {
    const props = seekPromptProps(request);
    if (!props) return;
    const key = `${props.gameSpecId}:${request.timeControl.initialMs}+${request.timeControl.incrementMs}`;
    if (shownSeekPrompts.has(key)) return;
    shownSeekPrompts.add(key);
    track('lobby_seek_prompt_shown', props);
  };

  // Joins in flight or showing their notice; while any is, the lobby refresh
  // keeps its data but leaves the waiting row and offer chips as drawn.
  let lobbyRedrawHolds = 0;
  const holdLobbyRedraw = (): (() => void) => {
    lobbyRedrawHolds += 1;
    let held = true;
    const release = (): void => {
      if (!held) return;
      held = false;
      window.clearTimeout(cap);
      lobbyRedrawHolds -= 1;
      if (lobbyRedrawHolds > 0 || !board.isConnected) return;
      renderFeatures();
      renderOffers();
    };
    // A join that never answers must not freeze the list.
    const cap = window.setTimeout(release, LOBBY_REDRAW_HOLD_CAP_MS);
    return release;
  };

  const joinRequest = (
    request: OpenLobbyRequest,
    join: HTMLButtonElement,
    source: 'panel-waiting' | 'panel-offer',
  ): void => {
    const status = document.createElement('span');
    // The 3 s lobby refresh rebuilds this row from the server's list. A join
    // that lost the race to a cancel finds the seek gone, so the refresh would
    // delete the row and its "taken" notice with it: hold the redraw until the
    // notice has been read (or the join failed), then redraw from fresh data.
    const release = holdLobbyRedraw();
    joinLobbyFromPlay(
      join,
      {
        gameSpecId: (request.gameSpecId ?? 'dark-chess') as LandingGameSpecId,
        rated: request.rated ?? true,
        timeControl: request.timeControl,
        preferredColor: 'random',
      },
      status,
      locale,
      undefined,
      {
        startSource: source,
        onMatched: () => {
          const props = seekPromptProps(request);
          if (source === 'panel-waiting' && props) track('lobby_seek_prompt_accepted', props);
        },
        onNoInstantMatch: () => {
          join.textContent = t('play.offerTaken', {}, locale);
          window.setTimeout(() => {
            join.disabled = false;
            join.textContent = t('play.join', {}, locale);
            release();
          }, OFFER_TAKEN_NOTICE_MS);
        },
        // The status line is detached, so the error goes on a line of its own
        // in the row's text, which the held redraw keeps until it is read.
        onError: (message) => {
          const notice = document.createElement('span');
          notice.className = 'pp-join-error';
          notice.setAttribute('role', 'alert');
          notice.textContent = message;
          join.parentElement?.querySelector('.pp-feature-text, .pp-tile-text')?.append(notice);
          window.setTimeout(() => {
            notice.remove();
            release();
          }, LOBBY_JOIN_ERROR_MS);
        },
      },
    );
  };

  const waitingFeature = (request: OpenLobbyRequest): HTMLElement => {
    const gameSpecId = request.gameSpecId ?? 'dark-chess';
    const join = button('pp-act pp-act-join', t('play.join', {}, locale));
    join.addEventListener('click', () => joinRequest(request, join, 'panel-waiting'));
    const clock = formatClock(request.timeControl);
    const modeLabel =
      request.rated === false ? t('play.casual', {}, locale) : t('play.rated', {}, locale);
    return featureRow({
      gameSpecId,
      kicker: t('lobby.panelPlayerWaiting', {}, locale),
      title: `${labelFor(gameSpecId)} · ${clock}`,
      detail: modeLabel,
      action: join,
    });
  };

  // ── Play a person ──
  // One control row (2026-11-17): Casual/Rated, Live/Days per move and the
  // clock, each at one button height; what the row cannot say (sign in, which
  // clocks rate) rides the Start one heading below it, so the bar costs one
  // line instead of two.
  const modeSwitch = document.createElement('span');
  modeSwitch.className = 'pp-mode';
  const casualBtn = button('pp-mode-btn', t('play.casual', {}, locale));
  const ratedBtn = button('pp-mode-btn', t('play.rated', {}, locale));
  modeSwitch.append(casualBtn, ratedBtn);
  const note = document.createElement('span');
  note.className = 'pp-note';
  const modeSlot = document.createElement('span');
  modeSlot.className = 'pp-mode-slot';
  const signIn = document.createElement('a');
  signIn.className = 'pp-signin';
  signIn.hidden = true;
  signIn.addEventListener('click', (event) => {
    if (!isPlainLinkClick(event)) return;
    event.preventDefault();
    signInHere('correspondence', signIn.href);
  });
  const renderModeSlot = (): void => {
    modeSlot.replaceChildren(...(ratedAvailable ? [modeSwitch] : []));
  };
  renderModeSlot();

  // One pace bar for the whole tab (2026-11-11): Live or Days per move and
  // one stepper, then the open games, then every variant as a tile that
  // starts a game at that pace. The tab fits its card without scrolling.
  const personScroll = document.createElement('div');
  personScroll.className = 'pp-scroll';
  const paceSlot = document.createElement('div');
  paceSlot.className = 'pp-pace';
  // Custom's two sliders, under the pace bar while Custom is the pick (#1398).
  const customSlot = document.createElement('div');
  customSlot.className = 'pp-custom';
  customSlot.hidden = true;
  const offersSlot = document.createElement('div');
  const startHead = document.createElement('div');
  startHead.className = 'pp-section pp-section-start';
  const startLabel = document.createElement('span');
  startLabel.className = 'pp-section-label';
  startLabel.textContent = t('lobby.panelStartOne', {}, locale);
  startHead.append(startLabel, note, signIn);
  const personRows = document.createElement('div');
  personRows.className = 'pp-person-rows';
  personScroll.append(paceSlot, customSlot, offersSlot, startHead, personRows);

  const searchBar = document.createElement('div');
  searchBar.className = 'pp-search';
  searchBar.hidden = true;
  const searchStatus = document.createElement('span');
  searchStatus.className = 'pp-search-status';
  const searchCancel = button('pp-search-cancel', t('setup.cancel', {}, locale));
  searchBar.append(searchStatus, searchCancel);
  // Invite a friend (#1436): the friend setup /?play=friend opens, for a game
  // with someone you send the link to instead of whoever is seeking.
  const inviteFriend = button(
    'pp-all-games pp-invite-friend',
    t('lobby.panelInviteFriend', {}, locale),
  );
  inviteFriend.addEventListener('click', () => {
    openFriendSetupDialog(options.engines?.() ?? [], locale);
  });
  personView.append(personScroll, inviteFriend, searchBar);

  const endSearch = (): void => {
    searching = null;
    ownSeek = null;
    searchBar.querySelector('.landing-engine-offer')?.remove();
    searchBar.hidden = true;
    renderPersonRows();
  };
  const stopSearch = (): void => {
    void searching?.();
    endSearch();
  };
  searchCancel.addEventListener('click', stopSearch);

  // The shared pace (family plus one pick), mirrored in memory so the panel
  // keeps it when storage is blocked. Nothing stored: a signed-in player opens
  // on days per move (a seek waits for someone instead of timing out to a bot
  // offer), a visitor on live clocks, the only pace open to a guest.
  let personFamily: PaceFamily =
    stored.personFamily === 'live' || stored.personFamily === 'days'
      ? stored.personFamily
      : signedIn
        ? 'days'
        : 'live';
  let personPick: string | undefined =
    typeof stored.personPace === 'string' ? stored.personPace : undefined;
  // Custom's clock opens on the slowest preset, the step it sits beside.
  const slowest = TIME_CONTROLS.at(-1)!;
  let personCustom: CustomPace = normalizeStoredCustomPace(stored.personCustom) ?? {
    initialMs: slowest.initialMs,
    incrementMs: slowest.incrementMs,
  };
  // The live preset Back to presets returns to.
  let lastPresetPick: string | undefined;
  const savePace = (): void =>
    writeStored((s) => {
      s.personFamily = personFamily;
      if (personPick) s.personPace = personPick;
      else delete s.personPace;
      s.personCustom = personCustom;
      delete s.personPicks;
      delete s.people;
    });
  const isCustom = (pace: PersonPace | undefined): boolean =>
    pace?.kind === 'live' && pace.id === CUSTOM_PACE_ID;
  /** The clock a live pace seeks at: its preset's, or the sliders'. */
  const liveClock = (pace: PersonPace): CustomPace | null => {
    if (pace.kind !== 'live') return null;
    if (pace.id === CUSTOM_PACE_ID) return personCustom;
    const preset = LANDING_TIME_PRESETS.find((p) => p.id === pace.id);
    return preset ? { initialMs: preset.initialMs, incrementMs: preset.incrementMs } : null;
  };
  const sliders: PaceSliders = buildPaceSliders({
    locale,
    initial: personCustom,
    onChange: () => {
      personCustom = sliders.pace();
      savePace();
      stopSearchForPace();
      renderMode();
      renderPersonRows();
    },
    onBack: () => {
      personPick = lastPresetPick;
      savePace();
      stopSearchForPace();
      renderMode();
      renderPace();
      renderPersonRows();
      paceSlot.querySelector<HTMLButtonElement>('.pp-step-clock .pp-step-btn')?.focus({
        preventScroll: true,
      });
    },
  });
  customSlot.append(sliders.element);

  const renderMode = (): void => {
    casualBtn.classList.toggle('is-active', mode === 'casual');
    ratedBtn.classList.toggle('is-active', mode === 'rated');
    // Why Rated is out of reach for a guest: the sign-in link under the bar,
    // and the reason on Rated's title.
    if (!signedIn) ratedBtn.title = t('lobby.panelRatedSignIn', {}, locale);
    else ratedBtn.removeAttribute('title');
    note.textContent = !ratedAvailable
      ? ''
      : !signedIn
        ? ''
        : mode === 'rated' && isCustom(shared().pace)
          ? t('lobby.panelRatedCustom', { speed: sliders.speedLabel() }, locale)
          : mode === 'rated'
            ? [
                t(
                  'lobby.panelRatedNote',
                  { clocks: RATED_TIME_CONTROLS.map((tc) => compactLabel(tc.id)).join(', ') },
                  locale,
                ),
                // Days per move leave the tiles in Rated while rated
                // correspondence is held; say why instead of dropping them silently.
                ...(isCorrespondenceRatedModeEnabled()
                  ? []
                  : [t('lobby.panelRatedCorrespondenceCasual', {}, locale)]),
              ].join(locale === 'en' ? ' ' : '')
            : '';
  };
  casualBtn.addEventListener('click', () => {
    if (mode === 'casual') return;
    mode = 'casual';
    writeStored((s) => {
      s.mode = mode;
    });
    renderPerson();
  });
  ratedBtn.addEventListener('click', () => {
    if (!signedIn) {
      // Sign in over the panel (#1321); it comes back on this tab with Rated on.
      signInHere('rated-toggle', loginHrefForCurrentPage(locale, 'rated-toggle'), (s) => {
        s.mode = 'rated';
        s.tab = 'person';
      });
      return;
    }
    if (mode === 'rated') return;
    mode = 'rated';
    writeStored((s) => {
      s.mode = mode;
    });
    renderPerson();
  });

  // A seek at exactly this tile's clock, the only one a Find pairs with; a
  // custom clock counts only a seek at the same two numbers.
  const waitingIn = (gameSpecId: string, pace: PersonPace): number => {
    const clock = liveClock(pace);
    if (!clock) return 0;
    return othersRequests().filter(
      (r) =>
        (r.gameSpecId ?? 'dark-chess') === gameSpecId &&
        (mode === 'rated' ? r.rated !== false : r.rated === false) &&
        clock.initialMs === r.timeControl.initialMs &&
        clock.incrementMs === r.timeControl.incrementMs,
    ).length;
  };

  // ── The shared pace ──
  const shared = (): { family: PaceFamily; list: PersonPace[]; pace: PersonPace | undefined } => {
    const own = personFamilyPaces(ordered(), personFamily, mode, signedIn);
    // A family no tile can play here (days signed out, or in Rated while rated
    // correspondence is held) shows the other one; the stored family stays.
    const family: PaceFamily =
      own.length > 0 ? personFamily : personFamily === 'live' ? 'days' : 'live';
    const list = own.length > 0 ? own : personFamilyPaces(ordered(), family, mode, signedIn);
    return { family, list, pace: list[personPaceIndex(list, family, personPick)] };
  };

  const renderPace = (): void => {
    const { family, list, pace } = shared();
    const toggle = document.createElement('span');
    toggle.className = 'pp-mode pp-pace-family';
    for (const kind of ['live', 'days'] as const) {
      const btn = button(
        'pp-pace-btn',
        t(kind === 'live' ? 'lobby.panelPaceLive' : 'lobby.panelPaceDays', {}, locale),
      );
      btn.dataset.family = kind;
      btn.classList.toggle('is-active', family === kind);
      btn.setAttribute('aria-pressed', String(family === kind));
      if (personFamilyPaces(ordered(), kind, mode, signedIn).length === 0) {
        btn.disabled = true;
        btn.title = !signedIn
          ? t('lobby.panelDaysSignIn', {}, locale)
          : t('lobby.panelRatedCorrespondenceCasual', {}, locale);
      }
      btn.addEventListener('click', () => {
        if (family === kind) return;
        personFamily = kind;
        personPick = undefined;
        savePace();
        stopSearchForPace();
        renderMode();
        renderPace();
        renderPersonRows();
        paceSlot.querySelector<HTMLButtonElement>(`[data-family="${kind}"]`)?.focus({
          preventScroll: true,
        });
      });
      toggle.append(btn);
    }
    const step = stepper({
      className: 'pp-step-clock',
      count: list.length,
      index: pace ? list.indexOf(pace) : 0,
      render: (i) => ({
        text: isCustom(list[i]) ? t('setup.custom', {}, locale) : paceLabel(list[i]!),
        named: list[i]!.kind === 'days',
      }),
      onChange: (i) => {
        personPick = paceKey(list[i]!);
        savePace();
        stopSearchForPace();
        syncCustomSlot();
        renderMode();
        renderPersonRows();
      },
      prevLabel: t('lobby.panelFaster', {}, locale),
      nextLabel: t('lobby.panelSlower', {}, locale),
    });
    paceSlot.replaceChildren(modeSlot, toggle, step);
    syncCustomSlot();
    // A guest gets one way in for both: rated games and days per move.
    signIn.hidden = signedIn;
    if (!signedIn) {
      signIn.href = loginHrefForCurrentPage(locale, 'correspondence');
      signIn.textContent = t(
        ratedAvailable ? 'lobby.panelSignInRatedDays' : 'lobby.panelDaysSignIn',
        {},
        locale,
      );
    }
  };

  // The sliders show while Custom is the pick; a preset pick is where Back
  // to presets returns.
  const syncCustomSlot = (): void => {
    const { pace } = shared();
    customSlot.hidden = !isCustom(pace);
    if (pace?.kind === 'live' && !isCustom(pace)) lastPresetPick = paceKey(pace);
  };

  // A new pace withdraws a live search or clears a failed post, so every tile
  // offers the pace now shown.
  const stopSearchForPace = (): void => {
    if (searching) stopSearch();
  };

  const paceLabel = (pace: PersonPace): string =>
    pace.kind === 'live' ? liveLabel(pace) : daysPerMoveLabel(pace.days, locale);
  const paceShort = (pace: PersonPace): string =>
    pace.kind === 'live' ? liveLabel(pace) : t('lobby.panelDaysShort', { days: pace.days }, locale);
  const liveLabel = (pace: Extract<PersonPace, { kind: 'live' }>): string =>
    pace.id === CUSTOM_PACE_ID
      ? compactPaceLabel(personCustom.initialMs, personCustom.incrementMs)
      : compactLabel(pace.id);

  // ── Open games ──
  const OFFER_CAP = 4;
  const renderOffers = (): void => {
    const { live, corr } = joinableOffers();
    // The current mode's games first; the other mode's below under their own
    // label, so a seek the badge counts is always on screen. Join takes each
    // seek as posted (its own rated flag), whatever the toggle says.
    const ofMode = (rated: boolean): boolean => rated === (mode === 'rated');
    const matching: HTMLElement[] = [];
    const other: HTMLElement[] = [];
    // Chips whose Join starts a correspondence game: the deadline line shows
    // only when one of them is on screen.
    const corrJoins = new Set<HTMLElement>();
    for (const request of live) {
      const gameSpecId = request.gameSpecId ?? 'dark-chess';
      const join = button('pp-act pp-act-join', t('play.join', {}, locale));
      join.addEventListener('click', () => joinRequest(request, join, 'panel-offer'));
      (ofMode(request.rated !== false) ? matching : other).push(
        offerChip(
          gameSpecId,
          t('lobby.panelAnonymous', {}, locale),
          formatClock(request.timeControl),
          join,
        ),
      );
    }
    // Your own seeks show as Yours. Standing host seeks belong on the
    // Correspondence tab and /correspondence, not the Play a person offers strip.
    for (const seek of corrSeeks.filter((s) => (s.isMine ? !s.isHostStanding : corr.includes(s)))) {
      let action: HTMLElement;
      if (seek.isMine) {
        action = document.createElement('span');
        action.className = 'pp-yours';
        action.textContent = t('lobby.panelYours', {}, locale);
      } else {
        // Join accepts in place and lands in the room, like the live offers
        // above (seek-accept.ts); signed out it signs in first.
        action = buildSeekAcceptAction({
          className: 'pp-act pp-act-join',
          label: t('play.join', {}, locale),
          locale,
          seek,
          signedIn,
          surface: 'home-panel',
        });
      }
      const chip = offerChip(
        seek.gameSpecId,
        seek.creatorName ?? t('lobby.panelAnonymous', {}, locale),
        t('lobby.panelDaysShort', { days: seek.daysPerMove }, locale),
        action,
        true,
        profileTargetFor({ handle: seek.creatorHandle }),
      );
      if (!seek.isMine) corrJoins.add(chip);
      (ofMode(seek.rated === true) ? matching : other).push(chip);
    }
    const total = matching.length + other.length;
    if (total === 0) {
      offersSlot.replaceChildren();
      return;
    }
    // Past four, three games and a link to the rest, so the tiles keep the
    // fold; the other mode keeps at least one of those places.
    const shown = total > OFFER_CAP ? OFFER_CAP - 1 : OFFER_CAP;
    const matchingShown = matching.slice(0, other.length > 0 ? shown - 1 : shown);
    const otherShown = other.slice(0, shown - matchingShown.length);
    const parts: HTMLElement[] = [];
    const grids: HTMLElement[] = [];
    const group = (title: string, all: HTMLElement[], visible: HTMLElement[]): void => {
      if (all.length === 0) return;
      const head = document.createElement('div');
      head.className = 'pp-section';
      head.textContent = `${title} · ${all.length}`;
      const grid = document.createElement('div');
      grid.className = 'pp-offers';
      grid.append(...visible);
      parts.push(head, grid);
      grids.push(grid);
    };
    group(t('lobby.panelOpenGames', {}, locale), matching, matchingShown);
    group(
      t(mode === 'rated' ? 'lobby.panelOpenCasualGames' : 'lobby.panelOpenRatedGames', {}, locale),
      other,
      otherShown,
    );
    const visible = [...matchingShown, ...otherShown];
    if (total > visible.length) {
      const more = document.createElement('a');
      more.className = 'pp-offers-more';
      more.href = localizedHref('/correspondence', locale);
      more.textContent = t('lobby.panelMoreGames', { count: total - visible.length }, locale);
      grids.at(-1)?.append(more);
    }
    const deadline = visible.some((chip) => corrJoins.has(chip))
      ? [buildCorrespondenceListDeadlineNotice(locale, 'pp-offers-deadline')]
      : [];
    offersSlot.replaceChildren(...parts, ...deadline);
  };

  const offerChip = (
    gameSpecId: string,
    who: string,
    pace: string,
    action: HTMLElement,
    slow = false,
    // A correspondence seek's creator profile; live offers are anonymous.
    whoTarget: ProfileTarget | null = null,
  ): HTMLElement => {
    const chip = document.createElement('div');
    chip.className = 'pp-offer';
    chip.dataset.gameSpec = gameSpecId;
    const label = labelFor(gameSpecId);
    const text = document.createElement('span');
    text.className = 'pp-tile-text';
    const name = document.createElement('span');
    name.className = 'pp-name';
    name.textContent = label;
    const meta = document.createElement('small');
    meta.className = 'pp-tile-meta';
    const paceEl = document.createElement('span');
    paceEl.className = `pp-offer-pace${slow ? ' is-slow' : ''}`;
    paceEl.textContent = pace;
    meta.append(paceEl, ' · ', playerNameEl(who, whoTarget, 'pp-offer-who'));
    text.append(name, meta);
    chip.append(marker(gameSpecId, label), text, action);
    return chip;
  };

  // ── Start one ──
  /** The pace a tile starts at: the shared one where the game has it, else
   *  the game's nearest default, named on the tile. */
  const tilePace = (
    gameSpecId: LandingGameSpecId,
  ): { pace: PersonPace; note: string | null } | null => {
    const paces = panelPersonPaces(gameSpecId, mode, signedIn);
    if (paces.length === 0) return null;
    const { family, pace: sharedPace } = shared();
    const key = sharedPace ? paceKey(sharedPace) : personPick;
    const pace = paces[personPaceIndex(paces, family, key)]!;
    if (sharedPace && paceKey(pace) === paceKey(sharedPace)) return { pace, note: null };
    const note =
      pace.kind === family
        ? t('lobby.panelPaceInstead', { pace: paceShort(pace) }, locale)
        : t('lobby.panelPaceOnly', { pace: paceShort(pace) }, locale);
    return { pace, note };
  };

  const startPerson = (gameSpecId: LandingGameSpecId, pace: PersonPace, act: HTMLButtonElement) => {
    if (pace.kind === 'days') {
      // Post the seek straight away at this game and pace, casual (or rated
      // where that is on), colour by lot; no setup dialog. The helper lands on
      // /correspondence, where the seek is listed. A failure (no account, the
      // seek limit) shows in the search bar.
      searching?.();
      searchBar.querySelector('.landing-engine-offer')?.remove();
      searchStatus.replaceChildren();
      searchBar.hidden = true;
      // Holds the tiles still (the 3 s refresh redraws them only when nothing
      // is in flight) so the button keeps its Posting/Try again.
      searching = () => {};
      void postCorrespondenceSeekFromPlay(
        act,
        searchStatus,
        pace.days,
        gameSpecId,
        mode === 'rated',
        locale,
      ).then(() => {
        if (searchStatus.isConnected && searchStatus.textContent) searchBar.hidden = false;
      });
      return;
    }
    const clock = liveClock(pace);
    if (!clock) return;
    searching?.();
    searchBar.querySelector('.landing-engine-offer')?.remove();
    searchBar.hidden = false;
    ownSeek = {
      gameSpecId,
      initialMs: clock.initialMs,
      incrementMs: clock.incrementMs,
      rated: mode === 'rated',
    };
    // Casual seekers get the 15 s "play a bot instead" offer; a rated seeker
    // asked for a rated game, so it is not offered there. A custom clock is
    // offered a bot only where the bot can play it (joinLobbyFromPlay).
    const fallbackBot = mode === 'casual' ? ladderFor(gameSpecId) : [];
    const policyBot = landingBotOffer(gameSpecId)?.botId;
    const botId = fallbackBot.find((r) => r.botId === policyBot)?.botId ?? fallbackBot[0]?.botId;
    searching = joinLobbyFromPlay(
      act,
      {
        gameSpecId,
        rated: mode === 'rated',
        timeControl: { initialMs: clock.initialMs, incrementMs: clock.incrementMs },
        preferredColor: 'random',
      },
      searchStatus,
      locale,
      undefined,
      {
        startSource: 'panel-person',
        // Starting any other game from this page (a bot row, Play again, a
        // Join) withdraws the seek; put the search bar away with it.
        onWithdrawn: endSearch,
        ...(botId && landingVariantSupportsPve(gameSpecId)
          ? { botFallback: { botId, gameSpecId, preferredColor: 'random' as const } }
          : {}),
      },
    );
  };

  const renderPersonRows = (): void => {
    personRows.replaceChildren();
    for (const gameSpecId of orderedLastFirst()) {
      const start = tilePace(gameSpecId);
      if (!start) continue;
      const { pace, note: paceNote } = start;
      const label = labelFor(gameSpecId);
      const tile = document.createElement('div');
      tile.className = 'pp-tile';
      tile.dataset.gameSpec = gameSpecId;
      tile.classList.toggle('has-waiting', waitingIn(gameSpecId, pace) > 0);
      const text = document.createElement('span');
      text.className = 'pp-tile-text';
      // A tile is half the panel wide, so a name too long for it takes its
      // short form instead of an ellipsis; the full name stays the title.
      const short = TILE_NAME_KEYS[gameSpecId];
      const name = gameName(gameSpecId, short ? t(short, {}, locale) : label);
      if (short) name.title = label;
      text.append(name);
      if (paceNote) {
        const sub = document.createElement('small');
        sub.className = 'pp-tile-meta';
        sub.textContent = paceNote;
        text.append(sub);
      }
      const act = button(
        'pp-act',
        pace.kind === 'days'
          ? `+ ${t('lobby.panelPost', {}, locale)}`
          : t('lobby.panelFind', {}, locale),
      );
      act.setAttribute('aria-label', `${act.textContent}: ${label} · ${paceLabel(pace)}`);
      // No whole-tile click: a stray click posted a public seek nobody meant
      // to make, and 15 s later the bot offer appeared out of nowhere. Only
      // the button starts.
      act.addEventListener('click', () => startPerson(gameSpecId, pace, act));
      tile.append(marker(gameSpecId, label), text, act);
      personRows.append(tile);
    }
  };

  const renderBadge = (): void => {
    const { live, corr } = joinableOffers();
    const count = live.length + corr.length;
    badge.hidden = count === 0;
    badge.textContent = count > 0 ? String(count) : '';
  };

  const renderPerson = (): void => {
    renderMode();
    renderPace();
    renderOffers();
    if (!searching) renderPersonRows();
    renderBadge();
  };

  renderBotRows();
  renderFeatures();
  renderPerson();
  // A rebuild after an in-place sign-in reopens the tab it came from, the
  // Correspondence tab included (selectTab loads that tab's content).
  selectTab(options.initialTab ?? tab, false);

  // The rated switch comes from /api/server-status, which usually answers
  // after the homepage builds this panel: show Casual/Rated when it lands.
  const stopRatedSync = onRatedModeChange(() => {
    stopRatedSync();
    ratedAvailable = isRatedModeEnabled();
    if (readStored().mode === 'rated' && signedIn && ratedAvailable && !searching) mode = 'rated';
    if (!ratedAvailable) mode = 'casual';
    renderModeSlot();
    renderFeatures();
    renderPerson();
  });

  if (options.hydrate !== false) {
    const refreshLobby = async (): Promise<void> => {
      try {
        openRequests = await fetchOpenLobbyRequests();
        if (lobbyRedrawHolds === 0) {
          renderFeatures();
          renderOffers();
        }
        if (!searching) renderPersonRows();
        renderBadge();
      } catch (err) {
        console.warn(err);
      }
    };
    const refreshCorrespondence = (): void => {
      if (!correspondenceEnabled()) return;
      void fetchCorrespondenceSeeks()
        .then((feed) => {
          corrSeeks =
            feed.status === 'ok'
              ? feed.seeks.filter((s) => variants.some((v) => v.gameSpecId === s.gameSpecId))
              : [];
          renderOffers();
          renderBadge();
          // Play a person's live offers stay within the panel's live variant set;
          // the Correspondence tab mirrors /correspondence's full Open seeks feed.
          corrFeed = feed;
          paintCorrespondence();
        })
        .catch(() => {});
    };
    onCorrespondenceOpen = refreshCorrespondence;
    const refreshPlaying = (): void => {
      void fetchLiveStats().then((data) => {
        playingBySpec = data?.playingBySpec ?? {};
        paintPlaying();
      });
    };
    const refreshBotLadders = (): void => {
      const changed = ordered().some(
        (gameSpecId) => !sameLadder(botState.get(gameSpecId)?.ladder ?? [], ladderFor(gameSpecId)),
      );
      if (!changed) return;
      renderBotRows();
      renderFeatures();
    };
    // The Fanfanqi roster has answered (or failed): a ladder that changed
    // re-renders (an empty one drops the row); an unchanged one keeps its row
    // and only enables Play, so a Play pending on another row is left alone.
    const settleFFQRoster = (): void => {
      if (!ffqRosterPending) return;
      ffqRosterPending = false;
      refreshBotLadders();
      if (ffqPendingPlay?.isConnected) ffqPendingPlay.disabled = false;
      ffqPendingPlay = null;
    };
    // Another page fetch (landing.ts, a rules page) may land a runtime roster
    // after this panel painted; re-read it rather than keep the stale rows.
    const stopRosterWatch = onRuntimeEngineRostersChanged(() => {
      const tkEngines = threeKingdomsBanqiEngineOptions();
      if (tkEngines) threeKingdomsBanqiEngineIds = new Set(tkEngines.map((engine) => engine.id));
      if (ffqBanqiEngineOptions()) settleFFQRoster();
      refreshBotLadders();
    });
    // Misty's neural tiers share a bot id, so their availability must come
    // from the runtime engine roster, not Misty's playable bot profile.
    void fetch('/api/engines/playable', { headers: { accept: 'application/json' } })
      .then((r) =>
        r.ok
          ? (r.json() as Promise<{
              banqiEngines?: { id: string }[];
              jungleEngines?: WebTenantEngineOption[];
              jungleFlipEngines?: { id: string }[];
              duckXiangqiEngines?: { id: string }[];
              ffqBanqiEngines?: WebTenantEngineOption[];
              threeKingdomsBanqiEngines?: WebTenantEngineOption[];
            }>)
          : null,
      )
      .then((data) => {
        if (!data) {
          settleFFQRoster();
          return;
        }
        if (data.threeKingdomsBanqiEngines !== undefined) {
          threeKingdomsBanqiEngineIds = new Set(
            data.threeKingdomsBanqiEngines.map((engine) => engine.id),
          );
          setThreeKingdomsBanqiEngineOptions(data.threeKingdomsBanqiEngines);
        }
        setFFQBanqiEngineOptions(data.ffqBanqiEngines ?? []);
        setJungleEngineOptions(data.jungleEngines ?? []);
        setDuckXiangqiEngineOptions(data.duckXiangqiEngines ?? []);
        playableEngines = new Set(
          [
            ...(data.banqiEngines ?? []),
            ...(data.jungleFlipEngines ?? []),
            ...(data.jungleEngines ?? []),
            ...(data.duckXiangqiEngines ?? []),
          ].map((e) => e.id),
        );
        settleFFQRoster();
        refreshBotLadders();
      })
      .catch(() => settleFFQRoster());
    // One-shot: which gated bots this server can seat (playOptions[].playable).
    // A failure leaves them off, which is the safe side.
    void fetch('/api/bots', { headers: { accept: 'application/json' } })
      .then((r) => (r.ok ? (r.json() as Promise<{ bots?: LandingBotRosterPlayOptions[] }>) : null))
      .then((data) => {
        if (!data?.bots) return;
        playableBots = playableBotIdsBySpec(data.bots);
        // Re-render only when a ladder changed, so a Play already pending on
        // another row keeps its button.
        refreshBotLadders();
      })
      .catch(() => {});
    void refreshLobby();
    refreshCorrespondence();
    refreshPlaying();
    let tick = 0;
    const timer = window.setInterval(() => {
      if (!document.body.contains(board)) {
        window.clearInterval(timer);
        stopRosterWatch();
        searching?.();
        return;
      }
      void refreshLobby();
      tick += 1;
      if (tick % 10 === 0) {
        refreshCorrespondence();
        refreshPlaying();
      }
    }, LOBBY_POLL_MS);
  }

  return board;
}

function formatClock(timeControl: { initialMs: number; incrementMs: number }): string {
  return compactPaceLabel(timeControl.initialMs, timeControl.incrementMs);
}

/** Whether this visit shows the play panel. It is the default (promoted
 *  2026-10-02); `?hero=lobby` brings the old lichess-shaped tabs back on this
 *  device and `?hero=grid` returns to the panel. */
export function playPanelEnabled(search: string = window.location.search): boolean {
  const param = new URLSearchParams(search).get('hero');
  try {
    localStorage.removeItem('mistboard.heroGrid');
    if (param === 'lobby') localStorage.setItem('mistboard.heroLobby', '1');
    if (param === 'grid') localStorage.removeItem('mistboard.heroLobby');
    return localStorage.getItem('mistboard.heroLobby') !== '1';
  } catch {
    return param !== 'lobby';
  }
}
