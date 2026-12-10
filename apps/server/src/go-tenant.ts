// Go 9x9 referee (#1231). The kernel owns captures, ko, superko and suicide;
// go-room.ts owns the scoring agreement; the generic runtime owns seats,
// clocks, reconnects and event replay. Bot replies come from server-go-bots.ts.
import { classifyGoRepetition } from '@mistboard/board-render';
import {
  applyGoRoomMove,
  canonicalGoRoomMove,
  createGoRoomState,
  formatGoPoint,
  GO_BOT_LEVELS,
  GO_ROOM_SIZE,
  GO_SPEC_ID,
  type GoBotLevel,
  type GoColor,
  type GoPlayerView,
  type GoRoomMove,
  type GoRoomState,
  getGoPlayerView,
  goBotDisplayName,
  goRoomClockExpiryMove,
  goRoomClockOwner,
  goRoomKomiFromSetup,
  goRoomMoveFromMessage,
  goRoomRejection,
  goRoomSeatMayAct,
  goRoomSetup,
  isGoColor,
  isGoRoomMove,
} from '@mistboard/game';
import { GO_ROOM_ID_PREFIX } from './go-access.js';
import { takeGoDeadRead } from './go-dead-stones.js';
import type { GameTermination } from './persistence.js';
import { buildTenantGameSummary } from './variant-tenant/events.js';
import { tenantForfeitDeadlineForClient, tenantPveEngineId } from './variant-tenant/runtime.js';
import type { TenantRoomEvent, TenantRuntimeRoom, VariantTenant } from './variant-tenant/tenant.js';

export type GoEvent = TenantRoomEvent<GoColor, GoRoomMove, typeof GO_SPEC_ID>;
export type GoRuntimeRoom = TenantRuntimeRoom<
  'go',
  GoColor,
  GoRoomMove,
  GoRoomState,
  typeof GO_SPEC_ID
>;

const GO_BOT_ID_PREFIX = 'go-bot-level-';

/** The server-owned bot seat: `go-bot-level-1` to `go-bot-level-8`. */
export function goBotEngineId(level: GoBotLevel): string {
  return `${GO_BOT_ID_PREFIX}${level}`;
}

export function goBotLevelForEngineId(id: string | undefined): GoBotLevel | null {
  if (!id?.startsWith(GO_BOT_ID_PREFIX)) return null;
  const level = Number(id.slice(GO_BOT_ID_PREFIX.length));
  return (GO_BOT_LEVELS as readonly number[]).includes(level) &&
    id === `${GO_BOT_ID_PREFIX}${level}`
    ? (level as GoBotLevel)
    : null;
}

export function isGoEngineClientId(id: string | undefined): boolean {
  return goBotLevelForEngineId(id) !== null;
}

/**
 * The game ply of the `logPly`-th move-played event: the stones and passes up
 * to and including it. Scoring actions (toggle-dead, accept, resume) are logged
 * as move-played events but are not plies; the runtime counts them, and a
 * resumed scoring then numbered every later stone past the board's own ply
 * count, which the move list drops (an empty row where the moves should be).
 */
export function goPly(logPly: number, events: readonly GoEvent[] | undefined): number {
  if (!events) return logPly;
  let seen = 0;
  let ply = 0;
  for (const event of events) {
    if (event.type !== 'move-played') continue;
    seen += 1;
    if (event.move.type === 'place' || event.move.type === 'pass') ply += 1;
    if (seen === logPly) return ply;
  }
  return ply;
}

const TERMINATIONS: Record<string, GameTermination> = {
  score: 'points',
  timeout: 'timeout',
  resignation: 'resignation',
  abandonment: 'abandonment',
};

function moveFromMessage(message: Record<string, unknown>): GoRoomMove | null {
  return goRoomMoveFromMessage(message);
}

export const goTenant: VariantTenant<
  'go',
  GoColor,
  GoRoomMove,
  GoRoomState,
  GoPlayerView,
  typeof GO_SPEC_ID
> = {
  kind: 'go',
  gameSpecId: GO_SPEC_ID,
  roomIdPrefix: GO_ROOM_ID_PREFIX,
  colors: ['black', 'white'],
  // The runtime stays on so finished rooms replay and admins can play with the
  // flag off; who may start or join one is decided at the doors (go-access.ts).
  enabled: () => true,
  oppositeColor: (color) => (color === 'black' ? 'white' : 'black'),
  // Rematch is on: a bot game never offers (the client's Rematch opens a fresh
  // bot room), and two people rematch into a fresh room through the
  // registration's lobby factory, rated only if the game was and still may be.
  // In scoring both seats may toggle, accept or resume. The clock runs for the
  // seat that owes an answer, and running out settles on the server's own count
  // (clockExpiryMove) instead of losing, so sitting on the screen gains nothing.
  // Marking earns no time either, and a resume gives back the play clocks.
  clockOwner: goRoomClockOwner,
  clockInterlude: (state) => state.status.type === 'playing' && state.go.phase === 'scoring',
  rules: {
    // The komi is logged with the room (decided 2026-12-09: 7, so a game can
    // end in a tie), and a log from before then, with no setup, replays at the
    // 7.5 it was played at.
    createSetup: () => goRoomSetup(),
    createInitialState: (id, setup) => createGoRoomState(id, goRoomKomiFromSetup(setup)),
    applyMove: (state, move) => {
      const next = applyGoRoomMove(state, move);
      if (next === state) throw new Error(`go: illegal move ${JSON.stringify(move)}`);
      return next;
    },
    isLegalMove: (state, move) => applyGoRoomMove(state, move) !== state,
    // A pass that ends play stamps the KataGo read held for that position
    // (go-dead-stones.ts: taken before the bot's own pass, or after the first
    // pass between people), never waiting on the engine here; with none held,
    // the estimate.
    canonicalMove: (state, move, seat) =>
      canonicalGoRoomMove(state, move, seat, {
        engineDead: (ended) => takeGoDeadRead(state.id, ended),
      }),
    seatMayAct: goRoomSeatMayAct,
    clockExpiryMove: goRoomClockExpiryMove,
    isColor: isGoColor,
    isMove: isGoRoomMove,
    moveFromMessage,
    finish: (state, winner, reason) => ({ ...state, status: { type: 'finished', winner, reason } }),
    abort: (state, reason) => ({ ...state, status: { type: 'aborted', reason } }),
  },
  visibility: {
    clientEventFor: (event, _seat, ply, visibleEvents) =>
      event.type === 'move-played' ? { ...event, ply: goPly(ply, visibleEvents) } : event,
    viewForClient: (state, client) =>
      getGoPlayerView(
        state,
        isGoColor(client.seat) ? client.seat : 'black',
        client.seat === 'spectator',
      ),
  },
  engine: {
    terminalContext: 'full-history',
    isEngineClientId: isGoEngineClientId,
    displayName: (id) => {
      const level = goBotLevelForEngineId(id);
      if (level === null) throw new Error(`go: unknown engine ${id}`);
      return goBotDisplayName(level);
    },
    reservationReleaseTag: 'go-bot',
  },
  wire: {
    snapshotExtras: (room, client) => ({
      roomMode: tenantPveEngineId(goTenant, room) ? 'pve' : 'pvp',
      pveEngineId: tenantPveEngineId(goTenant, room),
      rated: room.rated,
      forfeitDeadline: tenantForfeitDeadlineForClient(goTenant, room, client),
    }),
    // A refused stone tells its mover why, so the board can say so in a bubble.
    // Ko is split from longer cycles here; the kernel calls both superko.
    rejectionFor: (state, move) => {
      const rejection = goRoomRejection(state, move);
      if (!rejection || move.type !== 'place') return null;
      const { reason, point } = rejection;
      if (reason !== 'suicide' && reason !== 'superko') return null;
      return {
        type: 'go-forbidden',
        point: formatGoPoint(point, GO_ROOM_SIZE),
        reason: reason === 'suicide' ? 'suicide' : classifyGoRepetition(state.go, point),
      };
    },
  },
  persistence: {
    resultForWinner: (winner) =>
      winner === 'black' ? 'black-wins' : winner === 'white' ? 'white-wins' : 'draw',
    termination: (reason) => {
      const termination = TERMINATIONS[reason];
      if (!termination) throw new Error(`go: unmapped termination ${reason}`);
      return termination;
    },
    logKindPrefix: 'go',
    logLabel: 'Go',
    // A scored game logs its toggle-dead, accept and resume actions as
    // move-played events; the game's length is its stones and passes only.
    buildGameSummary: (room) => ({
      ...buildTenantGameSummary(goTenant, room),
      plyCount: goPly(Number.POSITIVE_INFINITY, room.events as readonly GoEvent[]),
    }),
  },
};
