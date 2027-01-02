/**
 * VariantTenant — the Layer-3 live-room tenant contract.
 *
 * Extracted 2026-06-11 from the four sibling live stacks (dark chess, Dark
 * Mini Xiangqi, Dark Xiangqi), whose runtime/events/
 * lifecycle/seat-session/ws files are 70-90% identical. The generic modules in
 * this directory hold that shared plumbing once, parameterized by a tenant:
 *
 *   - the rules module is the type boundary: the runtime only calls the
 *     opaque callbacks under `rules` and `visibility`, and only reads the
 *     structural slice of game state declared by TenantGameStateLike
 *     (status / moveNumber / lastMove). It never constructs variant state
 *     directly — terminal states go through rules.finish / rules.abort.
 *   - per-seat redaction is tenant policy: visibility.clientEventFor decides
 *     which wire events a seat may see (fog tenants hide opponent moves;
 *     perfect-info tenants pass them through) and visibility.viewForClient
 *     builds the seat's PlayerView, including the spectator policy.
 *   - everything color-shaped is keyed by the tenant's `colors` tuple in move
 *     order; the clock arms after the second mover's first move.
 *
 * Reference implementations: dark-xiangqi-tenant.ts (fog) and jieqi-tenant.ts
 * (hidden identity). Migration order and gates:
 * docs-private/variant-generalization-track.md.
 */

import type { AbortReason, RoomPairing, RoomTimeControl } from '@mistboard/game';
import type * as persistence from '../persistence.js';
import type { SeatDecorations } from '../seat-decorations.js';

export type TenantSeat<C extends string> = C | 'spectator';

// The structural slice of variant game status the generic runtime reads.
// Every sibling stack's status union already has this exact shape.
export type TenantGameStatus<C extends string> =
  | { type: 'playing'; turn: C }
  | { type: 'finished'; winner: C | null; reason: string }
  | { type: 'aborted'; reason: AbortReason };

export type TenantGameStateLike<C extends string> = {
  status: TenantGameStatus<C>;
  moveNumber: number;
  lastMove?: unknown;
};

// Terminal reasons the GENERIC runtime itself can produce (clock expiry,
// resign, abandonment). Rules-produced endings (checkmate, king-captured,
// race, ...) never pass through here — they come out of rules.applyMove.
export type TenantEndReason = 'timeout' | 'resignation' | 'abandonment';

// Endings an OUTSIDE referee declared, for games played off-site and imported
// (engine-match-import.ts): a lab referee that adjudicates threefold repetition,
// which the site's own kernels deliberately do not. Never produced by a live
// room; only a tenant that implements rules.adjudicate accepts the event.
export const TENANT_ADJUDICATION_REASONS = ['repetition'] as const;
export type TenantAdjudicationReason = (typeof TENANT_ADJUDICATION_REASONS)[number];

export function isTenantAdjudicationReason(value: unknown): value is TenantAdjudicationReason {
  return (TENANT_ADJUDICATION_REASONS as readonly unknown[]).includes(value);
}

/**
 * Where an IMPORTED game came from, carried on its room-created event and shown
 * on its review page: the event it was played in, and who to credit for the
 * engine that played it. Public (unlike `setup`). A live room never has one.
 */
export type TenantGameOrigin = {
  kind: 'imported';
  /** Event name, e.g. "AB-JChess vs PikaJieQi · 4 s · 2026-09". */
  event: string;
  credit?: {
    /** The credited work as named by its authors, e.g. "AB-JChess". */
    work: string;
    /** Author names exactly as written; the page joins them per locale. */
    authors: string[];
    url?: string;
    /** The authors agreed to the games being published here. */
    permission?: boolean;
  };
  /** The fixed think time per move the source played at (an engine match run
   *  at `go movetime`), in ms. Such a game has no clock, so its pages show this
   *  where a live game shows its time control. */
  movetimeMs?: number;
};

export function isTenantGameOrigin(value: unknown): value is TenantGameOrigin {
  if (typeof value !== 'object' || value === null) return false;
  const origin = value as Record<string, unknown>;
  if (origin.kind !== 'imported' || typeof origin.event !== 'string' || !origin.event) {
    return false;
  }
  if (
    origin.movetimeMs !== undefined &&
    !(
      typeof origin.movetimeMs === 'number' &&
      Number.isInteger(origin.movetimeMs) &&
      origin.movetimeMs > 0
    )
  ) {
    return false;
  }
  if (origin.credit === undefined) return true;
  if (typeof origin.credit !== 'object' || origin.credit === null) return false;
  const credit = origin.credit as Record<string, unknown>;
  return (
    typeof credit.work === 'string' &&
    Array.isArray(credit.authors) &&
    credit.authors.every((author) => typeof author === 'string') &&
    (credit.url === undefined ||
      (typeof credit.url === 'string' && /^https:\/\//.test(credit.url))) &&
    (credit.permission === undefined || typeof credit.permission === 'boolean')
  );
}

/**
 * A move the game will make FOR a seat when a wait runs out, and the absolute
 * time that happens.
 *
 * A mahjong claim window is the case this exists for: after a discard, up to
 * three seats may claim the tile, and the hand cannot continue until each has
 * answered. One player closing their laptop must not hang the table, so silence
 * has to become an answer on a deadline.
 *
 * It is a real move by a real seat, appended as an ordinary move-played event,
 * so a replayed game takes the same path as the live one and a spectator sees
 * why the turn moved.
 */
export type TenantPendingAction<C extends string, M> = { at: number; color: C; move: M };

export type TenantEngineTerminalContext =
  | 'full-history'
  | 'repetition-window'
  | 'repetition-seed'
  | 'fog-observation';

export type TenantClockState<C extends string> = {
  activeColor: C | null;
  incrementMs: number;
  initialMs: number;
  remainingMs: Record<C, number>;
  runningSince: number | null;
  /** The times play stopped with, held through a tenant's clockInterlude and
   *  given back if play goes on. */
  heldMs?: Record<C, number>;
  /** Lag compensation quota left per seat (#1411, LAG_COMPENSATION in
   *  packages/game clocks.ts). Absent until a seat's first credited move. */
  lagQuotaMs?: Partial<Record<C, number>>;
};

export type TenantRoomEvent<C extends string, M, Spec extends string = string> =
  | {
      type: 'room-created';
      at: number;
      roomId: string;
      gameSpecId: Spec;
      creatorPreference?: C | 'random';
      rated?: boolean;
      pveBotId?: string;
      engineBotIds?: Partial<Record<C, string>>;
      internalEngineTest?: import('../internal-engine-test.js').InternalEngineTest;
      timeControl?: RoomTimeControl;
      // Server-secret per-game setup (e.g. a jieqi deal). Produced by
      // rules.createSetup at room creation, persisted here as the replay source
      // of truth, and consumed by rules.createInitialState. Tenants with hidden
      // setup MUST strip this in visibility.clientEventFor — it is never sent to
      // a client. Tenants without createSetup never set it.
      setup?: unknown;
      // Imported games only (engine-match-import.ts): event, credit, movetime.
      origin?: TenantGameOrigin;
      // Created by a lobby match (routes/lobby.ts), not an invite link. Public.
      // Durable so a hydrated room keeps its no-show window and its client copy.
      lobbyMatch?: boolean;
      // How the two people were paired (#1229, room-pairing.ts), PvP only.
      // Public: no ids or identity. Read through tenantRoomPairing.
      pairing?: RoomPairing;
    }
  | { type: 'seat-assigned'; at: number; roomId: string; clientId: string; seat: C }
  // Accepted in event logs only for tenants with wire.acceptsSeatVacated
  // (Dark Xiangqi); clears the seat when the vacating clientId still holds it.
  | { type: 'seat-vacated'; at: number; roomId: string; clientId: string; seat: C }
  | { type: 'clock-started'; at: number; roomId: string; clock: TenantClockState<C> }
  | { type: 'clock-expired'; at: number; roomId: string; color: C; clock: TenantClockState<C> }
  | {
      type: 'move-played';
      at: number;
      roomId: string;
      color: C;
      move: M;
      clock?: TenantClockState<C>;
      /** Network lag credited back to a human mover's clock (#1411). Absent on
       *  engine and timer moves and on every event before lag compensation. */
      lagCreditMs?: number;
    }
  // A move a player took back from a bot (undo.ts). It keeps its row, its seq and
  // what was played, but no longer counts: everything that reads a game's moves
  // asks for move-played, so the log always reads as the game that stands.
  | {
      type: 'move-undone';
      at: number;
      roomId: string;
      color: C;
      move: M;
      clock?: TenantClockState<C>;
      lagCreditMs?: number;
    }
  // The undo itself: who took back how many plies, and the clock play goes on with.
  | {
      type: 'position-restored';
      at: number;
      roomId: string;
      color: C;
      plies: number;
      clock?: TenantClockState<C>;
    }
  | { type: 'seat-resigned'; at: number; roomId: string; color: C; clock?: TenantClockState<C> }
  | {
      type: 'game-aborted';
      at: number;
      roomId: string;
      reason: AbortReason;
      clock?: TenantClockState<C>;
    }
  | { type: 'seat-forfeited'; at: number; roomId: string; color: C; clock?: TenantClockState<C> }
  // An imported game's ending as its own referee declared it, where the kernel
  // would not have ended the game itself (a lab threefold repetition). Written
  // only by the importer; no client message produces it.
  | {
      type: 'game-adjudicated';
      at: number;
      roomId: string;
      winner: C | null;
      reason: TenantAdjudicationReason;
    }
  // A server-authored tournament limit, distinct from a rules draw or an
  // outside referee's verdict. Only tenants with finishTournamentCap accept
  // it. No client command produces it; runners must opt in separately.
  | { type: 'game-tournament-capped'; at: number; roomId: string }
  // Server bookkeeping, never sent to a client (tenantEventsForClient and the
  // live broadcast drop them): the server stopped with this game live, so its
  // clock froze at `at` instead of charging the outage to the side to move.
  // `clock` is the frozen snapshot; `activeColor` is who was on move, which
  // the frozen clock no longer says (a frozen clock and a not-yet-armed one
  // look the same), and the resume needs it to restart the right clock.
  | {
      type: 'clock-paused';
      at: number;
      roomId: string;
      reason: TenantPauseReason;
      activeColor: C | null;
      clock: TenantClockState<C>;
    }
  | {
      type: 'clock-resumed';
      at: number;
      roomId: string;
      reason: TenantResumeReason;
      clock: TenantClockState<C>;
    }
  // Draw offers (#530), PvP only. `color` is the seat that acted: the offerer,
  // the decliner, the accepter. Server-only like the pause pair: the snapshot's
  // drawOffer field is what a client reads, so a fog client is sent the
  // offering seat and nothing else.
  | { type: 'draw-offered'; at: number; roomId: string; color: C }
  | { type: 'draw-declined'; at: number; roomId: string; color: C }
  | { type: 'draw-agreed'; at: number; roomId: string; color: C; clock?: TenantClockState<C> };

// 'shutdown': the server was told to stop. 'orphaned': it died without saying
// so, found on hydration by the gap since the last event.
export type TenantPauseReason = 'shutdown' | 'orphaned';
// 'players-returned': every human seat, or the human on move, is connected
// again. 'grace-elapsed':
// the wait ran out with a seat still empty, and that seat's clock runs.
export type TenantResumeReason = 'players-returned' | 'grace-elapsed';

// Event types that stay on the server: the persisted log keeps them as the
// replay source of truth, and no client (live, reconnect or review) sees them.
export const TENANT_SERVER_ONLY_EVENT_TYPES: ReadonlySet<string> = new Set([
  'clock-paused',
  'clock-resumed',
  'draw-offered',
  'draw-declined',
  'draw-agreed',
  'move-undone',
  'position-restored',
]);

// Wire-side event: move-played gains its 1-based ply so clients can sequence.
export type TenantClientEvent<C extends string, M, Spec extends string = string> =
  | Exclude<TenantRoomEvent<C, M, Spec>, { type: 'move-played' }>
  | (Extract<TenantRoomEvent<C, M, Spec>, { type: 'move-played' }> & { ply: number });

export type TenantProjection<
  C extends string,
  State extends TenantGameStateLike<C>,
  Spec extends string = string,
> = {
  roomId: string;
  creatorPreference?: C | 'random';
  gameSpecId: Spec;
  rated: boolean;
  state: State;
  seats: Partial<Record<C, string>>;
  clock?: TenantClockState<C>;
  timeControl?: RoomTimeControl;
  // Set while the game is paused by a server stop: when it paused and who was
  // on move. Moves are refused and no clock or engine timer runs until a
  // clock-resumed event clears it.
  paused?: { at: number; activeColor: C | null };
  // The pending draw offer, if any: one at a time. Cleared by an answer, by
  // the end of the game, or by the offerer's opponent making a move.
  drawOffer?: { from: C };
  // After a decline, the offerer's own moves left before it may offer again.
  // A seat is absent once its count reaches zero.
  drawCooldown?: Partial<Record<C, number>>;
};

export type TenantClientRef<C extends string> = {
  id?: string;
  seat: TenantSeat<C>;
  displaced: boolean;
};

export type TenantSeatTokenState<C extends string> = {
  clientId: string;
  // See SeatTokenState.deviceId.
  deviceId?: string | null;
  seat: C;
  tokenHash: string;
  userId: string | null;
  userHandle: string | null;
  userDisplayName: string | null;
  issuedAt: Date;
  lastSeenAt: Date;
  revokedAt: Date | null;
} & SeatDecorations;

export type TenantRematchOffer = {
  tokenHash: string;
  userId: string | null;
  at: number;
};

export type TenantRematchPendingRedirect<C extends string> = {
  roomId: string;
  seat: C;
  rawToken: string;
  url: string;
};

export type TenantRematchState<C extends string> = {
  offers: Partial<Record<C, TenantRematchOffer>>;
  finalizedRoomId?: string;
  pendingRedirects?: Partial<Record<C, TenantRematchPendingRedirect<C>>>;
};

// Pregame abort phases: waiting on the first mover's move, then the second's.
// `${C}-1` = the named seat owes their first move. 'unjoined' = the room is
// still missing a seat-holder, so nobody owes a move yet and the pregame
// window has not started; it carries its own, longer deadline.
export type TenantAbortPhase<C extends string> = `${C}-1` | 'unjoined';

export type TenantRuntimeRoom<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  Spec extends string = string,
> = {
  kind: Kind;
  id: string;
  clients: Set<TenantClientRef<C>>;
  events: TenantRoomEvent<C, M, Spec>[];
  projection: TenantProjection<C, State, Spec>;
  gameSpecId: Spec;
  rated: boolean;
  abortTimer: ReturnType<typeof setTimeout> | null;
  abortDeadline: number | null;
  abortPhase: TenantAbortPhase<C> | null;
  // A friend-link room's first-move window (#1436) is silent: its deadline
  // lives here, never in abortDeadline, so no client shows a countdown.
  silentAbortDeadline?: number | null;
  clockTimer: ReturnType<typeof setTimeout> | null;
  forfeitTimer: ReturnType<typeof setTimeout> | null;
  forfeitDeadline: number | null;
  // Fires the tenant's pendingAction. Distinct from the forfeit timer: that one
  // ends the game, this one continues it.
  actionTimer: ReturnType<typeof setTimeout> | null;
  // While paused by a server stop: resumes the clock when the grace window
  // runs out with a seat still empty. Optional so rooms built before pauses
  // existed need no new field; absent reads as no timer.
  resumeTimer?: ReturnType<typeof setTimeout> | null;
  resumeDeadline?: number | null;
  forfeitSeat: C | null;
  // Seats a player has connected to since the room was loaded. Memory-only: a
  // restart forgets it, which errs toward an abort, never toward a loss.
  seatsSeen?: Partial<Record<C, true>>;
  gameEndRecorded: boolean;
  /**
   * Debug artifacts (per-move engine decisions) an engine loop produced before
   * the games row exists. Tenants that omit recordGameStart (xiangqi, dark
   * xiangqi) insert their games row only at game end, and
   * game_debug_artifacts.game_id is a foreign key onto it, so a mid-game write
   * violates the FK (prod, 2026-09-02, every xiangqi PvE ply). The loop queues
   * here and appendTenantEvent flushes right after recordGameEnd succeeds; an
   * aborted room drops the queue, since there is no game to attach it to.
   * Memory-only: a restart mid-game loses the queue, never the game.
   */
  pendingDebugArtifacts?: persistence.GameDebugArtifactInput[];
  pendingWrites: Promise<void>;
  seatTokens: Partial<Record<C, TenantSeatTokenState<C>>>;
  rematch: TenantRematchState<C>;
  // PvE: setTimeout handle for the pending engine move (debounces the scheduler
  // so an engine seat schedules at most one move at a time). The engine SEAT
  // itself is derived from projection.seats (its slot holds an engine clientId),
  // so it survives hydration without a dedicated field.
  engineTimer: ReturnType<typeof setTimeout> | null;
  // PvE: the position a bot owes a move in while its engine process loads. The
  // clock and first-move timers stay off for exactly this state object (#1495),
  // so any event that changes the position arms them again by itself.
  engineLoadingState?: State;
  // Legacy single-engine alias. Seat-aware callers use engineReservationIds;
  // EvE never has a single reservation. Kept current by seat-scoped renewal.
  engineReservationId: string | null;
  // Memory-only worker reservations, keyed by the tenant seat (not engine id:
  // the same executable can play both sides).
  engineReservationIds: Partial<Record<C, string | null>>;
  // Durable bot identities from room-created. Legacy rooms use pveBotId.
  engineBotIds: Partial<Record<C, string>>;
  // PvE: bot profile that requested the engine seat. Hydrated from the initial
  // room-created event; the engine seat itself remains the executable engine id.
  pveBotId: string | null;
};

export type TenantSnapshotClient<C extends string> = {
  id: string;
  seat: TenantSeat<C>;
  solo: boolean;
};

export type VariantTenant<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string = string,
> = {
  kind: Kind;
  gameSpecId: Spec;
  roomIdPrefix: string;
  // Move order, in turn sequence starting from the first mover. Drives seat
  // iteration, summary participant order, rematch color swap, and clock arming
  // (the clock arms once the LAST seat completes the first go-around).
  //
  // Widened from a fixed pair 2026-09-10. Every existing tenant passes two and
  // behaves exactly as before; the array is what lets a four-seat game exist at
  // all. Read positions through firstSeat/lastSeat/seatAfter rather than by
  // index, so a tenant with more than two seats cannot be silently mis-read.
  colors: readonly C[];
  /** A dealt opening may start with a different seat. Its recorded first
   * mover rotates colors into this game's turn order for seats and clocks. */
  firstMover?(state: State): C;
  /**
   * Mutual-confirm PvP rematch (rematch.ts) is ON by default for every tenant:
   * a finished two-seat PvP live room carries the offer flags in its snapshot
   * (tenantRoomOffersRematch) and the ws runtime opens the new room through the
   * registration's lobby factory (rematch-context.ts). A tenant that cannot
   * rematch says why here; variant-tenant-rematch.test.ts holds every
   * registered tenant to one or the other.
   */
  rematch?: { optOut: string };
  /**
   * Start the clock on the very first move rather than after the first
   * go-around.
   *
   * The default waits for every seat to have moved once, which chess wants so a
   * player who has only just opened the tab is not already losing time. It is
   * expressed as a move-number threshold, and that only means "everyone has had
   * a go" where one move is one turn. Set this where it is not.
   */
  armsClockOnFirstMove?: boolean;
  /**
   * Set false where a player sees hidden information before their first move.
   *
   * The default lets the side to move abort until every seat has moved once,
   * which is free in chess because nobody has seen anything yet. Xiangqi
   * mahjong deals each seat its tiles first, so an abort was a free redeal of a
   * bad hand. With false there is no abort from a player, and resigning is open
   * from the first move instead. The pregame timeout still aborts a no-show.
   */
  userAbort?: false;
  /**
   * In a rated game, a seat that has opened the game and lets its first-move
   * window run out loses it, instead of the game aborting. Without this, a
   * player who dislikes the hand they were dealt could wait out the timer for a
   * free redeal. A seat that never connected never saw its deal, so it still
   * aborts; unrated games always abort.
   */
  ratedPregameTimeoutForfeits?: true;
  /**
   * Whose clock runs in this state, or null for nobody's.
   *
   * The default charges the seat whose turn it is and only advances when THAT
   * seat moves, which is right wherever a move is a turn. Mahjong is not that:
   * a claim is played by a seat whose turn it is not, and during a claim window
   * the seat on the clock (the discarder) has nothing left to decide. Without
   * this hook the discarder's clock ran through every window and every claim
   * left the wrong seat highlighted until that seat moved again. A tenant that
   * defines it gets owner-driven accounting: every move charges the seat that
   * was running, then the clock follows the answer here, pausing on null.
   */
  clockOwner?(state: State): C | null;
  /**
   * True in a phase that is not play but still runs on the players' clocks (Go
   * agreeing its dead stones). Needs clockOwner. Moves there are charged but
   * earn no increment and no fresh days, so acting again and again cannot buy
   * time. If play goes on afterwards, both seats get back the times it stopped
   * with, so nobody's play clock can be run down from inside the phase.
   */
  clockInterlude?(state: State): boolean;
  /**
   * When the clockOwner's clock starts running after a move made at `at`: `at`
   * itself unless the tenant holds the owner off the clock for a while (a
   * pause in which the owner cannot answer yet). Only read with clockOwner.
   * The clock is armed from the move but charges nothing before this time.
   * `previous` is the state the move was played on.
   */
  clockRunsFrom?(state: State, at: number, previous: State): number;
  enabled(): boolean;
  // Only meaningful where there are exactly two seats: it answers "who wins if
  // this seat forfeits". A four-seat tenant has no such answer and must supply
  // forfeitWinner instead.
  oppositeColor(color: C): C;
  // Who is awarded the game when `color` times out or abandons. Defaults to
  // oppositeColor, which is right for two seats and undefined for more.
  forfeitWinner?(color: C): C | null;
  rules: {
    // `setup` is the server-secret per-game setup persisted in the room-created
    // event (see TenantRoomEvent.setup). Tenants without hidden setup ignore it.
    createInitialState(roomId: string, setup?: unknown): State;
    // Optional: produce the per-game server-secret setup at room creation. The
    // runtime persists the return value in the room-created event and feeds it
    // back to createInitialState (including on replay). `timeControl` is the
    // room's, so a tenant whose rules differ by pace (xiangqi mahjong in
    // correspondence) can record that in the setup and replay it.
    // `sideChosen` is true when the creator named a seat rather than Random
    // (xiangqi mahjong: the named side decides who deals first). The setup
    // records the outcome, so replay never needs the flag.
    createSetup?(options?: { timeControl?: RoomTimeControl; sideChosen?: boolean }): unknown;
    // Deliberately two parameters. Several tenants pass their kernel's own
    // applyMove straight through, and those already take a third options
    // argument, so a positional `at` here would land in that slot. A tenant
    // that needs the wall-clock (a mahjong claim window deadline) stamps it
    // onto the move in canonicalMove, which runs once on the live path and
    // persists into the event log, so replay reads the same value back.
    applyMove(state: State, move: M): State;
    isLegalMove(state: State, move: M): boolean;
    // Terminal-state constructors: the generic runtime never builds variant
    // status objects itself, so variant status unions stay variant-owned.
    finish(state: State, winner: C, reason: TenantEndReason): State;
    // How the game ends when a seat forfeits and NOBODY is awarded the win.
    // Only reachable for tenants whose forfeitWinner returns null, which means
    // tables of more than two: there is no "the other player" to hand it to.
    // Omitting it on such a tenant makes the forfeit throw rather than guess.
    finishNoWinner?(state: State, reason: TenantEndReason): State;
    // Optional: end the game as an outside referee declared (the game-adjudicated
    // event, imported games only). A tenant without it rejects that event.
    adjudicate?(state: State, winner: C | null, reason: TenantAdjudicationReason): State;
    // Optional: end the game drawn by agreement (an accepted draw offer), with
    // no winner and reason 'agreement'. A tenant without it rejects every draw
    // event, so a table that cannot be drawn this way is never offered one.
    finishDraw?(state: State): State;
    // Optional: a player may take moves back from a bot (undo.ts). Never against
    // a person, and never in a rated game.
    undoAgainstBot?: true;
    // Optional: draw at a server-imposed tournament limit, with reason
    // 'tournament-cap'. A tenant without it rejects game-tournament-capped.
    finishTournamentCap?(state: State): State;
    abort(state: State, reason: AbortReason): State;
    isColor(value: unknown): value is C;
    isMove(value: unknown): value is M;
    // Parse + validate a move out of a raw client `move` message; null rejects.
    // STATE-FREE canonicalization (e.g. coordinate parsing) belongs here.
    // Parse a wire move, or return null. This is the validation boundary: the
    // message arrived as untyped JSON and was cast, not checked.
    moveFromMessage(message: {
      drop?: string;
      from?: string;
      to?: string;
      promotion?: string;
      // Tile games: no squares. See ClientMessage in server-ws-messages.ts.
      action?: string;
      tiles?: string[];
      /** Duck Xiangqi: a turn is a piece move AND a duck placement, sent as one
       *  message so a client that disconnects mid-placement sends nothing. */
      duckTo?: string;
    }): M | null;
    // STATE-DEPENDENT canonicalization: resolve the parsed move to the exact
    // legal-move object to append (e.g. a chess-family tenant re-attaches promotion from
    // the legal-move list). Null rejects. When omitted, the ws move path
    // appends the parsed move after an isLegalMove check instead.
    // `seat` is the mover. Every existing tenant ignores it, because in a
    // strictly alternating game the mover is state.status.turn and the move
    // carries no identity. Mahjong is the exception: a claim arrives from a
    // seat whose turn it is NOT, and applyMove receives only the state and the
    // move, so the seat has to be stamped onto the move here to survive into
    // the event log and back out on replay.
    canonicalMove?(state: State, move: M, seat: C): M | null;
    // A tenant with canonical move timestamps uses the same effective time
    // for the durable event and clock arithmetic. Default: receipt time.
    moveEventAt?(move: M, receivedAt: number): number;
    // May this seat act right now? Defaults to "it is this seat's turn".
    //
    // Mahjong is why this exists. Every other tenant is strictly alternating:
    // the seat to move moves, and anything from anyone else is dropped. A
    // mahjong discard opens a window in which up to three other seats may
    // respond, and whoever wins the window takes the turn out of order.
    //
    // Read through tenantSeatMayAct, never called directly, because BOTH the
    // live move path and the replay projection gate on it. A tenant that
    // widens one and not the other gets a room that plays one game live and a
    // different one on reconnect, which the event log will not reveal because
    // every event in it is individually valid.
    seatMayAct?(state: State, seat: C): boolean;
    // The move to make on this state's behalf if nobody acts, and when.
    // Null when the state is not waiting on anything, which is every state of
    // every strictly alternating tenant, so all of them omit this.
    //
    // Return ONE action that settles the whole wait, not one per silent seat:
    // the runtime applies a single action per firing and then re-arms from the
    // new state, so a hook that settles a four-seat window one seat at a time
    // costs four round trips through the event writer.
    pendingAction?(state: State): TenantPendingAction<C, M> | null;
    /**
     * Replace a real clock expiry with a legal move for the expired seat.
     * Called inside the serialized writer against the current state, never
     * during replay. Null retains the normal timeout loss. The replacement is
     * persisted as move-played and uses ordinary move clock accounting.
     */
    clockExpiryMove?(state: State, color: C, at: number): M | null;
  };
  visibility: {
    // Optional durable delivery frontier. Events at/after this index remain
    // private to this recipient. Snapshots, clocks and reconnect history use
    // the same prefix (plus public non-move bookkeeping); broadcasts release
    // it in an atomic full-log snapshot.
    // undefined keeps the ordinary delta transport (e.g. correspondence).
    clientEventCount?(
      state: State,
      events: readonly TenantRoomEvent<C, M, Spec>[],
      seat: TenantSeat<C>,
    ): number | undefined;
    // Per-seat wire-event redaction. Fog tenants hide opponent moves and
    // foreign seat assignments; perfect-info tenants pass events through.
    // Returning null drops the event for that seat entirely.
    clientEventFor(
      event: TenantRoomEvent<C, M, Spec>,
      seat: TenantSeat<C>,
      ply: number,
      // The log already restricted to this recipient's delivery frontier.
      // Allows a formerly private event to be released with a public action.
      visibleEvents?: readonly TenantRoomEvent<C, M, Spec>[],
    ): TenantClientEvent<C, M, Spec> | null;
    // The seat's redacted view, including the spectator policy. Receives the
    // event log so fog tenants can derive context (e.g. whether the viewer
    // made the latest move) without the runtime inspecting view shape.
    viewForClient(
      state: State,
      client: TenantSnapshotClient<C>,
      events: readonly TenantRoomEvent<C, M, Spec>[],
    ): View;
    // The unredacted board, served to every client once the game is FINISHED
    // (docs-private/spectator-visibility-matrix.md). The runtime decides when,
    // via roomViewPolicy; the tenant only says what truth looks like on the
    // wire, because that shape is variant-specific.
    //
    // Optional, and its absence is fail-closed: a tenant that does not
    // implement it keeps serving viewForClient forever, which is today's
    // no-reveal behaviour. Adding a tenant can therefore fail to open a board,
    // never accidentally open one.
    //
    // Perfect-information tenants do not need it. viewForClient already returns
    // everything for them, and roomViewPolicy('open', …) is 'truth' at every
    // status regardless.
    truthView?(state: State, events: readonly TenantRoomEvent<C, M, Spec>[]): View;
    // A viewer's own per-ply views (ply 0 = the start position, through the
    // current ply) while the game is LIVE: exactly the views viewForClient
    // served that viewer at each ply. Clients of hidden-info tenants cannot
    // rebuild these from their redacted log (a fog seat sees no opponent move;
    // a flip variant's deal is a server secret), so without it a reload could
    // not step back through the game. The runtime sends it only in the hello
    // of a connection to a playing room (tenantLiveHistoryExtras): a seat after
    // its token or account is authenticated, a spectator only when the
    // visibility class shows a live spectator a board at all ('dark' does not).
    // Return [] for a viewer who gets none (a fog tenant's spectator). Never
    // truth, never another seat's view.
    //
    // Optional and fail-closed: a tenant without it sends nothing. Perfect-info
    // tenants do not need it: they rebuild per-ply views from their full log.
    // tenantPerPlyViews (runtime.ts) is the generic builder.
    liveHistory?(
      events: readonly TenantRoomEvent<C, M, Spec>[],
      viewer: TenantSeat<C>,
    ): Array<{ ply: number; view: View }>;
    // Send liveHistory for a FINISHED room too. For a tenant whose finished
    // view still cannot rebuild the game (xiangqi mahjong: the walls are never
    // revealed, only each hand's result), so a reload of a finished match can
    // step back through it. Each ply is still the view this viewer was served
    // live, never truth.
    liveHistoryWhenFinished?: true;
  };
  engine?: {
    // Required declaration of how the live engine preserves history-dependent terminal
    // semantics. Adding an engine tenant without choosing one fails typecheck. Fog engines
    // deliberately receive only their redacted observation stream, never canonical truth.
    terminalContext: TenantEngineTerminalContext;
    isEngineClientId(clientId: string | undefined): boolean;
    displayName(engineId: string): string;
    // External engine-service tenants must reacquire their per-game compute
    // reservation after process hydration. Omit for in-process engines. The
    // engine protocol names the first-mover slot `white`, even for red/black
    // variants, so the tenant owns that mapping explicitly.
    reservationColor?(color: C): 'white' | 'black';
    // Engine BUILD version for this engine id (e.g. '0.2.0'), recorded per game so PvE games
    // are queryable by build. Optional: only the variant-tenant UCI engines whose subject_id
    // is version-less (jieqi/banqi) implement it; returns null for unknown ids.
    engineVersion?(clientId: string | undefined): string | null;
    // Observability tag on engine-seat reservation releases (`<tag>-finished`).
    reservationReleaseTag: string;
  };
  // Wire-format variation points. Each tenant's full snapshot shape (core +
  // extras) is pinned by its golden wire fixture.
  wire?: {
    // Variant-specific snapshot fields spread over the core payload (e.g.
    // DMX adds mode/pveEngineId/rated/forfeitDeadline/rematch; Dark Xiangqi
    // adds nothing).
    snapshotExtras?(
      room: TenantRuntimeRoom<Kind, C, M, State, Spec>,
      client: TenantSnapshotClient<C>,
    ): Record<string, unknown>;
    // Accept seat-vacated events when validating event logs. Off by default
    // so tenants that never emit them keep rejecting them.
    acceptsSeatVacated?: boolean;
    // Additional gameSpecId values accepted in PERSISTED room-created events
    // (pre-rename aliases). Validation-only:
    // new rooms and projections always carry the canonical tenant.gameSpecId.
    legacyGameSpecIds?: readonly string[];
    // When a client move is rejected (failed the legality / canonicalization
    // check), produce a payload to send ONLY back to the mover, or null to stay
    // silent (the default for every existing tenant). Dark Crazyhouse used it
    // for the parachute drop BOUNCE: a drop onto a square that is occupied in
    // truth is rejected, and the mover is told the square is occupied (a probe).
    rejectionFor?(state: State, move: M, seat: TenantSeat<C>): Record<string, unknown> | null;
  };
  persistence: {
    resultForWinner(winner: C | null): persistence.GameResult;
    termination(reason: string): persistence.GameTermination;
    // Full GameSummary override for tenants whose persisted record predates
    // (or deliberately diverges from) the default builder in
    // variant-tenant/events.ts. Omit to use the default.
    buildGameSummary?(room: TenantRuntimeRoom<Kind, C, M, State, Spec>): persistence.GameSummary;
    // Structured-log identity: `<logKindPrefix>_persistence_failure` etc.
    logKindPrefix: string;
    logLabel: string;
  };
};

/**
 * Whether `seat` may act on this state: the one question the live move path and
 * the replay projection must always answer identically.
 *
 * The default is strict alternation, which is what every tenant but mahjong
 * wants. Note it is false for any non-playing status, so callers do not need
 * their own status check to stay safe.
 */
export function tenantSeatMayAct<C extends string, State extends TenantGameStateLike<C>>(
  tenant: { rules: { seatMayAct?(state: State, seat: C): boolean } },
  state: State,
  seat: C,
): boolean {
  if (state.status.type !== 'playing') return false;
  if (tenant.rules.seatMayAct) return tenant.rules.seatMayAct(state, seat);
  return state.status.turn === seat;
}

/** The seat that moves first. Throws rather than returning undefined: a tenant
 *  with no seats is a programming error, not a runtime condition. */
export function firstSeat<C extends string>(tenant: { colors: readonly C[] }): C {
  const seat = tenant.colors[0];
  if (seat === undefined) throw new Error('tenant declares no seats');
  return seat;
}

/** Stable turn order for this recorded deal; never depends on the current turn. */
export function tenantTurnOrder<C extends string, State>(
  tenant: { colors: readonly C[]; firstMover?(state: State): C },
  state: State,
): readonly C[] {
  if (!tenant.firstMover) return tenant.colors;
  const first = tenant.firstMover(state);
  const index = tenant.colors.indexOf(first);
  if (index < 0) throw new Error(`first mover ${first} is not one of this tenant's seats`);
  return [...tenant.colors.slice(index), ...tenant.colors.slice(0, index)];
}

/** The seat that moves last in a go-around. For two seats this is the second
 *  mover, which is what clock arming has always keyed on. */
export function lastSeat<C extends string>(tenant: { colors: readonly C[] }): C {
  const seat = tenant.colors[tenant.colors.length - 1];
  if (seat === undefined) throw new Error('tenant declares no seats');
  return seat;
}

/** The next seat in turn order, wrapping. For two seats this is the opposite. */
export function seatAfter<C extends string>(tenant: { colors: readonly C[] }, seat: C): C {
  const at = tenant.colors.indexOf(seat);
  if (at < 0) throw new Error(`seat ${seat} is not one of this tenant's seats`);
  return tenant.colors[(at + 1) % tenant.colors.length] as C;
}

/**
 * Who is awarded the game when `seat` times out, resigns or abandons.
 *
 * At two seats this is the opposite seat and always has an answer. At more it
 * may not: three players do not collectively "win" because a fourth walked
 * away, and AbortReason is a CHECK-constrained union with no value that fits a
 * mid-game forfeit, so the runtime cannot invent one either. A tenant with more
 * than two seats must therefore answer this itself.
 *
 * Null is a real answer meaning "no winner", and callers must handle it. It is
 * unreachable for every tenant that ships today.
 */
export function forfeitWinnerOf<C extends string>(
  tenant: { colors: readonly C[]; oppositeColor(color: C): C; forfeitWinner?(color: C): C | null },
  seat: C,
): C | null {
  if (tenant.forfeitWinner) return tenant.forfeitWinner(seat);
  if (tenant.colors.length === 2) return tenant.oppositeColor(seat);
  return null;
}

/**
 * Registration-time guard. A tenant with more than two seats that has not said
 * what a forfeit does is a bug that would otherwise surface as a hung game the
 * first time someone's connection dropped - fail at boot instead.
 */
export function assertForfeitPolicy<C extends string>(tenant: {
  kind: string;
  colors: readonly C[];
  forfeitWinner?(color: C): C | null;
}): void {
  if (tenant.colors.length > 2 && !tenant.forfeitWinner) {
    throw new Error(
      `tenant ${tenant.kind} has ${tenant.colors.length} seats and must implement ` +
        'forfeitWinner: oppositeColor has no meaning beyond two seats',
    );
  }
}
