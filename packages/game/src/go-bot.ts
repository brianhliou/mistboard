// Go bot (#1231, slice 2): Monte Carlo tree search with RAVE over the fast
// playout board in go-playout-board.ts, in the manner of michi (Petr Baudis,
// MIT): priors from capture/escape tactics, 3x3 shapes, distance to the last
// move and empty-area heuristics; no exploration term (the priors and RAVE
// carry it). Pure TypeScript, no network, no native engine. Not registered as
// a game spec or an engine; nothing in the site calls it yet.
//
// Rules are the kernel's (variants-go.ts): Chinese area scoring, positional
// superko. Root candidates come from the kernel's exact legal list; deeper
// tree moves are checked against the game's superko history and the tree
// path by hash (a 53-bit key, so a false refusal needs a hash collision).
// Playouts enforce simple ko only.
//
// Strength comes from the playout budget per move (eight levels, scaled by
// 81 / points on larger boards, so a move costs about the same time on
// every size) plus, on the lowest levels, a chance of a uniformly random
// move and a visit-weighted random choice. A fixed budget and seed give the
// same move every time; `timeMs` only ever stops a search early.

import {
  BLACK,
  EMPTY,
  GO_DEFAULT_PLAYOUT_POLICY,
  GO_PATTERN3,
  GoPlayoutBoard,
  type GoPlayoutPolicy,
  GoRng,
  goRunPlayout,
  PASS,
  WHITE,
} from './go-playout-board.js';
import {
  type GoColor,
  type GoMove,
  type GoState,
  getGoLegalPoints,
  scoreGo,
} from './variants-go.js';

export type GoBotLevel = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export const GO_BOT_LEVELS: readonly GoBotLevel[] = [1, 2, 3, 4, 5, 6, 7, 8];

/** The bot's seat and menu name, one spelling for server and web, in the
 * site's "<Engine> Level N" form ("Rapfi Level 3"). */
export const GO_BOT_FAMILY_NAME = 'Go Bot';
export function goBotDisplayName(level: GoBotLevel): string {
  return `${GO_BOT_FAMILY_NAME} Level ${level}`;
}

type LevelSpec = {
  /** Playouts per move on 9x9. */
  readonly playouts: number;
  /** Chance of a uniformly random candidate instead of a search. */
  readonly randomMove: number;
  /** Final choice: 0 takes the most visited child, otherwise children are
   * drawn in proportion to visits^(1 / temperature). */
  readonly temperature: number;
  readonly resign: boolean;
};

// Calibrated on 9x9, komi 7.5, both colours, 60 games a pairing where time
// allowed (go-bot-match.ts, 2026-11-23). Score against uniform random play
// that keeps its eyes: L1 55%, L2 70%, L3 92%, L4 93%, L5 100%, L6 98%,
// L7 30/30, L8 20/20. Against the level below: L2 65%, L3 82%, L4 68%,
// L5 97%, L6 100%, L7 100%, L8 22/30. Random play is so weak that a bot
// searching on 30% of its moves wins about 93%, so the bottom of the ladder
// is mostly random moves; the steps from L5 up are far wider than below.
const LEVELS: Record<GoBotLevel, LevelSpec> = {
  1: { playouts: 64, randomMove: 0.95, temperature: 1, resign: false },
  2: { playouts: 64, randomMove: 0.88, temperature: 1, resign: false },
  3: { playouts: 128, randomMove: 0.8, temperature: 0.5, resign: false },
  4: { playouts: 128, randomMove: 0.7, temperature: 0.5, resign: false },
  5: { playouts: 300, randomMove: 0.4, temperature: 0.5, resign: true },
  6: { playouts: 1000, randomMove: 0.15, temperature: 0.25, resign: true },
  7: { playouts: 4000, randomMove: 0, temperature: 0, resign: true },
  8: { playouts: 16000, randomMove: 0, temperature: 0, resign: true },
};

export function goBotLevelPlayouts(level: GoBotLevel, size: number): number {
  return Math.max(16, Math.round((LEVELS[level].playouts * 81) / (size * size)));
}

export type GoBotOptions = {
  readonly level: GoBotLevel;
  readonly seed: number;
  /** Wall-clock cap; stops the search early, never extends it. Makes the
   * move depend on machine speed. */
  readonly timeMs?: number;
  /** Replaces the level's playout budget. */
  readonly maxPlayouts?: number;
  /** For tests and experiments: the playout policy (default: the bot's). */
  readonly playoutPolicy?: GoPlayoutPolicy;
};

export type GoBotReason =
  | 'search'
  | 'random-move'
  | 'no-moves'
  | 'opponent-passed-ahead'
  | 'settled'
  | 'pass-best';

export type GoBotInfo = {
  readonly reason: GoBotReason;
  readonly playouts: number;
  /** The bot's estimated chance of winning after its move (0.5 when it did not search). */
  readonly winRate: number;
  /** Most-visited line from the chosen move, the chosen move first. */
  readonly pv: readonly GoMove[];
  readonly elapsedMs: number;
};

export type GoBotDecision = {
  readonly move: GoMove;
  /** The bot judges the game lost; the caller should resign for it. `move`
   * still holds its best try. Never set on levels 1 to 4. */
  readonly resign: boolean;
  readonly info: GoBotInfo;
};

// michi's prior weights: a prior adds pv virtual visits with pw wins.
const PRIOR_EVEN = 10;
const PRIOR_SELFATARI = 10;
const PRIOR_CAPTURE_ONE = 15;
const PRIOR_CAPTURE_MANY = 30;
const PRIOR_PAT3 = 10;
const PRIOR_CFG = [24, 22, 8];
const PRIOR_EMPTYAREA = 10;
const RAVE_EQUIV = 3500;
const EXPAND_VISITS = 8;
const RESIGN_WIN_RATE = 0.05;
const DEADLINE_CHECK_EVERY = 32;

class Node {
  readonly move: number;
  /** BLACK or WHITE: who played `move`. */
  readonly color: number;
  n = 0;
  w = 0;
  pn: number;
  pw: number;
  rn = 0;
  rw = 0;
  children: Node[] | null = null;
  constructor(move: number, color: number, pn: number, pw: number) {
    this.move = move;
    this.color = color;
    this.pn = pn;
    this.pw = pw;
  }
  urgency(): number {
    const v = this.n + this.pn;
    const expectation = (this.w + this.pw) / v;
    if (this.rn === 0) return expectation;
    const beta = this.rn / (this.rn + v + (v * this.rn) / RAVE_EQUIV);
    return beta * (this.rw / this.rn) + (1 - beta) * expectation;
  }
}

function colorCode(color: GoColor): number {
  return color === 'black' ? BLACK : WHITE;
}

/** True once a game has been resumed after a scoring phase: from then on the
 * bot removes dead stones itself instead of counting on a dead-stone agreement. */
function wasResumed(state: GoState): boolean {
  let run = 0;
  for (const move of state.moves) {
    if (move.type === 'pass') {
      run += 1;
      if (run >= 2) return true;
    } else run = 0;
  }
  return false;
}

/** Mixes a game seed with a ply number into a fresh 32-bit seed. */
export function goBotSeed(seed: number, ply: number): number {
  let h = Math.imul((seed >>> 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(ply + 1, 0xc2b2ae35);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  return h >>> 0;
}

type SearchContext = {
  readonly state: GoState;
  readonly root: GoPlayoutBoard;
  readonly board: GoPlayoutBoard;
  readonly rng: GoRng;
  readonly policy: GoPlayoutPolicy;
  readonly komi: number;
  readonly maxPlies: number;
  readonly amaf: Uint8Array;
  readonly owners: Int8Array;
  /** Sum over playouts of each padded point's owner (+1 black, -1 white). */
  readonly ownership: Float64Array;
  readonly pathKeys: number[];
  readonly dist: Int16Array;
  readonly queue: Int16Array;
};

/** 0-1 BFS distance in the common-fate graph (a group is one node) from
 * `from`, capped at 4. */
function cfgDistances(ctx: SearchContext, b: GoPlayoutBoard, from: number): void {
  const dist = ctx.dist;
  dist.fill(4);
  if (from === PASS) return;
  const q = ctx.queue;
  const cap = q.length;
  let head = cap >> 1;
  let tail = head;
  dist[from] = 0;
  q[tail++] = from;
  const dirs = b.neighbours();
  const cells = b.cells;
  while (head !== tail) {
    const p = q[head];
    head = (head + 1) % cap;
    const d = dist[p];
    if (d >= 3) continue;
    for (let k = 0; k < 4; k += 1) {
      const r = p + dirs[k];
      if (cells[r] === 3) continue;
      const same = cells[p] !== EMPTY && cells[r] === cells[p];
      const nd = same ? d : d + 1;
      if (nd < dist[r]) {
        dist[r] = nd;
        if (same) {
          head = (head - 1 + cap) % cap;
          q[head] = r;
        } else {
          q[tail] = r;
          tail = (tail + 1) % cap;
        }
      }
    }
  }
}

function emptyArea(b: GoPlayoutBoard, p: number): boolean {
  const w = b.width;
  const cells = b.cells;
  for (let dy = -3; dy <= 3; dy += 1) {
    const ay = Math.abs(dy);
    for (let dx = ay - 3; dx <= 3 - ay; dx += 1) {
      const q = p + dy * w + dx;
      if (q < 0 || q >= cells.length) continue;
      const v = cells[q];
      if (v === BLACK || v === WHITE) return false;
    }
  }
  return true;
}

/** Children for the side to move on `b`, with priors. `allowed` restricts
 * the root to the kernel's superko-exact list. */
function expand(
  ctx: SearchContext,
  node: Node,
  b: GoPlayoutBoard,
  allowed: Uint8Array | null,
  rootPass: boolean,
): void {
  const c = b.turn;
  const o = 3 - c;
  const cells = b.cells;
  const children: Node[] = [];
  // Tactical bonus per point: capture or escape of a group in atari.
  const bonus = new Map<number, number>();
  const toPad = b.geo.toPad;
  for (let i = 0; i < toPad.length; i += 1) {
    const p = toPad[i];
    const v = cells[p];
    if (v === EMPTY || b.head[p] !== p || !b.inAtari(p)) continue;
    const lib = b.atariLib(p);
    const weight = b.stones[p] > 1 ? PRIOR_CAPTURE_MANY : PRIOR_CAPTURE_ONE;
    if (v === o) bonus.set(lib, Math.max(bonus.get(lib) ?? 0, weight));
    else if (b.libertiesAfter(lib, c, 2) >= 2)
      bonus.set(lib, Math.max(bonus.get(lib) ?? 0, weight));
  }
  cfgDistances(ctx, b, b.last);
  const keys = ctx.pathKeys;
  const history = ctx.state.history;
  for (let i = 0; i < toPad.length; i += 1) {
    const p = toPad[i];
    if (cells[p] !== EMPTY) continue;
    if (allowed) {
      if (allowed[p] === 0) continue;
    } else {
      if (!b.isLegal(p) || b.isEyeish(p, c)) continue;
      const key = b.hashKeyAfter(p, c);
      if (history.has(key) || keys.includes(key)) continue;
    }
    let pn = PRIOR_EVEN;
    let pw = PRIOR_EVEN / 2;
    const tactic = bonus.get(p);
    if (tactic !== undefined) {
      pn += tactic;
      pw += tactic;
    }
    if (b.libertiesAfter(p, c, 2) < 2) pn += PRIOR_SELFATARI;
    if (GO_PATTERN3[b.pattern3(p)] === 1) {
      pn += PRIOR_PAT3;
      pw += PRIOR_PAT3;
    }
    const d = ctx.dist[p];
    if (d >= 1 && d <= 3) {
      pn += PRIOR_CFG[d - 1];
      pw += PRIOR_CFG[d - 1];
    }
    if (emptyArea(b, p)) {
      const line = b.geo.line[p];
      if (line <= 1) pn += PRIOR_EMPTYAREA;
      else if (line === 2) {
        pn += PRIOR_EMPTYAREA;
        pw += PRIOR_EMPTYAREA;
      }
    }
    children.push(new Node(p, c, pn, pw));
  }
  // Shuffle so equal urgencies do not always favour the lowest point.
  for (let i = children.length - 1; i > 0; i -= 1) {
    const j = ctx.rng.int(i + 1);
    const t = children[i];
    children[i] = children[j];
    children[j] = t;
  }
  // A pass child below the root only when nothing else is playable; at the
  // root (late in the game) with a prior of no wins, so it is chosen only on
  // its own results.
  if (children.length === 0) children.push(new Node(PASS, c, PRIOR_EVEN, PRIOR_EVEN / 2));
  else if (rootPass) children.push(new Node(PASS, c, PRIOR_EVEN, 0));
  node.children = children;
}

function selectChild(node: Node): Node {
  const children = node.children as Node[];
  let best = children[0];
  let bestValue = -1;
  for (let i = 0; i < children.length; i += 1) {
    const u = children[i].urgency();
    if (u > bestValue) {
      bestValue = u;
      best = children[i];
    }
  }
  return best;
}

function playoutOnce(ctx: SearchContext, root: Node, allowed: Uint8Array, rootPass: boolean): void {
  const b = ctx.board;
  b.copyFrom(ctx.root);
  const amaf = ctx.amaf;
  amaf.fill(0);
  ctx.pathKeys.length = 0;
  const path: Node[] = [root];
  let node = root;
  for (;;) {
    if (b.passes >= 2) break;
    if (node.children === null) {
      if (node !== root && node.n < EXPAND_VISITS) break;
      expand(ctx, node, b, node === root ? allowed : null, node === root && rootPass);
    }
    const child = selectChild(node);
    if (child.move === PASS) b.pass();
    else {
      if (amaf[child.move] === 0) amaf[child.move] = child.color;
      b.play(child.move);
      ctx.pathKeys.push(b.hashKey());
    }
    path.push(child);
    node = child;
  }
  if (b.passes < 2) goRunPlayout(b, ctx.rng, ctx.policy, ctx.maxPlies, amaf);
  const owners = ctx.owners;
  const margin = b.areaScore(owners) - ctx.komi;
  const blackResult = margin > 0 ? 1 : margin < 0 ? 0 : 0.5;
  const toPad = b.geo.toPad;
  for (let i = 0; i < toPad.length; i += 1) ctx.ownership[toPad[i]] += owners[toPad[i]];
  for (let k = 0; k < path.length; k += 1) {
    const n = path[k];
    n.n += 1;
    n.w += n.color === BLACK ? blackResult : 1 - blackResult;
    const children = n.children;
    if (children === null) continue;
    for (let j = 0; j < children.length; j += 1) {
      const ch = children[j];
      if (ch.move !== PASS && amaf[ch.move] === ch.color) {
        ch.rn += 1;
        ch.rw += ch.color === BLACK ? blackResult : 1 - blackResult;
      }
    }
  }
}

function makeContext(state: GoState, seed: number, policy: GoPlayoutPolicy): SearchContext {
  const root = GoPlayoutBoard.fromState(state);
  const cells = root.geo.cells;
  return {
    state,
    root,
    board: root.clone(),
    rng: new GoRng(seed),
    policy,
    komi: state.rules.komi,
    maxPlies: 3 * state.size * state.size,
    amaf: new Uint8Array(cells),
    owners: new Int8Array(cells),
    ownership: new Float64Array(cells),
    pathKeys: [],
    dist: new Int16Array(cells),
    queue: new Int16Array(cells * 2 + 2),
  };
}

function toMove(board: GoPlayoutBoard, pad: number): GoMove {
  return pad === PASS ? { type: 'pass' } : { type: 'place', point: board.geo.toPoint[pad] };
}

export type GoDeadStoneOptions = {
  readonly seed: number;
  /** Playouts to average (default 400 on 9x9, scaled down on larger boards). */
  readonly playouts?: number;
  /** For tests and experiments: the playout policy. */
  readonly playoutPolicy?: GoPlayoutPolicy;
};

export type GoOwnershipEstimate = {
  /** Per kernel point, from +1 (always Black's at the end) to -1 (always White's). */
  readonly ownership: readonly number[];
  /** Kernel points of stones judged dead, ascending. */
  readonly dead: readonly number[];
};

/** Ownership by averaging playouts from the position (each side moving first
 * in half of them), and the stones whose group ends up the opponent's in most
 * of them. Stones in seki survive the playouts (the policy refuses most
 * self-ataris) and are not marked. Deterministic for a seed. */
export function estimateGoOwnership(
  state: GoState,
  options: GoDeadStoneOptions,
): GoOwnershipEstimate {
  const points = state.size * state.size;
  const playouts = options.playouts ?? Math.max(64, Math.round((400 * 81) / points));
  const ctx = makeContext(state, options.seed, options.playoutPolicy ?? GO_DEFAULT_PLAYOUT_POLICY);
  const root = ctx.root;
  root.passes = 0;
  root.ko = 0;
  const b = ctx.board;
  for (let i = 0; i < playouts; i += 1) {
    b.copyFrom(root);
    b.turn = i % 2 === 0 ? BLACK : WHITE;
    goRunPlayout(b, ctx.rng, ctx.policy, ctx.maxPlies, null);
    b.areaScore(ctx.owners);
    const toPad = b.geo.toPad;
    for (let k = 0; k < toPad.length; k += 1) ctx.ownership[toPad[k]] += ctx.owners[toPad[k]];
  }
  const toPad = root.geo.toPad;
  const ownership = Array.from(toPad, (p) => ctx.ownership[p] / Math.max(1, playouts));
  // A group is dead when its mean ownership, signed to its own colour, is
  // below -0.3 (the opponent owns its points in about two thirds of playouts).
  const dead: number[] = [];
  const groupSum = new Map<number, { sum: number; count: number }>();
  for (let i = 0; i < points; i += 1) {
    const p = toPad[i];
    const v = root.cells[p];
    if (v === EMPTY) continue;
    const g = root.head[p];
    const entry = groupSum.get(g) ?? { sum: 0, count: 0 };
    entry.sum += v === BLACK ? ownership[i] : -ownership[i];
    entry.count += 1;
    groupSum.set(g, entry);
  }
  for (let i = 0; i < points; i += 1) {
    const p = toPad[i];
    if (root.cells[p] === EMPTY) continue;
    const entry = groupSum.get(root.head[p]) as { sum: number; count: number };
    if (entry.sum / entry.count < -0.3) dead.push(i);
  }
  return { ownership, dead };
}

/** Kernel points of stones that are probably dead (see estimateGoOwnership). */
export function estimateGoDeadStones(state: GoState, options: GoDeadStoneOptions): number[] {
  return [...estimateGoOwnership(state, options).dead];
}

/** Picks a move for the side to move. Throws unless the game is in play. */
export function chooseGoMove(state: GoState, options: GoBotOptions): GoBotDecision {
  if (state.phase !== 'play') throw new Error('Go bot: the game is not in play');
  const started = Date.now();
  const spec = LEVELS[options.level];
  if (!spec) throw new Error(`Go bot: unknown level ${String(options.level)}`);
  const policy = options.playoutPolicy ?? GO_DEFAULT_PLAYOUT_POLICY;
  const me = colorCode(state.turn);
  const points = state.size * state.size;
  const ctx = makeContext(state, options.seed, policy);
  const root = ctx.root;
  const done = (
    move: GoMove,
    reason: GoBotReason,
    extra?: Partial<GoBotInfo>,
    resign = false,
  ): GoBotDecision => ({
    move,
    resign,
    info: {
      reason,
      playouts: extra?.playouts ?? 0,
      winRate: extra?.winRate ?? 0.5,
      pv: extra?.pv ?? [move],
      elapsedMs: Date.now() - started,
    },
  });

  const allowed = new Uint8Array(root.geo.cells);
  const candidates: number[] = [];
  for (const point of getGoLegalPoints(state)) {
    const p = root.geo.toPad[point];
    if (root.isEyeish(p, me)) continue;
    allowed[p] = 1;
    candidates.push(p);
  }
  if (candidates.length === 0) return done({ type: 'pass' }, 'no-moves');

  const resumed = wasResumed(state);
  if (state.consecutivePasses === 1) {
    // Passing now ends play. Pass when the bot wins the count: after its own
    // dead-stone estimate, or (once a game has been resumed) on the board as is.
    const dead = resumed
      ? []
      : estimateGoDeadStones(state, { seed: options.seed ^ 0x5bd1e995, playoutPolicy: policy });
    const scored = scoreGo(state, dead);
    if (scored.ok && scored.score.winner === state.turn) {
      return done({ type: 'pass' }, 'opponent-passed-ahead', { winRate: 1 });
    }
  }

  // No random move once the opponent has passed: the search below passes
  // when nothing is left to play, so a weak level does not wander forever.
  if (spec.randomMove > 0 && state.consecutivePasses === 0 && ctx.rng.next() < spec.randomMove) {
    return done(toMove(root, candidates[ctx.rng.int(candidates.length)]), 'random-move');
  }

  const budget = Math.max(1, options.maxPlayouts ?? goBotLevelPlayouts(options.level, state.size));
  const deadline =
    options.timeMs === undefined ? Number.POSITIVE_INFINITY : started + options.timeMs;
  const tree = new Node(PASS, 3 - me, 0, 0);
  // Pass is a root candidate unless it would end play (handled above); it is
  // only taken below when no stone on the board is in doubt.
  const rootPass = state.consecutivePasses === 0;
  let playouts = 0;
  while (playouts < budget) {
    playoutOnce(ctx, tree, allowed, rootPass);
    playouts += 1;
    if (playouts % DEADLINE_CHECK_EVERY === 0 && Date.now() >= deadline) break;
  }

  const children = tree.children as Node[];
  const ownAt = (p: number): number => ctx.ownership[p] / playouts;
  // Settled: no group in doubt and no empty point in contention, so no move
  // changes the result. After a resume, also no opponent stone left standing
  // in the bot's area.
  const sign = me === BLACK ? 1 : -1;
  let stonesSettled = true;
  let emptiesSettled = true;
  let deadEnemyStanding = false;
  const toPad = root.geo.toPad;
  for (let i = 0; i < toPad.length; i += 1) {
    const p = toPad[i];
    const v = root.cells[p];
    const o = ownAt(p);
    if (v === EMPTY) {
      if (Math.abs(o) < 0.9) emptiesSettled = false;
    } else {
      if (Math.abs(o) < 0.8) stonesSettled = false;
      if (v !== me && o * sign > 0) deadEnemyStanding = true;
      // A group in atari is settled only by the move the playouts make first:
      // the bot capturing it, or saving its own. Passing hands that move to
      // the opponent, so the ownership read does not hold.
      if (root.inAtari(root.head[p])) {
        if (v !== me && allowed[root.atariLib(root.head[p])] === 1) stonesSettled = false;
        if (v === me && o * sign > 0) stonesSettled = false;
      }
    }
  }
  if (playouts >= 64 && stonesSettled && emptiesSettled && !(resumed && deadEnemyStanding)) {
    // The root's wins are counted for the side that moved into it.
    return done({ type: 'pass' }, 'settled', {
      playouts,
      winRate: 1 - tree.w / Math.max(1, tree.n),
    });
  }

  let chosen = children[0];
  for (const child of children) {
    if (child.n > chosen.n || (child.n === chosen.n && child.w > chosen.w)) chosen = child;
  }
  let reason: GoBotReason = 'search';
  if (chosen.move === PASS) {
    if (stonesSettled && !(resumed && deadEnemyStanding)) reason = 'pass-best';
    else {
      const moves = children.filter((child) => child.move !== PASS);
      chosen = moves.reduce((a, b) => (b.n > a.n ? b : a), moves[0]);
    }
  }
  if (spec.temperature > 0 && chosen.move !== PASS) {
    const pool = children.filter((child) => child.move !== PASS && child.n > 0);
    const weights = pool.map((child) => child.n ** (1 / spec.temperature));
    let total = 0;
    for (const weight of weights) total += weight;
    let r = ctx.rng.next() * total;
    for (let i = 0; i < pool.length; i += 1) {
      r -= weights[i];
      if (r <= 0) {
        chosen = pool[i];
        break;
      }
    }
  }
  const winRate = chosen.n > 0 ? chosen.w / chosen.n : 0.5;
  const pv: GoMove[] = [toMove(root, chosen.move)];
  let walk: Node | null = chosen;
  while (walk?.children && pv.length < 12) {
    let next: Node | null = null;
    for (const child of walk.children) if (child.n > 0 && (!next || child.n > next.n)) next = child;
    if (!next) break;
    pv.push(toMove(root, next.move));
    walk = next;
  }
  const resign =
    spec.resign && playouts >= 200 && state.moves.length >= points / 3 && winRate < RESIGN_WIN_RATE;
  return done(toMove(root, chosen.move), reason, { playouts, winRate, pv }, resign);
}
