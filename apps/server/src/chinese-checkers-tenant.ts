// Two-player Chinese checkers referee (#1232). The kernel owns legality and the
// all-pieces-home, home-deadline, no-move, repetition and ply-cap endings; the generic runtime
// owns seats, clocks, reconnects and event replay. Bot games are casual; games
// between two signed-in accounts may be rated.
import {
  applyChineseCheckersRoomMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_HOME_DEADLINE_MOVE_DEFAULT,
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersMove,
  type ChineseCheckersPlayerView,
  type ChineseCheckersRoomState,
  type ChineseCheckersRules,
  type ChineseCheckersSide,
  chineseCheckersEngineLevel,
  chineseCheckersEngines,
  createChineseCheckersRoomState,
  getChineseCheckersPlayerView,
  isChineseCheckersEngineId,
  isChineseCheckersPlayableEngineId,
  isChineseCheckersSide,
  parseChineseCheckersMove,
} from '@mistboard/game';
import { CHINESE_CHECKERS_ROOM_ID_PREFIX } from './chinese-checkers-access.js';
import type { GameTermination } from './persistence.js';
import { buildTenantGameSummary } from './variant-tenant/events.js';
import { tenantForfeitDeadlineForClient, tenantPveEngineId } from './variant-tenant/runtime.js';
import type { TenantRoomEvent, TenantRuntimeRoom, VariantTenant } from './variant-tenant/tenant.js';

export type ChineseCheckersEvent = TenantRoomEvent<
  ChineseCheckersSide,
  ChineseCheckersMove,
  typeof CHINESE_CHECKERS_SPEC_ID
>;
export type ChineseCheckersRuntimeRoom = TenantRuntimeRoom<
  'chinese-checkers',
  ChineseCheckersSide,
  ChineseCheckersMove,
  ChineseCheckersRoomState,
  typeof CHINESE_CHECKERS_SPEC_ID
>;

/** Any bot id a room may carry, level 8 included, so recorded games load. */
export function isChineseCheckersEngineClientId(id: string | undefined): boolean {
  return isChineseCheckersEngineId(id);
}

/** The bot ids a new game may be started against (levels 1 to 7). */
export function isChineseCheckersPlayableEngineClientId(id: string | undefined): boolean {
  return isChineseCheckersPlayableEngineId(id);
}

const HOLE_COUNT = CHINESE_CHECKERS_HOLE_COUNT;
const isHole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < HOLE_COUNT;

/** `{from, to}` as hole ids, or one notation string in `to` ("e4-e6"). */
export function chineseCheckersMoveFromMessage(
  message: Record<string, unknown>,
): ChineseCheckersMove | null {
  if (isHole(message.from) && isHole(message.to)) return { from: message.from, to: message.to };
  if (message.from === undefined && typeof message.to === 'string')
    return parseChineseCheckersMove(message.to);
  return null;
}

/** The setup stamp a game is created with and replayed from: the
 *  starting-corner deadline it is played under (null: none) and its win rule.
 *  `winRule` is stamped from 2026-12-04; a stamp without it is a game played
 *  under 'filled-target', the default until then. */
export type ChineseCheckersSetup = {
  readonly homeDeadlineMove: number | null;
  readonly winRule?: ChineseCheckersRules['winRule'];
};

/** The win rule of a game whose stamp does not name one. */
const UNSTAMPED_WIN_RULE: ChineseCheckersRules['winRule'] = 'filled-target';

export function createChineseCheckersSetup(): ChineseCheckersSetup {
  return {
    homeDeadlineMove: CHINESE_CHECKERS_HOME_DEADLINE_MOVE_DEFAULT,
    winRule: CHINESE_CHECKERS_DEFAULT_RULES.winRule,
  };
}

/**
 * The rules a room is played under, from its setup stamp. No stamp (a game
 * created before the deadline existed) replays with the deadline off and the
 * filled-target win, as it was played; a stamp without `winRule` replays under
 * filled-target. A malformed stamp, an unknown win rule included, throws
 * rather than replaying other rules.
 */
export function chineseCheckersRulesFromSetup(setup: unknown): ChineseCheckersRules {
  if (setup === undefined || setup === null)
    return {
      ...CHINESE_CHECKERS_DEFAULT_RULES,
      homeDeadlineMove: null,
      winRule: UNSTAMPED_WIN_RULE,
    };
  const stamp = typeof setup === 'object' ? (setup as Record<string, unknown>) : undefined;
  const deadline = stamp?.homeDeadlineMove;
  if (
    !(
      deadline === null ||
      (typeof deadline === 'number' && Number.isInteger(deadline) && deadline >= 1)
    )
  )
    throw new Error('chinese-checkers: invalid setup');
  const winRule = stamp && 'winRule' in stamp ? stamp.winRule : UNSTAMPED_WIN_RULE;
  if (winRule !== 'filled-target' && winRule !== 'all-pieces-home')
    throw new Error('chinese-checkers: invalid setup');
  return { ...CHINESE_CHECKERS_DEFAULT_RULES, homeDeadlineMove: deadline, winRule };
}

const TERMINATIONS: Record<string, GameTermination> = {
  home: 'race',
  'home-deadline': 'home-deadline',
  'no-moves': 'no-legal-moves',
  repetition: 'repetition',
  'ply-cap': 'draw',
  agreement: 'draw',
  timeout: 'timeout',
  resignation: 'resignation',
  abandonment: 'abandonment',
};

export const chineseCheckersTenant: VariantTenant<
  'chinese-checkers',
  ChineseCheckersSide,
  ChineseCheckersMove,
  ChineseCheckersRoomState,
  ChineseCheckersPlayerView,
  typeof CHINESE_CHECKERS_SPEC_ID
> = {
  kind: 'chinese-checkers',
  gameSpecId: CHINESE_CHECKERS_SPEC_ID,
  roomIdPrefix: CHINESE_CHECKERS_ROOM_ID_PREFIX,
  colors: ['red', 'blue'],
  firstMover: () => 'red',
  // The create and socket doors enforce the flag (chinese-checkers-registration.ts);
  // the runtime itself ships in every build, like Gomoku.
  enabled: () => true,
  oppositeColor: (color) => (color === 'red' ? 'blue' : 'red'),
  // Rematch is on: a bot game never offers (the client's Rematch opens a fresh
  // bot room), and two people rematch into a fresh casual room through the
  // registration's lobby factory.
  rules: {
    createSetup: () => createChineseCheckersSetup(),
    createInitialState: (id, setup) =>
      createChineseCheckersRoomState(id, chineseCheckersRulesFromSetup(setup)),
    applyMove: (state, move) => {
      const next = applyChineseCheckersRoomMove(state, move);
      if (!next.ok)
        throw new Error(`chinese-checkers: illegal move ${move.from}-${move.to} (${next.reason})`);
      return next.state;
    },
    isLegalMove: (state, move) => applyChineseCheckersRoomMove(state, move).ok,
    isColor: isChineseCheckersSide,
    isMove: (value): value is ChineseCheckersMove =>
      typeof value === 'object' &&
      value !== null &&
      isHole((value as Record<string, unknown>).from) &&
      isHole((value as Record<string, unknown>).to),
    moveFromMessage: chineseCheckersMoveFromMessage,
    finish: (state, winner, reason) => ({ ...state, status: { type: 'finished', winner, reason } }),
    finishDraw: (state) => ({
      ...state,
      status: { type: 'finished', winner: null, reason: 'agreement' },
    }),
    abort: (state, reason) => ({ ...state, status: { type: 'aborted', reason } }),
  },
  visibility: {
    clientEventFor: (event, _seat, ply) =>
      event.type === 'move-played' ? { ...event, ply } : event,
    viewForClient: (state, client) =>
      getChineseCheckersPlayerView(
        state,
        isChineseCheckersSide(client.seat) ? client.seat : 'red',
        client.seat === 'spectator',
      ),
  },
  engine: {
    terminalContext: 'full-history',
    isEngineClientId: isChineseCheckersEngineClientId,
    displayName: (id) => {
      const level = chineseCheckersEngineLevel(id);
      if (level === null) throw new Error(`chinese-checkers: unknown engine ${id}`);
      return `Misty Level ${level}`;
    },
    engineVersion: (id) => {
      const level = chineseCheckersEngineLevel(id);
      if (level === null) throw new Error(`chinese-checkers: unknown engine ${id}`);
      // `<engine id>@<version>` of the engine the level table names
      // (packages/game/src/chinese-checkers-engine-registry.ts).
      return chineseCheckersEngines.versionForLevel(level);
    },
    reservationReleaseTag: 'chinese-checkers-bot',
  },
  wire: {
    snapshotExtras: (room, client) => ({
      roomMode: tenantPveEngineId(chineseCheckersTenant, room) ? 'pve' : 'pvp',
      pveEngineId: tenantPveEngineId(chineseCheckersTenant, room),
      rated: room.rated,
      forfeitDeadline: tenantForfeitDeadlineForClient(chineseCheckersTenant, room, client),
    }),
    // Perfect information, so the mover may be told why the referee refused a
    // move; the board shows it as a bubble on the hole.
    rejectionFor: (state, move) => {
      const result = applyChineseCheckersRoomMove(state, move);
      return result.ok
        ? null
        : { type: 'move-rejected', from: move.from, to: move.to, reason: result.reason };
    },
  },
  persistence: {
    resultForWinner: (winner) =>
      winner === 'red' ? 'red-wins' : winner === 'blue' ? 'blue-wins' : 'draw',
    termination: (reason) => {
      const termination = TERMINATIONS[reason];
      if (!termination) throw new Error(`chinese-checkers: unmapped termination ${reason}`);
      return termination;
    },
    buildGameSummary: (room) => buildTenantGameSummary(chineseCheckersTenant, room),
    logKindPrefix: 'chinese_checkers',
    logLabel: 'Chinese Checkers',
  },
};
