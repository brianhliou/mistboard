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
import { defaultEngineTimeControl, TIME_CONTROLS } from '@mistboard/game/time-controls';
import { track } from './analytics.js';
import { articleIsLive } from './articles/publish-time.js';
import type { Article } from './articles/types.js';
import type { InlineAuthSource } from './auth-redirect.js';
import { type BotPlayRequest, bindBotPlayControl } from './bot-play.js';
import type { CorrespondenceGame } from './correspondence-model.js';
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
import { openInlineSignIn } from './inline-sign-in.js';
import {
  type LandingBotRosterPlayOptions,
  type LandingBotRung,
  landingBotLadder,
  landingBotLadderIndex,
  landingBotOffer,
  playableBotIdsBySpec,
  rungEngineId,
} from './landing-bot-policy.js';
import type { YourMoveFeed } from './landing-correspondence-moves.js';
import {
  allowedTimePresetIds,
  enabledLandingVariantGameSpecs,
  fetchCorrespondenceSeeks,
  fetchOpenLobbyRequests,
  isSeekPromptGameSpec,
  joinLobbyFromPlay,
  LANDING_TIME_PRESETS,
  type LandingGameSpecId,
  LOBBY_JOIN_ERROR_MS,
  LOBBY_JOIN_TIMEOUT_MS,
  type LobbyCorrespondenceSeek,
  landingVariantSupportsPve,
  type OpenLobbyRequest,
  openAllGamesSetupDialog,
  type PlayableEngine,
  variantLabelForGameSpec,
} from './landing-play.js';
import {
  button,
  compactLabel,
  formatClock,
  marker,
  type PanelTab,
  readStored,
  type StoredPanel,
  stepper,
  writeStored,
} from './landing-play-panel-parts.js';
import { buildPersonView, type OwnSeek } from './landing-play-person.js';
import { setJungleEngineOptions } from './variant-tenant/registry.js';
import './landing-play-panel.css';
import { lastPlayedVariant, recentlyPlayedVariants } from './last-played-variant.js';
import { fetchLiveStats } from './live-stats-client.js';
import { type LastBotGame, lastBotGame, rememberedPveEngine } from './pve-memory.js';
import { isRatedModeEnabled, onRatedModeChange } from './rated-flag.js';
import { onRuntimeEngineRostersChanged } from './runtime-engine-rosters.js';
import { isLikelySignedIn } from './signed-in-state.js';
import {
  setThreeKingdomsBanqiEngineOptions,
  threeKingdomsBanqiEngineOptions,
} from './three-kingdoms-banqi-access.js';
import { rulesHrefForGameSpec } from './variant-public-surfaces.js';
import {
  type WebTenantEngineOption,
  webVariantTenantForSpecId,
} from './variant-tenant/registry.js';

// The homepage's bot-first play panel (#491), replacing the lichess-shaped
// Lobby / Quick pairing / Correspondence tabs. At our liquidity almost every
// game is against a bot and the human pool rarely matches, so the default tab
// is one row per game that starts a bot game in one click, with the level and
// clock chosen inline. Humans get their own tab, and the rows that only exist
// when they are true (a player waiting, your last bot game) sit on top, so the
// panel turns into a lobby on its own as people arrive instead of showing an
// empty one now.

// Homepage merchandising only: these games remain in the Play menu, lobby
// and setup deep links. New launches join automatically unless excluded here.
export const HOMEPAGE_HERO_EXCLUDED_GAME_SPEC_IDS: readonly GameSpecId[] = [
  DARK_XIANGQI_SPEC_ID,
  DARK_CHESS_SPEC_ID,
];

export { panelPersonPaces, personPaceIndex } from './landing-play-panel-parts.js';

const LOBBY_POLL_MS = 3_000;
// How long a Join that lost its seek reads "Offer just taken", and the most a
// join may hold the lobby rows still: a join that times out, plus its error
// notice, with room to spare.
const OFFER_TAKEN_NOTICE_MS = 2_000;
const LOBBY_REDRAW_HOLD_CAP_MS = LOBBY_JOIN_TIMEOUT_MS + LOBBY_JOIN_ERROR_MS + 4_000;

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

/** A variant's marker thumbnail, as the panel's rows draw it (the phone home's
 *  Play again button reuses it). */
export function playPanelMarker(gameSpecId: string, label: string): HTMLElement {
  return marker(gameSpecId, label);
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
    /** The signed-in player's correspondence games on their move, first in Play a person. */
    yourMove?: YourMoveFeed;
    /** The tab to open on, when it is not the stored one: a rebuild after an
     *  in-place sign-in keeps the player where they were. */
    initialTab?: PanelTab;
    /** The game the person tab opens on, across the same rebuild. */
    initialGame?: string;
    /** What the sign-in was for: post the open game it interrupted. */
    then?: 'post-seek';
    /** The playable engines the All games row hands the setup window (the
     *  homepage's live roster once it lands; the built-in fallback until then). */
    engines?: () => PlayableEngine[];
  } = {},
): HTMLElement {
  const stored = readStored();
  const signedIn = isLikelySignedIn();
  let ratedAvailable = isRatedModeEnabled();
  // A stored tab other than Play a person (an old 'moves') opens the computer.
  let tab: PanelTab = stored.tab === 'person' ? 'person' : 'computer';
  let openRequests: OpenLobbyRequest[] = [];
  let corrSeeks: LobbyCorrespondenceSeek[] = [];
  let playingBySpec: Record<string, number> = {};
  let yourMoveCount = 0;
  // The seek the person tab is sitting in. The open-seek feed lists it
  // anonymously like anyone else's, so without this the panel offers you your
  // own game.
  let ownSeek: OwnSeek | null = null;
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
  // A returning player's last game leads both lists (#1215).
  const lastPlayed = lastPlayedVariant();
  const recentlyPlayed = recentlyPlayedVariants();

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
    then?: 'post-seek',
  ): void => {
    openInlineSignIn({
      source,
      fallbackHref,
      locale,
      onSignedIn: () => {
        if (!board.isConnected) return;
        if (patch) writeStored(patch);
        // The new panel starts with no search, so this one's seek goes first.
        person.stopSearch();
        board.replaceWith(
          buildPlayPanel(locale, {
            ...options,
            initialTab: tab,
            initialGame: person.pickedGame(),
            ...(then ? { then } : {}),
          }),
        );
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
  for (const el of [computerTab, personTab]) el.setAttribute('role', 'tab');
  tabBar.append(computerTab, personTab);

  const card = document.createElement('div');
  card.className = 'landing-lobby-card pp-card';
  const computerView = document.createElement('div');
  computerView.className = 'pp-view pp-view-computer';
  computerView.setAttribute('role', 'tabpanel');
  const selectTab = (next: PanelTab, user: boolean): void => {
    tab = next;
    for (const [el, id] of [
      [computerTab, 'computer'],
      [personTab, 'person'],
    ] as const) {
      el.classList.toggle('is-active', next === id);
      el.setAttribute('aria-selected', String(next === id));
    }
    // The computer view is covered, not hidden: it stays in flow so the person
    // tab is never shorter than it (the site's [hidden] rule is display:none
    // !important). inert keeps the covered rows out of focus and the a11y tree.
    computerView.classList.toggle('is-covered', next !== 'computer');
    computerView.inert = next !== 'computer';
    person.el.hidden = next !== 'person';
    if (next === 'person') person.show();
    if (user) {
      writeStored((s) => {
        s.tab = next;
      });
      track('play_panel_tab', { tab: next });
    }
  };
  computerTab.addEventListener('click', () => selectTab('computer', true));
  personTab.addEventListener('click', () => selectTab('person', true));

  const renderYourMove = (games: readonly CorrespondenceGame[]): void => {
    yourMoveCount = games.length;
    person.setYourMove(games);
    renderBadge();
  };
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

  // A search started in the other tab goes on under this one, so it says so
  // here, with its way out.
  const searchRow = document.createElement('div');
  searchRow.className = 'pp-feature pp-feature-search';
  const searchText = document.createElement('span');
  searchText.className = 'pp-feature-text';
  const searchCancel = button('pp-act', t('setup.cancel', {}, locale));
  searchCancel.addEventListener('click', () => person.stopSearch());
  searchRow.append(searchText, searchCancel);
  const paintSearch = (): void => {
    const search = person.search();
    if (search)
      searchText.textContent = [
        t('lobby.personSearching', {}, locale),
        search.label,
        search.standIn ?? search.elapsed,
      ].join(' · ');
    if ((search !== null) !== searchRow.isConnected && lobbyRedrawHolds === 0) renderFeatures();
  };

  // The row above the game list: a player waiting for an opponent. Play again
  // has no row here; it marks the last game's row (renderBotRows).
  const renderFeatures = (): void => {
    const rows: HTMLElement[] = [];
    if (person.search()) rows.push(searchRow);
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
      person.renderRows();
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
  const person = buildPersonView({
    locale,
    signedIn,
    stored,
    specs: () => ordered(),
    lastPlayed,
    ...(options.initialGame ? { initialGame: options.initialGame } : {}),
    engines: () => options.engines?.() ?? [],
    gameName,
    botIds: (gameSpecId) => ladderFor(gameSpecId).flatMap((rung) => rung.botId ?? []),
    signInHere,
    joinRequest: (request, join) => joinRequest(request, join, 'panel-offer'),
    liveOffers: () => visibleRequests(),
    rowsHeld: () => lobbyRedrawHolds > 0,
    onOwnSeek: (seek) => {
      ownSeek = seek;
      renderBadge();
    },
    onSearchChange: () => paintSearch(),
  });
  card.append(computerView, person.el);
  board.append(tabBar, card);

  const renderBadge = (): void => {
    const { live, corr } = joinableOffers();
    // Games waiting on you come before games you could join.
    const count = yourMoveCount > 0 ? yourMoveCount : live.length + corr.length;
    badge.title =
      yourMoveCount === 1
        ? t('correspondence.yourMove', {}, locale)
        : yourMoveCount > 1
          ? t('lobby.personYourMoveIn', { count: yourMoveCount }, locale)
          : count > 0
            ? t('lobby.panelOpenGames', {}, locale)
            : '';
    badge.hidden = count === 0;
    badge.textContent = count > 0 ? String(count) : '';
  };

  renderBotRows();
  renderFeatures();
  renderBadge();
  options.yourMove?.subscribe(board, renderYourMove);
  // A rebuild after an in-place sign-in reopens the tab it came from.
  selectTab(options.initialTab ?? tab, false);
  // Posting reads its button in the document, which this panel is about to join.
  if (options.then === 'post-seek') window.setTimeout(() => person.postSeek(), 0);

  // The rated switch comes from /api/server-status, which usually answers
  // after the homepage builds this panel: show Casual/Rated when it lands.
  const stopRatedSync = onRatedModeChange(() => {
    stopRatedSync();
    ratedAvailable = isRatedModeEnabled();
    renderFeatures();
    person.render();
    renderBadge();
  });

  if (options.hydrate !== false) {
    const refreshLobby = async (): Promise<void> => {
      try {
        openRequests = await fetchOpenLobbyRequests();
        if (lobbyRedrawHolds === 0) {
          renderFeatures();
          person.renderRows();
        }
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
          // The server can hold correspondence off in a build that offers it.
          person.setCorrespondence(
            corrSeeks.filter((seek) => !seek.isHostStanding),
            feed.status !== 'disabled',
          );
          renderBadge();
        })
        .catch(() => {});
    };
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
        person.stopSearch();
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
