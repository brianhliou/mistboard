// EvE adapter for Go 9x9 (#1231): the in-process bot ladder, levels 1 to 8.
// Data-only: no random floor and no published ratings, so it can play
// scheduled games but nothing ranks it. Each search runs on the Go search
// worker thread, as a live bot reply does. In scoring a bot accepts the
// proposal stamped on the pass that ended play.
import {
  canonicalGoRoomMove,
  formatGoMove,
  GO_ROOM_SIZE,
  GO_SPEC_ID,
  type GoColor,
  type GoRoomMove,
  type GoRoomState,
  getGoLegalMoves,
  goBotSeed,
  goRoomSeed,
  goRoomSetup,
} from '@mistboard/game';
import { searchGoBotMove } from './go-katago-engine.js';
import { type GoEvent, goBotLevelForEngineId, goTenant } from './go-tenant.js';
import type { VariantEveAdapter } from './variant-eve.js';
import { replayTenantEvents } from './variant-tenant/runtime.js';

const GO_EVE_MOVETIME_MS = 2_000;

export function goRoomMoveToUci(move: GoRoomMove): string {
  if (move.type === 'place' || move.type === 'pass') return formatGoMove(move, GO_ROOM_SIZE);
  if (move.type === 'toggle-dead')
    return `toggle-${formatGoMove({ type: 'place', point: move.point }, GO_ROOM_SIZE)}`;
  return move.type;
}

/** The mover's options: stones and pass in play, accepting the table in scoring. */
export function goEveLegalMoves(state: GoRoomState): GoRoomMove[] {
  if (state.status.type !== 'playing') return [];
  if (state.go.phase === 'scoring') {
    // The EvE loop names status.turn as the mover; the accept names its own seat.
    const seat = (['black', 'white'] as const).find((color) => !state.scoring?.accepted[color]);
    return seat ? [{ type: 'accept', by: seat }] : [];
  }
  const turn: GoColor = state.go.turn;
  const moves: GoRoomMove[] = [];
  for (const move of getGoLegalMoves(state.go)) {
    const canonical = canonicalGoRoomMove(state, move, turn);
    if (canonical) moves.push(canonical);
  }
  return moves;
}

export const goEveAdapter: VariantEveAdapter<GoColor, GoRoomMove, GoRoomState, typeof GO_SPEC_ID> =
  {
    gameSpecId: GO_SPEC_ID,
    colors: ['black', 'white'],
    tenant: goTenant,
    // The room's komi, logged as the live rooms log it.
    createSetup: () => goRoomSetup(),
    tierFor: (engineId) =>
      goBotLevelForEngineId(engineId) === null
        ? null
        : { id: engineId as string, movetimeMs: GO_EVE_MOVETIME_MS },
    legalMoves: goEveLegalMoves,
    moveToUci: goRoomMoveToUci,
    legalMoveForUci: (legal, uci) => legal.find((move) => goRoomMoveToUci(move) === uci) ?? null,
    beforeSearch: (state, legal) => (state.go.phase === 'scoring' ? (legal[0] ?? null) : null),
    search: async (engineId, _history, opts, context) => {
      const level = goBotLevelForEngineId(engineId);
      if (level === null) return { best: null };
      const { state } = replayTenantEvents(goTenant, context.events as readonly GoEvent[]);
      const decision = await searchGoBotMove(state.go, {
        level,
        seed: goBotSeed(goRoomSeed(state.id), state.go.moves.length),
        timeMs: opts.movetimeMs,
      });
      // EvE has no resign move; a bot that would resign plays its best try.
      return { best: formatGoMove(decision.move, GO_ROOM_SIZE) };
    },
  };
