// Fast mutable Go board for the Go bot's playouts (#1231, slice 2). Internal
// to the bot: not exported from the package index.
//
// The rules kernel (variants-go.ts) is immutable and enforces positional
// superko, which costs about 18 microseconds a move; a playout needs well
// under one. This board mutates in place on flat typed arrays with a border
// ring: a padded (size + 2)^2 grid where cell 0 is the bottom-left border
// corner, so every interior point has four in-range neighbours. Groups are
// circular linked lists with a head per stone. Liberties are pseudo-liberties
// (one entry per stone-empty adjacency) kept as a count, a sum and a sum of
// squares, which makes "exactly one real liberty" an O(1) test: all entries
// are the same point exactly when sum^2 == count * sumsq. Only simple ko is
// enforced here; superko is the kernel's (and the search's hash check's) job.
// The differential test in go-playout-board.test.ts holds this board to the
// kernel's legal sets, captures and area scores.

import type { GoBoardSize, GoState } from './variants-go.js';

export const EMPTY = 0;
export const BLACK = 1;
export const WHITE = 2;
export const BORDER = 3;
/** Padded index standing for a pass. */
export const PASS = -1;

const MAX_WIDTH = 21;
const MAX_CELLS = MAX_WIDTH * MAX_WIDTH;

/** Seeded mulberry32; every random choice in the bot goes through one. */
export class GoRng {
  private a: number;
  constructor(seed: number) {
    this.a = seed >>> 0;
  }
  nextU32(): number {
    this.a = (this.a + 0x6d2b79f5) | 0;
    let t = Math.imul(this.a ^ (this.a >>> 15), 1 | this.a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  }
  /** Uniform in [0, 1). */
  next(): number {
    return this.nextU32() / 4294967296;
  }
  /** Uniform integer in [0, n). */
  int(n: number): number {
    return Math.floor(this.next() * n);
  }
}

// The kernel's Zobrist table (variants-go.ts: mulberry32 from 0x12319a1d,
// index (colour - 1) * 361 + point), copied onto padded cells per size, so
// this board's hash equals GoState.hash and its keys match GoState.history.
const KERNEL_ZOB_HI = new Int32Array(2 * 361);
const KERNEL_ZOB_LO = new Int32Array(2 * 361);
{
  const rng = new GoRng(0x12319a1d);
  for (let i = 0; i < 2 * 361; i += 1) {
    KERNEL_ZOB_HI[i] = rng.nextU32() | 0;
    KERNEL_ZOB_LO[i] = rng.nextU32() | 0;
  }
}

/** 53-bit Map key of a 64-bit hash (as the kernel builds its own). */
export function goHashKey(hi: number, lo: number): number {
  return (hi >>> 11) * 4294967296 + (lo >>> 0);
}

export type GoPadGeometry = {
  readonly size: number;
  readonly width: number;
  readonly cells: number;
  /** Kernel point -> padded index. */
  readonly toPad: Int16Array;
  /** Padded index -> kernel point, -1 on the border. */
  readonly toPoint: Int16Array;
  /** 0-based distance to the nearest edge per padded index (-1 on the border). */
  readonly line: Int8Array;
  /** Zobrist halves at (colour - 1) * MAX_CELLS + padded index. */
  readonly zobHi: Int32Array;
  readonly zobLo: Int32Array;
};

const PAD_GEOMETRIES = new Map<number, GoPadGeometry>();

export function goPadGeometry(size: number): GoPadGeometry {
  const cached = PAD_GEOMETRIES.get(size);
  if (cached) return cached;
  const width = size + 2;
  const cells = width * width;
  const toPad = new Int16Array(size * size);
  const toPoint = new Int16Array(cells).fill(-1);
  const line = new Int8Array(cells).fill(-1);
  const zobHi = new Int32Array(2 * MAX_CELLS);
  const zobLo = new Int32Array(2 * MAX_CELLS);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const pad = (y + 1) * width + x + 1;
      toPad[y * size + x] = pad;
      toPoint[pad] = y * size + x;
      line[pad] = Math.min(x, y, size - 1 - x, size - 1 - y);
      for (let c = 0; c < 2; c += 1) {
        zobHi[c * MAX_CELLS + pad] = KERNEL_ZOB_HI[c * 361 + y * size + x];
        zobLo[c * MAX_CELLS + pad] = KERNEL_ZOB_LO[c * 361 + y * size + x];
      }
    }
  }
  const geo = { size, width, cells, toPad, toPoint, line, zobHi, zobLo };
  PAD_GEOMETRIES.set(size, geo);
  return geo;
}

export class GoPlayoutBoard {
  readonly size: number;
  readonly width: number;
  readonly geo: GoPadGeometry;
  private readonly zobHi: Int32Array;
  private readonly zobLo: Int32Array;
  readonly cells: Uint8Array;
  /** Group head per stone. */
  readonly head: Int16Array;
  /** Next stone of the same group (circular). */
  readonly link: Int16Array;
  /** Per head: stone count, pseudo-liberty count, sum and sum of squares. */
  readonly stones: Int16Array;
  readonly libs: Int32Array;
  readonly libSum: Int32Array;
  readonly libSq: Int32Array;
  /** The empty interior points as an unordered set with positions. */
  readonly empties: Int16Array;
  readonly emptyAt: Int16Array;
  emptyCount = 0;
  turn = BLACK;
  /** The point the side to move may not retake (simple ko), or 0. */
  ko = 0;
  passes = 0;
  hashHi = 0;
  hashLo = 0;
  last = PASS;
  last2 = PASS;
  plies = 0;
  /** Stones captured by the last placement. */
  readonly captures: Int16Array;
  captureCount = 0;
  /** Size of the group built by the last libertiesAfter call that did not hit its limit. */
  groupSizeAfter = 0;
  private readonly mark: Int32Array;
  private stamp = 0;
  private readonly stack: Int16Array;
  private readonly dirs: readonly [number, number, number, number];

  constructor(size: number) {
    this.size = size;
    const geo = goPadGeometry(size);
    this.geo = geo;
    this.zobHi = geo.zobHi;
    this.zobLo = geo.zobLo;
    this.width = geo.width;
    const n = geo.cells;
    this.cells = new Uint8Array(n).fill(BORDER);
    this.head = new Int16Array(n);
    this.link = new Int16Array(n);
    this.stones = new Int16Array(n);
    this.libs = new Int32Array(n);
    this.libSum = new Int32Array(n);
    this.libSq = new Int32Array(n);
    this.empties = new Int16Array(size * size);
    this.emptyAt = new Int16Array(n);
    this.captures = new Int16Array(size * size);
    this.mark = new Int32Array(n);
    this.stack = new Int16Array(n);
    this.dirs = [-1, 1, -geo.width, geo.width];
    for (let i = 0; i < geo.toPad.length; i += 1) {
      const p = geo.toPad[i];
      this.cells[p] = EMPTY;
      this.empties[this.emptyCount] = p;
      this.emptyAt[p] = this.emptyCount++;
    }
  }

  /** The kernel state's board, side to move and pass count. Ko starts clear:
   * the kernel's own legal list is authoritative at the root. */
  static fromState(state: GoState): GoPlayoutBoard {
    const board = new GoPlayoutBoard(state.size);
    board.load(state);
    return board;
  }

  load(state: GoState): void {
    const geo = this.geo;
    const cells = this.cells;
    this.emptyCount = 0;
    for (let i = 0; i < geo.toPad.length; i += 1) {
      const p = geo.toPad[i];
      const color = state.board[i];
      cells[p] = color === 'black' ? BLACK : color === 'white' ? WHITE : EMPTY;
      if (cells[p] === EMPTY) {
        this.empties[this.emptyCount] = p;
        this.emptyAt[p] = this.emptyCount++;
      }
    }
    this.rebuildGroups();
    this.turn = state.turn === 'black' ? BLACK : WHITE;
    this.passes = state.consecutivePasses;
    this.ko = 0;
    this.plies = 0;
    this.captureCount = 0;
    const moves = state.moves;
    const m1 = moves[moves.length - 1];
    const m2 = moves[moves.length - 2];
    this.last = m1 && m1.type === 'place' ? geo.toPad[m1.point] : PASS;
    this.last2 = m2 && m2.type === 'place' ? geo.toPad[m2.point] : PASS;
  }

  private rebuildGroups(): void {
    const { cells, head, link, stones, libs, libSum, libSq, stack } = this;
    const stamp = ++this.stamp;
    const mark = this.mark;
    let hi = 0;
    let lo = 0;
    const toPad = this.geo.toPad;
    for (let i = 0; i < toPad.length; i += 1) {
      const p = toPad[i];
      const color = cells[p];
      if (color === EMPTY) continue;
      const z = (color - 1) * MAX_CELLS + p;
      hi ^= this.zobHi[z];
      lo ^= this.zobLo[z];
      if (mark[p] === stamp) continue;
      // Flood the group, linking stones as they are found.
      let top = 0;
      stack[top++] = p;
      mark[p] = stamp;
      let prev = p;
      let count = 0;
      let lc = 0;
      let ls = 0;
      let lq = 0;
      while (top > 0) {
        const q = stack[--top];
        head[q] = p;
        link[prev] = q;
        prev = q;
        count += 1;
        for (let k = 0; k < 4; k += 1) {
          const r = q + this.dirs[k];
          const v = cells[r];
          if (v === EMPTY) {
            lc += 1;
            ls += r;
            lq += r * r;
          } else if (v === color && mark[r] !== stamp) {
            mark[r] = stamp;
            stack[top++] = r;
          }
        }
      }
      link[prev] = p;
      stones[p] = count;
      libs[p] = lc;
      libSum[p] = ls;
      libSq[p] = lq;
    }
    this.hashHi = hi;
    this.hashLo = lo;
  }

  copyFrom(src: GoPlayoutBoard): void {
    this.cells.set(src.cells);
    this.head.set(src.head);
    this.link.set(src.link);
    this.stones.set(src.stones);
    this.libs.set(src.libs);
    this.libSum.set(src.libSum);
    this.libSq.set(src.libSq);
    this.empties.set(src.empties);
    this.emptyAt.set(src.emptyAt);
    this.emptyCount = src.emptyCount;
    this.turn = src.turn;
    this.ko = src.ko;
    this.passes = src.passes;
    this.hashHi = src.hashHi;
    this.hashLo = src.hashLo;
    this.last = src.last;
    this.last2 = src.last2;
    this.plies = src.plies;
    this.captureCount = 0;
  }

  clone(): GoPlayoutBoard {
    const board = new GoPlayoutBoard(this.size);
    board.copyFrom(this);
    return board;
  }

  hashKey(): number {
    return goHashKey(this.hashHi, this.hashLo);
  }

  /** Exactly one real liberty. */
  inAtari(g: number): boolean {
    const n = this.libs[g];
    const s = this.libSum[g];
    return n > 0 && n * this.libSq[g] === s * s;
  }

  /** The liberty of a group in atari. */
  atariLib(g: number): number {
    return this.libSum[g] / this.libs[g];
  }

  /** A placement at empty `p` by `c` that would leave its group without
   * liberties and capture nothing. */
  isSuicide(p: number, c: number): boolean {
    const cells = this.cells;
    for (let k = 0; k < 4; k += 1) {
      const q = p + this.dirs[k];
      const v = cells[q];
      if (v === EMPTY) return false;
      if (v === BORDER) continue;
      const atari = this.inAtari(this.head[q]);
      if (v === c ? !atari : atari) return false;
    }
    return true;
  }

  /** Legal for the side to move under simple ko. */
  isLegal(p: number): boolean {
    return this.cells[p] === EMPTY && p !== this.ko && !this.isSuicide(p, this.turn);
  }

  /** Every orthogonal neighbour is `c` or the edge, and at most one diagonal
   * (none on the edge) is the opponent's: a point a playout never fills. */
  isEyeish(p: number, c: number): boolean {
    const cells = this.cells;
    const w = this.width;
    if (cells[p] !== EMPTY) return false;
    for (let k = 0; k < 4; k += 1) {
      const v = cells[p + this.dirs[k]];
      if (v !== c && v !== BORDER) return false;
    }
    const o = 3 - c;
    let bad = 0;
    let edge = 0;
    let v = cells[p - w - 1];
    if (v === BORDER) edge = 1;
    else if (v === o) bad += 1;
    v = cells[p - w + 1];
    if (v === BORDER) edge = 1;
    else if (v === o) bad += 1;
    v = cells[p + w - 1];
    if (v === BORDER) edge = 1;
    else if (v === o) bad += 1;
    v = cells[p + w + 1];
    if (v === BORDER) edge = 1;
    else if (v === o) bad += 1;
    // Interior: one enemy diagonal allowed. Edge or corner: none. The border
    // counts as one bad diagonal however many of them are off the board (an
    // edge point has two, a corner three); counting each one made every edge
    // and corner eye fillable, so playouts filled them and killed living groups.
    return bad + edge < 2;
  }

  /** Real liberties of the group `c` would form at empty `p`, counting the
   * stones it captures, capped at `limit`. Sets groupSizeAfter when under. */
  libertiesAfter(p: number, c: number, limit: number): number {
    const { cells, head, link, mark } = this;
    const dirs = this.dirs;
    const o = 3 - c;
    const stamp = ++this.stamp;
    mark[p] = stamp;
    let count = 0;
    let cap0 = -1;
    let cap1 = -1;
    let cap2 = -1;
    let cap3 = -1;
    for (let k = 0; k < 4; k += 1) {
      const q = p + dirs[k];
      const v = cells[q];
      if (v === EMPTY) {
        if (mark[q] !== stamp) {
          mark[q] = stamp;
          count += 1;
          if (count >= limit) return limit;
        }
      } else if (v === o) {
        const g = head[q];
        if (this.inAtari(g)) {
          if (cap0 < 0) cap0 = g;
          else if (cap1 < 0 && g !== cap0) cap1 = g;
          else if (cap2 < 0 && g !== cap0 && g !== cap1) cap2 = g;
          else if (g !== cap0 && g !== cap1 && g !== cap2) cap3 = g;
          if (mark[q] !== stamp) {
            mark[q] = stamp;
            count += 1;
            if (count >= limit) return limit;
          }
        }
      }
    }
    let size = 1;
    for (let k = 0; k < 4; k += 1) {
      const q = p + dirs[k];
      if (cells[q] !== c) continue;
      const g = head[q];
      // Stone heads are never liberties, so the mark doubles as "group seen".
      if (mark[g] === stamp) continue;
      mark[g] = stamp;
      size += this.stones[g];
      let s = g;
      do {
        for (let j = 0; j < 4; j += 1) {
          const r = s + dirs[j];
          const v = cells[r];
          if (mark[r] === stamp) continue;
          if (v === EMPTY) {
            mark[r] = stamp;
            count += 1;
            if (count >= limit) return limit;
          } else if (v === o && cap0 >= 0) {
            const h = head[r];
            if (h === cap0 || h === cap1 || h === cap2 || h === cap3) {
              mark[r] = stamp;
              count += 1;
              if (count >= limit) return limit;
            }
          }
        }
        s = link[s];
      } while (s !== g);
    }
    this.groupSizeAfter = size;
    return count;
  }

  /** Hash key of the position after `c` plays at empty `p` (captures applied). */
  hashKeyAfter(p: number, c: number): number {
    const { cells, head, link } = this;
    const o = 3 - c;
    const zc = (c - 1) * MAX_CELLS;
    const zo = (o - 1) * MAX_CELLS;
    let hi = this.hashHi ^ this.zobHi[zc + p];
    let lo = this.hashLo ^ this.zobLo[zc + p];
    let seen0 = -1;
    let seen1 = -1;
    let seen2 = -1;
    for (let k = 0; k < 4; k += 1) {
      const q = p + this.dirs[k];
      if (cells[q] !== o) continue;
      const g = head[q];
      if (g === seen0 || g === seen1 || g === seen2 || !this.inAtari(g)) continue;
      if (seen0 < 0) seen0 = g;
      else if (seen1 < 0) seen1 = g;
      else seen2 = g;
      let s = g;
      do {
        hi ^= this.zobHi[zo + s];
        lo ^= this.zobLo[zo + s];
        s = link[s];
      } while (s !== g);
    }
    return goHashKey(hi, lo);
  }

  private removeEmpty(p: number): void {
    const i = this.emptyAt[p];
    const lastP = this.empties[--this.emptyCount];
    this.empties[i] = lastP;
    this.emptyAt[lastP] = i;
  }

  private addEmpty(p: number): void {
    this.empties[this.emptyCount] = p;
    this.emptyAt[p] = this.emptyCount++;
  }

  /** Swap two slots of the empty set (the playout sampler reorders it). */
  swapEmptySlots(i: number, j: number): void {
    const a = this.empties[i];
    const b = this.empties[j];
    this.empties[i] = b;
    this.empties[j] = a;
    this.emptyAt[b] = i;
    this.emptyAt[a] = j;
  }

  private merge(a: number, b: number): void {
    const { head, link, stones } = this;
    if (stones[a] < stones[b]) {
      const t = a;
      a = b;
      b = t;
    }
    let s = b;
    do {
      head[s] = a;
      s = link[s];
    } while (s !== b);
    const t = link[a];
    link[a] = link[b];
    link[b] = t;
    stones[a] += stones[b];
    this.libs[a] += this.libs[b];
    this.libSum[a] += this.libSum[b];
    this.libSq[a] += this.libSq[b];
  }

  private removeGroup(g: number): void {
    const { cells, head, link } = this;
    const dirs = this.dirs;
    const color = cells[g];
    const z = (color - 1) * MAX_CELLS;
    let s = g;
    do {
      cells[s] = EMPTY;
      this.addEmpty(s);
      this.hashHi ^= this.zobHi[z + s];
      this.hashLo ^= this.zobLo[z + s];
      this.captures[this.captureCount++] = s;
      s = link[s];
    } while (s !== g);
    s = g;
    do {
      for (let k = 0; k < 4; k += 1) {
        const r = s + dirs[k];
        const v = cells[r];
        if (v === BLACK || v === WHITE) {
          const h = head[r];
          this.libs[h] += 1;
          this.libSum[h] += s;
          this.libSq[h] += s * s;
        }
      }
      s = link[s];
    } while (s !== g);
  }

  /** Place for the side to move. The caller has checked isLegal. */
  play(p: number): void {
    const { cells, head, libs, libSum, libSq } = this;
    const dirs = this.dirs;
    const c = this.turn;
    const o = 3 - c;
    this.removeEmpty(p);
    cells[p] = c;
    head[p] = p;
    this.link[p] = p;
    this.stones[p] = 1;
    libs[p] = 0;
    libSum[p] = 0;
    libSq[p] = 0;
    const z = (c - 1) * MAX_CELLS + p;
    this.hashHi ^= this.zobHi[z];
    this.hashLo ^= this.zobLo[z];
    const pp = p * p;
    for (let k = 0; k < 4; k += 1) {
      const q = p + dirs[k];
      const v = cells[q];
      if (v === EMPTY) {
        libs[p] += 1;
        libSum[p] += q;
        libSq[p] += q * q;
      } else if (v !== BORDER) {
        const g = head[q];
        libs[g] -= 1;
        libSum[g] -= p;
        libSq[g] -= pp;
      }
    }
    for (let k = 0; k < 4; k += 1) {
      const q = p + dirs[k];
      if (cells[q] === c && head[q] !== head[p]) this.merge(head[p], head[q]);
    }
    this.captureCount = 0;
    for (let k = 0; k < 4; k += 1) {
      const q = p + dirs[k];
      if (cells[q] === o && libs[head[q]] === 0) this.removeGroup(head[q]);
    }
    const h = head[p];
    this.ko =
      this.captureCount === 1 && this.stones[h] === 1 && libs[h] === 1 ? this.captures[0] : 0;
    this.turn = o;
    this.passes = 0;
    this.last2 = this.last;
    this.last = p;
    this.plies += 1;
  }

  pass(): void {
    this.passes += 1;
    this.ko = 0;
    this.turn = 3 - this.turn;
    this.last2 = this.last;
    this.last = PASS;
    this.plies += 1;
    this.captureCount = 0;
  }

  /** Chinese area (stones plus empty regions bordered by one colour only),
   * black minus white, with no dead-stone removal. Optionally writes each
   * padded point's owner: 1 black, -1 white, 0 neither. */
  areaScore(owners: Int8Array | null): number {
    const { cells, mark, stack } = this;
    const dirs = this.dirs;
    const toPad = this.geo.toPad;
    const stamp = ++this.stamp;
    let black = 0;
    let white = 0;
    for (let i = 0; i < toPad.length; i += 1) {
      const p = toPad[i];
      const v = cells[p];
      if (v === BLACK) {
        black += 1;
        if (owners) owners[p] = 1;
        continue;
      }
      if (v === WHITE) {
        white += 1;
        if (owners) owners[p] = -1;
        continue;
      }
      if (mark[p] === stamp) continue;
      // Flood the region; the stack keeps every point of it for the owner pass.
      let borders = 0;
      let top = 0;
      let read = 0;
      stack[top++] = p;
      mark[p] = stamp;
      while (read < top) {
        const q = stack[read++];
        for (let k = 0; k < 4; k += 1) {
          const r = q + dirs[k];
          const u = cells[r];
          if (u === EMPTY) {
            if (mark[r] !== stamp) {
              mark[r] = stamp;
              stack[top++] = r;
            }
          } else if (u !== BORDER) borders |= u;
        }
      }
      const owner = borders === BLACK ? 1 : borders === WHITE ? -1 : 0;
      if (owner === 1) black += top;
      else if (owner === -1) white += top;
      if (owners) for (let j = 0; j < top; j += 1) owners[stack[j]] = owner;
    }
    return black - white;
  }

  /** 3x3 neighbourhood code: two bits per neighbour (cell values 0-3). */
  pattern3(p: number): number {
    const c = this.cells;
    const w = this.width;
    return (
      c[p - w - 1] |
      (c[p - w] << 2) |
      (c[p - w + 1] << 4) |
      (c[p - 1] << 6) |
      (c[p + 1] << 8) |
      (c[p + w - 1] << 10) |
      (c[p + w] << 12) |
      (c[p + w + 1] << 14)
    );
  }

  neighbours(): readonly [number, number, number, number] {
    return this.dirs;
  }
}

// ---- Playout policy ----

/** How a playout picks moves. The default is the bot's; the others exist so
 * a test can plant a broken policy or a plain random player. */
export type GoPlayoutPolicy = {
  /** Never fill one's own single-point eye. */
  readonly avoidOwnEyes: boolean;
  /** Probability of answering the last move's ataris (capture, escape). */
  readonly tactics: number;
  /** Probability of a 3x3 pattern move next to the last move. */
  readonly patterns: number;
  /** Probability of refusing a random move that puts its own group in atari. */
  readonly selfAtariReject: number;
};

export const GO_DEFAULT_PLAYOUT_POLICY: GoPlayoutPolicy = {
  avoidOwnEyes: true,
  tactics: 0.9,
  patterns: 0.95,
  selfAtariReject: 0.9,
};

/** Uniform random legal play that never fills its own eyes. */
export const GO_RANDOM_PLAYOUT_POLICY: GoPlayoutPolicy = {
  avoidOwnEyes: true,
  tactics: 0,
  patterns: 0,
  selfAtariReject: 0,
};

// MoGo-style 3x3 shapes as michi (Petr Baudis, MIT) lists them. X and O are
// the two colours, '.' empty, ' ' off the board, '?' anything, 'x' anything
// but X, 'o' anything but O. The centre is the candidate point. Expanded
// over the eight symmetries and the colour swap into a 65,536-entry table.
const PATTERN_SOURCES: readonly (readonly [string, string, string])[] = [
  ['XOX', '...', '???'], // hane: enclosing hane
  ['XO.', '...', '?.?'], // hane: non-cutting hane
  ['XO?', 'X..', 'x.?'], // hane: magari
  ['.O.', 'X..', '...'], // generic: katatsuke or diagonal attachment
  ['XO?', 'O.o', '?o?'], // cut1: unprotected cut
  ['XO?', 'O.X', '???'], // cut1: peeped cut
  ['?X?', 'O.O', 'ooo'], // cut2
  ['OX?', 'o.O', '???'], // cut keima
  ['X.?', 'O.?', '   '], // side: chase
  ['OX?', 'X.O', '   '], // side: block side cut
  ['?X?', 'x.O', '   '], // side: block side connection
  ['?XO', 'x.x', '   '], // side: sagari
  ['?OX', 'X.O', '   '], // side: cut
];

function buildPatternTable(): Uint8Array {
  const table = new Uint8Array(65536);
  const rot90 = (p: string[]): string[] => [
    p[2][0] + p[1][0] + p[0][0],
    p[2][1] + p[1][1] + p[0][1],
    p[2][2] + p[1][2] + p[0][2],
  ];
  const flip = (p: string[]): string[] => [p[2], p[1], p[0]];
  const swap = (p: string[]): string[] =>
    p.map((row) =>
      row.replace(/[XxOo]/g, (ch) => ({ X: 'O', x: 'o', O: 'X', o: 'x' })[ch] as string),
    );
  const choices: Record<string, string> = { '?': '.XO ', x: '.O ', o: '.X ' };
  const value: Record<string, number> = { '.': EMPTY, X: BLACK, O: WHITE, ' ': BORDER };
  // Neighbour order of pattern3(): rows top to bottom as written, centre skipped.
  const slots = [0, 1, 2, 3, 5, 6, 7, 8];
  const expand = (flat: string): void => {
    const i = flat.search(/[?xo]/);
    if (i >= 0) {
      for (const ch of choices[flat[i]]) expand(flat.slice(0, i) + ch + flat.slice(i + 1));
      return;
    }
    if (flat[4] !== '.') return;
    let code = 0;
    for (let k = 0; k < 8; k += 1) code |= value[flat[slots[k]]] << (2 * k);
    table[code] = 1;
  };
  for (const source of PATTERN_SOURCES) {
    let p = [...source];
    for (let r = 0; r < 4; r += 1) {
      for (const q of [p, flip(p)]) {
        expand(q.join(''));
        expand(swap(q).join(''));
      }
      p = rot90(p);
    }
  }
  return table;
}

export const GO_PATTERN3 = buildPatternTable();

const scratchCandidates = new Int16Array(512);

/** Answers to the last move's ataris for the side to move: capture the stone
 * just played when it is in atari, and for own groups it put in atari,
 * capture a neighbouring group in atari or extend when that gives two
 * liberties. Writes into `out`, returns the count. */
export function goAtariAnswers(b: GoPlayoutBoard, out: Int16Array): number {
  const L = b.last;
  if (L === PASS) return 0;
  const { cells, head, link } = b;
  const dirs = b.neighbours();
  const c = b.turn;
  const o = 3 - c;
  let n = 0;
  const max = out.length;
  if (cells[L] === o) {
    const g = head[L];
    if (b.inAtari(g)) {
      const lib = b.atariLib(g);
      if (b.isLegal(lib)) out[n++] = lib;
    }
  }
  let seen0 = -1;
  let seen1 = -1;
  let seen2 = -1;
  for (let k = 0; k < 4; k += 1) {
    const q = L + dirs[k];
    if (cells[q] !== c) continue;
    const g = head[q];
    if (g === seen0 || g === seen1 || g === seen2 || !b.inAtari(g)) continue;
    if (seen0 < 0) seen0 = g;
    else if (seen1 < 0) seen1 = g;
    else seen2 = g;
    let s = g;
    do {
      for (let j = 0; j < 4; j += 1) {
        const r = s + dirs[j];
        if (cells[r] === o && b.inAtari(head[r])) {
          const lib = b.atariLib(head[r]);
          if (n < max && b.isLegal(lib)) out[n++] = lib;
        }
      }
      s = link[s];
    } while (s !== g);
    const lib = b.atariLib(g);
    if (n < max && b.isLegal(lib) && b.libertiesAfter(lib, c, 2) >= 2) out[n++] = lib;
  }
  return n;
}

/** One playout move for the side to move, or PASS when nothing is acceptable. */
export function goPlayoutMove(b: GoPlayoutBoard, rng: GoRng, policy: GoPlayoutPolicy): number {
  const c = b.turn;
  const cells = b.cells;
  const out = scratchCandidates;
  if (b.last !== PASS) {
    if (policy.tactics > 0 && rng.next() < policy.tactics) {
      const n = goAtariAnswers(b, out);
      if (n > 0) return out[rng.int(n)];
    }
    if (policy.patterns > 0 && rng.next() < policy.patterns) {
      const L = b.last;
      const w = b.width;
      let n = 0;
      for (let k = 0; k < 8; k += 1) {
        const q =
          L +
          (k === 0
            ? -w - 1
            : k === 1
              ? -w
              : k === 2
                ? -w + 1
                : k === 3
                  ? -1
                  : k === 4
                    ? 1
                    : k === 5
                      ? w - 1
                      : k === 6
                        ? w
                        : w + 1);
        if (cells[q] !== EMPTY || q === b.ko || GO_PATTERN3[b.pattern3(q)] === 0) continue;
        if (policy.avoidOwnEyes && b.isEyeish(q, c)) continue;
        if (b.isSuicide(q, c) || b.libertiesAfter(q, c, 2) < 2) continue;
        out[n++] = q;
      }
      if (n > 0) return out[rng.int(n)];
    }
  }
  // Uniform over acceptable empties: draw, and on a refusal swap the point
  // out of the window and draw again.
  let k = b.emptyCount;
  while (k > 0) {
    const i = rng.int(k);
    const p = b.empties[i];
    if (
      p !== b.ko &&
      !(policy.avoidOwnEyes && b.isEyeish(p, c)) &&
      !b.isSuicide(p, c) &&
      !(
        policy.selfAtariReject > 0 &&
        b.libertiesAfter(p, c, 2) < 2 &&
        rng.next() < policy.selfAtariReject
      )
    ) {
      return p;
    }
    k -= 1;
    b.swapEmptySlots(i, k);
  }
  return PASS;
}

/** Plays until two passes or `maxPlies` more plies. Records in `amaf` the
 * colour that first played each point, when given. */
export function goRunPlayout(
  b: GoPlayoutBoard,
  rng: GoRng,
  policy: GoPlayoutPolicy,
  maxPlies: number,
  amaf: Uint8Array | null,
): void {
  const end = b.plies + maxPlies;
  while (b.passes < 2 && b.plies < end) {
    const m = goPlayoutMove(b, rng, policy);
    if (m === PASS) b.pass();
    else {
      if (amaf && amaf[m] === 0) amaf[m] = b.turn;
      b.play(m);
    }
  }
}

export function goPointsForSize(size: GoBoardSize): number {
  return size * size;
}
