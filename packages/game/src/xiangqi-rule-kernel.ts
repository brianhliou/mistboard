/**
 * A configurable xiangqi kernel for "xiangqi plus a rule" variants.
 *
 * Every candidate in the variant lab is standard xiangqi geometry with one
 * thing changed: a capture that explodes, a capture that is compulsory, a
 * general that may leave the palace, a side with no general, a win on
 * reaching a region. Hand-rolling the geometry per variant is where the bugs
 * live (the duck kernel needed a differential gate to be trusted), so the
 * geometry is written once here and the variants are configurations:
 *
 *   - regions per piece (palace / own half / whole board),
 *   - the facing rule (off, open file, rook line, or a capture),
 *   - the check rule (standard, none, or checks forbidden),
 *   - compulsory capture,
 *   - a blast on capture (shape, immune roles, palace containment),
 *   - royalty per side, extinction values, a flag region,
 *   - stalemate value, progress clock, repetition.
 *
 * The standard configuration is tied to the elephantops-backed standard
 * kernel by a differential test (xiangqi-rule-kernel.test.ts): with nothing
 * changed, this kernel generates exactly the validated kernel's legal moves
 * over hundreds of positions of real play. A variant that only configures
 * this module inherits that gate; a variant that adds a hook should add its
 * own with the hook disabled.
 *
 * Not re-exported from the package index. The lab and the write-ups' diagrams
 * use it directly; production reaches it through one adapter per shipped
 * configuration (variants-atomic-xiangqi.ts is the first), which owns the
 * abortable status, the end-reason vocabulary and the player view. The chase
 * law (AXF chasing) is out of scope: repetition is a draw, off, or xiangqi's
 * perpetual-check law. The FEN codec is deliberately lenient
 * (a horde has soldiers on rank 1, a freed general stands outside the
 * palace) and validates bounds only.
 */

import type {
  XiangqiBoard,
  XiangqiColor,
  XiangqiMove,
  XiangqiPiece,
  XiangqiPieceRole,
  XiangqiSquare,
} from './variants-xiangqi.js';
import { createInitialXiangqiBoard } from './variants-xiangqi.js';

// ── Configuration ──────────────────────────────────────────────────────────

export type XiangqiRegion = 'palace' | 'ownHalf' | 'board';
export type FacingRule = 'off' | 'file' | 'rookline' | 'capture';
export type CheckRule = 'standard' | 'none' | 'forbidden';
/**
 * `eight`: the eight neighbours (chess adjacency, atomic's rule). `orthogonal`:
 * the four. `lines`: the points joined to the capture point by a drawn line,
 * the four orthogonal neighbours everywhere plus the palace diagonals inside
 * the palaces (xiangqi adjacency).
 */
export type BlastShape = 'orthogonal' | 'eight' | 'lines';
export type StalemateValue = 'loss' | 'win' | 'draw';
export type ExtinctionValue = 'none' | 'loses' | 'wins';
export type StallValue = 'draw' | 'fewerPieces';
export type CheckmateValue = 'loss' | 'win';
export type GeneralLostValue = 'none' | 'wins';

export type XiangqiRuleConfig = {
  /** Start array; the standard one by default. */
  startBoard?: XiangqiBoard;
  /** Where the general may stand. `palace` is xiangqi. */
  generalRegion?: XiangqiRegion;
  /** Where the advisors may stand. `palace` is xiangqi. */
  advisorRegion?: XiangqiRegion;
  /** Where the elephants may stand. `ownHalf` is xiangqi. */
  elephantRegion?: 'ownHalf' | 'board';
  /**
   * A royal side must not leave its general attacked (under `check:
   * standard`) and loses the moment its general is gone. A non-royal general
   * is an ordinary piece. A side with no general at all (horde) is non-royal.
   */
  royal?: { red: boolean; black: boolean };
  /**
   * `file`: the generals may not face down an open file (xiangqi). `rookline`:
   * nor along an open rank (for generals that leave the palace). `capture`:
   * facing is legal and a general may fly down the open file and take the
   * enemy general. `off`: no rule.
   */
  facing?: FacingRule;
  /**
   * `standard`: a move may not leave the mover's royal general attacked.
   * `none`: it may; the general is simply captured. `forbidden`: a move may
   * not attack the enemy general either (racing kings).
   */
  check?: CheckRule;
  /** If any capture is legal, only captures are legal (antichess). */
  mustCapture?: boolean;
  /**
   * On a capture, remove the capturing piece too and every non-immune piece
   * on the neighbouring points of the capture square. `palaceContained`: the
   * blast never crosses a palace boundary. `shelter: 'palace'`: a blast never
   * removes a piece standing on a palace point (the capturer and the captured
   * piece still go), so a general can only be mated, never blown up.
   */
  blast?: {
    shape: BlastShape;
    immune: readonly XiangqiPieceRole[];
    palaceContained?: boolean;
    shelter?: 'none' | 'palace';
    /**
     * `false`: a cannon's capture removes the cannon and its target and nothing
     * beside the target; the shot is at range, the explosion is on contact.
     * Every other piece's capture blasts as usual. Default `true`.
     */
    cannonShotBlasts?: boolean;
  };
  /**
   * A cannon standing on one of its own side's two cannon starting points may
   * not capture: it is not loaded until it has moved. Stateless on purpose (a
   * cannon that returns to a starting point is unloaded again); keyed on the
   * side, so a cannon that reaches the enemy's starting points is unaffected.
   */
  cannonUnloaded?: boolean;
  /** What happens to a side with no pieces left. */
  extinction?: { red: ExtinctionValue; black: ExtinctionValue };
  /**
   * Which pieces extinction counts. `all`: the side has nothing left.
   * `soldiers`: the side has no soldier left, whatever else it holds (a
   * horde with a royal general, which can never be captured, would otherwise
   * never be extinct).
   */
  extinctionCounts?: 'all' | 'soldiers';
  /**
   * A veteran soldier has the crossed soldier's move everywhere: one step
   * forward or sideways, never backward, from its first move. Per side, so a
   * horde can be veterans while the army keeps xiangqi's soldier.
   */
  veteranSoldiers?: { red: boolean; black: boolean };
  /**
   * A side whose general stands on one of its flag points after its move
   * wins. `blackReply`: if red reaches first, black has one reply to reach
   * too, in which case the game is drawn (racing kings).
   */
  flag?: {
    red: readonly XiangqiSquare[];
    black: readonly XiangqiSquare[];
    timing: 'immediate' | 'blackReply';
  };
  /**
   * Who a checkmate goes to: the mated side loses (xiangqi) or wins
   * (losers, where being mated is one way of getting rid of your pieces).
   */
  checkmate?: CheckmateValue;
  /**
   * A non-royal general that is captured: `none`, it was a piece like any
   * other (antichess); `wins`, the side that lost it has won (Codrus). A
   * royal general cannot be captured and is unaffected.
   */
  generalLost?: GeneralLostValue;
  /**
   * A royal side reduced to its bare general wins (losers). Off is xiangqi.
   */
  bareGeneral?: 'none' | 'wins';
  /** Result for the side to move with no legal move and not in check. `loss` is xiangqi. */
  stalemate?: StalemateValue;
  /** Plies without a capture before a draw. 60 is the site rule. */
  progressClock?: number;
  /**
   * Three-fold repetition: a draw, not adjudicated, or xiangqi's check law:
   * `perpetualCheckLoses` is a draw unless one side gave check with every move
   * of the repeated cycle, in which case that side loses. The chase law is
   * not modelled.
   */
  repetition?: 'draw' | 'off' | 'perpetualCheckLoses';
  /**
   * What "check" means to the repetition law. `direct` is xiangqi: a piece
   * attacks the general. `lethal` also counts a move after which the mover
   * could remove the enemy general next move by any means, which under a
   * blast rule includes taking the piece beside it. Legality is unaffected.
   */
  repetitionCheck?: 'direct' | 'lethal';
  /**
   * What a stalled game is worth: the progress clock, a repetition, and (when
   * `deadPosition` is on) a board with no piece that can ever cross the
   * river. `draw` is xiangqi. `fewerPieces` awards it to the side with fewer
   * pieces, equal a draw (FICS's antichess stalemate rule, applied wherever
   * the game stalls); it is what makes bailing out of a losing anti game
   * cost something.
   */
  stall?: StallValue;
  /**
   * End the game at once when neither side has a chariot, horse, cannon or
   * soldier: nothing left can ever reach the other side, so under a
   * lose-everything objective no capture can ever happen again. Off is
   * xiangqi (such a position is drawn by the progress clock in time).
   */
  deadPosition?: boolean;
};

export const STANDARD_XIANGQI_RULES: Required<
  Omit<XiangqiRuleConfig, 'startBoard' | 'blast' | 'flag'>
> &
  Pick<XiangqiRuleConfig, 'startBoard' | 'blast' | 'flag'> = {
  generalRegion: 'palace',
  advisorRegion: 'palace',
  elephantRegion: 'ownHalf',
  royal: { red: true, black: true },
  facing: 'file',
  check: 'standard',
  mustCapture: false,
  cannonUnloaded: false,
  extinction: { red: 'none', black: 'none' },
  extinctionCounts: 'all',
  veteranSoldiers: { red: false, black: false },
  stalemate: 'loss',
  progressClock: 60,
  repetition: 'draw',
  repetitionCheck: 'direct',
  stall: 'draw',
  deadPosition: false,
  checkmate: 'loss',
  generalLost: 'none',
  bareGeneral: 'none',
};

type Resolved = typeof STANDARD_XIANGQI_RULES;

export function resolveXiangqiRules(config: XiangqiRuleConfig): Resolved {
  return { ...STANDARD_XIANGQI_RULES, ...config };
}

// ── State ──────────────────────────────────────────────────────────────────

export type XiangqiRuleEndReason =
  | 'general-captured'
  | 'checkmate'
  | 'stalemate'
  | 'extinction'
  | 'flag'
  | 'repetition'
  | 'progress-clock'
  | 'dead-position'
  | 'general-lost'
  | 'bare-general';

export type XiangqiRuleStatus =
  | { type: 'playing'; turn: XiangqiColor }
  | { type: 'finished'; winner: XiangqiColor | null; reason: XiangqiRuleEndReason };

export type XiangqiRuleState = {
  id: string;
  board: XiangqiBoard;
  status: XiangqiRuleStatus;
  /** Full moves, incremented after black's move; starts at 1. */
  moveNumber: number;
  /** Plies played. */
  ply: number;
  /** Plies since the last capture. */
  progressClock: number;
  lastMove?: XiangqiMove;
  positionCounts: Record<string, number>;
  /**
   * Positions since the last capture, oldest first, each with whether the move
   * that produced it gave check. The repetition rule reads the cycle from here.
   */
  history: { key: string; check: boolean }[];
  /** Racing: red reached its flag; black has this reply to equalise. */
  flagPending?: XiangqiColor;
};

// ── Geometry ───────────────────────────────────────────────────────────────

export type Coord = { file: number; rank: number };

export function coordOf(square: XiangqiSquare): Coord {
  return { file: square.charCodeAt(0) - 97, rank: Number(square.slice(1)) };
}

export function squareOf(file: number, rank: number): XiangqiSquare {
  return `${String.fromCharCode(97 + file)}${rank}` as XiangqiSquare;
}

export function inBounds(file: number, rank: number): boolean {
  return file >= 0 && file <= 8 && rank >= 1 && rank <= 10;
}

export function inPalace(color: XiangqiColor, file: number, rank: number): boolean {
  if (file < 3 || file > 5) return false;
  return color === 'red' ? rank >= 1 && rank <= 3 : rank >= 8 && rank <= 10;
}

/** Either palace, whichever colour's. */
export function inAnyPalace(file: number, rank: number): boolean {
  return inPalace('red', file, rank) || inPalace('black', file, rank);
}

export function inOwnHalf(color: XiangqiColor, rank: number): boolean {
  return color === 'red' ? rank <= 5 : rank >= 6;
}

export function hasCrossedRiver(color: XiangqiColor, rank: number): boolean {
  return !inOwnHalf(color, rank);
}

function inRegion(
  region: XiangqiRegion | 'ownHalf' | 'board',
  color: XiangqiColor,
  file: number,
  rank: number,
): boolean {
  if (region === 'board') return true;
  if (region === 'ownHalf') return inOwnHalf(color, rank);
  return inPalace(color, file, rank);
}

const ALL_SQUARES: readonly XiangqiSquare[] = (() => {
  const out: XiangqiSquare[] = [];
  for (let rank = 1; rank <= 10; rank += 1)
    for (let file = 0; file < 9; file += 1) out.push(squareOf(file, rank));
  return out;
})();

/** The roles that can cross the river; a board without them can never see another capture. */
const MOBILE: ReadonlySet<XiangqiPieceRole> = new Set(['chariot', 'horse', 'cannon', 'soldier']);

export function allXiangqiSquares(): readonly XiangqiSquare[] {
  return ALL_SQUARES;
}

const ORTHO: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const DIAG: readonly (readonly [number, number])[] = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];
const HORSE: readonly (readonly [number, number, number, number])[] = [
  // [df, dr, legDf, legDr]
  [1, 2, 0, 1],
  [-1, 2, 0, 1],
  [1, -2, 0, -1],
  [-1, -2, 0, -1],
  [2, 1, 1, 0],
  [2, -1, 1, 0],
  [-2, 1, -1, 0],
  [-2, -1, -1, 0],
];

function* ray(from: Coord, df: number, dr: number): Generator<XiangqiSquare> {
  let file = from.file + df;
  let rank = from.rank + dr;
  while (inBounds(file, rank)) {
    yield squareOf(file, rank);
    file += df;
    rank += dr;
  }
}

export function findGeneral(board: XiangqiBoard, color: XiangqiColor): XiangqiSquare | null {
  for (const square of ALL_SQUARES) {
    const piece = board[square];
    if (piece && piece.role === 'general' && piece.color === color) return square;
  }
  return null;
}

/** Is the line between two squares on one file or rank clear? False if not aligned. */
function clearLineBetween(
  board: XiangqiBoard,
  a: XiangqiSquare,
  b: XiangqiSquare,
  allowRank: boolean,
): boolean {
  const ca = coordOf(a);
  const cb = coordOf(b);
  if (ca.file === cb.file) {
    const lo = Math.min(ca.rank, cb.rank);
    const hi = Math.max(ca.rank, cb.rank);
    for (let rank = lo + 1; rank < hi; rank += 1) if (board[squareOf(ca.file, rank)]) return false;
    return true;
  }
  if (allowRank && ca.rank === cb.rank) {
    const lo = Math.min(ca.file, cb.file);
    const hi = Math.max(ca.file, cb.file);
    for (let file = lo + 1; file < hi; file += 1) if (board[squareOf(file, ca.rank)]) return false;
    return true;
  }
  return false;
}

/** Do the generals bear on each other: same file (or rank, if `rookline`) with nothing between. */
export function generalsFace(board: XiangqiBoard, rookline = false): boolean {
  const red = findGeneral(board, 'red');
  const black = findGeneral(board, 'black');
  if (!red || !black) return false;
  return clearLineBetween(board, red, black, rookline);
}

const CANNON_START_POINTS: Record<XiangqiColor, ReadonlySet<XiangqiSquare>> = {
  red: new Set(['b3', 'h3']),
  black: new Set(['b8', 'h8']),
};

/**
 * Where the piece on `square` could move before any legality rule: geometry,
 * regions and blockers only. `facing: capture` adds the flying capture.
 */
export function pseudoMovesFrom(
  board: XiangqiBoard,
  square: XiangqiSquare,
  rules: Resolved,
): XiangqiSquare[] {
  const piece = board[square];
  if (!piece) return [];
  const { color, role } = piece;
  const from = coordOf(square);
  const out: XiangqiSquare[] = [];
  const landable = (target: XiangqiSquare): boolean => {
    const occupant = board[target];
    return occupant === undefined || occupant.color !== color;
  };
  const step = (deltas: readonly (readonly [number, number])[], region: XiangqiRegion) => {
    for (const [df, dr] of deltas) {
      const file = from.file + df;
      const rank = from.rank + dr;
      if (!inBounds(file, rank) || !inRegion(region, color, file, rank)) continue;
      const target = squareOf(file, rank);
      if (landable(target)) out.push(target);
    }
  };
  switch (role) {
    case 'general': {
      step(ORTHO, rules.generalRegion);
      if (rules.facing === 'capture') {
        const enemy = findGeneral(board, color === 'red' ? 'black' : 'red');
        if (enemy && clearLineBetween(board, square, enemy, false)) out.push(enemy);
      }
      break;
    }
    case 'advisor':
      step(DIAG, rules.advisorRegion);
      break;
    case 'elephant': {
      for (const [df, dr] of DIAG) {
        const file = from.file + 2 * df;
        const rank = from.rank + 2 * dr;
        if (!inBounds(file, rank) || !inRegion(rules.elephantRegion, color, file, rank)) continue;
        if (board[squareOf(from.file + df, from.rank + dr)]) continue; // the eye
        const target = squareOf(file, rank);
        if (landable(target)) out.push(target);
      }
      break;
    }
    case 'horse': {
      for (const [df, dr, legDf, legDr] of HORSE) {
        const file = from.file + df;
        const rank = from.rank + dr;
        if (!inBounds(file, rank)) continue;
        if (board[squareOf(from.file + legDf, from.rank + legDr)]) continue; // the leg
        const target = squareOf(file, rank);
        if (landable(target)) out.push(target);
      }
      break;
    }
    case 'chariot': {
      for (const [df, dr] of ORTHO) {
        for (const target of ray(from, df, dr)) {
          if (!board[target]) {
            out.push(target);
            continue;
          }
          if (landable(target)) out.push(target);
          break;
        }
      }
      break;
    }
    case 'cannon': {
      const unloaded = rules.cannonUnloaded && CANNON_START_POINTS[color].has(square);
      for (const [df, dr] of ORTHO) {
        let screened = false;
        for (const target of ray(from, df, dr)) {
          const blocked = board[target] !== undefined;
          if (!screened) {
            if (!blocked) {
              out.push(target);
              continue;
            }
            screened = true;
            continue;
          }
          if (!blocked) continue;
          if (!unloaded && landable(target)) out.push(target);
          break;
        }
      }
      break;
    }
    case 'soldier': {
      const forward = color === 'red' ? 1 : -1;
      const steps: (readonly [number, number])[] = [[0, forward]];
      if (rules.veteranSoldiers[color] || hasCrossedRiver(color, from.rank))
        steps.push([1, 0], [-1, 0]);
      for (const [df, dr] of steps) {
        const file = from.file + df;
        const rank = from.rank + dr;
        if (!inBounds(file, rank)) continue;
        const target = squareOf(file, rank);
        if (landable(target)) out.push(target);
      }
      break;
    }
  }
  return out;
}

/** Is `target` attacked by any piece of `by`? */
export function isAttacked(
  board: XiangqiBoard,
  by: XiangqiColor,
  target: XiangqiSquare,
  rules: Resolved,
): boolean {
  for (const square of ALL_SQUARES) {
    const piece = board[square];
    if (!piece || piece.color !== by) continue;
    if (pseudoMovesFrom(board, square, rules).includes(target)) return true;
  }
  return false;
}

export function generalAttacked(
  board: XiangqiBoard,
  color: XiangqiColor,
  rules: Resolved,
): boolean {
  const at = findGeneral(board, color);
  return at !== null && isAttacked(board, color === 'red' ? 'black' : 'red', at, rules);
}

// ── Applying a move to a board ─────────────────────────────────────────────

function blastSquares(center: XiangqiSquare, rules: Resolved): XiangqiSquare[] {
  const blast = rules.blast;
  if (!blast) return [];
  const c = coordOf(center);
  const deltas = blast.shape === 'orthogonal' ? ORTHO : [...ORTHO, ...DIAG];
  const out: XiangqiSquare[] = [];
  for (const [df, dr] of deltas) {
    const file = c.file + df;
    const rank = c.rank + dr;
    if (!inBounds(file, rank)) continue;
    // A drawn diagonal joins a palace corner to its centre and nothing else.
    if (blast.shape === 'lines' && df !== 0 && dr !== 0 && !onDrawnDiagonal(c, { file, rank }))
      continue;
    if (blast.shelter === 'palace' && inAnyPalace(file, rank)) continue;
    if (blast.palaceContained) {
      // The blast never crosses a palace boundary, in either direction.
      const centerIn = inAnyPalace(c.file, c.rank);
      const targetIn = inAnyPalace(file, rank);
      if (centerIn !== targetIn) continue;
      if (centerIn && targetIn && inPalace('red', c.file, c.rank) !== inPalace('red', file, rank))
        continue;
    }
    out.push(squareOf(file, rank));
  }
  return out;
}

/** Both points in one palace, one of them its centre: the only drawn diagonals. */
function onDrawnDiagonal(a: Coord, b: Coord): boolean {
  for (const color of ['red', 'black'] as const) {
    if (!inPalace(color, a.file, a.rank) || !inPalace(color, b.file, b.rank)) continue;
    const centreRank = color === 'red' ? 2 : 9;
    const isCentre = (c: Coord) => c.file === 4 && c.rank === centreRank;
    return isCentre(a) || isCentre(b);
  }
  return false;
}

/**
 * Could `mover`, to move on `board`, remove `victim`'s general with one legal
 * move (a direct capture, or a blast that reaches it)? The repetition law's
 * `lethal` check.
 *
 * Only captures on the victim general's square or on an occupied adjacent
 * square whose blast covers the victim general can remove it, so check only
 * those targets instead of enumerating every legal move on the board.
 */
export function canRemoveGeneral(
  board: XiangqiBoard,
  mover: XiangqiColor,
  victim: XiangqiColor,
  rules: Resolved,
): boolean {
  const victimGeneral = findGeneral(board, victim);
  if (!victimGeneral) return false;
  const lethalTargets = new Set<XiangqiSquare>([victimGeneral]);
  if (rules.blast && !rules.blast.immune.includes('general')) {
    const gc = coordOf(victimGeneral);
    for (const [df, dr] of [...ORTHO, ...DIAG]) {
      const file = gc.file + df;
      const rank = gc.rank + dr;
      if (!inBounds(file, rank)) continue;
      const sq = squareOf(file, rank);
      if (board[sq] !== undefined && blastSquares(sq, rules).includes(victimGeneral)) {
        lethalTargets.add(sq);
      }
    }
  }
  for (const from of ALL_SQUARES) {
    const piece = board[from];
    if (!piece || piece.color !== mover) continue;
    for (const to of pseudoMovesFrom(board, from, rules)) {
      const selfDetonate =
        from === victimGeneral && rules.blast !== null && board[to] !== undefined;
      if (!selfDetonate && !lethalTargets.has(to)) continue;
      const move = { from, to };
      if (!isLegalOn(board, mover, move, rules)) continue;
      if (!findGeneral(boardAfter(board, move, rules).board, victim)) return true;
    }
  }
  return false;
}

/** The board after `move`, blast included. Does not check legality. */
export function boardAfter(
  board: XiangqiBoard,
  move: XiangqiMove,
  rules: Resolved,
): { board: XiangqiBoard; captured: boolean } {
  const piece = board[move.from];
  if (!piece) throw new Error(`no piece on ${move.from}`);
  const next: XiangqiBoard = { ...board };
  const captured = next[move.to] !== undefined;
  delete next[move.from];
  next[move.to] = piece;
  if (captured && rules.blast) {
    delete next[move.to];
    const spreads = !(piece.role === 'cannon' && rules.blast.cannonShotBlasts === false);
    for (const square of spreads ? blastSquares(move.to, rules) : []) {
      const victim = next[square];
      if (victim && !rules.blast.immune.includes(victim.role)) delete next[square];
    }
  }
  return { board: next, captured };
}

// ── Legality ───────────────────────────────────────────────────────────────

function otherColor(color: XiangqiColor): XiangqiColor {
  return color === 'red' ? 'black' : 'red';
}

function isLegalOn(
  board: XiangqiBoard,
  mover: XiangqiColor,
  move: XiangqiMove,
  rules: Resolved,
): boolean {
  const { board: after } = boardAfter(board, move, rules);
  const enemy = otherColor(mover);
  const ownRoyal = rules.royal[mover];
  const enemyRoyal = rules.royal[enemy];
  // A royal side may never lose its own general to its own move (a blast).
  if (ownRoyal && findGeneral(after, mover) === null) return false;
  // Removing the enemy's royal general ends the game and outranks every
  // other legality rule below (atomic: exploding the king wins even from check).
  if (enemyRoyal && findGeneral(after, enemy) === null) return true;
  if (rules.facing === 'file' && generalsFace(after, false)) return false;
  if (rules.facing === 'rookline' && generalsFace(after, true)) return false;
  if (rules.check === 'standard' && ownRoyal && generalAttacked(after, mover, rules)) return false;
  if (rules.check === 'forbidden' && enemyRoyal && generalAttacked(after, enemy, rules))
    return false;
  return true;
}

export function legalMovesOn(
  board: XiangqiBoard,
  mover: XiangqiColor,
  rules: Resolved,
): XiangqiMove[] {
  const out: XiangqiMove[] = [];
  for (const from of ALL_SQUARES) {
    const piece = board[from];
    if (!piece || piece.color !== mover) continue;
    for (const to of pseudoMovesFrom(board, from, rules)) {
      const move = { from, to };
      if (isLegalOn(board, mover, move, rules)) out.push(move);
    }
  }
  if (rules.mustCapture) {
    const captures = out.filter((m) => board[m.to] !== undefined);
    if (captures.length > 0) return captures;
  }
  return out;
}

/** True if `mover` has at least one legal move on `board` (stops on the first). */
export function hasLegalMoveOn(board: XiangqiBoard, mover: XiangqiColor, rules: Resolved): boolean {
  for (const from of ALL_SQUARES) {
    const piece = board[from];
    if (!piece || piece.color !== mover) continue;
    for (const to of pseudoMovesFrom(board, from, rules)) {
      if (isLegalOn(board, mover, { from, to }, rules)) return true;
    }
  }
  return false;
}

// ── The kernel ─────────────────────────────────────────────────────────────

const FEN_ROLE: Record<string, XiangqiPieceRole> = {
  k: 'general',
  a: 'advisor',
  b: 'elephant',
  e: 'elephant',
  n: 'horse',
  h: 'horse',
  r: 'chariot',
  c: 'cannon',
  p: 'soldier',
};
const ROLE_FEN: Record<XiangqiPieceRole, string> = {
  general: 'k',
  advisor: 'a',
  elephant: 'b',
  horse: 'n',
  chariot: 'r',
  cannon: 'c',
  soldier: 'p',
};

export function placementOf(board: XiangqiBoard): string {
  const rows: string[] = [];
  for (let rank = 10; rank >= 1; rank -= 1) {
    let row = '';
    let empty = 0;
    for (let file = 0; file < 9; file += 1) {
      const piece = board[squareOf(file, rank)];
      if (!piece) {
        empty += 1;
        continue;
      }
      if (empty) {
        row += String(empty);
        empty = 0;
      }
      const code = ROLE_FEN[piece.role];
      row += piece.color === 'red' ? code.toUpperCase() : code;
    }
    if (empty) row += String(empty);
    rows.push(row);
  }
  return rows.join('/');
}

/** Bounds-only parse of a placement: any piece on any point. */
export function parsePlacement(placement: string): XiangqiBoard | null {
  const rows = placement.split('/');
  if (rows.length !== 10) return null;
  const board: XiangqiBoard = {};
  for (let i = 0; i < 10; i += 1) {
    const rank = 10 - i;
    let file = 0;
    for (const ch of rows[i]!) {
      if (ch >= '1' && ch <= '9') {
        file += Number(ch);
        continue;
      }
      const role = FEN_ROLE[ch.toLowerCase()];
      if (!role || file > 8) return null;
      board[squareOf(file, rank)] = { color: ch === ch.toUpperCase() ? 'red' : 'black', role };
      file += 1;
    }
    if (file !== 9) return null;
  }
  return board;
}

function positionKey(board: XiangqiBoard, turn: XiangqiColor): string {
  return `${placementOf(board)} ${turn}`;
}

export type XiangqiRuleKernel = {
  readonly rules: Resolved;
  initial(id: string): XiangqiRuleState;
  status(state: XiangqiRuleState): XiangqiRuleStatus;
  legalMoves(state: XiangqiRuleState): XiangqiMove[];
  isLegal(state: XiangqiRuleState, move: XiangqiMove): boolean;
  apply(state: XiangqiRuleState, move: XiangqiMove): XiangqiRuleState;
  fen(state: XiangqiRuleState): string;
  parseFen(fen: string, id: string): XiangqiRuleState | null;
  ply(state: XiangqiRuleState): number;
  moveKey(move: XiangqiMove): string;
  toUci(move: XiangqiMove): string;
  fromUci(state: XiangqiRuleState, uci: string): XiangqiMove | null;
};

const UCI_MOVE = /^([a-i](?:10|[1-9]))([a-i](?:10|[1-9]))$/;

export function createXiangqiRuleKernel(config: XiangqiRuleConfig = {}): XiangqiRuleKernel {
  const rules = resolveXiangqiRules(config);

  const fromBoard = (
    id: string,
    board: XiangqiBoard,
    turn: XiangqiColor,
    progressClock: number,
    moveNumber: number,
  ): XiangqiRuleState => ({
    id,
    board,
    status: { type: 'playing', turn },
    moveNumber,
    ply: (moveNumber - 1) * 2 + (turn === 'black' ? 1 : 0),
    progressClock,
    positionCounts: { [positionKey(board, turn)]: 1 },
    history: [{ key: positionKey(board, turn), check: false }],
  });

  const legalMoves = (state: XiangqiRuleState): XiangqiMove[] =>
    state.status.type === 'playing' ? legalMovesOn(state.board, state.status.turn, rules) : [];

  const finish = (
    state: XiangqiRuleState,
    winner: XiangqiColor | null,
    reason: XiangqiRuleEndReason,
  ): XiangqiRuleState => ({
    ...state,
    status: { type: 'finished', winner, reason },
  });

  /** The terminal rules, in order of precedence, after `mover` has moved. */
  const adjudicate = (
    state: XiangqiRuleState,
    mover: XiangqiColor,
    captured: boolean,
  ): XiangqiRuleState => {
    const next = otherColor(mover);
    const board = state.board;
    if (rules.royal[next] && findGeneral(board, next) === null)
      return finish(state, mover, 'general-captured');
    if (rules.generalLost === 'wins' && !rules.royal[next] && findGeneral(board, next) === null)
      return finish(state, next, 'general-lost');
    if (rules.bareGeneral === 'wins') {
      for (const color of ['red', 'black'] as const) {
        if (!rules.royal[color]) continue;
        const pieces = ALL_SQUARES.filter((s) => board[s]?.color === color);
        if (pieces.length === 1 && board[pieces[0]!]?.role === 'general')
          return finish(state, color, 'bare-general');
      }
    }
    for (const color of ['red', 'black'] as const) {
      const value = rules.extinction[color];
      if (value === 'none') continue;
      const counted = (s: XiangqiSquare) =>
        board[s]?.color === color &&
        (rules.extinctionCounts === 'all' || board[s]?.role === 'soldier');
      if (ALL_SQUARES.some(counted)) continue;
      return finish(state, value === 'wins' ? color : otherColor(color), 'extinction');
    }
    if (rules.flag) {
      const at = findGeneral(board, mover);
      const reached = at !== null && rules.flag[mover].includes(at);
      if (state.flagPending === next) {
        // Black's reply to red reaching the flag: both reached is a draw.
        return reached ? finish(state, null, 'flag') : finish(state, next, 'flag');
      }
      if (reached) {
        if (rules.flag.timing === 'blackReply' && mover === 'red') {
          const pending: XiangqiRuleState = { ...state, flagPending: mover };
          // If black cannot reach in one move, red has already won.
          const blackCanReach = legalMovesOn(board, 'black', rules).some((m) => {
            const after = boardAfter(board, m, rules).board;
            const g = findGeneral(after, 'black');
            return g !== null && rules.flag!.black.includes(g);
          });
          return blackCanReach ? pending : finish(state, 'red', 'flag');
        }
        return finish(state, mover, 'flag');
      }
    }
    if (!hasLegalMoveOn(board, next, rules)) {
      const inCheck =
        rules.check === 'standard' && rules.royal[next] && generalAttacked(board, next, rules);
      if (inCheck) return finish(state, rules.checkmate === 'win' ? next : mover, 'checkmate');
      if (rules.stalemate === 'loss') return finish(state, mover, 'stalemate');
      if (rules.stalemate === 'win') return finish(state, next, 'stalemate');
      return finish(state, null, 'stalemate');
    }
    if (rules.deadPosition && !ALL_SQUARES.some((s) => board[s] && MOBILE.has(board[s]!.role)))
      return finish(state, stallWinner(board), 'dead-position');
    if (!captured && state.progressClock >= rules.progressClock)
      return finish(state, stallWinner(board), 'progress-clock');
    const key = positionKey(board, next);
    if (rules.repetition !== 'off' && (state.positionCounts[key] ?? 0) >= 3) {
      if (rules.repetition === 'perpetualCheckLoses') {
        // The cycle runs from the first occurrence of this position to now. A
        // side that checked on every one of its moves in it loses; both, or
        // neither, falls through to the stall value. The mover made the last
        // move of the cycle.
        const first = state.history.findIndex((h) => h.key === key);
        const cycle = state.history.slice(first + 1);
        const bySide = (color: XiangqiColor) =>
          cycle.filter((_, i) => (cycle.length - 1 - i) % 2 === (color === mover ? 0 : 1));
        const moverAll = bySide(mover).every((h) => h.check);
        const nextAll = bySide(next).every((h) => h.check);
        if (moverAll && !nextAll) return finish(state, next, 'repetition');
        if (nextAll && !moverAll) return finish(state, mover, 'repetition');
      }
      return finish(state, stallWinner(board), 'repetition');
    }
    return state;
  };

  /** Who a stalled game goes to: nobody, or the side with fewer pieces. */
  const stallWinner = (board: XiangqiBoard): XiangqiColor | null => {
    if (rules.stall !== 'fewerPieces') return null;
    let red = 0;
    let black = 0;
    for (const s of ALL_SQUARES) {
      const piece = board[s];
      if (!piece) continue;
      if (piece.color === 'red') red += 1;
      else black += 1;
    }
    return red < black ? 'red' : black < red ? 'black' : null;
  };

  return {
    rules,
    initial: (id) => fromBoard(id, config.startBoard ?? createInitialXiangqiBoard(), 'red', 0, 1),
    status: (state) => state.status,
    legalMoves,
    isLegal: (state, move) => {
      if (state.status.type !== 'playing') return false;
      const piece = state.board[move.from];
      if (!piece || piece.color !== state.status.turn) return false;
      if (!pseudoMovesFrom(state.board, move.from, rules).includes(move.to)) return false;
      if (!isLegalOn(state.board, state.status.turn, move, rules)) return false;
      if (rules.mustCapture && state.board[move.to] === undefined) {
        return !legalMovesOn(state.board, state.status.turn, rules).some(
          (m) => state.board[m.to] !== undefined,
        );
      }
      return true;
    },
    apply: (state, move) => {
      if (state.status.type !== 'playing') throw new Error('game is over');
      const mover = state.status.turn;
      const { board, captured } = boardAfter(state.board, move, rules);
      const next = otherColor(mover);
      const key = positionKey(board, next);
      const counts = captured
        ? { [key]: 1 }
        : { ...state.positionCounts, [key]: (state.positionCounts[key] ?? 0) + 1 };
      const check =
        rules.check === 'standard' &&
        rules.royal[next] &&
        (generalAttacked(board, next, rules) ||
          (rules.repetitionCheck === 'lethal' && canRemoveGeneral(board, mover, next, rules)));
      const entry = { key, check };
      const history = captured ? [entry] : [...state.history, entry];
      const moved: XiangqiRuleState = {
        ...state,
        board,
        status: { type: 'playing', turn: next },
        moveNumber: mover === 'black' ? state.moveNumber + 1 : state.moveNumber,
        ply: state.ply + 1,
        progressClock: captured ? 0 : state.progressClock + 1,
        lastMove: move,
        positionCounts: counts,
        history,
      };
      return adjudicate(moved, mover, captured);
    },
    fen: (state) => {
      const turn = state.status.type === 'playing' && state.status.turn === 'black' ? 'b' : 'w';
      return `${placementOf(state.board)} ${turn} - - ${state.progressClock} ${state.moveNumber}`;
    },
    parseFen: (fen, id) => {
      const fields = fen.trim().split(/\s+/);
      const board = parsePlacement(fields[0] ?? '');
      if (!board) return null;
      const turn: XiangqiColor = fields[1] === 'b' ? 'black' : 'red';
      const progress = Number(fields[4] ?? 0);
      const moveNumber = Number(fields[5] ?? 1);
      if (!Number.isFinite(progress) || !Number.isFinite(moveNumber) || moveNumber < 1) return null;
      return fromBoard(id, board, turn, progress, moveNumber);
    },
    ply: (state) => state.ply,
    moveKey: (move) => `${move.from}${move.to}`,
    toUci: (move) => `${move.from}${move.to}`,
    fromUci: (_state, uci) => {
      const m = UCI_MOVE.exec(uci);
      return m ? { from: m[1] as XiangqiSquare, to: m[2] as XiangqiSquare } : null;
    },
  };
}

/** A start array from a map of squares to pieces, for hordes and shuffles. */
export function boardFrom(pieces: Readonly<Record<string, XiangqiPiece>>): XiangqiBoard {
  const board: XiangqiBoard = {};
  for (const [square, piece] of Object.entries(pieces)) board[square as XiangqiSquare] = piece;
  return board;
}
