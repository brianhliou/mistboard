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
