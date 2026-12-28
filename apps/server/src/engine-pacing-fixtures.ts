/** Deterministic calibration fixtures, never player data. See docs/engine-pacing.md. */
import { createHash } from 'node:crypto';
import {
  type ChineseCheckersRoomState,
  chineseCheckersKernelState,
  createFFQBanqiSetup,
  createThreeKingdomsBanqiSetup,
  type GoRoomState,
  getChineseCheckersLegalMoves,
  getFFQBanqiLegalMoves,
  getGoLegalPoints,
  getThreeKingdomsBanqiLegalMoves,
} from '@mistboard/game';
import { chineseCheckersTenant } from './chinese-checkers-tenant.js';
import { PACING_LEGAL_MEDIANS } from './engine-reply-pacing.js';
import { ffqBanqiTenant } from './ffq-banqi-tenant.js';
import { goTenant } from './go-tenant.js';
import { threeKingdomsBanqiTenant } from './three-kingdoms-banqi-tenant.js';
import { playRandomGame, VARIANTS, type VariantSpec } from './variant-postgame-fixtures.js';

export const CALIBRATION_POSITIONS = 200;
export const CALIBRATION_SEEDS = [
  7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22,
] as const;
export const CALIBRATION_PLY_CAP = 80;

export type CalibrationPosition = { key: string; ply: number; legalCount: number };

/** Fail if the corpus is short; never cycle or pad it to meet the quota. */
export function pacingCalibrationFixtures() {
  // Chinese checkers is in VARIANTS for the finished-game seed fixture, where its
  // enumerate returns only a seeded search pick so the game ends with a side
  // home: one game whatever the seed, and a legal count of 1. Calibration needs
  // the full legal list and random play, so it takes the entry below instead.
  // Go is in VARIANTS too, with a list that leaves out a side's own eyes so a random
  // game ends; the bot counts every legal point, so calibration does.
  const ownSpecs = new Set<string>([chineseCheckersTenant.gameSpecId, goTenant.gameSpecId]);
  const specs: VariantSpec[] = [
    ...VARIANTS.filter(
      (spec) =>
        Object.hasOwn(PACING_LEGAL_MEDIANS, spec.tenant.gameSpecId) &&
        !ownSpecs.has(spec.tenant.gameSpecId),
    ),
    {
      tenant: threeKingdomsBanqiTenant,
      enumerate: getThreeKingdomsBanqiLegalMoves,
      makeSetup: createThreeKingdomsBanqiSetup,
    },
    {
      tenant: ffqBanqiTenant,
      enumerate: getFFQBanqiLegalMoves,
      makeSetup: createFFQBanqiSetup,
    },
    // One fixed starting position and the fixed rules stamp a new room carries,
    // no deal: only the random self-play varies.
    {
      tenant: chineseCheckersTenant,
      enumerate: (state: ChineseCheckersRoomState) =>
        getChineseCheckersLegalMoves(chineseCheckersKernelState(state)),
      makeSetup: () => chineseCheckersTenant.rules.createSetup!(),
    },
    {
      tenant: goTenant,
      enumerate: (state: GoRoomState) =>
        getGoLegalPoints(state.go).map((point) => ({ type: 'place' as const, point })),
      makeSetup: () => goTenant.rules.createSetup!(),
    },
  ];
  return specs.map((spec) => {
    const positions: CalibrationPosition[] = [];
    const seen = new Set<string>();
    const games = [];
    for (const seed of CALIBRATION_SEEDS) {
      const game = playRandomGame(spec, seed, CALIBRATION_PLY_CAP);
      games.push({ seed, game });
      // The fixture generator owns the cross-variant opaque state/move types.
      const events = game.events as {
        type: string;
        roomId: string;
        setup?: unknown;
        move?: unknown;
      }[];
      const created = events[0]!;
      let state = spec.tenant.rules.createInitialState(created.roomId, created.setup);
      for (let ply = 0; ply < events.length - 1; ply++) {
        const legal = spec.enumerate(state);
        const key = createHash('sha256')
          // Go keeps its board inside its kernel state.
          .update(JSON.stringify([state.board ?? state.go?.board, state.status.turn]))
          .digest('hex');
        if (!seen.has(key) && positions.length < CALIBRATION_POSITIONS) {
          seen.add(key);
          positions.push({ key, ply, legalCount: legal.length });
        }
        state = spec.tenant.rules.applyMove(state, events[ply + 1]!.move);
      }
      if (positions.length === CALIBRATION_POSITIONS) break;
    }
    if (positions.length !== CALIBRATION_POSITIONS) {
      throw new Error(
        `${spec.tenant.gameSpecId}: only ${positions.length} distinct calibration positions`,
      );
    }
    const counts = positions.map((position) => position.legalCount).sort((a, b) => a - b);
    const median = (counts[99]! + counts[100]!) / 2;
    return {
      variant: spec.tenant.gameSpecId as keyof typeof PACING_LEGAL_MEDIANS,
      positions,
      median,
      games,
    };
  });
}
