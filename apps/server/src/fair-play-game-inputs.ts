// Internal replay adapter. Its output never leaves the summary computation.
import {
  applyGameEvent,
  banqiMoveToEngineUci,
  type ChineseCheckersMove,
  chineseCheckersKernelState,
  crazyhouseXiangqiMoveToUci,
  formatChineseCheckersMove,
  formatGoPoint,
  fortressXiangqiMoveToFsfUci,
  type GameEvent,
  type GameSpecId,
  GO_ROOM_SIZE,
  type GoRoomMove,
  getAtomicXiangqiLegalMoves,
  getBanqiLegalMoves,
  getChineseCheckersLegalMoves,
  getCrazyhouseXiangqiLegalMoves,
  getDuckXiangqiLegalTurns,
  getFFQBanqiLegalMoves,
  getLegalMoves as getFogXiangqiLegalMoves,
  getFortressXiangqiLegalMoves,
  getGoLegalMoves,
  getGomokuLegalMoves,
  getJieqiLegalMoves,
  getJungleFlipLegalMoves,
  getJungleLegalMoves,
  getStandardXiangqiLegalMoves,
  getThreeKingdomsBanqiLegalMoves,
  initialGameProjection,
  jungleFlipMoveToEngineUci,
  jungleMoveToEngineUci,
  maybeGameSpecForId,
  replayGameEvents,
  variantForId,
  xiangqiMoveToFsfUci,
  xiangqiMoveToPikafishUci,
} from '@mistboard/game';
import { atomicXiangqiTenant } from './atomic-xiangqi-tenant.js';
import { banqiTenant } from './banqi-tenant.js';
import { chineseCheckersTenant } from './chinese-checkers-tenant.js';
import { crazyhouseXiangqiTenant } from './crazyhouse-xiangqi-tenant.js';
import { darkXiangqiTenant } from './dark-xiangqi-tenant.js';
import { duckXiangqiAnalysisKey } from './duck-xiangqi-analysis-pv.js';
import { duckXiangqiTenant } from './duck-xiangqi-tenant.js';
import { createMoveTimer } from './fair-play-move-times.js';
import type { FairPlayMove } from './fair-play-summary.js';
import { ffqBanqiTenant } from './ffq-banqi-tenant.js';
import { fortressXiangqiTenant } from './fortress-xiangqi-tenant.js';
import { goTenant } from './go-tenant.js';
import { gomokuTenant } from './gomoku-tenant.js';
import { isInternalEngineTestLog } from './internal-engine-test.js';
import type { JieqiEvent } from './jieqi-runtime.js';
import { jieqiPublicEvents, jieqiTenant } from './jieqi-tenant.js';
import { jungleFlipTenant } from './jungle-flip-tenant.js';
import { jungleTenant } from './jungle-tenant.js';
import { threeKingdomsBanqiTenant } from './three-kingdoms-banqi-tenant.js';
import {
  applyTenantEvent,
  isTenantEventLog,
  replayTenantEvents,
} from './variant-tenant/runtime.js';
import type { TenantGameStateLike, VariantTenant } from './variant-tenant/tenant.js';
import { xiangqiTenant } from './xiangqi-tenant.js';

/** Where a move lands. Landing where the opponent's last move did takes the
 * piece that just moved, which a player sees at once. Placing games never do. */
function destination(move: unknown): unknown {
  return (move as { to?: unknown }).to;
}

function tenantMoves<
  K extends string,
  C extends string,
  M,
  S extends TenantGameStateLike<C>,
  V,
  Spec extends string,
>(
  tenant: VariantTenant<K, C, M, S, V, Spec>,
  events: readonly unknown[],
  roomId: string,
  legal: (state: S) => readonly M[],
  encode: (move: M, state: S) => string,
  // Some logs carry more than plies: Go's scoring phase (marking dead stones,
  // agreeing, playing on) is logged as moves the stored analysis never counted.
  isPly: (move: M) => boolean = () => true,
): FairPlayMove[] | null {
  if (!isTenantEventLog(tenant, events, roomId)) return null;
  if (replayTenantEvents(tenant, events).state.status.type !== 'finished') return null;
  let projection = replayTenantEvents(tenant, events.slice(0, 1));
  const moves: FairPlayMove[] = [];
  const timer = createMoveTimer();
  let last: unknown;
  for (const event of events.slice(1)) {
    const counted = event.type === 'move-played' && isPly(event.move);
    if (event.type === 'move-played' && counted) {
      const { state } = projection;
      const legalMoves = legal(state).map((move) => encode(move, state));
      const uci = encode(event.move, state);
      if (!legalMoves.includes(uci)) return null;
      const to = destination(event.move);
      moves.push({
        color: event.color,
        uci,
        legalMoves,
        spentMs: timer.spent(projection.clock, event.color, event.at),
        takesLastMoved: to !== undefined && to === last,
      });
      last = to;
    }
    projection = applyTenantEvent(tenant, projection, event);
    // After an uncounted action (Go's scoring phase swaps the clocks) the next
    // turn has no start to measure from.
    if (event.type === 'move-played') timer.after(counted ? projection.clock : null);
  }
  return moves;
}

function fogMoves(events: readonly unknown[], roomId: string): FairPlayMove[] | null {
  const log = events as GameEvent[];
  if (log.some((event) => event.roomId !== roomId)) return null;
  const final = replayGameEvents(log);
  if (final.gameSpecId !== 'dark-chess' || final.state.status.type !== 'finished') return null;
  let projection = initialGameProjection(roomId);
  const moves: FairPlayMove[] = [];
  const timer = createMoveTimer();
  let last: unknown;
  const encode = (move: { from: string; to: string; promotion?: string }) =>
    `${move.from}${move.to}${move.promotion ? (move.promotion === 'knight' ? 'n' : move.promotion[0]) : ''}`;
  for (const event of log) {
    if (event.type === 'move-played') {
      const legalMoves = variantForId('dark-chess')
        .getLegalMoves(projection.state, event.color)
        .map(encode);
      const uci = encode(event.move);
      if (!legalMoves.includes(uci)) return null;
      moves.push({
        color: event.color,
        uci,
        legalMoves,
        spentMs: timer.spent(projection.state.clock, event.color, event.at),
        takesLastMoved: event.move.to === last,
      });
      last = event.move.to;
    }
    projection = applyGameEvent(projection, event);
    if (event.type === 'move-played') timer.after(projection.state.clock);
  }
  return moves;
}

const isGoPly = (move: GoRoomMove) => move.type === 'place' || move.type === 'pass';

/** Rated games the engine check cannot read, each with the reason. A rated game
 * is either here or has a case below (fair-play-game-inputs.test.ts). */
export const FAIR_PLAY_UNCHECKED_GAMES: Partial<Record<GameSpecId, string>> = {
  chess: 'no stored whole-game analysis',
  'dark-xiangqi': 'no stored whole-game analysis',
  'ffq-banqi':
    'its review analysis searches each masked view, which the replay here does not read yet',
  'xiangqi-mahjong': 'no stored whole-game analysis',
};

/** Variants the timing scorer never reads, each with the reason, so their seats
 * are counted as excluded rather than as failed replays. */
export const FAIR_PLAY_TIMING_EXCLUDED: Partial<Record<GameSpecId, string>> = {
  'xiangqi-mahjong':
    'a turn is draws, discards and claim decisions on hidden tiles, some settled by the server’s claim window, so no move has one think time',
};

/** Moves for the timing screen only. On top of the engine check's variants it
 * replays two hidden-information games the engine check cannot read, Fog
 * xiangqi and FFQ banqi, from the server's own finished log. Only times, counts
 * of legal replies and move codes come out, and only into the score figures
 * (a median, a spread, a share); no move, deal or view reaches any payload. */
export function fairPlayTimingMovesFromEvents(
  variant: string,
  events: readonly unknown[],
  roomId: string,
): FairPlayMove[] | null {
  if (FAIR_PLAY_TIMING_EXCLUDED[variant as GameSpecId]) return null;
  if (variant !== 'dark-xiangqi' && variant !== 'ffq-banqi') {
    return fairPlayMovesFromEvents(variant, events, roomId);
  }
  if (!events.length || isInternalEngineTestLog(events)) return null;
  try {
    if (variant === 'dark-xiangqi') {
      // Fog xiangqi moves are pseudo-legal (no check filter), as the room plays.
      return tenantMoves(
        darkXiangqiTenant,
        events,
        roomId,
        getFogXiangqiLegalMoves,
        (move) => `${move.from}${move.to}`,
      );
    }
    // The deal is server-secret; never replay with a replacement deal.
    if (!(events[0] as { setup?: unknown }).setup) return null;
    return tenantMoves(
      ffqBanqiTenant,
      events,
      roomId,
      getFFQBanqiLegalMoves,
      (move) => `${move.from}-${move.to}`,
    );
  } catch {
    return null;
  }
}

/** No analysis, unfinished logs and incompatible old rules remain visible as
 * missing/unavailable games. Never substitute another variant or run an engine. */
export function fairPlayMovesFromEvents(
  variant: string,
  events: readonly unknown[],
  roomId: string,
): FairPlayMove[] | null {
  if (!maybeGameSpecForId(variant)) throw new Error(`unknown game spec: ${variant}`);
  if (!events.length || isInternalEngineTestLog(events)) return null;
  try {
    // Hidden-deal games must never create a random replacement deal on replay.
    if (
      ['jieqi', 'banqi', 'jungle-flip', 'three-kingdoms-banqi'].includes(variant) &&
      !(events[0] as { setup?: unknown }).setup
    )
      return null;
    switch (variant) {
      case 'xiangqi':
        return tenantMoves(
          xiangqiTenant,
          events,
          roomId,
          getStandardXiangqiLegalMoves,
          xiangqiMoveToPikafishUci,
        );
      case 'jieqi':
        return tenantMoves(
          jieqiTenant,
          jieqiPublicEvents(events as JieqiEvent[]),
          roomId,
          getJieqiLegalMoves,
          xiangqiMoveToPikafishUci,
        );
      case 'banqi':
        return tenantMoves(banqiTenant, events, roomId, getBanqiLegalMoves, banqiMoveToEngineUci);
      case 'jungle':
        return tenantMoves(
          jungleTenant,
          events,
          roomId,
          getJungleLegalMoves,
          jungleMoveToEngineUci,
        );
      case 'jungle-flip':
        return tenantMoves(
          jungleFlipTenant,
          events,
          roomId,
          getJungleFlipLegalMoves,
          jungleFlipMoveToEngineUci,
        );
      case 'fortress-xiangqi':
        return tenantMoves(
          fortressXiangqiTenant,
          events,
          roomId,
          getFortressXiangqiLegalMoves,
          fortressXiangqiMoveToFsfUci,
        );
      case 'atomic-xiangqi':
        return tenantMoves(
          atomicXiangqiTenant,
          events,
          roomId,
          getAtomicXiangqiLegalMoves,
          xiangqiMoveToFsfUci,
        );
      case 'three-kingdoms-banqi':
        return tenantMoves(
          threeKingdomsBanqiTenant,
          events,
          roomId,
          getThreeKingdomsBanqiLegalMoves,
          (move) => `${move.from}${move.to}`,
        );
      case 'gomoku':
        return tenantMoves(
          gomokuTenant,
          events,
          roomId,
          (state) =>
            state.status.type === 'playing'
              ? getGomokuLegalMoves({ ...state, status: state.status })
              : [],
          (move) => move.to,
        );
      case 'go':
        return tenantMoves(
          goTenant,
          events,
          roomId,
          (state): GoRoomMove[] => getGoLegalMoves(state.go),
          (move) => (move.type === 'place' ? formatGoPoint(move.point, GO_ROOM_SIZE) : 'pass'),
          isGoPly,
        );
      case 'chinese-checkers':
        return tenantMoves(
          chineseCheckersTenant,
          events,
          roomId,
          (state): ChineseCheckersMove[] =>
            getChineseCheckersLegalMoves(chineseCheckersKernelState(state)),
          (move, state) => formatChineseCheckersMove(move, state.rules),
        );
      case 'crazyhouse-xiangqi':
        return tenantMoves(
          crazyhouseXiangqiTenant,
          events,
          roomId,
          getCrazyhouseXiangqiLegalMoves,
          crazyhouseXiangqiMoveToUci,
        );
      case 'duck-xiangqi':
        // A turn is the piece move and the duck's point, as the review stores it.
        return tenantMoves(
          duckXiangqiTenant,
          events,
          roomId,
          getDuckXiangqiLegalTurns,
          duckXiangqiAnalysisKey,
        );
      case 'dark-chess':
        return fogMoves(events, roomId);
      default:
        return null; // Known specs without stored whole-game analysis.
    }
  } catch {
    // Old-rule logs are evidence gaps, never a zero-loss sample.
    return null;
  }
}
