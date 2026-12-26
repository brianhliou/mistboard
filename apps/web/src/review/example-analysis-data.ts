// The one analysis every signed-out viewer sees as an example (example-analysis.ts):
// the site's stored analysis of a public broadcast game, Meng Fanrui (Red) against
// Wang Yubo (Black), 2026 National Individual Championship, round 8:
// /broadcast/xiangqi/board/2026-national-individual-championship-2026-national-individual-championship-r08-b181zspv
// Copied 2026-12-24 and never fetched. Only the fields the example draws are here.

export const EXAMPLE_ENGINE_ID = 'pikafish-xiangqi-analysis@6';
export const EXAMPLE_DEPTH = 12;

/** Red's centipawns before the first move, then after each ply. No mates. */
export const EXAMPLE_CENTIPAWNS: readonly number[] = [
  21, 15, 17, 15, 24, 17, 21, 15, 13, 10, 14, 6, 12, 19, 17, 0, 0, 0, 0, 0, 8, 0, 0, -5, 30, 22, 27,
  29, 44, 42, 39, 42, 44, 40, 39, 34, 113, 122, 172, 233, 237, 242, 314, 112, 147, 136, 141, 69, 60,
  49, 52, 48, 174, 146, 194, 158, 156, 179, 203, 164, 302, 325, 328, 309, 414, 431,
];

/** The plies where the player found the engine's own move; accuracy counts them. */
export const EXAMPLE_BEST_PLAYED_PLIES: readonly number[] = [
  2, 3, 6, 7, 8, 12, 13, 14, 17, 18, 19, 20, 22, 25, 26, 27, 29, 30, 31, 33, 34, 35, 37, 39, 41, 44,
  45, 46, 48, 50, 51, 53, 55, 56, 57, 58, 61, 62, 65,
];

export const EXAMPLE_PHASES = { middle: 17, end: 51 } as const;

/** The game up to the move the example stops on, Red's blunder on move 22. */
export const EXAMPLE_MOVES =
  'h3e3 h10g8 h1g3 g7g6 i1h1 i10h10 h1h7 b10c8 c4c5 h8i8 h7g7 i8i9 b1c3 d10e9 b3a3 i9g9 g7f7 g8h6 a1b1 a10b10 f7f9 b8b9 f9f6 h6g4 f6g6 g4e3 c1e3 g10e8 g6f6 b9b2 g3f5 b10b3 c3d5 h10h5 d5c7 b3a3 b1b2 a3a4 f5d6 a4d4 d6c8 h5c5 c7b5';
/** What the engine wanted instead of the last move above. */
export const EXAMPLE_BEST_MOVE = 'c7e8';
