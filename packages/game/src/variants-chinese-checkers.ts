// Pure two-player Chinese checkers kernel (#1232). Rules only.
//
// The game is one canonical board (decided 2026-12-02): a diamond of side 7,
// 49 holes in 13 rows of 1..7..1, with 10 pieces a side. It is the part of
// the classic six-pointed star that two players use: the two opposite points
// and the middle between them. The board shape, the diamond side and the
// piece count stay kernel parameters (ChineseCheckersRules); nothing outside
// the kernel's tests asks for another value, and the bot and the renderer
// play only the default board.
//
// Geometry. Holes sit on a hex grid in cube coordinates (q, r, s) with
// q + r + s = 0. Rows are constant r and run west to east by increasing q; on
// screen x = q + r / 2, y = r (north up), so the neighbour directions are
// E (+1, 0), W (-1, 0), NE (0, +1), NW (-1, +1), SE (+1, -1), SW (0, -1).
//
// 'diamond' of side n: q and s each in [-floor(n/2), n - 1 - floor(n/2)], so
// side 7 is |q| <= 3 and |s| <= 3. Homes are the bottom and top rows of the
// piece triangle (4 rows for 10 pieces, 5 for 15); nothing is neutral. Hole
// names count files (letters, a NE-running diagonal) and ranks from the
// diamond's own west and south edges: on side 7 the south tip is g1, the
// north tip a13, the middle hole d7.
//
// 'star', the 121-hole board, is two overlapping triangles of side 13:
//   triangle A: q <= 4 and r <= 4 and s <= 4
//   triangle B: q >= -4 and r >= -4 and s >= -4
// They share the 61-hole central hexagon. Each of the six points is a 10-hole
// corner where exactly one coordinate is beyond 4; with 15 pieces a home is
// the corner plus the row of five beyond it. The other four corners are
// neutral. Names run a = -8 .. q = 8 and 1 = -8 .. 17 = 8: the south tip is
// m1, the north tip e17, the middle hole i9.
//
// Hole ids are stable per board: row by row from the south tip to the north
// tip, west to east inside a row.
//
// Seats. Red starts in the south home, moves first and races to the north
// home; Blue is the mirror image. A side's target is the opponent's home.
//
// Moves. A step goes to an adjacent empty hole. A hop jumps one adjacent
// piece of either colour into the empty hole directly beyond; hops chain, may
// turn, and may stop after any hop. A move is a step or a hop chain, never
// both; nothing is captured; there are no long jumps. The moving piece's
// origin is empty while it hops. A move is identified by its origin and
// destination only.
//
// Termination, in the order it is checked after each move:
//   1. A win (rules.winRule). The default, 'all-pieces-home' (decided
//      2026-12-04), wins only with all of a side's own pieces in its target;
//      'filled-target', kept as a kernel parameter, let a game end on move 3.
//      The mover is checked first; under 'filled-target' the opponent can also
//      win on the mover's move, when that move fills the opponent's target.
//   2. The starting-corner deadline (rules.homeDeadlineMove): a side that
//      ends its own move N with any of its pieces still in its starting
//      corner loses. A win on that move, by either side, comes first. From
//      its move N + 1 a side may not end a move in its starting corner; a hop
//      chain may still pass through it.
//   3. Threefold repetition: the same occupancy with the same side to move
//      for the third time, counted from the game's root, is a draw.
//   4. The ply cap: the game is drawn when the ply count reaches maxPlies.
//   5. The side to move has no legal move (rules.noMoveRule).
//
// A side's own move number is floor(ply / 2) + 1 at the ply it moves from,
// passes included, counted from the root (ply 0 for a parsed position).

export type ChineseCheckersBoardShape = 'star' | 'diamond';
/** The canonical board. */
export const CHINESE_CHECKERS_BOARD_SHAPE_DEFAULT: ChineseCheckersBoardShape = 'diamond';
/** Diamond side: 7 gives 13 rows (5 between the 10-piece homes). */
export const CHINESE_CHECKERS_DIAMOND_SIDE_DEFAULT = 7;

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
  /** 10: the 4-row tip triangle. 15: the 5-row triangle (on the star, the
   * corner plus the row of five beyond it). */
  readonly piecesPerSide: 10 | 15;
  /** A hop chain may always pass through a neutral corner; this decides
   * whether a move may end in one. Only the star has neutral corners. */
  readonly mayEndInNeutralCorner: boolean;
  /** 'all-pieces-home' (the default since 2026-12-04): a side wins only when
   * all its pieces are in its target. The starting-corner deadline is what
   * stops a side blocking it: from its deadline move on, no piece of the other
   * side may stand in that target. 'filled-target' (the default until then):
   * a side wins when every hole of its target is occupied, by either colour,
   * and at least one of them is its own; it let a game end on move 3. */
  readonly winRule: 'filled-target' | 'all-pieces-home';
  /** With no legal move, 'loss' ends the game for that side; 'pass' hands the
   * turn back, and a game where neither side can move is a draw. */
  readonly noMoveRule: 'loss' | 'pass';
  /** The game is drawn when the ply count (passes included) reaches this. */
  readonly maxPlies: number;
  /** Board shape. */
  readonly board: ChineseCheckersBoardShape;
  /** Diamond side in holes, 5 to 9; read only when board is 'diamond'. */
  readonly diamondSide: number;
  /** A side that ends its own move with this number while any of its pieces
   * is in its starting corner loses, and from its next move a move may not end
   * in that corner (a hop may pass through it). Null: no deadline. */
  readonly homeDeadlineMove: number | null;
};

/** The board a rules object names. */
export type ChineseCheckersBoardSpec = Pick<ChineseCheckersRules, 'board' | 'diamondSide'>;

/** The own move by which every piece must have left its starting corner. */
export const CHINESE_CHECKERS_HOME_DEADLINE_MOVE_DEFAULT = 50;

/** The canonical rules. */
export const CHINESE_CHECKERS_DEFAULT_RULES: ChineseCheckersRules = Object.freeze({
  board: CHINESE_CHECKERS_BOARD_SHAPE_DEFAULT,
  diamondSide: CHINESE_CHECKERS_DIAMOND_SIDE_DEFAULT,
  piecesPerSide: 10,
  mayEndInNeutralCorner: false,
  winRule: 'all-pieces-home',
  noMoveRule: 'loss',
  maxPlies: 400,
  homeDeadlineMove: CHINESE_CHECKERS_HOME_DEADLINE_MOVE_DEFAULT,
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
      readonly reason: 'home' | 'no-moves' | 'home-deadline';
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
  | 'neutral-corner'
  | 'home-closed';

export type ChineseCheckersApplyResult =
  | { readonly ok: true; readonly state: ChineseCheckersState }
  | { readonly ok: false; readonly reason: ChineseCheckersRejection };

const FILES = 'abcdefghijklmnopq';
const DIRECTIONS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [-1, 1],
  [1, -1],
  [0, -1],
] as const;
/** The largest board (the star); scratch arrays are sized to it. */
const MAX_HOLES = 121;

/** The rows of the piece triangle: 4 for 10 pieces, 5 for 15. */
const triangleRows = (pieces: 10 | 15) => (pieces === 10 ? 4 : 5);

type Geometry = {
  readonly holes: readonly ChineseCheckersHole[];
  readonly holeCount: number;
  readonly rowCount: number;
  /** Row i (0 = south tip) holds ids rowStart[i] .. rowStart[i + 1] - 1. */
  readonly rowStart: readonly number[];
  readonly idByName: ReadonlyMap<string, number>;
  /** NEIGHBOR[6 * id + d] is the adjacent hole in direction d; JUMP is the
   * hole one further along the same line, the landing of a hop. -1 is off
   * the board. */
  readonly neighbor: Int16Array;
  readonly jump: Int16Array;
  readonly neutral: Uint8Array;
  readonly homes: Record<ChineseCheckersSide, Record<10 | 15, readonly number[]>>;
  readonly targetMasks: Record<ChineseCheckersSide, Record<10 | 15, Uint8Array>>;
  /** Cube distance from each hole to the apex of a side's target. */
  readonly targetDistance: Record<ChineseCheckersSide, Int8Array>;
};

function validDiamondSide(side: number): boolean {
  return Number.isInteger(side) && side >= 5 && side <= 9;
}

function buildGeometry(spec: ChineseCheckersBoardSpec): Geometry {
  const diamond = spec.board === 'diamond';
  const lo = diamond ? -Math.floor(spec.diamondSide / 2) : -8;
  const hi = diamond ? lo + spec.diamondSide - 1 : 8;
  const rMin = diamond ? -2 * hi : -8;
  const rMax = diamond ? -2 * lo : 8;
  const inBoard = (q: number, r: number): boolean => {
    const s = -q - r;
    if (diamond) return q >= lo && q <= hi && s >= lo && s <= hi;
    return (q <= 4 && r <= 4 && s <= 4) || (q >= -4 && r >= -4 && s >= -4);
  };
  const cornerAt = (q: number, r: number, s: number): ChineseCheckersCorner | null => {
    if (diamond) {
      // The two 10-hole tips; a diamond has no side points.
      if (r <= rMin + 3) return 'south';
      if (r >= rMax - 3) return 'north';
      return null;
    }
    if (r < -4) return 'south';
    if (r > 4) return 'north';
    if (q > 4) return 'southeast';
    if (q < -4) return 'northwest';
    if (s > 4) return 'southwest';
    if (s < -4) return 'northeast';
    return null;
  };
  const holes: ChineseCheckersHole[] = [];
  const idByKey = new Map<number, number>();
  const key = (q: number, r: number) => (q + 8) * 17 + (r + 8);
  for (let r = rMin; r <= rMax; r += 1) {
    for (let q = -8; q <= 8; q += 1) {
      if (!inBoard(q, r)) continue;
      const s = -q - r;
      const id = holes.length;
      idByKey.set(key(q, r), id);
      holes.push(
        Object.freeze({
          id,
          q,
          r,
          s,
          name: `${FILES[q - lo]}${r - rMin + 1}`,
          corner: cornerAt(q, r, s),
        }),
      );
    }
  }
  const holeCount = holes.length;
  const lookup = (q: number, r: number) =>
    q < -8 || q > 8 || r < -8 || r > 8 ? -1 : (idByKey.get(key(q, r)) ?? -1);
  const neighbor = new Int16Array(holeCount * 6);
  const jump = new Int16Array(holeCount * 6);
  for (const hole of holes) {
    DIRECTIONS.forEach(([dq, dr], d) => {
      neighbor[6 * hole.id + d] = lookup(hole.q + dq, hole.r + dr);
      jump[6 * hole.id + d] = lookup(hole.q + 2 * dq, hole.r + 2 * dr);
    });
  }
  const neutral = new Uint8Array(holeCount);
  for (const hole of holes) {
    if (hole.corner !== null && hole.corner !== 'south' && hole.corner !== 'north') {
      neutral[hole.id] = 1;
    }
  }
  const homeIds = (side: ChineseCheckersSide, pieces: 10 | 15): number[] => {
    if (diamond) {
      const rows = triangleRows(pieces);
      return holes
        .filter((h) => (side === 'red' ? h.r <= rMin + rows - 1 : h.r >= rMax - rows + 1))
        .map((h) => h.id);
    }
    return holes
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
  };
  const homes = {
    red: { 10: homeIds('red', 10), 15: homeIds('red', 15) },
    blue: { 10: homeIds('blue', 10), 15: homeIds('blue', 15) },
  };
  const mask = (ids: readonly number[]) => {
    const out = new Uint8Array(holeCount);
    for (const id of ids) out[id] = 1;
    return out;
  };
  const apexDistance = (apex: ChineseCheckersHole) =>
    Int8Array.from(holes, (h) =>
      Math.max(Math.abs(h.q - apex.q), Math.abs(h.r - apex.r), Math.abs(h.s - apex.s)),
    );
  const rowStart: number[] = [];
  for (let r = rMin, id = 0; r <= rMax + 1; r += 1) {
    rowStart.push(id);
    while (id < holeCount && holes[id]!.r === r) id += 1;
  }
  return {
    holes: Object.freeze(holes),
    holeCount,
    rowCount: rMax - rMin + 1,
    rowStart,
    idByName: new Map(holes.map((hole) => [hole.name, hole.id])),
    neighbor,
    jump,
    neutral,
    homes,
    targetMasks: {
      red: { 10: mask(homes.blue[10]), 15: mask(homes.blue[15]) },
      blue: { 10: mask(homes.red[10]), 15: mask(homes.red[15]) },
    },
    targetDistance: {
      red: apexDistance(holes[holeCount - 1]!),
      blue: apexDistance(holes[0]!),
    },
  };
}

const geometryCache = new Map<string, Geometry>();

/** The geometry of a board spec; throws on an unknown shape or side. */
function geometryOf(spec: ChineseCheckersBoardSpec = CHINESE_CHECKERS_DEFAULT_RULES): Geometry {
  // A callback index, as in ids.map(chineseCheckersHoleName), is not a spec.
  if (spec === null || typeof spec !== 'object') spec = CHINESE_CHECKERS_DEFAULT_RULES;
  const id = spec.board === 'diamond' ? `diamond-${spec.diamondSide}` : spec.board;
  let geometry = geometryCache.get(id);
  if (!geometry) {
    if (spec.board !== 'star' && spec.board !== 'diamond')
      throw new Error('Invalid Chinese checkers board.');
    if (spec.board === 'diamond' && !validDiamondSide(spec.diamondSide))
      throw new Error('Invalid Chinese checkers diamond side.');
    geometry = buildGeometry(spec);
    geometryCache.set(id, geometry);
  }
  return geometry;
}

const DEFAULT_GEOMETRY = geometryOf();

/** True when a rules object names the canonical board (shape and side). */
export function isChineseCheckersDefaultBoard(spec: ChineseCheckersBoardSpec): boolean {
  return (
    spec.board === CHINESE_CHECKERS_BOARD_SHAPE_DEFAULT &&
    (spec.board !== 'diamond' || spec.diamondSide === CHINESE_CHECKERS_DIAMOND_SIDE_DEFAULT)
  );
}

/** Hole count of the canonical board: 49. */
export const CHINESE_CHECKERS_HOLE_COUNT = DEFAULT_GEOMETRY.holeCount;
/** Holes of the canonical board. */
export const CHINESE_CHECKERS_HOLES: readonly ChineseCheckersHole[] = DEFAULT_GEOMETRY.holes;
/** Rows of the canonical board: 13. */
export const CHINESE_CHECKERS_ROW_COUNT = DEFAULT_GEOMETRY.rowCount;

/** Holes of any board the kernel plays. */
export function chineseCheckersBoardHoles(
  spec: ChineseCheckersBoardSpec,
): readonly ChineseCheckersHole[] {
  return geometryOf(spec).holes;
}

export function chineseCheckersOpponent(side: ChineseCheckersSide): ChineseCheckersSide {
  return side === 'red' ? 'blue' : 'red';
}

/** Adjacent holes, in direction order E, W, NE, NW, SE, SW, off-board omitted. */
export function chineseCheckersNeighbors(
  id: number,
  spec: ChineseCheckersBoardSpec = CHINESE_CHECKERS_DEFAULT_RULES,
): number[] {
  const { neighbor } = geometryOf(spec);
  const out: number[] = [];
  for (let d = 0; d < 6; d += 1) {
    const n = neighbor[6 * id + d]!;
    if (n >= 0) out.push(n);
  }
  return out;
}

export function chineseCheckersCornerHoles(
  corner: ChineseCheckersCorner,
  spec: ChineseCheckersBoardSpec = CHINESE_CHECKERS_DEFAULT_RULES,
): number[] {
  return geometryOf(spec)
    .holes.filter((h) => h.corner === corner)
    .map((h) => h.id);
}

/** A side's starting holes. */
export function chineseCheckersHomeHoles(
  side: ChineseCheckersSide,
  pieces: 10 | 15,
  spec: ChineseCheckersBoardSpec = CHINESE_CHECKERS_DEFAULT_RULES,
): number[] {
  return [...geometryOf(spec).homes[side][pieces]];
}

/** The holes a side races to: the opponent's home. */
export function chineseCheckersTargetHoles(
  side: ChineseCheckersSide,
  pieces: 10 | 15,
  spec: ChineseCheckersBoardSpec = CHINESE_CHECKERS_DEFAULT_RULES,
): number[] {
  return [...geometryOf(spec).homes[chineseCheckersOpponent(side)][pieces]];
}

export function chineseCheckersHoleName(
  id: number,
  spec: ChineseCheckersBoardSpec = CHINESE_CHECKERS_DEFAULT_RULES,
): string {
  const hole = geometryOf(spec).holes[id];
  if (!hole || !Number.isInteger(id)) throw new Error('Invalid Chinese checkers hole');
  return hole.name;
}

export function parseChineseCheckersHole(
  name: string,
  spec: ChineseCheckersBoardSpec = CHINESE_CHECKERS_DEFAULT_RULES,
): number | null {
  return geometryOf(spec).idByName.get(name) ?? null;
}

/** Notation: origin and destination names joined by '-', for steps and hop
 * chains alike ("g4-g5", "g4-e8"). The path is not part of a move. */
export function formatChineseCheckersMove(
  move: ChineseCheckersMove,
  spec: ChineseCheckersBoardSpec = CHINESE_CHECKERS_DEFAULT_RULES,
): string {
  return `${chineseCheckersHoleName(move.from, spec)}-${chineseCheckersHoleName(move.to, spec)}`;
}

export function parseChineseCheckersMove(
  notation: string,
  spec: ChineseCheckersBoardSpec = CHINESE_CHECKERS_DEFAULT_RULES,
): ChineseCheckersMove | null {
  const parts = notation.split('-');
  if (parts.length !== 2) return null;
  const from = parseChineseCheckersHole(parts[0]!, spec);
  const to = parseChineseCheckersHole(parts[1]!, spec);
  return from === null || to === null ? null : { from, to };
}

export function validateChineseCheckersRules(rules: ChineseCheckersRules): string | null {
  if (rules.board !== 'star' && rules.board !== 'diamond') return 'board must be star or diamond.';
  if (rules.board === 'diamond' && !validDiamondSide(rules.diamondSide))
    return 'diamondSide must be an integer from 5 to 9.';
  if (rules.piecesPerSide !== 10 && rules.piecesPerSide !== 15)
    return 'piecesPerSide must be 10 or 15.';
  // The two homes must leave at least one row between them.
  if (
    rules.board === 'diamond' &&
    2 * triangleRows(rules.piecesPerSide) > geometryOf(rules).rowCount - 1
  )
    return `piecesPerSide ${rules.piecesPerSide} does not fit a diamond of side ${rules.diamondSide}.`;
  if (typeof rules.mayEndInNeutralCorner !== 'boolean')
    return 'mayEndInNeutralCorner must be a boolean.';
  if (rules.winRule !== 'filled-target' && rules.winRule !== 'all-pieces-home')
    return 'winRule must be filled-target or all-pieces-home.';
  if (rules.noMoveRule !== 'loss' && rules.noMoveRule !== 'pass')
    return 'noMoveRule must be loss or pass.';
  if (!Number.isInteger(rules.maxPlies) || rules.maxPlies < 1)
    return 'maxPlies must be a positive integer.';
  if (
    rules.homeDeadlineMove !== null &&
    (!Number.isInteger(rules.homeDeadlineMove) || rules.homeDeadlineMove < 1)
  )
    return 'homeDeadlineMove must be a positive integer or null.';
  return null;
}

/**
 * The rules a served game names, read as it was played: a rules object
 * without `homeDeadlineMove` (a game started before the deadline existed)
 * has no deadline, and one without `winRule` wins by 'filled-target' (the
 * default until 2026-12-04), never today's defaults. Throws
 * on rules the kernel refuses, so a replay surface fails loudly rather than
 * replaying other rules.
 */
export function chineseCheckersRulesAsServed(
  rules: Partial<ChineseCheckersRules> | null | undefined,
): ChineseCheckersRules {
  const given = rules ?? {};
  return resolveRules({
    ...given,
    homeDeadlineMove: given.homeDeadlineMove === undefined ? null : given.homeDeadlineMove,
    winRule: given.winRule === undefined ? 'filled-target' : given.winRule,
  });
}

/** A side's own move number when it moves from this ply (1 at ply 0 and 1). */
export function chineseCheckersOwnMoveNumber(ply: number): number {
  return Math.floor(ply / 2) + 1;
}

function resolveRules(rules: Partial<ChineseCheckersRules>): ChineseCheckersRules {
  const resolved = Object.freeze({ ...CHINESE_CHECKERS_DEFAULT_RULES, ...rules });
  const error = validateChineseCheckersRules(resolved);
  if (error) throw new Error(`Invalid Chinese checkers rules: ${error}`);
  return resolved;
}

/** Position string: ranks top down to 1 separated by '/' (13 on the side-7
 * diamond, 17 on the star), each rank west to east with R (red), B (blue)
 * and decimal runs of empty holes, then a space and the side to move, r or
 * b. The canonical start is "B/BB/BBB/BBBB/5/6/7/6/5/RRRR/RRR/RR/R r"; the
 * 10-piece star start is
 * "B/BB/BBB/BBBB/13/12/11/10/9/10/11/12/13/RRRR/RRR/RR/R r". Rules, ply and
 * history are not part of it. A state without rules is read on the
 * canonical board. */
export function chineseCheckersPosition(
  state: Pick<ChineseCheckersState, 'board' | 'turn'> & {
    readonly rules?: ChineseCheckersBoardSpec;
  },
): string {
  return positionKey(geometryOf(state.rules), state.board, state.turn);
}

function positionKey(
  geometry: Geometry,
  board: readonly (ChineseCheckersSide | null)[],
  turn: ChineseCheckersSide,
): string {
  const { rowStart, rowCount } = geometry;
  const ranks: string[] = [];
  for (let row = rowCount - 1; row >= 0; row -= 1) {
    let rank = '';
    let empty = 0;
    for (let id = rowStart[row]!; id < rowStart[row + 1]!; id += 1) {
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
  ply = 0,
): ChineseCheckersState {
  return {
    rules,
    board,
    turn,
    status: { type: 'playing' },
    ply,
    moves: [],
    repetitions: { [positionKey(geometryOf(rules), board, turn)]: 1 },
  };
}

export function createChineseCheckersGame(
  rules: Partial<ChineseCheckersRules> = {},
): ChineseCheckersState {
  const resolved = resolveRules(rules);
  const geometry = geometryOf(resolved);
  const board: (ChineseCheckersSide | null)[] = Array(geometry.holeCount).fill(null);
  for (const id of geometry.homes.red[resolved.piecesPerSide]) board[id] = 'red';
  for (const id of geometry.homes.blue[resolved.piecesPerSide]) board[id] = 'blue';
  return rootState(board, 'red', resolved);
}

export type ParseChineseCheckersPositionResult =
  | { readonly ok: true; readonly state: ChineseCheckersState }
  | { readonly ok: false; readonly error: string };

/** A study or test root with a fresh history (ply 0, or `ply` when given, so
 * an analysis of a game position keeps its deadline count). Each side may
 * have from 1 to piecesPerSide pieces, so endgame drills fit; a position that
 * is already won or leaves the side to move without a legal move is refused,
 * as is a piece standing in a neutral corner when moves may not end there. */
export function parseChineseCheckersPosition(
  text: string,
  rules: Partial<ChineseCheckersRules> = {},
  ply = 0,
): ParseChineseCheckersPositionResult {
  if (!Number.isInteger(ply) || ply < 0) return { ok: false, error: 'Invalid ply.' };
  let resolved: ChineseCheckersRules;
  try {
    resolved = resolveRules(rules);
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
  const geometry = geometryOf(resolved);
  const { rowStart, rowCount: ROWS } = geometry;
  const fields = text.trim().split(/\s+/);
  if (fields.length !== 2) return { ok: false, error: 'Expected a board and side to move.' };
  const turn = fields[1] === 'r' ? 'red' : fields[1] === 'b' ? 'blue' : null;
  if (!turn) return { ok: false, error: 'Expected side to move r or b.' };
  const ranks = fields[0]!.split('/');
  if (ranks.length !== ROWS) return { ok: false, error: `Expected ${ROWS} ranks.` };
  const board: (ChineseCheckersSide | null)[] = Array(geometry.holeCount).fill(null);
  for (let i = 0; i < ROWS; i += 1) {
    const row = ROWS - 1 - i;
    const width = rowStart[row + 1]! - rowStart[row]!;
    let file = 0;
    for (const token of ranks[i]!.match(/\d+|./g) ?? []) {
      if (/^[1-9]\d*$/.test(token)) {
        file += Number(token);
      } else if (token === 'R' || token === 'B') {
        if (file < width) board[rowStart[row]! + file] = token === 'R' ? 'red' : 'blue';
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
  if (!resolved.mayEndInNeutralCorner && board.some((piece, id) => piece && geometry.neutral[id])) {
    return { ok: false, error: 'A piece stands in a neutral corner.' };
  }
  if (hasWon(geometry, board, 'red', resolved) || hasWon(geometry, board, 'blue', resolved)) {
    return { ok: false, error: 'The position is already won.' };
  }
  if (!hasLegalMove(geometry, board, turn, resolved, ply)) {
    return { ok: false, error: 'The side to move has no legal move.' };
  }
  return { ok: true, state: rootState(board, turn, resolved, ply) };
}

// Scratch for move generation, sized to the largest board. Stamps avoid
// clearing per call.
const occ = new Uint8Array(MAX_HOLES);
const hopSeen = new Uint32Array(MAX_HOLES);
const destSeen = new Uint32Array(MAX_HOLES);
const parent = new Int16Array(MAX_HOLES);
const queue = new Int16Array(MAX_HOLES);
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

function loadOccupancy(geometry: Geometry, board: readonly (ChineseCheckersSide | null)[]): void {
  for (let id = 0; id < geometry.holeCount; id += 1) occ[id] = board[id] === null ? 0 : 1;
}

/** Destinations of the piece on `origin` (occ loaded). With `withParents`,
 * `parent` holds the hop tree for path recovery. A hole set in `closed` is
 * hopped through but never output (a starting corner past the deadline). */
function collectDestinations(
  geometry: Geometry,
  origin: number,
  allowNeutral: boolean,
  out: number[],
  withParents = false,
  closed: Uint8Array | null = null,
): void {
  const { neighbor: NEIGHBOR, jump: JUMP, neutral: NEUTRAL } = geometry;
  const mark = nextStamp();
  occ[origin] = 0;
  destSeen[origin] = mark;
  hopSeen[origin] = mark;
  const base = 6 * origin;
  for (let d = 0; d < 6; d += 1) {
    const n = NEIGHBOR[base + d]!;
    if (n < 0 || occ[n] !== 0) continue;
    destSeen[n] = mark;
    if ((allowNeutral || NEUTRAL[n] === 0) && (closed === null || closed[n] === 0)) out.push(n);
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
        if ((allowNeutral || NEUTRAL[land] === 0) && (closed === null || closed[land] === 0))
          out.push(land);
      }
    }
  }
  occ[origin] = 1;
}

/** The starting corner of `side` when a move from `ply` may not end in it
 * (past its deadline move), else null. */
function closedCorner(
  geometry: Geometry,
  rules: ChineseCheckersRules,
  side: ChineseCheckersSide,
  ply: number,
): Uint8Array | null {
  const deadline = rules.homeDeadlineMove;
  if (deadline === null || chineseCheckersOwnMoveNumber(ply) <= deadline) return null;
  // A side's starting corner is its opponent's target.
  return geometry.targetMasks[chineseCheckersOpponent(side)][rules.piecesPerSide];
}

/** Whether `side`, having just made its move from `ply`, still has a piece in
 * its starting corner at or past its deadline move. */
function missedHomeDeadline(
  geometry: Geometry,
  board: readonly (ChineseCheckersSide | null)[],
  side: ChineseCheckersSide,
  rules: ChineseCheckersRules,
  ply: number,
): boolean {
  const deadline = rules.homeDeadlineMove;
  if (deadline === null || chineseCheckersOwnMoveNumber(ply) < deadline) return false;
  for (const id of geometry.homes[side][rules.piecesPerSide]) {
    if (board[id] === side) return true;
  }
  return false;
}

function hasLegalMove(
  geometry: Geometry,
  board: readonly (ChineseCheckersSide | null)[],
  side: ChineseCheckersSide,
  rules: ChineseCheckersRules,
  ply: number,
): boolean {
  loadOccupancy(geometry, board);
  const out: number[] = [];
  const closed = closedCorner(geometry, rules, side, ply);
  for (let id = 0; id < geometry.holeCount; id += 1) {
    if (board[id] !== side) continue;
    collectDestinations(geometry, id, rules.mayEndInNeutralCorner, out, false, closed);
    if (out.length > 0) return true;
  }
  return false;
}

/** Every legal move for the side to move, grouped by origin in id order,
 * destinations in discovery order (steps first). Finished games have none. */
export function getChineseCheckersLegalMoves(state: ChineseCheckersState): ChineseCheckersMove[] {
  if (state.status.type !== 'playing') return [];
  const geometry = geometryOf(state.rules);
  loadOccupancy(geometry, state.board);
  const moves: ChineseCheckersMove[] = [];
  const out: number[] = [];
  const closed = closedCorner(geometry, state.rules, state.turn, state.ply);
  for (let from = 0; from < geometry.holeCount; from += 1) {
    if (state.board[from] !== state.turn) continue;
    out.length = 0;
    collectDestinations(geometry, from, state.rules.mayEndInNeutralCorner, out, false, closed);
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
  const geometry = geometryOf(state.rules);
  loadOccupancy(geometry, state.board);
  const out: number[] = [];
  collectDestinations(
    geometry,
    from,
    state.rules.mayEndInNeutralCorner,
    out,
    false,
    closedCorner(geometry, state.rules, state.turn, state.ply),
  );
  return out;
}

/** A shortest path for a legal move, origin and destination included: two
 * holes for a step, one more per hop. Null when the move is not legal. */
export function chineseCheckersMovePath(
  state: ChineseCheckersState,
  move: ChineseCheckersMove,
): number[] | null {
  if (!getChineseCheckersDestinations(state, move.from).includes(move.to)) return null;
  const geometry = geometryOf(state.rules);
  for (let d = 0; d < 6; d += 1) {
    if (geometry.neighbor[6 * move.from + d] === move.to) return [move.from, move.to];
  }
  loadOccupancy(geometry, state.board);
  collectDestinations(geometry, move.from, true, [], true);
  const path = [move.to];
  for (let at = move.to; at !== move.from; ) {
    at = parent[at]!;
    path.push(at);
  }
  return path.reverse();
}

function hasWon(
  geometry: Geometry,
  board: readonly (ChineseCheckersSide | null)[],
  side: ChineseCheckersSide,
  rules: ChineseCheckersRules,
): boolean {
  const target = geometry.targetMasks[side][rules.piecesPerSide];
  if (rules.winRule === 'all-pieces-home') {
    for (let id = 0; id < geometry.holeCount; id += 1) {
      if (board[id] === side && target[id] === 0) return false;
    }
    return true;
  }
  let own = 0;
  for (const id of geometry.homes[chineseCheckersOpponent(side)][rules.piecesPerSide]) {
    const piece = board[id];
    if (piece === null) return false;
    if (piece === side) own += 1;
  }
  return own > 0;
}

/** Why a move is illegal, or null when it is legal. */
export function chineseCheckersMoveRejection(
  state: ChineseCheckersState,
  move: ChineseCheckersMove,
): ChineseCheckersRejection | null {
  if (state.status.type !== 'playing') return 'game-over';
  const geometry = geometryOf(state.rules);
  const valid = (id: number) => Number.isInteger(id) && id >= 0 && id < geometry.holeCount;
  if (!valid(move.from) || !valid(move.to)) return 'unknown-hole';
  if (move.from === move.to) return 'same-hole';
  const piece = state.board[move.from];
  if (piece === null) return 'no-piece';
  if (piece !== state.turn) return 'not-your-piece';
  if (state.board[move.to] !== null) return 'occupied';
  loadOccupancy(geometry, state.board);
  const out: number[] = [];
  collectDestinations(geometry, move.from, true, out);
  if (!out.includes(move.to)) return 'unreachable';
  if (!state.rules.mayEndInNeutralCorner && geometry.neutral[move.to] === 1)
    return 'neutral-corner';
  const closed = closedCorner(geometry, state.rules, state.turn, state.ply);
  if (closed && closed[move.to] === 1) return 'home-closed';
  return null;
}

function withPly(
  state: ChineseCheckersState,
  board: (ChineseCheckersSide | null)[],
  record: ChineseCheckersMoveRecord,
  turn: ChineseCheckersSide,
): ChineseCheckersState {
  const position = positionKey(geometryOf(state.rules), board, turn);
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
  if (state.repetitions[positionKey(geometryOf(state.rules), state.board, state.turn)]! >= 3)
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
  const geometry = geometryOf(state.rules);
  const mover = state.turn;
  const opponent = chineseCheckersOpponent(mover);
  const board = [...state.board];
  board[move.to] = mover;
  board[move.from] = null;
  let next = withPly(state, board, { side: mover, from: move.from, to: move.to }, opponent);
  const { rules } = state;
  if (hasWon(geometry, board, mover, rules))
    return { ok: true, state: finish(next, { type: 'finished', winner: mover, reason: 'home' }) };
  if (rules.winRule === 'filled-target' && hasWon(geometry, board, opponent, rules))
    return {
      ok: true,
      state: finish(next, { type: 'finished', winner: opponent, reason: 'home' }),
    };
  if (missedHomeDeadline(geometry, board, mover, rules, state.ply))
    return {
      ok: true,
      state: finish(next, { type: 'finished', winner: opponent, reason: 'home-deadline' }),
    };
  const draw = drawStatus(next);
  if (draw) return { ok: true, state: finish(next, draw) };
  if (hasLegalMove(geometry, board, opponent, rules, next.ply)) return { ok: true, state: next };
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
  if (!hasLegalMove(geometry, board, mover, rules, next.ply)) {
    return {
      ok: true,
      state: finish(next, { type: 'finished', winner: null, reason: 'no-moves' }),
    };
  }
  return { ok: true, state: next };
}

/** Sum over a side's pieces of the hex distance to its target's apex. Lower
 * is better; a filled target scores 20 with 10 pieces and 40 with 15. A
 * state without rules is read on the canonical board. */
export function chineseCheckersDistanceToTarget(
  state: Pick<ChineseCheckersState, 'board'> & { readonly rules?: ChineseCheckersBoardSpec },
  side: ChineseCheckersSide,
): number {
  const geometry = geometryOf(state.rules);
  const distance = geometry.targetDistance[side];
  let total = 0;
  for (let id = 0; id < geometry.holeCount; id += 1) {
    if (state.board[id] === side) total += distance[id]!;
  }
  return total;
}

/** How many of a side's pieces stand in its target. */
export function chineseCheckersPiecesHome(
  state: Pick<ChineseCheckersState, 'board' | 'rules'>,
  side: ChineseCheckersSide,
): number {
  const geometry = geometryOf(state.rules);
  const target = geometry.targetMasks[side][state.rules.piecesPerSide];
  let count = 0;
  for (let id = 0; id < geometry.holeCount; id += 1) {
    if (state.board[id] === side && target[id] === 1) count += 1;
  }
  return count;
}

/** The holes of a side's starting corner that its own pieces still stand on. */
export function chineseCheckersStartingCornerPieces(
  state: Pick<ChineseCheckersState, 'board' | 'rules'>,
  side: ChineseCheckersSide,
): number[] {
  const geometry = geometryOf(state.rules);
  return geometry.homes[side][state.rules.piecesPerSide].filter((id) => state.board[id] === side);
}

/**
 * The own moves the side to move has left to empty its starting corner, this
 * move included (1 on its deadline move), or null when the rules set no
 * deadline or the deadline has passed.
 */
export function chineseCheckersHomeDeadlineMovesLeft(
  state: Pick<ChineseCheckersState, 'rules' | 'ply'>,
): number | null {
  const deadline = state.rules.homeDeadlineMove;
  if (deadline === null) return null;
  const left = deadline - chineseCheckersOwnMoveNumber(state.ply) + 1;
  return left >= 1 ? left : null;
}
