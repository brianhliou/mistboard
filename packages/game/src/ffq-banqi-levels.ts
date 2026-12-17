/**
 * Fanfanqi's (FFQ banqi) bot ladder, shared by the server tier table and the
 * web picker (#1331). Seven classical levels, as banqi, Three Kingdoms Banqi
 * and Flip Jungle: level 7 is the strongest classical search and level 8 is
 * reserved for a trained net, so it is not on the ladder until one exists.
 *
 * An engine id names one setting for good: games store it, so a rung whose
 * node budget changed got a new id. L1-L4 kept theirs (same budget, same
 * level); L5-L7 are `classical` ids. The eight-level ladder's
 * `misty-ffq-banqi-level-5`..`-8` stay resolvable on the server as retired
 * tiers (ffq-banqi-engine.ts) and are never offered again.
 *
 * L7 is the full-strength classical search (decided 2026-12-03): the same
 * 1M-node search the review's re-search runs (ffq-banqi-analysis.ts). It went
 * from 50k to 1M nodes on 2026-12-17 under the same id; its engine version
 * carries the change (bot-engine-versions.ts) so its ratings are not mixed.
 */
export type FFQBanqiLadderEngineId =
  | `misty-ffq-banqi-level-${1 | 2 | 3 | 4}`
  | `misty-ffq-banqi-classical-level-${5 | 6 | 7}`;

export type FFQBanqiLadderRung = {
  id: FFQBanqiLadderEngineId;
  level: number;
  /** Search budget; 0 is the process-free random mover (L1). */
  nodes: number;
  /**
   * The search's time backstop, when the shared 3 s cap would cut the node
   * budget short on prod. Unset: the shared cap.
   */
  movetimeCapMs?: number;
};

/** L7's time backstop: lets its 1M-node search finish on prod. */
export const FFQ_BANQI_FULL_MOVETIME_CAP_MS = 8_000;

// Provisional: L5 and L6 split the 2k-to-50k gap about evenly in log nodes
// (x3 a step). Calibrate with paired engine runs before quoting any rating.
export const FFQ_BANQI_LADDER: readonly FFQBanqiLadderRung[] = [
  { id: 'misty-ffq-banqi-level-1', level: 1, nodes: 0 },
  { id: 'misty-ffq-banqi-level-2', level: 2, nodes: 128 },
  { id: 'misty-ffq-banqi-level-3', level: 3, nodes: 512 },
  { id: 'misty-ffq-banqi-level-4', level: 4, nodes: 2_000 },
  { id: 'misty-ffq-banqi-classical-level-5', level: 5, nodes: 6_000 },
  { id: 'misty-ffq-banqi-classical-level-6', level: 6, nodes: 18_000 },
  // 1M nodes takes about 1.3 s on a Mac and roughly 2.7x that on prod (the FSF
  // ratio, engine-time-budget.ts), so the backstop leaves room to finish.
  {
    id: 'misty-ffq-banqi-classical-level-7',
    level: 7,
    nodes: 1_000_000,
    movetimeCapMs: FFQ_BANQI_FULL_MOVETIME_CAP_MS,
  },
];

export const FFQ_BANQI_DEFAULT_ENGINE_ID: FFQBanqiLadderEngineId = 'misty-ffq-banqi-level-4';
