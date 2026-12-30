// Pure TypeScript two-player Chinese checkers bot (#1232, slice 2). No native
// binary, network or download; nothing registers it as a variant or engine.
//
// Search. Iterative-deepening negamax alpha-beta over a mutable copy of the
// kernel's board, with a transposition table, killer moves and ordering by
// forward progress. Interior nodes look at the most forward moves only (a
// beam); the root always looks at every legal move. The evaluation is a
// parameter of the search (ChineseCheckersEvalWeights). The classic one,
// cc-alphabeta's, is each side's total distance to the apex of its target
// corner, a straggler penalty for the piece furthest behind, a width penalty
// for pieces far off the centre line (dead weight on the diamond: it charges
// only holes wider than the diamond's widest), and a bonus for pieces inside
// the target. cc-alphabeta-chain adds hop-chain terms on the same search.
//
// Race. Once every Red piece stands on a higher rank than every Blue piece the
// sides cannot meet again without walking backwards, so the root switches to a
// single-agent search: the side to move looks for its own fastest finish and
// ignores the opponent.
//
// Levels. Every level is a node budget, a depth cap, seeded evaluation noise
// (consistent within one search, so the bot misjudges rather than flails) and
// a share of moves played as a seeded random non-retreating move. The shipped
// ladder plays no random moves: levels 1 to 5 are shallow searches (one to
// three moves deep) whose noise falls as they climb, and levels 6 and 7 are
// full searches on a node budget with light noise, so a weak level loses by
// seeing less and misjudging more, not by flailing. `maxNodes` makes a call
// fully deterministic for a given state and seed: the same node count is spent
// in the same order every time. With no
// explicit budget a live call also stops at a wall-clock backstop.
//
// The bot plays the kernel's default board only, the side-7 diamond (decided
// 2026-12-02): its tables are built once from that board, and a state on any
// other board is refused. On it, the bot reads every rule option the kernel
// accepts (10 or 15 pieces, both win rules, the neutral-corner rule, which
// is moot on a board with no side points, both no-move rules, the ply cap and
// the starting-corner deadline) from the state; it has no default of its own.
//
// Starting-corner deadline. The search sees the loss (a move that ends the
// mover's deadline move with a piece still in its starting corner) as a
// terminal loss, never generates a move into a closed corner, and from
// DEADLINE_WINDOW own moves before the deadline charges every piece still in
// the starting corner a penalty that grows each move. Only the searching side's
// own pieces are charged: charging the opponent's too made a bot value keeping
// them in, and its filling of its own target walled them in (self-play at
// level 4 lost 5 games in 100 to the deadline that way, 22 with the window
// doubled; none with the charge one-sided). While the deadline can
// still matter, transposition-table scores are not reused (a position's value
// then depends on the move number, which the hash does not hold). At the root,
// a move that loses by the deadline is never chosen while another exists.
//
// Home-exit guard (play only, never analysis). The charge works too late for
// the weak levels: their shallow, noisy search left the deepest pieces home
// until the opponent's arriving pieces walled them in (level 1 lost 18 of 30
// games to level 6 by the deadline, level 2 lost 10, level 3 lost 5). So over
// the last HOME_EXIT_GUARD_SHARE of the deadline (own move 16 on, at 50), a
// bot with a piece still in its starting corner plays a move that brings one
// nearer out whenever one exists: the deepest piece first, else any. It keeps
// its own move when that already does so, else takes the move its own root
// ordering ranks highest among them, so a weak level still plays a weak move,
// only an earlier one. It changes no rule and is off with the deadline off.
//
// Last marble (2026-12-09). Once every piece but one stands in the target, the
// apex distance no longer says which way to go: every hole of a row scores the
// same, so a shallow, noisy search walked its last marble away from the one
// open hole while the opponent held it, and shuffled pieces in and out of the
// target (prod game ccp_1c58bad6, level 4, lost the race by one move). Two
// fixes. The evaluation: when a side has at most two pieces outside its target
// at the root, each outside piece is charged its steps to the nearest target
// hole it can still fill plus that hole's own distance to the apex, so the
// charge is the piece's distance to finish through a hole that is open; the
// switch is made once per search, from the root, so the leaves of one search
// are scored alike. The guard (play only, every level): with exactly one piece
// outside, a winning move is taken; otherwise no piece leaves the target, and
// the move brings the last piece nearer the nearest hole it can fill when such
// a move exists, else keeps it no farther, each time the level's own
// highest-ranked such move. A win the search has proven is kept. One piece,
// not two: with two outside, the faster finish often uses one as a stepping
// stone for the other, a move that walks it away from its nearest hole, which
// a no-farther rule would forbid; with one outside there is no such partner,
// and the target's own pieces are stepping stones that never leave.

import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_HOLES,
  CHINESE_CHECKERS_ROW_COUNT,
  type ChineseCheckersMove,
  type ChineseCheckersRules,
  type ChineseCheckersSide,
  type ChineseCheckersState,
  chineseCheckersOwnMoveNumber,
  chineseCheckersTargetHoles,
  formatChineseCheckersMove,
  getChineseCheckersLegalMoves,
  isChineseCheckersDefaultBoard,
} from './variants-chinese-checkers.js';

export type ChineseCheckersBotLevel = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export type ChineseCheckersBotOptions = {
  readonly level: ChineseCheckersBotLevel;
  /** Seeds the evaluation noise and the random-move share. */
  readonly seed: number;
  /** Wall-clock budget for live play. Not deterministic. */
  readonly timeMs?: number;
  /** Node budget; with no `timeMs` the result is deterministic. */
  readonly maxNodes?: number;
  /** Replaces the level's settings; for the ladder script's tuning runs. */
  readonly config?: ChineseCheckersBotLevelConfig;
  /** The evaluation the shared search scores leaves with; the classic one
   * (CHINESE_CHECKERS_CLASSIC_EVAL, cc-alphabeta's) when left out. */
  readonly evaluation?: ChineseCheckersEvalWeights;
  /** Test mutants, only for planted-failure tests: flip the evaluation's sign,
   * or break the fast progress term (a piece scored by its first landings
   * alone; one hop labelling kept across boards). */
  readonly plantedMutant?: 'negated-eval' | 'progress-first-landing-only' | 'progress-stale-labels';
  /** Test only: score the progress term with the reference flood fill, to
   * check the fast one plays identically. */
  readonly progressReference?: boolean;
  /** Analysis only, never set by play: receives the root score of every
   * completed iteration (index 0 is depth 1) and, when the budget ran out
   * mid-iteration and that iteration's best was kept, its score. Read only;
   * the search runs the same with or without it. */
  readonly trace?: ChineseCheckersSearchTrace;
};

/** The root score of each iteration of one search (analyseChineseCheckersPosition). */
export type ChineseCheckersSearchTrace = {
  readonly completed: number[];
  partial: number | null;
};

/**
 * The evaluation as weights over a fixed set of terms, so engines share one
 * search and differ only here. Every weight is an integer (the transposition
 * table stores integer scores); a zero weight skips its term's work. Scores
 * are per side; a leaf scores the side to move minus the opponent.
 */
export type ChineseCheckersEvalWeights = {
  /** Per row of the side's total distance to its target apex (charged). */
  readonly dist: number;
  /** Per squared row the rearmost piece trails the average by more than 3 (charged). */
  readonly straggler: number;
  /** Per unit of |q - s| beyond 6 (charged). Never fires on the diamond, whose widest hole is 6. */
  readonly width: number;
  /** Per own piece inside the target. */
  readonly inTarget: number;
  /** Per unit of |q - s| (charged): a centre-line preference that does vary on the diamond. */
  readonly centre: number;
  /** Per row of the side's best forward gain in one move, hops included. */
  readonly progress: number;
  /** Per forward hop a piece has over an adjacent marble (either colour) into an empty hole. */
  readonly ladder: number;
};

/** cc-alphabeta's evaluation, unchanged since slice 2. */
export const CHINESE_CHECKERS_CLASSIC_EVAL: ChineseCheckersEvalWeights = Object.freeze({
  dist: 10,
  straggler: 6,
  width: 2,
  inTarget: 4,
  centre: 0,
  progress: 0,
  ladder: 0,
});

export type ChineseCheckersBotInfo = {
  readonly level: ChineseCheckersBotLevel;
  readonly mode: 'random' | 'search' | 'race';
  /** Deepest fully completed iteration (plies; own moves only in a race). */
  readonly depth: number;
  readonly nodes: number;
  /** From the mover's side; above CHINESE_CHECKERS_BOT_WIN_SCORE - 1000 is a found win. */
  readonly score: number;
  readonly elapsedMs: number;
};

export type ChineseCheckersBotResult = {
  readonly move: ChineseCheckersMove;
  readonly notation: string;
  readonly info: ChineseCheckersBotInfo;
};

export const CHINESE_CHECKERS_BOT_WIN_SCORE = 1_000_000;

export type ChineseCheckersBotLevelConfig = {
  /** Node budget of the search. */
  readonly nodes: number;
  /** Deepest iteration searched, in plies; 1 picks the best-looking move now. */
  readonly maxDepth: number;
  /** Evaluation-noise amplitude, in 1/10 of a distance unit. */
  readonly noise: number;
  /** Share of moves (0 to 1) played as a seeded random move that does not retreat. */
  readonly randomShare: number;
};

/**
 * The eight levels, all on the progress evaluation (CHINESE_CHECKERS_ENGINE_TABLE),
 * re-spaced for #1232 on 2026-12-03 with scripts/chinese-checkers-level-ladder.ts
 * so the six steps from a true beginner at level 1 to level 7 are about equal.
 * Level 1 is one move deep with heavy noise (150), the noisiest setting that
 * still finishes its own games (at 200 some games run to the ply cap); level 7
 * is the strongest plain search, unchanged from the earlier ladder. Measured
 * adjacent steps, seed 1232, sides alternating, W-L-D:
 *   L2 v L1 151-9-0 of 160 (94%), L3 v L2 152-8-0 of 160 (95%),
 *   L4 v L3 150-9-1 of 160 (94%), L5 v L4 151-8-1 of 160 (95%),
 *   L6 v L5 147-11-2 of 160 (93%), L7 v L6 38-2-0 of 40 (95%).
 * That is about 2,900 Elo from level 1 to level 7. Every level finished 40
 * games against itself with no ply-cap draw. Levels 1 to 5 answer in a few
 * milliseconds; level 6 about 16 ms a move; level 7 about 1.5 s on the ladder
 * Mac, under the 2 s backstop. Level 7 needs its million positions: 250,000 scored
 * 29% against it (169-425-6 of 600) and 100,000 scored 23% (132-460-8), seed 1485,
 * 2026-12-26, so a faster level 7 comes from the clock (chineseCheckersSearchMs in
 * the server), never from this table. Level 8 holds level 7's search until a
 * trained bot takes its place. Every level keeps some noise so its games differ
 * from seed to seed; with none, every game between two fixed levels is the same
 * game. A random mover never
 * wins against level 1: it loses every game, so no level can be tuned against
 * it.
 */
export const CHINESE_CHECKERS_BOT_LEVELS: Readonly<
  Record<ChineseCheckersBotLevel, ChineseCheckersBotLevelConfig>
> = Object.freeze({
  1: { nodes: 2_000, maxDepth: 1, noise: 150, randomShare: 0 },
  2: { nodes: 2_000, maxDepth: 1, noise: 70, randomShare: 0 },
  3: { nodes: 2_000, maxDepth: 1, noise: 22, randomShare: 0 },
  4: { nodes: 2_000, maxDepth: 2, noise: 15, randomShare: 0 },
  5: { nodes: 2_000, maxDepth: 3, noise: 5, randomShare: 0 },
  6: { nodes: 12_000, maxDepth: 64, noise: 5, randomShare: 0 },
  7: { nodes: 1_000_000, maxDepth: 64, noise: 5, randomShare: 0 },
  8: { nodes: 1_000_000, maxDepth: 64, noise: 5, randomShare: 0 },
});
/** Wall-clock backstop for a live call that names no budget of its own. */
export const CHINESE_CHECKERS_BOT_BACKSTOP_MS = 2000;

// ---------------------------------------------------------------- geometry

const N = CHINESE_CHECKERS_HOLE_COUNT;
const DIRECTIONS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [-1, 1],
  [1, -1],
  [0, -1],
] as const;
const holeAt = new Map<number, number>();
for (const hole of CHINESE_CHECKERS_HOLES) holeAt.set((hole.q + 8) * 17 + (hole.r + 8), hole.id);
const lookup = (q: number, r: number) =>
  q < -8 || q > 8 || r < -8 || r > 8 ? -1 : (holeAt.get((q + 8) * 17 + (r + 8)) ?? -1);
const NEIGHBOR = new Int16Array(N * 6);
const JUMP = new Int16Array(N * 6);
const NEUTRAL = new Uint8Array(N);
const RANK = new Int8Array(N);
const WIDTH = new Int8Array(N);
for (const hole of CHINESE_CHECKERS_HOLES) {
  DIRECTIONS.forEach(([dq, dr], d) => {
    NEIGHBOR[6 * hole.id + d] = lookup(hole.q + dq, hole.r + dr);
    JUMP[6 * hole.id + d] = lookup(hole.q + 2 * dq, hole.r + 2 * dr);
  });
  NEUTRAL[hole.id] =
    hole.corner !== null && hole.corner !== 'south' && hole.corner !== 'north' ? 1 : 0;
  RANK[hole.id] = hole.r;
  // Twice the screen distance from the north-south axis.
  WIDTH[hole.id] = Math.abs(hole.q - hole.s);
}
// Index 0 is Red (races north to the apex at id N - 1), 1 is Blue.
const apexDistance = (apexId: number) => {
  const apex = CHINESE_CHECKERS_HOLES[apexId]!;
  return Int8Array.from(CHINESE_CHECKERS_HOLES, (h) =>
    Math.max(Math.abs(h.q - apex.q), Math.abs(h.r - apex.r), Math.abs(h.s - apex.s)),
  );
};
const DIST = [apexDistance(N - 1), apexDistance(0)] as const;
const sideName = (s: number): ChineseCheckersSide => (s === 0 ? 'red' : 'blue');
const targetMask = (s: number, pieces: 10 | 15) => {
  const mask = new Uint8Array(N);
  for (const id of chineseCheckersTargetHoles(sideName(s), pieces)) mask[id] = 1;
  return mask;
};
const TARGETS = {
  10: [targetMask(0, 10), targetMask(1, 10)],
  15: [targetMask(0, 15), targetMask(1, 15)],
} as const;
/** Steps from each hole of a corner to the nearest hole outside it (0 outside),
 * on an empty board: how far a piece left in its starting corner is from out. */
const exitSteps = (corner: Uint8Array) => {
  const steps = new Int8Array(N);
  let frontier: number[] = [];
  for (let id = 0; id < N; id += 1) if (corner[id]) steps[id] = -1;
  for (let id = 0; id < N; id += 1) if (!corner[id]) frontier.push(id);
  for (let k = 1; frontier.length > 0; k += 1) {
    const next: number[] = [];
    for (const id of frontier) {
      for (let d = 0; d < 6; d += 1) {
        const nb = NEIGHBOR[6 * id + d]!;
        if (nb >= 0 && steps[nb] === -1) {
          steps[nb] = k;
          next.push(nb);
        }
      }
    }
    frontier = next;
  }
  return steps;
};
/** Each side's target holes, as lists. */
const targetList = (s: number, pieces: 10 | 15) =>
  Int16Array.from(chineseCheckersTargetHoles(sideName(s), pieces));
const TARGET_LISTS = {
  10: [targetList(0, 10), targetList(1, 10)],
  15: [targetList(0, 15), targetList(1, 15)],
} as const;
/** Steps between two holes on an empty board, at `a * N + b`. */
const HEX = new Int8Array(N * N);
for (const a of CHINESE_CHECKERS_HOLES) {
  for (const b of CHINESE_CHECKERS_HOLES) {
    HEX[a.id * N + b.id] = Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(a.s - b.s));
  }
}
// Side s starts in the other side's target.
const EXITS = {
  10: [exitSteps(TARGETS[10][1]), exitSteps(TARGETS[10][0])],
  15: [exitSteps(TARGETS[15][1]), exitSteps(TARGETS[15][0])],
} as const;

// Zobrist keys, two 32-bit halves, from a fixed seed.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}
const zobristRng = mulberry32(0x1232cc02);
const Z_LO = Uint32Array.from({ length: 2 * N }, () => zobristRng());
const Z_HI = Uint32Array.from({ length: 2 * N }, () => zobristRng());
const SIDE_LO = zobristRng();
const SIDE_HI = zobristRng();

function mix32(value: number): number {
  let x = value >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}

// ------------------------------------------------------------ search state

const board = new Int8Array(N); // 0 empty, 1 red, 2 blue
const pieceSlot = new Int8Array(N);
const pieces = [new Int16Array(15), new Int16Array(15)] as const;
const pieceCount = new Int8Array(2);
const dsum = new Int32Array(2);
const filled = new Int32Array(2); // occupied holes of side s's target
const ownIn = new Int32Array(2); // side s's pieces in its target
let hashLo = 0;
let hashHi = 0;
let stm = 0;
let masks: readonly [Uint8Array, Uint8Array] = TARGETS[10];
let exits: readonly [Int8Array, Int8Array] = EXITS[10];
let targetHoles: readonly [Int16Array, Int16Array] = TARGET_LISTS[10];
/** Per side: whether this search charges its outside pieces by the nearest
 * hole they can fill (at most ENDGAME_OUTSIDE of them outside at the root). */
const endgameCharge = new Uint8Array(2);
/** Pieces outside the target, at most, for the endgame charge. */
const ENDGAME_OUTSIDE = 2;
let targetSize = 10;
let rules: ChineseCheckersRules;
let allowNeutral = false;
let basePly = 0;
/** The starting-corner deadline's own-move number; 0 when the rules have none. */
let deadlineMove = 0;
/** Whether a transposition-table score may cut the search (off while the
 * deadline can still change a position's value). */
let ttCutoffs = true;

/** Own moves before the deadline from which a piece left in the starting
 * corner is charged. */
const DEADLINE_WINDOW = 15;
/** The charge per step a piece in the starting corner is from out, times the
 * square of how far into the window the side's next move is: one distance
 * unit (10) at 15 moves left, 1,210 with 5 left, 2,250 on the deadline move. */
const DEADLINE_PENALTY = 10;
/** Own moves past the root a search is taken to see, for when the deadline
 * window can reach its leaves (the searches complete about 6 to 12 plies). */
const DEADLINE_REACH = 10;

// Progress term state. Hop components: two empty holes are joined when a
// marble on one could hop to the other (an occupied hole between them), and a
// component is every empty hole a chain of hops joins. Labelled lazily, once
// per scored board, with each component's nearest hole to either apex; one
// labelling serves every piece of both sides.
const compMark = new Uint32Array(N);
const compId = new Int8Array(N);
const compMin = [new Int8Array(N), new Int8Array(N)] as const;
const compQueue = new Int16Array(N);
let compStamp = 0;
let compCount = 0;
/** Off when a search scores progress with the reference flood fill. Tests only. */
let progressFast = true;
/** Planted mutants, tests only: score a piece by its first landings alone
 * (no chains), or keep one labelling across boards. */
let mutantFirstLandingOnly = false;
let mutantStaleLabels = false;

function loadState(state: ChineseCheckersState): void {
  assertDefaultBoard(state);
  rules = state.rules;
  allowNeutral = rules.mayEndInNeutralCorner;
  deadlineMove = rules.homeDeadlineMove ?? 0;
  masks = TARGETS[rules.piecesPerSide];
  exits = EXITS[rules.piecesPerSide];
  targetHoles = TARGET_LISTS[rules.piecesPerSide];
  endgameCharge.fill(0);
  targetSize = rules.piecesPerSide;
  basePly = state.ply;
  pieceCount[0] = 0;
  pieceCount[1] = 0;
  dsum.fill(0);
  filled.fill(0);
  ownIn.fill(0);
  hashLo = 0;
  hashHi = 0;
  for (let id = 0; id < N; id += 1) {
    const piece = state.board[id];
    if (piece === null || piece === undefined) {
      board[id] = 0;
      continue;
    }
    const s = piece === 'red' ? 0 : 1;
    board[id] = s + 1;
    pieceSlot[id] = pieceCount[s]!;
    pieces[s][pieceCount[s]!] = id;
    pieceCount[s] += 1;
    dsum[s] += DIST[s][id]!;
    hashLo ^= Z_LO[s * N + id]!;
    hashHi ^= Z_HI[s * N + id]!;
    for (let t = 0; t < 2; t += 1) {
      if (masks[t]![id]) {
        filled[t] += 1;
        if (t === s) ownIn[t] += 1;
      }
    }
  }
  stm = state.turn === 'red' ? 0 : 1;
  if (stm === 1) {
    hashLo ^= SIDE_LO;
    hashHi ^= SIDE_HI;
  }
}

/** Moves the piece on `from` to `to` and passes the turn; make(to, from) undoes it. */
function make(from: number, to: number): void {
  const color = board[from]!;
  const s = color - 1;
  board[from] = 0;
  board[to] = color;
  const slot = pieceSlot[from]!;
  pieces[s][slot] = to;
  pieceSlot[to] = slot;
  const dist = DIST[s];
  dsum[s] += dist[to]! - dist[from]!;
  for (let t = 0; t < 2; t += 1) {
    const mask = masks[t]!;
    if (mask[from]) {
      filled[t] -= 1;
      if (t === s) ownIn[t] -= 1;
    }
    if (mask[to]) {
      filled[t] += 1;
      if (t === s) ownIn[t] += 1;
    }
  }
  const base = s * N;
  hashLo = (hashLo ^ Z_LO[base + from]! ^ Z_LO[base + to]! ^ SIDE_LO) >>> 0;
  hashHi = (hashHi ^ Z_HI[base + from]! ^ Z_HI[base + to]! ^ SIDE_HI) >>> 0;
  stm ^= 1;
}

function passTurn(): void {
  hashLo = (hashLo ^ SIDE_LO) >>> 0;
  hashHi = (hashHi ^ SIDE_HI) >>> 0;
  stm ^= 1;
}

function won(s: number): boolean {
  if (rules.winRule === 'all-pieces-home') return ownIn[s] === pieceCount[s];
  return filled[s] === targetSize && ownIn[s]! > 0;
}

/** Side s's pieces still in its starting corner (the other side's target). */
function homeIn(s: number): number {
  return filled[s ^ 1]! - ownIn[s ^ 1]!;
}

/** Whether the side moving at absolute ply `absPly` may no longer end a move
 * in its starting corner (its deadline move is behind it). */
function cornerClosed(absPly: number): boolean {
  return deadlineMove > 0 && chineseCheckersOwnMoveNumber(absPly) > deadlineMove;
}

/** Whether the move just made by `mover`, which began at absolute ply
 * `preAbsPly`, loses by the starting-corner deadline (the kernel's rule). */
function missedDeadline(mover: number, preAbsPly: number): boolean {
  return (
    deadlineMove > 0 && chineseCheckersOwnMoveNumber(preAbsPly) >= deadlineMove && homeIn(mover) > 0
  );
}

/** Side s's charge for pieces left in its starting corner, given the absolute
 * ply of its next move: each piece's steps from out, so every step towards the
 * corner's edge pays, growing as the deadline nears. */
function deadlineCharge(s: number, nextAbsPly: number): number {
  if (deadlineMove === 0 || homeIn(s) === 0) return 0;
  const left = deadlineMove - chineseCheckersOwnMoveNumber(nextAbsPly) + 1;
  if (left < 1 || left > DEADLINE_WINDOW) return 0;
  const exit = exits[s]!;
  const list = pieces[s];
  let steps = 0;
  for (let i = 0; i < pieceCount[s]!; i += 1) steps += exit[list[i]!]!;
  const urgency = DEADLINE_WINDOW + 1 - left;
  return steps * DEADLINE_PENALTY * urgency * urgency;
}

// Move buffers: MAX_PLY plies of up to MOVES_PER_PLY moves each.
const MAX_PLY = 64;
const MOVES_PER_PLY = 2048;
const moveFrom = new Int16Array(MAX_PLY * MOVES_PER_PLY);
const moveTo = new Int16Array(MAX_PLY * MOVES_PER_PLY);
const moveKey = new Int32Array(MAX_PLY * MOVES_PER_PLY);
const hopSeen = new Uint32Array(N);
const destSeen = new Uint32Array(N);
const bfs = new Int16Array(N);
let genStamp = 0;

/** Every legal move of side s into the buffers at `base`; returns the count.
 * With `closed`, a move may pass through the side's starting corner but not
 * end there (its deadline move is behind it). */
function generate(s: number, base: number, closed: boolean): number {
  let n = base;
  const color = s + 1;
  const list = pieces[s];
  const home = masks[s ^ 1]!;
  for (let i = 0; i < pieceCount[s]!; i += 1) {
    const origin = list[i]!;
    genStamp += 1;
    if (genStamp === 0xffffffff) {
      hopSeen.fill(0);
      destSeen.fill(0);
      genStamp = 1;
    }
    const mark = genStamp;
    board[origin] = 0;
    destSeen[origin] = mark;
    hopSeen[origin] = mark;
    const o6 = 6 * origin;
    for (let d = 0; d < 6; d += 1) {
      const nb = NEIGHBOR[o6 + d]!;
      if (nb < 0 || board[nb] !== 0) continue;
      destSeen[nb] = mark;
      if ((allowNeutral || NEUTRAL[nb] === 0) && !(closed && home[nb])) {
        moveFrom[n] = origin;
        moveTo[n] = nb;
        n += 1;
      }
    }
    let head = 0;
    let tail = 0;
    bfs[tail++] = origin;
    while (head < tail) {
      const at = bfs[head++]!;
      const a6 = 6 * at;
      for (let d = 0; d < 6; d += 1) {
        const over = NEIGHBOR[a6 + d]!;
        if (over < 0 || board[over] === 0) continue;
        const land = JUMP[a6 + d]!;
        if (land < 0 || board[land] !== 0 || hopSeen[land] === mark) continue;
        hopSeen[land] = mark;
        bfs[tail++] = land;
        if (destSeen[land] !== mark) {
          destSeen[land] = mark;
          if ((allowNeutral || NEUTRAL[land] === 0) && !(closed && home[land])) {
            moveFrom[n] = origin;
            moveTo[n] = land;
            n += 1;
          }
        }
      }
    }
    board[origin] = color;
  }
  return n - base;
}

// ---------------------------------------------------------------- evaluation

// The weights of the search in progress, copied out of the options' evaluation
// once per call (CHINESE_CHECKERS_CLASSIC_EVAL by default).
let wDist = 10;
let wStraggler = 6;
let wWidth = 2;
let wIn = 4;
let wCentre = 0;
let wProgress = 0;
let wLadder = 0;

function setEvaluation(weights: ChineseCheckersEvalWeights): void {
  for (const value of Object.values(weights)) {
    if (!Number.isInteger(value)) throw new Error('Chinese checkers eval weights are integers');
  }
  wDist = weights.dist;
  wStraggler = weights.straggler;
  wWidth = weights.width;
  wIn = weights.inTarget;
  wCentre = weights.centre;
  wProgress = weights.progress;
  wLadder = weights.ladder;
}

/** Whether side s's target hole h is one its pieces still have to fill: under
 * all-pieces-home any hole without its own piece (an opponent's must leave),
 * under filled-target an empty one. */
function holeOpen(s: number, h: number): boolean {
  return rules.winRule === 'all-pieces-home' ? board[h] !== s + 1 : board[h] === 0;
}

/** The endgame charge of side s's piece on `id`: inside the target, its apex
 * distance; outside, its steps to the nearest hole it can still fill plus that
 * hole's apex distance (the apex distance when no hole is open). */
function finishDistance(s: number, id: number): number {
  const dist = DIST[s];
  if (masks[s]![id]) return dist[id]!;
  const holes = targetHoles[s]!;
  const row = id * N;
  let best = 127;
  for (let i = 0; i < holes.length; i += 1) {
    const h = holes[i]!;
    if (!holeOpen(s, h)) continue;
    const d = HEX[row + h]! + dist[h]!;
    if (d < best) best = d;
  }
  return best === 127 ? dist[id]! : best;
}

/** Side s's static score; `nextAbsPly` is the absolute ply of its next move. */
function sideScore(s: number, nextAbsPly: number): number {
  const list = pieces[s];
  const dist = DIST[s];
  const count = pieceCount[s]!;
  const endgame = endgameCharge[s] === 1;
  let total = endgame ? 0 : dsum[s]!;
  let maxd = 0;
  let width = 0;
  let centre = 0;
  let ladder = 0;
  for (let i = 0; i < count; i += 1) {
    const id = list[i]!;
    const d = dist[id]!;
    const charged = endgame ? finishDistance(s, id) : d;
    if (endgame) total += charged;
    if (charged > maxd) maxd = charged;
    const w = WIDTH[id]! - 6;
    if (w > 0) width += w;
    centre += WIDTH[id]!;
    if (wLadder !== 0) {
      const i6 = 6 * id;
      for (let dir = 0; dir < 6; dir += 1) {
        const over = NEIGHBOR[i6 + dir]!;
        if (over < 0 || board[over] === 0) continue;
        const land = JUMP[i6 + dir]!;
        if (land >= 0 && board[land] === 0 && dist[land]! < d) ladder += 1;
      }
    }
  }
  const behind = maxd - Math.floor(total / count) - 3;
  return (
    -wDist * total -
    (behind > 0 ? wStraggler * behind * behind : 0) -
    wWidth * width +
    wIn * ownIn[s]! -
    wCentre * centre +
    wLadder * ladder -
    (s === rootSide ? deadlineCharge(s, nextAbsPly) : 0)
  );
}

/** Side s's best forward gain in rows (distance to its apex, which on the
 * diamond is exactly the row count) in one move, steps and hop chains; 0 when
 * no move gains. Equal to bestGainReference on every board; call
 * newProgressBoard() first whenever the board changed. */
function bestGain(s: number): number {
  return progressFast ? bestGainFast(s) : bestGainReference(s);
}

/** Starts a fresh labelling: the next bestGain reads the board as it stands. */
function newProgressBoard(): void {
  if (mutantStaleLabels && compStamp !== 0) return;
  compStamp += 1;
  if (compStamp === 0xffffffff) {
    compMark.fill(0);
    compStamp = 1;
  }
  compCount = 0;
}

/** The hop component of empty hole h, labelling it on first use. */
function componentOf(h: number): number {
  if (compMark[h] === compStamp) return compId[h]!;
  const c = compCount;
  compCount += 1;
  const stamp = compStamp;
  let min0 = DIST[0][h]!;
  let min1 = DIST[1][h]!;
  compMark[h] = stamp;
  compId[h] = c;
  let head = 0;
  let tail = 0;
  compQueue[tail++] = h;
  while (head < tail) {
    const at = compQueue[head++]!;
    const a6 = 6 * at;
    for (let d = 0; d < 6; d += 1) {
      const over = NEIGHBOR[a6 + d]!;
      if (over < 0 || board[over] === 0) continue;
      const land = JUMP[a6 + d]!;
      if (land < 0 || board[land] !== 0 || compMark[land] === stamp) continue;
      compMark[land] = stamp;
      compId[land] = c;
      compQueue[tail++] = land;
      const m0 = DIST[0][land]!;
      const m1 = DIST[1][land]!;
      if (m0 < min0) min0 = m0;
      if (m1 < min1) min1 = m1;
    }
  }
  compMin[0][c] = min0;
  compMin[1][c] = min1;
  return c;
}

/** bestGain from the hop components. A piece's hop chains reach exactly the
 * components its first hops land in, so its hop gain is its distance less
 * the nearest hole of those components. The flood fill empties the piece's
 * own hole first, which the components do not; that changes nothing, because
 * a hop moves two holes along a line, so every hole a chain from the piece
 * reaches has the parity of its hole in both coordinates, while a hop over
 * its hole joins two holes of the other parity. Pieces that cannot beat the
 * best found are skipped, as in the reference. */
function bestGainFast(s: number): number {
  const dist = DIST[s];
  const mins = compMin[s];
  const list = pieces[s];
  const firstOnly = mutantFirstLandingOnly;
  let best = 0;
  for (let i = 0; i < pieceCount[s]!; i += 1) {
    const origin = list[i]!;
    const d0 = dist[origin]!;
    if (d0 <= best) continue; // a gain is at most the distance left
    const o6 = 6 * origin;
    if (best < 1) {
      for (let d = 0; d < 6; d += 1) {
        const nb = NEIGHBOR[o6 + d]!;
        if (nb >= 0 && board[nb] === 0 && dist[nb]! < d0) {
          best = 1;
          break;
        }
      }
    }
    for (let d = 0; d < 6; d += 1) {
      const over = NEIGHBOR[o6 + d]!;
      if (over < 0 || board[over] === 0) continue;
      const land = JUMP[o6 + d]!;
      if (land < 0 || board[land] !== 0) continue;
      const gain = d0 - (firstOnly ? dist[land]! : mins[componentOf(land)]!);
      if (gain > best) best = gain;
    }
  }
  return best;
}

/** The progress term as first written: a hop-only flood fill per piece at
 * every call. The reference bestGainFast is tested against; a search uses it
 * only when a test asks (progressReference). */
function bestGainReference(s: number): number {
  const dist = DIST[s];
  const list = pieces[s];
  const color = s + 1;
  let best = 0;
  for (let i = 0; i < pieceCount[s]!; i += 1) {
    const origin = list[i]!;
    const d0 = dist[origin]!;
    if (d0 <= best) continue; // cannot beat the best found
    const o6 = 6 * origin;
    if (best < 1) {
      for (let d = 0; d < 6; d += 1) {
        const nb = NEIGHBOR[o6 + d]!;
        if (nb >= 0 && board[nb] === 0 && dist[nb]! < d0) {
          best = 1;
          break;
        }
      }
    }
    genStamp += 1;
    if (genStamp === 0xffffffff) {
      hopSeen.fill(0);
      destSeen.fill(0);
      genStamp = 1;
    }
    const mark = genStamp;
    board[origin] = 0;
    hopSeen[origin] = mark;
    let head = 0;
    let tail = 0;
    bfs[tail++] = origin;
    while (head < tail) {
      const at = bfs[head++]!;
      const a6 = 6 * at;
      for (let d = 0; d < 6; d += 1) {
        const over = NEIGHBOR[a6 + d]!;
        if (over < 0 || board[over] === 0) continue;
        const land = JUMP[a6 + d]!;
        if (land < 0 || board[land] !== 0 || hopSeen[land] === mark) continue;
        hopSeen[land] = mark;
        bfs[tail++] = land;
        const gain = d0 - dist[land]!;
        if (gain > best) best = gain;
      }
    }
    board[origin] = color;
  }
  return best;
}

/** A race leaf: side s's own progress, its best next move included. */
function raceScore(s: number, nextAbsPly: number): number {
  const base = sideScore(s, nextAbsPly);
  if (wProgress === 0) return base;
  newProgressBoard();
  return base + wProgress * bestGain(s);
}

let rootSide = 0;
let noiseAmp = 0;
let noiseSeed = 0;
let evalSign = 1;

function noise(): number {
  if (noiseAmp === 0) return 0;
  // Side-to-move bit removed: the noise is the root side's misjudgment of a board.
  const lo = stm === 1 ? (hashLo ^ SIDE_LO) >>> 0 : hashLo;
  const hi = stm === 1 ? (hashHi ^ SIDE_HI) >>> 0 : hashHi;
  const h = mix32(lo ^ noiseSeed ^ mix32(hi));
  return (h % (2 * noiseAmp + 1)) - noiseAmp;
}

/** Static score from the side to move, at absolute ply `absPly`. */
function evaluate(absPly: number): number {
  const n = noise();
  let diff = sideScore(stm, absPly) - sideScore(stm ^ 1, absPly + 1);
  if (wProgress !== 0) {
    newProgressBoard();
    diff += wProgress * (bestGain(stm) - bestGain(stm ^ 1));
  }
  const base = evalSign * diff;
  return base + (stm === rootSide ? n : -n);
}

// --------------------------------------------------------- transposition table

const TT_BITS = 18;
const TT_SIZE = 1 << TT_BITS;
const TT_MASK = TT_SIZE - 1;
const ttKey = new Uint32Array(TT_SIZE);
const ttGen = new Uint8Array(TT_SIZE);
const ttDepth = new Int8Array(TT_SIZE);
const ttFlag = new Uint8Array(TT_SIZE);
const ttScore = new Int32Array(TT_SIZE);
const ttMove = new Int16Array(TT_SIZE);
let generation = 0;
const EXACT = 1;
const LOWER = 2;
const UPPER = 3;
const WIN = CHINESE_CHECKERS_BOT_WIN_SCORE;
const WIN_BOUND = WIN - 1000;
const INF = WIN + 1;

function toTT(score: number, ply: number): number {
  if (score > WIN_BOUND) return score + ply;
  if (score < -WIN_BOUND) return score - ply;
  return score;
}
function fromTT(score: number, ply: number): number {
  if (score > WIN_BOUND) return score - ply;
  if (score < -WIN_BOUND) return score + ply;
  return score;
}

function ttStore(depth: number, flag: number, score: number, ply: number, move: number): void {
  const i = hashLo & TT_MASK;
  if (ttGen[i] === generation && ttKey[i] === hashHi && ttDepth[i]! > depth) return;
  ttKey[i] = hashHi;
  ttGen[i] = generation;
  ttDepth[i] = depth;
  ttFlag[i] = flag;
  ttScore[i] = toTT(score, ply);
  ttMove[i] = move;
}

// ------------------------------------------------------------------- search

let nodes = 0;
let nodeLimit = Number.POSITIVE_INFINITY;
let deadline = Number.POSITIVE_INFINITY;
let aborted = false;
const pathLo = new Uint32Array(MAX_PLY + 1);
const pathHi = new Uint32Array(MAX_PLY + 1);
let historyDrawLo = new Set<number>();
let historyDrawHi = new Map<number, number[]>();
const killerA = new Int16Array(MAX_PLY).fill(-1);
const killerB = new Int16Array(MAX_PLY).fill(-1);
/** Interior nodes search at most this many moves (the most forward ones).
 * Measured at level 6, 104-156 games each: 12 beat 24 by about 80 Elo and
 * 60 lost to 24 by about 250; 8 tied 12. Depth buys more than width here. */
const INTERIOR_WIDTH = 12;

function tick(): boolean {
  nodes += 1;
  if (nodes >= nodeLimit) aborted = true;
  else if ((nodes & 1023) === 0 && Date.now() >= deadline) aborted = true;
  return aborted;
}

function isRepetitionDraw(ply: number): boolean {
  for (let p = ply - 2; p >= 0; p -= 2) {
    if (pathLo[p] === hashLo && pathHi[p] === hashHi) return true;
  }
  if (historyDrawLo.has(hashLo)) {
    for (const hi of historyDrawHi.get(hashLo) ?? []) if (hi === hashHi) return true;
  }
  return false;
}

/** Orders the `count` moves at `base` by forward progress, TT move and killers first. */
function scoreMoves(s: number, base: number, count: number, ply: number, ttBest: number): void {
  const dist = DIST[s];
  const ka = killerA[ply]!;
  const kb = killerB[ply]!;
  for (let i = base; i < base + count; i += 1) {
    const from = moveFrom[i]!;
    const to = moveTo[i]!;
    const packed = from * 128 + to;
    let key = (dist[from]! - dist[to]!) * 64 + dist[from]!;
    if (masks[s]![to] && !masks[s]![from]) key += 32;
    if (packed === ttBest) key += 1 << 24;
    else if (packed === ka) key += 1 << 22;
    else if (packed === kb) key += 1 << 21;
    moveKey[i] = key;
  }
}

function pickNext(i: number, end: number): void {
  let best = i;
  let bestKey = moveKey[i]!;
  for (let j = i + 1; j < end; j += 1) {
    if (moveKey[j]! > bestKey) {
      bestKey = moveKey[j]!;
      best = j;
    }
  }
  if (best !== i) {
    const f = moveFrom[i]!;
    const t = moveTo[i]!;
    const k = moveKey[i]!;
    moveFrom[i] = moveFrom[best]!;
    moveTo[i] = moveTo[best]!;
    moveKey[i] = bestKey;
    moveFrom[best] = f;
    moveTo[best] = t;
    moveKey[best] = k;
  }
}

/** Score after the mover's move from the mover's side, or null when play goes
 * on. `ply` is the search ply after the move. A win comes first, as in the
 * kernel, then the starting-corner deadline. */
function terminalAfterMove(mover: number, ply: number): number | null {
  if (won(mover)) return WIN - ply;
  if (rules.winRule === 'filled-target' && won(mover ^ 1)) return -(WIN - ply);
  if (missedDeadline(mover, basePly + ply - 1)) return -(WIN - ply);
  return null;
}

function search(
  depth: number,
  alpha: number,
  beta: number,
  ply: number,
  afterPass: boolean,
): number {
  if (tick()) return 0;
  pathLo[ply] = hashLo;
  pathHi[ply] = hashHi;
  if (isRepetitionDraw(ply)) return 0;
  if (basePly + ply >= rules.maxPlies) return 0;
  if (depth <= 0 || ply >= MAX_PLY - 1) return evaluate(basePly + ply);

  const i = hashLo & TT_MASK;
  let ttBest = -1;
  if (ttGen[i] === generation && ttKey[i] === hashHi) {
    ttBest = ttMove[i]!;
    if (ttCutoffs && ttDepth[i]! >= depth) {
      const score = fromTT(ttScore[i]!, ply);
      const flag = ttFlag[i]!;
      if (flag === EXACT) return score;
      if (flag === LOWER && score >= beta) return score;
      if (flag === UPPER && score <= alpha) return score;
    }
  }

  const s = stm;
  const base = ply * MOVES_PER_PLY;
  const count = generate(s, base, cornerClosed(basePly + ply));
  if (count === 0) {
    if (rules.noMoveRule === 'loss') return -(WIN - ply);
    if (afterPass) return 0;
    passTurn();
    const score = -search(depth - 1, -beta, -alpha, ply + 1, true);
    passTurn();
    return score;
  }
  scoreMoves(s, base, count, ply, ttBest);
  const end = base + Math.min(count, INTERIOR_WIDTH);
  const alphaIn = alpha;
  let best = -INF;
  let bestMove = -1;
  for (let m = base; m < end; m += 1) {
    pickNext(m, base + count);
    const from = moveFrom[m]!;
    const to = moveTo[m]!;
    make(from, to);
    let score = terminalAfterMove(s, ply + 1);
    if (score === null) score = -search(depth - 1, -beta, -alpha, ply + 1, false);
    make(to, from);
    if (aborted) return 0;
    if (score > best) {
      best = score;
      bestMove = from * 128 + to;
      if (score > alpha) {
        alpha = score;
        if (alpha >= beta) {
          if (killerA[ply] !== bestMove) {
            killerB[ply] = killerA[ply]!;
            killerA[ply] = bestMove;
          }
          break;
        }
      }
    }
  }
  const flag = best >= beta ? LOWER : best > alphaIn ? EXACT : UPPER;
  ttStore(depth, flag, best, ply, bestMove);
  return best;
}

// Race: single-agent search for side s's own fastest finish.
const RACE_WIDTH = 12;

// `ply` counts the side's own moves; its move at race ply r is played at
// absolute ply basePly + 2r.
function raceSearch(s: number, depth: number, ply: number): number {
  if (tick()) return 0;
  const absPly = basePly + 2 * ply;
  if (depth <= 0 || ply >= MAX_PLY - 1) return evalSign * raceScore(s, absPly) + raceNoise();
  const i = hashLo & TT_MASK;
  let ttBest = -1;
  if (ttGen[i] === generation && ttKey[i] === hashHi) {
    ttBest = ttMove[i]!;
    if (ttCutoffs && ttDepth[i]! >= depth) return fromTT(ttScore[i]!, ply);
  }
  const base = ply * MOVES_PER_PLY;
  const count = generate(s, base, cornerClosed(absPly));
  if (count === 0) return evalSign * raceScore(s, absPly) + raceNoise();
  scoreMoves(s, base, count, ply, ttBest);
  const end = base + Math.min(count, RACE_WIDTH);
  let best = -INF;
  let bestMove = -1;
  for (let m = base; m < end; m += 1) {
    pickNext(m, base + count);
    const from = moveFrom[m]!;
    const to = moveTo[m]!;
    make(from, to);
    passTurn(); // the opponent does not move in a race
    const score = won(s)
      ? WIN - (ply + 1)
      : missedDeadline(s, absPly)
        ? -(WIN - (ply + 1))
        : raceSearch(s, depth - 1, ply + 1);
    passTurn();
    make(to, from);
    if (aborted) return 0;
    if (score > best) {
      best = score;
      bestMove = from * 128 + to;
    }
  }
  ttStore(depth, EXACT, best, ply, bestMove);
  return best;
}

function raceNoise(): number {
  return noiseAmp === 0 ? 0 : noise();
}

function separated(): boolean {
  let redMin = 99;
  let blueMax = -99;
  for (let i = 0; i < pieceCount[0]!; i += 1) redMin = Math.min(redMin, RANK[pieces[0][i]!]!);
  for (let i = 0; i < pieceCount[1]!; i += 1) blueMax = Math.max(blueMax, RANK[pieces[1][i]!]!);
  return redMin > blueMax;
}

function positionHash(text: string): [number, number] | null {
  const [placement, turn] = text.split(' ');
  if (!placement || !turn) return null;
  const ranks = placement.split('/');
  const rows = CHINESE_CHECKERS_ROW_COUNT;
  if (ranks.length !== rows) return null;
  let lo = 0;
  let hi = 0;
  const rowStart: number[] = [];
  for (let id = 0, r = -9; id < N; id += 1) {
    if (CHINESE_CHECKERS_HOLES[id]!.r !== r) {
      r = CHINESE_CHECKERS_HOLES[id]!.r;
      rowStart.push(id);
    }
  }
  for (let i = 0; i < rows; i += 1) {
    let id = rowStart[rows - 1 - i]!;
    for (const token of ranks[i]!.match(/\d+|./g) ?? []) {
      if (token === 'R' || token === 'B') {
        const s = token === 'R' ? 0 : 1;
        lo ^= Z_LO[s * N + id]!;
        hi ^= Z_HI[s * N + id]!;
        id += 1;
      } else id += Number(token);
    }
  }
  if (turn === 'b') {
    lo ^= SIDE_LO;
    hi ^= SIDE_HI;
  }
  return [lo >>> 0, hi >>> 0];
}

function loadHistoryDraws(state: ChineseCheckersState): void {
  historyDrawLo = new Set();
  historyDrawHi = new Map();
  for (const [text, count] of Object.entries(state.repetitions)) {
    if (count < 2) continue;
    const hash = positionHash(text);
    if (!hash) continue;
    historyDrawLo.add(hash[0]);
    const list = historyDrawHi.get(hash[0]) ?? [];
    list.push(hash[1]);
    historyDrawHi.set(hash[0], list);
  }
}

// ---------------------------------------------------------------- the bot

/** Fail closed: the tables above describe the default board only. */
function assertDefaultBoard(state: ChineseCheckersState): void {
  if (!isChineseCheckersDefaultBoard(state.rules)) {
    throw new Error('The Chinese checkers bot plays only the default board');
  }
}

/** The bot's own move generator on `state`, in its root order. Exported for
 * the differential test against the kernel's getChineseCheckersLegalMoves. */
export function chineseCheckersBotMoves(state: ChineseCheckersState): ChineseCheckersMove[] {
  if (state.status.type !== 'playing') return [];
  loadState(state);
  const count = generate(stm, 0, cornerClosed(basePly));
  const moves: ChineseCheckersMove[] = [];
  for (let m = 0; m < count; m += 1) moves.push({ from: moveFrom[m]!, to: moveTo[m]! });
  return moves;
}

/** A uniformly random legal move, seeded; the baseline opponent. */
export function randomChineseCheckersMove(
  state: ChineseCheckersState,
  seed: number,
): ChineseCheckersMove | null {
  assertDefaultBoard(state);
  const moves = getChineseCheckersLegalMoves(state);
  if (moves.length === 0) return null;
  const rng = mulberry32(mix32(seed ^ Math.imul(state.ply + 1, 0x9e3779b1)));
  return moves[rng() % moves.length]!;
}

/** A seeded random legal move that does not move away from the target apex. */
function randomNonRetreatingMove(
  state: ChineseCheckersState,
  legal: readonly ChineseCheckersMove[],
  rng: () => number,
): ChineseCheckersMove {
  const dist = DIST[state.turn === 'red' ? 0 : 1];
  const pool = legal.filter((m) => dist[m.to]! <= dist[m.from]!);
  const from = pool.length > 0 ? pool : legal;
  return from[rng() % from.length]!;
}

/** Picks a move for the side to move. Null when the game is over. */
export function chooseChineseCheckersMove(
  state: ChineseCheckersState,
  options: ChineseCheckersBotOptions,
): ChineseCheckersBotResult | null {
  return pickMove(state, options, true);
}

/** Own moves before the deadline, as a share of the deadline, from which a bot
 * with a piece still in its starting corner plays a move that brings one
 * nearer out whenever it has one. */
const HOME_EXIT_GUARD_SHARE = 0.7;

/** For play, while the home-exit guard is on for the side to move: the moves it
 * prefers, best tier first. A move that brings the deepest piece left in the
 * starting corner nearer out, then one that brings any piece there nearer out
 * (the apex piece is the one the opponent's arrivals wall in). Empty when the
 * guard is off: no deadline, too early, or nothing left at home. */
function homeExitTiers(state: ChineseCheckersState): ((move: ChineseCheckersMove) => boolean)[] {
  const deadline = state.rules.homeDeadlineMove;
  if (deadline === null) return [];
  const left = deadline - chineseCheckersOwnMoveNumber(state.ply) + 1;
  if (left < 1 || left > Math.ceil(deadline * HOME_EXIT_GUARD_SHARE)) return [];
  const exit = EXITS[state.rules.piecesPerSide][state.turn === 'red' ? 0 : 1];
  let deepest = 0;
  state.board.forEach((p, id) => {
    if (p === state.turn && exit[id]! > deepest) deepest = exit[id]!;
  });
  if (deepest === 0) return [];
  const nearer = (move: ChineseCheckersMove) => exit[move.to]! < exit[move.from]!;
  return [(move) => exit[move.from] === deepest && nearer(move), nearer];
}

/** For play, once every piece of the side to move but one stands in its target:
 * the moves it prefers, best tier first. A winning move; then, among moves that
 * take no piece out of the target, one that brings the last piece nearer the
 * nearest target hole it can still fill (a hole the opponent holds counts under
 * all-pieces-home, whose holder must leave), one that keeps it no farther, and
 * failing both the ones that leave it nearest. Empty with any other count. */
function lastPieceTiers(
  state: ChineseCheckersState,
  legal: readonly ChineseCheckersMove[],
): ((move: ChineseCheckersMove) => boolean)[] {
  const side = state.turn;
  const s = side === 'red' ? 0 : 1;
  const target = TARGETS[state.rules.piecesPerSide][s];
  const holes = TARGET_LISTS[state.rules.piecesPerSide][s];
  let last = -1;
  for (let id = 0; id < state.board.length; id += 1) {
    if (state.board[id] !== side || target[id]) continue;
    if (last >= 0) return [];
    last = id;
  }
  if (last < 0) return [];
  const allHome = state.rules.winRule === 'all-pieces-home';
  const gapOn = (cells: readonly (ChineseCheckersSide | null)[], piece: number) => {
    let best = 127;
    for (const h of holes) {
      if (allHome ? cells[h] === side : cells[h] !== null) continue;
      best = Math.min(best, HEX[piece * N + h]!);
    }
    return best;
  };
  const before = gapOn(state.board, last);
  const gaps = new Map<string, number>();
  const gapAfter = (move: ChineseCheckersMove) => {
    const k = `${move.from}-${move.to}`;
    let gap = gaps.get(k);
    if (gap === undefined) {
      const cells = state.board.slice();
      cells[move.to] = side;
      cells[move.from] = null;
      gap = gapOn(cells, move.from === last ? move.to : last);
      gaps.set(k, gap);
    }
    return gap;
  };
  const stays = (move: ChineseCheckersMove) => !(target[move.from] && !target[move.to]);
  let nearest = 127;
  for (const move of legal) if (stays(move)) nearest = Math.min(nearest, gapAfter(move));
  const wins = (move: ChineseCheckersMove) => {
    const result = applyChineseCheckersMove(state, move);
    return (
      result.ok && result.state.status.type === 'finished' && result.state.status.winner === side
    );
  };
  return [
    wins,
    (move) => stays(move) && gapAfter(move) < before,
    (move) => stays(move) && gapAfter(move) <= before,
    (move) => stays(move) && gapAfter(move) === nearest,
  ];
}

function pickMove(
  state: ChineseCheckersState,
  options: ChineseCheckersBotOptions,
  play: boolean,
): ChineseCheckersBotResult | null {
  const started = Date.now();
  assertDefaultBoard(state);
  const legal = getChineseCheckersLegalMoves(state);
  if (legal.length === 0) return null;
  const level = options.level;
  const config = options.config ?? CHINESE_CHECKERS_BOT_LEVELS[level];
  if (!config) throw new Error(`Unknown Chinese checkers bot level ${String(level)}`);
  const finish = (
    move: ChineseCheckersMove,
    mode: ChineseCheckersBotInfo['mode'],
    depth: number,
    score: number,
    preference: readonly ChineseCheckersMove[] = legal,
  ): ChineseCheckersBotResult => {
    let chosen = legal.find((m) => m.from === move.from && m.to === move.to);
    // The bot's generator mirrors the kernel's; a disagreement is a bug to
    // surface, never a move to substitute.
    if (!chosen)
      throw new Error(`Chinese checkers bot chose an illegal move ${move.from}-${move.to}`);
    // Root guard: never a move that loses by the starting-corner deadline while
    // another exists (a search cut short at depth 1 can leave one first).
    if (losesByDeadline(state, chosen)) {
      const safe = preference.find((m) => !losesByDeadline(state, m));
      if (safe) chosen = legal.find((m) => m.from === safe.from && m.to === safe.to) ?? chosen;
    }
    // Home-exit guard (play only): late in the deadline's run, a move that
    // brings no starting-corner piece nearer out gives way to the level's own
    // highest-ranked one that does, so a weak level's noise picks among them
    // and the corner is clear before the opponent's arrivals wall it in.
    // Last-piece guard (play only), when that one is off: with one piece left
    // outside the target, the same rule over lastPieceTiers; a win the search
    // has proven stands against all but a win in one.
    const homeExit = play ? homeExitTiers(state) : [];
    const lastPiece = play && homeExit.length === 0 ? lastPieceTiers(state, legal) : [];
    const tiers =
      homeExit.length > 0 ? homeExit : score > WIN_BOUND ? lastPiece.slice(0, 1) : lastPiece;
    for (const tier of tiers) {
      const out = tier(chosen)
        ? chosen
        : preference.find((m) => tier(m) && !losesByDeadline(state, m));
      if (!out) continue;
      chosen = legal.find((m) => m.from === out.from && m.to === out.to) ?? chosen;
      break;
    }
    return {
      move: chosen,
      notation: formatChineseCheckersMove(chosen),
      info: { level, mode, depth, nodes, score, elapsedMs: Date.now() - started },
    };
  };
  nodes = 0;
  if (config.randomShare > 0) {
    const rng = mulberry32(mix32((options.seed ^ 0x1b873593) >>> 0));
    if (rng() / 0x100000000 < config.randomShare)
      return finish(randomNonRetreatingMove(state, legal, rng), 'random', 0, 0);
  }

  loadState(state);
  loadHistoryDraws(state);
  for (let t = 0; t < 2; t += 1) {
    endgameCharge[t] = pieceCount[t]! - ownIn[t]! <= ENDGAME_OUTSIDE ? 1 : 0;
  }
  rootSide = stm;
  noiseAmp = config.noise;
  noiseSeed = mix32((options.seed ^ 0x5bd1e995) >>> 0);
  evalSign = options.plantedMutant === 'negated-eval' ? -1 : 1;
  setEvaluation(options.evaluation ?? CHINESE_CHECKERS_CLASSIC_EVAL);
  progressFast = options.progressReference !== true;
  mutantFirstLandingOnly = options.plantedMutant === 'progress-first-landing-only';
  mutantStaleLabels = options.plantedMutant === 'progress-stale-labels';
  // Each call reads only its own generation's entries, so earlier calls never
  // change a result; on wrap the stamps are cleared so a 256-call-old entry
  // cannot pass for a fresh one.
  generation = (generation + 1) & 0xff;
  if (generation === 0) {
    ttGen.fill(0);
    generation = 1;
  }
  killerA.fill(-1);
  killerB.fill(-1);
  aborted = false;
  // An explicit node budget wins and is deterministic; otherwise the level's
  // budget, with a wall-clock backstop for live play.
  nodeLimit = Math.max(1, options.maxNodes ?? config.nodes);
  const timeMs =
    options.timeMs ?? (options.maxNodes === undefined ? CHINESE_CHECKERS_BOT_BACKSTOP_MS : null);
  deadline = timeMs === null ? Number.POSITIVE_INFINITY : started + timeMs;
  const maxDepth = Math.min(config.maxDepth, MAX_PLY - 3);

  const s = stm;
  const race = separated();
  // A position's value depends on the move number while either side still has
  // a piece in its starting corner and the deadline window is within the
  // search's reach; the hash holds no move number, so the table then only
  // orders moves.
  ttCutoffs = !(
    deadlineMove > 0 &&
    (homeIn(0) > 0 || homeIn(1) > 0) &&
    deadlineMove - chineseCheckersOwnMoveNumber(basePly) < DEADLINE_WINDOW + DEADLINE_REACH
  );
  const rootBase = 0;
  const count = generate(s, rootBase, cornerClosed(basePly));
  scoreMoves(s, rootBase, count, 0, -1);
  // Root moves in ordering order; re-sorted by each completed iteration.
  const order: { from: number; to: number; score: number }[] = [];
  for (let m = 0; m < count; m += 1) {
    pickNext(m, count);
    order.push({ from: moveFrom[m]!, to: moveTo[m]!, score: 0 });
  }
  let best = order[0]!;
  let bestScore = 0;
  let completedDepth = 0;
  pathLo[0] = hashLo;
  pathHi[0] = hashHi;

  for (let depth = 1; depth <= maxDepth; depth += 1) {
    let alpha = -INF;
    let iterBest: (typeof order)[number] | null = null;
    let firstDone = false;
    for (const entry of order) {
      make(entry.from, entry.to);
      let score: number;
      if (race) {
        passTurn();
        score = won(s)
          ? WIN - 1
          : missedDeadline(s, basePly)
            ? -(WIN - 1)
            : raceSearch(s, depth - 1, 1);
        passTurn();
      } else {
        score = terminalAfterMove(s, 1) ?? -search(depth - 1, -INF, -alpha, 1, false);
      }
      make(entry.to, entry.from);
      if (aborted) break;
      entry.score = score;
      if (score > alpha || iterBest === null) {
        alpha = score;
        iterBest = entry;
      }
      firstDone = true;
    }
    if (!aborted) {
      best = iterBest!;
      bestScore = alpha;
      completedDepth = depth;
      options.trace?.completed.push(alpha);
      // Stable sort: best first, then by this iteration's (bound) scores.
      order.sort((a, b) => (a === best ? -1 : b === best ? 1 : b.score - a.score));
      if (bestScore > WIN_BOUND || bestScore < -WIN_BOUND) break;
      if (count === 1) break;
      continue;
    }
    // Aborted mid-iteration: the previous best is searched first, so once it is
    // done the partial iteration's best is at least as good at this depth.
    if (firstDone && iterBest !== null) {
      best = iterBest;
      bestScore = alpha;
      if (options.trace) options.trace.partial = alpha;
    }
    break;
  }
  return finish(
    { from: best.from, to: best.to },
    race ? 'race' : 'search',
    completedDepth,
    bestScore,
    order,
  );
}

/** Whether `move` ends the mover's game by the starting-corner deadline. */
function losesByDeadline(state: ChineseCheckersState, move: ChineseCheckersMove): boolean {
  if (state.rules.homeDeadlineMove === null) return false;
  const result = applyChineseCheckersMove(state, move);
  return (
    result.ok &&
    result.state.status.type === 'finished' &&
    result.state.status.reason === 'home-deadline'
  );
}

// ----------------------------------------------------------------- analysis

export type ChineseCheckersBotAnalysis = {
  /** From the side to move; in a race, the mover's own-progress score. */
  readonly score: number;
  readonly bestMove: ChineseCheckersMove;
  /** The principal line, best move first, read from the transposition table.
   * In a race it holds the mover's own moves only (the opponent is ignored). */
  readonly line: readonly ChineseCheckersMove[];
  readonly depth: number;
  readonly nodes: number;
  readonly mode: 'search' | 'race';
  /** The root score of every completed iteration, index 0 depth 1 (own moves
   * only in a race); the last is `score` unless `partialScore` is set. */
  readonly iterationScores: readonly number[];
  /** The score of an iteration the budget cut short, when its best was kept
   * (it is then `score`, one iteration deeper than `depth`); else null. */
  readonly partialScore: number | null;
};

/** Analysis default budget: level 8's node budget. */
export const CHINESE_CHECKERS_BOT_ANALYSIS_NODES = CHINESE_CHECKERS_BOT_LEVELS[8].nodes;

/** Walks the transposition table of the search that just ran from `state`. */
function principalLine(
  state: ChineseCheckersState,
  first: ChineseCheckersMove,
  race: boolean,
  maxLength: number,
): ChineseCheckersMove[] {
  loadState(state);
  const line: ChineseCheckersMove[] = [first];
  const seen = new Set<string>();
  const step = (from: number, to: number) => {
    make(from, to);
    if (race) passTurn();
    seen.add(`${hashLo}:${hashHi}`);
  };
  step(first.from, first.to);
  while (line.length < maxLength && basePly + line.length < rules.maxPlies) {
    if (won(0) || won(1)) break;
    // The line ends where a move lost by the deadline.
    if (missedDeadline(race ? stm : stm ^ 1, basePly + (race ? 2 : 1) * (line.length - 1))) break;
    const i = hashLo & TT_MASK;
    if (ttGen[i] !== generation || ttKey[i] !== hashHi) break;
    const packed = ttMove[i]!;
    if (packed < 0) break;
    const from = Math.floor(packed / 128);
    const to = packed % 128;
    const count = generate(stm, 0, cornerClosed(basePly + (race ? 2 : 1) * line.length));
    let legal = false;
    for (let m = 0; m < count && !legal; m += 1) legal = moveFrom[m] === from && moveTo[m] === to;
    if (!legal) break;
    step(from, to);
    line.push({ from, to });
    if (seen.size < line.length) break; // a repeated position ends the line
  }
  return line;
}

/**
 * A noise-free, random-move-free search at level 8's depth, for analysis. With
 * no `timeMs` it is deterministic for a state and node budget (default
 * CHINESE_CHECKERS_BOT_ANALYSIS_NODES). Null when the game is over.
 */
export function analyseChineseCheckersPosition(
  state: ChineseCheckersState,
  options: {
    readonly maxNodes?: number;
    readonly timeMs?: number;
    readonly evaluation?: ChineseCheckersEvalWeights;
  } = {},
): ChineseCheckersBotAnalysis | null {
  const maxNodes = options.maxNodes ?? CHINESE_CHECKERS_BOT_ANALYSIS_NODES;
  const trace: ChineseCheckersSearchTrace = { completed: [], partial: null };
  const result = pickMove(
    state,
    {
      level: 8,
      seed: 0,
      maxNodes,
      trace,
      ...(options.timeMs === undefined ? {} : { timeMs: options.timeMs }),
      ...(options.evaluation === undefined ? {} : { evaluation: options.evaluation }),
      config: {
        nodes: maxNodes,
        maxDepth: CHINESE_CHECKERS_BOT_LEVELS[8].maxDepth,
        noise: 0,
        randomShare: 0,
      },
    },
    false,
  );
  if (!result) return null;
  const mode = result.info.mode === 'race' ? 'race' : 'search';
  return {
    score: result.info.score,
    bestMove: result.move,
    line: principalLine(state, result.move, mode === 'race', Math.max(1, result.info.depth)),
    depth: result.info.depth,
    nodes: result.info.nodes,
    mode,
    iterationScores: trace.completed,
    partialScore: trace.partial,
  };
}

export type ChineseCheckersProgressCheck = {
  /** Values compared: two per board (each side's term). */
  readonly checks: number;
  readonly mismatches: number;
  /** Whether the starting board is a race (the two sides have passed). */
  readonly race: boolean;
};

/** Test only: the progress term of both sides, fast and reference, on
 * `state` and after every step of a seeded random walk of make and unmake
 * from it (a step undoes the last move about a third of the time). The sides
 * are scored in a random order, as a search may score either first. */
export function chineseCheckersProgressWalkForTest(
  state: ChineseCheckersState,
  options: {
    readonly steps: number;
    readonly seed: number;
    readonly plantedMutant?: 'progress-first-landing-only' | 'progress-stale-labels';
  },
): ChineseCheckersProgressCheck {
  const saved = [progressFast, mutantFirstLandingOnly, mutantStaleLabels] as const;
  loadState(state);
  const race = separated();
  mutantFirstLandingOnly = options.plantedMutant === 'progress-first-landing-only';
  mutantStaleLabels = options.plantedMutant === 'progress-stale-labels';
  const rng = mulberry32(mix32(options.seed >>> 0));
  const fromStack: number[] = [];
  const toStack: number[] = [];
  let checks = 0;
  let mismatches = 0;
  const check = () => {
    const first = rng() < 0x80000000 ? stm : stm ^ 1;
    newProgressBoard();
    progressFast = true;
    const fastA = bestGain(first);
    const fastB = bestGain(first ^ 1);
    progressFast = false;
    const refA = bestGain(first);
    const refB = bestGain(first ^ 1);
    checks += 2;
    if (fastA !== refA) mismatches += 1;
    if (fastB !== refB) mismatches += 1;
  };
  try {
    check();
    for (let step = 0; step < options.steps; step += 1) {
      const depth = fromStack.length;
      if (depth > 0 && (rng() < 0x59999999 || depth >= MAX_PLY - 2)) {
        make(toStack.pop()!, fromStack.pop()!);
      } else {
        const base = depth * MOVES_PER_PLY;
        const count = generate(stm, base, false);
        if (count === 0) continue;
        const m = base + Math.floor((rng() / 0x100000000) * count);
        fromStack.push(moveFrom[m]!);
        toStack.push(moveTo[m]!);
        make(moveFrom[m]!, moveTo[m]!);
      }
      check();
    }
  } finally {
    [progressFast, mutantFirstLandingOnly, mutantStaleLabels] = saved;
  }
  return { checks, mismatches, race };
}

// ------------------------------------------------------------- match harness

export type ChineseCheckersBotPlayer = (state: ChineseCheckersState) => ChineseCheckersMove | null;

/** Plays a game to its end from `state`; returns the final state. */
export function playChineseCheckersBotGame(
  state: ChineseCheckersState,
  players: { readonly red: ChineseCheckersBotPlayer; readonly blue: ChineseCheckersBotPlayer },
): ChineseCheckersState {
  let current = state;
  while (current.status.type === 'playing') {
    const move = players[current.turn](current);
    if (!move) throw new Error('A playing Chinese checkers state had no move');
    const result = applyChineseCheckersMove(current, move);
    if (!result.ok) throw new Error(`Bot played an illegal move: ${result.reason}`);
    current = result.state;
  }
  return current;
}
