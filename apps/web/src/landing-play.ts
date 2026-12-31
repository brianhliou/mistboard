import type { GameSpecId, TimeClass, TimeControlId } from '@mistboard/game';
import {
  ATOMIC_XIANGQI_SPEC_ID,
  BANQI_SPEC_ID,
  CHINESE_CHECKERS_SPEC_ID,
  CORRESPONDENCE_ELIGIBLE_SPEC_IDS,
  CRAZYHOUSE_XIANGQI_SPEC_ID,
  canonicalVariantOrderIndex,
  DARK_CHESS_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
  FFQ_BANQI_SPEC_ID,
  FORTRESS_XIANGQI_SPEC_ID,
  GO_SPEC_ID,
  GOMOKU_SPEC_ID,
  gameSpecForId,
  JIEQI_SPEC_ID,
  JUNGLE_FLIP_SPEC_ID,
  JUNGLE_SPEC_ID,
  MAHJONG_SPEC_ID,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  XIANGQI_MAHJONG_SPEC_ID,
  XIANGQI_SPEC_ID,
} from '@mistboard/game/game-specs';
import {
  compactPaceLabel,
  DAYS_PER_MOVE_OPTIONS,
  DEFAULT_DAYS_PER_MOVE,
  defaultEngineTimeControl,
  engineTimeControlIds,
  isAllowedEngineTimeControl,
  isCustomLivePace,
  RATED_TIME_CONTROLS,
  startClockLabel,
  TIME_CONTROLS,
} from '@mistboard/game/time-controls';
import {
  classifyTimeControl,
  gameSpecAnalyticsPropsForId,
  track,
  trackCorrespondenceSeekPosted,
} from './analytics.js';
import { loginHrefWithReferrer } from './auth-redirect.js';
import {
  type BotPlayRequest,
  bindBotPlayControl,
  createBotGame,
  inProgressBotGame,
  isBotGameInProgressError,
} from './bot-play.js';
import {
  createStandInBox,
  type StandIn,
  type StandInBot,
  type StandInControls,
  type StandInResult,
  type StandInState,
  standInBotFor,
  startStandIn,
} from './bot-stand-in.js';
import { targetedChallengeRequestBody } from './challenge-model.js';
import { type FirstMoveOwedFailure, renderFirstMoveOwed } from './correspondence-first-move.js';
import { fetchHostInfo, hostOfferedSpecIds } from './correspondence-host.js';
import {
  availableSeeksFirst,
  correspondenceRatedAvailable,
  isCorrespondenceSpecFor,
  type SeekPreferredColor,
  seekRequestBody,
} from './correspondence-model.js';
import { correspondenceEnabled, goEnabled } from './feature-flags.js';
import { ffqBanqiRosterPending } from './ffq-banqi-access.js';
import { prewakeFogEngineForSetup } from './fog-engine-prewake.js';
import { localizedBotName, variantNameKeyForSpecId } from './game-display.js';
import { showBotGameInProgressIfRefused } from './game-in-progress.js';
import {
  type GameStartSource,
  keepGameStartSourceForRoom,
  rememberGameStartSource,
} from './game-start-source.js';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale, localizedHref } from './i18n/locale.js';
import { isPlainLinkClick, openInlineSignIn, signInInPlaceOnClick } from './inline-sign-in.js';
import {
  LANDING_HERO_BOT_GAME_SPEC_IDS,
  landingBotLineup,
  landingBotOffer,
  landingBotRotationBucket,
  landingLobbyBotOffer,
  landingXiangqiBotOffers,
  pveEngineIdForRememberedPick,
} from './landing-bot-policy.js';
import { buildLandingChallengePlayer } from './landing-challenge-player.js';
import { buildLandingHostOpponent, landingHostRowVisible } from './landing-host-opponent.js';
import { createLandingLiveChallenge } from './landing-live-challenge.js';
import { buildLandingNextLevel } from './landing-next-level.js';
import {
  botPaceFloor,
  buildPaceSliders,
  type CustomPace,
  normalizeStoredCustomPace,
  variantTakesCustomPace,
} from './landing-pace-sliders.js';
import { lastPlayedVariant, withLastPlayedFirst } from './last-played-variant.js';
import { registerLobbySeek, withdrawLobbySeeks } from './lobby-seek-registry.js';
import { openPlayHost } from './play-host-open.js';
import { loadedPlayableEngines, loadRuntimeEngineRosters } from './playable-engines-fetch.js';
import { playerNameEl, profileTargetFor } from './profile-link.js';
import { rememberBotRoomRequest, rememberedPveEngine } from './pve-memory.js';
import {
  isCorrespondenceRatedModeEnabled,
  isRatedModeEnabled,
  onRatedModeChange,
} from './rated-flag.js';
import { postThroughRestart, postWithBrowserIdentity } from './room-create-retry.js';
import { noteInAppRoomEntry } from './room-entry.js';
import { onRuntimeEngineRostersChanged } from './runtime-engine-rosters.js';
import {
  buildCorrespondenceListDeadlineNotice,
  buildSeekAcceptAction,
  isSeekAvailable,
  seekUnavailableText,
} from './seek-accept.js';
import {
  buildSetupRowSection,
  colorOptionButton,
  landingGameSpecCapabilities,
  type SetupColorPreference,
  type SetupSection,
  type SetupSectionOptions,
  type SetupSideCapabilities,
  startOptionButton,
  updateColorOptionButton,
  updateStartOptionButtonLabel,
  variantCardButton,
} from './setup-panel-parts.js';
import { isLikelySignedIn, isSignInResolved, signedInResolvedEvent } from './signed-in-state.js';
import { landingPhoneMediaQuery } from './site-shell.js';
import { threeKingdomsBanqiRosterPending } from './three-kingdoms-banqi-access.js';
import { buildUiIcon, type UiIconName } from './ui-icon.js';
import { renderVariantMarker } from './variant-markers.js';
import { variantSupportsPve } from './variant-public-surfaces.js';
import {
  defaultTimePresetForSpec,
  type WebTenantEngineOption,
  webVariantOfferedInMenu,
  webVariantTenantForSpecId,
  webVariantTenants,
} from './variant-tenant/registry.js';
import { variantMiniIdForGameSpec } from './variants.js';
import { ENGINE_OFFER_AFTER_MS, shouldOfferEngine } from './web-utils.js';

export type PlayableEngine = WebTenantEngineOption;

// Which door opened the dialog, for the setup_dialog_opened event: the hero
// button, a deep link (?play=...), the correspondence tab's create button, or
// the dialog's own mode switcher, or the play panel's All games row. Absent
// means an internal reopen.
type LandingSetupSource =
  | 'hero'
  | 'deep-link'
  | 'nav'
  | 'correspondence'
  | 'mode-switch'
  | 'panel-all-games'
  | 'panel-invite-friend'
  | 'next-level';

export type LandingPlayChoice = {
  engineId?: string;
  /** An explicit article/tutorial pick, ahead of the remembered bot for this opening. */
  initialEngineId?: string;
  engines?: PlayableEngine[];
  initialGameSpecId?: LandingGameSpecId;
  locale?: Locale;
  mode: LandingPlayMode;
  source?: LandingSetupSource;
  modeFrom?: 'stored' | 'default';
  // Unified entry point: render the opponent switcher (Computer / Online /
  // Friend) at the top of the dialog. Switching rebuilds the dialog in the
  // picked mode, carrying the variant selection and engine roster over.
  modeSwitcher?: boolean;
  ratedDisabled?: boolean;
  // Open on the correspondence (days-per-move) side of the time-control toggle
  // instead of real time. The Correspondence tab's own CTA uses it so the dialog
  // it opens matches the tab the player clicked from.
  initialTimeMode?: 'realtime' | 'correspondence';
  /** Preselects this days-per-move chip when opening on correspondence. */
  initialCorrespondenceDays?: number;
  /** An explicit real-time pace, including the sign-in return link. */
  initialTimePresetId?: LandingTimePresetId;
  /** Opens on Rated (true) or Casual (false) instead of the stored pick. The panel's
   *  Rated mode passes it for a correspondence seek; a bot dialog's Rated click passes
   *  true when it switches the player to Find opponent. */
  initialRated?: boolean;
  /** A one-line note shown at the top of the dialog (why it switched mode). */
  notice?: string;
  /**
   * Opens on this side instead of the stored pick. The postgame "Challenge a
   * friend" link passes 'random' (`&side=random`): a friend game started from a
   * finished room should start on the coin flip, not on whichever side the
   * player last chose in the friend dialog.
   */
  initialColor?: LandingColorPreference;
};
export type LandingPlayMode = 'lobby' | 'pvp' | 'pve';
export type LandingGameSpecId =
  | typeof GOMOKU_SPEC_ID
  | typeof GO_SPEC_ID
  | typeof DARK_CHESS_SPEC_ID
  | typeof DARK_XIANGQI_SPEC_ID
  | typeof JIEQI_SPEC_ID
  | typeof BANQI_SPEC_ID
  | typeof JUNGLE_SPEC_ID
  | typeof JUNGLE_FLIP_SPEC_ID
  | typeof FORTRESS_XIANGQI_SPEC_ID
  | typeof XIANGQI_SPEC_ID
  | typeof DUCK_XIANGQI_SPEC_ID
  | typeof ATOMIC_XIANGQI_SPEC_ID
  | typeof CRAZYHOUSE_XIANGQI_SPEC_ID
  | typeof MAHJONG_SPEC_ID
  | typeof XIANGQI_MAHJONG_SPEC_ID
  | typeof FFQ_BANQI_SPEC_ID
  | typeof THREE_KINGDOMS_BANQI_SPEC_ID
  // Chinese Checkers (#1232): offered while its build flag is on.
  | typeof CHINESE_CHECKERS_SPEC_ID;
type LandingTimePresetId = TimeControlId;
type LandingTimePreset = {
  id: LandingTimePresetId;
  label: string;
  initialMs: number;
  incrementMs: number;
  timeClass: TimeClass;
};
type LandingColorPreference = SetupColorPreference;
type LandingGameSpecCapabilities = SetupSideCapabilities;
export type LandingRoomSetup = {
  gameSpecId: LandingGameSpecId;
  rated: boolean;
  timeControl: {
    initialMs: number;
    incrementMs: number;
  };
  preferredColor: LandingColorPreference;
};
type LandingSetupPreference = {
  // Legacy single-slot engine pick (pre per-variant). Still read/written for
  // back-compat; `engineIdByGameSpec` is the source of truth going forward.
  engineId?: string;
  // Last-played engine per variant, so picking a banqi engine never clobbers the
  // remembered jieqi engine (and vice versa).
  engineIdByGameSpec?: Partial<Record<LandingGameSpecId, string>>;
  gameSpecId?: LandingGameSpecId;
  preferredColor?: LandingColorPreference;
  rated?: boolean;
  timePresetId?: LandingTimePresetId;
  // The slider pace of the last game, when it was not one of the presets.
  customTime?: CustomPace;
};
type LobbyTicketResponse = {
  pollAfterMs?: number;
  /** A withdraw answers `withdrawn`, or `matching` while a person's room is
   *  being made. */
  status?: 'waiting' | 'matched' | 'matching' | 'withdrawn';
  ticketId?: string;
  url?: string;
};
export type OpenLobbyRequest = {
  seekId?: string;
  gameSpecId?: string;
  rated?: boolean;
  timeControl: {
    initialMs: number;
    incrementMs: number;
  };
  waitingMs: number;
};
type RoomCreationFailure = FirstMoveOwedFailure & {
  error?: string;
  limit?: number;
};

const ENGINE_SEAT_RETRY_MS = 3_000;
// A room POST that answers inside this window starts the game with no status
// text at all; only a slower start says "Creating" and, for a bot game,
// "Checking bot availability." (a text that flashed for one frame read as noise).
const SLOW_START_NOTICE_MS = 600;
// A lobby join POST unanswered this long ends in the error path instead of
// leaving its control busy (#1415). A waiting ticket the server made anyway is
// never polled, so the server drops it from the list after its stale window.
export const LOBBY_JOIN_TIMEOUT_MS = 10_000;
/** How long a withdraw for a bot game may take before the search goes on. */
const LOBBY_WITHDRAW_TIMEOUT_MS = 5_000;
// How long a failed join's message stays up (the repo's 6 s notice floor).
export const LOBBY_JOIN_ERROR_MS = 6_000;
export const LANDING_TIME_PRESETS: LandingTimePreset[] = TIME_CONTROLS.map((tc) => ({
  id: tc.id,
  label: tc.label,
  initialMs: tc.initialMs,
  incrementMs: tc.incrementMs,
  timeClass: tc.timeClass,
}));

// Whether this variant's bot can play at this pace, from the shared policy in
// @mistboard/game (isAllowedEngineTimeControl) that the create route also
// rejects against. The fog bots play 5+5 and 10+5 only: their per-move floor
// outruns a 2s increment (#283), and a Fog bot holds an engine seat for the
// whole game, so long games are out too (#1431); see that policy for the detail.
// Naming the bot also drops a clock that one bot cannot play a whole game on
// (#1484).
function engineCanPlayPreset(
  gameSpecId: LandingGameSpecId,
  id: LandingTimePresetId,
  engineId: string | undefined,
): boolean {
  const preset = LANDING_TIME_PRESETS.find((candidate) => candidate.id === id);
  return preset !== undefined && isAllowedEngineTimeControl(gameSpecId, preset, engineId);
}

// The pace the picker preselects when the player has no stored choice: bot
// games start at the shared bot default (10+5 everywhere), human games at the
// variant's own default. The server resolves an omitted bot pace to the same
// defaultEngineTimeControl, so the two cannot disagree.
function defaultPresetForMode(
  gameSpecId: LandingGameSpecId,
  mode: LandingPlayMode,
): LandingTimePresetId {
  return mode === 'pve'
    ? defaultEngineTimeControl(gameSpecId).id
    : defaultTimePresetForSpec(gameSpecId);
}

// Lichess pairs every quick-pairing pool with its speed category (Bullet / Blitz /
// Rapid) under the clock. English-for-now, matching the rest of the lobby board.
// Which time-control presets the picker offers, per variant and mode. Tenant
// variants declare their own choices in the web registry; Fog Chess uses every
// official live control. Both the engine pin above and `rated` NARROW
// that set rather than replacing it, so a variant that does not offer a pace
// casually never offers it rated or against a bot either.
export function allowedTimePresetIds(
  gameSpecId: LandingGameSpecId,
  rated: boolean,
  mode: LandingPlayMode,
  engineId?: string,
): ReadonlySet<LandingTimePresetId> {
  const tenantLanding = webVariantTenantForSpecId(gameSpecId)?.landing;
  // The no-tenant-config fallback is fog chess. Its PvE takes 5+5 and 10+5 only
  // (#283, #1431), which narrows this set below for bot games.
  const offered = tenantLanding
    ? new Set<LandingTimePresetId>(tenantLanding.timePresetIds)
    : new Set<LandingTimePresetId>(LANDING_TIME_PRESETS.map((preset) => preset.id));
  const paced =
    mode === 'pve'
      ? new Set<LandingTimePresetId>(
          [...offered].filter((id) => engineCanPlayPreset(gameSpecId, id, engineId)),
        )
      : offered;
  if (!rated) return paced;
  // Same source as the server's rated allowlist: the `rated` flag on each
  // time-control spec (@mistboard/game), so the two cannot drift.
  const ratedIds = new Set<string>(RATED_TIME_CONTROLS.map((tc) => tc.id));
  return new Set<LandingTimePresetId>([...paced].filter((id) => ratedIds.has(id)));
}
// Whether an online seek in this variant may carry a custom clock (#1398), as
// the server's lobbyTakesCustomPace asks: its lobby offers every preset. Xiangqi
// Mahjong's lobby and FFQ banqi's keep to their own clocks. A people game has no
// bot floor, so Fog Chess and Fog Xiangqi take any clock here (decided
// 2026-12-12); the bot offer while a seek waits keeps the floor (joinLobbyFromPlay).
export function lobbyTakesCustomPace(gameSpecId: LandingGameSpecId): boolean {
  return (
    gameSpecId !== FFQ_BANQI_SPEC_ID &&
    gameSpecId !== XIANGQI_MAHJONG_SPEC_ID &&
    variantTakesCustomPace(allowedTimePresetIds(gameSpecId, false, 'lobby'))
  );
}
// Dark chess is always offered. Integrated tenant variants join the normal play
// entry points through their registry landing config.
export function enabledLandingVariantGameSpecs(
  mode: LandingPlayMode,
  locale: Locale,
): { gameSpecId: LandingGameSpecId; label: string }[] {
  const specs: { gameSpecId: LandingGameSpecId; label: string }[] = [
    { gameSpecId: DARK_CHESS_SPEC_ID, label: variantLabelForGameSpec(DARK_CHESS_SPEC_ID, locale) },
  ];
  // Each tenant's registry entry decides whether it appears in normal play-menu
  // entry points (Dark Xiangqi never does: it has no live room/lobby runtime).
  for (const tenant of webVariantTenants()) {
    if (!tenant.landing?.offerInMenu()) continue;
    if (!landingModeAllowed(tenant.gameSpecId, mode)) continue;
    specs.push({
      gameSpecId: tenant.gameSpecId as LandingGameSpecId,
      label: variantLabelForGameSpec(tenant.gameSpecId as LandingGameSpecId, locale),
    });
  }
  // The tenant registry iterates in import order, not the rail's order; present
  // the picker in the one canonical variant order shared with every surface.
  specs.sort(
    (a, b) => canonicalVariantOrderIndex(a.gameSpecId) - canonicalVariantOrderIndex(b.gameSpecId),
  );
  return specs;
}

export function variantLabelForGameSpec(gameSpecId: LandingGameSpecId, locale: Locale): string {
  // The catalog's exhaustive name table, not a local switch: the switch that
  // lived here had no duck case, so duck fell back to English in every locale
  // while its zh strings sat unused (aa91538e).
  const key = variantNameKeyForSpecId(gameSpecId);
  return key ? t(key, {}, locale) : gameSpecForId(gameSpecId).publicName;
}

function parseLandingGameSpecId(value: string): LandingGameSpecId {
  const tenant = webVariantTenantForSpecId(value);
  return tenant ? (tenant.gameSpecId as LandingGameSpecId) : DARK_CHESS_SPEC_ID;
}

// Fog Chess is the one picker row NOT sourced from the tenant registry:
// enabledLandingVariantGameSpecs hardcodes it, because ordinary fog rooms ride
// the pre-registry chess shell and the dark-chess tenant entry exists only for
// correspondence rooms (no landing config, so no acceptsDeepLink). Mirror that
// hardcode here or the picker offers a variant no link can name: without it,
// ?variant=dark-chess resolved to undefined and the dialog fell through to
// `storedPreference ?? fallback` below, so a player whose last PvP setup was
// jieqi opened a Jieqi dialog from a Fog Chess link (measured 2026-09-04).
//
// The rest stays keyed on the tenant's own acceptsDeepLink, which is
// DELIBERATELY wider than offerInMenu: a menu-hidden surface has no other
// door, and the soft-link branch in the dialog exists to seat it.
/** Whether a play deep link can name this spec, i.e. whether the dialog will
 *  actually open ON it rather than falling through to the player's stored
 *  preference. The post-game invite gates on this so the two cannot disagree.
 *  `mode` is the dialog mode the link opens in: a bot-only variant (Go 9x9)
 *  accepts a Computer link and refuses a friend or lobby one. */
export function landingPlayDeepLinkAccepts(
  variant: string,
  mode: LandingPlayMode = 'pvp',
): boolean {
  return deepLinkInitialVariant(variant, mode) !== undefined;
}

// `tc=corr&days=<n>` on a play deep link reopens setup on Correspondence at that
// pace (the sign-in referrer from a correspondence setup carries it). A pace the
// picker does not offer is ignored, and the dialog keeps real time.
function deepLinkCorrespondenceDays(params: URLSearchParams): number | null {
  if (params.get('tc') !== 'corr') return null;
  const days = Number(params.get('days') ?? DEFAULT_CORRESPONDENCE_DAYS);
  return (DAYS_PER_MOVE_OPTIONS as readonly number[]).includes(days) ? days : null;
}

function deepLinkInitialVariant(
  variant: string | null,
  mode: LandingPlayMode,
): LandingGameSpecId | undefined {
  if (variant === DARK_CHESS_SPEC_ID) return DARK_CHESS_SPEC_ID;
  const tenant = variant ? webVariantTenantForSpecId(variant) : null;
  if (tenant?.landing?.acceptsDeepLink() && landingModeAllowed(tenant.gameSpecId, mode))
    return tenant.gameSpecId as LandingGameSpecId;
  return undefined;
}

function landingModeAllowed(gameSpecId: GameSpecId, mode: LandingPlayMode): boolean {
  return webVariantTenantForSpecId(gameSpecId)?.landing?.modes?.includes(mode) ?? true;
}
// UI-only placeholder shown in the engine picker before /api/engines/playable
// resolves (or if every retry fails). It is NOT a real, submittable engine: the
// id is a sentinel the server rejects with 400 invalid_engine, so it can never
// produce a game. We label it "Misty" (the brand) instead of the old built-in
// "Random Legal v1" so a slow or failed load never shows a wrong opponent name.
// landing.ts retries the fetch and refetches on refocus to shrink this window to
// near-zero; the real roster ("Misty 1.0") swaps in the moment the API lands.
export const PENDING_ENGINE_ID = 'pending-engine';
export function fallbackPlayableEngines(): PlayableEngine[] {
  return [{ id: PENDING_ENGINE_ID, name: 'Misty', familyName: 'Misty', kind: 'builtin' }];
}

/** A correspondence pace as a short label ("3 days/move", "1 day/move"). */
export function daysPerMoveLabel(days: number, locale: Locale): string {
  return days === 1
    ? t('lobby.oneDayPerMove', {}, locale)
    : t('lobby.daysPerMove', { days }, locale);
}

// How the play panel hands off to a freshly created/matched room. Defaults to a
// full document navigation; mountLanding swaps in an in-place SPA transition so
// the starting click's user activation carries into the room (lets the engine's
// opening move sound without a fresh in-room gesture — see live-sound.ts).
type RoomNavigator = (url: string) => void;
const fullReloadNavigator: RoomNavigator = (url) => {
  window.location.href = url;
};
let roomNavigator: RoomNavigator = fullReloadNavigator;
export function setRoomNavigator(nav: RoomNavigator | null): void {
  roomNavigator = nav ?? fullReloadNavigator;
}

// The currently open setup dialog's close handler, if any. An in-place room
// transition must dismiss the dialog (it lives on document.body, outside #app,
// so the DOM swap would otherwise strand it and its document-level keydown
// listener).
type SetupDialogCloseHow = 'started' | 'dismissed' | 'navigated';
let activeDialogClose: ((how: SetupDialogCloseHow) => void) | null = null;
export function closeActiveLandingDialog(how: SetupDialogCloseHow = 'navigated'): void {
  activeDialogClose?.(how);
}

/** Leave the homepage for another page through the same navigator the room
 *  starts use (a full load, or mountLanding's in-place transition). */
export function navigateFromLanding(url: string): void {
  roomNavigator(url);
}

function navigateFromSetup(url: string): void {
  // Mark and close before either a full reload or the SPA teardown can run.
  closeActiveLandingDialog('started');
  noteInAppRoomEntry(url);
  roomNavigator(url);
}

// What had focus when the setup dialog first opened, so closing it hands focus
// back. A mode switch closes and reopens the dialog; that swap keeps the
// original opener and the page's scroll lock instead of bouncing either.
let setupDialogOpener: HTMLElement | null = null;
let setupDialogReopening = false;
const SETUP_SCROLL_LOCK_CLASS = 'landing-setup-open';

/** At the homepage's phone width (landingPhoneMediaQuery, 719px and under)
 *  the setup dialog is a bottom sheet: one variant row that opens a list,
 *  every choice expanded as a compact row, Start pinned in a footer. Wider
 *  screens keep the centred dialog with the variant grid. */
function isPhoneSetupViewport(): boolean {
  return (
    typeof window.matchMedia === 'function' && window.matchMedia(landingPhoneMediaQuery).matches
  );
}

const SETUP_FOCUSABLE_SELECTOR =
  'button:not([disabled]), select:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

export function buildLandingPlayPanel(
  engines: PlayableEngine[],
  options: { locale?: Locale; showLobbyRequests?: boolean } = {},
): HTMLElement {
  const locale = options.locale ?? currentLocale();
  const panel = document.createElement('aside');
  panel.className = 'landing-play-panel';
  panel.setAttribute('aria-label', t('play.startPlaying', {}, locale));

  const availableEngines = engines.length > 0 ? engines : fallbackPlayableEngines();
  const defaultEngineId = availableEngines[0]?.id;

  // One entry point, opening on the last opponent choice; a first visit starts
  // with Computer, whose opponent is always available.
  const playButton = landingPlayAction(t('play.playGame', {}, locale), 'play');
  playButton.classList.add('landing-play-action-primary');
  playButton.addEventListener('click', () => {
    const storedMode = loadLastSetupMode();
    openLandingSetupDialog({
      engineId: defaultEngineId,
      engines: availableEngines,
      locale,
      mode: storedMode ?? 'pve',
      modeSwitcher: true,
      source: 'hero',
      modeFrom: storedMode ? 'stored' : 'default',
      // Same rule as a mode switch: Friend and Online rate alike, bot games never do.
      ratedDisabled: !storedMode || storedMode === 'pve' ? undefined : !isRatedModeEnabled(),
    });
  });
  panel.append(playButton);
  // Under Play a game after a ladder win with a stronger rung above (#1450).
  // It opens the same setup as Play a game, on the next bot at the last pace.
  const nextLevel = buildLandingNextLevel((target) => {
    const pace = target.timeControl
      ? LANDING_TIME_PRESETS.find(
          (preset) =>
            preset.initialMs === target.timeControl?.initialMs &&
            preset.incrementMs === target.timeControl?.incrementMs,
        )
      : undefined;
    openLandingSetupDialog({
      engineId: defaultEngineId,
      initialEngineId: target.engineId,
      engines: availableEngines,
      initialGameSpecId: deepLinkInitialVariant(target.gameSpecId, 'pve'),
      locale,
      mode: 'pve',
      modeSwitcher: true,
      source: 'next-level',
      ...(pace ? { initialTimePresetId: pace.id } : {}),
    });
  }, locale);
  if (nextLevel) panel.append(nextLevel);

  if (options.showLobbyRequests) {
    panel.append(buildLobbyRequestsWindow(locale));
  }
  return panel;
}

type LandingPlayIcon = 'computer' | 'friend' | 'lobby' | 'play';
const LANDING_PLAY_ICON_ID: Record<LandingPlayIcon, UiIconName> = {
  computer: 'play-engine',
  friend: 'challenge-friend',
  lobby: 'find-opponent',
  play: 'play-game',
};

function landingPlayAction(label: string, icon: LandingPlayIcon): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `landing-play-action landing-play-action-${icon} landing-play-action-dobutsu`;
  appendLandingActionContent(button, label, icon);
  return button;
}

function appendLandingActionContent(
  element: HTMLAnchorElement | HTMLButtonElement,
  label: string,
  icon: LandingPlayIcon,
): void {
  const iconEl = document.createElement('span');
  iconEl.className = 'landing-play-icon landing-play-icon-dobutsu';
  iconEl.setAttribute('aria-hidden', 'true');
  iconEl.append(buildUiIcon(LANDING_PLAY_ICON_ID[icon]));
  const labelEl = document.createElement('span');
  labelEl.className = 'landing-play-action-label';
  labelEl.textContent = label;
  element.append(iconEl, labelEl);
}

export function buildLobbyRequestsWindow(
  locale: Locale = currentLocale(),
  options: { hydrate?: boolean } = {},
): HTMLElement {
  const shell = document.createElement('section');
  shell.className = 'landing-lobby-requests';
  shell.setAttribute('aria-label', t('play.openPairingRequests', {}, locale));

  const header = document.createElement('div');
  header.className = 'landing-lobby-requests-header';
  const title = document.createElement('strong');
  title.textContent = t('play.openRequests', {}, locale);
  const count = document.createElement('span');
  count.textContent = t('play.checking', {}, locale);
  header.append(title, count);

  const list = document.createElement('div');
  list.className = 'landing-lobby-requests-list';
  // Placeholder row with the empty-state's exact markup so the window reserves
  // its usual one-row footprint from first paint; render() replaces it, so the
  // common no-requests answer lands without any shift.
  const placeholder = document.createElement('p');
  placeholder.className = 'landing-lobby-requests-empty';
  placeholder.textContent = ' ';
  list.append(placeholder);

  const joinError = lobbyJoinErrorNotice();
  shell.append(header, joinError.el, list);

  const render = (requests: OpenLobbyRequest[]) => {
    count.textContent = t('play.waitingCount', { count: requests.length }, locale);
    list.replaceChildren();
    if (requests.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'landing-lobby-requests-empty';
      empty.textContent = t('play.noOpenRequests', {}, locale);
      list.append(empty);
      return;
    }
    for (const request of requests) {
      list.append(lobbyRequestRow(request, locale, joinError.show));
    }
  };

  const refresh = async () => {
    try {
      const requests = await fetchOpenLobbyRequests();
      render(requests);
    } catch (err) {
      console.warn(err);
      count.textContent = t('play.unavailable', {}, locale);
      list.replaceChildren();
      const empty = document.createElement('p');
      empty.className = 'landing-lobby-requests-empty';
      empty.textContent = t('play.openRequestsLoadFailed', {}, locale);
      list.append(empty);
    }
  };

  // The prerendered shell renders the frame only (hydrate: false): fetching and
  // polling start when the client builds its live copy.
  if (options.hydrate !== false) {
    void refresh();
    const refreshTimer = window.setInterval(() => {
      if (!document.body.contains(shell)) {
        window.clearInterval(refreshTimer);
        return;
      }
      void refresh();
    }, 3_000);
  }

  return shell;
}

// Engine "seeds": rotating always-available bot seeks rendered as a compact
// lichess-lobby-style hook table at the top of the Lobby tab, so the seeks
// surface is never an empty table at zero human liquidity. These are NOT server
// seeks: the pool is derived client-side from one six-hour UTC bucket, so every
// visitor agrees on the lineup and an open page never changes rows underneath
// them. The bucket picks which variants show, and for each row which rung of
// its ladder and which clock (landingLobbyBotOffer); the xiangqi ladder block
// is the one fixed thing, so it can be climbed. One click creates and joins
// the PvE room directly (no setup dialog); the server resolves the concrete
// engine from the bot identity.
type LandingEngineSeed = {
  botId: string;
  botName: string;
  gameSpecId: LandingGameSpecId;
  variantLabel: string;
  timeControlId: TimeControlId;
};

const LANDING_ENGINE_SEED_VARIANT_COUNT = 6;

// A seed only lists when its variant is currently offered: dark chess is always
// on; tenant variants follow the same offerInMenu gate as every play menu.
function landingSeedVariantOffered(gameSpecId: LandingGameSpecId): boolean {
  if (gameSpecId === DARK_CHESS_SPEC_ID) return true;
  return webVariantTenantForSpecId(gameSpecId)?.landing?.offerInMenu() === true;
}

function landingEngineSeeds(locale: Locale, rotationBucket: number): LandingEngineSeed[] {
  const desired = landingBotLineup(rotationBucket);
  const picked = desired.filter(landingSeedVariantOffered);
  // Kill-switched variants drop out without shrinking the table when another
  // supported live variant can backfill the slot.
  for (const gameSpecId of LANDING_HERO_BOT_GAME_SPEC_IDS) {
    if (picked.length >= LANDING_ENGINE_SEED_VARIANT_COUNT) break;
    if (!picked.includes(gameSpecId) && landingSeedVariantOffered(gameSpecId)) {
      picked.push(gameSpecId);
    }
  }
  return (
    picked
      .sort((a, b) => canonicalVariantOrderIndex(a) - canonicalVariantOrderIndex(b))
      .map((gameSpecId) =>
        landingLobbyBotOffer(gameSpecId, {
          bucket: rotationBucket,
          allowedPaces: [...allowedTimePresetIds(gameSpecId, false, 'pve')],
        }),
      )
      .filter((offer): offer is NonNullable<typeof offer> => offer !== null)
      // Xiangqi expands into its whole ladder. The expansion runs after the
      // variant sort, so the ladder has to carry its own order (ascending by
      // level) rather than inherit one.
      .flatMap((offer) =>
        offer.gameSpecId === XIANGQI_SPEC_ID ? landingXiangqiBotOffers() : [offer],
      )
      .map((offer) => ({
        ...offer,
        variantLabel: variantLabelForGameSpec(offer.gameSpecId, locale),
      }))
  );
}

/** Opponent cell shared by every hook row: kind glyph, name, variant, and an
 *  explicit Bot/Human tag. Bots and humans sit in one list (humans first), so
 *  each row has to say what it is on its own rather than lean on a section
 *  heading above it. */
function lobbyPlayerCell(opts: {
  kind: 'bot' | 'human';
  name: string;
  variantLabel: string;
  locale: Locale;
}): HTMLElement {
  const player = document.createElement('span');
  player.className = 'landing-lobby-seed-player';

  const opponent = document.createElement('span');
  opponent.className = 'landing-lobby-seed-opponent';
  // The name rides its own span so a phone-width row can ellipsize it: a bare
  // text node inside this inline-flex box is an anonymous flex item, and
  // text-overflow does not reach one.
  const opponentName = document.createElement('span');
  opponentName.className = 'landing-lobby-seed-opponent-name';
  opponentName.textContent = opts.name;
  opponent.append(
    buildUiIcon(opts.kind === 'bot' ? 'play-engine' : 'player-human', 'landing-lobby-seed-boticon'),
    opponentName,
  );

  const variant = document.createElement('span');
  variant.className = 'landing-lobby-seed-variant';
  variant.textContent = opts.variantLabel;

  const tag = document.createElement('span');
  tag.className = `landing-lobby-kind landing-lobby-kind-${opts.kind}`;
  tag.textContent = t(opts.kind === 'bot' ? 'lobby.tagBot' : 'lobby.tagHuman', {}, opts.locale);

  player.append(opponent, variant, tag);
  return player;
}

function engineSeedRow(seed: LandingEngineSeed, locale: Locale): HTMLElement {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'landing-lobby-seed';
  // The rating hydrate pass (and tests) address rows by bot + variant + pace.
  row.dataset.botId = seed.botId;
  row.dataset.gameSpec = seed.gameSpecId;
  const timeControl = TIME_CONTROLS.find((spec) => spec.id === seed.timeControlId);
  if (timeControl) row.dataset.timeClass = timeControl.timeClass;
  const botDisplayName = localizedBotName(seed.botName, locale);
  row.setAttribute(
    'aria-label',
    `${t('play.playEngine', {}, locale)}: ${seed.variantLabel}, ${botDisplayName}`,
  );

  const thumb = document.createElement('span');
  thumb.className = 'landing-lobby-seed-thumb';
  thumb.setAttribute('aria-hidden', 'true');
  const miniId = variantMiniIdForGameSpec(seed.gameSpecId);
  if (miniId) {
    thumb.innerHTML = renderVariantMarker(miniId, {
      size: 40,
      label: `${seed.variantLabel} marker`,
    });
  }

  const player = lobbyPlayerCell({
    kind: 'bot',
    name: botDisplayName,
    variantLabel: seed.variantLabel,
    locale,
  });

  const rating = document.createElement('span');
  rating.className = 'landing-lobby-seed-rating';
  rating.textContent = '—';

  const time = document.createElement('span');
  time.className = 'landing-lobby-seed-time';
  time.textContent = timeControl ? timeControl.label.replace(/\s+/g, '') : '';

  // Mode cell (lichess's speed glyph + Casual/Rated). Bot games are always
  // casual, and this cell doubles as the row's status slot: the one-click start
  // swaps its contents for "Starting" / "Could not start".
  const mode = document.createElement('span');
  mode.className = 'landing-lobby-seed-cta landing-lobby-td-mode';
  const idleMode = (): Node[] => [
    ...(timeControl ? [buildSpeedIcon(timeControl.timeClass)] : []),
    document.createTextNode(t('play.casual', {}, locale)),
  ];
  mode.append(...idleMode());

  row.append(thumb, player, rating, time, mode);
  bindBotPlayControl(
    row,
    () => ({
      botId: seed.botId,
      gameSpecId: seed.gameSpecId,
      ...(timeControl
        ? {
            timeControl: { initialMs: timeControl.initialMs, incrementMs: timeControl.incrementMs },
          }
        : {}),
      preferredColor: 'random',
    }),
    {
      source: 'lobby-bot',
      onStateChange: (state) => {
        if (state === 'pending') mode.textContent = t('lobby.botStarting', {}, locale);
        else if (state === 'error') mode.textContent = t('lobby.botStartFailed', {}, locale);
        else mode.replaceChildren(...idleMode());
      },
    },
  );
  return row;
}

// Minimal slice of GET /api/bots used to decorate seed rows with ratings.
type LandingBotRosterRating = {
  gameSpecId: string;
  timeClass: string;
  rating: number;
  provisional?: boolean;
};
type LandingBotRosterEntry = { id: string; ratings?: LandingBotRosterRating[] };

// Best rating for a seed: the seed's own variant + time class, else the
// variant's blitz rating, else any rating recorded for the variant.
function seedRosterRating(
  ratings: LandingBotRosterRating[],
  gameSpecId: string,
  timeClass: string | undefined,
): LandingBotRosterRating | undefined {
  const forSpec = ratings.filter((entry) => entry.gameSpecId === gameSpecId);
  return (
    forSpec.find((entry) => entry.timeClass === timeClass) ??
    forSpec.find((entry) => entry.timeClass === 'blitz') ??
    forSpec[0]
  );
}

function fillSeedRatings(seedsBlock: HTMLElement, bots: LandingBotRosterEntry[]): void {
  for (const row of seedsBlock.querySelectorAll<HTMLElement>('.landing-lobby-seed')) {
    const cell = row.querySelector<HTMLElement>('.landing-lobby-seed-rating');
    if (!cell) continue;
    const bot = bots.find((entry) => entry.id === row.dataset.botId);
    if (!bot?.ratings) continue;
    const rating = seedRosterRating(bot.ratings, row.dataset.gameSpec ?? '', row.dataset.timeClass);
    if (!rating) continue;
    // The number is an engine-pool rating (engines against engines, random play
    // anchored at 1500), not the human Glicko scale: Pikafish went 23-0 against
    // humans at a number that reads like a club player. Printed in the rating
    // column it invites lichess's own "2000 bot plays like 1250" complaint, so
    // the cell keeps its dash and the number lives in a tooltip that names the
    // scale it is on (#373). The data attribute keeps it addressable.
    const poolRating = `${Math.round(rating.rating)}${rating.provisional ? '?' : ''}`;
    const label = t('lobby.enginePoolRating', { rating: poolRating });
    cell.dataset.poolRating = poolRating;
    cell.title = label;
    row.title = label;
  }
}

// ── Quick pairing: promoted pools that START, not pickers that open a dialog ──
// One row per flagship variant, one chip per time control it offers. A chip
// click posts the open seek immediately (real pairing, waiting inline) and the
// trailing Computer chip creates the bot room outright. Nothing here opens the
// setup dialog: the whole point of the tab is to remove that step, so every
// choice the dialog would ask for is baked into the cell you clicked (casual,
// random color, standard start).
const QUICK_PAIR_COLUMN_IDS: TimeControlId[] = ['1m1', '3m2', '5m5'];
// How many variants get a promoted pool row. Order is the canonical product
// order, with the player's last played game lifted to the first row. Sized to the full
// product catalog (config/product-profile.json), so in prod every playable
// variant gets a pool row and the grid fills the card instead of trailing off
// into dead space; the cap only bites in the lab profile, where the parked
// variants would otherwise stretch the panel well past the tabs beside it.
const QUICK_PAIR_ROW_COUNT = 11;

// One pool = one variant at one clock, the granularity a chip pairs at. Shared
// by the chip index and the open-seek counter so the two can only agree.
function quickPairPoolKey(gameSpecId: string, initialMs: number, incrementMs: number): string {
  return `${gameSpecId}|${initialMs}|${incrementMs}`;
}

type QuickPairPools = {
  element: HTMLElement;
  /** Re-badge the chips from the open-seek poll the Lobby tab already runs. A
   *  pool somebody is already waiting in is the one click that pairs INSTANTLY,
   *  and at our liquidity that is the difference between playing now and
   *  queueing into an empty pool, so it belongs on the chip. */
  applyOpenSeeks: (requests: OpenLobbyRequest[]) => void;
};

function buildQuickPairPools(locale: Locale): QuickPairPools {
  const wrap = document.createElement('div');
  wrap.className = 'landing-quickpair-pools';

  const status = document.createElement('p');
  status.className = 'landing-quickpair-status';
  status.hidden = true;

  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'landing-quickpair-cancel';
  cancel.textContent = t('setup.cancel', {}, locale);
  cancel.hidden = true;

  // Only one seek at a time: starting a second pool cancels the first (and
  // deletes its ticket) rather than queueing the player into two pools.
  let cancelPending: (() => void) | null = null;
  const chipResets: (() => void)[] = [];
  // Pool key → the chips that pair into it, so the open-seek poll can badge them
  // without re-rendering the grid out from under a click.
  const chipsByPool = new Map<
    string,
    { chip: HTMLButtonElement; badge: HTMLElement; label: string }[]
  >();
  const clearPending = (): void => {
    cancelPending?.();
    cancelPending = null;
    for (const reset of chipResets) reset();
    status.hidden = true;
    status.textContent = '';
    cancel.hidden = true;
  };
  cancel.addEventListener('click', clearPending);

  const head = document.createElement('div');
  head.className = 'landing-quickpair-row landing-quickpair-head';
  const columns = QUICK_PAIR_COLUMN_IDS.map((id) =>
    TIME_CONTROLS.find((spec) => spec.id === id),
  ).filter((spec): spec is (typeof TIME_CONTROLS)[number] => Boolean(spec));
  head.append(headCell(''), headCell(''));
  for (const column of columns) head.append(headCell(column.label.replace(/\s+/g, '')));
  head.append(headCell(t('play.opponentEngine', {}, locale)));
  wrap.append(head);

  const specs = withLastPlayedFirst(
    enabledLandingVariantGameSpecs('pvp', locale),
    lastPlayedVariant(),
  ).slice(0, QUICK_PAIR_ROW_COUNT);
  for (const { gameSpecId, label } of specs) {
    const row = document.createElement('div');
    row.className = 'landing-quickpair-row';
    row.dataset.gameSpec = gameSpecId;

    const thumb = document.createElement('span');
    thumb.className = 'landing-lobby-seed-thumb';
    thumb.setAttribute('aria-hidden', 'true');
    const miniId = variantMiniIdForGameSpec(gameSpecId);
    if (miniId) {
      thumb.innerHTML = renderVariantMarker(miniId, { size: 40, label: `${label} marker` });
    }
    const name = document.createElement('span');
    name.className = 'landing-quickpair-variant';
    name.textContent = label;
    row.append(thumb, name);

    // The pool chips on this row pair humans; the Computer chip below is PvE and
    // takes its own (possibly narrower) set.
    const allowed = allowedTimePresetIds(gameSpecId, false, 'pvp');
    for (const column of columns) {
      if (!allowed.has(column.id)) {
        const gap = document.createElement('span');
        gap.className = 'landing-quickpair-gap';
        row.append(gap);
        continue;
      }
      const chipLabel = column.label.replace(/\s+/g, '');
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'landing-quickpair-chip';
      chip.dataset.timeControl = column.id;
      chip.setAttribute('aria-label', `${label} ${chipLabel}`);
      // The chip keeps showing its time control while waiting (the status line
      // below and the highlighted chip carry the state). joinLobbyFromPlay
      // writes its "Waiting" / "Try again" text into the first
      // `.landing-play-action-label` it finds, so that node is a visually
      // hidden live label rather than the chip's own text — otherwise the chip
      // would resize and wrap mid-pool.
      const chipText = document.createElement('span');
      chipText.className = 'landing-quickpair-chip-text';
      chipText.textContent = chipLabel;
      const chipState = document.createElement('span');
      chipState.className = 'landing-play-action-label landing-quickpair-chip-state';
      chipState.textContent = chipLabel;
      // Liquidity badge: how many people are already waiting in THIS pool. It
      // sits absolutely on the chip's corner so a pool filling up never reflows
      // the grid, and stays empty (not "0") when the pool is cold.
      const badge = document.createElement('span');
      badge.className = 'landing-quickpair-waiting';
      badge.setAttribute('aria-hidden', 'true');
      badge.hidden = true;
      chip.append(chipText, chipState, badge);
      const poolChips = chipsByPool.get(
        quickPairPoolKey(gameSpecId, column.initialMs, column.incrementMs),
      );
      const chipEntry = { chip, badge, label: `${label} ${chipLabel}` };
      if (poolChips) poolChips.push(chipEntry);
      else
        chipsByPool.set(quickPairPoolKey(gameSpecId, column.initialMs, column.incrementMs), [
          chipEntry,
        ]);
      chipResets.push(() => {
        chip.disabled = false;
        chip.removeAttribute('aria-busy');
        chip.classList.remove('is-waiting');
        chipState.textContent = chipLabel;
      });
      chip.addEventListener('click', () => {
        clearPending();
        chip.classList.add('is-waiting');
        status.hidden = false;
        cancel.hidden = false;
        // Quick pairing posts casual seeks: rated pairing still lives in the
        // setup dialog, where the rated gate and its sign-in check are wired.
        cancelPending = joinLobbyFromPlay(
          chip,
          {
            gameSpecId,
            rated: false,
            timeControl: { initialMs: column.initialMs, incrementMs: column.incrementMs },
            preferredColor: 'random',
          },
          status,
          locale,
          undefined,
          // The grid's own Cancel sits beside the box.
          { startSource: 'quick-pair', standIn: {}, onWithdrawn: clearPending },
        );
      });
      row.append(chip);
    }

    const botOffer = landingVariantSupportsPve(gameSpecId)
      ? landingBotOffer(gameSpecId, {
          rememberedXiangqiBotId: rememberedPveEngine(XIANGQI_SPEC_ID),
          rememberedJieqiBotId: rememberedPveEngine(JIEQI_SPEC_ID),
        })
      : null;
    if (botOffer) {
      // The shared bot policy names the pace; retain the first-offered fallback
      // so a future variant with narrower clocks cannot render a dead control.
      // Resolved against the PvE set, not the human-pool one above, so a pace
      // the engine cannot play (engineCanPlayPreset) cannot be widened back here.
      //
      // Looked up in LANDING_TIME_PRESETS, NOT in `columns`: the bot chip is
      // appended after the grid rather than being one of its cells, so it is
      // not confined to the pooled column paces. Searching `columns` silently
      // dropped any offer priced outside QUICK_PAIR_COLUMN_IDS onto the
      // fallback — which is the FIRST preset, ie. the fastest — so a variant
      // defaulting to 10+5 advertised 10+5 and started the game at 1+1.
      const botAllowed = allowedTimePresetIds(gameSpecId, false, 'pve');
      const botControl =
        LANDING_TIME_PRESETS.find(
          (preset) => preset.id === botOffer.timeControlId && botAllowed.has(preset.id),
        ) ?? LANDING_TIME_PRESETS.find((preset) => botAllowed.has(preset.id));
      const botChip = document.createElement('button');
      botChip.type = 'button';
      botChip.className = 'landing-quickpair-chip landing-quickpair-bot';
      botChip.dataset.botId = botOffer.botId;
      botChip.setAttribute('aria-label', `${t('play.playEngine', {}, locale)}: ${label}`);
      botChip.append(
        buildUiIcon('play-engine', 'landing-lobby-seed-boticon'),
        document.createTextNode(botControl ? botControl.label.replace(/\s+/g, '') : ''),
      );
      bindBotPlayControl(
        botChip,
        () => ({
          botId: botOffer.botId,
          gameSpecId,
          ...(botControl
            ? {
                timeControl: {
                  initialMs: botControl.initialMs,
                  incrementMs: botControl.incrementMs,
                },
              }
            : {}),
          preferredColor: 'random',
        }),
        {
          pendingLabel: t('lobby.botStarting', {}, locale),
          errorLabel: t('lobby.botStartFailed', {}, locale),
          source: 'quick-pair',
        },
      );
      row.append(botChip);
    } else {
      const gap = document.createElement('span');
      gap.className = 'landing-quickpair-gap';
      row.append(gap);
    }

    wrap.append(row);
  }

  const statusRow = document.createElement('div');
  statusRow.className = 'landing-quickpair-statusrow';
  statusRow.append(status, cancel);
  wrap.append(statusRow);

  const applyOpenSeeks = (requests: OpenLobbyRequest[]): void => {
    const counts = new Map<string, number>();
    for (const request of requests) {
      // These chips post casual seeks, so a rated hook is a DIFFERENT pool even
      // at the same variant and clock: counting it here would promise an instant
      // pair that never comes.
      if (request.rated) continue;
      const key = quickPairPoolKey(
        request.gameSpecId ?? DARK_CHESS_SPEC_ID,
        request.timeControl.initialMs,
        request.timeControl.incrementMs,
      );
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const [key, chips] of chipsByPool) {
      const count = counts.get(key) ?? 0;
      for (const { chip, badge, label } of chips) {
        // The pool you are personally sitting in counts YOUR ticket, and the
        // chip already says so in accent. Badging it "1" would read as somebody
        // to pair with; anyone actually there would have matched you instantly.
        const own = chip.classList.contains('is-waiting');
        chip.classList.toggle('has-waiting', count > 0 && !own);
        badge.hidden = count === 0 || own;
        badge.textContent = count > 0 && !own ? String(count) : '';
        chip.setAttribute(
          'aria-label',
          count > 0 && !own ? `${label}, ${t('play.waitingCount', { count }, locale)}` : label,
        );
      }
    }
  };

  return { element: wrap, applyOpenSeeks };
}

function headCell(label: string): HTMLElement {
  const cell = document.createElement('span');
  cell.textContent = label;
  return cell;
}

// The homepage lobby board (lichess / PlayStrategy-shaped): three tabs over a
// framed panel — Lobby (a standing engine-seed list plus open real-time human
// seeks as a Game/Time/Mode table), Quick pairing (the time-control pool grid),
// and Correspondence (open days-per-move seeks). The "start a game" CTAs stay in
// the right column; this is the browse-and-join surface. Reuses the existing
// lobby fetch/join, setup dialog, and presets.
export function buildLobbyPanel(
  locale: Locale = currentLocale(),
  options: { hydrate?: boolean } = {},
): HTMLElement {
  // Capture once per mount: crossing a six-hour boundary never swaps a row
  // underneath someone already browsing the panel.
  const rotationBucket = landingBotRotationBucket();
  const board = document.createElement('section');
  board.className = 'landing-lobby-board';
  board.setAttribute('aria-label', t('play.openPairingRequests', {}, locale));

  // Lobby leads: the standing engine seeds keep it populated at zero human
  // liquidity, and live player seeks surface there the moment they exist. Quick
  // pairing (the variant quick-play grid) and Correspondence follow.
  const tabDefs: { id: string; label: string }[] = [
    { id: 'lobby', label: t('lobby.tabLobby', {}, locale) },
    { id: 'quick', label: t('lobby.tabQuick', {}, locale) },
    { id: 'correspondence', label: t('lobby.tabCorrespondence', {}, locale) },
  ];
  const tabBar = document.createElement('div');
  tabBar.className = 'landing-lobby-tabs';
  tabBar.setAttribute('role', 'tablist');
  const tabButtons = new Map<string, HTMLButtonElement>();
  const panels = new Map<string, HTMLElement>();

  const selectTab = (id: string): void => {
    for (const def of tabDefs) {
      const active = def.id === id;
      tabButtons.get(def.id)?.classList.toggle('is-active', active);
      tabButtons.get(def.id)?.setAttribute('aria-selected', active ? 'true' : 'false');
      const panel = panels.get(def.id);
      if (panel) panel.hidden = !active;
    }
  };
  for (const def of tabDefs) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'landing-lobby-tab';
    button.setAttribute('role', 'tab');
    button.textContent = def.label;
    button.addEventListener('click', () => selectTab(def.id));
    tabButtons.set(def.id, button);
    tabBar.append(button);
  }

  // Lobby tab: one lichess-shaped hook table. A single header sits at the top of
  // the panel and every row below it (bots and humans alike) shares the same
  // five-column grammar — marker / opponent / rating / time / mode — so the
  // columns line up straight down the panel. Bots and humans share ONE list with
  // human seeks on top; each row carries its own Bot/Human tag instead of
  // sitting under a section heading. The first two header cells stay blank
  // (lichess labels only the right-hand columns).
  const lobbyPanelEl = document.createElement('div');
  lobbyPanelEl.className = 'landing-lobby-tabpanel landing-lobby-flush';
  lobbyPanelEl.setAttribute('role', 'tabpanel');
  const lobbyHead = document.createElement('div');
  lobbyHead.className = 'landing-lobby-thead';
  for (const label of [
    '',
    '',
    t('lobby.colRating', {}, locale),
    t('lobby.colTime', {}, locale),
    t('lobby.colMode', {}, locale),
  ]) {
    const cell = document.createElement('span');
    cell.textContent = label;
    lobbyHead.append(cell);
  }
  // Human seeks lead the list; the bot block below them keeps the surface
  // populated at zero human liquidity. Two containers, one visual list: the
  // human half re-renders on every poll while the bot half is built once (and
  // decorated with ratings later), so they stay separate elements.
  const lobbyRows = document.createElement('div');
  lobbyRows.className = 'landing-lobby-tbody';

  const seeds = landingEngineSeeds(locale, rotationBucket);
  const seedsBlock = document.createElement('div');
  seedsBlock.className = 'landing-lobby-seeds';
  for (const seed of seeds) seedsBlock.append(engineSeedRow(seed, locale));

  // Sits outside the rows the 3 s poll rebuilds, so a failed join's message
  // outlives the redraw of the row it came from.
  const joinError = lobbyJoinErrorNotice();

  lobbyPanelEl.append(lobbyHead, lobbyRows, joinError.el, seedsBlock);
  // No human seeks simply means no human rows: the bot rows below carry the
  // list, so an empty-state line would only add noise above them.
  const renderLobby = (requests: OpenLobbyRequest[]): void => {
    lobbyRows.replaceChildren(
      ...requests.map((request) => lobbyTableRow(request, locale, joinError.show)),
    );
    // One poll feeds both tabs: the same open seeks that fill this table are
    // what make a Quick pairing chip an instant match rather than a queue.
    quickPairPools.applyOpenSeeks(requests);
  };

  // Quick pairing tab: the variant catalog, filling the panel edge to edge (no
  // inset card inside the card). A variant opens the vetted setup dialog, which
  // owns the opponent choice via its own Computer / A friend / Anyone switcher,
  // plus time control, engine resolution, and color. The tab used to carry its
  // own Computer/Friend toggle at the bottom; that duplicated the dialog's
  // switcher, so the card just opens the dialog on the mode the variant can
  // actually serve (engine when it has one, otherwise a friend challenge).
  const quickPanelEl = document.createElement('div');
  quickPanelEl.className = 'landing-lobby-tabpanel landing-lobby-flush landing-lobby-quickpair';
  quickPanelEl.setAttribute('role', 'tabpanel');
  quickPanelEl.hidden = true;

  const quickPairPools = buildQuickPairPools(locale);
  quickPanelEl.append(quickPairPools.element);

  // Correspondence tab: open days-per-move seeks (they carry a creator name). A row
  // links to the challenge/accept page.
  const corrBoard = buildCorrespondenceSeekBoard(locale);
  const corrPanelEl = corrBoard.element;
  corrPanelEl.setAttribute('role', 'tabpanel');
  corrPanelEl.hidden = true;
  const renderCorrespondence = corrBoard.render;

  panels.set('lobby', lobbyPanelEl);
  panels.set('quick', quickPanelEl);
  panels.set('correspondence', corrPanelEl);
  // The tab strip sits ABOVE the framed card (lichess anatomy), so the card
  // holds only the active panel and the tabs read as page chrome.
  const bodyWrap = document.createElement('div');
  bodyWrap.className = 'landing-lobby-body';
  bodyWrap.append(lobbyPanelEl, quickPanelEl, corrPanelEl);
  const card = document.createElement('div');
  card.className = 'landing-lobby-card';
  card.append(bodyWrap);
  board.append(tabBar, card);
  selectTab('lobby');

  if (options.hydrate !== false) {
    const refreshLobby = async (): Promise<void> => {
      try {
        renderLobby(await fetchOpenLobbyRequests());
      } catch (err) {
        console.warn(err);
      }
    };
    void refreshLobby();
    // One-shot, purely decorative: fill the seed rows' rating cells from the
    // public bot roster. Failures leave the placeholder in place.
    void fetch('/api/bots', { headers: { accept: 'application/json' } })
      .then((response) =>
        response.ok ? (response.json() as Promise<{ bots?: LandingBotRosterEntry[] }>) : null,
      )
      .then((data) => {
        if (data?.bots) fillSeedRatings(seedsBlock, data.bots);
      })
      .catch(() => {
        /* keep the placeholder */
      });
    const refreshCorrespondence = (): void => {
      if (!correspondenceEnabled()) return;
      void fetchCorrespondenceSeeks()
        .then(renderCorrespondence)
        .catch(() => {
          /* keep whatever is on screen */
        });
    };
    refreshCorrespondence();
    // One timer for both tabs. The correspondence board moves on a days scale,
    // so it rides every tenth tick of the real-time poll (~30s) instead of
    // taking an interval of its own: a second timer is a second thing to leak.
    let tick = 0;
    const timer = window.setInterval(() => {
      if (!document.body.contains(board)) {
        window.clearInterval(timer);
        return;
      }
      void refreshLobby();
      tick += 1;
      if (tick % 10 === 0) refreshCorrespondence();
    }, 3_000);
  }

  return board;
}

// Monochrome speed glyphs for the hooks table, tinted muted grey via CSS (they
// distinguish bullet/blitz/rapid at a glance without pulling color into the
// restrained palette). Official lobby pools only ever produce the first three;
// `classical` covers the classifier's unofficial-TC fallback and reuses the
// stopwatch so no time class ever renders iconless.
const SPEED_ICON_SVG: Record<'bullet' | 'blitz' | 'rapid' | 'classical', string> = {
  bullet: '<svg viewBox="0 0 16 16" fill="currentColor"><circle cx="8" cy="8" r="3.4"/></svg>',
  blitz:
    '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M9.2 1.4 3.7 8.8h3.4l-1 5.8 5.5-7.7H8.2z"/></svg>',
  rapid:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="9.2" r="4.8"/><path d="M8 9.2V6.4"/><path d="M6.6 2h2.8"/><path d="M8 2v2.3"/></svg>',
  classical:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="9.2" r="4.8"/><path d="M8 9.2V6.4"/><path d="M6.6 2h2.8"/><path d="M8 2v2.3"/></svg>',
};

function buildSpeedIcon(timeClass: 'bullet' | 'blitz' | 'rapid' | 'classical'): HTMLElement {
  const icon = document.createElement('span');
  icon.className = `landing-speed-icon landing-speed-${timeClass}`;
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = SPEED_ICON_SVG[timeClass];
  return icon;
}

/** The open correspondence seeks board: a Player / Game / Pace table, the
 *  deadline notice, "Create a game" and a /correspondence link, with an empty
 *  state and the server's coming-soon line. Shared by the `?hero=lobby` panel
 *  and the play panel's Correspondence tab (2026-12-02); the caller fetches
 *  and hands each feed to `render`. */
export function buildCorrespondenceSeekBoard(
  locale: Locale,
  options: { signedIn?: boolean } = {},
): { element: HTMLElement; render: (feed: LobbyCorrespondenceFeed) => void } {
  const element = document.createElement('div');
  element.className = 'landing-lobby-tabpanel landing-lobby-flush landing-lobby-corr';
  // Seek rows carry their own four-column grammar, so they get their own header
  // rather than borrowing the real-time table's five. It stays hidden until
  // there are rows to label: a header over a centered empty state reads as a
  // broken table.
  const corrHead = document.createElement('div');
  corrHead.className = 'landing-lobby-thead landing-lobby-thead-corr';
  corrHead.hidden = true;
  for (const label of [
    t('lobby.colPlayer', {}, locale),
    t('lobby.colGame', {}, locale),
    t('lobby.colPace', {}, locale),
    '',
  ]) {
    const cell = document.createElement('span');
    cell.textContent = label;
    corrHead.append(cell);
  }
  const corrRows = document.createElement('div');
  corrRows.className = 'landing-lobby-tbody landing-lobby-tbody-corr';
  // Seed the empty state with a centered "Create a game" CTA (lichess-style)
  // from first paint, so a loading/empty list is a call to action rather than a
  // blank panel. It survives the fetch when no seeks come back; only a non-empty
  // list replaces it with rows, and only the server saying the feature is off
  // replaces it with the coming-soon line.
  corrRows.append(correspondenceEmptyState(locale));
  element.append(corrHead, corrRows);
  const render = (feed: LobbyCorrespondenceFeed): void => {
    corrRows.replaceChildren();
    if (feed.status === 'disabled') {
      // Server truth beats the build flag: the web bundle ships correspondence
      // on, so a deploy that lands before MISTBOARD_CORRESPONDENCE_ENABLED does
      // shows the coming-soon line instead of a CTA that 404s.
      corrHead.hidden = true;
      const soon = document.createElement('p');
      soon.className = 'landing-lobby-empty';
      soon.textContent = t('lobby.corrComingSoon', {}, locale);
      corrRows.append(soon);
      return;
    }
    if (feed.seeks.length === 0) {
      corrHead.hidden = true;
      corrRows.append(correspondenceEmptyState(locale));
      return;
    }
    corrHead.hidden = false;
    // Greyed standing host seeks follow the ones this player can take.
    for (const seek of availableSeeksFirst(feed.seeks)) {
      corrRows.append(corrSeekRow(seek, locale, options));
    }
    if (feed.seeks.some((seek) => !seek.isMine && isSeekAvailable(seek))) {
      corrRows.append(buildCorrespondenceListDeadlineNotice(locale));
    }
    corrRows.append(correspondenceListFooter(locale));
  };
  return { element, render };
}

/** The correspondence-eligible variant to open the tab's own CTA on: the first
 *  member of the shared allowlist that is actually offered in the play menu,
 *  in canonical (product) order. Without this the dialog opened on whatever
 *  variant was last played and showed real-time clocks only. */
function defaultCorrespondenceGameSpecId(locale: Locale): LandingGameSpecId {
  const offered = new Set(
    enabledLandingVariantGameSpecs('lobby', locale).map((option) => option.gameSpecId),
  );
  const eligible = (CORRESPONDENCE_ELIGIBLE_SPEC_IDS as readonly string[])
    .filter((id): id is LandingGameSpecId => offered.has(id as LandingGameSpecId))
    .sort((a, b) => canonicalVariantOrderIndex(a) - canonicalVariantOrderIndex(b));
  return eligible[0] ?? DARK_CHESS_SPEC_ID;
}

/** Whether the server opens a guest's direct correspondence room for this
 *  variant (POST /api/rooms, #1059): public variants only. A restricted one
 *  (FFQ banqi) is for signed-in accounts and answers 501 there, so a guest is
 *  asked to sign in instead (#1232). */
function guestCorrespondenceRoomOpen(gameSpecId: LandingGameSpecId): boolean {
  return (CORRESPONDENCE_ELIGIBLE_SPEC_IDS as readonly string[]).includes(gameSpecId);
}

// Centered empty state for the correspondence tab: the "no open games" line plus
// a primary CTA that opens the Find-opponent setup dialog ON THE CORRESPONDENCE
// segment (posting an open seek there is what populates this very tab). It used
// to open the plain real-time dialog, so the tab offered 1+1 / 3+2 / 5+5 clocks
// and no days-per-move option at all.
function correspondenceEmptyState(locale: Locale): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'landing-lobby-empty-cta';
  const message = document.createElement('p');
  message.className = 'landing-lobby-empty';
  message.textContent = t('lobby.corrEmpty', {}, locale);
  // An empty board has to say what the format IS, not just that nobody is on
  // it: correspondence is the one surface that works at zero concurrency, and a
  // first-time visitor has no reason to guess that from a bare "no games" line.
  const explainer = document.createElement('p');
  explainer.className = 'landing-lobby-empty landing-lobby-empty-explainer';
  explainer.textContent = t('lobby.corrExplainer', {}, locale);
  const create = correspondenceCreateButton(locale);
  // The full board (your games in progress, the post form, private share links)
  // lives on /correspondence; this tab is the shop window onto it, so it links
  // there instead of growing a second copy of that page.
  const mine = document.createElement('a');
  mine.className = 'landing-lobby-empty-link';
  mine.href = '/correspondence';
  mine.textContent = t('lobby.corrYourGames', {}, locale);
  wrap.append(message, explainer, create, mine);
  return wrap;
}

// The one control that posts an open days-per-move seek: opens the Find-opponent
// dialog on its correspondence segment. Shared by the empty state and the footer
// under a populated list, so posting a game never depends on the board being
// empty (before, a single existing seek hid the only way to add your own).
function correspondenceCreateButton(locale: Locale): HTMLButtonElement {
  const create = document.createElement('button');
  create.type = 'button';
  create.className = 'landing-lobby-create';
  create.textContent = t('lobby.corrCreate', {}, locale);
  create.addEventListener('click', () => {
    openLandingSetupDialog({
      locale,
      mode: 'lobby',
      initialGameSpecId: defaultCorrespondenceGameSpecId(locale),
      initialTimeMode: 'correspondence',
      source: 'correspondence',
      // Opens casual; Rated is offered where correspondence can be rated
      // (correspondenceRatedAvailable), since 2026-10-02.
    });
  });
  return create;
}

// Footer under a populated seek list: the same "Create a game" control the empty
// state leads with, demoted to a row under the rows.
function correspondenceListFooter(locale: Locale): HTMLElement {
  const footer = document.createElement('div');
  footer.className = 'landing-lobby-corr-footer';
  const mine = document.createElement('a');
  mine.className = 'landing-lobby-empty-link';
  mine.href = '/correspondence';
  mine.textContent = t('lobby.corrYourGames', {}, locale);
  footer.append(correspondenceCreateButton(locale), mine);
  return footer;
}

// A lobby row's join has no status line on the page (the row is the control),
// so its error used to be written to a detached element and never seen (#1415).
// The list keeps this one line beside its rows instead, up for a reading time.
function lobbyJoinErrorNotice(): { el: HTMLElement; show: (message: string) => void } {
  const el = document.createElement('p');
  el.className = 'landing-lobby-join-error';
  el.setAttribute('role', 'alert');
  el.hidden = true;
  let timer: number | null = null;
  const show = (message: string): void => {
    el.textContent = message;
    el.hidden = false;
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      el.hidden = true;
      el.textContent = '';
    }, LOBBY_JOIN_ERROR_MS);
  };
  return { el, show };
}

function lobbyTableRow(
  request: OpenLobbyRequest,
  locale: Locale,
  onJoinError: (message: string) => void,
): HTMLElement {
  // The whole row is the join control (lichess hooks have no per-row button):
  // clicking anywhere on it enters the pairing pool. The mode cell carries a
  // `landing-play-action-label` span so setButtonLabel writes the waiting /
  // retry text into that one cell instead of wiping the row's columns.
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'landing-lobby-trow';
  const specId = parseLandingGameSpecId(request.gameSpecId ?? DARK_CHESS_SPEC_ID);
  const gameLabel =
    specId === DARK_CHESS_SPEC_ID
      ? t('play.standard', {}, locale)
      : variantLabelForGameSpec(specId, locale);
  const thumb = document.createElement('span');
  thumb.className = 'landing-lobby-seed-thumb';
  thumb.setAttribute('aria-hidden', 'true');
  const miniId = variantMiniIdForGameSpec(specId);
  if (miniId) {
    thumb.innerHTML = renderVariantMarker(miniId, { size: 40, label: `${gameLabel} marker` });
  }
  // Open seeks are anonymous on the wire, so the opponent reads "Anonymous" with
  // the same cell grammar (and an explicit Human tag) the bot rows use.
  const game = lobbyPlayerCell({
    kind: 'human',
    name: t('lobby.anonymous', {}, locale),
    variantLabel: gameLabel,
    locale,
  });
  // Open seeks are anonymous on the wire (no creator, no rating), so the rating
  // column holds the same em dash the unrated bot rows use.
  const rating = document.createElement('span');
  rating.className = 'landing-lobby-td landing-lobby-seed-rating';
  rating.textContent = '—';
  const time = document.createElement('span');
  time.className = 'landing-lobby-td landing-lobby-seed-time';
  const timeClass = classifyTimeControl(
    request.timeControl.initialMs,
    request.timeControl.incrementMs,
  );
  // Same tight "3+2" shape the bot rows use, so the column reads as one list.
  time.textContent = formatTimeControl(request.timeControl).replace(/\s+/g, '');
  const mode = document.createElement('span');
  mode.className = 'landing-lobby-td landing-lobby-td-mode';
  const modeLabel = document.createElement('span');
  modeLabel.className = 'landing-play-action-label';
  const modeText =
    request.rated === false ? t('play.casual', {}, locale) : t('play.rated', {}, locale);
  modeLabel.textContent = modeText;
  mode.append(buildSpeedIcon(timeClass), modeLabel);
  row.setAttribute(
    'aria-label',
    `${t('play.join', {}, locale)}: ${gameLabel} ${formatTimeControl(request.timeControl)}`,
  );
  const join = row;
  join.addEventListener('click', () => {
    join.disabled = true;
    modeLabel.textContent = t('play.joining', {}, locale);
    const status = document.createElement('span');
    const setup: LandingRoomSetup = {
      gameSpecId: specId,
      rated: request.rated ?? true,
      timeControl: request.timeControl,
      preferredColor: 'random',
    };
    // Same detached-status shape as lobbyRequestRow: a non-instant match means
    // the seek was taken in the refresh window, so fail fast instead of
    // queueing invisibly.
    joinLobbyFromPlay(join, setup, status, locale, undefined, {
      startSource: 'lobby-seek',
      idleLabel: modeText,
      onNoInstantMatch: () => {
        modeLabel.textContent = t('play.offerTaken', {}, locale);
        window.setTimeout(() => {
          join.disabled = false;
          modeLabel.textContent = modeText;
        }, 2000);
      },
      onError: onJoinError,
    });
  });
  row.append(thumb, game, rating, time, mode);
  return row;
}

export type LobbyCorrespondenceSeek = {
  id: string;
  gameSpecId: string;
  daysPerMove: number;
  creatorName: string | null;
  // Profile handle, sent only for an open (not closed) account; absent/null
  // means the name renders as plain text (profile-link.ts, fail-closed).
  creatorHandle?: string | null;
  isMine: boolean;
  rated?: boolean;
  isHostStanding?: boolean;
  // A standing host seek this player cannot take: listed, greyed, never counted.
  unavailableReason?: 'player_limit_reached' | 'host_full' | 'host_spec_active';
  // The poster's side; the play panel's seek cards turn the board to it.
  preferredColor?: 'first' | 'second' | 'random';
};

// What the tab knows after one poll. `disabled` is the server's own answer
// (404 correspondence_disabled), kept distinct from "no seeks" and from a
// transient network failure so only the first one hides the CTA.
export type LobbyCorrespondenceFeed =
  | { status: 'ok'; seeks: LobbyCorrespondenceSeek[] }
  | { status: 'disabled' };

export async function fetchCorrespondenceSeeks(): Promise<LobbyCorrespondenceFeed> {
  const response = await fetch('/api/correspondence/seeks').catch(() => null);
  if (!response) return { status: 'ok', seeks: [] };
  if (response.status === 404) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    if (body?.error === 'correspondence_disabled') return { status: 'disabled' };
    return { status: 'ok', seeks: [] };
  }
  if (!response.ok) return { status: 'ok', seeks: [] };
  const data = (await response.json()) as { seeks?: LobbyCorrespondenceSeek[] };
  return { status: 'ok', seeks: Array.isArray(data.seeks) ? data.seeks : [] };
}

export function corrSeekRow(
  seek: LobbyCorrespondenceSeek,
  locale: Locale,
  options: { signedIn?: boolean } = {},
): HTMLElement {
  // Correspondence seeks carry a creator name and no rating, so they keep their
  // own four-column grammar (player / game / pace / action) rather than the
  // real-time table's five.
  const row = document.createElement('div');
  row.className = 'landing-lobby-trow landing-lobby-trow-corr';
  const who = playerNameEl(
    seek.creatorName ?? t('lobby.anonymous', {}, locale),
    profileTargetFor({ handle: seek.creatorHandle }),
    'landing-lobby-td landing-lobby-td-game',
  );
  const game = document.createElement('span');
  game.className = 'landing-lobby-td';
  game.textContent = variantLabelForGameSpec(parseLandingGameSpecId(seek.gameSpecId), locale);
  const time = document.createElement('span');
  time.className = 'landing-lobby-td';
  const pace = daysPerMoveLabel(seek.daysPerMove, locale);
  // Rated reads on the pace cell, the way the live rows pair pace and mode.
  time.textContent = seek.rated === true ? `${pace} · ${t('play.rated', {}, locale)}` : pace;
  const unavailable = seekUnavailableText(seek, locale);
  if (seek.isMine) {
    const mine = document.createElement('span');
    mine.className = 'landing-lobby-join is-mine';
    mine.textContent = t('lobby.yours', {}, locale);
    row.append(who, game, time, mine);
  } else if (unavailable) {
    // A standing host seek this player cannot take: Join disabled, the row
    // inert, and the reason written under it.
    row.classList.add('is-unavailable');
    row.setAttribute('aria-disabled', 'true');
    row.addEventListener(
      'click',
      (event) => {
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );
    const join = document.createElement('button');
    join.type = 'button';
    join.className = 'landing-lobby-join is-unavailable';
    join.disabled = true;
    join.setAttribute('aria-disabled', 'true');
    join.textContent = t('play.join', {}, locale);
    const reason = document.createElement('span');
    reason.className = 'landing-lobby-td landing-lobby-unavailable';
    reason.textContent = unavailable;
    row.append(who, game, time, join, reason);
  } else {
    // Join accepts in place and lands in the room (seek-accept.ts); signed out
    // it signs in and comes back to the seek's /challenge page.
    const join = buildSeekAcceptAction({
      className: 'landing-lobby-join',
      label: t('play.join', {}, locale),
      locale,
      seek,
      signedIn: options.signedIn,
      surface: 'home-lobby',
    });
    row.append(who, game, time, join);
  }
  return row;
}

function lobbyRequestRow(
  request: OpenLobbyRequest,
  locale: Locale,
  onJoinError: (message: string) => void,
): HTMLElement {
  const row = document.createElement('div');
  row.className = 'landing-lobby-request-row';

  const details = document.createElement('div');
  details.className = 'landing-lobby-request-details';

  const requestSpecId = parseLandingGameSpecId(request.gameSpecId ?? DARK_CHESS_SPEC_ID);
  const primary = document.createElement('span');
  const ratedLabel =
    request.rated === false ? t('play.casual', {}, locale) : t('play.rated', {}, locale);
  // Chess shows its start format; other variants show the game name (an open
  // request isn't "Standard").
  const formatLabel =
    requestSpecId === DARK_CHESS_SPEC_ID
      ? t('play.standard', {}, locale)
      : variantLabelForGameSpec(requestSpecId, locale);
  // Time control + game on the bold line; the casual/rated tag drops to the
  // meta line with the wait age so a long variant name (Fortress Xiangqi)
  // doesn't orphan "· Casual" onto its own wrapped line.
  primary.textContent = `${formatTimeControl(request.timeControl)} ${formatLabel}`;
  const secondary = document.createElement('small');
  secondary.textContent = `${ratedLabel} · ${t('play.waitingAge', { age: formatWaitAge(request.waitingMs, locale) }, locale)}`;
  details.append(primary, secondary);

  const join = document.createElement('button');
  join.type = 'button';
  join.textContent = t('play.join', {}, locale);
  join.addEventListener('click', () => {
    join.disabled = true;
    join.textContent = t('play.joining', {}, locale);
    const status = document.createElement('span');
    const setup: LandingRoomSetup = {
      gameSpecId: requestSpecId,
      rated: request.rated ?? true,
      timeControl: request.timeControl,
      preferredColor: 'random',
    };
    // Joining an open request matches instantly, so no engine offer is involved
    // (unchanged from chess) — the offer only arms while waiting. The row has
    // no waiting UI (`status` is never attached), so a non-instant match means
    // the offer was already taken: fail fast rather than queue invisibly.
    joinLobbyFromPlay(join, setup, status, locale, undefined, {
      idleLabel: t('play.join', {}, locale),
      onNoInstantMatch: () => {
        join.textContent = t('play.offerTaken', {}, locale);
        window.setTimeout(() => {
          join.disabled = false;
          join.textContent = t('play.join', {}, locale);
        }, 2000);
      },
      onError: onJoinError,
    });
  });

  row.append(details, join);
  return row;
}

export async function fetchOpenLobbyRequests(): Promise<OpenLobbyRequest[]> {
  const response = await fetch('/api/lobby');
  if (!response.ok) throw new Error(`lobby requests failed: ${response.status}`);
  const data = (await response.json()) as { requests?: OpenLobbyRequest[] };
  return Array.isArray(data.requests) ? data.requests : [];
}

function formatTimeControl(timeControl: OpenLobbyRequest['timeControl']): string {
  return `${startClockLabel(timeControl.initialMs)} + ${timeControl.incrementMs / 1000}`;
}

// The variants whose bot setup shows an open casual seek (#1194). The server
// holds the same list (SEEK_PROMPT_GAME_SPECS) and answers nothing outside it.
export const SEEK_PROMPT_GAME_SPEC_IDS = [JIEQI_SPEC_ID, XIANGQI_SPEC_ID] as const;
export type SeekPromptGameSpecId = (typeof SEEK_PROMPT_GAME_SPEC_IDS)[number];
export function isSeekPromptGameSpec(gameSpecId: string): gameSpecId is SeekPromptGameSpecId {
  return (SEEK_PROMPT_GAME_SPEC_IDS as readonly string[]).includes(gameSpecId);
}
// Most seeks end inside a minute, so the prompt has to appear within a couple
// of seconds to be of use.
const SEEK_PROMPT_POLL_MS = 2_000;

/** "10+5": the clock as the pace chips write it. */
export function compactTimeControl(timeControl: OpenLobbyRequest['timeControl']): string {
  return formatTimeControl(timeControl).replace(/\s+/g, '');
}

export function formatWaitAge(waitingMs: number, locale?: Locale): string {
  const seconds = Math.max(0, Math.floor(waitingMs / 1000));
  if (seconds < 60) return t('play.durationSeconds', { value: seconds }, locale);
  return t('play.durationMinutes', { count: Math.floor(seconds / 60) }, locale);
}

// Parse a `?play=...` search string (e.g. from a deep link or an article CTA)
// and open the matching Play a game setup dialog. Returns true when a dialog
// was opened.
export function openPlayDeepLinkFromSearch(
  search: string,
  engines: PlayableEngine[] = [],
): boolean {
  const locale = currentLocale();
  const params = new URLSearchParams(search);
  // A variant-only link opens friend setup on the named game as well.
  const play =
    params.get('play') ??
    (landingPlayDeepLinkAccepts(params.get('variant') ?? '') ? 'friend' : null);
  if (!play) return false;

  const availableEngines = engines.length > 0 ? engines : fallbackPlayableEngines();
  const defaultEngineId = availableEngines[0]?.id;
  const requestedPreset = LANDING_TIME_PRESETS.find((preset) => preset.id === params.get('tc'));
  const side = normalizeStoredColorPreference(params.get('side'));
  const initialSetup = {
    ...(requestedPreset ? { initialTimePresetId: requestedPreset.id } : {}),
    ...(params.get('rated') === '1' ? { initialRated: true } : {}),
    ...(params.get('rated') === '0' ? { initialRated: false } : {}),
    ...(side ? { initialColor: side } : {}),
  };

  switch (play) {
    case 'lobby': {
      // A game with the site's author has its own window.
      if (params.get('with') === 'host') {
        void openPlayHost({
          from: 'link',
          locale,
          gameSpecId: params.get('gameSpecId') ?? params.get('variant'),
        });
        return true;
      }
      const correspondenceDays = deepLinkCorrespondenceDays(params);
      openLandingSetupDialog({
        ...lobbySetupChoice(availableEngines, locale, 'deep-link'),
        initialGameSpecId: deepLinkInitialVariant(
          params.get('gameSpecId') ?? params.get('variant'),
          'lobby',
        ),
        ...initialSetup,
        ...(correspondenceDays !== null
          ? { initialTimeMode: 'correspondence', initialCorrespondenceDays: correspondenceDays }
          : {}),
      });
      return true;
    }
    case 'friend': {
      const correspondenceDays = deepLinkCorrespondenceDays(params);
      openLandingSetupDialog({
        engineId: defaultEngineId,
        engines: availableEngines,
        initialGameSpecId: deepLinkInitialVariant(
          params.get('gameSpecId') ?? params.get('variant'),
          'pvp',
        ),
        locale,
        source: 'deep-link',
        mode: 'pvp',
        modeSwitcher: true,
        // Friend games can be rated like Find opponent, but open casual (#1462).
        ratedDisabled: !isRatedModeEnabled(),
        ...initialSetup,
        ...(correspondenceDays !== null
          ? { initialTimeMode: 'correspondence', initialCorrespondenceDays: correspondenceDays }
          : {}),
      });
      return true;
    }
    case 'engine':
    case 'computer': {
      const initialGameSpecId = deepLinkInitialVariant(
        params.get('gameSpecId') ?? params.get('variant'),
        'pve',
      );
      const requestedEngine = params.get('engineId');
      const offeredEngines = initialGameSpecId
        ? webVariantTenantForSpecId(initialGameSpecId)?.landing?.engineOptions
        : undefined;
      // Only a bot offered by the explicitly linked variant can override a
      // remembered choice. Stale and cross-variant ids leave that choice alone.
      const initialEngineId = offeredEngines?.find((engine) => engine.id === requestedEngine)?.id;
      openLandingSetupDialog({
        engineId: defaultEngineId,
        initialEngineId,
        engines: availableEngines,
        initialGameSpecId,
        locale,
        source: 'deep-link',
        mode: 'pve',
        modeSwitcher: true,
      });
      return true;
    }
    default:
      return false;
  }
}

// Open the Play a game setup dialog in place from a non-landing route (such as
// an article CTA) without navigating away first. Hydrates runtime-gated engine
// rosters in the background so the dialog opens immediately.
export function openPlayDeepLinkInPlace(search: string): boolean {
  void loadRuntimeEngineRosters();
  return openPlayDeepLinkFromSearch(search);
}

// Deep link: `/?play=lobby` (also `friend` / `computer`) auto-opens the
// matching play-setup modal on landing load, so article CTAs can drop a
// visitor straight into "Find opponent". Consumed params are cleared from the
// URL so a refresh doesn't reopen the modal or trigger the dev live shortcut.
export function maybeOpenPlayDeepLink(engines: PlayableEngine[]): void {
  if (!openPlayDeepLinkFromSearch(window.location.search, engines)) return;

  const params = new URLSearchParams(window.location.search);
  params.delete('play');
  params.delete('gameSpecId');
  params.delete('variant');
  params.delete('side');
  params.delete('engineId');
  params.delete('tc');
  params.delete('days');
  params.delete('rated');
  params.delete('with');
  const query = params.toString();
  const url = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
  window.history.replaceState(null, '', url);
}

// The Play a game dialog on the Anyone tab: what /?play=lobby opens, and what
// the nav's Create a game item opens in place on the homepage (create-game-nav.ts).
function lobbySetupChoice(
  engines: PlayableEngine[],
  locale: Locale,
  source: LandingSetupSource,
): LandingPlayChoice {
  const availableEngines = engines.length > 0 ? engines : fallbackPlayableEngines();
  return {
    engineId: availableEngines[0]?.id,
    engines: availableEngines,
    locale,
    source,
    mode: 'lobby',
    modeSwitcher: true,
    ratedDisabled: !isRatedModeEnabled(),
  };
}

/** The play panel's All games row: the Play a game dialog against the
 *  computer, every game in its tile grid. */
export function openAllGamesSetupDialog(engines: PlayableEngine[], locale: Locale): void {
  const availableEngines = engines.length > 0 ? engines : fallbackPlayableEngines();
  openLandingSetupDialog({
    engineId: availableEngines[0]?.id,
    engines: availableEngines,
    locale,
    mode: 'pve',
    modeSwitcher: true,
    source: 'panel-all-games',
  });
}

/** The play panel's Invite a friend row (#1436): the friend setup that
 *  /?play=friend opens, so the game it makes is a friend link. */
export function openFriendSetupDialog(engines: PlayableEngine[], locale: Locale): void {
  const availableEngines = engines.length > 0 ? engines : fallbackPlayableEngines();
  openLandingSetupDialog({
    engineId: availableEngines[0]?.id,
    engines: availableEngines,
    locale,
    mode: 'pvp',
    modeSwitcher: true,
    // Friend games can be rated like Find opponent, but open casual (#1462).
    ratedDisabled: !isRatedModeEnabled(),
    source: 'panel-invite-friend',
  });
}

/** The computer setup on one game: its levels and paces. Opened from a live
 *  search that is still waiting; the bot game it starts ends the search. */
export function openComputerSetupDialog(
  engines: PlayableEngine[],
  locale: Locale,
  gameSpecId: string,
): void {
  const availableEngines = engines.length > 0 ? engines : fallbackPlayableEngines();
  openLandingSetupDialog({
    engineId: availableEngines[0]?.id,
    engines: availableEngines,
    initialGameSpecId: parseLandingGameSpecId(gameSpecId) ?? undefined,
    locale,
    mode: 'pve',
    modeSwitcher: true,
    source: 'panel-all-games',
  });
}

/** Make a friend game at once, on the game, pace and side already picked, and
 *  open the room that holds its link. */
export function inviteFriendFromPlay(
  button: HTMLButtonElement,
  status: HTMLElement,
  setup: LandingRoomSetup | (Omit<LandingRoomSetup, 'timeControl'> & { daysPerMove: number }),
  locale: Locale,
  onAccountRequired?: () => void,
  source: GameStartSource = 'panel-invite',
): Promise<void> {
  rememberGameStartSource(source);
  if ('daysPerMove' in setup) {
    return createCorrespondenceFromPlay(
      button,
      status,
      setup.daysPerMove,
      setup.gameSpecId,
      setup.preferredColor,
      setup.rated,
      locale,
      onAccountRequired,
    );
  }
  return createRoomFromPlay(button, 'pvp', undefined, setup, status, locale);
}

/** The nav's Create a game, handled on the homepage without a reload. */
export function openCreateGameDialog(engines: PlayableEngine[]): void {
  openLandingSetupDialog(lobbySetupChoice(engines, currentLocale(), 'nav'));
}

// Whether a variant has a computer opponent in the play menu. PvP-first
// variants with no bot yet return false, so the engine flow greys them out
// instead of offering a dead "Play the engine" that silently falls back to a
// PvP room. The rule itself lives in variant-public-surfaces so that the rules
// pages, which link straight into this dialog, cannot answer it differently.
export const landingVariantSupportsPve = (gameSpecId: LandingGameSpecId): boolean =>
  variantSupportsPve(gameSpecId);

/** Whether a variant's bot comes from a runtime roster that no successful
 *  /api/engines/playable answer has confirmed yet. The engine flow shows such
 *  a tile neutral (not selectable, no "Soon"): an unanswered or failed request
 *  is not the server saying the variant has no bot. */
export const landingVariantPveRosterPending = (gameSpecId: LandingGameSpecId): boolean =>
  (gameSpecId === THREE_KINGDOMS_BANQI_SPEC_ID && threeKingdomsBanqiRosterPending()) ||
  (gameSpecId === FFQ_BANQI_SPEC_ID && ffqBanqiRosterPending());

/** Whether a lobby seek for this variant may be rated (its tenant capability;
 *  the server's lobby.supportsRated agrees, variant-registry-sync.test.ts). */
export const landingVariantSupportsRated = (gameSpecId: LandingGameSpecId): boolean =>
  landingGameSpecCapabilities(gameSpecId).supportsRated;

/** Which variant a first-time player lands on. Xiangqi is the flagship (the
 *  same one bare `/analysis` opens), so the dialog opens there rather than on
 *  the fog variant it used to default to. Dark chess stays the last resort
 *  because it is the one variant that is always offered. */
function defaultLandingGameSpecId(
  variantOptions: readonly { gameSpecId: LandingGameSpecId }[],
  mode: LandingPlayMode,
): LandingGameSpecId {
  const offered = (id: LandingGameSpecId) =>
    variantOptions.some((option) => option.gameSpecId === id) &&
    (mode !== 'pve' || landingVariantSupportsPve(id));
  if (offered(XIANGQI_SPEC_ID)) return XIANGQI_SPEC_ID;
  if (offered(DARK_CHESS_SPEC_ID)) return DARK_CHESS_SPEC_ID;
  const first = variantOptions.find((option) => offered(option.gameSpecId));
  return first?.gameSpecId ?? DARK_CHESS_SPEC_ID;
}

export function openLandingSetupDialog(choice: LandingPlayChoice): void {
  closeActiveLandingDialog('dismissed');
  const locale = choice.locale ?? currentLocale();
  rememberLastSetupMode(choice.mode);
  if (!setupDialogReopening) {
    const active = document.activeElement;
    setupDialogOpener =
      active instanceof HTMLElement &&
      active !== document.body &&
      !active.closest('.landing-setup-overlay')
        ? active
        : null;
  }
  const existing = document.querySelector('.landing-setup-overlay');
  existing?.remove();
  const phone = isPhoneSetupViewport();
  // Tablet and desktop get the phone's every-choice-open rows with a compact
  // variant grid (default from 2026-11-07); ?setup=accordion keeps the old
  // one-open accordion reachable for comparison.
  const openLayout =
    !phone && new URLSearchParams(window.location.search).get('setup') !== 'accordion';
  // The sheet covers most of a phone screen; the page behind it must not move
  // under a swipe (iOS scrolls the document when an inner scroller hits its end).
  document.documentElement.classList.toggle(SETUP_SCROLL_LOCK_CLASS, phone);

  const storedPreference = loadSetupPreference(choice.mode);
  const wantsCorrespondence = choice.initialTimeMode === 'correspondence';
  // Opening on the correspondence segment starts casual; Rated stays one click away
  // where the variant can be rated by correspondence. A friend link room starts
  // casual every time too, whatever the player picked last (#1462, decided
  // 2026-12-21): a rated room makes a guest who scans the invite sign in before
  // they can sit down. Only an explicit ask (a ?rated=1 link, a sign-in that
  // keeps a Rated pick) opens it rated. A challenge sent to a named player and
  // Find opponent keep the sticky pick (syncDefaultRated below).
  const stickyRated = () =>
    choice.initialRated ?? (isLikelySignedIn() && (storedPreference.rated ?? true));
  const linkRoomRated = choice.initialRated === true;
  const ratedOff = () => choice.ratedDisabled === true && !isRatedModeEnabled();
  const defaultRated = (namedPlayer: boolean) =>
    choice.mode === 'pve' || ratedOff()
      ? false
      : wantsCorrespondence || (choice.mode === 'pvp' && !namedPlayer)
        ? linkRoomRated
        : stickyRated();
  let rated = defaultRated(false);
  // Set by a click on Casual or Rated in this dialog: from then on the player's
  // own pick stands, whichever way the challenge is sent.
  let ratedPickedHere = false;
  let awaitingSignIn = !isSignInResolved();
  const publicVariantOptions = enabledLandingVariantGameSpecs(choice.mode, locale);
  const initialGameSpecId =
    choice.initialGameSpecId && landingModeAllowed(choice.initialGameSpecId, choice.mode)
      ? choice.initialGameSpecId
      : undefined;
  const softLinkedHiddenVariant =
    initialGameSpecId &&
    !publicVariantOptions.some((option) => option.gameSpecId === initialGameSpecId)
      ? initialGameSpecId
      : undefined;
  const variantOptions = softLinkedHiddenVariant
    ? [
        {
          gameSpecId: softLinkedHiddenVariant,
          label: variantLabelForGameSpec(softLinkedHiddenVariant, locale),
        },
      ]
    : publicVariantOptions;
  const fallbackGameSpecId = defaultLandingGameSpecId(variantOptions, choice.mode);
  let selectedGameSpecId: LandingGameSpecId =
    initialGameSpecId ?? storedPreference.gameSpecId ?? fallbackGameSpecId;
  if (!variantOptions.some((option) => option.gameSpecId === selectedGameSpecId)) {
    selectedGameSpecId = fallbackGameSpecId;
  }
  // In the engine flow, never default-select a variant with no bot (it shows
  // greyed-out below); fall back to one that has an engine.
  // A variant whose bot roster has not loaded yet is remembered, so the dialog
  // moves to it when the roster lands unless the player picked another first.
  let pveAwaitedGameSpecId: LandingGameSpecId | null = null;
  if (choice.mode === 'pve' && !landingVariantSupportsPve(selectedGameSpecId)) {
    pveAwaitedGameSpecId = selectedGameSpecId;
    selectedGameSpecId = fallbackGameSpecId;
  }
  // The top of the play funnel: which door, which mode, which variant the
  // dialog opened on. game_started is the bottom; the gap between them is the
  // dialog's own drop-off. Mode switches inside the dialog are a reopen and
  // carry their own source so they do not read as new arrivals.
  const openedAt = Date.now();
  track('setup_dialog_opened', {
    source: choice.source ?? 'reopen',
    ...(choice.source === 'hero' ? { mode_from: choice.modeFrom ?? 'default' } : {}),
    mode: choice.mode,
    time_mode: choice.initialTimeMode ?? 'realtime',
    ...gameSpecAnalyticsPropsForId(selectedGameSpecId),
  });
  // An explicit return link wins, then the remembered pace, then the
  // bot or variant default.
  let selectedPreset: LandingTimePresetId =
    choice.initialTimePresetId ??
    storedPreference.timePresetId ??
    defaultPresetForMode(selectedGameSpecId, choice.mode);
  // Whether selectedPreset is a CHOICE or merely the variant's default. Every
  // variant offers 10+5, so switching variants no longer narrows the preset out
  // of the allowed set — without this flag, xiangqi's 10+5 default would follow
  // the player into banqi and every other variant would silently inherit it,
  // which is precisely what offering-without-defaulting is meant to avoid. A
  // stored preference counts as a past explicit choice.
  let presetIsExplicit =
    choice.initialTimePresetId !== undefined || storedPreference.timePresetId !== undefined;
  // Custom time (#1375). What the player asked for, kept apart from whether the
  // sliders may show: a rated pick or a Fog variant brings the presets back, and
  // undoing it brings the sliders back. An explicit return link names a preset.
  let customTime: CustomPace | undefined =
    choice.initialTimePresetId === undefined ? storedPreference.customTime : undefined;
  let customOpen = customTime !== undefined;
  // Non-null when correspondence takes over from the real-time preset above.
  // Challenge a friend and Find opponent share the eligible variants and paces.
  let selectedCorrespondenceDays: number | null = wantsCorrespondence
    ? (choice.initialCorrespondenceDays ?? DEFAULT_CORRESPONDENCE_DAYS)
    : null;
  // Which side of the time-control segmented toggle is active. Drives whether the
  // real-time presets or the correspondence day-chips show; only ever flips to
  // 'correspondence' when that segment is actually offered (correspondenceAvailable).
  let selectedTimeMode: 'realtime' | 'correspondence' = wantsCorrespondence
    ? 'correspondence'
    : 'realtime';
  // Engine choice is remembered per variant rather than sharing one slot across
  // all PvE variants. Seed from the stored per-variant map; migrate the legacy
  // single engineId onto the variant the dialog opens on (the last one played) so
  // existing players keep their pick.
  const engineByGameSpec = new Map<LandingGameSpecId, string>();
  for (const [spec, id] of Object.entries(storedPreference.engineIdByGameSpec ?? {})) {
    if (id) engineByGameSpec.set(spec as LandingGameSpecId, id);
  }
  if (storedPreference.engineId && !engineByGameSpec.has(selectedGameSpecId)) {
    engineByGameSpec.set(selectedGameSpecId, storedPreference.engineId);
  }
  if (choice.initialEngineId) {
    engineByGameSpec.set(selectedGameSpecId, choice.initialEngineId);
  }
  let selectedEngineId =
    engineByGameSpec.get(selectedGameSpecId) ?? storedPreference.engineId ?? choice.engineId;
  // An untouched side follows the mode default (Random against people, the first
  // mover against the bot). Only a real pick, including the legacy global key, is
  // remembered as an explicit preference.
  const storedColor =
    choice.initialColor ?? storedPreference.preferredColor ?? loadStoredColorPreference();
  let colorIsExplicit = storedColor !== undefined;
  let preferredColor: LandingColorPreference =
    storedColor ?? defaultColorPreference(choice.mode, selectedGameSpecId);
  let syncGameSpecificSections = () => {};
  let syncSeekPrompt = () => {};
  let syncVariantControls = () => {};
  let syncColorPreferenceControls = () => {};
  let syncSetupAccordion = () => {};
  let syncCustomTime = () => {};
  // The bot decides which clocks a bot game may take (#1484), so picking another
  // one re-scopes the Time row. Assigned once that row exists.
  let syncPaceForBot = () => {};
  let syncAccountRequirement = () => {};
  let accountRequiredByServer = false;
  const isGuest = () => accountRequiredByServer || !isLikelySignedIn();
  // Rated always needs an account. Correspondence does too, except a guest's
  // casual friend invite on a public variant, which opens a direct room
  // (#1059); there only an expired session (the server said so) asks for
  // sign-in. A hidden variant has no guest room (#1232), so it asks up front.
  const ratedPicked = () =>
    rated && (selectedCorrespondenceDays === null || correspondenceRatedOffered());
  const correspondenceNeedsAccount = () =>
    selectedCorrespondenceDays !== null &&
    (choice.mode === 'pvp' && guestCorrespondenceRoomOpen(selectedGameSpecId)
      ? accountRequiredByServer
      : isGuest());
  const needsAccount = () =>
    accountRequiredByServer || (isGuest() && ratedPicked()) || correspondenceNeedsAccount();
  let openSetupSection = (_id: string) => {};
  let openNextSetupSection = (_id: string) => {};

  const overlay = document.createElement('div');
  overlay.className = 'landing-setup-overlay';
  overlay.setAttribute('role', 'presentation');

  const dialog = document.createElement('section');
  dialog.className = openLayout
    ? 'landing-setup-dialog landing-setup-dialog--open'
    : 'landing-setup-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'landing-setup-title');

  const heading = document.createElement('strong');
  heading.className = 'landing-setup-title';
  heading.id = 'landing-setup-title';
  heading.textContent = t('play.playGame', {}, locale);

  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'landing-setup-close';
  closeButton.setAttribute('aria-label', t('setup.close', {}, locale));
  closeButton.textContent = '×';

  const header = document.createElement('div');
  header.className = 'landing-setup-header';
  // The sheet's variant list replaces the setup rows in place; its back control
  // sits where a phone puts one, at the header's leading edge.
  const sheetBackButton = document.createElement('button');
  if (sheetBackButton) {
    sheetBackButton.type = 'button';
    sheetBackButton.className = 'landing-setup-sheet-back';
    sheetBackButton.setAttribute('aria-label', t('setup.back', {}, locale));
    sheetBackButton.textContent = '‹';
    sheetBackButton.hidden = true;
    header.append(sheetBackButton);
  }
  header.append(heading, closeButton);
  let variantPicker: HTMLElement | null = null;
  let setVariantPickerOpen = (_open: boolean) => {};
  let variantPickerOpen = false;
  let playerPickerOpen = false;
  let setPlayerPickerOpen = (_open: boolean) => {};
  // Naming a player sends a live friend challenge, which needs the variant's
  // lobby. Go's lobby opens only with its build flag (#1231); with the
  // switch off an admin shares the room between people by link.
  // Send a link: casual unless asked for; send to a named player: the sticky
  // pick, as on main before #1462. A Casual or Rated click in this dialog wins.
  // Ready once the rating row exists; the send-to row starts on the link, which
  // is where `rated` already starts.
  let defaultRatedReady = false;
  function syncDefaultRated(): void {
    if (!defaultRatedReady || ratedPickedHere || startButton.hasAttribute('aria-busy')) return;
    const next =
      landingGameSpecCapabilities(selectedGameSpecId).supportsRated &&
      defaultRated(challengePlayer.choosingPlayer());
    if (next === rated) return;
    rated = next;
    syncRatedToggle();
    // Rated narrows the clocks to the rated ones.
    syncTimeControls();
  }
  const challengeOffered = (): boolean =>
    choice.mode === 'pvp' && !isGuest() && (selectedGameSpecId !== GO_SPEC_ID || goEnabled());
  const challengePlayer = buildLandingChallengePlayer({
    locale,
    onChange: () => {
      syncDefaultRated();
      // A challenge to a named player takes presets only.
      syncCustomTime();
      syncSetupAccordion();
    },
    onOpen: () => setPlayerPickerOpen(true),
    onClose: () => setPlayerPickerOpen(false),
  });
  // Find opponent by correspondence can name the site's author instead of anyone:
  // his button closes this dialog and opens his own window on the picked game.
  // His offer loads the first time that pairing shows; until then the row stays hidden.
  const hostOpponent = buildLandingHostOpponent({
    locale,
    onPlayHost: (info) => {
      const gameSpecId = selectedGameSpecId;
      close();
      void openPlayHost({ from: 'setup-dialog', locale, info, gameSpecId });
    },
  });
  let hostInfoRequested = false;
  const hostRowVisible = () => {
    const info = hostOpponent.info();
    return landingHostRowVisible({
      mode: choice.mode,
      timeMode: selectedTimeMode,
      info,
      offeredSpecIds: info
        ? hostOfferedSpecIds(
            info,
            variantOptions.map((option) => option.gameSpecId),
          )
        : [],
    });
  };

  // Opponent leads the setup. Each mode renders a
  // different section set, so switching closes this dialog and reopens it in
  // the picked mode, carrying the live variant selection and engine roster over.
  let modeSwitcher: HTMLElement | null = null;
  if (choice.modeSwitcher) {
    modeSwitcher = document.createElement('div');
    modeSwitcher.className = 'landing-start-options three landing-setup-mode-switcher';
    modeSwitcher.setAttribute('role', 'radiogroup');
    modeSwitcher.setAttribute('aria-label', t('play.opponentLabel', {}, locale));
    const modeOptions: { mode: LandingPlayMode; label: string; hint: string }[] = [
      {
        mode: 'pve',
        label: t('play.opponentEngine', {}, locale),
        hint: t('play.opponentEngineHint', {}, locale),
      },
      {
        mode: 'lobby',
        label: t('play.opponentLobby', {}, locale),
        hint: t('play.opponentLobbyHint', {}, locale),
      },
      {
        mode: 'pvp',
        label: t('play.opponentFriend', {}, locale),
        hint: t('play.opponentFriendHint', {}, locale),
      },
    ];
    for (const option of modeOptions) {
      const button = startOptionButton(option.label, option.mode === choice.mode);
      addSetupOptionHint(button, option.label, option.hint);
      button.dataset.playMode = option.mode;
      if (option.mode !== choice.mode) {
        button.addEventListener('click', () => {
          reopenSetupDialogInMode(choice, option.mode, selectedGameSpecId);
        });
      }
      modeSwitcher.append(button);
    }
  }

  const variantSection = document.createElement('div');
  variantSection.className = 'landing-setup-section';
  variantSection.append(setupSectionLabel(t('setup.variant', {}, locale)));

  // The picker appears only when a second variant exists beyond chess. The
  // option set is mode-aware because PvE can show non-engine variants as
  // disabled cards instead of hiding them entirely.
  const variantSelectable = variantOptions.length > 1;
  // Each variant tile, with how the engine flow greys it out when it has no bot.
  // Kept so a runtime roster that lands after the dialog opened can re-apply it
  // in place (onRuntimeEngineRostersChanged below) instead of leaving "Soon".
  const variantTiles: {
    el: HTMLButtonElement;
    gameSpecId: LandingGameSpecId;
    label: string;
    disabledClass: string;
  }[] = [];
  const applyPveAvailability = (tile: (typeof variantTiles)[number]): void => {
    const { el, gameSpecId, label, disabledClass } = tile;
    const noBot = choice.mode === 'pve' && !landingVariantSupportsPve(gameSpecId);
    // Before the first roster answer, TK and Fanfanqi wait neutral; only an
    // answer that lists no bot greys them out with "Soon".
    const rosterPending = noBot && landingVariantPveRosterPending(gameSpecId);
    const pveDisabled = noBot && !rosterPending;
    el.disabled = noBot;
    el.classList.toggle(disabledClass, pveDisabled);
    if (rosterPending) el.setAttribute('aria-busy', 'true');
    else el.removeAttribute('aria-busy');
    if (noBot) el.setAttribute('aria-disabled', 'true');
    else el.removeAttribute('aria-disabled');
    if (pveDisabled) el.title = t('setup.noComputerOpponentYet', { variant: label }, locale);
    else el.removeAttribute('title');
    const badge = el.querySelector(':scope > .landing-variant-card-badge');
    if (pveDisabled && !badge) {
      const soon = document.createElement('span');
      soon.className = 'landing-variant-card-badge';
      soon.textContent = t('setup.soon', {}, locale);
      el.append(soon);
    } else if (!pveDisabled) {
      badge?.remove();
    }
  };
  if (variantSelectable && phone) {
    // Phone: one row naming the current variant. Tapping it swaps the sheet's
    // rows for the full list (same order, same Soon rule as the grid), so the
    // nine-tile grid no longer pushes every other choice below the fold.
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'landing-variant-row';
    row.setAttribute('aria-haspopup', 'true');
    row.setAttribute('aria-expanded', 'false');
    row.setAttribute('aria-controls', 'landing-variant-picker');
    const rowThumb = document.createElement('span');
    rowThumb.className = 'landing-variant-row-thumb';
    rowThumb.setAttribute('aria-hidden', 'true');
    const rowName = document.createElement('span');
    rowName.className = 'landing-variant-row-name';
    const rowChevron = document.createElement('span');
    rowChevron.className = 'landing-variant-row-chevron';
    rowChevron.setAttribute('aria-hidden', 'true');
    rowChevron.textContent = '›';
    row.append(rowThumb, rowName, rowChevron);

    const picker = document.createElement('div');
    picker.className = 'landing-variant-picker';
    picker.id = 'landing-variant-picker';
    picker.hidden = true;
    const list = document.createElement('div');
    list.className = 'landing-variant-options';
    list.setAttribute('role', 'radiogroup');
    list.setAttribute('aria-label', t('setup.variant', {}, locale));
    const options = new Map<LandingGameSpecId, HTMLButtonElement>();
    for (const { gameSpecId, label } of variantOptions) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'landing-variant-option';
      option.setAttribute('role', 'radio');
      option.dataset.gameSpec = gameSpecId;
      const miniId = variantMiniIdForGameSpec(gameSpecId);
      const thumb = document.createElement('span');
      thumb.className = 'landing-variant-option-thumb';
      if (miniId) {
        thumb.innerHTML = renderVariantMarker(miniId, { size: 40, label: `${label} marker` });
      }
      const name = document.createElement('span');
      name.className = 'landing-variant-option-name';
      name.textContent = label;
      option.append(thumb, name);
      const tile = {
        el: option,
        gameSpecId,
        label,
        disabledClass: 'landing-variant-option-disabled',
      };
      applyPveAvailability(tile);
      variantTiles.push(tile);
      option.addEventListener('click', () => {
        if (option.disabled) return;
        selectedGameSpecId = gameSpecId;
        pveAwaitedGameSpecId = null;
        syncVariantControls();
        syncGameSpecificSections();
        setVariantPickerOpen(false);
      });
      options.set(gameSpecId, option);
      list.append(option);
    }
    picker.append(list);
    variantPicker = picker;
    row.addEventListener('click', () => setVariantPickerOpen(true));
    syncVariantControls = () => {
      for (const [specId, option] of options) {
        const on = specId === selectedGameSpecId;
        option.classList.toggle('selected', on);
        option.setAttribute('aria-checked', on ? 'true' : 'false');
      }
      const label = variantLabelForGameSpec(selectedGameSpecId, locale);
      const miniId = variantMiniIdForGameSpec(selectedGameSpecId);
      rowThumb.innerHTML = miniId ? renderVariantMarker(miniId, { size: 40, label: '' }) : '';
      rowName.textContent = label;
      row.setAttribute('aria-label', `${t('setup.variant', {}, locale)}: ${label}`);
      row.setAttribute('aria-expanded', variantPickerOpen ? 'true' : 'false');
    };
    syncVariantControls();
    variantSection.append(row);
  } else if (variantSelectable) {
    // A visual radiogroup of variant cards (marker + name) replaces the old
    // native <select>, so the picker doubles as a showcase of what's playable.
    const grid = document.createElement('div');
    grid.className = 'landing-variant-grid';
    grid.setAttribute('role', 'radiogroup');
    grid.setAttribute('aria-label', t('setup.variant', {}, locale));
    const cards = new Map<LandingGameSpecId, HTMLButtonElement>();
    for (const { gameSpecId, label } of variantOptions) {
      const card = variantCardButton(gameSpecId, label, locale);
      // No computer opponent yet (Dark Xiangqi): grey the card out
      // of the engine flow rather than letting it be picked and silently create
      // a PvP room.
      const tile = { el: card, gameSpecId, label, disabledClass: 'landing-variant-card-disabled' };
      applyPveAvailability(tile);
      variantTiles.push(tile);
      card.addEventListener('click', () => {
        if (card.disabled) return;
        selectedGameSpecId = gameSpecId;
        pveAwaitedGameSpecId = null;
        syncVariantControls();
        syncGameSpecificSections();
        openNextSetupSection('variant');
      });
      cards.set(gameSpecId, card);
      grid.append(card);
    }
    syncVariantControls = () => {
      for (const [specId, card] of cards) {
        const on = specId === selectedGameSpecId;
        card.classList.toggle('selected', on);
        card.setAttribute('aria-checked', on ? 'true' : 'false');
      }
    };
    syncVariantControls();
    variantSection.append(grid);
  } else {
    const variantControl = document.createElement('div');
    variantControl.className = 'landing-variant-control';
    const label = variantLabelForGameSpec(selectedGameSpecId, locale);
    const miniId = variantMiniIdForGameSpec(selectedGameSpecId);
    if (miniId) {
      const thumb = document.createElement('span');
      thumb.className = 'landing-variant-control-thumb';
      thumb.innerHTML = renderVariantMarker(miniId, { size: 40, label: `${label} marker` });
      variantControl.append(thumb);
    }
    const name = document.createElement('span');
    name.className = 'landing-variant-control-name';
    name.textContent = label;
    variantControl.append(name);
    variantSection.append(variantControl);
  }

  const engineSection =
    choice.mode === 'pve'
      ? buildEngineSetupSection(
          choice.engines ?? fallbackPlayableEngines(),
          selectedEngineId,
          (engineId, gameSpecId) => {
            selectedEngineId = engineId;
            engineByGameSpec.set(gameSpecId, engineId);
            syncPaceForBot();
            syncSetupAccordion();
            openNextSetupSection('engine');
          },
          locale,
          openLayout,
        )
      : null;

  const timeSection = document.createElement('div');
  timeSection.className = 'landing-setup-section';
  timeSection.append(setupSectionLabel(t('setup.timeControl', {}, locale)));

  // Pace is its own row, directly after the human opponent choice.
  const timeModeToggle = document.createElement('div');
  timeModeToggle.className = 'landing-start-options landing-time-mode';
  timeModeToggle.setAttribute('role', 'radiogroup');
  timeModeToggle.setAttribute('aria-label', t('setup.pace', {}, locale));
  const realtimeModeButton = startOptionButton(t('setup.realTime', {}, locale), true);
  const correspondenceModeButton = startOptionButton(t('setup.correspondence', {}, locale), false);
  addSetupOptionHint(
    realtimeModeButton,
    t('setup.realTime', {}, locale),
    t('setup.realTimeHint', {}, locale),
  );
  addSetupOptionHint(
    correspondenceModeButton,
    t('setup.correspondence', {}, locale),
    t('setup.correspondenceHint', {}, locale),
  );
  realtimeModeButton.addEventListener('click', () => {
    selectedTimeMode = 'realtime';
    selectedCorrespondenceDays = null;
    syncTimeControls();
  });
  correspondenceModeButton.addEventListener('click', () => {
    selectedTimeMode = 'correspondence';
    if (selectedCorrespondenceDays === null) {
      selectedCorrespondenceDays = DEFAULT_CORRESPONDENCE_DAYS;
    }
    syncTimeControls();
  });
  timeModeToggle.append(realtimeModeButton, correspondenceModeButton);

  const presetGroup = document.createElement('div');
  presetGroup.className = 'landing-time-presets';
  presetGroup.setAttribute('role', 'radiogroup');
  presetGroup.setAttribute('aria-label', t('setup.timeControl', {}, locale));

  const presetButtons = LANDING_TIME_PRESETS.map((preset) => {
    const button = startOptionButton(preset.label, preset.id === selectedPreset);
    button.addEventListener('click', () => {
      if (button.hidden) return;
      selectedPreset = preset.id;
      presetIsExplicit = true;
      selectedTimeMode = 'realtime';
      selectedCorrespondenceDays = null;
      syncTimeControls();
      openNextSetupSection('time');
    });
    presetGroup.append(button);
    return { button, preset };
  });
  const presetPace = (): CustomPace => {
    const { initialMs, incrementMs } =
      LANDING_TIME_PRESETS.find((preset) => preset.id === selectedPreset) ??
      LANDING_TIME_PRESETS[1]!;
    return { initialMs, incrementMs };
  };
  const customButton = startOptionButton(t('setup.custom', {}, locale), false);
  customButton.dataset.timeCustom = 'true';
  customButton.addEventListener('click', () => {
    paceSliders.setPace(customTime ?? presetPace());
    customOpen = true;
    syncTimeControls();
    paceSliders.focus();
  });
  presetGroup.append(customButton);
  const paceSliders = buildPaceSliders({
    locale,
    initial: customTime ?? presetPace(),
    floor: (initialMs) => {
      if (choice.mode !== 'pve') return null;
      const engineId = engineByGameSpec.get(selectedGameSpecId);
      return botPaceFloor(
        { gameSpecId: selectedGameSpecId, engineId, name: engineSummary() },
        initialMs,
        locale,
      );
    },
    onChange: () => {
      customTime = paceSliders.pace();
      syncCustomTime();
      syncSetupAccordion();
    },
    onBack: () => {
      customOpen = false;
      syncTimeControls();
      customButton.focus();
    },
  });
  // Casual games against a bot or by invite link, and online seeks casual or
  // rated (#1398: a rated one rates by its estimated length). Other rated
  // games and challenges to a named player take presets only, and the server
  // refuses anything else there. The variant's casual human offer decides,
  // except that a bot limited to named presets takes no Custom: the Fog bots
  // play 5+5 and 10+5 only (#1431), and the server refuses any other pace.
  const customAvailable = () =>
    ((choice.mode === 'pve' && engineTimeControlIds(selectedGameSpecId) === null) ||
      (choice.mode === 'lobby' && lobbyTakesCustomPace(selectedGameSpecId)) ||
      (choice.mode === 'pvp' && !challengePlayer.choosingPlayer())) &&
    (!rated || choice.mode === 'lobby') &&
    selectedTimeMode === 'realtime' &&
    variantTakesCustomPace(allowedTimePresetIds(selectedGameSpecId, false, 'pvp'));
  const activeCustomPace = (): CustomPace | null =>
    customOpen && customAvailable() ? paceSliders.pace() : null;

  const correspondenceGroup = document.createElement('div');
  correspondenceGroup.className = 'landing-time-presets landing-correspondence-presets';
  correspondenceGroup.setAttribute('role', 'radiogroup');
  correspondenceGroup.setAttribute('aria-label', t('setup.daysPerMove', {}, locale));
  const correspondenceButtons = CORRESPONDENCE_DAY_OPTIONS.map((option) => {
    const button = startOptionButton(dayOptionLabel(option.days, locale), false);
    button.addEventListener('click', () => {
      if (button.hidden) return;
      selectedTimeMode = 'correspondence';
      selectedCorrespondenceDays = option.days;
      syncTimeControls();
      openNextSetupSection('time');
    });
    correspondenceGroup.append(button);
    return { button, option };
  });
  // Which variants may be played by correspondence is a shared product list in
  // @mistboard/game (the server's fail-closed allowlist reads the same array).
  // This used to hard-code dark chess, which silently drifted when xiangqi
  // joined the list on 2026-07-04: the Correspondence tab's own "Create a game"
  // opened on a non-eligible variant and offered nothing but real-time clocks.
  // Open seeks and friend link challenges both offer Rated where the variant
  // and server support correspondence ratings. Guests sign in before posting.
  const correspondenceRatedOffered = () =>
    (choice.mode === 'lobby' || choice.mode === 'pvp') &&
    correspondenceRatedAvailable(selectedGameSpecId, isCorrespondenceRatedModeEnabled());
  const correspondenceAvailable = () =>
    (choice.mode === 'pvp' || choice.mode === 'lobby') &&
    isCorrespondenceSpecFor(selectedGameSpecId, webVariantOfferedInMenu) &&
    (!rated || correspondenceRatedOffered()) &&
    correspondenceEnabled();
  // Assigned once the rated toggle exists (it is built after the time section), so a
  // time-mode switch re-scopes Rated for the segment it lands on.
  let syncRatedToggle: () => void = () => undefined;

  // Re-scope the picker to the current variant/rated/mode. Hides the segmented
  // toggle (and forces real time) when correspondence isn't offered; shows exactly
  // one chip group for the active segment; keeps the allowed real-time presets in
  // sync (rated keeps only rated-eligible paces, and a pick that is no longer offered falls back to 3+2).
  // Presets or sliders, and the line under Time that goes with them.
  syncCustomTime = () => {
    const corrActive = selectedTimeMode === 'correspondence';
    const custom = activeCustomPace() !== null;
    presetGroup.hidden = corrActive || custom;
    paceSliders.element.hidden = !custom;
    customButton.hidden = !customAvailable();
    // The bot may have changed since the sliders last moved.
    paceSliders.refresh();
    const timeHint = timeSection
      .closest('[data-setup-section="time"]')
      ?.querySelector<HTMLSpanElement>('.landing-setup-row-hint');
    if (!timeHint) return;
    // The chips name the days, so in correspondence the hint says what a miss costs. It
    // sits under Time rather than above Start so the dialog keeps one height in both paces.
    // The phone has no room beside the sliders for the speed, and the sliders name
    // their own units, so there the speed takes this line.
    timeHint.textContent =
      custom && phone
        ? paceSliders.speedLabel()
        : t(corrActive ? 'correspondence.moveDeadlineShort' : 'setup.timeUnits', {}, locale);
  };

  const syncTimeControls = () => {
    const corrAvailable = correspondenceAvailable();
    if (!corrAvailable) {
      selectedTimeMode = 'realtime';
      selectedCorrespondenceDays = null;
    }
    if (choice.mode === 'lobby' && selectedTimeMode === 'correspondence' && !hostInfoRequested) {
      hostInfoRequested = true;
      void fetchHostInfo().then((info) => {
        if (closed) return;
        hostOpponent.setInfo(info);
        syncTimeControls();
      });
    }
    // `.landing-setup-section` is a grid, which beats `[hidden]`; hide it inline too.
    const showHostRow = hostRowVisible();
    hostOpponent.section.hidden = !showHostRow;
    hostOpponent.section.style.display = showHostRow ? '' : 'none';
    const corrActive = selectedTimeMode === 'correspondence';

    timeModeToggle.hidden = !corrAvailable;
    realtimeModeButton.classList.toggle('selected', !corrActive);
    realtimeModeButton.setAttribute('aria-checked', !corrActive ? 'true' : 'false');
    correspondenceModeButton.classList.toggle('selected', corrActive);
    correspondenceModeButton.setAttribute('aria-checked', corrActive ? 'true' : 'false');

    correspondenceGroup.hidden = !corrActive;
    challengePlayer.section.hidden = !challengeOffered();
    challengePlayer.setRealtime(!corrActive);
    syncCustomTime();

    const allowed = allowedTimePresetIds(
      selectedGameSpecId,
      rated,
      choice.mode,
      engineByGameSpec.get(selectedGameSpecId),
    );
    // An untouched preset follows the selected variant; a chosen one sticks.
    if (!presetIsExplicit) selectedPreset = defaultPresetForMode(selectedGameSpecId, choice.mode);
    // Fall back INSIDE the allowed set: the default is the first choice, but
    // an engine's increment floor or the rated allowlist can exclude it,
    // and selecting a hidden preset would start a game at a pace the picker
    // refuses to show.
    if (!allowed.has(selectedPreset)) {
      const preferred = defaultPresetForMode(selectedGameSpecId, choice.mode);
      selectedPreset =
        allowed.has(preferred) || allowed.size === 0
          ? preferred
          : (LANDING_TIME_PRESETS.find((preset) => allowed.has(preset.id))?.id ?? preferred);
    }
    for (const { button, preset } of presetButtons) {
      const show = allowed.has(preset.id);
      button.hidden = !show;
      const selected = show && !corrActive && selectedPreset === preset.id;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-checked', selected ? 'true' : 'false');
    }
    for (const { button, option } of correspondenceButtons) {
      const selected = corrActive && selectedCorrespondenceDays === option.days;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-checked', selected ? 'true' : 'false');
    }
    syncRatedToggle();
    syncSetupAccordion();
    syncAccountRequirement();
  };
  syncTimeControls();
  syncPaceForBot = syncTimeControls;
  const correspondenceAccountNotice = document.createElement('p');
  correspondenceAccountNotice.className =
    'landing-setup-account-notice landing-setup-correspondence-notice';
  correspondenceAccountNotice.setAttribute('role', 'status');
  correspondenceAccountNotice.textContent = t('setup.correspondenceAccountExplanation', {}, locale);
  timeSection.append(presetGroup, paceSliders.element, correspondenceGroup);

  const actions = document.createElement('div');
  actions.className = 'landing-setup-actions';

  const status = document.createElement('p');
  status.className = 'landing-setup-status';
  status.setAttribute('aria-live', 'polite');

  let cancelLobbyWait: (() => void) | null = null;
  let stopSeekPrompt = () => {};
  const startButton = document.createElement('button');
  startButton.type = 'button';
  startButton.className = 'landing-setup-start';
  startButton.textContent =
    choice.mode === 'lobby'
      ? t('play.findOpponent', {}, locale)
      : choice.mode === 'pvp'
        ? t('setup.createRoom', {}, locale)
        : t('setup.startGame', {}, locale);
  const playLabel = startButton.textContent;
  const seekPrompt = document.createElement('button');
  seekPrompt.type = 'button';
  seekPrompt.className = 'landing-seek-prompt';
  seekPrompt.hidden = true;
  let offeredSeek: OpenLobbyRequest | undefined;
  let offeredSpecId: SeekPromptGameSpecId = JIEQI_SPEC_ID;
  let promptTimer: number | undefined;
  let promptGeneration = 0;
  let promptStopped = false;
  let acceptingSeek = false;
  const shownSeeks = new Set<string>();
  const promptProps = (seek: OpenLobbyRequest, specId: SeekPromptGameSpecId) => ({
    seekId: seek.seekId,
    surface: 'bot-setup',
    gameSpecId: specId,
    ...gameSpecAnalyticsPropsForId(specId),
    ...seek.timeControl,
  });
  const refreshSeekPrompt = async (
    generation: number,
    specId: SeekPromptGameSpecId,
  ): Promise<void> => {
    try {
      const response = await postWithBrowserIdentity(
        `/api/lobby?prompt=${encodeURIComponent(specId)}`,
        { method: 'GET' },
      );
      if (!response.ok) throw new Error('seek prompt unavailable');
      const data = (await response.json()) as { requests?: OpenLobbyRequest[] };
      if (generation !== promptGeneration || promptStopped || acceptingSeek) return;
      // Re-checked here although the server filters: a rated or other-variant
      // seek must never reach this line, whatever answers the request.
      offeredSeek = data.requests?.find(
        (seek) => seek.gameSpecId === specId && seek.rated === false && Boolean(seek.seekId),
      );
      seekPrompt.hidden = !offeredSeek;
      if (offeredSeek) {
        offeredSpecId = specId;
        seekPrompt.textContent = t(
          'setup.waitingPlayer',
          {
            variant: variantLabelForGameSpec(specId, locale),
            clock: compactTimeControl(offeredSeek.timeControl),
          },
          locale,
        );
        if (!shownSeeks.has(offeredSeek.seekId!)) {
          shownSeeks.add(offeredSeek.seekId!);
          track('lobby_seek_prompt_shown', promptProps(offeredSeek, specId));
        }
      }
    } catch {
      if (generation === promptGeneration && !acceptingSeek) {
        offeredSeek = undefined;
        seekPrompt.hidden = true;
      }
    } finally {
      if (generation === promptGeneration && !promptStopped) {
        promptTimer = window.setTimeout(
          () => void refreshSeekPrompt(generation, specId),
          SEEK_PROMPT_POLL_MS,
        );
      }
    }
  };
  syncSeekPrompt = () => {
    promptGeneration += 1;
    window.clearTimeout(promptTimer);
    offeredSeek = undefined;
    seekPrompt.hidden = true;
    if (
      choice.mode === 'pve' &&
      isSeekPromptGameSpec(selectedGameSpecId) &&
      overlay.isConnected &&
      !promptStopped
    ) {
      void refreshSeekPrompt(promptGeneration, selectedGameSpecId);
    }
  };
  stopSeekPrompt = () => {
    promptStopped = true;
    promptGeneration += 1;
    window.clearTimeout(promptTimer);
  };
  seekPrompt.addEventListener('click', () => {
    if (!offeredSeek || acceptingSeek) return;
    const seek = offeredSeek;
    const specId = offeredSpecId;
    acceptingSeek = true;
    seekPrompt.disabled = true;
    startButton.disabled = true;
    // The seek went between the last refresh and the tap (or the join failed):
    // put the bot setup back as it was and say why, instead of leaving the
    // "Waiting for an opponent" line under a Play button that starts a bot.
    const restoreBotSetup = (statusText: string) => {
      acceptingSeek = false;
      offeredSeek = undefined;
      seekPrompt.hidden = true;
      seekPrompt.disabled = false;
      seekPrompt.removeAttribute('aria-busy');
      startButton.disabled = false;
      status.textContent = statusText;
    };
    cancelLobbyWait = joinLobbyFromPlay(
      seekPrompt,
      {
        gameSpecId: specId,
        rated: false,
        timeControl: seek.timeControl,
        preferredColor: 'random',
      },
      status,
      locale,
      undefined,
      {
        startSource: 'lobby-seek',
        onNoInstantMatch: () => restoreBotSetup(t('play.offerTaken', {}, locale)),
        onError: () => restoreBotSetup(t('setup.couldNotJoinLobby', {}, locale)),
        onMatched: () => {
          stopSeekPrompt();
          track('lobby_seek_prompt_accepted', promptProps(seek, specId));
        },
      },
    );
  });
  const signInButton = document.createElement('a');
  signInButton.className = 'landing-setup-start';
  signInButton.textContent = t('correspondence.hostSignIn', {}, locale);
  // Sign in over this dialog (#1321): a success keeps every pick, Rated
  // included, and swaps the sign-in link back to Start; a cancel leaves the
  // dialog as it was. The href stays the /account fallback.
  signInButton.addEventListener('click', (event) => {
    if (!isPlainLinkClick(event)) return;
    event.preventDefault();
    awaitingSignIn = false;
    openInlineSignIn({
      source: selectedCorrespondenceDays !== null ? 'correspondence' : 'rated-toggle',
      fallbackHref: signInButton.href,
      locale,
      onSignedIn: () => {
        if (closed) return;
        accountRequiredByServer = false;
        syncRatedToggle();
        syncAccountRequirement();
        if (!startButton.hidden) startButton.focus({ preventScroll: true });
      },
    });
  });
  const requireAccount = () => {
    accountRequiredByServer = true;
    startButton.disabled = false;
    startButton.removeAttribute('aria-busy');
    startButton.textContent = playLabel;
    status.replaceChildren();
    syncAccountRequirement();
  };
  const inviteWaiting = document.createElement('div');
  inviteWaiting.hidden = true;
  const liveChallenge = createLandingLiveChallenge({
    button: startButton,
    status,
    waiting: inviteWaiting,
    locale,
    onSent: () => {
      challengePlayer.dispose();
      accordion.hidden = true;
      actions.hidden = true;
      inviteWaiting.hidden = false;
    },
    onStarted: () => close('started'),
    onAccountRequired: requireAccount,
    onUnavailable: () => challengePlayer.markUnavailable(),
    onSettled: () => syncAccountRequirement(),
  });
  startButton.addEventListener('click', () => {
    if (needsAccount() || (challengePlayer.choosingPlayer() && !challengePlayer.canSend())) return;
    if (choice.mode === 'pve') {
      stopSeekPrompt();
      seekPrompt.hidden = true;
    }
    rememberGameStartSource('setup-dialog');
    if (selectedCorrespondenceDays !== null) {
      // Challenge a friend posts a link challenge (the invite link the friend
      // opens); Find opponent posts an open seek to the board (color
      // server-assigned there, like the live pool).
      if (choice.mode === 'lobby') {
        void postCorrespondenceSeekFromPlay(
          startButton,
          status,
          selectedCorrespondenceDays,
          selectedGameSpecId,
          rated && correspondenceRatedOffered(),
          locale,
          requireAccount,
          { source: 'setup', send_to: 'link' },
        );
      } else {
        void createCorrespondenceFromPlay(
          startButton,
          status,
          selectedCorrespondenceDays,
          selectedGameSpecId,
          preferredColor,
          rated && !ratedOff() && correspondenceRatedOffered(),
          locale,
          requireAccount,
          challengePlayer.choosingPlayer() ? challengePlayer.selectedHandle() : undefined,
        );
      }
      return;
    }
    const setup = selectedRoomSetup(selectedGameSpecId, rated, selectedPreset, preferredColor);
    const custom = activeCustomPace();
    if (custom) setup.timeControl = custom;
    // Sliders left on a preset's numbers are that preset, next time too.
    const customPreset =
      custom &&
      LANDING_TIME_PRESETS.find(
        (preset) =>
          preset.initialMs === custom.initialMs && preset.incrementMs === custom.incrementMs,
      );
    // A link room's casual start is a default, not a pick: it must not wipe the
    // sticky Rated that a named challenge opens on next time (#1462).
    const linkRoomDefault =
      choice.mode === 'pvp' && !challengePlayer.choosingPlayer() && !ratedPickedHere;
    storeSetupPreference(
      choice.mode,
      setup,
      customPreset ? customPreset.id : selectedPreset,
      selectedEngineId,
      colorIsExplicit,
      customPreset ? undefined : (custom ?? undefined),
      { keepStoredRated: linkRoomDefault },
    );
    if (choice.mode === 'pvp' && challengePlayer.choosingPlayer()) {
      void liveChallenge.send({
        targetHandle: challengePlayer.selectedHandle()!,
        gameSpecId: selectedGameSpecId,
        timeControl: setup.timeControl,
        preferredColor: correspondenceSeat(selectedGameSpecId, preferredColor),
        rated,
      });
      return;
    }
    if (choice.mode === 'lobby') {
      cancelLobbyWait?.();
      // Fog Chess offers the bot picked here after 15 s; xiangqi and jieqi seat
      // one by themselves (bot-stand-in.ts). The other games wait for a person.
      const lobbyEngineId = setup.gameSpecId === DARK_CHESS_SPEC_ID ? selectedEngineId : undefined;
      cancelLobbyWait = joinLobbyFromPlay(startButton, setup, status, locale, lobbyEngineId, {
        standIn: {
          onCancel: () => {
            cancelLobbyWait?.();
            cancelLobbyWait = null;
            startButton.disabled = false;
            startButton.removeAttribute('aria-busy');
            startButton.textContent = playLabel;
            status.textContent = '';
            startButton.focus({ preventScroll: true });
          },
        },
      });
      return;
    }
    void createRoomFromPlay(startButton, choice.mode, selectedEngineId, setup, status, locale);
  });

  // A bot roster that lands while the dialog is open (TK, FFQ, Flip Jungle's
  // net tier) re-applies the Soon rule and the engine row in place, keeping the
  // player's picks; a variant that lost its bot hands the selection back.
  const stopRosterWatch = onRuntimeEngineRostersChanged(() => {
    for (const tile of variantTiles) applyPveAvailability(tile);
    if (choice.mode === 'pve') {
      if (pveAwaitedGameSpecId && landingVariantSupportsPve(pveAwaitedGameSpecId)) {
        selectedGameSpecId = pveAwaitedGameSpecId;
        pveAwaitedGameSpecId = null;
      } else if (!landingVariantSupportsPve(selectedGameSpecId)) {
        selectedGameSpecId = defaultLandingGameSpecId(variantOptions, choice.mode);
      }
    }
    syncGameSpecificSections();
  });
  const onSignedInResolved = () => {
    if (awaitingSignIn && isSignInResolved()) {
      awaitingSignIn = false;
      syncDefaultRated();
    }
    syncTimeControls();
  };
  window.addEventListener(signedInResolvedEvent, onSignedInResolved);
  const stopRatedWatch = onRatedModeChange(() => {
    syncDefaultRated();
    syncTimeControls();
  });
  let closed = false;
  const close = (how: SetupDialogCloseHow = 'dismissed') => {
    if (closed) return;
    closed = true;
    track('setup_dialog_closed', {
      how,
      // A mode switch closes this dialog and opens the next one: not a drop-off.
      mode_switch: setupDialogReopening,
      ms_open: Math.max(0, Date.now() - openedAt),
      mode: choice.mode,
      time_mode: selectedCorrespondenceDays === null ? 'realtime' : 'correspondence',
      gameSpecId: selectedGameSpecId,
      ...gameSpecAnalyticsPropsForId(selectedGameSpecId),
    });
    stopRosterWatch();
    window.removeEventListener(signedInResolvedEvent, onSignedInResolved);
    stopRatedWatch();
    stopSeekPrompt();
    challengePlayer.dispose();
    liveChallenge.dispose();
    cancelLobbyWait?.();
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('popstate', onPageHide);
    overlay.remove();
    if (activeDialogClose === close) activeDialogClose = null;
    if (setupDialogReopening) return;
    document.documentElement.classList.remove(SETUP_SCROLL_LOCK_CLASS);
    const opener = setupDialogOpener;
    setupDialogOpener = null;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  };
  const onPageHide = () => close('navigated');
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      if (playerPickerOpen) setPlayerPickerOpen(false);
      else if (variantPickerOpen) setVariantPickerOpen(false);
      else close();
      return;
    }
    if (event.key === 'Tab') {
      const focusable = [...dialog.querySelectorAll<HTMLElement>(SETUP_FOCUSABLE_SELECTOR)].filter(
        (el) => !el.closest('[hidden]'),
      );
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) return;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === dialog || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    }
  };
  closeButton.addEventListener('click', () => close());
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('popstate', onPageHide);

  // Casual or Rated, for a game against a person. Bot games never rate, so the
  // bot flow has no game type row at all (#1334, decided 2026-12-15); the
  // player's rated pick for people is stored per mode and untouched by it.
  // Friend games can be rated like Find opponent (lichess-style challenges),
  // but open casual every time (#1462). Each unavailable case names its own reason.
  const ratingSection = buildRatedToggleSection(
    () => rated,
    (v) => {
      rated = v;
      ratedPickedHere = true;
    },
    () => {
      if (ratedOff()) return t('setup.ratedComingSoon', {}, locale);
      if (selectedTimeMode === 'correspondence') {
        if (correspondenceRatedOffered()) return null;
        // "Coming soon" only while rated correspondence is switched off; a variant
        // that never rates by post (Gomoku, Three Kingdoms Banqi) says unavailable.
        return isCorrespondenceRatedModeEnabled()
          ? t('setup.ratedUnavailable', {}, locale)
          : t('setup.ratedComingSoon', {}, locale);
      }
      return landingGameSpecCapabilities(selectedGameSpecId).supportsRated
        ? null
        : t('setup.ratedUnavailable', {}, locale);
    },
    () => {
      syncTimeControls();
      openNextSetupSection('gameType');
    },
    locale,
  );
  const ratedAccountNotice = document.createElement('p');
  ratedAccountNotice.className = 'landing-setup-account-notice';
  ratedAccountNotice.setAttribute('role', 'status');
  ratedAccountNotice.textContent = t('lobby.panelRatedSignIn', {}, locale);
  ratingSection.section.append(ratedAccountNotice);
  syncAccountRequirement = () => {
    correspondenceAccountNotice.hidden = !correspondenceNeedsAccount();
    challengePlayer.section.hidden = !challengeOffered();
    if (!startButton.hasAttribute('aria-busy')) {
      startButton.textContent =
        challengePlayer.choosingPlayer() && challengePlayer.selectedHandle()
          ? t('setup.sendChallengeTo', { handle: challengePlayer.selectedHandle()! }, locale)
          : playLabel;
      startButton.disabled = challengePlayer.choosingPlayer() && !challengePlayer.canSend();
    }
    ratedAccountNotice.hidden = !isGuest() || !ratedPicked();
    const required = needsAccount();
    startButton.hidden = required;
    signInButton.hidden = !required;
    if (!required) return;
    signInButton.href = loginHrefWithReferrer(
      playSetupPath(
        {
          gameSpecId: selectedGameSpecId,
          mode: choice.mode === 'pvp' ? 'friend' : 'lobby',
          timePresetId: selectedPreset,
          daysPerMove: selectedCorrespondenceDays ?? undefined,
          preferredColor,
          rated,
        },
        locale,
      ),
      locale,
      selectedCorrespondenceDays !== null ? 'correspondence' : 'rated-toggle',
    );
  };
  syncRatedToggle = () => {
    ratingSection.sync();
    // A correspondence game shows no Casual/Rated choice at all while rated
    // correspondence is held (server flag off). Inline display: the section's own
    // `display: grid` would defeat the hidden attribute.
    // A bot game never rates, so the bot flow never shows it (#1334).
    const hide =
      choice.mode === 'pve' ||
      (selectedTimeMode === 'correspondence' && !isCorrespondenceRatedModeEnabled());
    ratingSection.section.style.display = hide ? 'none' : '';
  };
  syncRatedToggle();
  defaultRatedReady = true;

  // Color picker shows for PvE and Challenge-a-friend. Hidden for casual/rated
  // lobby matchmaking — color is server-assigned there so the pool stays unified.
  const colorSection =
    choice.mode === 'pve' || choice.mode === 'pvp'
      ? buildColorPreferenceSection(
          () => preferredColor,
          (value) => {
            preferredColor = value;
            colorIsExplicit = true;
            syncSetupAccordion();
          },
          () => selectedGameSpecId,
          (sync) => {
            syncColorPreferenceControls = sync;
          },
          locale,
        )
      : null;

  syncGameSpecificSections = () => {
    // A fog bot game is being set up: wake the fog engine while the player picks.
    prewakeFogEngineForSetup(choice.mode, selectedGameSpecId);
    const capabilities = landingGameSpecCapabilities(selectedGameSpecId);
    if (!capabilities.supportsRated) {
      rated = false;
    }
    // An untouched side follows the mode default; an explicit pick uses this
    // variant's colors.
    preferredColor = colorIsExplicit
      ? coerceColorPreferenceForCapabilities(preferredColor, capabilities)
      : defaultColorPreference(choice.mode, selectedGameSpecId);
    // Some variants (the four-player Mahjong table) have no choosable side, so
    // suppress the color picker and let the server assign seats.
    const hideColorPicker =
      webVariantTenantForSpecId(selectedGameSpecId)?.landing?.hideColorPicker ?? false;
    if (hideColorPicker) preferredColor = 'random';
    if (colorSection) {
      // `.hidden` alone won't hide it: `.landing-setup-section` sets
      // `display: grid`, which overrides the `[hidden]` attribute's
      // `display: none`. Toggle the inline display so it actually disappears.
      colorSection.hidden = hideColorPicker;
      colorSection.style.display = hideColorPicker ? 'none' : '';
    }
    ratingSection.sync();
    if (engineSection) {
      engineSection.sync(
        selectedGameSpecId,
        engineByGameSpec.get(selectedGameSpecId) ?? selectedEngineId,
      );
      engineSection.section.hidden = !phone && !openLayout && !engineSection.hasMultipleChoices();
    }
    timeSection.hidden = !capabilities.supportsTimeControl;
    syncTimeControls(); // re-scope the preset picker to the selected variant
    syncVariantControls();
    syncColorPreferenceControls();
    syncSetupAccordion();
    syncSeekPrompt();
  };
  syncGameSpecificSections();

  const timeSummary = () => {
    if (selectedCorrespondenceDays !== null) {
      return dayOptionLabel(selectedCorrespondenceDays, locale);
    }
    const custom = activeCustomPace();
    if (custom) return compactPaceLabel(custom.initialMs, custom.incrementMs);
    return (
      LANDING_TIME_PRESETS.find((candidate) => candidate.id === selectedPreset)?.label ?? '3 + 2'
    );
  };
  const gameTypeSummary = () =>
    rated && !ratedOff() ? t('play.rated', {}, locale) : t('play.casual', {}, locale);
  const opponentSummary = () =>
    choice.mode === 'pve'
      ? t('play.opponentEngine', {}, locale)
      : choice.mode === 'pvp'
        ? t('play.opponentFriend', {}, locale)
        : t('play.opponentLobby', {}, locale);
  const variantSummary = () => variantLabelForGameSpec(selectedGameSpecId, locale);
  // A declaration, so the sliders built above can name the bot.
  function engineSummary(): string {
    const availableEngines =
      webVariantTenantForSpecId(selectedGameSpecId)?.landing?.engineOptions ??
      (choice.engines && choice.engines.length > 0 ? choice.engines : fallbackPlayableEngines());
    const engineId = engineByGameSpec.get(selectedGameSpecId) ?? selectedEngineId;
    const picked = availableEngines.find((engine) => engine.id === engineId) ?? availableEngines[0];
    if (!picked) return 'Misty';
    return picked.levelLabelKey
      ? `${picked.familyName} ${t(picked.levelLabelKey, {}, locale)}`
      : localizedBotName(picked.name, locale);
  }
  const colorSummary = () => {
    const color = preferredColor;
    if (color === 'random') return t('setup.random', {}, locale);
    const capabilities = landingGameSpecCapabilities(selectedGameSpecId);
    if (color === capabilities.firstColor)
      return localizeSetupLabel(capabilities.firstLabel, locale);
    if (color === capabilities.secondColor)
      return localizeSetupLabel(capabilities.secondLabel, locale);
    return t('setup.random', {}, locale);
  };
  // A phone gets every choice as an open, compact row (there is room once the
  // variant grid is a single row); larger screens keep the accordion.
  const buildSetupSection = phone || openLayout ? buildSetupRowSection : buildSetupAccordionPanel;
  const setupSections = [
    buildSetupSection('variant', t('setup.variant', {}, locale), variantSection, variantSummary),
    buildSetupSection('time', t('setup.timeControl', {}, locale), timeSection, timeSummary, {
      hint: t('setup.timeUnits', {}, locale),
    }),
    buildSetupSection('pace', t('setup.pace', {}, locale), timeModeToggle, () =>
      t(
        selectedTimeMode === 'correspondence' ? 'setup.correspondence' : 'setup.realTime',
        {},
        locale,
      ),
    ),
    buildSetupSection(
      'sendTo',
      t('setup.sendTo', {}, locale),
      challengePlayer.section,
      challengePlayer.summary,
    ),
    buildSetupSection(
      'playWith',
      t('setup.playWith', {}, locale),
      hostOpponent.section,
      hostOpponent.summary,
    ),
    ...(colorSection
      ? [
          buildSetupSection(
            'side',
            t(openLayout ? 'setup.youPlay' : 'setup.side', {}, locale),
            colorSection,
            colorSummary,
          ),
        ]
      : []),
    buildSetupSection(
      'gameType',
      t('setup.gameType', {}, locale),
      ratingSection.section,
      gameTypeSummary,
    ),
    ...(modeSwitcher
      ? [
          buildSetupSection(
            'opponent',
            t('play.opponentLabel', {}, locale),
            modeSwitcher,
            opponentSummary,
          ),
        ]
      : []),
    ...(engineSection
      ? [
          buildSetupSection(
            'engine',
            t('setup.engine', {}, locale),
            engineSection.section,
            engineSummary,
          ),
        ]
      : []),
  ];
  const order = [
    'opponent',
    'engine',
    'pace',
    'sendTo',
    'playWith',
    'variant',
    'time',
    'side',
    'gameType',
  ];
  setupSections.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  let openSetupSectionId = modeSwitcher ? 'opponent' : variantSelectable ? 'variant' : 'time';
  syncSetupAccordion = () => {
    syncAccountRequirement();
    const isSectionHidden = (content: HTMLElement) =>
      content.hidden || content.style.display === 'none';
    if (
      !setupSections.some(
        (section) => section.id === openSetupSectionId && !isSectionHidden(section.content),
      )
    ) {
      openSetupSectionId =
        setupSections.find((section) => !isSectionHidden(section.content))?.id ??
        openSetupSectionId;
    }
    for (const section of setupSections) {
      const hidden = isSectionHidden(section.content);
      const active = section.id === openSetupSectionId && !hidden;
      section.wrapper.hidden = hidden;
      if (!section.button || !section.panel || !section.value) continue;
      section.wrapper.classList.toggle('active', active);
      section.button.setAttribute('aria-expanded', active ? 'true' : 'false');
      section.panel.hidden = !active;
      section.value.textContent = section.valueText();
    }
  };
  openSetupSection = (id: string) => {
    openSetupSectionId = id;
    syncSetupAccordion();
  };
  openNextSetupSection = (id: string) => {
    const isSectionHidden = (content: HTMLElement) =>
      content.hidden || content.style.display === 'none';
    const currentIndex = setupSections.findIndex((section) => section.id === id);
    const next = setupSections
      .slice(currentIndex + 1)
      .find((section) => !isSectionHidden(section.content));
    if (next) {
      openSetupSection(next.id);
    } else {
      syncSetupAccordion();
    }
  };
  for (const section of setupSections) {
    section.button?.addEventListener('click', () => openSetupSection(section.id));
  }
  syncSetupAccordion();

  const accordion = document.createElement('div');
  accordion.className = 'landing-setup-accordion';
  accordion.append(...setupSections.map((section) => section.wrapper));
  actions.append(seekPrompt, startButton, correspondenceAccountNotice, signInButton);
  const notice = choice.notice ? document.createElement('p') : null;
  if (notice) {
    notice.className = 'landing-setup-notice';
    notice.setAttribute('role', 'status');
    notice.textContent = choice.notice ?? '';
  }
  if (phone) {
    assembleSetupSheet({
      overlay,
      dialog,
      header,
      body: [...(notice ? [notice] : []), accordion, inviteWaiting],
      pickers: [variantPicker, challengePlayer.picker].filter(
        (el): el is HTMLElement => el !== null,
      ),
      footer: [status, actions],
    });
  } else {
    dialog.append(header);
    if (notice) dialog.append(notice);
    dialog.append(accordion, inviteWaiting);
    dialog.append(challengePlayer.picker);
    dialog.append(status, actions);
  }
  const title = heading.textContent;
  const setPickerOpen = (kind: 'variant' | 'player', open: boolean) => {
    if (kind === 'variant' && !variantPicker) return;
    variantPickerOpen = open && kind === 'variant';
    playerPickerOpen = open && kind === 'player';
    if (variantPicker) variantPicker.hidden = !variantPickerOpen;
    challengePlayer.picker.hidden = !playerPickerOpen;
    const content = phone
      ? [...dialog.querySelectorAll<HTMLElement>('.landing-setup-scroll, .landing-setup-footer')]
      : [accordion, status, actions, ...(notice ? [notice] : [])];
    for (const el of content) el.hidden = open;
    sheetBackButton.hidden = !open;
    heading.textContent = open
      ? t(kind === 'variant' ? 'setup.variant' : 'setup.pickPlayer', {}, locale)
      : title;
    challengePlayer.row.setAttribute('aria-expanded', String(playerPickerOpen));
    syncVariantControls();
    if (open) {
      const picker = kind === 'variant' ? variantPicker : challengePlayer.picker;
      if (picker) picker.scrollTop = 0;
      const selected = picker?.querySelector<HTMLElement>(
        'input, .landing-variant-option.selected',
      );
      selected?.scrollIntoView?.({ block: 'nearest' });
      selected?.focus({ preventScroll: true });
    } else {
      (kind === 'variant'
        ? dialog.querySelector<HTMLElement>('.landing-variant-row')
        : challengePlayer.row
      )?.focus({ preventScroll: true });
    }
  };
  setVariantPickerOpen = (open) => setPickerOpen('variant', open);
  setPlayerPickerOpen = (open) => setPickerOpen('player', open);
  sheetBackButton.addEventListener('click', () =>
    setPickerOpen(playerPickerOpen ? 'player' : 'variant', false),
  );
  syncTimeControls();
  overlay.append(dialog);
  document.body.append(overlay);
  activeDialogClose = close;
  syncSeekPrompt();
  // Focus the panel itself, desktop and phone sheet alike: focusing Start drew
  // its keyboard ring the moment the panel opened (a script focus with no
  // pointer input yet counts as keyboard focus), which read as a stray border.
  // Tab from the panel reaches the first control.
  dialog.tabIndex = -1;
  dialog.focus({ preventScroll: true });
}

/** Lays the setup dialog out as a phone bottom sheet: grabber, header, a
 *  scroller holding the setup rows, the variant list (hidden until the variant
 *  row opens it), and a footer with Start that never scrolls away. */
function assembleSetupSheet(parts: {
  overlay: HTMLElement;
  dialog: HTMLElement;
  header: HTMLElement;
  body: HTMLElement[];
  pickers: HTMLElement[];
  footer: HTMLElement[];
}): void {
  const { overlay, dialog, header } = parts;
  overlay.classList.add('landing-setup-overlay--sheet');
  dialog.classList.add('landing-setup-sheet');

  const grabber = document.createElement('div');
  grabber.className = 'landing-setup-grabber';
  grabber.setAttribute('aria-hidden', 'true');

  const scroll = document.createElement('div');
  scroll.className = 'landing-setup-scroll';
  scroll.append(...parts.body);

  const footer = document.createElement('div');
  footer.className = 'landing-setup-footer';
  footer.append(...parts.footer);

  dialog.append(grabber, header, scroll, ...parts.pickers, footer);

  // iOS Safari ignores overflow:hidden on the page for touch scrolling, so a
  // swipe that starts outside a scroller, or on one with nothing left to
  // scroll, would drag the page behind the sheet. Cancel those moves; a
  // scroller with room keeps its native momentum scroll. A sideways drag on a
  // time slider is left alone: cancelling its moves stops the slider too. The
  // first move decides for the whole touch, so a drag may drift up or down.
  let touchFrom: { x: number; y: number } | null = null;
  let sliding: boolean | null = null;
  overlay.addEventListener(
    'touchstart',
    (event) => {
      const touch = event.touches[0];
      touchFrom = touch ? { x: touch.clientX, y: touch.clientY } : null;
      sliding = null;
    },
    { passive: true },
  );
  overlay.addEventListener(
    'touchmove',
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.matches('input[type="range"]')) {
        const touch = event.touches[0];
        if (sliding === null && touch && touchFrom) {
          sliding = Math.abs(touch.clientX - touchFrom.x) >= Math.abs(touch.clientY - touchFrom.y);
        }
        if (sliding) return;
      }
      const scroller = target?.closest<HTMLElement>(
        '.landing-setup-scroll, .landing-variant-picker, .landing-challenge-player-picker',
      );
      if (!scroller || scroller.scrollHeight <= scroller.clientHeight) event.preventDefault();
    },
    { passive: false },
  );
}

// Close the open setup dialog and reopen it in another mode, keeping the
// current variant selection and the caller's engine roster. Rated availability
// is recomputed per mode.
function reopenSetupDialogInMode(
  choice: LandingPlayChoice,
  mode: LandingPlayMode,
  gameSpecId: LandingGameSpecId,
  extra: Pick<
    LandingPlayChoice,
    'initialRated' | 'initialTimePresetId' | 'initialColor' | 'notice'
  > = {},
): void {
  const locale = choice.locale ?? currentLocale();
  setupDialogReopening = true;
  try {
    closeActiveLandingDialog('dismissed');
    openLandingSetupDialog({
      engineId: choice.engineId,
      engines: choice.engines,
      initialGameSpecId: gameSpecId,
      locale,
      mode,
      modeSwitcher: true,
      source: 'mode-switch',
      // Friend and Find opponent rate alike; bot games never do.
      ratedDisabled: mode === 'pve' ? undefined : !isRatedModeEnabled(),
      ...extra,
    });
  } finally {
    setupDialogReopening = false;
  }
}

// The days-per-move options offered at the long end of the time-control picker
// (openLandingSetupDialog). Selecting one routes the submit to the correspondence
// path — a private room (Challenge a friend) or an open seek (Find opponent) —
// instead of the real-time create.
const CORRESPONDENCE_DAY_OPTIONS: { days: number }[] = DAYS_PER_MOVE_OPTIONS.map((days) => ({
  days,
}));
// Pre-selected day-chip when the player first flips to the Correspondence segment,
// so the Start button is immediately valid (mirrors lichess defaulting its slider).
const DEFAULT_CORRESPONDENCE_DAYS: number = DEFAULT_DAYS_PER_MOVE;

function dayOptionLabel(days: number, locale: Locale): string {
  return days === 1 ? t('setup.oneDay', {}, locale) : t('setup.days', { count: days }, locale);
}

function addSetupOptionHint(button: HTMLButtonElement, label: string, hint: string): void {
  const main = document.createElement('span');
  main.className = 'landing-start-option-text';
  main.textContent = label;
  const detail = document.createElement('small');
  detail.className = 'landing-setup-option-hint';
  detail.textContent = hint;
  button.replaceChildren(main, detail);
}

export function localizeSetupLabel(label: string, locale: Locale): string {
  switch (label) {
    case 'White':
      return t('setup.white', {}, locale);
    case 'Black':
      return t('setup.black', {}, locale);
    case 'Red':
      return t('setup.red', {}, locale);
    case 'Blue':
      return t('setup.blue', {}, locale);
    case 'East':
      return t('live.seatEast', {}, locale);
    case 'South':
      return t('live.seatSouth', {}, locale);
    case 'Random':
      return t('setup.random', {}, locale);
    case 'First':
      return t('setup.first', {}, locale);
    case 'Second':
      return t('setup.second', {}, locale);
    case 'Sente':
      return t('setup.sente', {}, locale);
    case 'Gote':
      return t('setup.gote', {}, locale);
    case 'Color':
      return t('setup.color', {}, locale);
    case 'Move order':
      return t('setup.moveOrder', {}, locale);
    default:
      return label;
  }
}

// Challenge a friend + a correspondence allowance: a link challenge on the
// picked variant (#1055). The friend opens the invite link and the game starts
// when they accept. This used to post a Fog Chess room whatever the variant,
// because the direct-room route serves dark chess only.
async function createCorrespondenceFromPlay(
  button: HTMLButtonElement,
  status: HTMLElement,
  daysPerMove: number,
  gameSpecId: LandingGameSpecId,
  preferredColor: LandingColorPreference,
  rated: boolean,
  locale: Locale,
  onAccountRequired?: () => void,
  targetHandle?: string,
): Promise<void> {
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.textContent = t('setup.creating', {}, locale);
  try {
    const withdrawing = withdrawLobbySeeks();
    if (withdrawing) await withdrawing;
    // Signed out, a casual invite is a direct room the guest sits in at once
    // (#1059); they are asked to sign in only once the friend has sat. A link
    // challenge needs an account to post, which walled off most guests who tried.
    if (!targetHandle && !rated && !isLikelySignedIn() && guestCorrespondenceRoomOpen(gameSpecId)) {
      await createGuestCorrespondenceRoom(button, status, {
        gameSpecId,
        daysPerMove,
        preferredColor,
        locale,
      });
      return;
    }
    const terms = {
      gameSpecId,
      daysPerMove,
      preferredColor: correspondenceSeat(gameSpecId, preferredColor),
      rated,
    };
    const request = targetHandle
      ? targetedChallengeRequestBody(
          { ...terms, handle: targetHandle },
          isCorrespondenceRatedModeEnabled(),
          webVariantOfferedInMenu,
        )
      : seekRequestBody({ ...terms, kind: 'link' });
    if (!request.ok) throw new Error(request.error);
    const response = await postThroughRestart('/api/correspondence/seeks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request.body),
    });
    if (response.ok) {
      const data = (await response.json()) as {
        challengeUrl?: string;
        seek?: { gameSpecId?: string };
      };
      if (!data.challengeUrl) throw new Error('challenge creation did not return a URL');
      if (response.status === 201) {
        trackCorrespondenceSeekPosted({
          gameSpecId: data.seek?.gameSpecId ?? gameSpecId,
          daysPerMove,
          kind: targetHandle ? 'direct' : 'link',
          surface: 'home-button',
          source: 'setup',
          send_to: targetHandle ? 'player' : 'link',
        });
      }
      if (!status.isConnected) return;
      navigateFromSetup(data.challengeUrl);
      return;
    }
    const failure = await readRoomCreationFailure(response);
    if (!status.isConnected) return;
    if (
      onAccountRequired &&
      (failure.error === 'not_signed_in' || failure.error === 'correspondence_requires_account')
    ) {
      onAccountRequired();
      return;
    }
    showCorrespondenceFailure(status, failure, locale, {
      gameSpecId,
      daysPerMove,
      preferredColor,
      rated,
    });
    button.textContent = t('setup.tryAgain', {}, locale);
    button.disabled = false;
    button.removeAttribute('aria-busy');
  } catch (err) {
    console.warn(err);
    if (status.isConnected) {
      status.textContent = t('setup.couldNotReachServer', {}, locale);
    }
    button.textContent = t('setup.tryAgain', {}, locale);
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

// A signed-out Challenge a friend correspondence create: POST /api/rooms opens
// a casual invite room on the picked variant, and the room page seats this
// browser with the usual bearer token. Failures read like the seek path's.
async function createGuestCorrespondenceRoom(
  button: HTMLButtonElement,
  status: HTMLElement,
  setup: {
    gameSpecId: LandingGameSpecId;
    daysPerMove: number;
    preferredColor: LandingColorPreference;
    locale: Locale;
  },
): Promise<void> {
  const { gameSpecId, daysPerMove, preferredColor, locale } = setup;
  const response = await postThroughRestart('/api/rooms', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      gameSpecId,
      mode: 'correspondence',
      daysPerMove,
      preferredColor:
        preferredColor === 'random'
          ? 'random'
          : coerceColorPreferenceForCapabilities(
              preferredColor,
              landingGameSpecCapabilities(gameSpecId),
            ),
    }),
  });
  if (response.ok) {
    const data = (await response.json()) as { url?: string };
    if (!data.url) throw new Error('room creation did not return a URL');
    if (!status.isConnected) return;
    navigateFromSetup(data.url);
    return;
  }
  const failure = await readRoomCreationFailure(response);
  if (!status.isConnected) return;
  showCorrespondenceFailure(status, failure, locale, { gameSpecId, daysPerMove, preferredColor });
  button.textContent = t('setup.tryAgain', {}, locale);
  button.disabled = false;
  button.removeAttribute('aria-busy');
}

// The dialog's side as the seek's move-order seat: Red or White moves first in
// every eligible variant, so the picked color maps through the variant's own
// first/second colors.
function correspondenceSeat(
  gameSpecId: LandingGameSpecId,
  preferredColor: LandingColorPreference,
): SeekPreferredColor {
  if (preferredColor === 'random') return 'random';
  const capabilities = landingGameSpecCapabilities(gameSpecId);
  const color = coerceColorPreferenceForCapabilities(preferredColor, capabilities);
  if (color === capabilities.firstColor) return 'first';
  if (color === capabilities.secondColor) return 'second';
  return 'random';
}

type PlayDialogSetup = {
  gameSpecId: string;
  daysPerMove?: number;
  timePresetId?: LandingTimePresetId;
  rated?: boolean;
  preferredColor?: LandingColorPreference;
  mode?: 'friend' | 'lobby';
};

// The deep link that reopens the setup dialog with these picks, so signing in
// from the dialog lands back on the same setup (maybeOpenPlayDeepLink reads it).
function playSetupPath(setup: PlayDialogSetup, locale: Locale): string {
  const params = new URLSearchParams({
    play: setup.mode ?? 'friend',
    variant: setup.gameSpecId,
    tc: setup.daysPerMove !== undefined ? 'corr' : (setup.timePresetId ?? '3m2'),
  });
  if (setup.daysPerMove !== undefined) params.set('days', String(setup.daysPerMove));
  if (setup.rated !== undefined) params.set('rated', setup.rated ? '1' : '0');
  if (setup.preferredColor) params.set('side', setup.preferredColor);
  return localizedHref(`/?${params.toString()}`, locale);
}

function showCorrespondenceFailure(
  status: HTMLElement,
  failure: RoomCreationFailure,
  locale: Locale,
  setup: PlayDialogSetup,
): void {
  if (renderFirstMoveOwed(status, failure, locale)) return;
  status.replaceChildren();
  if (failure.error === 'not_signed_in' || failure.error === 'correspondence_requires_account') {
    const link = document.createElement('a');
    link.href = loginHrefWithReferrer(playSetupPath(setup, locale), locale, 'correspondence');
    link.textContent = t('correspondence.signIn', {}, locale);
    // Signed in over the page, the player presses the same button again.
    signInInPlaceOnClick(link, {
      source: 'correspondence',
      locale,
      onSignedIn: () => status.replaceChildren(),
    });
    status.append(t('setup.correspondenceNeedsAccount', {}, locale), ' ', link);
  } else if (failure.error === 'invalid_days_per_move') {
    status.textContent = t(
      'setup.invalidDaysPerMove',
      { list: DAYS_PER_MOVE_OPTIONS.join(' / ') },
      locale,
    );
  } else if (failure.error === 'seek_limit_reached') {
    status.textContent = t(
      'correspondence.seekLimitReached',
      { limit: failure.limit ?? 6 },
      locale,
    );
  } else if (failure.error === 'server_draining') {
    status.textContent = t('setup.serverRestartTimeout', {}, locale);
  } else {
    status.textContent = t('setup.correspondenceUnavailable', {}, locale);
  }
}

// Find opponent + a correspondence allowance: post an open seek to the board
// rather than create a private room. Color is server-assigned (random), matching
// the live pool's unified-pool rule; players who want a specific color use the
// "Post a game" form on /correspondence. Lands on the board so the player sees
// their seek and can join someone else's while they wait.
export async function postCorrespondenceSeekFromPlay(
  button: HTMLButtonElement,
  status: HTMLElement,
  daysPerMove: number,
  gameSpecId: string,
  rated: boolean,
  locale: Locale,
  onAccountRequired?: () => void,
  analytics?: { source: 'setup'; send_to: 'link' | 'player' },
): Promise<void> {
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.textContent = t('setup.posting', {}, locale);
  try {
    const response = await postThroughRestart('/api/correspondence/seeks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // The picked variant, not the server's dark-chess default: before 2026-10-02 this
      // body carried no gameSpecId, so a xiangqi seek from the lobby posted Fog Chess.
      body: JSON.stringify({
        gameSpecId,
        daysPerMove,
        preferredColor: 'random',
        ...(rated ? { rated: true } : {}),
      }),
    });
    if (response.ok) {
      if (response.status === 201) {
        const posted = (await response
          .clone()
          .json()
          .catch(() => null)) as { seek?: { gameSpecId?: string } } | null;
        trackCorrespondenceSeekPosted({
          gameSpecId: posted?.seek?.gameSpecId ?? gameSpecId,
          daysPerMove,
          kind: 'public',
          surface: 'lobby',
          ...analytics,
        });
      }
      if (!status.isConnected) return;
      navigateFromSetup('/correspondence');
      return;
    }
    const failure = await readRoomCreationFailure(response);
    if (!status.isConnected) return;
    if (
      onAccountRequired &&
      (failure.error === 'not_signed_in' || failure.error === 'correspondence_requires_account')
    ) {
      onAccountRequired();
      return;
    }
    showCorrespondenceFailure(status, failure, locale, {
      gameSpecId,
      daysPerMove,
      mode: 'lobby',
      rated,
    });
    button.textContent = t('setup.tryAgain', {}, locale);
    button.disabled = false;
    button.removeAttribute('aria-busy');
  } catch (err) {
    console.warn(err);
    if (status.isConnected) {
      status.textContent = t('setup.couldNotReachServer', {}, locale);
    }
    button.textContent = t('setup.tryAgain', {}, locale);
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

function buildEngineSetupSection(
  engines: PlayableEngine[],
  selectedEngineId: string | undefined,
  onSelect: (engineId: string, gameSpecId: LandingGameSpecId) => void,
  locale: Locale,
  showSingle = false,
): {
  hasMultipleChoices(): boolean;
  section: HTMLElement;
  sync(gameSpecId: LandingGameSpecId, selectedEngineId: string | undefined): void;
} {
  const section = document.createElement('div');
  section.className = 'landing-setup-section';
  section.append(setupSectionLabel(t('setup.engine', {}, locale)));
  const body = document.createElement('div');
  section.append(body);
  let choiceCount = 0;

  const sync = (gameSpecId: LandingGameSpecId, currentEngineId: string | undefined) => {
    body.replaceChildren();
    const tenantEngineOptions = webVariantTenantForSpecId(gameSpecId)?.landing?.engineOptions;
    const availableEngines = tenantEngineOptions
      ? [...tenantEngineOptions]
      : engines.length > 0
        ? engines
        : fallbackPlayableEngines();
    choiceCount = availableEngines.length;
    const remembered = currentEngineId
      ? pveEngineIdForRememberedPick(gameSpecId, currentEngineId)
      : undefined;
    const selected =
      remembered && availableEngines.some((engine) => engine.id === remembered)
        ? remembered
        : defaultEngineIdForGameSpec(gameSpecId, availableEngines);
    if (selected) onSelect(selected, gameSpecId);

    // A single bot is implicit in the opponent choice, so only variants with a
    // real bot roster need a dedicated selection row. The open layout names the
    // single bot instead, so every bot game shows the same rows.
    if (availableEngines.length <= 1) {
      const only = availableEngines[0];
      if (showSingle && only) {
        const name = document.createElement('span');
        name.className = 'landing-engine-single';
        // The family name, as the bot is known ("Misty", not "Misty 1.6");
        // the version lives on the bot's profile.
        name.textContent = localizedBotName(only.familyName ?? only.name, locale);
        body.append(name);
      }
      return;
    }

    const select = document.createElement('select');
    select.className = 'landing-engine-select';
    select.setAttribute('aria-label', t('setup.engine', {}, locale));
    for (const engine of botPickerOrder(availableEngines)) {
      const option = document.createElement('option');
      option.value = engine.id;
      option.textContent = engine.levelLabelKey
        ? `${engine.familyName} ${t(engine.levelLabelKey, {}, locale)}`
        : localizedBotName(engine.name, locale);
      select.append(option);
    }
    select.value = selected;
    select.addEventListener('change', () => onSelect(select.value, gameSpecId));
    body.append(select);
  };

  sync(DARK_CHESS_SPEC_ID, selectedEngineId);
  return { hasMultipleChoices: () => choiceCount > 1, section, sync };
}

// Strongest first in every game, as on /bots. Sorted here rather than in each
// roster: the runtime rosters arrive weakest first from the server, and a missing
// default falls back to a roster's first entry. Only numbered levels move; a named
// bot (Pikafish and KataGo above the levels, General Blunder below) keeps its place.
function botPickerOrder(engines: readonly PlayableEngine[]): readonly PlayableEngine[] {
  const levelOf = (engine: PlayableEngine) => Number(/ Level (\d+)$/.exec(engine.name)?.[1] ?? 0);
  const levels = engines.filter(levelOf).sort((a, b) => levelOf(b) - levelOf(a));
  return engines.map((engine) => (levelOf(engine) ? levels.shift()! : engine));
}

function defaultEngineIdForGameSpec(
  gameSpecId: LandingGameSpecId,
  availableEngines: readonly PlayableEngine[],
): string {
  const tenantDefault = webVariantTenantForSpecId(gameSpecId)?.landing?.defaultEngineId;
  if (tenantDefault) return tenantDefault;
  return availableEngines[0]?.id ?? '';
}

function buildRatedToggleSection(
  get: () => boolean,
  set: (v: boolean) => void,
  // The disabled Rated label (its reason in parentheses), or null when Rated is selectable.
  ratedUnavailableLabel: () => string | null = () => null,
  onChange: () => void = () => undefined,
  locale: Locale = currentLocale(),
): { section: HTMLElement; sync(): void } {
  const section = document.createElement('div');
  section.className = 'landing-setup-section';
  section.append(setupSectionLabel(t('setup.gameType', {}, locale)));

  const group = document.createElement('div');
  group.className = 'landing-start-options';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', t('setup.gameType', {}, locale));

  const ratedButton = startOptionButton(t('play.rated', {}, locale), true);
  const casualButton = startOptionButton(t('play.casual', {}, locale), false);

  const sync = () => {
    const unavailableLabel = ratedUnavailableLabel();
    const ratedDisabled = unavailableLabel !== null;
    const isRated = get();
    updateStartOptionButtonLabel(ratedButton, unavailableLabel ?? t('play.rated', {}, locale));
    ratedButton.disabled = ratedDisabled;
    ratedButton.classList.toggle('disabled', ratedDisabled);
    ratedButton.classList.toggle('selected', isRated && !ratedDisabled);
    ratedButton.setAttribute('aria-checked', isRated && !ratedDisabled ? 'true' : 'false');
    casualButton.classList.toggle('selected', !isRated || ratedDisabled);
    casualButton.setAttribute('aria-checked', !isRated || ratedDisabled ? 'true' : 'false');
  };
  ratedButton.addEventListener('click', () => {
    if (ratedUnavailableLabel() !== null) return;
    set(true);
    sync();
    onChange();
  });
  casualButton.addEventListener('click', () => {
    set(false);
    sync();
    onChange();
  });
  sync();
  group.append(ratedButton, casualButton);

  // The Rated segment's own badge already says why it is unavailable, so there
  // is no explanatory helper paragraph; the dialog stays compact.
  section.append(group);
  return { section, sync };
}

const COLOR_PREFERENCE_STORAGE_KEY = 'mistboard:setup:preferredColor';
const SETUP_PREFERENCE_STORAGE_PREFIX = 'mistboard:setup:';
const LAST_SETUP_MODE_STORAGE_KEY = 'mistboard:setup:lastMode';

function loadLastSetupMode(): LandingPlayMode | undefined {
  try {
    const mode = window.localStorage.getItem(LAST_SETUP_MODE_STORAGE_KEY);
    if (mode === 'pve' || mode === 'lobby' || mode === 'pvp') return mode;
  } catch {
    // Storage may be disabled; the homepage still opens Computer.
  }
  return undefined;
}

function rememberLastSetupMode(mode: LandingPlayMode): void {
  try {
    window.localStorage.setItem(LAST_SETUP_MODE_STORAGE_KEY, mode);
  } catch {
    // Storage is optional.
  }
}

// Legacy global key, read-only: nothing has written it since the per-mode
// preference landed. Returns undefined rather than a color when absent, so the
// caller can tell "no choice yet" from "chose random" and seed the mode default.
function loadStoredColorPreference(): LandingColorPreference | undefined {
  try {
    const raw = window.localStorage.getItem(COLOR_PREFERENCE_STORAGE_KEY);
    if (raw === 'white' || raw === 'red' || raw === 'black' || raw === 'random') return raw;
  } catch {
    // ignore — storage may be disabled (private mode, quota); fall through to default
  }
  return undefined;
}

// The side shown before the player picks one. Games against people open on
// Random, where the coin flip is the fairness mechanism. PvE seats the human as
// the variant's first mover: a game against a bot has no fairness argument for a
// coin flip, and on the flip variants the picker is move order rather than ink,
// so a bot that moves first would play before the player has done anything.
// Read from the variant's own capabilities, since each declares its first mover.
function defaultColorPreference(
  mode: LandingPlayMode,
  gameSpecId: LandingGameSpecId,
): LandingColorPreference {
  if (mode !== 'pve') return 'random';
  return landingGameSpecCapabilities(gameSpecId).firstColor;
}

function setupPreferenceStorageKey(mode: LandingPlayMode): string {
  return `${SETUP_PREFERENCE_STORAGE_PREFIX}${mode}`;
}

function loadSetupPreference(mode: LandingPlayMode): LandingSetupPreference {
  try {
    const raw = window.localStorage.getItem(setupPreferenceStorageKey(mode));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    return {
      engineId: typeof parsed.engineId === 'string' ? parsed.engineId : undefined,
      engineIdByGameSpec: normalizeStoredEngineMap(parsed.engineIdByGameSpec),
      gameSpecId: normalizeStoredGameSpecId(parsed.gameSpecId),
      preferredColor: normalizeStoredColorPreference(parsed.preferredColor),
      rated: typeof parsed.rated === 'boolean' ? parsed.rated : undefined,
      timePresetId: normalizeStoredTimePresetId(parsed.timePresetId),
      customTime: normalizeStoredCustomPace(parsed.customTime),
    };
  } catch {
    return {};
  }
}

function storeSetupPreference(
  mode: LandingPlayMode,
  setup: LandingRoomSetup,
  timePresetId: LandingTimePresetId,
  engineId: string | undefined,
  colorIsExplicit: boolean,
  customTime?: CustomPace,
  options: { keepStoredRated?: boolean } = {},
): void {
  // Merge into the existing per-variant engine map so persisting one variant's
  // pick never drops another variant's remembered engine.
  const previous = loadSetupPreference(mode);
  const engineIdByGameSpec = { ...(previous.engineIdByGameSpec ?? {}) };
  if (mode === 'pve' && engineId) engineIdByGameSpec[setup.gameSpecId] = engineId;
  const preference: LandingSetupPreference = {
    gameSpecId: setup.gameSpecId,
    // Left as it was when the rated value is a default rather than a pick.
    rated: options.keepStoredRated ? previous.rated : setup.rated,
    timePresetId,
  };
  if (customTime) preference.customTime = customTime;
  if (Object.keys(engineIdByGameSpec).length > 0) {
    preference.engineIdByGameSpec = engineIdByGameSpec;
  }
  // Only a real pick is remembered. Persisting the untouched default would make
  // it indistinguishable from a choice on the next open, which is how a default
  // taken in one variant ends up seating the player in another (see the
  // colorIsExplicit comment in openLandingSetupDialog).
  if (mode !== 'lobby' && colorIsExplicit) preference.preferredColor = setup.preferredColor;
  if (mode === 'pve' && engineId) preference.engineId = engineId;
  try {
    window.localStorage.setItem(setupPreferenceStorageKey(mode), JSON.stringify(preference));
  } catch {
    // ignore
  }
}

function normalizeStoredGameSpecId(value: unknown): LandingGameSpecId | undefined {
  if (value === DARK_CHESS_SPEC_ID) return DARK_CHESS_SPEC_ID;
  if (typeof value === 'string') {
    const tenant = webVariantTenantForSpecId(value);
    if (tenant?.landing?.offerInMenu()) return tenant.gameSpecId as LandingGameSpecId;
  }
  return undefined;
}

function normalizeStoredEngineMap(
  value: unknown,
): Partial<Record<LandingGameSpecId, string>> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const out: Record<string, string> = {};
  for (const [spec, id] of Object.entries(value as Record<string, unknown>)) {
    if (typeof id === 'string') out[spec] = id;
  }
  // Stale entries (engine ids no longer valid for a variant) are harmless: the
  // engine section re-validates against the variant's current option list and
  // falls back to that variant's default.
  return Object.keys(out).length > 0
    ? (out as Partial<Record<LandingGameSpecId, string>>)
    : undefined;
}

function normalizeStoredColorPreference(value: unknown): LandingColorPreference | undefined {
  if (value === 'white' || value === 'red' || value === 'black' || value === 'random') return value;
  return undefined;
}

function coerceColorPreferenceForCapabilities(
  preferredColor: LandingColorPreference,
  capabilities: LandingGameSpecCapabilities,
): LandingColorPreference {
  if (preferredColor === 'random') return preferredColor;
  if (preferredColor === capabilities.firstColor || preferredColor === capabilities.secondColor) {
    return preferredColor;
  }
  if (preferredColor === 'white') return capabilities.firstColor;
  if (preferredColor === 'black') return capabilities.secondColor;
  return capabilities.firstColor === 'red' ? capabilities.firstColor : capabilities.secondColor;
}

function normalizeStoredTimePresetId(value: unknown): LandingTimePresetId | undefined {
  return LANDING_TIME_PRESETS.some((preset) => preset.id === value)
    ? (value as LandingTimePresetId)
    : undefined;
}

function buildColorPreferenceSection(
  get: () => LandingColorPreference,
  set: (value: LandingColorPreference) => void,
  getGameSpecId: () => LandingGameSpecId = () => DARK_CHESS_SPEC_ID,
  onSync?: (sync: () => void) => void,
  locale: Locale = currentLocale(),
): HTMLElement {
  const section = document.createElement('div');
  section.className = 'landing-setup-section';
  const sectionLabel = setupSectionLabel(t('setup.color', {}, locale));
  section.append(sectionLabel);

  const group = document.createElement('div');
  group.className = 'landing-start-options three';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', t('setup.color', {}, locale));

  const initial = get();
  const firstButton = colorOptionButton('white', t('setup.white', {}, locale), initial === 'white');
  const randomButton = colorOptionButton(
    'random',
    t('setup.random', {}, locale),
    initial === 'random',
  );
  const blackButton = colorOptionButton('black', t('setup.black', {}, locale), initial === 'black');

  const sync = () => {
    const gameSpecId = getGameSpecId();
    const capabilities = landingGameSpecCapabilities(gameSpecId);
    const firstValue: LandingColorPreference = capabilities.firstColor;
    const secondValue: LandingColorPreference = capabilities.secondColor;
    const current = get();
    const pickerLabel = localizeSetupLabel(capabilities.pickerLabel ?? 'Color', locale);
    sectionLabel.textContent = pickerLabel;
    group.setAttribute('aria-label', pickerLabel);
    updateColorOptionButton(
      firstButton,
      firstValue,
      localizeSetupLabel(capabilities.firstLabel, locale),
      gameSpecId,
    );
    updateColorOptionButton(randomButton, 'random', t('setup.random', {}, locale), gameSpecId);
    updateColorOptionButton(
      blackButton,
      secondValue,
      localizeSetupLabel(capabilities.secondLabel, locale),
      gameSpecId,
    );
    for (const [button, value] of [
      [firstButton, firstValue],
      [randomButton, 'random'],
      [blackButton, secondValue],
    ] as const) {
      const selected = current === value;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-checked', selected ? 'true' : 'false');
    }
  };

  firstButton.addEventListener('click', () => {
    set(landingGameSpecCapabilities(getGameSpecId()).firstColor);
    sync();
  });
  randomButton.addEventListener('click', () => {
    set('random');
    sync();
  });
  blackButton.addEventListener('click', () => {
    set(landingGameSpecCapabilities(getGameSpecId()).secondColor);
    sync();
  });

  onSync?.(sync);
  group.append(firstButton, randomButton, blackButton);
  section.append(group);
  return section;
}

function setupSectionLabel(text: string): HTMLSpanElement {
  const label = document.createElement('span');
  label.className = 'landing-setup-label';
  label.textContent = text;
  return label;
}

function buildSetupAccordionPanel(
  id: string,
  label: string,
  content: HTMLElement,
  valueText: () => string,
  options: SetupSectionOptions = {},
): SetupSection {
  const leadingLabel = content.firstElementChild;
  if (leadingLabel?.classList.contains('landing-setup-label')) leadingLabel.remove();

  const wrapper = document.createElement('section');
  wrapper.className = 'landing-setup-accordion-section';
  wrapper.dataset.setupSection = id;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'landing-setup-summary';
  button.setAttribute('aria-controls', `landing-setup-panel-${id}`);
  button.setAttribute('aria-expanded', 'false');

  const title = document.createElement('span');
  title.className = 'landing-setup-summary-title';
  title.textContent = label;
  if (options.hint) {
    const hint = document.createElement('span');
    hint.className = 'landing-setup-row-hint';
    hint.textContent = options.hint;
    title.append(hint);
  }

  const value = document.createElement('span');
  value.className = 'landing-setup-summary-value';

  const chevron = document.createElement('span');
  chevron.className = 'landing-setup-summary-chevron';
  chevron.setAttribute('aria-hidden', 'true');
  chevron.textContent = '⌄';

  button.append(title, value, chevron);

  const panel = document.createElement('div');
  panel.id = `landing-setup-panel-${id}`;
  panel.className = 'landing-setup-accordion-panel';
  panel.hidden = true;
  panel.append(content);

  wrapper.append(button, panel);
  return { button, content, id, panel, value, valueText, wrapper };
}

function selectedRoomSetup(
  gameSpecId: LandingGameSpecId,
  rated: boolean,
  presetId: LandingTimePresetId,
  preferredColor: LandingColorPreference,
): LandingRoomSetup {
  const preset =
    LANDING_TIME_PRESETS.find((candidate) => candidate.id === presetId) ?? LANDING_TIME_PRESETS[1];
  return {
    gameSpecId,
    rated,
    timeControl: {
      initialMs: preset.initialMs,
      incrementMs: preset.incrementMs,
    },
    preferredColor,
  };
}

async function createRoomFromPlay(
  button: HTMLButtonElement,
  mode: 'pvp' | 'pve',
  engineId?: string,
  setup: LandingRoomSetup = {
    gameSpecId: DARK_CHESS_SPEC_ID,
    rated: true,
    timeControl: { initialMs: 30_000, incrementMs: 2_000 },
    preferredColor: 'random',
  },
  status?: HTMLElement,
  locale: Locale = currentLocale(),
): Promise<void> {
  const label = button.querySelector<HTMLElement>('.landing-play-action-label');
  const originalText = label?.textContent ?? button.textContent ?? '';
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  if (status) {
    status.hidden = false;
    status.textContent = '';
  }
  // The button is disabled at once (no double start); its label and the status
  // line change only if the start is still pending after SLOW_START_NOTICE_MS.
  let slowNotice: number | undefined = window.setTimeout(() => {
    slowNotice = undefined;
    setButtonLabel(button, t('setup.creating', {}, locale));
    if (status?.isConnected && mode === 'pve') {
      status.textContent = t('setup.checkingEngineSeats', {}, locale);
    }
  }, SLOW_START_NOTICE_MS);
  const cancelSlowNotice = () => {
    if (slowNotice === undefined) return;
    window.clearTimeout(slowNotice);
    slowNotice = undefined;
  };
  try {
    // Any game this page starts ends the seeks it has open (lobby-seek-registry).
    const withdrawing = withdrawLobbySeeks();
    if (withdrawing) await withdrawing;
    const requestBody = roomCreationRequestBody(
      mode,
      setup,
      mode === 'pve' ? await resolvePendingEngineId(engineId, setup.gameSpecId) : engineId,
    );
    while (true) {
      const response = await postThroughRestart(
        '/api/rooms',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(requestBody),
        },
        {
          onRestarting: () => {
            cancelSlowNotice();
            if (status?.isConnected) status.textContent = t('setup.serverRestarting', {}, locale);
            setButtonLabel(button, t('setup.waitingForRestart', {}, locale));
          },
          isActive: () => !status || status.isConnected,
        },
      );
      if (status && !status.isConnected) return;
      if (response.ok) {
        cancelSlowNotice();
        const data = (await response.json()) as { url?: string };
        if (!data.url) throw new Error('room creation did not return a URL');
        rememberBotRoomRequest(requestBody);
        if (status && !status.isConnected) return;
        if (mode === 'pvp') {
          track('friend_room_created', {
            gameSpecId: setup.gameSpecId,
            entry_source: keepGameStartSourceForRoom(data.url),
          });
        }
        navigateFromSetup(data.url);
        return;
      }
      // One bot game at a time (#1459): the ask links the game in progress, and
      // the setup stays as it was for after.
      if (mode === 'pve' && (await showBotGameInProgressIfRefused(response))) {
        cancelSlowNotice();
        // A working limit, not a failure: kept out of room_create_failed.
        track('bot_game_in_progress_shown', { mode, gameSpecId: setup.gameSpecId });
        if (status?.isConnected) status.textContent = '';
        setButtonLabel(button, originalText);
        button.disabled = false;
        button.removeAttribute('aria-busy');
        return;
      }
      const failure = await readRoomCreationFailure(response);
      if (mode === 'pve' && failure.error === 'engine_busy' && status?.isConnected) {
        cancelSlowNotice();
        status.textContent = t('setup.engineSeatsActive', {}, locale);
        setButtonLabel(button, t('setup.waitingForSeat', {}, locale));
        await sleep(ENGINE_SEAT_RETRY_MS);
        if (status.isConnected) continue;
        return;
      }
      throw roomCreationError(response.status, failure);
    }
  } catch (err) {
    cancelSlowNotice();
    console.warn(err);
    track('room_create_failed', {
      mode,
      gameSpecId: setup.gameSpecId,
      reason: err instanceof Error ? err.name : 'unknown',
    });
    if (status?.isConnected) {
      status.textContent = roomCreationStatusText(err, mode);
    }
    setButtonLabel(button, t('setup.tryAgain', {}, locale));
    button.disabled = false;
    button.removeAttribute('aria-busy');
    window.setTimeout(() => {
      if (button.disabled) return;
      setButtonLabel(button, originalText);
    }, 1800);
  } finally {
    cancelSlowNotice();
  }
}

// The Play dialog opened in place (a rules page or article link) can still hold
// the placeholder bot at Start, which the server refuses as invalid_engine. Wait
// for the roster and send the bot the homepage would have picked: the first of
// the main roster, for a variant with no roster of its own.
async function resolvePendingEngineId(
  engineId: string | undefined,
  gameSpecId: GameSpecId,
): Promise<string | undefined> {
  if (engineId !== PENDING_ENGINE_ID) return engineId;
  if (webVariantTenantForSpecId(gameSpecId)?.landing?.engineOptions !== undefined) return engineId;
  if (loadedPlayableEngines().length === 0) await loadRuntimeEngineRosters();
  return loadedPlayableEngines()[0]?.id ?? engineId;
}

export function roomCreationRequestBody(
  mode: 'pvp' | 'pve',
  setup: LandingRoomSetup,
  engineId?: string,
): Record<string, unknown> {
  const gameSpecId = roomCreationGameSpecId(setup);
  // One rule for every variant: a friend room is rated exactly where Find
  // opponent is (the variant's supportsRated capability, which the server's
  // lobby.supportsRated mirrors); a bot game never is.
  const rated = mode === 'pvp' && setup.rated && landingVariantSupportsRated(setup.gameSpecId);
  if (setup.gameSpecId === JUNGLE_SPEC_ID) {
    // Jungle is perfect-info red/black Dou Shou Qi; PvP + in-process PvE bot.
    // PvE sends the picked Misty Jungle engine id.
    return {
      mode,
      gameSpecId,
      timeControl: setup.timeControl,
      rated,
      preferredColor:
        setup.preferredColor === 'white'
          ? 'red'
          : setup.preferredColor === 'red' || setup.preferredColor === 'black'
            ? setup.preferredColor
            : 'random',
      ...(mode === 'pve' && engineId ? { engineId } : {}),
    };
  }
  if (
    setup.gameSpecId === JUNGLE_FLIP_SPEC_ID ||
    setup.gameSpecId === THREE_KINGDOMS_BANQI_SPEC_ID ||
    setup.gameSpecId === FFQ_BANQI_SPEC_ID
  ) {
    // Flip Jungle is symmetric hidden-identity 4×4 flip animal chess; move-order
    // seats (ink binds on the first flip). PvP + in-process-spawned
    // PvE bot (MistyJungleFlip); PvE sends the picked engine id.
    return {
      mode,
      gameSpecId,
      timeControl: setup.timeControl,
      rated,
      preferredColor:
        setup.preferredColor === 'white'
          ? 'red'
          : setup.preferredColor === 'red' || setup.preferredColor === 'black'
            ? setup.preferredColor
            : 'random',
      ...(mode === 'pve' && engineId ? { engineId } : {}),
    };
  }
  if (setup.gameSpecId === JIEQI_SPEC_ID) {
    // Jieqi PvE sends the picked engine id (unlike Dark Xiangqi, which defaults it
    // server-side); colors are xiangqi red/black.
    return {
      mode,
      gameSpecId,
      timeControl: setup.timeControl,
      rated,
      preferredColor:
        setup.preferredColor === 'white'
          ? 'red'
          : setup.preferredColor === 'red' || setup.preferredColor === 'black'
            ? setup.preferredColor
            : 'random',
      ...(mode === 'pve' && engineId ? { engineId } : {}),
    };
  }
  if (setup.gameSpecId === BANQI_SPEC_ID) {
    // Banqi PvE sends the picked MistyBanqi id; seats are red/black move-order
    // (ink binds on the first flip).
    return {
      mode,
      gameSpecId,
      timeControl: setup.timeControl,
      rated,
      preferredColor:
        setup.preferredColor === 'white'
          ? 'red'
          : setup.preferredColor === 'red' || setup.preferredColor === 'black'
            ? setup.preferredColor
            : 'random',
      ...(mode === 'pve' && engineId ? { engineId } : {}),
    };
  }
  if (setup.gameSpecId === FORTRESS_XIANGQI_SPEC_ID) {
    // Fortress Xiangqi is open-info red/black 7x8 xiangqi with reserves + the
    // Treasure. PvE sends the picked Fairy-Stockfish engine id.
    return {
      mode,
      gameSpecId,
      timeControl: setup.timeControl,
      rated,
      preferredColor:
        setup.preferredColor === 'white'
          ? 'red'
          : setup.preferredColor === 'red' || setup.preferredColor === 'black'
            ? setup.preferredColor
            : 'random',
      ...(mode === 'pve' && engineId ? { engineId } : {}),
    };
  }
  if (setup.gameSpecId === DUCK_XIANGQI_SPEC_ID) {
    // Duck Xiangqi is open-info red/black 9x10 xiangqi plus the shared duck.
    // PvE sends the picked Fairy-Stockfish engine id.
    return {
      mode,
      gameSpecId,
      timeControl: setup.timeControl,
      rated,
      preferredColor:
        setup.preferredColor === 'white'
          ? 'red'
          : setup.preferredColor === 'red' || setup.preferredColor === 'black'
            ? setup.preferredColor
            : 'random',
      ...(mode === 'pve' && engineId ? { engineId } : {}),
    };
  }
  if (setup.gameSpecId === CRAZYHOUSE_XIANGQI_SPEC_ID) {
    // Crazyhouse Xiangqi: red/black 9x10 xiangqi with hands. PvE sends the
    // picked Fairy-Stockfish engine id.
    return {
      mode,
      gameSpecId,
      timeControl: setup.timeControl,
      rated,
      preferredColor:
        setup.preferredColor === 'white'
          ? 'red'
          : setup.preferredColor === 'red' || setup.preferredColor === 'black'
            ? setup.preferredColor
            : 'random',
      ...(mode === 'pve' && engineId ? { engineId } : {}),
    };
  }
  if (setup.gameSpecId === ATOMIC_XIANGQI_SPEC_ID) {
    // Atomic Xiangqi: red/black 9x10 xiangqi. PvE sends the picked
    // Fairy-Stockfish engine id.
    return {
      mode,
      gameSpecId,
      timeControl: setup.timeControl,
      rated,
      preferredColor:
        setup.preferredColor === 'white'
          ? 'red'
          : setup.preferredColor === 'red' || setup.preferredColor === 'black'
            ? setup.preferredColor
            : 'random',
      ...(mode === 'pve' && engineId ? { engineId } : {}),
    };
  }
  if (setup.gameSpecId === XIANGQI_MAHJONG_SPEC_ID) {
    // The seats are east and west; the picker offers Move order (#1054). First
    // (red) seats the creator east and Second (black) west, and a named seat
    // deals east first; Random lets the server draw the first dealer.
    return {
      mode,
      gameSpecId,
      timeControl: setup.timeControl,
      rated,
      preferredColor:
        setup.preferredColor === 'red' || setup.preferredColor === 'white'
          ? 'east'
          : setup.preferredColor === 'black'
            ? 'west'
            : 'random',
      ...(mode === 'pve' && engineId ? { engineId } : {}),
    };
  }
  if (setup.gameSpecId === CHINESE_CHECKERS_SPEC_ID) {
    // The seats are red and blue; the picker's second slot (black) is Blue.
    return {
      mode,
      gameSpecId,
      timeControl: setup.timeControl,
      rated,
      preferredColor:
        setup.preferredColor === 'red' || setup.preferredColor === 'white'
          ? 'red'
          : setup.preferredColor === 'black'
            ? 'blue'
            : 'random',
      ...(mode === 'pve' && engineId ? { engineId } : {}),
    };
  }
  if (setup.gameSpecId === DARK_XIANGQI_SPEC_ID) {
    return {
      // Xiangqi fog engines are defaulted server-side, so no engine id is sent.
      mode,
      gameSpecId,
      timeControl: setup.timeControl,
      rated,
      preferredColor:
        setup.preferredColor === 'white'
          ? 'red'
          : setup.preferredColor === 'red' || setup.preferredColor === 'black'
            ? setup.preferredColor
            : 'random',
    };
  }
  return {
    mode,
    gameSpecId,
    timeControl: setup.timeControl,
    rated,
    preferredColor: setup.preferredColor,
    ...(mode === 'pve' && engineId ? { engineId } : {}),
  };
}

export function roomCreationGameSpecId(
  setup: LandingRoomSetup,
):
  | typeof GOMOKU_SPEC_ID
  | typeof GO_SPEC_ID
  | typeof DARK_CHESS_SPEC_ID
  | typeof DARK_XIANGQI_SPEC_ID
  | typeof JIEQI_SPEC_ID
  | typeof BANQI_SPEC_ID
  | typeof JUNGLE_SPEC_ID
  | typeof JUNGLE_FLIP_SPEC_ID
  | typeof FORTRESS_XIANGQI_SPEC_ID
  | typeof MAHJONG_SPEC_ID
  | typeof XIANGQI_MAHJONG_SPEC_ID
  | typeof FFQ_BANQI_SPEC_ID
  | typeof THREE_KINGDOMS_BANQI_SPEC_ID
  | typeof DUCK_XIANGQI_SPEC_ID
  | typeof ATOMIC_XIANGQI_SPEC_ID
  | typeof CRAZYHOUSE_XIANGQI_SPEC_ID
  | typeof CHINESE_CHECKERS_SPEC_ID
  | typeof XIANGQI_SPEC_ID {
  if (setup.gameSpecId === GOMOKU_SPEC_ID) return GOMOKU_SPEC_ID;
  if (setup.gameSpecId === GO_SPEC_ID) return GO_SPEC_ID;
  // Chinese Checkers (#1232); the server refuses it while its kill switch is off.
  if (setup.gameSpecId === CHINESE_CHECKERS_SPEC_ID) return CHINESE_CHECKERS_SPEC_ID;
  if (setup.gameSpecId === MAHJONG_SPEC_ID) return MAHJONG_SPEC_ID;
  if (setup.gameSpecId === XIANGQI_MAHJONG_SPEC_ID) return XIANGQI_MAHJONG_SPEC_ID;
  if (setup.gameSpecId === XIANGQI_SPEC_ID) return XIANGQI_SPEC_ID;
  if (setup.gameSpecId === FORTRESS_XIANGQI_SPEC_ID) return FORTRESS_XIANGQI_SPEC_ID;
  if (setup.gameSpecId === DUCK_XIANGQI_SPEC_ID) return DUCK_XIANGQI_SPEC_ID;
  if (setup.gameSpecId === ATOMIC_XIANGQI_SPEC_ID) return ATOMIC_XIANGQI_SPEC_ID;
  if (setup.gameSpecId === CRAZYHOUSE_XIANGQI_SPEC_ID) return CRAZYHOUSE_XIANGQI_SPEC_ID;
  if (setup.gameSpecId === JUNGLE_SPEC_ID) return JUNGLE_SPEC_ID;
  if (setup.gameSpecId === JUNGLE_FLIP_SPEC_ID) return JUNGLE_FLIP_SPEC_ID;
  // Admin playtest on prod (#684), everyone in a local flag build (#628).
  if (setup.gameSpecId === THREE_KINGDOMS_BANQI_SPEC_ID) return THREE_KINGDOMS_BANQI_SPEC_ID;
  if (setup.gameSpecId === FFQ_BANQI_SPEC_ID) return FFQ_BANQI_SPEC_ID;
  if (setup.gameSpecId === JIEQI_SPEC_ID) return JIEQI_SPEC_ID;
  if (setup.gameSpecId === BANQI_SPEC_ID) return BANQI_SPEC_ID;
  if (setup.gameSpecId === DARK_XIANGQI_SPEC_ID) return DARK_XIANGQI_SPEC_ID;
  if (setup.gameSpecId === DARK_CHESS_SPEC_ID) return DARK_CHESS_SPEC_ID;
  // Fail closed: an unlisted variant used to fall through to dark chess, which
  // asked the server for a fog chess room with the variant's own bot (Mahjong,
  // then Xiangqi Mahjong). The never check makes a new union member a type error.
  const unlisted: never = setup.gameSpecId;
  throw new Error(`room creation has no game spec mapping for ${String(unlisted)}`);
}

async function readRoomCreationFailure(response: Response): Promise<RoomCreationFailure> {
  try {
    return (await response.json()) as RoomCreationFailure;
  } catch {
    return {};
  }
}

function roomCreationError(status: number, failure: RoomCreationFailure): Error {
  const err = new Error(`room creation failed: ${status}`);
  err.name = failure.error ?? 'room_creation_failed';
  return err;
}

function roomCreationStatusText(err: unknown, mode: 'pvp' | 'pve'): string {
  if (err instanceof Error && err.name === 'invalid_time_control') {
    return t('home.setupErrorTimeControl');
  }
  if (err instanceof Error && err.name === 'persistence_disabled') {
    return t('home.setupErrorStorage');
  }
  if (mode === 'pve' && err instanceof Error && err.name === 'engine_unavailable') {
    return t('home.setupErrorEngineUnavailable');
  }
  if (mode === 'pve') return t('home.setupErrorEngineGame');
  return t('home.setupErrorRoom');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function joinLobbyFromPlay(
  button: HTMLButtonElement,
  setup: LandingRoomSetup,
  status: HTMLElement,
  locale: Locale = currentLocale(),
  engineId?: string,
  opts?: {
    /** Fail fast instead of queueing: when the join POST does not match
     *  instantly (the offer was taken in the refresh window), delete the
     *  freshly-created ticket and hand control back to the caller. */
    onNoInstantMatch?: () => void;
    onMatched?: () => void;
    /** The join failed; `message` is the localized error also written to
     *  `status`, for a caller whose status line is not on the page. */
    onError?: (message: string) => void;
    /** The label the control goes back to after an error. Give it when the
     *  caller has already changed the label (a "Joining" swap) before this
     *  call; otherwise the control's own label is read here. */
    idleLabel?: string;
    /** Labels the game this wait ends in (game_started.entry_source). */
    startSource?: GameStartSource;
    /** The bot the 15 s "nobody came" offer starts when no engine id is given:
     *  the homepage panel names a public bot, not an engine. */
    botFallback?: BotPlayRequest;
    /** Nobody has come after 15 s. The caller shows its own offers in place of
     *  the bot offer here, and the search goes on under them. `setTaking` says
     *  whether the offer last pressed leads to a bot game, so a seek that game
     *  ends is counted as one a bot took. */
    onNobodyYet?: (wait: { setTaking(kind: 'bot' | null): void }) => void;
    /** This seek was withdrawn from outside (the page started another game),
     *  so the caller can put its waiting UI away. */
    onWithdrawn?: () => void;
    /** A bot takes the seat after 15 s, in the games that have one
     *  (bot-stand-in.ts). Without `draw` a box takes the status line's place;
     *  `onCancel` gives that box a Cancel button. */
    standIn?: {
      draw?: (state: StandInState, controls: StandInControls, bot: StandInBot) => void;
      onCancel?: () => void;
    };
  },
): () => Promise<void> {
  setup = { ...setup, rated: setup.rated && landingVariantSupportsRated(setup.gameSpecId) };
  const controller = new AbortController();
  // The control's own label, never the whole row's text: a lobby row is one
  // button whose label is a single cell (#1415).
  const originalText = opts?.idleLabel ?? buttonLabel(button);
  const queueJoinedAt = Date.now();
  const bucketProps = {
    variant: 'standard',
    ...gameSpecAnalyticsPropsForId(setup.gameSpecId),
    initialMs: setup.timeControl.initialMs,
    incrementMs: setup.timeControl.incrementMs,
    time_class: classifyTimeControl(setup.timeControl.initialMs, setup.timeControl.incrementMs),
    rated: setup.rated,
  };
  let active = true;
  let ticketId: string | null = null;
  let pollTimer: number | null = null;
  let offerTimer: number | null = null;
  let offerEl: HTMLElement | null = null;
  let standIn: StandIn | null = null;
  let standInBox: ReturnType<typeof createStandInBox> | null = null;
  // Bumped when the polling stops for a withdraw, so an answer still on its
  // way is not read as this search failing.
  let pollRun = 0;
  let seekLapsed = false;

  const endStandIn = () => {
    standIn?.stop();
    standInBox?.remove();
  };

  const clearOfferTimer = () => {
    if (offerTimer !== null) {
      window.clearTimeout(offerTimer);
      offerTimer = null;
    }
  };

  const removeOffer = () => {
    offerEl?.remove();
    offerEl = null;
    status.hidden = false;
  };

  // keepalive: the DELETE usually races a navigation (a bot game, a closed
  // tab), and an ordinary fetch is dropped when the page goes away.
  // `how` tells lobby_seek_ended why the seek ended; none is a plain cancel.
  const deleteTicket = (id: string, how?: 'left' | 'bot_accepted' | 'offer_taken'): Promise<void> =>
    fetch(`/api/lobby/${encodeURIComponent(id)}${how ? `?how=${how}` : ''}`, {
      method: 'DELETE',
      keepalive: true,
    }).then(
      () => undefined,
      () => undefined,
    );

  // Leaving the page while waiting (a link, the back button, closing the tab)
  // withdraws the seek; sendBeacon cannot DELETE, a keepalive fetch can.
  const onPageHide = () => {
    if (active && ticketId) void deleteTicket(ticketId, 'left');
  };
  let unregister: (() => void) | null = null;
  const release = () => {
    unregister?.();
    unregister = null;
    window.removeEventListener('pagehide', onPageHide);
  };

  let starting: Promise<void> = Promise.resolve();
  let cancelled: Promise<void> | null = null;
  const cancel = (how?: 'bot_accepted' | 'offer_taken'): Promise<void> => {
    if (cancelled) return cancelled;
    active = false;
    release();
    endStandIn();
    controller.abort();
    if (pollTimer !== null) window.clearTimeout(pollTimer);
    clearOfferTimer();
    // Withdrawn while the POST was in flight: start() deletes the ticket the
    // server made anyway once the response lands, so wait for that.
    cancelled = ticketId ? deleteTicket(ticketId, how) : starting;
    return cancelled;
  };

  // The seek's pace is a HUMAN pace; the bot the offer starts may not be able to
  // honor it (isAllowedEngineTimeControl). Re-pace the room to the bot default
  // here rather than let the offer become the back door that reintroduces the
  // flag — the seek itself keeps waiting at whatever pace the player picked.
  const offeredBot = opts?.botFallback;
  const offeredEngineId =
    engineId ??
    offeredBot?.engineId ??
    (offeredBot?.botId
      ? pveEngineIdForRememberedPick(setup.gameSpecId, offeredBot.botId)
      : undefined);
  const engineTimeControl = isAllowedEngineTimeControl(
    setup.gameSpecId,
    setup.timeControl,
    offeredEngineId,
  )
    ? undefined
    : defaultEngineTimeControl(setup.gameSpecId);
  const engineSetup: LandingRoomSetup = engineTimeControl
    ? {
        ...setup,
        timeControl: {
          initialMs: engineTimeControl.initialMs,
          incrementMs: engineTimeControl.incrementMs,
        },
      }
    : setup;
  const engineRepaced = engineSetup !== setup;

  // A custom clock (#1398) is the seeker's own pick, so the offer never swaps it
  // for the bot default: where the bot cannot play it (the Fog bots take 5+5
  // and 10+5 only, #1431), no bot is offered at all.
  const customBelowEngineFloor =
    engineRepaced && isCustomLivePace(setup.timeControl.initialMs, setup.timeControl.incrementMs);
  const botFallback = opts?.botFallback;
  const hasFallback = !customBelowEngineFloor && Boolean(engineId || botFallback);

  /** Withdraws the seek for a bot game, unless a person got here first. The
   *  polling stops for the answer and goes on unless the seek is gone. */
  const withdrawForBot = async (
    how: 'bot_accepted' | 'bot_filled',
  ): Promise<'withdrawn' | 'done' | 'not-yet' | 'withdraw-failed'> => {
    const id = ticketId;
    if (!active) return 'done';
    if (!id) return 'not-yet';
    if (pollTimer !== null) window.clearTimeout(pollTimer);
    pollRun += 1;
    let answer: LobbyTicketResponse | null = null;
    const withdrawing = new AbortController();
    const timeout = window.setTimeout(() => withdrawing.abort(), LOBBY_WITHDRAW_TIMEOUT_MS);
    try {
      const response = await fetch(`/api/lobby/${encodeURIComponent(id)}?how=${how}`, {
        method: 'DELETE',
        keepalive: true,
        signal: withdrawing.signal,
      });
      // 404: the seek is already off the server, so nobody can take it.
      if (response.ok || response.status === 404) {
        answer = (await response.json().catch(() => ({}))) as LobbyTicketResponse;
      }
    } catch {
      // No answer: a person may have matched, so the search goes on.
    } finally {
      window.clearTimeout(timeout);
    }
    if (!active) return 'done';
    if (answer && redirectIfMatched(answer)) return 'done';
    if (answer && answer.status !== 'matching') {
      ticketId = null;
      return 'withdrawn';
    }
    schedulePoll(1_000);
    return answer ? 'not-yet' : 'withdraw-failed';
  };

  /** The stand-in bot's game, in place of the search. */
  const takeStandIn = async (
    bot: StandInBot,
    how: 'bot_accepted' | 'bot_filled',
  ): Promise<StandInResult> => {
    const waitMs = Date.now() - queueJoinedAt;
    const props = { ...bucketProps, engineId: bot.engineId };
    if (how === 'bot_accepted') track('lobby_engine_offer_accepted', { ...props, waitMs });
    const withdrawn = await withdrawForBot(how);
    if (withdrawn !== 'withdrawn') return { kind: withdrawn };
    release();
    try {
      const creating = createBotGame(
        {
          engineId: bot.engineId,
          gameSpecId: bot.gameSpecId,
          timeControl: bot.timeControl,
          preferredColor: 'random',
        },
        { quiet: true },
      );
      // Registered after createBotGame has withdrawn the page's other seeks, so
      // another game started while the room is being made still stops this one.
      register();
      const url = await creating;
      if (!active) return { kind: 'done' };
      release();
      if (how === 'bot_filled') track('lobby_bot_filled', { ...props, waitMs });
      rememberGameStartSource(how === 'bot_filled' ? 'bot-fill' : 'engine-offer');
      // Back from the game, the browser can show this page as it was left.
      window.addEventListener('pageshow', (event) => {
        if (!event.persisted || !active) return;
        void cancel();
        button.disabled = false;
        button.removeAttribute('aria-busy');
        setButtonLabel(button, originalText);
        opts?.onWithdrawn?.();
      });
      closeActiveLandingDialog('started');
      noteInAppRoomEntry(url);
      roomNavigator(url);
      return { kind: 'done' };
    } catch (err) {
      if (!active) return { kind: 'done' };
      const game = inProgressBotGame(err);
      track('lobby_bot_stand_in_failed', { ...props, waitMs, reason: game ? 'busy' : 'error' });
      // The player asked for an opponent: the search goes back up.
      rejoin();
      return game ? { kind: 'busy', url: game.url } : { kind: 'bot-failed' };
    }
  };

  const startBotFromOffer = (playButton: HTMLButtonElement) => {
    const withdrawn = cancel('bot_accepted');
    rememberGameStartSource('engine-offer');
    if (engineId) {
      void withdrawn.then(() =>
        createRoomFromPlay(playButton, 'pve', engineId, engineSetup, status, locale),
      );
      return;
    }
    if (!botFallback) return;
    playButton.disabled = true;
    withdrawn
      .then(() => createBotGame({ ...botFallback, timeControl: engineSetup.timeControl }))
      .then(
        (url) => {
          closeActiveLandingDialog('started');
          noteInAppRoomEntry(url);
          window.location.href = url;
        },
        (err: unknown) => {
          playButton.disabled = false;
          if (isBotGameInProgressError(err)) return;
          status.textContent = t('lobby.botStartFailed', {}, locale);
        },
      );
  };

  const acceptEngineOffer = (playButton: HTMLButtonElement) => {
    if (!hasFallback) return;
    track('lobby_engine_offer_accepted', { ...bucketProps, waitMs: Date.now() - queueJoinedAt });
    playButton.disabled = true;
    void withdrawForBot('bot_accepted').then((withdrawn) => {
      if (withdrawn === 'done') return;
      playButton.disabled = false;
      if (withdrawn === 'withdrawn') startBotFromOffer(playButton);
    });
  };

  const dismissEngineOffer = () => {
    track('lobby_engine_offer_dismissed', { ...bucketProps, waitMs: Date.now() - queueJoinedAt });
    removeOffer();
    scheduleEngineOffer();
  };

  const showEngineOffer = () => {
    if (!hasFallback || offerEl !== null || !status.isConnected) return;
    status.hidden = true;
    track('lobby_engine_offer_shown', { ...bucketProps, waitMs: Date.now() - queueJoinedAt });

    const block = document.createElement('div');
    block.className = 'landing-engine-offer';

    const prompt = document.createElement('p');
    prompt.className = 'landing-engine-offer-prompt';
    prompt.textContent = t('setup.noOpponentsEngineOffer', {}, locale);

    const actions = document.createElement('div');
    actions.className = 'landing-engine-offer-actions';

    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'landing-setup-start';
    // Name the pace when the bot game will not run at the pace being sought, so
    // the button never starts a clock the player did not agree to.
    play.textContent = engineRepaced
      ? `${t('play.playEngine', {}, locale)} (${engineTimeControl?.label.replace(/\s+/g, '') ?? ''})`
      : t('play.playEngine', {}, locale);
    play.addEventListener('click', () => acceptEngineOffer(play));

    const keep = document.createElement('button');
    keep.type = 'button';
    keep.className = 'landing-setup-back';
    keep.textContent = t('setup.keepWaiting', {}, locale);
    keep.addEventListener('click', dismissEngineOffer);

    actions.append(play, keep);
    block.append(prompt, actions);
    status.insertAdjacentElement('afterend', block);
    offerEl = block;
  };

  let taking: 'bot' | null = null;
  let nobodyYetTold = false;
  const scheduleEngineOffer = () => {
    // The stand-in has the 15 seconds; the offers follow once it is off.
    if (standIn?.pending() || standIn?.state().kind === 'quiet') return;
    if (opts?.onNobodyYet) {
      if (nobodyYetTold) return;
      clearOfferTimer();
      const nobodyYet = opts.onNobodyYet;
      offerTimer = window.setTimeout(
        () => {
          offerTimer = null;
          if (!active) return;
          nobodyYetTold = true;
          if (hasFallback && standIn?.state().kind !== 'offer') {
            track('lobby_engine_offer_shown', {
              ...bucketProps,
              waitMs: Date.now() - queueJoinedAt,
            });
          }
          nobodyYet({
            setTaking: (kind) => {
              taking = kind;
            },
          });
        },
        standIn
          ? Math.max(0, queueJoinedAt + ENGINE_OFFER_AFTER_MS - Date.now())
          : ENGINE_OFFER_AFTER_MS,
      );
      return;
    }
    if (!hasFallback) return;
    clearOfferTimer();
    offerTimer = window.setTimeout(() => {
      offerTimer = null;
      if (
        shouldOfferEngine({
          elapsedMs: Date.now() - queueJoinedAt,
          thresholdMs: ENGINE_OFFER_AFTER_MS,
          stillWaiting: active && offerEl === null,
          hasEngine: hasFallback,
        })
      ) {
        showEngineOffer();
      }
    }, ENGINE_OFFER_AFTER_MS);
  };

  const redirectIfMatched = (ticket: LobbyTicketResponse): boolean => {
    if (ticket.status !== 'matched' || !ticket.url) return false;
    release();
    standIn?.stop();
    track('lobby_match_found', { ...bucketProps, waitMs: Date.now() - queueJoinedAt });
    if (opts?.startSource) rememberGameStartSource(opts.startSource);
    closeActiveLandingDialog('started');
    opts?.onMatched?.();
    noteInAppRoomEntry(ticket.url);
    roomNavigator(ticket.url);
    return true;
  };

  const handleLobbyError = (err: unknown, stage: 'join' | 'poll') => {
    if (!active) return;
    console.warn(err);
    track('lobby_join_failed', {
      ...bucketProps,
      ...lobbyFailureReason(err),
      stage,
      source: opts?.startSource,
      waitMs: Date.now() - queueJoinedAt,
    });
    clearOfferTimer();
    removeOffer();
    endStandIn();
    button.disabled = false;
    button.removeAttribute('aria-busy');
    setButtonLabel(button, t('setup.tryAgain', {}, locale));
    const message = t('setup.couldNotJoinLobby', {}, locale);
    status.textContent = message;
    opts?.onError?.(message);
    window.setTimeout(() => {
      if (button.disabled) return;
      setButtonLabel(button, originalText);
    }, 1800);
  };

  const poll = async (run: number) => {
    if (!active || !ticketId) return;
    const response = await fetch(`/api/lobby/${encodeURIComponent(ticketId)}`, {
      signal: controller.signal,
    });
    if (run !== pollRun) return;
    // The seek lapsed (a locked phone stops polling): the bot still sits down.
    if (response.status === 404 && standIn?.pending()) {
      seekLapsed = true;
      return;
    }
    if (!response.ok) throw new LobbyHttpError('lobby poll', response.status);
    const ticket = (await response.json()) as LobbyTicketResponse;
    if (!active || run !== pollRun || redirectIfMatched(ticket)) return;
    schedulePoll(ticket.pollAfterMs ?? 1_000);
  };
  const schedulePoll = (ms: number) => {
    const run = pollRun;
    pollTimer = window.setTimeout(() => {
      void poll(run).catch((err: unknown) => {
        if (run === pollRun) handleLobbyError(err, 'poll');
      });
    }, ms);
  };

  const start = async () => {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    setButtonLabel(button, t('setup.waiting', {}, locale));
    status.textContent = t('setup.waitingForOpponent', {}, locale);
    if (withdrawingPrior) await withdrawingPrior;
    if (!active) return;
    track('lobby_join_attempted', { ...bucketProps, source: opts?.startSource });
    await postSeek();
  };

  const postSeek = async () => {
    // Not aborted on cancel: the server makes the ticket whether or not this
    // tab reads the answer, so the answer is needed to withdraw it. Only a
    // request that never answers is given up (LOBBY_JOIN_TIMEOUT_MS).
    const response = await postWithBrowserIdentity(
      '/api/lobby',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          gameSpecId: setup.gameSpecId,
          timeControl: setup.timeControl,
          rated: setup.rated,
        }),
      },
      { timeoutMs: LOBBY_JOIN_TIMEOUT_MS },
    );
    if (!response.ok) throw new LobbyHttpError('lobby join', response.status);
    const ticket = (await response.json()) as LobbyTicketResponse;
    track('lobby_queue_joined', bucketProps);
    if (!active) {
      if (ticket.status === 'waiting' && ticket.ticketId) await deleteTicket(ticket.ticketId);
      return;
    }
    if (redirectIfMatched(ticket)) return;
    if (opts?.onNoInstantMatch) {
      // The joined offer was taken between the widget refresh and the click;
      // the POST silently created a NEW ticket. Don't leave the user in an
      // invisible queue: drop the ticket and let the caller revert the row.
      track('lobby_offer_already_taken', bucketProps);
      ticketId = ticket.ticketId ?? null;
      cancel('offer_taken');
      opts.onNoInstantMatch();
      return;
    }
    if (!ticket.ticketId) throw new Error('lobby did not return a ticket');
    ticketId = ticket.ticketId;
    window.addEventListener('pagehide', onPageHide);
    schedulePoll(ticket.pollAfterMs ?? 1_000);
    scheduleEngineOffer();
  };

  // One seek per page: a new one (or a join) withdraws any seek still open, so
  // the server can never pair this tab with itself or keep the old one listed.
  const withdrawingPrior = withdrawLobbySeeks();
  const register = () => {
    unregister = registerLobbySeek(() => {
      opts?.onWithdrawn?.();
      if (taking !== 'bot') return cancel();
      track('lobby_engine_offer_accepted', { ...bucketProps, waitMs: Date.now() - queueJoinedAt });
      return cancel('bot_accepted');
    });
  };
  register();
  // Posts the search again after it was withdrawn for a bot game that did not
  // start, or lapsed while the page slept.
  const rejoin = () => {
    release();
    ticketId = null;
    seekLapsed = false;
    register();
    starting = postSeek().catch((err: unknown) => handleLobbyError(err, 'join'));
  };

  const standInBot =
    opts?.standIn && landingVariantSupportsPve(setup.gameSpecId)
      ? standInBotFor(setup.gameSpecId, setup.timeControl)
      : null;
  if (opts?.standIn && standInBot) {
    const { draw, onCancel } = opts.standIn;
    const controls: StandInControls = {
      keepWaiting: () => standIn?.keepWaiting(),
      playNow: () => standIn?.playNow(),
    };
    if (!draw) {
      standInBox = createStandInBox({
        status,
        bot: standInBot,
        rated: setup.rated,
        locale,
        controls: () => controls,
        onCancel,
      });
    }
    const show = (state: StandInState) => {
      if (draw) draw(state, controls, standInBot);
      else standInBox?.draw(state);
    };
    standIn = startStandIn({
      bot: standInBot,
      rated: setup.rated,
      deadline: queueJoinedAt + ENGINE_OFFER_AFTER_MS,
      take: (how) => takeStandIn(standInBot, how),
      onChange: (state) => {
        show(state);
        const props = { ...bucketProps, waitMs: Date.now() - queueJoinedAt };
        if (state.kind === 'offer') track('lobby_engine_offer_shown', props);
        if (state.kind === 'waiting') track('lobby_bot_stand_in_declined', props);
        if (state.kind === 'countdown' || state.kind === 'starting') return;
        if (seekLapsed) rejoin();
        else if (ticketId) scheduleEngineOffer();
      },
    });
    show(standIn.state());
  }
  starting = start().catch((err: unknown) => handleLobbyError(err, 'join'));
  return () => cancel();
}

class LobbyHttpError extends Error {
  constructor(
    what: string,
    readonly status: number,
  ) {
    super(`${what} failed: ${status}`);
    this.name = 'LobbyHttpError';
  }
}

/** Why a lobby join or poll failed, for lobby_join_failed. */
export function lobbyFailureReason(err: unknown): { reason: string; httpStatus?: number } {
  if (err instanceof LobbyHttpError) return { reason: 'http', httpStatus: err.status };
  const name = (err as { name?: unknown } | null)?.name;
  if (name === 'TimeoutError') return { reason: 'timeout' };
  // fetch rejects with a TypeError when the network fails; a body that is not
  // JSON throws a SyntaxError.
  if (err instanceof TypeError) return { reason: 'network' };
  if (err instanceof SyntaxError) return { reason: 'bad_response' };
  return { reason: 'other' };
}

function buttonLabel(button: HTMLButtonElement): string {
  const label = button.querySelector<HTMLElement>('.landing-play-action-label');
  return (label ?? button).textContent ?? '';
}

function setButtonLabel(button: HTMLButtonElement, text: string): void {
  const label = button.querySelector<HTMLElement>('.landing-play-action-label');
  if (label) {
    label.textContent = text;
  } else {
    button.textContent = text;
  }
}
