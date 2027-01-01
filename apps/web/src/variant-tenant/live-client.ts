/**
 * Generic live-room client core for variant tenants — the orchestration layer
 * that was copy-pasted across every live-*.ts client (bootstrap wiring, frame
 * application, renderAll skeleton, fog-safe replay capture, and the
 * two-column move list). One instance per tenant module, created with
 * createTenantLiveClient(config); the route module calls .bootstrap().
 *
 * What stays tenant-owned (via config hooks and setup(ctx)): wire view types,
 * board rendering, click/drag interaction (installed in setup so drops,
 * promotions, and flip actions never leak in here), sounds, move notation,
 * and any snapshot extras (roomMode, pveEngineId, forfeitDeadline) captured
 * through onFrame. Two optional capabilities extend the core without touching
 * tenants that skip them: replayHistory (kernel rebuild of per-ply views from
 * the event log, so reconnects keep full replay stepping — perfect-info
 * tenants only, fog logs are redacted) and moveList.render (a tenant-owned
 * clickable move list replacing the standard two-column one).
 *
 * Composes the existing glue: socket-client (connection state machine),
 * room-chrome (clocks/status/actions), replay-controller (scrub state).
 */

import { isRoomPairing, type RoomPairing } from '@mistboard/game';
import {
  analyticsTimeClass,
  createGameLifecycleTracker,
  type GameLifecycleStatusType,
  maybeGameSpecAnalyticsProps,
  pairingAnalyticsProps,
  roomModeAnalyticsProps,
  track,
} from '../analytics.js';
import { holdBoardSettle } from '../board-anim.js';
import { BOT_FAILURE_TERMINATION, botFailedToMove } from '../bot-failure.js';
import { correspondencePreview, renderCorrespondenceRoom } from '../correspondence-room.js';
import { awaitFriendInviteJoin } from '../friend-invite-gate.js';
import { seatNameForGame } from '../game-display.js';
import { isFlipShortcut, setReplayAnalysisHref, setReplayFlipHandler } from '../game-table.js';
import { t } from '../i18n/catalog.js';
import {
  createLiveFinishBadges,
  type FinishBadge,
  type LiveFinishBadges,
} from '../live-finish-badges.js';
import { maybePlayGameStartSound } from '../live-game-start-sound.js';
import { createLiveLayout, setLiveLayoutGameSpec } from '../live-layout.js';
import {
  createLiveLifecycleEffects,
  type LiveLifecycleEffects,
} from '../live-lifecycle-effects.js';
import { initLiveSound, resetLiveSoundState } from '../live-sound.js';
import { clearSeatTokenForRoom, type LiveRefs } from '../live-state.js';
import { roomTabAlerts } from '../live-tab-alerts.js';
import type { ProfileIdentity } from '../profile-link.js';
import { announceLiveRoomSeat } from '../review/spectator-chat.js';
import { roomIdFromPath } from '../room-url.js';
import { syncMoveListScroll } from './chrome-dom.js';
import {
  createDeferredSocketClient,
  type DeferredSocketClient,
  type PageRoomStatus,
  type TenantPageRoom,
} from './deferred-room.js';
import {
  createTenantReplayController,
  type TenantReplayController,
  type TenantReplaySnapshot,
} from './replay-controller.js';
import {
  createTenantRoomChrome,
  type TenantChromeRecording,
  type TenantRecordedClock,
  type TenantRoomChrome,
  type TenantWebView,
  type WebVariantTenant,
} from './room-chrome.js';
import {
  createTenantSocketClient,
  type TenantConnectionState,
  type TenantSocketClient,
  type TenantSocketClientOptions,
  type TenantSocketFrame,
} from './socket-client.js';
import { createTenantRematch } from './tenant-rematch.js';

export type TenantLiveClock<C extends string> = {
  activeColor: C | null;
  incrementMs: number;
  initialMs: number;
  remainingMs: Record<C, number>;
  runningSince: number | null;
};

export type TenantMovePlayed<C extends string, M> = {
  type: 'move-played';
  color: C;
  move: M;
  at: number;
  ply?: number;
};

export type TenantLiveEvent = { type: string; [key: string]: unknown };

export type TenantLiveFrame<C extends string, V> = {
  type: 'hello' | 'snapshot' | 'event-appended';
  clientId?: string;
  seatToken?: string;
  seat: C | 'spectator';
  seats: Partial<Record<C, string>>;
  // Public player names per seat (account/bot/engine); guests omitted.
  seatDisplayNames?: Partial<Record<C, string>>;
  seatProfiles?: Partial<Record<C, ProfileIdentity>>;
  state: V;
  clock?: TenantLiveClock<C> | null;
  paused?: boolean;
  connectedSeats?: Record<C, boolean>;
  abortDeadline?: number | null;
  forfeitDeadline?: number | null;
  timeControl?: { initialMs: number; incrementMs: number; daysPerMove?: number } | null;
  events?: TenantLiveEvent[];
  event?: TenantLiveEvent;
  seq?: number;
  // Tenant snapshot extras (roomMode, pveEngineId, forfeitDeadline, rematch)
  // ride the same frame; tenants read them in onFrame.
  [key: string]: unknown;
};

export type TenantLiveState<C extends string, V> = {
  room: string;
  seat: C | 'spectator' | null;
  view: V | null;
  clock: TenantLiveClock<C> | null;
  paused: boolean;
  timeControl: { initialMs: number; incrementMs: number; daysPerMove?: number } | null;
  seats: Partial<Record<C, string>>;
  seatDisplayNames: Partial<Record<C, string>>;
  // Where each seat name links, parallel to seatDisplayNames. A seat with no
  // public page (guest, engine with no bot fronting it) is simply absent.
  seatProfiles: Partial<Record<C, ProfileIdentity>>;
  connectedSeats: Partial<Record<C, boolean>>;
  events: TenantLiveEvent[];
  abortDeadline: number | null;
  forfeitDeadline: number | null;
  // The lobby made this room (snapshot `lobbyMatch`, sent only when true).
  lobbyMatch: boolean;
  // The room is rated (snapshot `rated`, a room fact every rated-capable tenant
  // sends). Until 2026-10-02 nothing read it, so every tenant room's meta card said
  // Casual, rated lobby games and rated correspondence alike.
  rated: boolean;
  // How the room paired its two people (snapshot `pairing`, #1229), sent only
  // when the server stamped one. Analytics only; null reads as `unknown`.
  pairing: RoomPairing | null;
  // The seat with a draw offer pending (snapshot `drawOffer`, sent only while
  // one is), and how many of this seat's own moves remain before it may offer
  // again after a decline (`drawOfferCooldown`, sent only to that seat).
  drawOffer: C | null;
  drawOfferCooldown: number;
  // The server would take this seat's last move back now (snapshot `canUndo`).
  canUndo: boolean;
  // A move was taken back in this game: a win in it earns no level badge.
  usedUndo: boolean;
  // The plies at which a draw was offered (snapshot `drawOfferPlies`), for the
  // move list's "½?" mark.
  drawOfferPlies: ReadonlySet<number>;
};

// Everything a tenant's interaction/setup code needs from the core. Handed to
// setup(ctx) once per bootstrap, after the layout and chrome exist but before
// the socket connects.
export type TenantLiveClientContext<C extends string, V> = {
  state: TenantLiveState<C, V>;
  refs: LiveRefs;
  replay: TenantReplayController<V>;
  chrome: TenantRoomChrome;
  send(payload: unknown): boolean;
  connection(): TenantConnectionState;
  renderAll(): void;
  /** The replay-aware view currently on screen. */
  displayedView(): V | null;
  /** Live (not scrubbed) + seated + this seat's turn. */
  canActNow(): boolean;
  /** The viewer's bottom-of-board colour, after the viewer's own flip. */
  orientation(): C;
};

// Everything a tenant-owned move-list renderer needs from the core. `moves`
// is the (fog-redacted) move-event slice of the event log this client holds.
export type TenantMoveListRenderContext<C extends string, M> = {
  refs: LiveRefs;
  moves: readonly TenantMovePlayed<C, M>[];
  /** Scrubbed ply for the active-move highlight, or null when live. */
  activePly: number | null;
  latestPly: number;
  isLive: boolean;
  /** Scrub to a ply (the latest ply returns to live) and re-render the room. */
  jumpToPly(ply: number): void;
  /** Whether this client holds a snapshot for the ply, so a jump lands on it. */
  hasPly(ply: number): boolean;
};

export type TenantMoveListConfig<C extends string, M, V = unknown> = {
  /** Class list for each move row (e.g. 'move-row xiangqi-move-row'). */
  rowClass: string;
  /** Class prefix for the number/cell spans (e.g. 'xiangqi-move-row'). */
  cellPrefix: string;
  /** Extra class applied once to the <ol> host, if any. */
  listClass?: string;
  /** Fog tenants mask redacted plies and trim the list to the scrubbed ply. */
  masked: boolean;
  /**
   * Row window during a replay scrub: 'visible' trims to the scrubbed ply,
   * 'all' keeps every row and only moves the active highlight. Defaults to
   * 'visible' when masked, else 'all'. Dark Xiangqi is masked-but-'all'.
   */
  plyWindow?: 'visible' | 'all';
  notate(move: M): string;
  /**
   * OPTIONAL position-aware labels for a whole line, in ply order from the
   * opening. A notation that names the piece (algebraic, WXF, Chinese) needs
   * the board the move was played on, which `notate` never sees; a tenant
   * that replays its own kernel supplies this and the core uses it for every
   * ply it covers, falling back to `notate` for any it does not. Perfect
   * information tenants only: a fog client holds no true line to replay.
   */
  notateLine?(moves: readonly M[]): string[];
  /**
   * OPTIONAL label from the board after the move: the view this client holds
   * for that ply (its replay snapshot, or the live view for the latest ply),
   * null when it holds none. For a move whose meaning shows only on the
   * board after it (a flip names the piece it turned up). The view is one the
   * server already sent this viewer, so a label can never say more than the
   * board did. Used ahead of `notate` for every ply notateLine does not cover.
   */
  notateWithView?(move: M, viewAfter: V | null): string;
  isMoveEvent(event: TenantLiveEvent): event is TenantMovePlayed<C, M>;
  /**
   * OPTIONAL: whether a move in the seat's own colour was the player's choice,
   * for `game_first_move`. Defaults to every move. A tenant whose log carries
   * moves made for the seat (mahjong's automatic draw, the runtime's timeout,
   * an empty hand's automatic pass) excludes them, or a player who opened the
   * table and left would count as having played.
   */
  playedByPlayer?(move: M): boolean;
  /** Optional banner row above the list (e.g. the parachute bounce note). */
  banner?(): { className: string; text: string } | null;
  /**
   * OPTIONAL full replacement for the standard two-column list (e.g.
   * clickable ply-jump buttons). Owns everything inside refs.moveList; the
   * core still renders the replay shell (meta line + scrub buttons) and
   * applies listClass. Tenants without it keep the standard list unchanged.
   */
  render?(ctx: TenantMoveListRenderContext<C, M>): void;
};

export type TenantReplayHistoryConfig<C extends string, V> = {
  /**
   * OPTIONAL replay-history injection: rebuild the full per-ply view list
   * (ply 0 = initial position through the latest ply) from the event log the
   * client already legitimately holds. Runs after every hello/snapshot frame
   * — mount, reconnect, and seq-gap resync all arrive as one of those — so
   * replay stepping works after a reconnect, when only the final view was
   * captured live (#80). The core keeps the server-sent view for the latest
   * ply (kernel replay cannot derive non-move endings like resignation).
   *
   * HIDDEN-INFO INVARIANT: only perfect-information tenants may implement
   * this. The input is the same PlayerView event stream the server already
   * sent this client — nothing new crosses the wire. Fog tenants receive
   * redacted logs (opponent moves are omitted or stripped), CANNOT rebuild,
   * and must stay on incremental capture; never infer hidden state here.
   * One exception: a hidden-info tenant may rebuild a FINISHED room from the
   * truth view the server already serves it (jieqi: live-jieqi-replay-history),
   * returning null for every unfinished view. A second: a LIVE hidden-info
   * room may install the per-ply views the server built for this viewer alone
   * and sent in its hello (`frame.liveHistory`, adoptLiveHistory in
   * variant-tenant/live-history: Fog Xiangqi seats, banqi and Flip Jungle seats
   * and spectators); it adopts them as sent and derives nothing.
   * Return null to keep the captured history (e.g. when an event fails to
   * replay through the kernel).
   */
  rebuild(ctx: {
    events: readonly TenantLiveEvent[];
    view: V;
    state: TenantLiveState<C, V>;
    /**
     * The hello/snapshot frame being applied. A hidden-info tenant reads the
     * viewer's own per-ply views from its hello (`liveHistory`, server-built,
     * only ever this viewer's views); every other frame lacks it.
     */
    frame: TenantLiveFrame<C, V>;
  }): TenantReplaySnapshot<V>[] | null;
};

/**
 * One-shot board-animation intent, drained by the render that follows it:
 *   - 'live': a move event just applied (color = the mover). The move comes
 *     straight from the wire payload, so animating it can never reveal more
 *     than the server already sent this client — the fog-safety invariant is
 *     that tenants ONLY animate from this payload, never from board diffs.
 *   - 'scrub': the replay controller stepped by exactly one ply; prevView is
 *     the previously displayed view (for back-steps, the undone move's view).
 */
export type TenantPendingAnimation<C extends string, V, M> =
  | { kind: 'live'; move: M; color: C }
  | { kind: 'scrub'; direction: 'forward' | 'back'; prevView: V | null };

export type TenantReplayCaptureConfig<V> = {
  /** Stable serialization of everything the viewer can see in this view. */
  positionKey(view: V): string;
  /**
   * The ply to record for a new snapshot. `positionChanged` compares against
   * the previous captured key; `latestPly` is the replay history's current
   * ceiling. Perfect-info tenants typically count move events; fog tenants
   * derive from moveNumber + turn.
   */
  plyForView(
    view: V,
    ctx: { positionChanged: boolean; latestPly: number; events: readonly TenantLiveEvent[] },
  ): number;
};

/**
 * How long the player's own move, shown at the click, waits for the server
 * before the server's board is put back (a server that drops an illegal or
 * out-of-turn move sends no answer at all).
 */
export const OWN_MOVE_TIMEOUT_MS = 5000;

// A move-rejected's reason as move_rejected reports it: the referee's short
// code ('illegal', 'not-your-turn'), never free text or the move itself.
function rejectionReasonCode(reason: unknown): string {
  return typeof reason === 'string' && /^[\w:-]{1,48}$/.test(reason) ? reason : 'unknown';
}

/**
 * Whether the player's own move is drawn at the click (#1397), declared by
 * every live client so a new game cannot forget to decide it.
 *
 *   - 'instant': on a sent `{ type: 'move' }`, the core draws `predict`'s view
 *     at once and the board takes no input until the server answers. The
 *     server's view returns on a 'move-rejected' (or the tenant's own refusal,
 *     `isRefusal`), the status leaving playing, the socket not connected, a new
 *     server position that is not this move, or OWN_MOVE_TIMEOUT_MS with no
 *     answer, which also redials a socket still reading connected. The echo of a move already shown neither animates again nor arms
 *     the finishing glide. `predict` reads only the view the server sent this
 *     seat and returns null for a move whose result the mover cannot know (a
 *     flip, a reveal): that move waits for the server, as before. `moveOf`
 *     names the move to animate at the click (the glide the echo used to
 *     play); without it the move is drawn in place.
 *   - 'server-decided': the server alone knows what a move does here (fog:
 *     what the move reveals). Every move waits for the server's answer.
 */
export type TenantOwnMoveConfig<V, M> =
  | {
      mode: 'instant';
      predict(view: V, payload: unknown): V | null;
      moveOf?(payload: unknown, predicted: V): M | null;
      isRefusal?(message: { type: string; [key: string]: unknown }): boolean;
    }
  | { mode: 'server-decided'; reason: string };

export type TenantLiveClientConfig<C extends string, V extends TenantWebView<C>, M> = {
  tenant: WebVariantTenant<C>;
  /** Required: whether the player's own move shows at the click (TenantOwnMoveConfig). */
  ownMove: TenantOwnMoveConfig<V, M>;
  gameSpecId: string;
  /** Dev fallback room id when the URL carries none (e.g. 'jgl_dev'). */
  defaultRoomId: string;
  /** Board host class (e.g. 'jungle-live-board'); '--disabled' is appended for the off state. */
  boardClass: string;
  playAgainRequestBody(state: TenantLiveState<C, V>): Record<string, unknown>;
  /** Render the board for the displayed (replay-aware) view. */
  renderBoard(refs: LiveRefs, view: V | null): void;
  /**
   * OPTIONAL animation hook, called after renderBoard/renderExtras/move list on
   * every renderAll. `takePendingAnimation()` is one-shot: it returns the move
   * event or single-ply scrub that triggered this render (or null) and drains
   * the channel. Tenants that do not opt in behave byte-identically.
   * May return how long (ms) the animation it started runs: a socket render
   * inside that window waits for it, so a reply that lands at once (a bot)
   * does not redraw the board under the piece mid-turn.
   */
  animateBoard?(
    refs: LiveRefs,
    view: V | null,
    takePendingAnimation: () => TenantPendingAnimation<C, V, M> | null,
    // biome-ignore lint/suspicious/noConfusingVoidType: Existing hooks return void; duration is optional.
  ): number | void;
  /** Between board and move list: hands, promotion pickers, etc. */
  renderExtras?(refs: LiveRefs, view: V | null): void;
  /**
   * OPTIONAL game-over badges (live-finish-badges.ts) for a view that just
   * finished. The rendered board must key its piece slots `[data-piece-square]`.
   */
  finishBadges?(view: V, previous: V | null): FinishBadge[];
  /** Hold the badges back for the board's own finishing animation. */
  finishBadgeDelayMs?: number;
  /** Extra teardown when the tenant flag is off (captures strips, selection). */
  onDisabled?(refs: LiveRefs): void;
  /** Capture tenant snapshot extras from every frame (roomMode, forfeitDeadline...). */
  onFrame?(frame: TenantLiveFrame<C, V>): void;
  /** After a snapshot/event frame applied (sound hooks). */
  onSnapshotApplied?(): void;
  onEventApplied?(): void;
  onServerMessage?(message: { type: string; [key: string]: unknown }): void;
  onRematchState?(message: Record<string, unknown>): void;
  /**
   * A play page's room just opened on the position already on the board (its
   * view, with the room's own id), or could not be opened (null). Only for a
   * tenant that keeps its own drawn-ahead move keyed by the view: re-key it to
   * this view, or drop it.
   */
  onRoomAdopted?(view: V | null): void;
  /** Reset tenant sound state at bootstrap (initLiveSound/resetLiveSoundState already run). */
  resetSounds?(): void;
  /** Reset tenant module state (selection, pending promotion...) at bootstrap. */
  resetState?(): void;
  /** Install interactions and tenant listeners; runs once per bootstrap. */
  setup(ctx: TenantLiveClientContext<C, V>): void;
  /** Viewer's bottom-of-board color. Default: seat, else view.perspective, else colors[0]. */
  orientation?(state: TenantLiveState<C, V>): C;
  /**
   * The board can be turned over (toolbar button + `f`). Opt-in: the board,
   * its animation, material strips and any drop reserve must all read
   * ctx.orientation(); a room whose renderer has no perspective, or whose
   * reserve is bound to the bottom strip, stays off.
   */
  flippable?: boolean;
  moveList: TenantMoveListConfig<C, M, V>;
  replayCapture: TenantReplayCaptureConfig<V>;
  replayHistory?: TenantReplayHistoryConfig<C, V>;
  chrome?: {
    forfeitDeadline?(): number | null;
    roomMode?(): string;
    debugRequested?(): boolean;
    rematchControls?(sendSocket: (payload: unknown) => boolean): HTMLElement | null;
    variantDetail?(): string | null;
  };
  /** Test seam: replaces createTenantSocketClient so tests can feed frames. */
  socketFactory?(options: TenantSocketClientOptions): TenantSocketClient;
};

/**
 * A finished match played back in the room's own layout (a review page), in
 * place of a socket: the room as one hello frame, every ply's view in its
 * liveHistory, already shaped by the server for whoever may read it. The
 * client renders it read-only: no socket, no seat, no room actions, and the
 * clocks are the recorded times at the ply on show.
 */
export type TenantRecording<C extends string, V> = {
  /** The finished room this recording replays (the page URL is not a room URL). */
  room: string;
  /** Mount here instead of #app. */
  root?: HTMLDivElement;
  frame: TenantLiveFrame<C, V>;
  /** Open at this ply instead of the end. */
  initialPly?: number;
  /** Gated caller-owned handoff, retaining the recording at the displayed ply. */
  analysisHref?(ply: number): string;
  /** The recorded clocks after a ply, or null for a match that kept none. */
  clockAt(ply: number): Omit<TenantRecordedClock<C>, 'final'> | null;
};

export type TenantLiveClient<C extends string, V> = {
  /** Connect to the room in the URL, play back a finished match read-only, or
   *  run a play page's board, whose room opens at the first touch. */
  bootstrap(start?: TenantRecording<C, V> | TenantPageRoom): void;
  state: TenantLiveState<C, V>;
  renderAll(): void;
  send(payload: unknown): boolean;
  connection(): TenantConnectionState;
  replay: TenantReplayController<V>;
};

export function createTenantLiveClient<C extends string, V extends TenantWebView<C>, M>(
  config: TenantLiveClientConfig<C, V, M>,
): TenantLiveClient<C, V> {
  const { tenant, moveList } = config;
  // The seat names with engine builds collapsed to the bare brand ("Misty"),
  // before Misty takes the game's name; read only by analytics.
  let seatBrandNames: Partial<Record<C, string>> = {};

  const state: TenantLiveState<C, V> = {
    room: '',
    seat: null,
    view: null,
    clock: null,
    paused: false,
    timeControl: null,
    seats: {},
    seatDisplayNames: {},
    seatProfiles: {},
    connectedSeats: {},
    events: [],
    abortDeadline: null,
    forfeitDeadline: null,
    lobbyMatch: false,
    rated: false,
    pairing: null,
    drawOffer: null,
    drawOfferCooldown: 0,
    canUndo: false,
    usedUndo: false,
    drawOfferPlies: new Set(),
  };

  let socket: TenantSocketClient | null = null;
  let refs: LiveRefs | null = null;
  let lastCapturedView: V | null = null;
  let lastCapturedKey: string | null = null;
  // One-shot animation channel (see TenantPendingAnimation). A live move event
  // stashes here; the next renderAll drains it into the animateBoard hook.
  let pendingLiveAnimation: { move: M; color: C } | null = null;
  // The view the previous renderAll displayed — a scrub back-step animates the
  // move that view carried (its lastMove), which the new view no longer has.
  let lastDisplayedView: V | null = null;
  // Until when the board's last animation runs, and the socket render held for
  // it. The bot replies on a 0ms timer (server-banqi-engine.ts and kin), so its
  // move redrew the board some 30ms into the player's own 280ms flip, and the
  // flip never showed (Brian, 2026-10-30). Only socket renders wait; a click,
  // a scrub or a key renders at once and drops the hold.
  let boardBusyUntil = 0;
  let heldRender: ReturnType<typeof setTimeout> | null = null;
  // An applied frame holds the board unsettled until the render that draws it
  // (#825): the sound hooks run between the two, and the game-over sound waits
  // for the glide that render starts (live-sound.ts playTerminalPlan).
  let releaseFrameSettleHold: (() => void) | null = null;
  function holdUntilDrawn(): void {
    releaseFrameSettleHold ??= holdBoardSettle();
  }
  let lifecycleEffects: LiveLifecycleEffects | null = null;
  let finishBadges: LiveFinishBadges | null = null;
  // The live view before the current one: where a general captured by the
  // finishing move last stood.
  let previousFinishView: V | null = null;

  const replay = createTenantReplayController<V>();

  // The player's own move, drawn at the click (config.ownMove 'instant'): the
  // server position it was played on (`baseKey`, by replayCapture.positionKey)
  // and the view after it. Shown while the server's view is still that
  // position, the game is on and the socket is up (pendingOwnMove).
  let ownMove: {
    gameId: string;
    baseKey: string;
    view: V;
    sentAt: number;
    // Null on a play page until its room is open: the wait is for the server's
    // answer, and there is no server room to answer yet (adoptOwnMove).
    timer: ReturnType<typeof setTimeout> | null;
  } | null = null;

  function dropOwnMove(): void {
    if (ownMove?.timer) clearTimeout(ownMove.timer);
    ownMove = null;
  }

  /** The view after the own move still waiting on the server, or null (dropping
   *  it) once the server's view moved on, the game stopped or the socket went. */
  function pendingOwnMove(): V | null {
    if (!ownMove) return null;
    const view = state.view;
    if (
      !view ||
      view.id !== ownMove.gameId ||
      view.status.type !== 'playing' ||
      connection() !== 'connected' ||
      config.replayCapture.positionKey(view) !== ownMove.baseKey
    ) {
      dropOwnMove();
      return null;
    }
    return ownMove.view;
  }

  function ownMoveTimedOut(entry: NonNullable<typeof ownMove>): () => void {
    return () => {
      if (ownMove !== entry) return;
      dropOwnMove();
      // No answer at all: the server dropped the move, or the reply is
      // stuck behind a socket that has not noticed it is dead. The server
      // answers a move it accepts at once, before any bot reply, so a
      // socket that still reads connected is treated as dead (#1469): it
      // is closed and redialed through the socket client's own reconnect,
      // whose hello resyncs the room. Kept on, every later move timed out
      // the same way. The move is not resent; the player plays it again on
      // the resynced board. Once per timeout, and never for a game that
      // stopped or a socket already down or redialing.
      const view = state.view;
      const forcedReconnect =
        connection() === 'connected' &&
        view !== null &&
        view.id === entry.gameId &&
        view.status.type === 'playing';
      track('move_timed_out', {
        ...(maybeGameSpecAnalyticsProps(config.gameSpecId) ?? {}),
        gameSpecId: config.gameSpecId,
        timeoutMs: OWN_MOVE_TIMEOUT_MS,
        connection: connection(),
        forcedReconnect,
      });
      if (forcedReconnect) socket?.reconnectNow();
      renderAll();
    };
  }

  function startOwnMove(base: V, payload: unknown): void {
    const own = config.ownMove;
    if (own.mode !== 'instant') return;
    let predicted: V | null = null;
    try {
      predicted = own.predict(base, payload);
    } catch {
      predicted = null;
    }
    if (!predicted) return;
    const entry: NonNullable<typeof ownMove> = {
      gameId: base.id,
      baseKey: config.replayCapture.positionKey(base),
      view: predicted,
      sentAt: Date.now(),
      timer: null,
    };
    if (!awaitingRoom) entry.timer = setTimeout(ownMoveTimedOut(entry), OWN_MOVE_TIMEOUT_MS);
    ownMove = entry;
    const seat = state.seat;
    const move = own.moveOf?.(payload, predicted) ?? null;
    if (move && tenant.isColor(seat)) pendingLiveAnimation = { move, color: seat };
  }

  function send(payload: unknown): boolean {
    const isMove = (payload as { type?: unknown } | null)?.type === 'move';
    if (state.paused && isMove) return false;
    // One own move in flight at a time: the board shows it played.
    if (isMove && pendingOwnMove()) return false;
    // A correspondence room holds the move for its own confirm and preview.
    const base =
      isMove &&
      config.ownMove.mode === 'instant' &&
      state.timeControl?.daysPerMove === undefined &&
      canActNow()
        ? state.view
        : null;
    const sent = socket?.send(payload) ?? false;
    if (sent && base) startOwnMove(base, payload);
    return sent;
  }

  function connection(): TenantConnectionState {
    return socket?.connection() ?? 'connecting';
  }

  // The viewer's flip (in memory, per room visit, like the review pages').
  let flipped = false;

  function orientation(): C {
    const base = baseOrientation();
    return flipped && tenant.colors.length === 2 ? tenant.oppositeColor(base) : base;
  }

  function toggleFlip(): void {
    flipped = !flipped;
    renderAll();
  }

  function baseOrientation(): C {
    if (config.orientation) return config.orientation(state);
    if (tenant.isColor(state.seat)) return state.seat;
    const perspective = (state.view as { perspective?: unknown } | null)?.perspective;
    return tenant.isColor(perspective) ? perspective : tenant.colors[0];
  }

  function displayedView(): V | null {
    if (!replay.isLive()) return replay.currentView(state.view);
    return pendingOwnMove() ?? correspondencePreview(state.room, state.view);
  }

  function canActNow(): boolean {
    const view = state.view;
    if (!view || !replay.isLive() || !tenant.isColor(state.seat)) return false;
    // The board takes nothing while the player's own move waits on the server.
    if (pendingOwnMove()) return false;
    if (view.status.type !== 'playing' || state.paused || connection() !== 'connected')
      return false;
    // Tenants that let several seats act at once (mahjong claim windows) answer
    // for themselves; everybody else is strictly alternating.
    if (tenant.seatMayAct) return tenant.seatMayAct(view, state.seat);
    return view.status.turn === state.seat;
  }

  // Mutual-confirm PvP rematch, on for every two-seat tenant (2026-10-14): the
  // server sends the offer flags on a finished PvP room's snapshot and in
  // rematch:state frames, and socket-client follows the redirect. A bot room
  // shows Play again instead (room-chrome), and a table of four has no swap.
  // The bot a PvE room is played against, from its snapshot; room-chrome
  // puts it on a rematch body that names none (withRoomBot).
  let roomPveEngineId: string | null = null;

  const rematch =
    tenant.colors.length === 2
      ? createTenantRematch(tenant.colors as unknown as readonly [C, C], () =>
          tenant.isColor(state.seat) ? state.seat : null,
        )
      : null;

  const chrome = createTenantRoomChrome(tenant, {
    gameSpecId: config.gameSpecId,
    view: () => state.view,
    seat: () => state.seat,
    connectionState: () => connection(),
    closeReason: () => socket?.closeReason() ?? '',
    seatRefusal: () => socket?.seatRefusal?.() ?? '',
    clock: () => state.clock,
    paused: () => state.paused,
    timeControl: () => state.timeControl,
    connectedSeats: () => state.connectedSeats,
    seats: () => state.seats,
    seatDisplayNames: () => state.seatDisplayNames,
    seatProfiles: () => state.seatProfiles,
    abortDeadline: () => state.abortDeadline,
    forfeitDeadline: config.chrome?.forfeitDeadline ?? (() => state.forfeitDeadline),
    roomMode: config.chrome?.roomMode ?? (() => 'pvp'),
    room: () => state.room,
    debugRequested: config.chrome?.debugRequested ?? (() => false),
    isReplayLive: () => replay.isLive(),
    orientation,
    playAgainRequestBody: () => config.playAgainRequestBody(state),
    pveEngineId: () => roomPveEngineId,
    rematchControls:
      config.chrome?.rematchControls ?? ((sendSocket) => rematch?.controls(sendSocket) ?? null),
    lobbyMatch: () => state.lobbyMatch,
    rated: () => state.rated,
    drawOffer: () => state.drawOffer,
    drawOfferCooldown: () => state.drawOfferCooldown,
    canUndo: () => state.canUndo && pendingOwnMove() === null,
    usedUndo: () => state.usedUndo,
    ...(config.chrome?.variantDetail ? { variantDetail: config.chrome.variantDetail } : {}),
    recording: recordingForChrome,
  });

  // The recording on show, if this bootstrap is a playback (see TenantRecording).
  let recording: TenantRecording<C, V> | null = null;

  function recordingForChrome(): TenantChromeRecording<C> | null {
    if (!recording) return null;
    const latest = replay.latestPly();
    const ply = replay.activePly() ?? latest;
    const clock = recording.clockAt(ply);
    return { clock: clock ? { ...clock, final: ply >= latest } : null };
  }

  // ── Frame application ──────────────────────────────────────────────────────

  function applyFrame(frame: TenantLiveFrame<C, V>): void {
    state.seat = frame.seat;
    state.view = frame.state;
    state.clock = frame.clock ?? null;
    state.paused = frame.paused === true;
    state.timeControl = frame.timeControl ?? state.timeControl;
    state.seats = frame.seats ?? state.seats;
    // Kept in lockstep with the names below: a frame that carries one carries
    // the other, so a re-branded name never keeps a stale seat's link.
    state.seatProfiles = frame.seatDisplayNames ? (frame.seatProfiles ?? {}) : state.seatProfiles;
    // Branded on the way in, not at each render site: the room paints these
    // names into the meta card, the clock rows, and the seat labels, and an
    // engine seat should read "Misty Fog Xiangqi" in all three rather than
    // "Misty DXQ 1.1" in whichever one was missed. The bare brand is kept for
    // analytics, whose bot_name must not change with the display name.
    if (frame.seatDisplayNames) {
      seatBrandNames = brandSeatDisplayNames(frame.seatDisplayNames);
      state.seatDisplayNames = brandSeatDisplayNames(
        frame.seatDisplayNames,
        config.gameSpecId,
        state.seatProfiles,
      );
    }
    if (frame.connectedSeats) state.connectedSeats = frame.connectedSeats;
    state.abortDeadline = frame.abortDeadline ?? null;
    // Read here rather than in each tenant's onFrame: the countdown is a room
    // fact, not a variant one, and the three tenants that wired it by hand were
    // the only three rooms that showed it. Xiangqi, jieqi, banqi, jungle and
    // flip jungle warned nobody before their 30 s ran out (#436).
    state.forfeitDeadline =
      typeof frame.forfeitDeadline === 'number' ? frame.forfeitDeadline : null;
    // A room fact like the countdowns, so read here for every tenant. Sticky:
    // a room never stops being a lobby room.
    if (frame.lobbyMatch === true) state.lobbyMatch = true;
    if (typeof frame.rated === 'boolean') state.rated = frame.rated;
    // A room fact, set once at creation; sticky like lobbyMatch.
    if (isRoomPairing(frame.pairing)) state.pairing = frame.pairing;
    // Every frame carries the whole room state, so an absent field means no
    // offer is pending (a move lapsed it, or it was answered).
    const drawOffer = frame.drawOffer as { from?: unknown } | undefined;
    state.drawOffer =
      typeof drawOffer?.from === 'string' && tenant.isColor(drawOffer.from) ? drawOffer.from : null;
    state.canUndo = frame.canUndo === true;
    state.usedUndo = frame.usedUndo === true;
    state.drawOfferCooldown =
      typeof frame.drawOfferCooldown === 'number' ? frame.drawOfferCooldown : 0;
    state.drawOfferPlies = new Set(
      Array.isArray(frame.drawOfferPlies)
        ? frame.drawOfferPlies.filter((ply): ply is number => Number.isInteger(ply))
        : [],
    );
    if (frame.events) state.events = frame.events;
    rematch?.applyFrame(frame.rematch);
    if (typeof frame.pveEngineId === 'string') roomPveEngineId = frame.pveEngineId;
    config.onFrame?.(frame);
  }

  // Replay-history injection (#80): after a hello/snapshot — mount, reconnect,
  // seq-gap resync — the client holds only the latest view, so scrubbing has a
  // single ply. Tenants that can replay their event log through the variant
  // kernel (perfect information only; fog logs are redacted) rebuild the full
  // per-ply history here. Event-appended frames keep the incremental capture
  // path — the server view that rides each event is captured as its ply.
  function rebuildReplayHistory(frame: TenantLiveFrame<C, V>): void {
    const view = state.view;
    if (!config.replayHistory || !view) return;
    const snapshots = config.replayHistory.rebuild({ events: state.events, view, state, frame });
    if (!snapshots || snapshots.length === 0) return;
    // The server-sent view is authoritative for the latest ply: kernel replay
    // cannot derive non-move endings (resignation, timeout, abandonment).
    const rebuilt = [...snapshots];
    const last = rebuilt[rebuilt.length - 1];
    rebuilt[rebuilt.length - 1] = { ply: last.ply, view };
    replay.replaceHistory(rebuilt);
    lastCapturedView = view;
    lastCapturedKey = config.replayCapture.positionKey(view);
  }

  function applyEventFrame(frame: TenantLiveFrame<C, V>): void {
    holdUntilDrawn();
    const events = state.events;
    // Read before the frame lands: whether the board already shows this seat's
    // own move on the position the event is played from.
    const shownOwnMove = pendingOwnMove() !== null;
    applyFrame(frame);
    state.events = events;
    if (frame.event) {
      state.events = [...events, frame.event];
      // Fog safety: the ONLY live-animation source is a move event the server
      // chose to send this client (isMoveEvent gates the shape). Redacted or
      // non-move events never arm the channel, and nothing here diffs boards.
      if (moveList.isMoveEvent(frame.event)) {
        if (shownOwnMove && frame.event.color === state.seat) {
          // The echo of the player's own move: it was drawn (and animated) at
          // the click, so it does not play again.
          dropOwnMove();
          pendingLiveAnimation = null;
        } else {
          pendingLiveAnimation = { move: frame.event.move, color: frame.event.color };
        }
      }
    }
    config.onEventApplied?.();
  }

  // The move that ends a game reaches the room as a snapshot, never an event
  // (ws.ts broadcastEventAppended sends the finished room whole), so without
  // this the final move was the one move that never glided: it just appeared
  // (Brian, 2026-10-30). Armed only on a live playing -> finished step of the
  // same game whose log grew by exactly one move this client had not seen; a
  // reconnect or a log this client saw redacted (fog) does not qualify. A
  // finished room shows everything, so the glide reveals nothing new.
  function armFinishingMove(before: V | null, movesSeen: number): void {
    const view = state.view;
    if (!before || !view || before.id !== view.id) return;
    if (before.status.type !== 'playing' || view.status.type !== 'finished') return;
    if (!replay.isLive()) return;
    const moves = state.events.filter(moveList.isMoveEvent);
    if (moves.length !== movesSeen + 1) return;
    const last = moves[moves.length - 1];
    if (last) pendingLiveAnimation = { move: last.move, color: last.color };
  }

  // Drain both animation sources into the one-shot union the hook consumes.
  // Called once per renderAll so a stale live move can never outlive the render
  // that followed its event (scrubs/reconnects drop it).
  function consumePendingAnimation(prevView: V | null): TenantPendingAnimation<C, V, M> | null {
    const live = pendingLiveAnimation;
    pendingLiveAnimation = null;
    const step = replay.takeLastStep();
    if (step && Math.abs(step.toPly - step.fromPly) === 1) {
      return {
        kind: 'scrub',
        direction: step.toPly > step.fromPly ? 'forward' : 'back',
        prevView,
      };
    }
    if (step) return null; // multi-ply jump: render discretely
    return live ? { kind: 'live', ...live } : null;
  }

  // ── Play page ──────────────────────────────────────────────────────────────

  // The play page this client is mounted on, if any, and whether its board is
  // still the opening position with no room behind it (deferred-room.ts). While
  // it is, nothing that means "a game" may fire: no lifecycle events, no start
  // sound, no tab alerts.
  let pageRoom: TenantPageRoom | null = null;
  let awaitingRoom = false;
  // Set between the room opening and its first hello being applied.
  let adoptingRoom = false;
  let reportedPageStatus = '';

  function ownMoveCount(): number {
    // From the event log the server sent this seat, so a click the server
    // rejected never counts. A seat always receives its own moves, fog included.
    const seat = state.seat;
    return state.events.filter(
      (event) =>
        moveList.isMoveEvent(event) &&
        event.color === seat &&
        (moveList.playedByPlayer?.(event.move) ?? true),
    ).length;
  }

  function reportPageStatus(view: V | null): void {
    if (!pageRoom?.onStatus || awaitingRoom || !view || !tenant.isColor(state.seat)) return;
    const status = view.status.type as PageRoomStatus;
    const moves = ownMoveCount();
    const key = `${view.id}:${status}:${moves}`;
    if (key === reportedPageStatus) return;
    reportedPageStatus = key;
    pageRoom.onStatus(status, moves);
  }

  /** The real room answered: the own move drawn on the opening position now
   *  waits on this room's server, on the same position. */
  function adoptOwnMove(): void {
    const view = state.view;
    if (!view) return;
    if (ownMove && !ownMove.timer) {
      ownMove.gameId = view.id;
      ownMove.baseKey = config.replayCapture.positionKey(view);
      ownMove.sentAt = Date.now();
      ownMove.timer = setTimeout(ownMoveTimedOut(ownMove), OWN_MOVE_TIMEOUT_MS);
    }
    config.onRoomAdopted?.(view);
  }

  function deferredSocket(page: TenantPageRoom): {
    create: (options: TenantSocketClientOptions) => TenantSocketClient;
    get: () => DeferredSocketClient | null;
  } {
    let deferred: DeferredSocketClient | null = null;
    return {
      create: (options) => {
        deferred = createDeferredSocketClient(
          options,
          page,
          config.socketFactory ?? createTenantSocketClient,
          {
            onRoomOpen: (roomId) => {
              awaitingRoom = false;
              adoptingRoom = true;
              state.room = roomId;
              page.onRoomOpen?.(roomId);
            },
            onOpenFailed: (error) => {
              dropOwnMove();
              config.onRoomAdopted?.(null);
              page.onOpenFailed?.(error);
            },
          },
        );
        return deferred;
      },
      get: () => deferred,
    };
  }

  // A room is opened by a touch that means to play: a press of the mouse, a
  // tap. A finger that lands on the board to scroll the page opens nothing.
  function openRoomOnTouch(board: HTMLElement, open: () => void): void {
    board.addEventListener(
      'pointerdown',
      (event) => {
        if (event.pointerType === 'mouse' && event.button === 0) open();
      },
      { capture: true },
    );
    board.addEventListener('click', open, { capture: true });
  }

  // ── Bootstrap ──────────────────────────────────────────────────────────────

  function bootstrap(start?: TenantRecording<C, V> | TenantPageRoom): void {
    const page = start && 'openRoom' in start ? start : null;
    const playback = start && !('openRoom' in start) ? start : null;
    const app = start?.root ?? document.querySelector<HTMLDivElement>('#app');
    if (!app) throw new Error('missing #app');
    recording = playback;
    pageRoom = page;
    awaitingRoom = page !== null && page.room === null;
    adoptingRoom = false;
    reportedPageStatus = '';

    const params = new URLSearchParams(window.location.search);
    const room =
      playback?.room ??
      (page ? (page.room ?? '') : null) ??
      roomIdFromPath(window.location.pathname) ??
      params.get('room') ??
      config.defaultRoomId;
    state.room = room;
    state.paused = false;
    state.forfeitDeadline = null;
    state.abortDeadline = null;
    state.lobbyMatch = false;
    state.rated = false;
    state.pairing = null;
    state.drawOffer = null;
    state.drawOfferCooldown = 0;
    state.canUndo = false;
    state.drawOfferPlies = new Set();
    lastCapturedView = null;
    lastCapturedKey = null;
    pendingLiveAnimation = null;
    dropOwnMove();
    lastDisplayedView = null;
    lifecycleEffects?.destroy();
    lifecycleEffects = null;
    finishBadges?.destroy();
    finishBadges = null;
    previousFinishView = null;
    replay.reset();
    chrome.resetState();
    rematch?.reset();
    roomPveEngineId = null;
    initLiveSound();
    resetLiveSoundState();
    config.resetSounds?.();
    config.resetState?.();

    if (!playback && params.get('reset') === '1') {
      clearSeatTokenForRoom(room);
      params.delete('reset');
      const search = params.toString();
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${search ? `?${search}` : ''}`,
      );
    }

    refs = createLiveLayout(app, { debugRequested: false, roomId: room, embedded: page !== null });
    const boardStage = refs.board.closest<HTMLElement>('.board-stage');
    if (!boardStage) throw new Error('missing board stage');
    lifecycleEffects = createLiveLifecycleEffects(boardStage);
    if (config.finishBadges) finishBadges = createLiveFinishBadges(boardStage, refs.board);
    setLiveLayoutGameSpec(app, config.gameSpecId);
    chrome.setRenderTarget(refs, {
      sendSocket: send,
      reconnectNow: () => socket?.connect(),
      reclaimSeat: () => socket?.reclaim(),
    });

    config.setup({
      state,
      refs,
      replay,
      chrome,
      send,
      connection,
      renderAll,
      displayedView,
      canActNow,
      orientation,
    });

    const deferred = page && awaitingRoom ? deferredSocket(page) : null;
    const createSocket = playback
      ? (options: TenantSocketClientOptions) => recordingSource(options, playback.frame)
      : (deferred?.create ?? config.socketFactory ?? createTenantSocketClient);
    socket = createSocket({
      room,
      gameSpecId: () => config.gameSpecId,
      applyHello: (frame) => {
        applyFrame(frame as TenantLiveFrame<C, V>);
        if (adoptingRoom) {
          adoptingRoom = false;
          adoptOwnMove();
        }
        rebuildReplayHistory(frame as TenantLiveFrame<C, V>);
        if (!awaitingRoom) announceLiveRoomSeat(state.room, tenant.isColor(state.seat));
      },
      applySnapshot: (frame) => {
        holdUntilDrawn();
        const before = state.view;
        const movesSeen = state.events.filter(moveList.isMoveEvent).length;
        const shownOwnMove = pendingOwnMove() !== null;
        applyFrame(frame as TenantLiveFrame<C, V>);
        rebuildReplayHistory(frame as TenantLiveFrame<C, V>);
        // A finishing own move the board already shows does not glide again.
        const last = state.events.filter(moveList.isMoveEvent).at(-1);
        if (!(shownOwnMove && last?.color === state.seat)) armFinishingMove(before, movesSeen);
        config.onSnapshotApplied?.();
      },
      applyEvent: (frame) => applyEventFrame(frame as TenantLiveFrame<C, V>),
      onServerMessage: (message) => {
        // The server refused the move: its own board comes back (the socket
        // renders after every message).
        const own = config.ownMove;
        const refused =
          own.mode === 'instant' && ownMove !== null && own.isRefusal?.(message) === true;
        if (message.type === 'move-rejected' || refused) {
          track('move_rejected', {
            ...(maybeGameSpecAnalyticsProps(config.gameSpecId) ?? {}),
            gameSpecId: config.gameSpecId,
            reason:
              message.type === 'move-rejected' ? rejectionReasonCode(message.reason) : message.type,
            rolledBack: ownMove !== null,
            waitedMs: ownMove ? Date.now() - ownMove.sentAt : null,
          });
        }
        if (ownMove && (message.type === 'move-rejected' || refused)) {
          dropOwnMove();
        }
        config.onServerMessage?.(message);
      },
      onRematchState: (message) => {
        rematch?.applyState(message);
        config.onRematchState?.(message);
      },
      render: renderFromSocket,
    });
    // A friend opening a live friend link presses Join before the socket claims
    // the open seat (#1436); every other visit dials once the server says the
    // room is no open invitation. A recording has no seat to claim.
    const dialing = socket;
    const dial = (): void => {
      dialing.connect();
      dialing.startPing();
    };
    if (playback || deferred) dial();
    else void awaitFriendInviteJoin(room).then(dial);
    if (page) {
      const opener = deferred?.get() ?? null;
      if (opener) openRoomOnTouch(refs.board, () => opener.open());
      page.onReady?.({
        open: () => opener?.open(),
        setOpening: (frame) => opener?.setOpening(frame),
        started: () => opener?.started() ?? true,
        abandonUntouched: () => {
          if (awaitingRoom || state.view?.status.type !== 'playing') return;
          if (tenant.isColor(state.seat) && ownMoveCount() === 0) send({ type: 'abort' });
        },
      });
    }
    const initialPly = playback?.initialPly;
    if (typeof initialPly === 'number' && initialPly < replay.latestPly()) {
      replay.jumpToPly(Math.max(0, initialPly));
    }
    window.setInterval(() => {
      chrome.tickClocks();
      chrome.tickCountdowns();
    }, 100);
    document.addEventListener('keydown', (event) => replay.handleKeyboard(event, renderAll));
    if (config.flippable && tenant.colors.length === 2) {
      setReplayFlipHandler(refs.actionSection, toggleFlip);
      document.addEventListener('keydown', (event) => {
        if (!isFlipShortcut(event)) return;
        event.preventDefault();
        toggleFlip();
      });
    }
    // A seated player who scrubbed back and then touches the board wants to
    // play, not to look: return to live before the tenant's click handler runs
    // (capture phase), so the same click can go on to select a piece. This
    // replaces the "Viewing replay / Return to latest" notice, which the room
    // chrome no longer inserts for a seated live game because it moved the rail.
    refs.board.addEventListener(
      'click',
      () => {
        const view = state.view;
        if (!view || replay.isLive() || !tenant.isColor(state.seat)) return;
        if (view.status.type !== 'playing') return;
        replay.jumpToPly(replay.latestPly());
        renderAll();
      },
      { capture: true },
    );
    renderAll();
  }

  // ── Rendering ──────────────────────────────────────────────────────────────

  // The longest a socket render waits: a finish reveal runs about a second.
  const MAX_RENDER_HOLD_MS = 2000;

  function renderFromSocket(): void {
    const wait = Math.min(boardBusyUntil - Date.now(), MAX_RENDER_HOLD_MS);
    if (wait <= 0) {
      renderAll();
      return;
    }
    // Clock and pause feedback must not wait for a board animation to finish.
    chrome.renderClocks();
    chrome.renderBoardStatus();
    if (heldRender) return;
    heldRender = setTimeout(() => {
      heldRender = null;
      boardBusyUntil = 0;
      renderAll();
    }, wait);
  }

  function renderAll(): void {
    // Released before the draw: the settle check is a microtask, so the glide
    // this render starts is registered by the time it runs.
    const releaseSettle = releaseFrameSettleHold;
    releaseFrameSettleHold = null;
    releaseSettle?.();
    if (!refs) return;
    if (heldRender) {
      clearTimeout(heldRender);
      heldRender = null;
    }
    chrome.resetHostPanels();
    chrome.renderMeta();
    chrome.renderClocks();

    const view = state.view;
    captureReplayView(view);
    const displayed = displayedView();
    // The opening position of a play page is no game yet.
    const lifecycleEffect = awaitingRoom ? null : updateLifecycleEffects(view);
    // The game-start sound for every tenant rides the same frame as the start
    // pulse, so a new variant on this client sounds its start with no wiring.
    maybePlayGameStartSound(lifecycleEffect, view?.id);
    if (!awaitingRoom) {
      trackGameLifecycle(view);
      updateTabAlerts(view);
      reportPageStatus(view);
    }
    // Drain the animation channel on EVERY render (even disabled/hook-less
    // paths) so nothing stale carries into a later, unrelated render.
    const pendingAnimation = consumePendingAnimation(lastDisplayedView);
    lastDisplayedView = displayed;
    if (moveList.listClass) refs.moveList.classList.add(moveList.listClass);
    replay.renderShell(refs, renderAll);
    // Recordings may offer a standalone analysis handoff owned by their caller.
    const reviewUrl = tenant.reviewUrl(state.room);
    setReplayAnalysisHref(
      refs.actionSection,
      view?.status.type === 'finished'
        ? recording
          ? (recording.analysisHref?.(replay.activePly() ?? replay.latestPly()) ?? null)
          : reviewUrl
            ? `${reviewUrl}?ply=${replay.activePly() ?? replay.latestPly()}`
            : null
        : null,
      recording?.analysisHref ? t('review.analyseFromHere') : undefined,
    );
    chrome.renderBoardStatus();
    chrome.renderActionStatus();
    chrome.renderGameControls();
    chrome.renderRoomActions();

    if (!tenant.enabled()) {
      refs.board.className = `board ${config.boardClass} ${config.boardClass}--disabled`;
      refs.board.replaceChildren();
      config.onDisabled?.(refs);
      return;
    }

    config.renderBoard(refs, displayed);
    config.renderExtras?.(refs, displayed);
    renderMoveList(refs);
    if (config.animateBoard) {
      let taken: TenantPendingAnimation<C, V, M> | null = pendingAnimation;
      const busyMs = config.animateBoard(refs, displayed, () => {
        const value = taken;
        taken = null;
        return value;
      });
      boardBusyUntil = typeof busyMs === 'number' && busyMs > 0 ? Date.now() + busyMs : 0;
    }
    syncFinishBadges(view, lifecycleEffect);
    renderCorrespondenceRoom(state.room, replay.isLive());
  }

  // The badge names the ending from the view's reason, and a bot that failed to
  // move did not abandon the game.
  function withBotFailure(view: V): V {
    const status = view.status;
    if (status.type !== 'finished') return view;
    const failed = botFailedToMove({
      mode: config.chrome?.roomMode?.() ?? 'pvp',
      status,
      viewerSeat: state.seat,
      seatProfiles: state.seatProfiles,
    });
    return failed ? { ...view, status: { ...status, reason: BOT_FAILURE_TERMINATION } } : view;
  }

  // After the board render so the badges measure the pieces they sit on.
  function syncFinishBadges(view: V | null, effect: string | null): void {
    if (!finishBadges || !config.finishBadges) return;
    const previous = previousFinishView;
    if (view !== previous) previousFinishView = view;
    if (view && effect?.startsWith('finish')) {
      const prior = previous?.id === view.id ? previous : null;
      finishBadges.play(view.id, config.finishBadges(withBotFailure(view), prior), {
        ...(config.finishBadgeDelayMs !== undefined ? { delayMs: config.finishBadgeDelayMs } : {}),
      });
    }
    finishBadges.sync(view?.id ?? null, view?.status.type === 'finished' && replay.isLive());
  }

  // Start/finish funnel for every tenant variant. Until 2026-08-28 this fired
  // only from live-render.ts (the legacy chess stack) and Dark Mini Xiangqi, so
  // banqi, jieqi, xiangqi, fortress, fog xiangqi and jungle emitted no game
  // events at all. Ninety days of `game_started` was 24 events, every one of
  // them fog chess, which reads as "nobody plays the tenant variants" and
  // actually meant "nobody measures them".
  //
  // It lives here rather than in each room module for the same reason the board
  // -coordinates preference got one accessor: N call sites is N chances for the
  // next variant to be the one that misses.
  const lifecycleTracker = createGameLifecycleTracker();
  // Resolved once. The id comes from route config and does not change for the
  // life of a client.
  const lifecycleSpecProps = maybeGameSpecAnalyticsProps(config.gameSpecId);

  function lifecycleStatusType(status: V['status']['type']): GameLifecycleStatusType {
    return status as GameLifecycleStatusType;
  }

  // The seat the viewer is not sitting in. In a bot room that is the engine,
  // collapsed to its bare brand (seatBrandNames, not the game-named display),
  // so the funnel can say which bot a first game was played against.
  function opponentSeatName(): string | null {
    // A spectator has no opponent: without the seat we cannot tell which name
    // is the engine, and guessing would put a human account in bot_name.
    if (state.seat === null || state.seat === 'spectator') return null;
    for (const [color, name] of Object.entries(seatBrandNames)) {
      if (color !== state.seat && typeof name === 'string') return name;
    }
    return null;
  }

  function trackGameLifecycle(view: V | null): void {
    // Scrubbing a replay is not playing, and re-entering a finished room must
    // not re-emit its finish.
    if (!view || !replay.isLive()) return;
    // Wait until the server has identified the viewer. Spectator finishes are
    // labelled explicitly; the shared tracker still excludes spectator starts.
    if (state.seat === null) return;
    const timeControl = state.timeControl ?? state.clock;
    const baseProps = {
      gameId: view.id,
      variant: config.gameSpecId,
      ...(lifecycleSpecProps ?? {}),
      // The room's rated fact (snapshot `rated`, read in applyFrame), so
      // PostHog can count rated starts beside the chess stack's. Null until
      // 2026-10-14, from before the tenant client kept the flag.
      rated: state.rated,
      ...roomModeAnalyticsProps(config.chrome?.roomMode?.() ?? 'pvp', opponentSeatName()),
      ...pairingAnalyticsProps(config.chrome?.roomMode?.() ?? 'pvp', state.pairing),
      initialMs: timeControl?.initialMs ?? null,
      incrementMs: timeControl?.incrementMs ?? null,
      // A correspondence room's time control carries daysPerMove (the server
      // sends the full RoomTimeControl); that, not the pace, makes it one.
      time_class: analyticsTimeClass(timeControl),
      days_per_move: state.timeControl?.daysPerMove ?? null,
    };
    const status = view.status;
    lifecycleTracker.update({
      statusType: lifecycleStatusType(status.type),
      baseProps,
      seat: tenant.isColor(state.seat) ? state.seat : 'spectator',
      outcome:
        status.type === 'finished'
          ? { winner: status.winner, reason: status.reason, moveNumber: view.moveNumber }
          : status.type === 'aborted'
            ? { winner: null, reason: status.reason, moveNumber: view.moveNumber }
            : null,
      ownMoveCount: ownMoveCount(),
      moveNumber: view.moveNumber,
    });
  }

  // A hidden tab's title and notifications (#1436), from the live view (never
  // a replay scrub): a live two-player game only, not correspondence or PvE.
  function updateTabAlerts(view: V | null): void {
    if (!view || !state.room) return;
    const seat = state.seat;
    const roomMode = config.chrome?.roomMode?.() ?? 'pvp';
    const seated =
      tenant.isColor(seat) && roomMode === 'pvp' && state.timeControl?.daysPerMove === undefined;
    roomTabAlerts().update({
      roomId: state.room,
      gameSpecId: config.gameSpecId,
      friendLink: state.pairing === 'friend-link',
      seated,
      opponentPresent: Object.entries(state.connectedSeats).some(
        ([color, connected]) => color !== seat && connected === true,
      ),
      myTurn: view.status.type === 'playing' && view.status.turn === seat,
      finished: view.status.type !== 'playing',
    });
  }

  function updateLifecycleEffects(view: V | null): string | null {
    if (!lifecycleEffects || !view) return null;
    const seated = tenant.isColor(state.seat);
    const opponentConnected =
      seated &&
      Object.entries(state.connectedSeats).some(
        ([color, connected]) => color !== state.seat && connected === true,
      );
    const roomMode = config.chrome?.roomMode?.() ?? 'pvp';
    const ready =
      roomMode !== 'correspondence' &&
      (roomMode !== 'pvp' || view.moveNumber >= 2 || opponentConnected);
    return lifecycleEffects.update({
      gameId: view.id,
      status: view.status.type,
      moveNumber: view.moveNumber,
      ready,
      seated,
      isLive: replay.isLive(),
      seat: seated ? state.seat : null,
      winner: view.status.type === 'finished' ? view.status.winner : null,
    });
  }

  // ── Move list (two-column, first mover left) ───────────────────────────────

  type MoveRow = { fullMove: number } & Partial<Record<C, string>>;

  function renderMoveList(liveRefs: LiveRefs): void {
    const moves = state.events.filter(moveList.isMoveEvent);
    // A tenant-owned renderer (clickable ply-jump lists) replaces the standard
    // two-column list wholesale; the replay shell above it is already rendered.
    if (moveList.render) {
      moveList.render({
        refs: liveRefs,
        moves,
        activePly: replay.activePly(),
        latestPly: replay.latestPly(),
        isLive: replay.isLive(),
        jumpToPly: (ply) => {
          replay.jumpToPly(ply);
          renderAll();
        },
        hasPly: (ply) => replay.hasPly(ply),
      });
      return;
    }
    // Fog tenants trim to the scrubbed ply (a fog replay only shows what had
    // been received by then); perfect-info tenants keep the full list and rely
    // on the active-ply highlight. plyWindow overrides the default coupling.
    const window = moveList.plyWindow ?? (moveList.masked ? 'visible' : 'all');
    const plyCount = window === 'visible' ? replay.visiblePlyCount() : replay.latestPly();
    liveRefs.moveList.replaceChildren();
    const banner = moveList.banner?.();
    if (banner) {
      const item = document.createElement('li');
      item.className = banner.className;
      item.textContent = banner.text;
      liveRefs.moveList.append(item);
    }
    // Zero moves renders an empty list (lichess parity): no placeholder row.
    if (plyCount === 0) return;
    // The highlight marks the ply the board shows. On live (and at the end of
    // a finished game) that is the latest ply: activePly() is null there, so
    // reading it alone left the last move unmarked while every earlier ply
    // was marked when scrubbed to.
    const activePly = replay.activePly() ?? replay.latestPly();
    for (const row of visibleMoveRows(moves, plyCount)) {
      const item = document.createElement('li');
      item.className = moveList.rowClass;
      const number = document.createElement('span');
      number.className = `${moveList.cellPrefix}__number`;
      number.textContent = `${row.fullMove}.`;
      item.append(
        number,
        moveCell(row[tenant.colors[0]], row.fullMove * 2 - 1, activePly, plyCount),
        moveCell(row[tenant.colors[1]], row.fullMove * 2, activePly, plyCount),
      );
      liveRefs.moveList.append(item);
    }
    syncMoveListScroll(liveRefs.moveList, { live: replay.isLive(), plyCount: replay.latestPly() });
  }

  function moveCell(
    text: string | undefined,
    ply: number,
    activePly: number | null,
    plyCount: number,
  ): HTMLElement {
    // A ply within the played range with no notation is a redacted opponent
    // move (fog): render the masked placeholder, never the move.
    const masked = moveList.masked && !text && ply <= plyCount;
    const played = ply <= plyCount;
    // Only a ply this client can actually display is a jump target, matching the
    // chess shell (live-move-list.ts): a masked ply is one the server never sent
    // and an unplayed cell is empty, so offering either as a control would
    // promise a position that does not exist here. Nor is a played ply with no
    // snapshot held: after a cold load a fog client may hold only the live ply,
    // and a jump to a missing ply lands on a later one or on live, a dead click.
    // The jump itself is fog-safe by construction: jumpToPly picks an index in
    // the held snapshot history and never reconstructs a view the server withheld.
    const jumpable = played && !masked && !!text && replay.hasPly(ply);
    const cell = document.createElement(jumpable ? 'button' : 'span');
    cell.className = [
      `${moveList.cellPrefix}__move`,
      jumpable ? 'move-jump' : '',
      masked ? 'masked' : '',
      activePly === ply ? 'active' : '',
    ]
      .filter(Boolean)
      .join(' ');
    cell.textContent = played ? (text ?? '...') : '';
    // A draw was offered after this move (lichess's "½?").
    if (played && state.drawOfferPlies.has(ply)) {
      const mark = document.createElement('span');
      mark.className = 'move-draw-offer';
      mark.title = t('live.drawOffered');
      mark.textContent = '½?';
      cell.append(mark);
    }
    if (cell instanceof HTMLButtonElement) {
      cell.type = 'button';
      cell.title = `Move ${Math.ceil(ply / 2)}`;
      cell.addEventListener('click', () => {
        replay.jumpToPly(ply);
        renderAll();
      });
    }
    return cell;
  }

  function visibleMoveRows(moves: readonly TenantMovePlayed<C, M>[], plyCount: number): MoveRow[] {
    const rows = new Map<number, MoveRow>();
    for (let fullMove = 1; fullMove <= Math.ceil(plyCount / 2); fullMove += 1) {
      rows.set(fullMove, { fullMove } as MoveRow);
    }
    // Line labels are indexed by ply; the events arrive in ply order on a
    // perfect-information tenant, which is the only kind that supplies them.
    const lineLabels = moveList.notateLine?.(moves.map((event) => event.move)) ?? [];
    moves.forEach((event, index) => {
      const ply = eventPly(event, index);
      if (ply > plyCount) return;
      const fullMove = Math.floor((ply - 1) / 2) + 1;
      const row = rows.get(fullMove) ?? ({ fullMove } as MoveRow);
      row[event.color] = (lineLabels[index] ??
        (moveList.notateWithView
          ? moveList.notateWithView(event.move, viewAfterPly(ply, index === moves.length - 1))
          : moveList.notate(event.move))) as MoveRow[C];
      rows.set(fullMove, row);
    });
    return [...rows.values()].sort((a, b) => a.fullMove - b.fullMove);
  }

  // The view after a ply: its replay snapshot, else the live view when the ply
  // is the latest (a move event renders before its own snapshot is captured).
  function viewAfterPly(ply: number, latestMove: boolean): V | null {
    return replay.viewAtPly(ply) ?? (latestMove ? state.view : null);
  }

  function eventPly(event: TenantMovePlayed<C, M>, fallbackIndex: number): number {
    return Number.isInteger(event.ply) && event.ply && event.ply > 0
      ? event.ply
      : fallbackIndex + 1;
  }

  // ── Replay capture ─────────────────────────────────────────────────────────
  // Pushes each distinct received view keyed by its derived ply. Fog clients
  // only ever hold their OWN per-seat views, so scrubbing can never surface
  // hidden state.

  function captureReplayView(view: V | null): void {
    if (!view || view === lastCapturedView) return;
    const key = config.replayCapture.positionKey(view);
    const changed = key !== lastCapturedKey;
    const ply = config.replayCapture.plyForView(view, {
      positionChanged: changed,
      latestPly: replay.latestPly(),
      events: state.events,
    });
    if (!changed && ply <= replay.latestPly()) {
      lastCapturedView = view;
      return;
    }
    replay.push({ ply, view });
    lastCapturedView = view;
    lastCapturedKey = key;
  }

  return { bootstrap, state, renderAll, send, connection, replay };
}

/** Seat names as the room should show them: engine builds collapse to the
 *  brand, and with the game, Misty takes its name ("Misty Banqi Level 4"). */
export function brandSeatDisplayNames<C extends string>(
  names: Partial<Record<C, string>>,
  gameSpecId?: string,
  profiles: Partial<Record<C, ProfileIdentity>> = {},
): Partial<Record<C, string>> {
  const branded: Partial<Record<C, string>> = {};
  for (const [color, name] of Object.entries(names) as [C, string | undefined][]) {
    if (name === undefined) continue;
    branded[color] = seatNameForGame(name, gameSpecId, {
      botId: profiles[color]?.botId ?? null,
      // A seat with no member handle is a bot or a guest. Three Kingdoms
      // engines have no bot profile, so their seats carry neither id;
      // the Misty name pattern (engine seats only) still names them.
      isEngine: !profiles[color]?.handle,
    });
  }
  return branded;
}

/**
 * The socket a recording stands in for: the one hello frame on connect, then
 * nothing. Nothing is sent from a recording, and it never disconnects.
 */
function recordingSource(
  options: TenantSocketClientOptions,
  frame: TenantSocketFrame,
): TenantSocketClient {
  let opened = false;
  return {
    connect() {
      if (opened) return;
      opened = true;
      options.applyHello(frame);
      options.render();
    },
    close() {},
    reconnectNow() {},
    reclaim() {},
    send: () => false,
    startPing() {},
    connection: () => 'connected',
    noticeTier: () => 'none',
    closeReason: () => '',
    clientId: () => '',
    latencyMs: () => null,
    reconnectAttempt: () => 0,
  };
}
