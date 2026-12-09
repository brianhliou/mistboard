// EvE adapter for two-player Chinese checkers (#1232): data-only. It plays the
// live bot (the same worker search, engine registry and per-ply seed) so scheduled games can be
// collected, but no job carries a rating policy and nothing publishes a ladder.
// The usual anchor (L4 at random+400) does not fit: L1 beats a random mover in
// every game. The level ladder (scripts/chinese-checkers-level-ladder.ts) anchors
// L1 on a greedy one-move-ahead player instead.
import {
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersMove,
  type ChineseCheckersRoomState,
  type ChineseCheckersSide,
  chineseCheckersEngineLevel,
  chineseCheckersKernelState,
  formatChineseCheckersMove,
  getChineseCheckersLegalMoves,
  parseChineseCheckersMove,
} from '@mistboard/game';
import {
  type ChineseCheckersMoveProvider,
  chineseCheckersReplySeed,
  workerMoveProvider,
} from './chinese-checkers-engine.js';
import {
  type ChineseCheckersEvent,
  chineseCheckersTenant,
  createChineseCheckersSetup,
} from './chinese-checkers-tenant.js';
import type { VariantEveAdapter } from './variant-eve.js';
import { replayTenantEvents } from './variant-tenant/runtime.js';

/** Nominal per-move time for EvE jobs. Every level stops on its own node budget;
 * levels 7 and 8, the largest (the same search), take about 1.4-1.7 s a move on
 * the ladder Mac. Level 8 is not offered to players but stays rateable here. */
const EVE_MOVETIME_MS = 1000;

export function createChineseCheckersEveAdapter(
  provider: ChineseCheckersMoveProvider = workerMoveProvider,
): VariantEveAdapter<
  ChineseCheckersSide,
  ChineseCheckersMove,
  ChineseCheckersRoomState,
  typeof CHINESE_CHECKERS_SPEC_ID
> {
  return {
    gameSpecId: CHINESE_CHECKERS_SPEC_ID,
    colors: ['red', 'blue'],
    tenant: chineseCheckersTenant,
    // The same starting-corner deadline stamp as a live room.
    createSetup: () => createChineseCheckersSetup(),
    tierFor: (engineId) =>
      chineseCheckersEngineLevel(engineId) === null
        ? null
        : { id: engineId!, movetimeMs: EVE_MOVETIME_MS },
    legalMoves: (state) =>
      state.status.type === 'playing'
        ? getChineseCheckersLegalMoves(chineseCheckersKernelState(state))
        : [],
    moveToUci: formatChineseCheckersMove,
    legalMoveForUci: (legal, uci) => {
      const parsed = parseChineseCheckersMove(uci);
      if (!parsed) return null;
      return legal.find((move) => move.from === parsed.from && move.to === parsed.to) ?? null;
    },
    search: async (engineId, _history, _opts, context) => {
      const level = chineseCheckersEngineLevel(engineId);
      if (level === null) throw new Error(`chinese-checkers: unknown EvE engine ${engineId}`);
      const replayed = replayTenantEvents(
        chineseCheckersTenant,
        context.events as readonly ChineseCheckersEvent[],
      );
      const { state } = replayed;
      if (state.status.type !== 'playing' || state.status.turn !== context.color)
        throw new Error('chinese-checkers: invalid EvE search turn');
      const move = await provider(state, level, chineseCheckersReplySeed(state.id, state.ply));
      if (move && !chineseCheckersTenant.rules.isLegalMove(state, move))
        throw new Error('chinese-checkers: illegal EvE engine move');
      return { best: move ? formatChineseCheckersMove(move) : null };
    },
  };
}

export const chineseCheckersEveAdapter = createChineseCheckersEveAdapter();
