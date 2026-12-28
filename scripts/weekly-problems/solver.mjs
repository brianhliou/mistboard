/**
 * Exact mate-in-N prover for the weekly problems.
 *
 * Exhaustive and full width: every legal first move is tried, quiet moves and
 * captures as well as checks, against every legal reply. No evaluation, no
 * pruning by move type, no node budget that could turn "not searched" into
 * "no second solution". A player with no legal move has lost, in check or not
 * (standard xiangqi), so stalemate counts as a win for the attacker.
 *
 * Deliberately independent of packages/game: it has its own board and move
 * generator, and `scripts/weekly-problems.test.mjs` holds the two to the same
 * legal moves. A shared generator would share its bugs.
 *
 * Moves are written as the studies write them: files a-i, ranks 1-10 ("b8d9").
 */

const ROLES = { k: 1, a: 2, e: 3, b: 3, h: 4, n: 4, r: 5, c: 6, p: 7 };
const [GENERAL, ADVISOR, ELEPHANT, HORSE, CHARIOT, CANNON, SOLDIER] = [1, 2, 3, 4, 5, 6, 7];
export const ROLE_NAMES = [
  '',
  'general',
  'advisor',
  'elephant',
  'horse',
  'chariot',
  'cannon',
  'soldier',
];
const RED = 1;
const BLACK = -1;
const ORTHOGONAL = [
  [0, 1],
  [0, -1],
  [1, 0],
  [-1, 0],
];
const DIAGONAL = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

const on = (f, r) => f >= 0 && f < 9 && r >= 0 && r < 10;
const at = (f, r) => r * 9 + f;
const inPalace = (side, f, r) => f >= 3 && f <= 5 && (side === RED ? r <= 2 : r >= 7);

/** Red pieces are positive, Black negative; index 0 is a1. */
export function parseFen(fen) {
  const [placement, turn] = fen.trim().split(/\s+/);
  const board = new Int8Array(90);
  const rows = placement.split('/');
  if (rows.length !== 10) throw new Error(`not a xiangqi FEN: ${fen}`);
  rows.forEach((row, i) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) f += Number(ch);
      else {
        const role = ROLES[ch.toLowerCase()];
        if (!role) throw new Error(`unknown piece ${ch} in ${fen}`);
        board[at(f, 9 - i)] = ch === ch.toLowerCase() ? -role : role;
        f += 1;
      }
    }
    if (f !== 9) throw new Error(`rank ${10 - i} is ${f} wide in ${fen}`);
  });
  for (const g of [GENERAL, -GENERAL]) {
    if (board.filter((p) => p === g).length !== 1)
      throw new Error(`needs one general each: ${fen}`);
  }
  return { board, side: turn === 'b' ? BLACK : RED };
}

export const moveName = (m) => {
  const point = (i) => `${'abcdefghi'[i % 9]}${Math.floor(i / 9) + 1}`;
  return point(m >> 7) + point(m & 127);
};
export const moveCode = (name) => {
  const m = /^([a-i])(\d+)([a-i])(\d+)$/.exec(name);
  if (!m) throw new Error(`bad move ${name}`);
  const i = (f, r) => at(f.charCodeAt(0) - 97, Number(r) - 1);
  return (i(m[1], m[2]) << 7) | i(m[3], m[4]);
};

function slides(from, visit) {
  const f0 = from % 9;
  const r0 = (from - f0) / 9;
  for (const [df, dr] of ORTHOGONAL) visit(f0, r0, df, dr);
}

function pseudoMoves(board, side) {
  const out = [];
  for (let from = 0; from < 90; from += 1) {
    const p = board[from] * side;
    if (p <= 0) continue;
    const f = from % 9;
    const r = (from - f) / 9;
    const push = (tf, tr) => {
      if (on(tf, tr) && board[at(tf, tr)] * side <= 0) out.push((from << 7) | at(tf, tr));
    };
    if (p === GENERAL) {
      for (const [df, dr] of ORTHOGONAL) if (inPalace(side, f + df, r + dr)) push(f + df, r + dr);
    } else if (p === ADVISOR) {
      for (const [df, dr] of DIAGONAL) if (inPalace(side, f + df, r + dr)) push(f + df, r + dr);
    } else if (p === ELEPHANT) {
      for (const [df, dr] of DIAGONAL) {
        const tr = r + 2 * dr;
        if (!on(f + 2 * df, tr) || (side === RED ? tr > 4 : tr < 5)) continue;
        if (board[at(f + df, r + dr)] === 0) push(f + 2 * df, tr);
      }
    } else if (p === HORSE) {
      for (const [df, dr] of ORTHOGONAL) {
        if (!on(f + df, r + dr) || board[at(f + df, r + dr)] !== 0) continue;
        push(f + 2 * df + dr, r + 2 * dr + df);
        push(f + 2 * df - dr, r + 2 * dr - df);
      }
    } else if (p === SOLDIER) {
      push(f, r + side);
      if (side === RED ? r >= 5 : r <= 4) {
        push(f + 1, r);
        push(f - 1, r);
      }
    } else {
      slides(from, (f0, r0, df, dr) => {
        let tf = f0 + df;
        let tr = r0 + dr;
        while (on(tf, tr) && board[at(tf, tr)] === 0) {
          push(tf, tr);
          tf += df;
          tr += dr;
        }
        if (p === CHARIOT) push(tf, tr);
        else {
          tf += df;
          tr += dr;
          while (on(tf, tr) && board[at(tf, tr)] === 0) {
            tf += df;
            tr += dr;
          }
          if (on(tf, tr) && board[at(tf, tr)] !== 0) push(tf, tr);
        }
      });
    }
  }
  return out;
}

/** Is `side`'s general attacked, or facing the other general down an open file? */
export function inCheck(board, side) {
  const g = board.indexOf(GENERAL * side);
  const gf = g % 9;
  const gr = (g - gf) / 9;
  let hit = false;
  slides(g, (f0, r0, df, dr) => {
    let seen = 0;
    for (let f = f0 + df, r = r0 + dr, d = 1; on(f, r) && seen < 2; f += df, r += dr, d += 1) {
      const q = board[at(f, r)] * -side;
      if (q === 0) continue;
      if (seen === 0) {
        if (q === CHARIOT || (q === GENERAL && df === 0)) hit = true;
        // An enemy soldier attacks sideways, and forward (toward this general).
        if (q === SOLDIER && d === 1 && (dr === 0 || dr === side)) hit = true;
      } else if (q === CANNON) hit = true;
      seen += 1;
    }
  });
  if (hit) return true;
  // A horse's leg is beside the horse, on the diagonal neighbour of the general.
  for (const [df, dr] of DIAGONAL) {
    if (!on(gf + df, gr + dr) || board[at(gf + df, gr + dr)] !== 0) continue;
    for (const [hf, hr] of [
      [gf + 2 * df, gr + dr],
      [gf + df, gr + 2 * dr],
    ]) {
      if (on(hf, hr) && board[at(hf, hr)] === -side * HORSE) return true;
    }
  }
  return false;
}

export function play(board, move) {
  const next = board.slice();
  next[move & 127] = next[move >> 7];
  next[move >> 7] = 0;
  return next;
}

/** Legal moves with the position each leads to. */
export function legalMoves(board, side) {
  const out = [];
  for (const move of pseudoMoves(board, side)) {
    const next = play(board, move);
    if (!inCheck(next, side)) out.push({ move, next });
  }
  return out;
}

/** No legal move for `side`? Stops at the first one found. */
function isStuck(board, side) {
  for (const move of pseudoMoves(board, side)) if (!inCheck(play(board, move), side)) return false;
  return true;
}

/**
 * `checksOnly` limits the attacker to checking moves, which reaches lengths the
 * full search cannot. A fault found that way is real; a pass is not a proof, so
 * no listed problem is ever accepted on it.
 */
export function createProver(attacker = RED, { checksOnly = false } = {}) {
  const memo = new Map();
  let nodes = 0;

  /** Fewest attacker moves that force the win, attacker to move, or 0 if none within `n`. */
  function fewest(board, n) {
    const key = String.fromCharCode(...board.map((p) => p + 8));
    const known = memo.get(key);
    if (known) {
      if (known.win && known.win <= n) return known.win;
      if (known.win || known.fail >= n) return 0;
    }
    nodes += 1;
    let moves = legalMoves(board, attacker);
    for (const m of moves) m.check = inCheck(m.next, -attacker);
    if (checksOnly) moves = moves.filter((m) => m.check);
    else moves.sort((a, b) => Number(b.check) - Number(a.check));
    let win = 0;
    // Deepen one move at a time, so the first length that works is the fewest.
    for (let d = (known?.fail ?? 0) + 1; d <= n && !win; d += 1) {
      for (const m of moves) {
        if (after(m.next, d)) {
          win = d;
          break;
        }
      }
    }
    memo.set(key, win ? { win, fail: win - 1 } : { win: 0, fail: n });
    return win;
  }

  /** Attacker has just moved: how many moves in all, that one included, or 0 if not within `n`. */
  function after(board, n) {
    if (isStuck(board, -attacker)) return 1;
    if (n <= 1) return 0;
    const replies = legalMoves(board, -attacker);
    let worst = 0;
    for (const { next } of replies) {
      const d = fewest(next, n - 1);
      if (!d) return 0;
      if (d > worst) worst = d;
    }
    return worst + 1;
  }

  /** Every attacker move from here that forces the win within `n`, with its length. */
  function winners(board, n) {
    const out = [];
    for (const { move, next } of legalMoves(board, attacker)) {
      if (checksOnly && !inCheck(next, -attacker)) continue;
      const length = after(next, n);
      if (length) out.push({ move, next, in: length, check: inCheck(next, -attacker) });
    }
    return out;
  }

  return { fewest, after, winners, nodes: () => nodes };
}

/**
 * Judge a claimed mate in `n` for the side to move.
 *
 * Sound: exactly one first move forces the win within `n` moves, it needs all
 * `n`, and after every reply exactly one continuation still wins within the
 * moves left. A choice only of the very last move (several mates in one) is
 * reported in `lastMoveChoices`; every other fault is in `faults`.
 */
export function judge(fen, n, options = {}) {
  const { board, side } = parseFen(fen);
  const prover = createProver(side, options);
  const first = legalMoves(board, side);
  const winning = prover.winners(board, n);
  const faults = [];
  const lastMoveChoices = [];
  const checksTried = first.filter((m) => inCheck(m.next, -side)).length;
  const report = {
    n,
    keys: winning.map((w) => ({ move: moveName(w.move), in: w.in, check: w.check })),
    firstMoves: { total: first.length, checks: checksTried, quiet: first.length - checksTried },
    faults,
    lastMoveChoices,
    tree: null,
    sound: false,
    nodes: 0,
  };
  if (inCheck(board, -side)) faults.push('the side not to move is in check');
  if (winning.length === 0) faults.push(`no forced mate in ${n}`);
  if (winning.length > 1)
    faults.push(`${winning.length} first moves win: ${report.keys.map((k) => k.move).join(' ')}`);
  for (const k of report.keys) if (k.in < n) faults.push(`${k.move} mates faster, in ${k.in}`);

  /** Position after an attacker move, defender to move, `left` attacker moves still allowed. */
  function defences(position, left, path) {
    return legalMoves(position, -side).map(({ move, next }) => {
      const line = [...path, moveName(move)];
      const answers = prover.winners(next, left);
      if (answers.length > 1) {
        const names = answers.map((a) => moveName(a.move)).join(' ');
        if (left === 1) lastMoveChoices.push({ after: line, moves: names.split(' ') });
        else faults.push(`after ${line.join(' ')} there is a choice: ${names}`);
      }
      return {
        reply: moveName(move),
        answers: answers.map((a) => ({
          move: moveName(a.move),
          in: a.in,
          defences: isStuck(a.next, -side)
            ? []
            : defences(a.next, left - 1, [...line, moveName(a.move)]),
        })),
      };
    });
  }
  if (winning.length === 1) {
    report.tree = {
      key: report.keys[0].move,
      defences: defences(winning[0].next, n - 1, [report.keys[0].move]),
    };
  }
  report.sound = faults.length === 0;
  report.nodes = prover.nodes();
  return report;
}
