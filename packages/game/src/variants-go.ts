// Pure Go rules kernel (#1231, slice 1). Not a game spec yet: nothing in the
// registries, rooms or UI reaches it; registration is a later slice.
//
// Rules are Chinese: area scoring (stones plus empty regions bordered by one
// colour only), suicide illegal, positional superko (a placement may not
// recreate any earlier whole-board position, whichever side is to move), komi
// 7 unless given (decided 2026-12-09; whole-number komi makes a tie, jigo,
// possible, and a tie is a draw). Board sizes 9, 13 and 19; handicap is out of scope. Two
// consecutive passes end play and open the scoring phase, where the dead-stone
// set is agreed; play can resume from there (see resumeGoPlay).
//
// Points are flat row-major indices from the bottom-left: A1 = 0, the last
// column of row 1 = size - 1, A2 = size. Display coordinates use the letters
// A-T without I and count rows from the bottom ("D4"); SGF uses its own
// top-left letter pairs.

export type GoColor = 'black' | 'white';
export type GoBoardSize = 9 | 13 | 19;
export const GO_BOARD_SIZES: readonly GoBoardSize[] = [9, 13, 19];
export const GO_DEFAULT_KOMI = 7;
export type GoRules = { readonly ruleset: 'chinese'; readonly komi: number };
export type GoPhase = 'play' | 'scoring' | 'finished';
export type GoMove = { readonly type: 'place'; readonly point: number } | { readonly type: 'pass' };
export type GoMoveRecord = GoMove & { readonly color: GoColor };
/** 64-bit Zobrist hash of the stones on the board, as two signed 32-bit halves. */
export type GoHash = { readonly hi: number; readonly lo: number };
export type GoMoveRejection = 'not-in-play' | 'invalid-point' | 'occupied' | 'suicide' | 'superko';

export type GoScore = {
  /** Area: black stones left after dead removal plus empty points only Black borders. */
  readonly black: number;
  readonly white: number;
  /** Empty points bordered by both colours (dame, seki liberties) or by neither. */
  readonly neutral: number;
  readonly komi: number;
  /** Null only on an exact tie, possible with a whole-number komi. */
  readonly winner: GoColor | null;
  /** |black - white - komi|. */
  readonly margin: number;
  /** Per point, who the point counts for after dead stones are removed. */
  readonly ownership: readonly (GoColor | null)[];
  /** The dead stones removed, ascending. */
  readonly dead: readonly number[];
};

export type GoState = {
  readonly size: GoBoardSize;
  readonly rules: GoRules;
  /** goPosition() of the start; replay = parseGoPosition(root) + moves. */
  readonly root: string;
  readonly board: readonly (GoColor | null)[];
  readonly turn: GoColor;
  readonly phase: GoPhase;
  readonly consecutivePasses: number;
  /** Stones each colour has captured. Area scoring ignores them. */
  readonly prisoners: { readonly black: number; readonly white: number };
  readonly moves: readonly GoMoveRecord[];
  readonly hash: GoHash;
  /**
   * Every whole-board position since the root, the current one included:
   * a 53-bit key of the Zobrist hash mapped to the exact board strings with
   * that key, so a key collision can never reject a legal move.
   */
  readonly history: ReadonlyMap<number, readonly string[]>;
  /** Set by finalizeGo. */
  readonly result: GoScore | null;
};

export type GoMoveCheck =
  | { readonly ok: true; readonly captured: readonly number[] }
  | { readonly ok: false; readonly reason: GoMoveRejection };
export type GoPlayResult =
  | { readonly ok: true; readonly state: GoState; readonly captured: readonly number[] }
  | { readonly ok: false; readonly reason: GoMoveRejection };
export type GoScoreResult =
  | { readonly ok: true; readonly score: GoScore }
  | {
      readonly ok: false;
      readonly reason: 'invalid-point' | 'empty-point';
      readonly point: number;
    };
export type GoPhaseResult =
  | { readonly ok: true; readonly state: GoState }
  | {
      readonly ok: false;
      readonly reason: 'not-scoring' | 'invalid-point' | 'empty-point';
      readonly point?: number;
    };
export type GoReplayResult =
  | { readonly ok: true; readonly state: GoState }
  | { readonly ok: false; readonly ply: number; readonly reason: GoMoveRejection };
export type ParseGoPositionResult =
  | { readonly ok: true; readonly state: GoState }
  | { readonly ok: false; readonly error: string };
export type ParseGoSgfResult =
  | { readonly ok: true; readonly state: GoState; readonly declaredResult?: string }
  | { readonly ok: false; readonly error: string };

const EMPTY = 0;
const BLACK = 1;
const WHITE = 2;
const MAX_POINTS = 19 * 19;
const COLUMNS = 'ABCDEFGHJKLMNOPQRST';
const KEY_CHARS = ['.', 'B', 'W'];

function code(color: GoColor): number {
  return color === 'black' ? BLACK : WHITE;
}

function opposite(color: GoColor): GoColor {
  return color === 'black' ? 'white' : 'black';
}

export function isGoBoardSize(value: unknown): value is GoBoardSize {
  return value === 9 || value === 13 || value === 19;
}

function isValidKomi(komi: number, size: number): boolean {
  return Number.isFinite(komi) && Number.isInteger(komi * 2) && Math.abs(komi) <= size * size;
}

// Zobrist table: mulberry32 from a fixed seed, so every hash (and so every
// stored history key) is identical on every machine and run. Index:
// (colour - 1) * 361 + point; the same table serves all three sizes.
const ZOBRIST_HI = new Int32Array(2 * MAX_POINTS);
const ZOBRIST_LO = new Int32Array(2 * MAX_POINTS);
{
  let a = 0x12319a1d;
  const next = (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return t ^ (t >>> 14);
  };
  for (let i = 0; i < 2 * MAX_POINTS; i += 1) {
    ZOBRIST_HI[i] = next();
    ZOBRIST_LO[i] = next();
  }
}

/** A Map key from the 64-bit hash: the high 21 bits of `hi` and all of `lo`
 * make a 53-bit safe integer. Equal keys are confirmed on the exact board. */
function hashKey(hi: number, lo: number): number {
  return (hi >>> 11) * 4294967296 + (lo >>> 0);
}

type Geometry = {
  readonly size: GoBoardSize;
  readonly points: number;
  /** Four slots per point; real neighbours first, -1 after. */
  readonly adj: Int16Array;
};
const GEOMETRIES = new Map<number, Geometry>();

function geometry(size: GoBoardSize): Geometry {
  const cached = GEOMETRIES.get(size);
  if (cached) return cached;
  const points = size * size;
  const adj = new Int16Array(points * 4).fill(-1);
  for (let p = 0; p < points; p += 1) {
    const x = p % size;
    const y = Math.floor(p / size);
    let k = p * 4;
    if (x > 0) adj[k++] = p - 1;
    if (x < size - 1) adj[k++] = p + 1;
    if (y > 0) adj[k++] = p - size;
    if (y < size - 1) adj[k++] = p + size;
  }
  const geo = { size, points, adj };
  GEOMETRIES.set(size, geo);
  return geo;
}

function toCells(board: readonly (GoColor | null)[]): Uint8Array {
  const cells = new Uint8Array(board.length);
  for (let p = 0; p < board.length; p += 1) {
    const color = board[p];
    if (color) cells[p] = code(color);
  }
  return cells;
}

function fromCells(cells: Uint8Array): (GoColor | null)[] {
  const board: (GoColor | null)[] = new Array(cells.length);
  for (let p = 0; p < cells.length; p += 1) {
    board[p] = cells[p] === BLACK ? 'black' : cells[p] === WHITE ? 'white' : null;
  }
  return board;
}

function cellsKey(cells: Uint8Array): string {
  let key = '';
  for (let p = 0; p < cells.length; p += 1) key += KEY_CHARS[cells[p]!];
  return key;
}

/** Group labels for one board: each stone's group id, and per group its
 * liberty count and the Zobrist XOR of its stones. One O(points) pass. */
type Analysis = {
  readonly group: Int32Array;
  readonly libs: Int32Array;
  readonly hi: Int32Array;
  readonly lo: Int32Array;
};

function analyze(geo: Geometry, cells: Uint8Array): Analysis {
  const n = geo.points;
  const group = new Int32Array(n).fill(-1);
  const libs = new Int32Array(n);
  const hi = new Int32Array(n);
  const lo = new Int32Array(n);
  const mark = new Int32Array(n);
  const stack = new Int32Array(n);
  const adj = geo.adj;
  let groups = 0;
  for (let p = 0; p < n; p += 1) {
    const color = cells[p]!;
    if (color === EMPTY || group[p]! >= 0) continue;
    const id = groups++;
    const tag = id + 1;
    const base = (color - 1) * MAX_POINTS;
    let top = 0;
    let count = 0;
    let h = 0;
    let l = 0;
    stack[top++] = p;
    group[p] = id;
    while (top > 0) {
      const q = stack[--top]!;
      h ^= ZOBRIST_HI[base + q]!;
      l ^= ZOBRIST_LO[base + q]!;
      for (let k = q * 4, end = k + 4; k < end; k += 1) {
        const r = adj[k]!;
        if (r < 0) break;
        const v = cells[r]!;
        if (v === EMPTY) {
          if (mark[r] !== tag) {
            mark[r] = tag;
            count += 1;
          }
        } else if (v === color && group[r]! < 0) {
          group[r] = id;
          stack[top++] = r;
        }
      }
    }
    libs[id] = count;
    hi[id] = h;
    lo[id] = l;
  }
  return { group, libs, hi, lo };
}

type Probe = { hi: number; lo: number; captures: number; readonly groups: Int32Array };
const LEGAL = 0;
const OCCUPIED = 1;
const SUICIDE = 2;

function newProbe(): Probe {
  return { hi: 0, lo: 0, captures: 0, groups: new Int32Array(4) };
}

/** Placement of `color` at empty `p`, ignoring superko: O(1) given the
 * analysis. On LEGAL, `out` holds the resulting hash and captured group ids. */
function probe(
  geo: Geometry,
  cells: Uint8Array,
  an: Analysis,
  hash: GoHash,
  p: number,
  color: number,
  out: Probe,
): number {
  if (cells[p] !== EMPTY) return OCCUPIED;
  const base = (color - 1) * MAX_POINTS;
  let hi = hash.hi ^ ZOBRIST_HI[base + p]!;
  let lo = hash.lo ^ ZOBRIST_LO[base + p]!;
  let free = false;
  let captures = 0;
  const groups = out.groups;
  for (let k = p * 4, end = k + 4; k < end; k += 1) {
    const r = geo.adj[k]!;
    if (r < 0) break;
    const v = cells[r]!;
    if (v === EMPTY) {
      free = true;
      continue;
    }
    const g = an.group[r]!;
    if (v === color) {
      // `p` is one of this group's liberties; any other keeps it alive.
      if (an.libs[g]! > 1) free = true;
      continue;
    }
    if (an.libs[g] !== 1) continue;
    // An adjacent enemy group whose only liberty is `p` is captured.
    free = true;
    let seen = false;
    for (let j = 0; j < captures; j += 1) if (groups[j] === g) seen = true;
    if (seen) continue;
    groups[captures++] = g;
    hi ^= an.hi[g]!;
    lo ^= an.lo[g]!;
  }
  if (!free) return SUICIDE;
  out.hi = hi;
  out.lo = lo;
  out.captures = captures;
  return LEGAL;
}

function isCapturedGroup(g: number, out: Probe): boolean {
  for (let j = 0; j < out.captures; j += 1) if (out.groups[j] === g) return true;
  return false;
}

/** Superko: hash lookup, then an exact board comparison on a hit. */
function repeatsPosition(
  history: GoState['history'],
  cells: Uint8Array,
  an: Analysis,
  p: number,
  color: number,
  out: Probe,
): boolean {
  const earlier = history.get(hashKey(out.hi, out.lo));
  if (earlier === undefined) return false;
  let key = '';
  for (let q = 0; q < cells.length; q += 1) {
    const v = cells[q]!;
    if (q === p) key += KEY_CHARS[color];
    else if (v !== EMPTY && isCapturedGroup(an.group[q]!, out)) key += '.';
    else key += KEY_CHARS[v];
  }
  return earlier.includes(key);
}

function boardHash(cells: Uint8Array): GoHash {
  let hi = 0;
  let lo = 0;
  for (let p = 0; p < cells.length; p += 1) {
    const v = cells[p]!;
    if (v === EMPTY) continue;
    hi ^= ZOBRIST_HI[(v - 1) * MAX_POINTS + p]!;
    lo ^= ZOBRIST_LO[(v - 1) * MAX_POINTS + p]!;
  }
  return { hi, lo };
}

function rootState(
  size: GoBoardSize,
  komi: number,
  board: (GoColor | null)[],
  turn: GoColor,
  passes: number,
  prisoners: { black: number; white: number },
): GoState {
  const cells = toCells(board);
  const hash = boardHash(cells);
  return {
    size,
    rules: { ruleset: 'chinese', komi },
    root: encodePosition(size, board, turn, passes, prisoners, komi),
    board,
    turn,
    phase: passes >= 2 ? 'scoring' : 'play',
    consecutivePasses: passes,
    prisoners,
    moves: [],
    hash,
    history: new Map([[hashKey(hash.hi, hash.lo), [cellsKey(cells)]]]),
    result: null,
  };
}

/** An empty board with Black to move. Throws on an unsupported size or a komi
 * that is not a multiple of 0.5 (configuration errors, not moves). */
export function createGoState(options: { size: GoBoardSize; komi?: number }): GoState {
  const { size, komi = GO_DEFAULT_KOMI } = options;
  if (!isGoBoardSize(size)) throw new Error(`Unsupported Go board size ${String(size)}`);
  if (!isValidKomi(komi, size)) throw new Error(`Invalid Go komi ${String(komi)}`);
  return rootState(size, komi, Array(size * size).fill(null), 'black', 0, { black: 0, white: 0 });
}

/** Every legal placement for the side to move, ascending. Empty outside play.
 * One O(points) group pass, then O(1) per point plus a hash lookup. */
export function getGoLegalPoints(state: GoState): number[] {
  if (state.phase !== 'play') return [];
  const geo = geometry(state.size);
  const cells = toCells(state.board);
  const an = analyze(geo, cells);
  const color = code(state.turn);
  const out = newProbe();
  const points: number[] = [];
  for (let p = 0; p < geo.points; p += 1) {
    if (cells[p] !== EMPTY) continue;
    if (probe(geo, cells, an, state.hash, p, color, out) !== LEGAL) continue;
    if (repeatsPosition(state.history, cells, an, p, color, out)) continue;
    points.push(p);
  }
  return points;
}

/** Legal placements, then pass (always legal in play). */
export function getGoLegalMoves(state: GoState): GoMove[] {
  if (state.phase !== 'play') return [];
  return [
    ...getGoLegalPoints(state).map((point) => ({ type: 'place' as const, point })),
    { type: 'pass' },
  ];
}

type Placement =
  | { readonly ok: false; readonly reason: GoMoveRejection }
  | {
      readonly ok: true;
      readonly cells: Uint8Array;
      readonly an: Analysis;
      readonly out: Probe;
      readonly captured: number[];
    };

function evaluatePlacement(state: GoState, point: number): Placement {
  if (state.phase !== 'play') return { ok: false, reason: 'not-in-play' };
  const geo = geometry(state.size);
  if (!Number.isInteger(point) || point < 0 || point >= geo.points) {
    return { ok: false, reason: 'invalid-point' };
  }
  const cells = toCells(state.board);
  if (cells[point] !== EMPTY) return { ok: false, reason: 'occupied' };
  const an = analyze(geo, cells);
  const color = code(state.turn);
  const out = newProbe();
  if (probe(geo, cells, an, state.hash, point, color, out) === SUICIDE) {
    return { ok: false, reason: 'suicide' };
  }
  if (repeatsPosition(state.history, cells, an, point, color, out)) {
    return { ok: false, reason: 'superko' };
  }
  const captured: number[] = [];
  if (out.captures > 0) {
    for (let q = 0; q < cells.length; q += 1) {
      if (cells[q] !== EMPTY && isCapturedGroup(an.group[q]!, out)) captured.push(q);
    }
  }
  return { ok: true, cells, an, out, captured };
}

/** Whether a move is legal, with the stones it would capture. */
export function checkGoMove(state: GoState, move: GoMove): GoMoveCheck {
  if (move.type === 'pass') {
    return state.phase === 'play'
      ? { ok: true, captured: [] }
      : { ok: false, reason: 'not-in-play' };
  }
  const placement = evaluatePlacement(state, move.point);
  return placement.ok ? { ok: true, captured: placement.captured } : placement;
}

/** Immutable move application. Rejections are typed, never thrown. */
export function playGoMove(state: GoState, move: GoMove): GoPlayResult {
  const color = state.turn;
  if (move.type === 'pass') {
    if (state.phase !== 'play') return { ok: false, reason: 'not-in-play' };
    const passes = state.consecutivePasses + 1;
    return {
      ok: true,
      captured: [],
      state: {
        ...state,
        turn: opposite(color),
        phase: passes >= 2 ? 'scoring' : 'play',
        consecutivePasses: passes,
        moves: [...state.moves, { type: 'pass', color }],
      },
    };
  }
  const placement = evaluatePlacement(state, move.point);
  if (!placement.ok) return placement;
  const { cells, out, captured } = placement;
  for (const q of captured) cells[q] = EMPTY;
  cells[move.point] = code(color);
  const key = hashKey(out.hi, out.lo);
  const history = new Map(state.history);
  history.set(key, [...(history.get(key) ?? []), cellsKey(cells)]);
  return {
    ok: true,
    captured,
    state: {
      ...state,
      board: fromCells(cells),
      turn: opposite(color),
      consecutivePasses: 0,
      prisoners: {
        ...state.prisoners,
        [color]: state.prisoners[color] + captured.length,
      },
      moves: [...state.moves, { type: 'place', point: move.point, color }],
      hash: { hi: out.hi, lo: out.lo },
      history,
    },
  };
}

/** Area score after removing `dead`. Works in any phase (a bot may estimate
 * mid-game); finalizeGo is what records a result. Dead points must hold
 * stones; they need not form whole groups. */
export function scoreGo(state: GoState, dead: Iterable<number> = []): GoScoreResult {
  const geo = geometry(state.size);
  const cells = toCells(state.board);
  const removed = new Set<number>();
  for (const point of dead) {
    if (!Number.isInteger(point) || point < 0 || point >= geo.points) {
      return { ok: false, reason: 'invalid-point', point };
    }
    if (cells[point] === EMPTY) return { ok: false, reason: 'empty-point', point };
    removed.add(point);
  }
  for (const point of removed) cells[point] = EMPTY;
  const ownership: (GoColor | null)[] = Array(geo.points).fill(null);
  const seen = new Uint8Array(geo.points);
  const stack = new Int32Array(geo.points);
  const region: number[] = [];
  let black = 0;
  let white = 0;
  for (let p = 0; p < geo.points; p += 1) {
    if (cells[p] === BLACK) {
      ownership[p] = 'black';
      black += 1;
      continue;
    }
    if (cells[p] === WHITE) {
      ownership[p] = 'white';
      white += 1;
      continue;
    }
    if (seen[p]) continue;
    // Flood the empty region, noting which colours border it.
    let borders = 0;
    let top = 0;
    region.length = 0;
    stack[top++] = p;
    seen[p] = 1;
    while (top > 0) {
      const q = stack[--top]!;
      region.push(q);
      for (let k = q * 4, end = k + 4; k < end; k += 1) {
        const r = geo.adj[k]!;
        if (r < 0) break;
        const v = cells[r]!;
        if (v !== EMPTY) borders |= v;
        else if (!seen[r]) {
          seen[r] = 1;
          stack[top++] = r;
        }
      }
    }
    if (borders === BLACK || borders === WHITE) {
      const owner: GoColor = borders === BLACK ? 'black' : 'white';
      for (const q of region) ownership[q] = owner;
      if (owner === 'black') black += region.length;
      else white += region.length;
    }
  }
  const komi = state.rules.komi;
  const diff = black - white - komi;
  return {
    ok: true,
    score: {
      black,
      white,
      neutral: geo.points - black - white,
      komi,
      winner: diff > 0 ? 'black' : diff < 0 ? 'white' : null,
      margin: Math.abs(diff),
      ownership,
      dead: [...removed].sort((a, b) => a - b),
    },
  };
}

/** SGF RE value: "B+3.5", "W+0.5", "0" for a tie. */
export function goResultString(score: GoScore): string {
  if (score.winner === null) return '0';
  return `${score.winner === 'black' ? 'B' : 'W'}+${String(score.margin)}`;
}

/** Scoring disputes go back to play. Convention (as OGS and KGS do it): the
 * side to move is the opponent of the player who passed last, i.e. the turn
 * the second pass already handed over, so colours still strictly alternate
 * and a move list or SGF replays without a resume marker. The pass count
 * resets: one later pass does not end the game. The board and superko
 * history carry over unchanged. */
export function resumeGoPlay(state: GoState): GoPhaseResult {
  if (state.phase !== 'scoring') return { ok: false, reason: 'not-scoring' };
  return { ok: true, state: { ...state, phase: 'play', consecutivePasses: 0 } };
}

/** Scoring -> finished, recording the area score for the agreed dead set. */
export function finalizeGo(state: GoState, dead: Iterable<number> = []): GoPhaseResult {
  if (state.phase !== 'scoring') return { ok: false, reason: 'not-scoring' };
  const scored = scoreGo(state, dead);
  if (!scored.ok) return scored;
  return { ok: true, state: { ...state, phase: 'finished', result: scored.score } };
}

/** Replays moves from `start`; a move after two passes resumes play first,
 * by the resumeGoPlay convention. */
export function replayGoMoves(start: GoState, moves: readonly GoMove[]): GoReplayResult {
  let state = start;
  for (let ply = 0; ply < moves.length; ply += 1) {
    if (state.phase === 'scoring') {
      const resumed = resumeGoPlay(state);
      if (resumed.ok) state = resumed.state;
    }
    const played = playGoMove(state, moves[ply]!);
    if (!played.ok) return { ok: false, ply, reason: played.reason };
    state = played.state;
  }
  return { ok: true, state };
}

// ---- Coordinates ----

/** "D4": column letter A-T without I, row counted from the bottom. */
export function formatGoPoint(point: number, size: GoBoardSize): string {
  if (!Number.isInteger(point) || point < 0 || point >= size * size) {
    throw new Error('Invalid Go point');
  }
  return `${COLUMNS[point % size]}${1 + Math.floor(point / size)}`;
}

/** Strict canonical form: uppercase column, row without leading zeros. */
export function parseGoPoint(text: string, size: GoBoardSize): number | null {
  const match = /^([A-HJ-T])([1-9]\d?)$/.exec(text);
  // JS's $ also matches before a final newline: require the entire input.
  if (!match || match[0] !== text) return null;
  const col = COLUMNS.indexOf(match[1]!);
  const row = Number(match[2]);
  if (col >= size || row > size) return null;
  return (row - 1) * size + col;
}

export function formatGoMove(move: GoMove, size: GoBoardSize): string {
  return move.type === 'pass' ? 'pass' : formatGoPoint(move.point, size);
}

export function parseGoMove(text: string, size: GoBoardSize): GoMove | null {
  if (text === 'pass') return { type: 'pass' };
  const point = parseGoPoint(text, size);
  return point === null ? null : { type: 'place', point };
}

/** A point as SGF writes it: column then row, each a letter from `a`, counted
 *  from the TOP-left corner. Points here count rows from the bottom (A1 = 0),
 *  so the row flips: on 9x9, A9 (point 72) is `aa` and J1 (point 8) is `ii`
 *  (the corner table is in variants-go.test.ts). The one conversion both
 *  goToSgf and parseGoSgf use. */
export function goSgfPoint(point: number, size: GoBoardSize): string {
  if (!Number.isInteger(point) || point < 0 || point >= size * size)
    throw new Error(`Go point ${point} is off a ${size}x${size} board`);
  const x = point % size;
  const y = size - 1 - Math.floor(point / size);
  return String.fromCharCode(97 + x, 97 + y);
}

/** The inverse of goSgfPoint; null for anything that is not a point on the
 *  board (a pass, `tt`, a letter past the edge). */
export function parseGoSgfPoint(text: string, size: GoBoardSize): number | null {
  if (text.length !== 2) return null;
  const x = text.charCodeAt(0) - 97;
  const y = text.charCodeAt(1) - 97;
  if (x < 0 || x >= size || y < 0 || y >= size) return null;
  return (size - 1 - y) * size + x;
}

/** An SGF text value: `]` and `\` are escaped, nothing else changes. */
function sgfText(value: string): string {
  return value.replace(/[\\\]]/g, (ch) => `\\${ch}`);
}

// ---- Position string ----
//
// "<rows> <turn> <passes> <byBlack>,<byWhite> <komi>", for example the empty
// 9x9 start "9/9/9/9/9/9/9/9/9 b 0 0,0 7". Rows run from the top row down
// to row 1, each left to right: B and W stones, decimal runs of empty points.
// The row count is the size. Passes are the consecutive-pass count (2 means
// the scoring phase). Prisoners are the stones each colour has captured.
// It is a snapshot: superko history before it is not stored, so a parsed
// position treats its own board as the only earlier one. Exact replay of a
// game is parseGoPosition(state.root) followed by replayGoMoves(state.moves).

function encodePosition(
  size: GoBoardSize,
  board: readonly (GoColor | null)[],
  turn: GoColor,
  passes: number,
  prisoners: { readonly black: number; readonly white: number },
  komi: number,
): string {
  const rows: string[] = [];
  for (let row = size - 1; row >= 0; row -= 1) {
    let text = '';
    let empty = 0;
    for (let col = 0; col < size; col += 1) {
      const color = board[row * size + col];
      if (!color) {
        empty += 1;
        continue;
      }
      if (empty) text += String(empty);
      empty = 0;
      text += color === 'black' ? 'B' : 'W';
    }
    if (empty) text += String(empty);
    rows.push(text);
  }
  return `${rows.join('/')} ${turn === 'black' ? 'b' : 'w'} ${passes} ${prisoners.black},${prisoners.white} ${String(komi)}`;
}

/** Snapshot of a game in play or scoring. A finished game is stored as its
 * root, moves and dead set instead; this throws for one. */
export function goPosition(state: GoState): string {
  if (state.phase === 'finished') throw new Error('A finished Go game has no position to continue');
  return encodePosition(
    state.size,
    state.board,
    state.turn,
    state.consecutivePasses,
    state.prisoners,
    state.rules.komi,
  );
}

function parseKomi(text: string, size: number): number | null {
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return null;
  const komi = Number(text);
  return isValidKomi(komi, size) ? komi : null;
}

export function parseGoPosition(text: string): ParseGoPositionResult {
  const fields = text.trim().split(/\s+/);
  if (fields.length !== 5) {
    return { ok: false, error: 'Expected board, turn, passes, prisoners and komi.' };
  }
  const [boardText, turnText, passText, prisonerText, komiText] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  const rows = boardText.split('/');
  const size = rows.length;
  if (!isGoBoardSize(size)) return { ok: false, error: 'Expected 9, 13 or 19 rows.' };
  const board: (GoColor | null)[] = Array(size * size).fill(null);
  for (let r = 0; r < size; r += 1) {
    const row = size - 1 - r;
    let col = 0;
    for (const token of rows[r]!.match(/\d+|./g) ?? []) {
      if (/^[1-9]\d*$/.test(token)) col += Number(token);
      else if (token === 'B' || token === 'W') {
        if (col >= size) return { ok: false, error: `Row ${row + 1} is too long.` };
        board[row * size + col] = token === 'B' ? 'black' : 'white';
        col += 1;
      } else return { ok: false, error: `Invalid Go board token "${token}".` };
      if (col > size) return { ok: false, error: `Row ${row + 1} is too long.` };
    }
    if (col !== size) return { ok: false, error: `Row ${row + 1} needs ${size} points.` };
  }
  const turn = turnText === 'b' ? 'black' : turnText === 'w' ? 'white' : null;
  if (!turn) return { ok: false, error: 'Expected side to move b or w.' };
  if (!/^[012]$/.test(passText)) return { ok: false, error: 'Expected 0, 1 or 2 passes.' };
  const prisonerMatch = /^(0|[1-9]\d*),(0|[1-9]\d*)$/.exec(prisonerText);
  if (!prisonerMatch) return { ok: false, error: 'Expected prisoners as <black>,<white>.' };
  const komi = parseKomi(komiText, size);
  if (komi === null) return { ok: false, error: 'Expected a komi in steps of 0.5.' };
  const geo = geometry(size);
  const an = analyze(geo, toCells(board));
  for (let p = 0; p < geo.points; p += 1) {
    if (board[p] && an.libs[an.group[p]!] === 0) {
      return { ok: false, error: `The group at ${formatGoPoint(p, size)} has no liberties.` };
    }
  }
  return {
    ok: true,
    state: rootState(size, komi, board, turn, Number(passText), {
      black: Number(prisonerMatch[1]),
      white: Number(prisonerMatch[2]),
    }),
  };
}

// ---- SGF ----

export type GoSgfOptions = {
  /** PB / PW: the seats' display names. Absent or null writes no tag. */
  readonly players?: { readonly black?: string | null; readonly white?: string | null };
  /** RE as stored by whoever ended the game (a room's resignation or flag is
   *  not in the kernel state). Absent: the kernel's own finalized score, if
   *  any; null: no RE. */
  readonly result?: string | null;
};

/** FF[4] main line from an empty board with Black to move. Passes are empty
 * values; RE is written once the game is finalized, or as `options.result`.
 * Throws for a game that started from a set-up position (no handicap or AB/AW
 * support yet). */
export function goToSgf(state: GoState, options: GoSgfOptions = {}): string {
  const empty = createGoState({ size: state.size, komi: state.rules.komi });
  if (state.root !== empty.root) throw new Error('Only games from an empty board export to SGF');
  let root = `GM[1]FF[4]CA[UTF-8]SZ[${state.size}]KM[${String(state.rules.komi)}]RU[Chinese]`;
  const { black, white } = options.players ?? {};
  if (black) root += `PB[${sgfText(black)}]`;
  if (white) root += `PW[${sgfText(white)}]`;
  const result =
    options.result !== undefined
      ? options.result
      : state.phase === 'finished' && state.result
        ? goResultString(state.result)
        : null;
  if (result) root += `RE[${sgfText(result)}]`;
  const moves = state.moves
    .map(
      (move) =>
        `;${move.color === 'black' ? 'B' : 'W'}[${move.type === 'pass' ? '' : goSgfPoint(move.point, state.size)}]`,
    )
    .join('');
  return `(;${root}${moves})`;
}

type SgfNode = Map<string, string[]>;

/** Main line of the first game tree: at each branch, the first variation. */
function sgfMainLine(text: string): SgfNode[] | string {
  let i = 0;
  const skip = (): void => {
    while (i < text.length && /\s/.test(text[i]!)) i += 1;
  };
  const value = (): string | null => {
    i += 1; // '['
    let out = '';
    while (i < text.length) {
      const ch = text[i]!;
      if (ch === '\\') {
        out += text[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (ch === ']') {
        i += 1;
        return out;
      }
      out += ch;
      i += 1;
    }
    return null;
  };
  const node = (): SgfNode | string => {
    const props: SgfNode = new Map();
    skip();
    while (i < text.length && /[A-Za-z]/.test(text[i]!)) {
      const start = i;
      while (i < text.length && /[A-Za-z]/.test(text[i]!)) i += 1;
      // FF[3] allowed lowercase letters inside identifiers; they carry no meaning.
      const ident = text.slice(start, i).replace(/[a-z]/g, '');
      skip();
      if (text[i] !== '[') return `Property ${ident} has no value.`;
      const values: string[] = [];
      while (text[i] === '[') {
        const v = value();
        if (v === null) return 'Unterminated SGF value.';
        values.push(v);
        skip();
      }
      if (!ident) return 'Invalid SGF property name.';
      props.set(ident, [...(props.get(ident) ?? []), ...values]);
    }
    return props;
  };
  const tree = (): SgfNode[] | string => {
    skip();
    if (text[i] !== '(') return 'Expected "(".';
    i += 1;
    const nodes: SgfNode[] = [];
    skip();
    while (text[i] === ';') {
      i += 1;
      const n = node();
      if (typeof n === 'string') return n;
      nodes.push(n);
      skip();
    }
    if (nodes.length === 0) return 'An SGF game tree needs at least one node.';
    let first = true;
    while (text[i] === '(') {
      const child = tree();
      if (typeof child === 'string') return child;
      if (first) nodes.push(...child);
      first = false;
      skip();
    }
    if (text[i] !== ')') return 'Expected ")".';
    i += 1;
    return nodes;
  };
  return tree();
}

const SETUP_PROPERTIES = ['AB', 'AW', 'AE'];

/** One main line (first variation at each branch; later game trees in the
 * collection are ignored). Fails closed on anything this kernel cannot play
 * exactly: non-Go, other sizes, non-Chinese rules, handicap, set-up stones,
 * an illegal or out-of-turn move. Missing SZ is 19 (the SGF default), missing
 * KM is the kernel default 7.5, missing RU is Chinese. RE is returned as
 * declared, unverified: SGF has no dead-stone set, so the state ends in play
 * or scoring, never finished. */
export function parseGoSgf(text: string): ParseGoSgfResult {
  const nodes = sgfMainLine(text);
  if (typeof nodes === 'string') return { ok: false, error: nodes };
  const root = nodes[0]!;
  const one = (ident: string): string | undefined => root.get(ident)?.[0];
  const gm = one('GM');
  if (gm !== undefined && gm.trim() !== '1') return { ok: false, error: 'Not a Go SGF (GM).' };
  const sizeText = (one('SZ') ?? '19').trim();
  const sizeMatch = /^(\d+)(?::(\d+))?$/.exec(sizeText);
  const size = sizeMatch ? Number(sizeMatch[1]) : Number.NaN;
  if (!sizeMatch || (sizeMatch[2] !== undefined && Number(sizeMatch[2]) !== size)) {
    return { ok: false, error: `Unsupported board size ${sizeText}.` };
  }
  if (!isGoBoardSize(size)) return { ok: false, error: `Unsupported board size ${sizeText}.` };
  const komiText = one('KM')?.trim();
  const komi =
    komiText === undefined || komiText === '' ? GO_DEFAULT_KOMI : parseKomi(komiText, size);
  if (komi === null) return { ok: false, error: `Unsupported komi ${komiText}.` };
  const rules = one('RU')?.trim();
  if (rules !== undefined && !/^(chinese|cn)$/i.test(rules)) {
    return { ok: false, error: `Unsupported rules ${rules}; only Chinese rules are supported.` };
  }
  const handicap = one('HA')?.trim();
  if (handicap !== undefined && handicap !== '' && handicap !== '0') {
    return { ok: false, error: 'Handicap games are not supported.' };
  }
  let state = createGoState({ size, komi });
  for (let n = 0; n < nodes.length; n += 1) {
    const props = nodes[n]!;
    if (SETUP_PROPERTIES.some((ident) => props.has(ident))) {
      return { ok: false, error: 'Set-up stones (AB/AW/AE) are not supported.' };
    }
    const black = props.get('B');
    const white = props.get('W');
    if (black && white) return { ok: false, error: `Node ${n} has both B and W.` };
    const values = black ?? white;
    if (!values) continue;
    const color: GoColor = black ? 'black' : 'white';
    const raw = values[0]!.trim();
    let move: GoMove;
    if (raw === '' || raw === 'tt') move = { type: 'pass' };
    else {
      const point = parseGoSgfPoint(raw, size);
      if (point === null) return { ok: false, error: `Invalid SGF point ${raw} at node ${n}.` };
      move = { type: 'place', point };
    }
    if (state.phase === 'scoring') {
      const resumed = resumeGoPlay(state);
      if (resumed.ok) state = resumed.state;
    }
    if (color !== state.turn) {
      return {
        ok: false,
        error: `Move ${state.moves.length + 1} is ${color}, but ${state.turn} is to move.`,
      };
    }
    const played = playGoMove(state, move);
    if (!played.ok) {
      return {
        ok: false,
        error: `Move ${state.moves.length + 1} (${formatGoMove(move, size)}) is illegal: ${played.reason}.`,
      };
    }
    state = played.state;
  }
  const declared = one('RE');
  return declared === undefined
    ? { ok: true, state }
    : { ok: true, state, declaredResult: declared };
}
