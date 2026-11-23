// Pure two-player Chinese checkers kernel (#1232, slice 1). Rules only: no
// GameSpecId, registry, tenant, route or UI reaches it yet.
//
// Geometry. The 121-hole star is two overlapping triangles of side 13 on a
// hex grid, in cube coordinates (q, r, s) with q + r + s = 0:
//   triangle A: q <= 4 and r <= 4 and s <= 4
//   triangle B: q >= -4 and r >= -4 and s >= -4
// They share the 61-hole central hexagon (|q|, |r|, |s| <= 4). Each of the six
// points of the star is a 10-hole corner where exactly one coordinate is
// beyond 4. Rows are constant r and run west to east by increasing q; on
// screen x = q + r / 2, y = r (north up), so the neighbour directions are
// E (+1, 0), W (-1, 0), NE (0, +1), NW (-1, +1), SE (+1, -1), SW (0, -1).
//
// Hole ids are stable: 0..120, row by row from the south tip (r = -8) to the
// north tip (r = 8), west to east inside a row. A hole's name is Hex-style:
// a file letter for q (a = -8 .. q = 8, so a file is a NE-running diagonal)
// and a rank for r (1 = -8 .. 17 = 8). The south tip is m1, the north tip
// e17, the middle hole i9.
//
// Seats. Red starts in the south corner, moves first and races to the north
// corner; Blue is the mirror image. With 15 pieces a home is the corner plus
// the row of five beyond it (rank 5 for Red, rank 13 for Blue), a triangle of
// side 5; the target is the opponent's home. The other four corners are
// neutral.
//
// Moves. A step goes to an adjacent empty hole. A hop jumps one adjacent
// piece of either colour into the empty hole directly beyond; hops chain, may
// turn, and may stop after any hop. A move is a step or a hop chain, never
// both; nothing is captured; there are no long jumps. The moving piece's
// origin is empty while it hops. A move is identified by its origin and
// destination only.
//
// Termination, in the order it is checked after each move:
//   1. A win (CHINESE_CHECKERS_DEFAULT_RULES.winRule). The mover is checked
//      first; under 'filled-target' the opponent can also win on the mover's
//      move, when that move fills the opponent's target.
//   2. Threefold repetition: the same occupancy with the same side to move
//      for the third time, counted from the game's root, is a draw.
//   3. The ply cap: the game is drawn when the ply count reaches maxPlies.
//   4. The side to move has no legal move (rules.noMoveRule).

export type ChineseCheckersSide = 'red' | 'blue';
export type ChineseCheckersCorner =
  | 'south'
  | 'north'
  | 'southeast'
  | 'northwest'
  | 'southwest'
  | 'northeast';
export type ChineseCheckersHole = {
  readonly id: number;
  readonly q: number;
  readonly r: number;
  readonly s: number;
  readonly name: string;
  readonly corner: ChineseCheckersCorner | null;
};

export type ChineseCheckersRules = {
  /** 10: the corner triangle. 15: the corner plus the row of five beyond it. */
  readonly piecesPerSide: 10 | 15;
  /** A hop chain may always pass through a neutral corner; this decides
   * whether a move may end in one. */
  readonly mayEndInNeutralCorner: boolean;
  /** 'filled-target': a side wins when every hole of its target is occupied,
   * by either colour, and at least one of them is its own (anti-blocking).
   * 'all-pieces-home': a side wins only when all its pieces are in its target. */
  readonly winRule: 'filled-target' | 'all-pieces-home';
  /** With no legal move, 'loss' ends the game for that side; 'pass' hands the
   * turn back, and a game where neither side can move is a draw. */
  readonly noMoveRule: 'loss' | 'pass';
  /** The game is drawn when the ply count (passes included) reaches this. */
  readonly maxPlies: number;
};

/** Defaults for the first human playtest, not settled rules. */
export const CHINESE_CHECKERS_DEFAULT_RULES: ChineseCheckersRules = Object.freeze({
  piecesPerSide: 15,
  mayEndInNeutralCorner: false,
  winRule: 'filled-target',
  noMoveRule: 'loss',
  maxPlies: 400,
});

export type ChineseCheckersMove = { readonly from: number; readonly to: number };
export type ChineseCheckersMoveRecord =
  | { readonly side: ChineseCheckersSide; readonly from: number; readonly to: number }
  | { readonly side: ChineseCheckersSide; readonly pass: true };

export type ChineseCheckersStatus =
  | { readonly type: 'playing' }
  | {
      readonly type: 'finished';
      readonly winner: ChineseCheckersSide;
      readonly reason: 'home' | 'no-moves';
    }
  | {
      readonly type: 'finished';
      readonly winner: null;
      readonly reason: 'repetition' | 'ply-cap' | 'no-moves';
    };

export type ChineseCheckersState = {
  readonly rules: ChineseCheckersRules;
  /** Occupancy by hole id. */
  readonly board: readonly (ChineseCheckersSide | null)[];
  /** The side to move, or the side that would have moved in a finished game. */
  readonly turn: ChineseCheckersSide;
  readonly status: ChineseCheckersStatus;
  /** Plies played from the root, passes included. */
  readonly ply: number;
  readonly moves: readonly ChineseCheckersMoveRecord[];
  /** Position string (board and side to move) -> times it has stood, root included. */
  readonly repetitions: Readonly<Record<string, number>>;
};

export type ChineseCheckersRejection =
  | 'game-over'
  | 'unknown-hole'
  | 'same-hole'
  | 'no-piece'
  | 'not-your-piece'
  | 'occupied'
  | 'unreachable'
  | 'neutral-corner';

export type ChineseCheckersApplyResult =
  | { readonly ok: true; readonly state: ChineseCheckersState }
  | { readonly ok: false; readonly reason: ChineseCheckersRejection };

export const CHINESE_CHECKERS_HOLE_COUNT = 121;
const HOLE_COUNT = CHINESE_CHECKERS_HOLE_COUNT;
const FILES = 'abcdefghijklmnopq';
const DIRECTIONS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [-1, 1],
  [1, -1],
  [0, -1],
] as const;

function inStar(q: number, r: number): boolean {
  const s = -q - r;
  return (q <= 4 && r <= 4 && s <= 4) || (q >= -4 && r >= -4 && s >= -4);
}

function cornerAt(q: number, r: number, s: number): ChineseCheckersCorner | null {
  if (r < -4) return 'south';
  if (r > 4) return 'north';
  if (q > 4) return 'southeast';
  if (q < -4) return 'northwest';
  if (s > 4) return 'southwest';
  if (s < -4) return 'northeast';
  return null;
}

const holeList: ChineseCheckersHole[] = [];
const idByKey = new Map<number, number>();
const key = (q: number, r: number) => (q + 8) * 17 + (r + 8);
for (let r = -8; r <= 8; r += 1) {
  for (let q = -8; q <= 8; q += 1) {
    if (!inStar(q, r)) continue;
    const s = -q - r;
    const id = holeList.length;
    idByKey.set(key(q, r), id);
    holeList.push(
      Object.freeze({ id, q, r, s, name: `${FILES[q + 8]}${r + 9}`, corner: cornerAt(q, r, s) }),
    );
  }
}
export const CHINESE_CHECKERS_HOLES: readonly ChineseCheckersHole[] = Object.freeze(holeList);
const idByName = new Map(holeList.map((hole) => [hole.name, hole.id]));

const lookup = (q: number, r: number) =>
  q < -8 || q > 8 || r < -8 || r > 8 ? -1 : (idByKey.get(key(q, r)) ?? -1);
// NEIGHBOR[6 * id + d] is the adjacent hole in direction d; JUMP is the hole
// one further along the same line, the landing of a hop. -1 is off the star.
const NEIGHBOR = new Int16Array(HOLE_COUNT * 6);
const JUMP = new Int16Array(HOLE_COUNT * 6);
for (const hole of holeList) {
  DIRECTIONS.forEach(([dq, dr], d) => {
    NEIGHBOR[6 * hole.id + d] = lookup(hole.q + dq, hole.r + dr);
    JUMP[6 * hole.id + d] = lookup(hole.q + 2 * dq, hole.r + 2 * dr);
  });
}
const NEUTRAL = new Uint8Array(HOLE_COUNT);
for (const hole of holeList) {
  if (hole.corner !== null && hole.corner !== 'south' && hole.corner !== 'north') {
    NEUTRAL[hole.id] = 1;
  }
}

function homeIds(side: ChineseCheckersSide, pieces: 10 | 15): number[] {
  return holeList
    .filter((h) =>
      side === 'red'
        ? pieces === 10
          ? h.r <= -5
          : h.r <= -4 && h.q <= 4 && h.s <= 4
        : pieces === 10
          ? h.r >= 5
          : h.r >= 4 && h.q >= -4 && h.s >= -4,
    )
    .map((h) => h.id);
}
const HOMES = {
  red: { 10: homeIds('red', 10), 15: homeIds('red', 15) },
  blue: { 10: homeIds('blue', 10), 15: homeIds('blue', 15) },
} as const;
const masks = (ids: readonly number[]) => {
  const mask = new Uint8Array(HOLE_COUNT);
  for (const id of ids) mask[id] = 1;
  return mask;
};
const TARGET_MASKS = {
  red: { 10: masks(HOMES.blue[10]), 15: masks(HOMES.blue[15]) },
  blue: { 10: masks(HOMES.red[10]), 15: masks(HOMES.red[15]) },
} as const;
// Cube distance from each hole to the apex of a side's target corner.
const apexDistance = (apex: ChineseCheckersHole) =>
  Int8Array.from(holeList, (h) =>
    Math.max(Math.abs(h.q - apex.q), Math.abs(h.r - apex.r), Math.abs(h.s - apex.s)),
  );
const TARGET_DISTANCE = {
  red: apexDistance(holeList[HOLE_COUNT - 1]!),
  blue: apexDistance(holeList[0]!),
} as const;

export function chineseCheckersOpponent(side: ChineseCheckersSide): ChineseCheckersSide {
  return side === 'red' ? 'blue' : 'red';
}

/** Adjacent holes, in direction order E, W, NE, NW, SE, SW, off-star omitted. */
export function chineseCheckersNeighbors(id: number): number[] {
  const out: number[] = [];
  for (let d = 0; d < 6; d += 1) {
    const n = NEIGHBOR[6 * id + d]!;
    if (n >= 0) out.push(n);
  }
  return out;
}

export function chineseCheckersCornerHoles(corner: ChineseCheckersCorner): number[] {
  return holeList.filter((h) => h.corner === corner).map((h) => h.id);
}

/** A side's starting holes. */
export function chineseCheckersHomeHoles(side: ChineseCheckersSide, pieces: 10 | 15): number[] {
  return [...HOMES[side][pieces]];
}

/** The holes a side races to: the opponent's home. */
export function chineseCheckersTargetHoles(side: ChineseCheckersSide, pieces: 10 | 15): number[] {
  return [...HOMES[chineseCheckersOpponent(side)][pieces]];
}

export function chineseCheckersHoleName(id: number): string {
  const hole = holeList[id];
  if (!hole || !Number.isInteger(id)) throw new Error('Invalid Chinese checkers hole');
  return hole.name;
}

export function parseChineseCheckersHole(name: string): number | null {
  return idByName.get(name) ?? null;
}

/** Notation: origin and destination names joined by '-', for steps and hop
 * chains alike ("m4-m5", "m4-k8"). The path is not part of a move. */
export function formatChineseCheckersMove(move: ChineseCheckersMove): string {
  return `${chineseCheckersHoleName(move.from)}-${chineseCheckersHoleName(move.to)}`;
}

export function parseChineseCheckersMove(notation: string): ChineseCheckersMove | null {
  const parts = notation.split('-');
  if (parts.length !== 2) return null;
  const from = parseChineseCheckersHole(parts[0]!);
  const to = parseChineseCheckersHole(parts[1]!);
  return from === null || to === null ? null : { from, to };
}

export function validateChineseCheckersRules(rules: ChineseCheckersRules): string | null {
  if (rules.piecesPerSide !== 10 && rules.piecesPerSide !== 15)
    return 'piecesPerSide must be 10 or 15.';
  if (typeof rules.mayEndInNeutralCorner !== 'boolean')
    return 'mayEndInNeutralCorner must be a boolean.';
  if (rules.winRule !== 'filled-target' && rules.winRule !== 'all-pieces-home')
    return 'winRule must be filled-target or all-pieces-home.';
  if (rules.noMoveRule !== 'loss' && rules.noMoveRule !== 'pass')
    return 'noMoveRule must be loss or pass.';
  if (!Number.isInteger(rules.maxPlies) || rules.maxPlies < 1)
    return 'maxPlies must be a positive integer.';
  return null;
}

function resolveRules(rules: Partial<ChineseCheckersRules>): ChineseCheckersRules {
  const resolved = Object.freeze({ ...CHINESE_CHECKERS_DEFAULT_RULES, ...rules });
  const error = validateChineseCheckersRules(resolved);
  if (error) throw new Error(`Invalid Chinese checkers rules: ${error}`);
  return resolved;
}

/** Position string: ranks 17 down to 1 separated by '/', each rank west to
 * east with R (red), B (blue) and decimal runs of empty holes, then a space
 * and the side to move, r or b. The 10-piece start is
 * "B/BB/BBB/BBBB/13/12/11/10/9/10/11/12/13/RRRR/RRR/RR/R r". Rules, ply and
 * history are not part of it. */
export function chineseCheckersPosition(
  state: Pick<ChineseCheckersState, 'board' | 'turn'>,
): string {
  return positionKey(state.board, state.turn);
}

// Row r holds the contiguous id range ROW_START[r + 8] .. ROW_START[r + 9] - 1.
const ROW_START: number[] = [];
for (let r = -8, id = 0; r <= 9; r += 1) {
  ROW_START.push(id);
  while (id < HOLE_COUNT && holeList[id]!.r === r) id += 1;
}

function positionKey(
  board: readonly (ChineseCheckersSide | null)[],
  turn: ChineseCheckersSide,
): string {
  const ranks: string[] = [];
  for (let row = 16; row >= 0; row -= 1) {
    let rank = '';
    let empty = 0;
    for (let id = ROW_START[row]!; id < ROW_START[row + 1]!; id += 1) {
      const piece = board[id];
      if (piece === null) {
        empty += 1;
        continue;
      }
      if (empty) rank += String(empty);
      empty = 0;
      rank += piece === 'red' ? 'R' : 'B';
    }
    if (empty) rank += String(empty);
    ranks.push(rank);
  }
  return `${ranks.join('/')} ${turn === 'red' ? 'r' : 'b'}`;
}

function rootState(
  board: (ChineseCheckersSide | null)[],
  turn: ChineseCheckersSide,
  rules: ChineseCheckersRules,
): ChineseCheckersState {
  return {
    rules,
    board,
    turn,
    status: { type: 'playing' },
    ply: 0,
    moves: [],
    repetitions: { [positionKey(board, turn)]: 1 },
  };
}

export function createChineseCheckersGame(
  rules: Partial<ChineseCheckersRules> = {},
): ChineseCheckersState {
  const resolved = resolveRules(rules);
  const board: (ChineseCheckersSide | null)[] = Array(HOLE_COUNT).fill(null);
  for (const id of HOMES.red[resolved.piecesPerSide]) board[id] = 'red';
  for (const id of HOMES.blue[resolved.piecesPerSide]) board[id] = 'blue';
  return rootState(board, 'red', resolved);
}

export type ParseChineseCheckersPositionResult =
  | { readonly ok: true; readonly state: ChineseCheckersState }
  | { readonly ok: false; readonly error: string };

/** A study or test root with a fresh history (ply 0). Each side may have from
 * 1 to piecesPerSide pieces, so endgame drills fit; a position that is
 * already won or leaves the side to move without a legal move is refused, as
 * is a piece standing in a neutral corner when moves may not end there. */
export function parseChineseCheckersPosition(
  text: string,
  rules: Partial<ChineseCheckersRules> = {},
): ParseChineseCheckersPositionResult {
  let resolved: ChineseCheckersRules;
  try {
    resolved = resolveRules(rules);
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
  const fields = text.trim().split(/\s+/);
  if (fields.length !== 2) return { ok: false, error: 'Expected a board and side to move.' };
  const turn = fields[1] === 'r' ? 'red' : fields[1] === 'b' ? 'blue' : null;
  if (!turn) return { ok: false, error: 'Expected side to move r or b.' };
  const ranks = fields[0]!.split('/');
  if (ranks.length !== 17) return { ok: false, error: 'Expected 17 ranks.' };
  const board: (ChineseCheckersSide | null)[] = Array(HOLE_COUNT).fill(null);
  for (let i = 0; i < 17; i += 1) {
    const row = 16 - i;
    const width = ROW_START[row + 1]! - ROW_START[row]!;
    let file = 0;
    for (const token of ranks[i]!.match(/\d+|./g) ?? []) {
      if (/^[1-9]\d*$/.test(token)) {
        file += Number(token);
      } else if (token === 'R' || token === 'B') {
        if (file < width) board[ROW_START[row]! + file] = token === 'R' ? 'red' : 'blue';
        file += 1;
      } else {
        return { ok: false, error: `Invalid token "${token}" in rank ${row + 1}.` };
      }
      if (file > width)
        return { ok: false, error: `Rank ${row + 1} has more than ${width} holes.` };
    }
    if (file !== width) return { ok: false, error: `Rank ${row + 1} needs ${width} holes.` };
  }
  for (const side of ['red', 'blue'] as const) {
    const count = board.filter((piece) => piece === side).length;
    if (count < 1 || count > resolved.piecesPerSide) {
      return { ok: false, error: `${side} needs 1 to ${resolved.piecesPerSide} pieces.` };
    }
  }
  if (!resolved.mayEndInNeutralCorner && board.some((piece, id) => piece && NEUTRAL[id])) {
    return { ok: false, error: 'A piece stands in a neutral corner.' };
  }
  if (hasWon(board, 'red', resolved) || hasWon(board, 'blue', resolved)) {
    return { ok: false, error: 'The position is already won.' };
  }
  if (!hasLegalMove(board, turn, resolved)) {
    return { ok: false, error: 'The side to move has no legal move.' };
  }
  return { ok: true, state: rootState(board, turn, resolved) };
}

// Scratch for move generation. Stamps avoid clearing per call.
const occ = new Uint8Array(HOLE_COUNT);
const hopSeen = new Uint32Array(HOLE_COUNT);
const destSeen = new Uint32Array(HOLE_COUNT);
const parent = new Int16Array(HOLE_COUNT);
const queue = new Int16Array(HOLE_COUNT);
let stamp = 0;

function nextStamp(): number {
  stamp += 1;
  if (stamp === 0xffffffff) {
    hopSeen.fill(0);
    destSeen.fill(0);
    stamp = 1;
  }
  return stamp;
}

function loadOccupancy(board: readonly (ChineseCheckersSide | null)[]): void {
  for (let id = 0; id < HOLE_COUNT; id += 1) occ[id] = board[id] === null ? 0 : 1;
}

/** Destinations of the piece on `origin` (occ loaded). With `withParents`,
 * `parent` holds the hop tree for path recovery. */
function collectDestinations(
  origin: number,
  allowNeutral: boolean,
  out: number[],
  withParents = false,
): void {
  const mark = nextStamp();
  occ[origin] = 0;
  destSeen[origin] = mark;
  hopSeen[origin] = mark;
  const base = 6 * origin;
  for (let d = 0; d < 6; d += 1) {
    const n = NEIGHBOR[base + d]!;
    if (n < 0 || occ[n] !== 0) continue;
    destSeen[n] = mark;
    if (allowNeutral || NEUTRAL[n] === 0) out.push(n);
  }
  let head = 0;
  let tail = 0;
  queue[tail++] = origin;
  while (head < tail) {
    const from = queue[head++]!;
    const fromBase = 6 * from;
    for (let d = 0; d < 6; d += 1) {
      const over = NEIGHBOR[fromBase + d]!;
      if (over < 0 || occ[over] === 0) continue;
      const land = JUMP[fromBase + d]!;
      if (land < 0 || occ[land] !== 0 || hopSeen[land] === mark) continue;
      hopSeen[land] = mark;
      if (withParents) parent[land] = from;
      queue[tail++] = land;
      if (destSeen[land] !== mark) {
        destSeen[land] = mark;
        if (allowNeutral || NEUTRAL[land] === 0) out.push(land);
      }
    }
  }
  occ[origin] = 1;
}

function hasLegalMove(
  board: readonly (ChineseCheckersSide | null)[],
  side: ChineseCheckersSide,
  rules: ChineseCheckersRules,
): boolean {
  loadOccupancy(board);
  const out: number[] = [];
  for (let id = 0; id < HOLE_COUNT; id += 1) {
    if (board[id] !== side) continue;
    collectDestinations(id, rules.mayEndInNeutralCorner, out);
    if (out.length > 0) return true;
  }
  return false;
}

/** Every legal move for the side to move, grouped by origin in id order,
 * destinations in discovery order (steps first). Finished games have none. */
export function getChineseCheckersLegalMoves(state: ChineseCheckersState): ChineseCheckersMove[] {
  if (state.status.type !== 'playing') return [];
  loadOccupancy(state.board);
  const moves: ChineseCheckersMove[] = [];
  const out: number[] = [];
  for (let from = 0; from < HOLE_COUNT; from += 1) {
    if (state.board[from] !== state.turn) continue;
    out.length = 0;
    collectDestinations(from, state.rules.mayEndInNeutralCorner, out);
    for (const to of out) moves.push({ from, to });
  }
  return moves;
}

/** Legal destinations of one piece of the side to move (empty when none). */
export function getChineseCheckersDestinations(
  state: ChineseCheckersState,
  from: number,
): number[] {
  if (state.status.type !== 'playing' || state.board[from] !== state.turn) return [];
  loadOccupancy(state.board);
  const out: number[] = [];
  collectDestinations(from, state.rules.mayEndInNeutralCorner, out);
  return out;
}

/** A shortest path for a legal move, origin and destination included: two
 * holes for a step, one more per hop. Null when the move is not legal. */
export function chineseCheckersMovePath(
  state: ChineseCheckersState,
  move: ChineseCheckersMove,
): number[] | null {
  if (!getChineseCheckersDestinations(state, move.from).includes(move.to)) return null;
  for (let d = 0; d < 6; d += 1) {
    if (NEIGHBOR[6 * move.from + d] === move.to) return [move.from, move.to];
  }
  loadOccupancy(state.board);
  collectDestinations(move.from, true, [], true);
  const path = [move.to];
  for (let at = move.to; at !== move.from; ) {
    at = parent[at]!;
    path.push(at);
  }
  return path.reverse();
}

function hasWon(
  board: readonly (ChineseCheckersSide | null)[],
  side: ChineseCheckersSide,
  rules: ChineseCheckersRules,
): boolean {
  const target = TARGET_MASKS[side][rules.piecesPerSide];
  if (rules.winRule === 'all-pieces-home') {
    for (let id = 0; id < HOLE_COUNT; id += 1) {
      if (board[id] === side && target[id] === 0) return false;
    }
    return true;
  }
  let own = 0;
  for (const id of HOMES[chineseCheckersOpponent(side)][rules.piecesPerSide]) {
    const piece = board[id];
    if (piece === null) return false;
    if (piece === side) own += 1;
  }
  return own > 0;
}

function isValidHole(id: number): boolean {
  return Number.isInteger(id) && id >= 0 && id < HOLE_COUNT;
}

/** Why a move is illegal, or null when it is legal. */
export function chineseCheckersMoveRejection(
  state: ChineseCheckersState,
  move: ChineseCheckersMove,
): ChineseCheckersRejection | null {
  if (state.status.type !== 'playing') return 'game-over';
  if (!isValidHole(move.from) || !isValidHole(move.to)) return 'unknown-hole';
  if (move.from === move.to) return 'same-hole';
  const piece = state.board[move.from];
  if (piece === null) return 'no-piece';
  if (piece !== state.turn) return 'not-your-piece';
  if (state.board[move.to] !== null) return 'occupied';
  loadOccupancy(state.board);
  const out: number[] = [];
  collectDestinations(move.from, true, out);
  if (!out.includes(move.to)) return 'unreachable';
  if (!state.rules.mayEndInNeutralCorner && NEUTRAL[move.to] === 1) return 'neutral-corner';
  return null;
}

function withPly(
  state: ChineseCheckersState,
  board: (ChineseCheckersSide | null)[],
  record: ChineseCheckersMoveRecord,
  turn: ChineseCheckersSide,
): ChineseCheckersState {
  const position = positionKey(board, turn);
  return {
    rules: state.rules,
    board,
    turn,
    status: { type: 'playing' },
    ply: state.ply + 1,
    moves: [...state.moves, record],
    repetitions: { ...state.repetitions, [position]: (state.repetitions[position] ?? 0) + 1 },
  };
}

function finish(state: ChineseCheckersState, status: ChineseCheckersStatus): ChineseCheckersState {
  return { ...state, status };
}

/** Draws by repetition or ply cap, else null. */
function drawStatus(state: ChineseCheckersState): ChineseCheckersStatus | null {
  if (state.repetitions[positionKey(state.board, state.turn)]! >= 3)
    return { type: 'finished', winner: null, reason: 'repetition' };
  if (state.ply >= state.rules.maxPlies)
    return { type: 'finished', winner: null, reason: 'ply-cap' };
  return null;
}

/** Immutable move application; an illegal move returns its typed reason. */
export function applyChineseCheckersMove(
  state: ChineseCheckersState,
  move: ChineseCheckersMove,
): ChineseCheckersApplyResult {
  const reason = chineseCheckersMoveRejection(state, move);
  if (reason) return { ok: false, reason };
  const mover = state.turn;
  const opponent = chineseCheckersOpponent(mover);
  const board = [...state.board];
  board[move.to] = mover;
  board[move.from] = null;
  let next = withPly(state, board, { side: mover, from: move.from, to: move.to }, opponent);
  const { rules } = state;
  if (hasWon(board, mover, rules))
    return { ok: true, state: finish(next, { type: 'finished', winner: mover, reason: 'home' }) };
  if (rules.winRule === 'filled-target' && hasWon(board, opponent, rules))
    return {
      ok: true,
      state: finish(next, { type: 'finished', winner: opponent, reason: 'home' }),
    };
  const draw = drawStatus(next);
  if (draw) return { ok: true, state: finish(next, draw) };
  if (hasLegalMove(board, opponent, rules)) return { ok: true, state: next };
  if (rules.noMoveRule === 'loss') {
    return {
      ok: true,
      state: finish(next, { type: 'finished', winner: mover, reason: 'no-moves' }),
    };
  }
  next = withPly(next, board, { side: opponent, pass: true }, mover);
  const drawAfterPass = drawStatus(next);
  if (drawAfterPass) return { ok: true, state: finish(next, drawAfterPass) };
  // Unreachable from a legal game: neither side can move. Kept so a pass
  // can never leave a playing game with no legal move.
  if (!hasLegalMove(board, mover, rules)) {
    return {
      ok: true,
      state: finish(next, { type: 'finished', winner: null, reason: 'no-moves' }),
    };
  }
  return { ok: true, state: next };
}

/** Sum over a side's pieces of the hex distance to its target corner's apex.
 * Lower is better; a filled target scores 20 with 10 pieces and 40 with 15. */
export function chineseCheckersDistanceToTarget(
  state: Pick<ChineseCheckersState, 'board'>,
  side: ChineseCheckersSide,
): number {
  const distance = TARGET_DISTANCE[side];
  let total = 0;
  for (let id = 0; id < HOLE_COUNT; id += 1) {
    if (state.board[id] === side) total += distance[id]!;
  }
  return total;
}

/** How many of a side's pieces stand in its target. */
export function chineseCheckersPiecesHome(
  state: Pick<ChineseCheckersState, 'board' | 'rules'>,
  side: ChineseCheckersSide,
): number {
  const target = TARGET_MASKS[side][state.rules.piecesPerSide];
  let count = 0;
  for (let id = 0; id < HOLE_COUNT; id += 1) {
    if (state.board[id] === side && target[id] === 1) count += 1;
  }
  return count;
}
