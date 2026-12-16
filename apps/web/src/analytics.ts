import type {
  AnalyticsRoomPairing,
  GameSpec,
  GameSpecId,
  TimeClass,
  VariantId,
} from '@mistboard/game';
import {
  gameSpecForId,
  gameSpecForLegacyLiveRoom,
  maybeGameSpecForId,
} from '@mistboard/game/game-specs';
import { analyticsRoomPairing } from '@mistboard/game/room-pairing';
import { timeClassForPace } from '@mistboard/game/time-controls';
import { chunkReloadPending } from './chunk-load-recovery.js';
import {
  hasSeenGameAwaitingFirstMove,
  hasTrackedCorrespondenceStart,
  hasTrackedGameFinish,
  hasTrackedGameFirstMove,
  hasTrackedLiveGameStart,
  markCorrespondenceStartTracked,
  markGameAwaitingFirstMove,
  markGameFinishTracked,
  markGameFirstMoveTracked,
  markLiveGameStartTracked,
  takeCorrespondenceStartSource,
  takeGameStartSource,
} from './game-start-source.js';
import type { Locale, LocaleResolution } from './i18n/locale.js';
import { LADDER_STEP_ARM_PROPERTY, ladderStepArm } from './ladder-step-split.js';
import { rememberLastPlayedVariant } from './last-played-variant.js';
import type { RivalryEntry } from './rivalry-link.js';
import { inferredXiangqiPieceSet } from './xiangqi-appearance-storage.js';

export type GameSpecAnalyticsProps = {
  game_spec: GameSpec['id'];
  family: GameSpec['family'];
  setup: GameSpec['setup'];
  visibility: GameSpec['visibility'];
  rating_pool: GameSpec['ratingPoolBase'];
};

/**
 * Kept as a thin alias: this heuristic USED to live here as a fallback for
 * unofficial paces while the shared classifier did an exact preset lookup. The
 * shared one now runs the same formula for every pace, so the two can no longer
 * disagree. Call sites keep this name; new code can use timeClassFromTimeControl.
 */
export function classifyTimeControl(initialMs: number, incrementMs: number): TimeClass {
  return timeClassForPace(initialMs, incrementMs);
}

/** time_class as the funnel reports it: the live classes plus 'correspondence'. */
export type AnalyticsTimeClass = TimeClass | 'correspondence';

/**
 * The time_class a game event carries. A correspondence game is 'correspondence',
 * never the live class its millisecond allowance happens to fall in: a 1-day
 * allowance is 86,400,000 ms, which the pace formula calls 'classical', so until
 * 2026-10-03 every correspondence start reported as a classical game and a
 * PostHog filter on time_class='correspondence' found nothing. Known either from
 * the room's time control (daysPerMove, the tenant stack) or its room mode (the
 * chess stack).
 */
export function analyticsTimeClass(
  timeControl: { initialMs: number; incrementMs: number; daysPerMove?: number } | null | undefined,
  options: { correspondence?: boolean } = {},
): AnalyticsTimeClass | null {
  if (options.correspondence || typeof timeControl?.daysPerMove === 'number') {
    return 'correspondence';
  }
  if (!timeControl) return null;
  return classifyTimeControl(timeControl.initialMs, timeControl.incrementMs);
}

function analyticsPropsFromSpec(spec: GameSpec): GameSpecAnalyticsProps {
  return {
    game_spec: spec.id,
    family: spec.family,
    setup: spec.setup,
    visibility: spec.visibility,
    rating_pool: spec.ratingPoolBase,
  };
}

export function gameSpecAnalyticsProps(input: {
  variant?: VariantId | string | null;
}): GameSpecAnalyticsProps {
  return analyticsPropsFromSpec(gameSpecForLegacyLiveRoom(input));
}

// The legacy resolver only covers chess; this resolves any canonical
// game spec (e.g. Dark Xiangqi) so lobby analytics aren't mislabeled chess.
export function gameSpecAnalyticsPropsForId(gameSpecId: GameSpecId): GameSpecAnalyticsProps {
  return analyticsPropsFromSpec(gameSpecForId(gameSpecId));
}

// Same thing for callers holding a plain string, which is what the tenant live
// client gets from its route config. `gameSpecForId` THROWS on an unknown id
// because variant dispatch is fail-closed, and that is right for dispatch and
// wrong here: a measurement call must never be able to take down a live room.
// An unrecognised id yields null, and the caller emits the event without spec
// identity rather than not emitting it at all.
export function maybeGameSpecAnalyticsProps(
  gameSpecId: string | null | undefined,
): GameSpecAnalyticsProps | null {
  const spec = maybeGameSpecForId(gameSpecId);
  return spec ? analyticsPropsFromSpec(spec) : null;
}

export type RoomModeAnalyticsProps = {
  roomMode: 'pvp' | 'pve';
  pve: boolean;
  bot_name: string | null;
};

// `roomMode` has ridden on game_started since the funnel existed, but a
// dashboard tile cannot split human-vs-human from human-vs-bot without a
// boolean to filter on, and nothing ever named the bot. `bot_name` is the
// opponent seat's branded display name where the runtime carries one (the
// tenant stack); the chess stack has no seat names and reports null.
export function roomModeAnalyticsProps(
  roomMode: string | null | undefined,
  botName?: string | null,
): RoomModeAnalyticsProps {
  const pve = roomMode === 'pve';
  return { roomMode: pve ? 'pve' : 'pvp', pve, bot_name: pve ? (botName ?? null) : null };
}

// How the two people in a game were paired (#1229): the server stamps the room
// when it makes it and sends the same value to both seats, so the two players'
// events agree. A bot game has no pairing (null). A game between people whose
// room carried none, or a value this build does not know, reports `unknown`,
// never a guessed route.
export function pairingAnalyticsProps(
  roomMode: string | null | undefined,
  pairing: unknown,
): { pairing: AnalyticsRoomPairing | null } {
  return { pairing: roomMode === 'pve' ? null : analyticsRoomPairing(pairing) };
}

// A path segment that carries a digit or an underscore is an id (room ids,
// game ids, short ids) unless it is a registered game spec (a spec id may
// carry a digit). Everything else is a route word and stays.
const ID_SEGMENT = /[\d_]/;

export function reviewRouteForAnalytics(pathname: string): string {
  const segments = pathname.split('/').filter((segment) => segment.length > 0);
  const normalized = segments.map((segment) =>
    maybeGameSpecForId(segment) || !ID_SEGMENT.test(segment) ? segment : ':id',
  );
  return `/${normalized.join('/')}`;
}

export type ReviewOpenedProps = Partial<GameSpecAnalyticsProps> & {
  review_surface: string;
  route: string;
  variant: string | null;
  has_analysis: boolean;
  page_class: string | null;
  referrer_kind: 'none' | 'same-site' | 'external';
};

// Every game review page builds its chrome from one scaffold, so one call site
// counts them all; the props are derived from the URL rather than threaded
// through eleven adapters. The route is id-stripped so it stays low-cardinality.
export function reviewOpenedProps(input: {
  pathname: string;
  referrer: string;
  origin: string;
  reviewSurface: string;
  hasAnalysis: boolean;
  pageClassName?: string | null;
}): ReviewOpenedProps {
  const segments = input.pathname.split('/').filter((segment) => segment.length > 0);
  const specSegment = segments.find((segment) => maybeGameSpecForId(segment) !== null) ?? null;
  const specProps = maybeGameSpecAnalyticsProps(specSegment);
  const referrerKind =
    input.referrer === ''
      ? 'none'
      : input.referrer.startsWith(input.origin)
        ? 'same-site'
        : 'external';
  return {
    review_surface: input.reviewSurface,
    route: reviewRouteForAnalytics(input.pathname),
    variant: specProps?.game_spec ?? null,
    ...(specProps ?? {}),
    has_analysis: input.hasAnalysis,
    page_class: input.pageClassName ?? null,
    referrer_kind: referrerKind,
  };
}

export type PuzzleAttemptOutcome = 'solved' | 'revealed' | 'abandoned' | 'failed' | 'skipped';
export type PuzzleAttemptMode = 'session' | 'embed' | 'streak' | 'storm';

// One event per terminal outcome, mirroring the server-side quality session's
// first terminal outcome so the two counts reconcile. `clean` is a solve with
// no wrong move, hint or reveal before it: a failed-then-solved puzzle still
// counts for a streak, but it is not the same difficulty signal.
export function puzzleAttemptedProps(input: {
  puzzleId: string;
  variant: string;
  themes?: readonly string[];
  rated: boolean;
  mode: PuzzleAttemptMode;
  outcome: PuzzleAttemptOutcome;
  clean: boolean;
}): Record<string, unknown> {
  return {
    puzzle_id: input.puzzleId,
    variant: input.variant,
    ...(maybeGameSpecAnalyticsProps(input.variant) ?? {}),
    themes: [...(input.themes ?? [])],
    rated: input.mode === 'storm' ? false : input.rated,
    mode: input.mode,
    outcome: input.outcome,
    clean: input.clean,
  };
}

type PostHogLike = {
  capture: (name: string, props?: Record<string, unknown>) => void;
  captureException?: (error: unknown, props?: Record<string, unknown>) => void;
  identify: (distinctId: string, props?: Record<string, unknown>) => void;
  register?: (props: Record<string, unknown>) => void;
  setPersonProperties?: (props: Record<string, unknown>) => void;
  reset: () => void;
};

// The stale-asset scraper rotates desktop browser versions from late 2023.
// This is only a suspicion: real players also use these older browsers.
// Keep the cutoff fixed; mobile browsers and unrecognised UAs stay eligible.
export function isLikelyAutomatedBrowser(ua: string, webdriver: boolean): boolean {
  if (webdriver) return true;
  if (/\b(?:Android|iPhone|iPad|iPod|Mobile)\b/i.test(ua)) return false;
  // Edge also carries Chrome's compatibility token: prefer its own version.
  const version = ua.match(/\b(?:Edg|Edge)\/(\d+)/) ?? ua.match(/\b(?:Chrome|Firefox)\/(\d+)/);
  return version !== null && Number(version[1]) < 125;
}

let analyticsDeferred = false;
let analyticsInitialization: Promise<void> | null = null;

export async function initializeAnalytics(isEmbedDocument: boolean): Promise<void> {
  const phKey = import.meta.env.VITE_POSTHOG_KEY;
  const phHost = import.meta.env.VITE_POSTHOG_HOST;
  if (!phKey || !phHost || !import.meta.env.PROD || isEmbedDocument) return;
  if (analyticsInitialization) return analyticsInitialization;
  if (analyticsDeferred) return;
  const deferUntilInput =
    isLikelyAutomatedBrowser(navigator.userAgent, navigator.webdriver) && !hasHumanInput();
  initializeHumanInputTracking();
  if (deferUntilInput) {
    analyticsDeferred = true;
    // Programmatic scrolling produces trusted scroll events. Keep the broader
    // human_input person tag, but require one of these inputs to load the SDK.
    const events = ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const;
    const onInput = (event: Event) => {
      if (!event.isTrusted) return;
      for (const type of events) window.removeEventListener(type, onInput, true);
      analyticsDeferred = false;
      analyticsInitialization = loadAnalytics(phKey, phHost);
      void analyticsInitialization;
    };
    for (const type of events)
      window.addEventListener(type, onInput, { capture: true, passive: true });
    return;
  }
  analyticsInitialization = loadAnalytics(phKey, phHost);
  return analyticsInitialization;
}

async function loadAnalytics(phKey: string, phHost: string): Promise<void> {
  const { default: posthog } = await import('posthog-js');
  posthog.init(phKey, {
    api_host: phHost,
    autocapture: false,
    capture_pageview: false,
    persistence: 'localStorage',
    disable_session_recording: true,
    respect_dnt: true,
    // Real-user load timing: web vitals (LCP/CLS/FCP/INP) so we can actually
    // see homepage load performance and catch regressions. network_timing is a
    // session-replay feature (disabled here), so leave it off — web_vitals is
    // independent of it.
    // Attribution names the element behind LCP and the shift behind CLS
    // (`$web_vitals_LCP_event.attribution`), so a slow load says what was slow.
    capture_performance: { web_vitals: true, network_timing: false, web_vitals_attribution: true },
    // Unhandled errors + promise rejections surface as $exception events
    // (Error Tracking), so a broken page reports itself instead of going dark.
    capture_exceptions: true,
    // Drop benign browser noise before ingestion. "ResizeObserver loop
    // completed with undelivered notifications" is a synthetic warning
    // Chromium fires at window.onerror when an observer callback defers a
    // layout to the next frame; nothing breaks and it never reproduces on
    // Firefox/Safari. Filtering here keeps it out of Error Tracking entirely.
    // Errors thrown while a stale-chunk reload is in flight are the reload's
    // own side effect (lazy imports resolve undefined until it lands), so
    // they are dropped too; the failed chunk itself is not an app defect.
    before_send: (event) => {
      if (event?.event === '$exception' && chunkReloadPending()) return null;
      const message = event?.properties?.$exception_values?.[0];
      if (typeof message === 'string' && message.includes('ResizeObserver loop')) {
        return null;
      }
      return event;
    },
  });
  applyInternalTag(posthog);
  applyLadderStepArm(posthog);
  posthog.capture('$pageview', {
    path: window.location.pathname,
    ...navigationTimingProps(
      globalThis.performance?.getEntriesByType?.('navigation')[0],
      (globalThis.navigator as { connection?: { effectiveType?: unknown } } | undefined)
        ?.connection,
    ),
  });
  setPostHogInstance(posthog);
}

/** How the document itself loaded, on the first `$pageview`: time to first
 *  byte, DOMContentLoaded (ms from navigation start), the document's bytes on
 *  the wire and after decompression, and the browser's guess at the link
 *  (`4g`, `3g`, …; Chromium only). Timings not reached yet are left out.
 *  Nothing here identifies a person. */
export function navigationTimingProps(
  entry: PerformanceEntry | undefined,
  connection?: { effectiveType?: unknown },
): Record<string, number | string> {
  const props: Record<string, number | string> = {};
  const nav = entry as Partial<PerformanceNavigationTiming> | undefined;
  const ms = (value: number | undefined) =>
    typeof value === 'number' && value > 0 ? Math.round(value) : undefined;
  const ttfb = ms(nav?.responseStart);
  if (ttfb !== undefined) props.nav_ttfb_ms = ttfb;
  const dcl = ms(nav?.domContentLoadedEventEnd);
  if (dcl !== undefined) props.nav_dom_content_loaded_ms = dcl;
  // transferSize is 0 for a cached or cross-origin-opaque document; keep it,
  // it says the bytes never crossed the wire.
  if (typeof nav?.transferSize === 'number') props.nav_transfer_size = nav.transferSize;
  if (typeof nav?.encodedBodySize === 'number' && nav.encodedBodySize > 0) {
    props.nav_encoded_body_size = nav.encodedBodySize;
  }
  if (typeof connection?.effectiveType === 'string') {
    props.nav_effective_type = connection.effectiveType;
  }
  return props;
}

// A browser a stats-excluded account (the owner, test accounts) has signed in
// from is marked internal in PostHog two ways: the person gets
// $internal_or_test_user, which the project's default "Internal / Test users"
// cohort filters on (so dashboards drop it with no settings change), and every
// event carries is_internal for SQL. Events still arrive, so the owner's own
// errors keep reaching Error Tracking. The flag is ours, in localStorage,
// because posthog.reset() on sign-out starts a new anonymous person and wipes
// super properties, and the browser is still the owner's after signing out.
const INTERNAL_BROWSER_KEY = 'mistboard-internal-browser';

export function isInternalBrowser(): boolean {
  try {
    return window.localStorage.getItem(INTERNAL_BROWSER_KEY) === '1';
  } catch {
    return false;
  }
}

export function markInternalBrowser(): void {
  try {
    window.localStorage.setItem(INTERNAL_BROWSER_KEY, '1');
  } catch {
    // Storage blocked: tag this page load only.
  }
  enqueue((ph) => tagInternal(ph));
}

function tagInternal(ph: Pick<PostHogLike, 'register' | 'setPersonProperties'>): void {
  ph.register?.({ is_internal: true });
  ph.setPersonProperties?.({ $internal_or_test_user: true });
}

// Called on the live instance before its first event and after every
// reset, so a known internal browser never sends an untagged event.
export function applyInternalTag(ph: Pick<PostHogLike, 'register' | 'setPersonProperties'>): void {
  if (isInternalBrowser()) tagInternal(ph);
}

// #1432: the ladder step arm (ladder-step-split.ts) on every event. Registered
// like the internal tag, on the live instance before its first event and after
// every reset (which wipes super properties).
export function applyLadderStepArm(ph: Pick<PostHogLike, 'register'>): void {
  ph.register?.(ladderStepArmProps());
}

// The game lifecycle events carry it explicitly too, so a start or finish
// queued before the SDK loaded is still attributable per arm.
function ladderStepArmProps(): Record<string, unknown> {
  return { [LADDER_STEP_ARM_PROPERTY]: ladderStepArm() };
}

// Like the internal-browser marker, this survives sign-out and PostHog resets.
// Keep it on the person so a project-level person filter can include the
// pageview sent before the first input. Event properties cannot do that.
const HUMAN_INPUT_BROWSER_KEY = 'mistboard-human-input';
let humanInputSeen = false;
let stopHumanInputTracking: (() => void) | null = null;

function hasHumanInput(): boolean {
  if (humanInputSeen) return true;
  try {
    return window.localStorage.getItem(HUMAN_INPUT_BROWSER_KEY) === '1';
  } catch {
    return false;
  }
}

function applyHumanInputTag(ph: Pick<PostHogLike, 'setPersonProperties'>): void {
  if (hasHumanInput()) ph.setPersonProperties?.({ human_input: true });
}

// Start before the async SDK import: a visitor can interact while it loads.
// The in-memory marker also works when localStorage is blocked. A real reader
// who never touches, scrolls or types remains unflagged by this heuristic.
export function initializeHumanInputTracking(): () => void {
  if (stopHumanInputTracking) return stopHumanInputTracking;
  if (hasHumanInput()) return () => {};
  const events = ['pointerdown', 'keydown', 'touchstart', 'wheel', 'scroll'] as const;
  const stop = () => {
    for (const type of events) window.removeEventListener(type, onInput, true);
    stopHumanInputTracking = null;
  };
  const onInput = (event: Event) => {
    if (!event.isTrusted) return;
    stop();
    humanInputSeen = true;
    try {
      window.localStorage.setItem(HUMAN_INPUT_BROWSER_KEY, '1');
    } catch {
      // Storage blocked: remember it for this page, including identity resets.
    }
    if (posthogInstance) applyHumanInputTag(posthogInstance);
  };
  // Capture sees non-bubbling scrolls in nested panels and input whose target
  // stops propagation. Passive listeners never delay normal input handling.
  for (const type of events)
    window.addEventListener(type, onInput, { capture: true, passive: true });
  stopHumanInputTracking = stop;
  return stop;
}

let posthogInstance: PostHogLike | null = null;
// Actions queued while waiting for human input or the async SDK import.
// Closures keep capture/identify/reset uniform so ordering is preserved.
const pending: Array<(ph: PostHogLike) => void> = [];
const MAX_DEFERRED_ACTIONS = 200;

function waitingForAnalyticsInput(): boolean {
  // Once deferred, a scroll setting the person tag must not release the gate.
  return (
    analyticsDeferred ||
    (isLikelyAutomatedBrowser(navigator.userAgent, navigator.webdriver) && !hasHumanInput())
  );
}

function enqueue(action: (ph: PostHogLike) => void): void {
  if (posthogInstance) {
    action(posthogInstance);
  } else if (import.meta.env.PROD) {
    pending.push(action);
    if (waitingForAnalyticsInput() && pending.length > MAX_DEFERRED_ACTIONS) pending.shift();
  }
}

export function setPostHogInstance(instance: PostHogLike): void {
  posthogInstance = instance;
  applyHumanInputTag(instance);
  while (pending.length > 0) {
    pending.shift()!(instance);
  }
}

export function track(name: string, props?: Record<string, unknown>): void {
  if (import.meta.env.DEV) {
    console.log('[track]', name, props ?? {});
  }
  enqueue((ph) => ph.capture(name, props));
}

// Report a CAUGHT error to PostHog Error Tracking. posthog's automatic
// capture_exceptions only sees UNHANDLED errors/promise rejections, so any error
// we swallow into a friendly UI panel is invisible to monitoring unless we report
// it here. Groups in Error Tracking the same as an unhandled throw (and rides the
// same before_send filter). No-op in DEV; queues until posthog loads in PROD,
// except while waiting for input: stale-chunk scraper errors must stay dropped.
export function captureException(error: unknown, props?: Record<string, unknown>): void {
  if (import.meta.env.DEV) {
    console.error('[captureException]', error, props ?? {});
    return;
  }
  if (!posthogInstance && waitingForAnalyticsInput()) return;
  enqueue((ph) => {
    if (ph.captureException) {
      ph.captureException(error, props);
    } else {
      ph.capture('$exception', {
        ...props,
        $exception_message: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

export type GameLifecycleStatusType = 'playing' | 'finished' | 'aborted';

export type GameFinishedOutcome = {
  winner: string | null;
  reason: string;
  moveNumber: number;
};

export type GameLifecycleTracker = {
  // Call on every render with the current game status. Emits `game_started` on
  // the first transition into `playing` and `game_finished` once per game id
  // per browser, including across resets and page revisits. Repeated calls
  // are safe from a render loop. `baseProps` should carry game-spec/time-control
  // identity (see gameSpecAnalyticsProps) so the funnel is sliceable by variant.
  //
  // `ownMoveCount` drives `game_first_move`: how many moves this client's seated
  // player has had accepted, counted from the state the server sent (its event
  // log), never from a click that may yet be rejected. The event fires when the
  // count goes from 0 to 1 or more in this browser's sight (across reloads: a
  // page may reload before it renders the echo of the first move), so a room
  // opened and left never fires it, and neither does a game no page here saw
  // before the seat moved. Omitted: no first-move event.
  update: (
    input: {
      statusType: GameLifecycleStatusType;
      baseProps: Record<string, unknown>;
      // The server-confirmed seat. Spectators receive finish metadata without
      // contributing starts or first moves to the player funnel.
      seat?: string | null;
      outcome?: GameFinishedOutcome | null;
      ownMoveCount?: number | null;
      moveNumber?: number | null;
    } | null,
  ) => void;
  reset: () => void;
};

// One implementation of the start/finish funnel, shared by every live runtime
// (chess + the tenant clients) so the event schema can't drift between parallel
// stacks. Each caller holds its own transitions and duration; persisted event
// markers dedupe the same game across trackers, reconnects and page revisits.
export function createGameLifecycleTracker(): GameLifecycleTracker {
  let lastStatusType: GameLifecycleStatusType | null = null;
  let playingSinceMs: number | null = null;
  let wasSpectator = false;
  // Keyed by game id, so reset() keeps them: a reconnect that resets the tracker
  // between the empty board and the accepted move must still see the move land,
  // and a rematch is a new id.
  const sawNoOwnMove = new Set<string>();
  const startSources = new Map<string, string>();
  function trackFirstMove(input: Parameters<GameLifecycleTracker['update']>[0]): void {
    if (!input) return;
    const { statusType, baseProps, ownMoveCount } = input;
    const gameId = typeof baseProps.gameId === 'string' ? baseProps.gameId : null;
    if (
      !gameId ||
      typeof ownMoveCount !== 'number' ||
      input.seat === 'spectator' ||
      input.seat === null
    )
      return;
    if (ownMoveCount <= 0) {
      if (statusType !== 'finished' && statusType !== 'aborted' && !sawNoOwnMove.has(gameId)) {
        sawNoOwnMove.add(gameId);
        markGameAwaitingFirstMove(gameId);
      }
      return;
    }
    // The empty seat may have been seen by an earlier page in this browser: the
    // move was accepted, but that page reloaded or was discarded before it
    // rendered the echo, so this page's first seated render already has it
    // (#1227). A room no page here saw empty (a finished game opened later,
    // another device's game) stays silent.
    if (!sawNoOwnMove.has(gameId) && !hasSeenGameAwaitingFirstMove(gameId)) return;
    if (statusType !== 'playing' && statusType !== 'finished') return;
    sawNoOwnMove.delete(gameId);
    if (hasTrackedGameFirstMove(gameId)) return;
    markGameFirstMoveTracked(gameId);
    track('game_first_move', {
      ...baseProps,
      // Known only when this page fired the start; null when the start fired on
      // an earlier load of the same game (join on gameId for it).
      entry_source: startSources.get(gameId) ?? null,
      moveNumber: input.moveNumber ?? null,
    });
  }
  return {
    reset() {
      lastStatusType = null;
      playingSinceMs = null;
      wasSpectator = false;
    },
    update(input) {
      if (!input) return;
      const { statusType, baseProps } = input;
      const spectator = input.seat === 'spectator' || input.seat === null;
      if (
        statusType === 'playing' &&
        (statusType !== lastStatusType || (wasSpectator && !spectator))
      ) {
        playingSinceMs = Date.now();
        const source = spectator ? null : trackGameStarted(baseProps);
        if (source !== null && typeof baseProps.gameId === 'string') {
          startSources.set(baseProps.gameId, source);
        }
      }
      trackFirstMove(input);
      if ((statusType === 'finished' && input.outcome) || statusType === 'aborted') {
        const outcome = input.outcome ?? {
          winner: null,
          reason: 'aborted',
          moveNumber: input.moveNumber ?? 0,
        };
        const seat = input.seat ?? 'spectator';
        const gameId = typeof baseProps.gameId === 'string' ? baseProps.gameId : null;
        // Status transitions alone re-fire after a reconnect or a fresh page.
        // Mark before capture (which may queue until analytics initializes).
        // Without an id, retain the legacy per-transition behavior.
        // A watcher reports a finish only when this tracker saw the game being
        // played: opening an already finished room is not a game finishing.
        const sawItEnd = !spectator || lastStatusType === 'playing';
        if (sawItEnd && (gameId ? !hasTrackedGameFinish(gameId) : statusType !== lastStatusType)) {
          if (gameId) markGameFinishTracked(gameId);
          track('game_finished', {
            ...baseProps,
            ...ladderStepArmProps(),
            winner: outcome.winner,
            reason: outcome.reason,
            moveNumber: outcome.moveNumber,
            seat,
            // A watcher has no win/loss perspective. Keep decisive results null
            // rather than counting every watcher as a losing player.
            result:
              statusType === 'aborted'
                ? 'aborted'
                : outcome.winner === null
                  ? 'draw'
                  : seat === 'spectator'
                    ? null
                    : outcome.winner === seat
                      ? 'win'
                      : 'loss',
            durationMs: playingSinceMs !== null ? Date.now() - playingSinceMs : null,
          });
        }
        playingSinceMs = null;
      }
      lastStatusType = statusType;
      wasSpectator = spectator;
    },
  };
}

// Every page load of a seated room renders `playing` first, so the first
// `playing` render is not a start: a live player who refreshes, or reconnects
// after an app switch, gets a fresh page and a fresh tracker (#437), and a
// correspondence game is reopened every day for weeks. Counted naively, one game
// would start many times. So a start fires once per game per browser
// (remembered by the server's game id). A correspondence start's entry source
// can also come from the long-lived correspondence slot: the player who posted
// the seek arrives days later from an email, long after the ten-minute live
// source has expired.
// Returns the entry source it sent, or null when the start was already counted.
function trackGameStarted(baseProps: Record<string, unknown>): string | null {
  const gameId = typeof baseProps.gameId === 'string' ? baseProps.gameId : null;
  const gameSpec = typeof baseProps.game_spec === 'string' ? baseProps.game_spec : null;
  if (baseProps.time_class !== 'correspondence') {
    if (gameId && hasTrackedLiveGameStart(gameId)) return null;
    if (gameId) markLiveGameStartTracked(gameId);
    const source = takeGameStartSource();
    if (gameSpec) rememberLastPlayedVariant(gameSpec);
    track('game_started', { ...baseProps, ...ladderStepArmProps(), entry_source: source });
    return source;
  }
  if (gameId && hasTrackedCorrespondenceStart(gameId)) return null;
  const liveSource = takeGameStartSource();
  const entrySource = liveSource !== 'none' ? liveSource : takeCorrespondenceStartSource(gameSpec);
  if (gameId) markCorrespondenceStartTracked(gameId);
  if (gameSpec) rememberLastPlayedVariant(gameSpec);
  track('game_started', { ...baseProps, ...ladderStepArmProps(), entry_source: entrySource });
  return entrySource;
}

// Tie subsequent events to a known account. Idempotent: safe to call on every
// signed-in page load. The distinctId is the canonical users.id so PostHog
// persons line up with DB accounts.
export function identify(distinctId: string, props?: Record<string, unknown>): void {
  if (import.meta.env.DEV) {
    console.log('[identify]', distinctId, props ?? {});
  }
  enqueue((ph) => ph.identify(distinctId, props));
}

// Clear the identified person on logout so the next anonymous session isn't
// merged into the prior account.
export function resetIdentity(): void {
  if (import.meta.env.DEV) {
    console.log('[reset]');
  }
  enqueue((ph) => {
    ph.reset();
    applyInternalTag(ph);
    applyLadderStepArm(ph);
    applyHumanInputTag(ph);
  });
}

// Which locale the app actually rendered in, and which input decided it. The
// site had no record of this: every event carried the visitor's browser language
// (an input) and none carried the locale served (the output), so "is automatic
// language selection working" was unanswerable.
//
// `source` is what makes it answerable. A person resolving 'browser' and later
// resolving 'stored' at a different locale overrode our guess, which is the
// signal that the detection is wrong for them.
export function trackLocaleResolved(resolution: LocaleResolution): void {
  track('locale_resolved', {
    locale: resolution.locale,
    locale_source: resolution.source,
    browser_tag: resolution.browserTag,
    // The piece set this visitor is defaulted to (first locale, language list,
    // then country), so games started can be sliced by first-impression board
    // without a per-browser storage read.
    piece_set_default: inferredXiangqiPieceSet(),
  });
}

// The explicit override, captured directly rather than inferred. This fires
// immediately before a navigation, so it can be lost in flight; the
// 'stored'-sourced locale_resolved on the very next page load is the durable
// record of the same switch. Treat this event as the convenience signal and
// locale_resolved as the source of truth.
export function trackLocaleChanged(from: Locale, to: Locale): void {
  track('locale_changed', { from_locale: from, to_locale: to });
}

// The xiangqi move-notation default (algebraic outside zh, Chinese inside) is
// an opinion, not a measurement; this is the one signal that can correct it.
// `from` is what the reader saw before clicking, default included, so a switch
// away from the default is countable.
export function trackNotationChanged(from: string, to: string, path: string): void {
  track('notation_changed', { from_notation: from, to_notation: to, path });
}

// Correspondence funnel (2026-10-02). game_started already fires when a
// correspondence room starts playing, but nothing recorded the two steps before
// it: a seek going up, and someone taking one. `surface` says which page did it
// (the /correspondence inbox, the homepage lobby, a profile challenge, or the
// /challenge accept page; `home` is the homepage play panel's Correspondence
// tab, which draws the page's own cards and form, since 2026-12-02), which is
// the question behind making correspondence
// easier to find. Fired only on the server's 201, never on a re-post that
// returned an existing seek.
export type CorrespondenceSeekKind = 'public' | 'link' | 'direct';

export function trackCorrespondenceSeekPosted(props: {
  gameSpecId: string;
  daysPerMove: number;
  kind: CorrespondenceSeekKind;
  surface: 'correspondence' | 'lobby' | 'profile' | 'home-button' | 'home';
  source?: 'setup';
  send_to?: 'link' | 'player';
}): void {
  track('correspondence_seek_posted', props);
}

export function trackCorrespondenceSeekAccepted(props: {
  gameSpecId: string;
  daysPerMove: number;
  surface:
    | 'correspondence'
    | 'challenge'
    | 'games'
    | 'home-lobby'
    | 'home-panel'
    | 'home-button'
    | 'home';
}): void {
  track('correspondence_seek_accepted', props);
}

// Rivalry page opens (#1428). `from` is the link that brought the viewer: the
// Friends page, a profile's record line, the name hover card, the game-end
// subtitle, or `direct` for a shared or typed URL. Fired once per page load,
// after the read succeeds, so `total_games` is the score total the page shows.
// `game_spec_id` rides along only when the page is filtered to one variant.
export function trackRivalryViewed(props: {
  from: RivalryEntry | 'direct';
  viewer_is_player: boolean;
  signed_in: boolean;
  total_games: number;
  game_spec_id?: string;
}): void {
  track('rivalry_viewed', props);
}
