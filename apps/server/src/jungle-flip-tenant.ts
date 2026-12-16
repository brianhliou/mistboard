/**
 * Flip Jungle VariantTenant — 4×4 flip animal chess on the Layer-3 tenant contract,
 * modeled directly on banqi-tenant.ts (symmetric hidden-identity).
 *
 * Like banqi, every occupied square is public (face-down or revealed), so the masked
 * board is identical for both seats and wire events pass through unchanged. The ONE
 * hidden thing is the deal — which face-down tile holds which piece — guarded in two
 * places:
 *   - the per-game DEAL is a server secret. rules.createSetup mints it with a crypto
 *     RNG; the runtime persists it in the room-created event; clientEventFor STRIPS it.
 *   - the board's face-down tiles are redacted by getJungleFlipPlayerView, and
 *     viewForClient delegates to it.
 *
 * C is the SEAT ('red' = first mover); the red seat binds its ink on the opening flip.
 * PvP + PvE: the MistyJungleFlip bot (a redacted-FEN UCI engine) seats via the
 * engine config below, same as banqi.
 */

import { randomInt } from 'node:crypto';
import {
  type AbortReason,
  applyJungleFlipMove,
  createInitialJungleFlipState,
  createJungleFlipDeal,
  getJungleFlipPlayerView,
  isJungleFlipLegalMove,
  JUNGLE_FLIP_SEATS,
  JUNGLE_FLIP_SPEC_ID,
  type JungleFlipDeal,
  type JungleFlipGameEndReason,
  type JungleFlipGameState,
  type JungleFlipMove,
  type JungleFlipPlayerView,
  type JungleFlipSeat,
  type JungleFlipSquare,
  oppositeJungleFlipSeat,
} from '@mistboard/game';
import { jungleFlipEnabled } from './feature-flags.js';
import {
  isJungleFlipEngineClientId,
  jungleFlipEngineDisplayName,
  jungleFlipEngineVersion,
} from './jungle-flip-engine.js';
import type * as persistence from './persistence.js';
import { tenantPerPlyViews, tenantPveEngineId } from './variant-tenant/runtime.js';
import type {
  TenantClientEvent,
  TenantRoomEvent,
  TenantSeat,
  TenantSnapshotClient,
  VariantTenant,
} from './variant-tenant/tenant.js';

export const JUNGLE_FLIP_ROOM_ID_PREFIX = 'jgf_';

export type JungleFlipTenant = VariantTenant<
  'jungle-flip',
  JungleFlipSeat,
  JungleFlipMove,
  JungleFlipGameState,
  JungleFlipPlayerView,
  typeof JUNGLE_FLIP_SPEC_ID
>;

const SQUARE = /^[a-d][1-4]$/;

export function isJungleFlipSquare(value: unknown): value is JungleFlipSquare {
  return typeof value === 'string' && SQUARE.test(value);
}

function isJungleFlipSeat(value: unknown): value is JungleFlipSeat {
  return value === 'red' || value === 'black';
}

function isJungleFlipMove(value: unknown): value is JungleFlipMove {
  if (typeof value !== 'object' || value === null) return false;
  const move = value as Record<string, unknown>;
  // A flip is the self-move from === to; both endpoints must still be squares.
  return isJungleFlipSquare(move.from) && isJungleFlipSquare(move.to);
}

const RNG_RANGE = 2 ** 31;
function cryptoRng(): number {
  return randomInt(0, RNG_RANGE) / RNG_RANGE;
}

function asJungleFlipDeal(setup: unknown): JungleFlipDeal | undefined {
  return Array.isArray(setup) ? (setup as JungleFlipDeal) : undefined;
}

// Identity is hidden, position is not: moves are public to both seats and to a
// spectator (a flip reveals to everyone at once). The only wire redaction is
// stripping the server-secret deal from room-created.
export function jungleFlipClientEventFor(
  event: TenantRoomEvent<JungleFlipSeat, JungleFlipMove, typeof JUNGLE_FLIP_SPEC_ID>,
  _seat: TenantSeat<JungleFlipSeat>,
  ply: number,
): TenantClientEvent<JungleFlipSeat, JungleFlipMove, typeof JUNGLE_FLIP_SPEC_ID> | null {
  if (event.type === 'room-created') {
    if (event.setup === undefined) return event;
    const redacted = { ...event };
    delete redacted.setup;
    return redacted;
  }
  if (event.type === 'move-played') return { ...event, ply };
  return event;
}

export function getJungleFlipClientView(
  state: JungleFlipGameState,
  client: TenantSnapshotClient<JungleFlipSeat>,
): JungleFlipPlayerView {
  // Spectator policy (docs-private/spectator-visibility-matrix.md): symmetric
  // hidden-identity, same as banqi. Either seat's masked view is the public
  // view; only the candidate moves differ per seat, and a spectator plays none.
  if (client.seat === 'spectator') {
    return { ...getJungleFlipPlayerView(state, JUNGLE_FLIP_SEATS[0]), legalMoves: [] };
  }
  return getJungleFlipPlayerView(state, client.seat);
}

// The unredacted board, served to every client once the game is FINISHED
// (docs-private/spectator-visibility-matrix.md). The runtime owns the WHEN via
// roomViewPolicy; this only says what truth looks like on the wire.
//
// Face-down tiles come back with their dealt colour and role. Same reasoning as
// banqi, its symmetric-information sibling: the postgame truth history already
// exposes the whole board once a game ends, so the room is catching up with the
// review page rather than disclosing something new.
export function getJungleFlipTruthView(state: JungleFlipGameState): JungleFlipPlayerView {
  const base = getJungleFlipPlayerView(state, JUNGLE_FLIP_SEATS[0]);
  const board: JungleFlipPlayerView['board'] = {};
  for (const [square, piece] of Object.entries(state.board)) {
    if (!piece) continue;
    board[square as JungleFlipSquare] = {
      color: piece.color,
      role: piece.role,
      faceDown: false,
    };
  }
  return { ...base, board, legalMoves: [] };
}

// Kernel end reason -> persisted GameTermination. Total by construction: adding a
// JungleFlipGameEndReason without a termination is a compile error here.
const JUNGLE_FLIP_TERMINATIONS: Record<JungleFlipGameEndReason, persistence.GameTermination> = {
  stalemate: 'stalemate',
  'no-progress': 'progress-clock',
  repetition: 'repetition',
  'dead-position': 'dead-position',
  timeout: 'timeout',
  resignation: 'resignation',
  abandonment: 'abandonment',
  agreement: 'draw',
  'tournament-cap': 'truncated',
};

export const jungleFlipTenant: JungleFlipTenant = {
  kind: 'jungle-flip',
  gameSpecId: JUNGLE_FLIP_SPEC_ID,
  roomIdPrefix: JUNGLE_FLIP_ROOM_ID_PREFIX,
  colors: JUNGLE_FLIP_SEATS,
  enabled: jungleFlipEnabled,
  oppositeColor: oppositeJungleFlipSeat,
  rules: {
    createInitialState: (roomId, setup) =>
      createInitialJungleFlipState(roomId, asJungleFlipDeal(setup)),
    createSetup: () => createJungleFlipDeal(cryptoRng),
    applyMove: (state, move) => applyJungleFlipMove(state, move),
    isLegalMove: isJungleFlipLegalMove,
    finish: (state, winner, reason) => ({
      ...state,
      status: { type: 'finished', winner, reason },
    }),
    finishDraw: (state) => ({
      ...state,
      status: { type: 'finished', winner: null, reason: 'agreement' },
    }),
    finishTournamentCap: (state) => ({
      ...state,
      status: { type: 'finished', winner: null, reason: 'tournament-cap' },
    }),
    abort: (state, reason: AbortReason) => ({
      ...state,
      status: { type: 'aborted', reason },
    }),
    isColor: isJungleFlipSeat,
    isMove: isJungleFlipMove,
    moveFromMessage: (message) => {
      if (!isJungleFlipSquare(message.from) || !isJungleFlipSquare(message.to)) return null;
      return { from: message.from, to: message.to };
    },
  },
  visibility: {
    clientEventFor: jungleFlipClientEventFor,
    viewForClient: (state, client) => getJungleFlipClientView(state, client),
    truthView: (state) => getJungleFlipTruthView(state),
    // A live room's per-ply views for a reload: the deal is a server secret, so
    // the client cannot replay the log itself. Each ply is viewForClient's own
    // masked view for this viewer (a spectator's is the public board), so no
    // face-down identity crosses the wire that the live room did not already show.
    liveHistory: (events, viewer) => tenantPerPlyViews(jungleFlipTenant, events, viewer),
  },
  // Mark the MistyJungleFlip engine seat as always-present so the disconnect-forfeit
  // logic never forfeits it (a PvE engine has no WS client) and the client stops
  // showing the "Invite opponent" panel for a seated bot. Without this the flip
  // PvE room renders as an open PvP invite even though the engine is playing.
  engine: {
    terminalContext: 'repetition-seed',
    isEngineClientId: isJungleFlipEngineClientId,
    displayName: jungleFlipEngineDisplayName,
    engineVersion: jungleFlipEngineVersion,
    reservationReleaseTag: 'jungle-flip',
  },
  // Surface the room mode + engine id so the client's "Play again" can re-create a
  // PvE game vs the same bot (without these it falls back to a PvP invite).
  wire: {
    snapshotExtras: (room) => {
      const pveEngineId = tenantPveEngineId(jungleFlipTenant, room);
      return pveEngineId === null ? { roomMode: 'pvp' } : { roomMode: 'pve', pveEngineId };
    },
  },
  persistence: {
    resultForWinner: (winner: JungleFlipSeat | null): persistence.GameResult => {
      if (winner === 'red') return 'red-wins';
      if (winner === 'black') return 'black-wins';
      return 'draw';
    },
    // A total map over the kernel's end reasons. It must stay total: a value missing
    // from the games_termination_check allowlist fails the whole recordGameEnd
    // transaction, so the games row AND its participants roll back and the finished
    // game ends up with no row at all -- the postgame API 404s and the game is absent
    // from profile lists. The old code cast the raw reason instead, which is how
    // 'dead-position' reached production without an allowlist entry.
    termination: (reason: string): persistence.GameTermination =>
      JUNGLE_FLIP_TERMINATIONS[reason as JungleFlipGameEndReason] ?? 'draw',
    logKindPrefix: 'jungle_flip',
    logLabel: 'Flip Jungle',
  },
};
