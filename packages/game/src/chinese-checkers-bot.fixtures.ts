import type {
  ChineseCheckersBotLevel,
  ChineseCheckersBotLevelConfig,
} from './chinese-checkers-bot.js';

/**
 * The level table before the ladder retune (#1232), frozen for the tests that
 * use bot play to build a corpus or pin a golden: the golden rows were captured
 * on it, and its noise and random moves give the long, varied games those
 * corpora need. The shipped table is CHINESE_CHECKERS_BOT_LEVELS.
 */
export const CHINESE_CHECKERS_PRE_LADDER_LEVELS: Readonly<
  Record<ChineseCheckersBotLevel, ChineseCheckersBotLevelConfig>
> = Object.freeze({
  1: { nodes: 2_000, maxDepth: 1, noise: 70, randomShare: 0.4 },
  2: { nodes: 2_000, maxDepth: 1, noise: 40, randomShare: 0.25 },
  3: { nodes: 2_000, maxDepth: 2, noise: 90, randomShare: 0 },
  4: { nodes: 2_000, maxDepth: 2, noise: 30, randomShare: 0 },
  5: { nodes: 20_000, maxDepth: 3, noise: 120, randomShare: 0 },
  6: { nodes: 40_000, maxDepth: 4, noise: 25, randomShare: 0 },
  7: { nodes: 25_000, maxDepth: 64, noise: 12, randomShare: 0 },
  8: { nodes: 1_000_000, maxDepth: 64, noise: 5, randomShare: 0 },
});

/**
 * The endgame of prod game ccp_1c58bad6-33ed-48c5-a62d-88d205f89ded (level 4 as
 * Red), on the default rules: nine Red marbles in the target and the tenth
 * outside, while Blue's last marble held target hole 39, the west end of the
 * front row. Red walked its straggler away from that hole and shuffled, and
 * lost the race after Blue left it.
 */
export const CC_BLOCKED_HOLE_GAME = Object.freeze({
  /** Red to move at ply 68: the straggler on 38, four steps from 39, which Blue holds. */
  blocked: { text: 'R/RR/RRR/BRRR/4R/6/7/6/5/B1BB/BBB/BB/B r', ply: 68 },
  /** Red to move at ply 70, Blue just out of 39: the straggler on 33, five steps from it. */
  open: { text: 'R/RR/RRR/1RRR/1B3/5R/7/6/5/B1BB/BBB/BB/B r', ply: 70 },
  /** Blue's recorded moves at plies 72, 74, 76 and 78, after `open`. */
  blueReplies: [
    { from: 35, to: 30 },
    { from: 30, to: 23 },
    { from: 23, to: 17 },
    { from: 17, to: 11 },
  ],
  /** The open target hole. */
  hole: 39,
});
