// Perpetual-chase classifier for standard xiangqi under the WXF rules
// (World Xiangqi Federation, 2018 rules, sections 19 and 20).
//
// A chase (WXF 19.3) is a move that threatens to capture an enemy piece other
// than the general on the next move. Judged at a three-fold repetition: a side
// whose every move in the repeated cycle chased the same enemy piece is a
// perpetual chaser. The repetition verdict that uses this lives in
// variants-xiangqi-standard.ts (xiangqiRepetitionLoss).
//
// What counts, following the WXF text where the engines differ:
//   - Generals and soldiers never chase (20.9). The general and an uncrossed
//     soldier are never chased; a crossed soldier is (19.3).
//   - The threat must be a legal capture: a pinned attacker does not chase.
//   - A target with a real protector is not chased (20.6). A protector counts
//     only if it could legally recapture after the capture, so a pinned or
//     "fake" root does not protect (20.6, diagrams 39-41).
//   - A horse or cannon threatening a chariot chases even a protected chariot
//     (20.6), as does an advisor or elephant threatening a chariot, horse or
//     cannon. Both engines below apply the second clause too.
//   - Two pieces of the same type threatening each other do not chase, unless
//     the threatened one cannot legally capture back, such as a pinned piece or
//     a horse with a blocked leg (20.7).
//   - Only a NEW threat is a chase: a threat (attacker, target) that did not
//     exist before the move. A chariot sliding along a line that already
//     attacked a piece does not chase it again; a second piece joining or
//     taking over the attack does (20.5: two pieces on one target is a chase).
//   - A side chases perpetually only if one physical target is chased on every
//     one of its moves in the cycle; one piece chasing two targets in turn is a
//     draw (20.4).
//
// Design after Fairy-Stockfish's AXF chasing rule (Position::chased in
// src/position.cpp, GPL-3.0, https://github.com/fairy-stockfish/Fairy-Stockfish)
// and Pikafish's detect_chases (GPL-3.0): physical piece identities are tracked
// through the cycle, and each side's chased targets are intersected over its
// own moves. This module is a fresh implementation of those ideas on
// Mistboard's board type, not a copy of either source.

import {
  coordOf,
  squareOf,
  type XiangqiBoard,
  type XiangqiColor,
  type XiangqiMove,
  type XiangqiPieceRole,
  type XiangqiSquare,
} from './variants-xiangqi.js';

type Piece = { color: XiangqiColor; role: XiangqiPieceRole };
type Grid = Array<Piece | undefined>;

const x = (s: number): number => s % 9;
const y = (s: number): number => Math.floor(s / 9);
const toIndex = (square: XiangqiSquare): number => {
  const { file, rank } = coordOf(square);
  return (rank - 1) * 9 + file;
};
const toSquare = (s: number): XiangqiSquare => squareOf(x(s), y(s) + 1);

function grid(board: XiangqiBoard): Grid {
  const out: Grid = Array(90).fill(undefined);
  for (const [square, piece] of Object.entries(board)) {
    if (piece) out[toIndex(square as XiangqiSquare)] = { color: piece.color, role: piece.role };
  }
  return out;
}

function inPalace(color: XiangqiColor, s: number): boolean {
  return x(s) >= 3 && x(s) <= 5 && (color === 'red' ? y(s) <= 2 : y(s) >= 7);
}

function ownHalf(color: XiangqiColor, s: number): boolean {
  return color === 'red' ? y(s) <= 4 : y(s) >= 5;
}

/** Pieces strictly between two points on one file or rank; -1 off-line. */
function between(board: Grid, from: number, to: number): number {
  if (from === to || (x(from) !== x(to) && y(from) !== y(to))) return -1;
  const step = Math.sign(x(to) - x(from)) + 9 * Math.sign(y(to) - y(from));
  let count = 0;
  for (let s = from + step; s !== to; s += step) if (board[s]) count++;
  return count;
}

/** Could the piece on `from` move to (or capture on) `to`, ignoring check? */
function reaches(board: Grid, from: number, to: number): boolean {
  const p = board[from];
  if (!p || from === to) return false;
  const dx = x(to) - x(from);
  const dy = y(to) - y(from);
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  switch (p.role) {
    case 'general':
      return ax + ay === 1 && inPalace(p.color, to);
    case 'advisor':
      return ax === 1 && ay === 1 && inPalace(p.color, to);
    case 'elephant':
      return ax === 2 && ay === 2 && ownHalf(p.color, to) && !board[from + dx / 2 + 9 * (dy / 2)];
    case 'horse':
      return (
        ((ax === 2 && ay === 1) || (ax === 1 && ay === 2)) &&
        !board[from + (ax === 2 ? Math.sign(dx) : 9 * Math.sign(dy))]
      );
    case 'chariot':
      return between(board, from, to) === 0;
    case 'cannon':
      return between(board, from, to) === (board[to] ? 1 : 0);
    case 'soldier': {
      const forward = p.color === 'red' ? 1 : -1;
      return (dx === 0 && dy === forward) || (dy === 0 && ax === 1 && !ownHalf(p.color, from));
    }
  }
}

function generalOf(board: Grid, color: XiangqiColor): number {
  return board.findIndex((p) => p?.color === color && p.role === 'general');
}

/** Is `color`'s general attacked, counting the generals facing on an open file? */
function inCheck(board: Grid, color: XiangqiColor): boolean {
  const general = generalOf(board, color);
  if (general < 0) return true;
  return board.some(
    (p, s) =>
      p !== undefined &&
      p.color !== color &&
      (p.role === 'general'
        ? x(s) === x(general) && between(board, s, general) === 0
        : reaches(board, s, general)),
  );
}

function relocate(board: Grid, from: number, to: number): Grid {
  const next = [...board];
  next[to] = next[from];
  next[from] = undefined;
  return next;
}

/** A legal capture of a non-general enemy piece. */
function legalCapture(board: Grid, from: number, to: number): boolean {
  const p = board[from];
  const victim = board[to];
  return (
    p !== undefined &&
    victim !== undefined &&
    victim.role !== 'general' &&
    p.color !== victim.color &&
    reaches(board, from, to) &&
    !inCheck(relocate(board, from, to), p.color)
  );
}

const STRONGER: Partial<Record<XiangqiPieceRole, ReadonlySet<XiangqiPieceRole>>> = {
  horse: new Set(['chariot']),
  cannon: new Set(['chariot']),
  advisor: new Set(['chariot', 'horse', 'cannon']),
  elephant: new Set(['chariot', 'horse', 'cannon']),
};

/** Would `attacker` capturing `target` be a chase threat in this position? */
function threatens(board: Grid, attacker: number, target: number): boolean {
  const p = board[attacker];
  const victim = board[target];
  if (!p || !victim || p.color === victim.color) return false;
  if (p.role === 'general' || p.role === 'soldier') return false;
  if (victim.role === 'general') return false;
  if (victim.role === 'soldier' && ownHalf(victim.color, target)) return false;
  if (!legalCapture(board, attacker, target)) return false;
  if (STRONGER[p.role]?.has(victim.role)) return true;
  // Same type: no chase while the target could take the attacker back.
  if (p.role === victim.role && legalCapture(board, target, attacker)) return false;
  // A real root: some defender could legally recapture after the capture.
  const captured = relocate(board, attacker, target);
  return !captured.some(
    (d, s) => d !== undefined && d.color === victim.color && legalCapture(captured, s, target),
  );
}

/** Each threat as "attackerId>targetId" for the side `actor`. */
function threats(
  board: Grid,
  ids: ReadonlyMap<number, string>,
  actor: XiangqiColor,
): Map<string, string> {
  const out = new Map<string, string>();
  for (let a = 0; a < 90; a++) {
    if (board[a]?.color !== actor) continue;
    for (let t = 0; t < 90; t++) {
      if (board[t]?.color !== actor && board[t] && threatens(board, a, t)) {
        const target = ids.get(t)!;
        out.set(`${ids.get(a)}>${target}`, target);
      }
    }
  }
  return out;
}

/** A position in a repetition cycle, with each piece's physical identity. */
export type XiangqiChasePosition = { board: XiangqiBoard; ids: ReadonlyMap<number, string> };

export function xiangqiChaseStart(board: XiangqiBoard): XiangqiChasePosition {
  const ids = new Map<number, string>();
  for (const square of Object.keys(board)) {
    if (board[square as XiangqiSquare]) ids.set(toIndex(square as XiangqiSquare), square);
  }
  return { board, ids };
}

export function xiangqiChaseNext(
  prior: XiangqiChasePosition,
  board: XiangqiBoard,
  move: XiangqiMove,
): XiangqiChasePosition {
  const from = toIndex(move.from);
  const to = toIndex(move.to);
  const id = prior.ids.get(from);
  if (!id) throw new Error('xiangqi chase: moved piece has no identity');
  const ids = new Map(prior.ids);
  ids.delete(from);
  ids.delete(to);
  ids.set(to, id);
  return { board, ids };
}

/** Physical identities of the enemy pieces `actor`'s move newly chased. */
export function xiangqiNewChaseTargets(
  before: XiangqiChasePosition,
  after: XiangqiChasePosition,
  actor: XiangqiColor,
): Set<string> {
  const old = threats(grid(before.board), before.ids, actor);
  const now = threats(grid(after.board), after.ids, actor);
  const out = new Set<string>();
  for (const [pair, target] of now) if (!old.has(pair)) out.add(target);
  return out;
}

/** The current points of the enemy pieces `actor` threatens to win (for tests and tools). */
export function xiangqiChaseThreatTargets(
  board: XiangqiBoard,
  actor: XiangqiColor,
): Set<XiangqiSquare> {
  const g = grid(board);
  const out = new Set<XiangqiSquare>();
  for (let a = 0; a < 90; a++) {
    if (g[a]?.color !== actor) continue;
    for (let t = 0; t < 90; t++) if (threatens(g, a, t)) out.add(toSquare(t));
  }
  return out;
}

/**
 * Which side chased one enemy piece on every one of its moves in the cycle.
 * `positions[0]` is the first occurrence of the repeated position and
 * `positions[i]` the position after `movers[i - 1]` moved. Returns the colours
 * that chased perpetually (none, one or both).
 */
export function xiangqiPerpetualChasers(
  positions: readonly XiangqiChasePosition[],
  movers: readonly XiangqiColor[],
): Set<XiangqiColor> {
  if (positions.length !== movers.length + 1) throw new Error('xiangqi chase: bad interval');
  const common: Partial<Record<XiangqiColor, Set<string>>> = {};
  for (let i = 0; i < movers.length; i++) {
    const actor = movers[i]!;
    const prior = common[actor];
    if (prior && prior.size === 0) continue;
    const chased = xiangqiNewChaseTargets(positions[i]!, positions[i + 1]!, actor);
    common[actor] = prior ? new Set([...prior].filter((id) => chased.has(id))) : chased;
  }
  const out = new Set<XiangqiColor>();
  for (const color of ['red', 'black'] as const) if (common[color]?.size) out.add(color);
  return out;
}
