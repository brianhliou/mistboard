// Differential test: the bot's fast playout board against the rules kernel
// (variants-go.ts) over seeded random games on 9x9, 13x13 and 19x19.
//
// The playout board enforces simple ko only. At every ply the test asserts:
// - every kernel-legal point is legal on the fast board;
// - every point the fast board allows and the kernel refuses is refused for
//   superko (never occupied or suicide);
// - the fast board's ko point, when set, is a kernel superko refusal;
// - the fast board's legal set filtered by a lookup of hashKeyAfter() in the
//   kernel's own history map equals the kernel's legal set exactly (the
//   search uses this filter for superko);
// - after the move, the same stones are captured, the boards match and the
//   Zobrist hash equals the kernel's;
// - on a sample of plies, atari flags and libertiesAfter() match a slow count.
// At game end the area score and per-point ownership match scoreGo().
//
// Scale: MISTBOARD_GO_BOT_SCALE multiplies the game counts (default 1:
// 1,000 games on 9x9, 60 on 13x13, 16 on 19x19, about 14 s).

import assert from 'node:assert/strict';
import test from 'node:test';
import { BLACK, EMPTY, GoPlayoutBoard, GoRng, goHashKey, WHITE } from './go-playout-board.js';
import * as game from './index.js';

const SCALE = Math.max(0, Number(process.env.MISTBOARD_GO_BOT_SCALE ?? '1') || 1);

const COLOR: Record<string, number> = { black: BLACK, white: WHITE };

/** Refusals seen: simple ko points, and superko refusals that are not the ko point. */
const seen = { ko: 0, superkoBeyondKo: 0 };

/** Real liberties of the group at padded `p` by flood fill. */
function slowLiberties(b: GoPlayoutBoard, p: number): number {
  const color = b.cells[p];
  const seen = new Set<number>([p]);
  const libs = new Set<number>();
  const stack = [p];
  const dirs = b.neighbours();
  while (stack.length > 0) {
    const q = stack.pop() as number;
    for (const d of dirs) {
      const r = q + d;
      if (b.cells[r] === EMPTY) libs.add(r);
      else if (b.cells[r] === color && !seen.has(r)) {
        seen.add(r);
        stack.push(r);
      }
    }
  }
  return libs.size;
}

function checkTactics(b: GoPlayoutBoard): void {
  const toPad = b.geo.toPad;
  for (let i = 0; i < toPad.length; i += 1) {
    const p = toPad[i];
    const v = b.cells[p];
    if (v === EMPTY) {
      for (const c of [BLACK, WHITE]) {
        if (b.isSuicide(p, c)) continue;
        const clone = b.clone();
        clone.turn = c;
        clone.ko = 0;
        clone.play(p);
        const want = slowLiberties(clone, p);
        assert.equal(b.libertiesAfter(p, c, 99), want, `libertiesAfter at ${i}`);
        assert.equal(b.libertiesAfter(p, c, 2), Math.min(2, want), `capped libertiesAfter at ${i}`);
      }
      continue;
    }
    const real = slowLiberties(b, p);
    assert.equal(b.inAtari(b.head[p]), real === 1, `atari flag at ${i}`);
    if (real === 1) {
      const lib = b.atariLib(b.head[p]);
      assert.equal(b.cells[lib], EMPTY);
    }
  }
}

function playRandomGame(size: game.GoBoardSize, seed: number): number {
  const rng = new GoRng(seed);
  let state = game.createGoState({ size });
  const fast = GoPlayoutBoard.fromState(state);
  const points = size * size;
  const toPad = fast.geo.toPad;
  const toPoint = fast.geo.toPoint;
  let plies = 0;
  while (state.phase === 'play' && plies < points * 4) {
    const kernel = game.getGoLegalPoints(state);
    const kernelSet = new Set(kernel);
    const simple: number[] = [];
    for (let i = 0; i < points; i += 1) if (fast.isLegal(toPad[i])) simple.push(i);
    const simpleSet = new Set(simple);
    for (const point of kernel)
      assert.ok(simpleSet.has(point), `kernel-legal ${point} refused (seed ${seed})`);
    for (const point of simple) {
      if (kernelSet.has(point)) continue;
      const check = game.checkGoMove(state, { type: 'place', point });
      assert.equal(check.ok, false);
      assert.equal(
        !check.ok && check.reason,
        'superko',
        `extra fast-legal ${point} (seed ${seed})`,
      );
      if (toPad[point] !== fast.ko) seen.superkoBeyondKo += 1;
    }
    if (fast.ko !== 0) {
      const check = game.checkGoMove(state, { type: 'place', point: toPoint[fast.ko] });
      assert.equal(!check.ok && check.reason, 'superko', `ko point (seed ${seed})`);
      seen.ko += 1;
    }
    const exact = simple.filter((i) => !state.history.has(fast.hashKeyAfter(toPad[i], fast.turn)));
    assert.deepEqual(exact, kernel, `superko filter (seed ${seed}, ply ${plies})`);
    if (plies % 9 === 4) checkTactics(fast);

    const turn = COLOR[state.turn];
    const choices = kernel.filter((i) => !fast.isEyeish(toPad[i], turn));
    if (choices.length === 0 || rng.next() < 0.01) {
      const played = game.playGoMove(state, { type: 'pass' });
      assert.ok(played.ok);
      state = played.state;
      fast.pass();
    } else {
      const point = choices[rng.int(choices.length)];
      const played = game.playGoMove(state, { type: 'place', point });
      assert.ok(played.ok);
      state = played.state;
      fast.play(toPad[point]);
      const fastCaptured = Array.from(
        fast.captures.subarray(0, fast.captureCount),
        (p) => toPoint[p],
      ).sort((a, b) => a - b);
      assert.deepEqual(
        fastCaptured,
        [...played.captured].sort((a, b) => a - b),
        `captures (seed ${seed})`,
      );
    }
    for (let i = 0; i < points; i += 1) {
      const v = fast.cells[toPad[i]];
      const k = state.board[i];
      assert.equal(v, k === null ? EMPTY : COLOR[k], `board at ${i} (seed ${seed})`);
    }
    assert.equal(fast.hashHi, state.hash.hi);
    assert.equal(fast.hashLo, state.hash.lo);
    assert.ok(state.history.has(goHashKey(fast.hashHi, fast.hashLo)));
    assert.equal(fast.turn, COLOR[state.turn]);
    plies += 1;
  }
  const score = game.scoreGo(state);
  assert.ok(score.ok);
  const owners = new Int8Array(fast.geo.cells);
  const margin = fast.areaScore(owners);
  assert.equal(margin, score.score.black - score.score.white, `area (seed ${seed})`);
  for (let i = 0; i < points; i += 1) {
    const o: game.GoColor | null = score.score.ownership[i];
    assert.equal(
      owners[toPad[i]],
      o === 'black' ? 1 : o === 'white' ? -1 : 0,
      `owner ${i} (seed ${seed})`,
    );
  }
  return plies;
}

for (const [size, games] of [
  [9, 1000],
  [13, 60],
  [19, 16],
] as const) {
  test(`playout board matches the kernel over ${Math.round(games * SCALE)} random ${size}x${size} games`, () => {
    let plies = 0;
    for (let g = 0; g < Math.round(games * SCALE); g += 1)
      plies += playRandomGame(size, size * 100_003 + g);
    assert.ok(plies > 0);
  });
}

test('the random games reached simple ko and longer superko cycles', () => {
  // Runs after the games above (node:test runs a file's tests in order).
  assert.ok(seen.ko > 0, 'no simple ko arose');
  if (SCALE >= 1) assert.ok(seen.superkoBeyondKo > 0, 'no superko refusal beyond simple ko arose');
  console.log(`ko points ${seen.ko}, superko refusals beyond simple ko ${seen.superkoBeyondKo}`);
});

test('fromState loads a mid-game position with its hash, turn and last moves', () => {
  let state = game.createGoState({ size: 9 });
  const rng = new GoRng(7);
  for (let i = 0; i < 40; i += 1) {
    const legal = game.getGoLegalPoints(state);
    const played = game.playGoMove(state, { type: 'place', point: legal[rng.int(legal.length)] });
    assert.ok(played.ok);
    state = played.state;
  }
  const b = GoPlayoutBoard.fromState(state);
  assert.equal(b.hashHi, state.hash.hi);
  assert.equal(b.hashLo, state.hash.lo);
  assert.equal(b.turn, BLACK);
  const last = state.moves[state.moves.length - 1];
  assert.equal(last.type === 'place' && b.geo.toPoint[b.last], last.type === 'place' && last.point);
  let empties = 0;
  for (const v of state.board) if (v === null) empties += 1;
  assert.equal(b.emptyCount, empties);
});

test('isEyeish accepts a real eye and refuses a false one', () => {
  // Black eye at E5 with all diagonals black; a false eye at A1-style corner
  // with an enemy diagonal.
  const pos = (rows: string[]) => game.parseGoPosition(`${rows.join('/')} b 0 0,0 7.5`);
  const parsed = pos(['9', '9', '9', '3BBB3', '3B1B3', '3BBB3', '9', 'W8', '1B7']);
  assert.ok(parsed.ok);
  const b = GoPlayoutBoard.fromState(parsed.state);
  const pad = (name: string) => b.geo.toPad[game.parseGoPoint(name, 9) as number];
  assert.equal(b.isEyeish(pad('E5'), BLACK), true);
  assert.equal(b.isEyeish(pad('E5'), WHITE), false);
  // A1: neighbours B1 (black) and A2 (white): not an eye for either.
  assert.equal(b.isEyeish(pad('A1'), BLACK), false);
});

test('isEyeish accepts edge and corner eyes, and refuses them with one enemy diagonal', () => {
  // The border counts as one bad diagonal, however many diagonals are off the
  // board. Counting each one made every edge and corner eye fillable.
  const pos = (rows: string[]) => game.parseGoPosition(`${rows.join('/')} b 0 0,0 7.5`);
  const parsed = pos(['9', '9', '9', '9', '9', '9', '9', 'BB1BBB3', '1B1B1B3']);
  assert.ok(parsed.ok);
  const b = GoPlayoutBoard.fromState(parsed.state);
  const pad = (name: string) => b.geo.toPad[game.parseGoPoint(name, 9) as number];
  // Corner eye at A1: three diagonals off the board, B2 black.
  assert.equal(b.isEyeish(pad('A1'), BLACK), true);
  // Edge eye at E1: two diagonals off the board, D2 and F2 black.
  assert.equal(b.isEyeish(pad('E1'), BLACK), true);
  assert.equal(b.isEyeish(pad('E1'), WHITE), false);

  const falseEye = pos(['9', '9', '9', '9', '9', '9', '9', 'BW1BBW3', '1B1B1B3']);
  assert.ok(falseEye.ok);
  const f = GoPlayoutBoard.fromState(falseEye.state);
  const fpad = (name: string) => f.geo.toPad[game.parseGoPoint(name, 9) as number];
  // One white diagonal (B2, F2) on the edge or in the corner makes the eye false.
  assert.equal(f.isEyeish(fpad('A1'), BLACK), false);
  assert.equal(f.isEyeish(fpad('E1'), BLACK), false);
});
