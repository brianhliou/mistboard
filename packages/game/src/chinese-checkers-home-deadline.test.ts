import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  analyseChineseCheckersPosition,
  applyChineseCheckersMove,
  applyChineseCheckersRoomMove,
  CHINESE_CHECKERS_BOT_WIN_SCORE,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_HOME_DEADLINE_MOVE_DEFAULT,
  type ChineseCheckersBotLevel,
  type ChineseCheckersMove,
  type ChineseCheckersRules,
  type ChineseCheckersSide,
  type ChineseCheckersState,
  chineseCheckersBotMoves,
  chineseCheckersEngines,
  chineseCheckersHomeDeadlineMovesLeft,
  chineseCheckersMovePath,
  chineseCheckersOwnMoveNumber,
  chineseCheckersPosition,
  chineseCheckersRoomStateFromPosition,
  chineseCheckersStartingCornerPieces,
  chooseChineseCheckersMove,
  createChineseCheckersGame,
  getChineseCheckersLegalMoves,
  parseChineseCheckersPosition,
  randomChineseCheckersMove,
} from './index.js';

// The starting-corner deadline (#1232) on the side-7 diamond. Hole ids:
// Red starts on 0-9 (0 is its tip), Blue on 39-48 (48 is its tip; 46-47 the
// second row, 43-45 the third). With the default deadline of 50, Red's move
// 50 is made from ply 98 and Blue's from ply 99.

const RULES = CHINESE_CHECKERS_DEFAULT_RULES;
const N = CHINESE_CHECKERS_HOME_DEADLINE_MOVE_DEFAULT;
const RED_HOME = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const BLUE_HOME = [39, 40, 41, 42, 43, 44, 45, 46, 47, 48];
const key = (m: ChineseCheckersMove) => `${m.from}-${m.to}`;

function at(
  red: readonly number[],
  blue: readonly number[],
  turn: ChineseCheckersSide,
  ply: number,
  rules: Partial<ChineseCheckersRules> = RULES,
): ChineseCheckersState {
  assert.equal(red.length, 10);
  assert.equal(blue.length, 10);
  const board: (ChineseCheckersSide | null)[] = Array(CHINESE_CHECKERS_HOLE_COUNT).fill(null);
  for (const id of red) board[id] = 'red';
  for (const id of blue) board[id] = 'blue';
  const parsed = parseChineseCheckersPosition(
    chineseCheckersPosition({ board, turn, rules: RULES }),
    rules,
    ply,
  );
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.error);
  return parsed.state;
}

function play(state: ChineseCheckersState, move: ChineseCheckersMove): ChineseCheckersState {
  const result = applyChineseCheckersMove(state, move);
  assert.ok(result.ok, `illegal ${key(move)}: ${result.ok ? '' : result.reason}`);
  return result.state;
}

/** A legal move that neither starts nor ends in `avoid`. */
function moveAvoiding(state: ChineseCheckersState, avoid: readonly number[]): ChineseCheckersMove {
  const move = getChineseCheckersLegalMoves(state).find(
    (m) => !avoid.includes(m.from) && !avoid.includes(m.to),
  );
  assert.ok(move, 'no move outside the corner');
  return move;
}

// Red has one piece left on its tip (0); the rest are in the middle. Blue is
// out of its corner. And the mirror for Blue on its tip (48).
const RED_LAGGARD = [0, 24, 25, 26, 30, 31, 32, 17, 18, 19];
const BLUE_CLEAR = [10, 11, 15, 16, 21, 22, 23, 28, 29, 34];
const RED_CLEAR = [12, 13, 14, 19, 20, 25, 26, 27, 32, 33];
const BLUE_LAGGARD = [48, 21, 22, 23, 28, 29, 30, 34, 35, 36];

describe('Chinese checkers starting-corner deadline: the loss', () => {
  it('numbers own moves from the ply: Red moves 50 from ply 98, Blue from ply 99', () => {
    assert.equal(N, 50);
    assert.equal(chineseCheckersOwnMoveNumber(98), 50);
    assert.equal(chineseCheckersOwnMoveNumber(99), 50);
    assert.equal(chineseCheckersOwnMoveNumber(100), 51);
    assert.equal(chineseCheckersOwnMoveNumber(0), 1);
  });

  it('Red loses on its move 50 with a piece still in its corner, and not on move 49', () => {
    const before = at(RED_LAGGARD, BLUE_CLEAR, 'red', 96);
    const after49 = play(before, moveAvoiding(before, RED_HOME));
    assert.equal(after49.status.type, 'playing');

    const last = at(RED_LAGGARD, BLUE_CLEAR, 'red', 98);
    assert.equal(chineseCheckersHomeDeadlineMovesLeft(last), 1);
    const after50 = play(last, moveAvoiding(last, RED_HOME));
    assert.deepEqual(after50.status, {
      type: 'finished',
      winner: 'blue',
      reason: 'home-deadline',
    });
    assert.equal(after50.ply, 99);
  });

  it('Blue loses on its move 50 with a piece still in its corner, and not on move 49', () => {
    const before = at(RED_CLEAR, BLUE_LAGGARD, 'blue', 97);
    assert.equal(play(before, moveAvoiding(before, BLUE_HOME)).status.type, 'playing');

    const last = at(RED_CLEAR, BLUE_LAGGARD, 'blue', 99);
    const after50 = play(last, moveAvoiding(last, BLUE_HOME));
    assert.deepEqual(after50.status, { type: 'finished', winner: 'red', reason: 'home-deadline' });
    assert.equal(after50.ply, 100);
  });

  it('a move that empties the corner on move 50 does not lose', () => {
    // Red's last piece on 9 steps out to 13 or 14.
    const red = [9, 24, 25, 26, 30, 31, 32, 17, 18, 19];
    const last = at(red, BLUE_CLEAR, 'red', 98);
    const out = getChineseCheckersLegalMoves(last).find(
      (m) => m.from === 9 && !RED_HOME.includes(m.to),
    );
    assert.ok(out);
    assert.equal(play(last, out).status.type, 'playing');
  });

  it('counts from the start of a real game: a deadline of 3 ends it on Red’s third move', () => {
    let state = createChineseCheckersGame({ ...RULES, homeDeadlineMove: 3 });
    for (let i = 0; i < 4; i += 1) {
      state = play(state, getChineseCheckersLegalMoves(state)[0]!);
      assert.equal(state.status.type, 'playing', `ply ${state.ply}`);
    }
    state = play(state, getChineseCheckersLegalMoves(state)[0]!);
    assert.deepEqual(state.status, { type: 'finished', winner: 'blue', reason: 'home-deadline' });
    assert.equal(state.ply, 5);
  });

  it('a win on the deadline move comes first (filled-target only)', () => {
    // Red fills its target's last hole (42, from 38) on its move 50 while a
    // Red piece is still on its tip. Under the default all-pieces-home rule
    // the two cannot meet: a side with all its pieces home has none left in
    // its starting corner.
    const red = [0, 38, 39, 40, 41, 24, 25, 26, 30, 31];
    const blue = [43, 44, 45, 46, 47, 48, 13, 14, 19, 20];
    const last = at(red, blue, 'red', 98, { ...RULES, winRule: 'filled-target' });
    const after = play(last, { from: 38, to: 42 });
    assert.deepEqual(after.status, { type: 'finished', winner: 'red', reason: 'home' });
  });

  it('with the deadline off (null) nothing changes: no loss, no closed corner', () => {
    const off = { ...RULES, homeDeadlineMove: null };
    const last = at(RED_LAGGARD, BLUE_CLEAR, 'red', 98, off);
    assert.equal(chineseCheckersHomeDeadlineMovesLeft(last), null);
    assert.equal(play(last, moveAvoiding(last, RED_HOME)).status.type, 'playing');
    const late = at(PASS_RED, PASS_BLUE, 'red', 300, off);
    assert.ok(getChineseCheckersLegalMoves(late).some((m) => m.to === 3));
    let state = createChineseCheckersGame(off);
    for (let i = 0; i < 12; i += 1) state = play(state, getChineseCheckersLegalMoves(state)[0]!);
    assert.equal(state.status.type, 'playing');
  });

  it('planted fence: five Blue pieces held on its second and third rows, tip empty, lose', (t) => {
    // Blue never moves 43-47, which shut its own corner's tip in and keep
    // Red's target from filling. Whatever else happens, Blue must lose: by the
    // deadline on its move 50 (ply index 99), or earlier to a Red win.
    const fence = [43, 44, 45, 46, 47];
    const red = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const blue = [...fence, 33, 38, 37, 32, 27];
    let state = at(red, blue, 'red', 0);
    assert.equal(state.board[48], null);
    let seed = 1;
    while (state.status.type === 'playing') {
      const move =
        state.turn === 'red'
          ? chooseChineseCheckersMove(state, { level: 3, seed: seed++, maxNodes: 2000 })!.move
          : getChineseCheckersLegalMoves(state).find((m) => !fence.includes(m.from));
      assert.ok(move, `Blue has no move outside the fence at ply ${state.ply}`);
      state = play(state, move);
    }
    assert.equal(state.status.type, 'finished');
    t.diagnostic(`ended at ply ${state.ply}: ${state.status.reason}`);
    assert.equal(state.status.winner, 'red');
    assert.ok(state.ply <= 100, `ended at ply ${state.ply}`);
    if (state.status.reason === 'home-deadline') assert.equal(state.ply, 100);
  });
});

// Red's piece on 12 can hop over 7 into its own corner (3) and on over 6 to
// 10: the chain 12-3-10 passes through the corner. 11 is empty, so 12-10 has
// no other path.
const PASS_RED = [12, 24, 25, 26, 30, 31, 32, 36, 37, 38];
const PASS_BLUE = [6, 7, 14, 19, 20, 27, 33, 21, 28, 34];

describe('Chinese checkers starting-corner deadline: the closed corner', () => {
  it('after move 50 no move may end in the own corner, but a hop chain may pass through it', () => {
    const open = at(PASS_RED, PASS_BLUE, 'red', 96);
    assert.ok(getChineseCheckersLegalMoves(open).some((m) => key(m) === '12-3'));

    const closed = at(PASS_RED, PASS_BLUE, 'red', 100);
    const legal = getChineseCheckersLegalMoves(closed);
    assert.ok(
      legal.every((m) => !RED_HOME.includes(m.to)),
      legal.map(key).join(' '),
    );
    const rejected = applyChineseCheckersMove(closed, { from: 12, to: 3 });
    assert.deepEqual(rejected, { ok: false, reason: 'home-closed' });

    const through = legal.find((m) => key(m) === '12-10');
    assert.ok(through, 'the chain through the corner is legal');
    assert.deepEqual(chineseCheckersMovePath(closed, through), [12, 3, 10]);
    assert.equal(play(closed, through).status.type, 'playing');
  });

  it('closes Blue’s corner from its move 51 (ply 101), not on move 50', () => {
    // Blue's piece on 36 can step into its corner at 40 or 41.
    const red = [12, 13, 14, 19, 20, 25, 26, 27, 32, 33];
    const blue = [36, 21, 22, 23, 28, 29, 30, 34, 35, 15];
    const onTime = at(red, blue, 'blue', 99);
    assert.ok(getChineseCheckersLegalMoves(onTime).some((m) => BLUE_HOME.includes(m.to)));
    const late = at(red, blue, 'blue', 101);
    assert.ok(getChineseCheckersLegalMoves(late).every((m) => !BLUE_HOME.includes(m.to)));
  });

  it('the room refuses a re-entry with the kernel’s reason', () => {
    const closed = at(PASS_RED, PASS_BLUE, 'red', 100);
    const room = chineseCheckersRoomStateFromPosition('r1', chineseCheckersPosition(closed), RULES);
    assert.ok(room);
    // The room reads a position at ply 0; move it to ply 100 as a replay would.
    const replayed = { ...room, ply: 100, moveNumber: 51 };
    assert.deepEqual(applyChineseCheckersRoomMove(replayed, { from: 12, to: 3 }), {
      ok: false,
      reason: 'home-closed',
    });
    const lost = applyChineseCheckersRoomMove(
      {
        ...chineseCheckersRoomStateFromPosition(
          'r2',
          chineseCheckersPosition(at(RED_LAGGARD, BLUE_CLEAR, 'red', 0)),
          RULES,
        )!,
        ply: 98,
        moveNumber: 50,
      },
      moveAvoiding(at(RED_LAGGARD, BLUE_CLEAR, 'red', 98), RED_HOME),
    );
    assert.ok(lost.ok);
    assert.deepEqual(lost.state.status, {
      type: 'finished',
      winner: 'blue',
      reason: 'home-deadline',
    });
  });

  it('reports the pieces left in each side’s starting corner', () => {
    const state = at(
      RED_LAGGARD,
      BLUE_LAGGARD.map((id) => (id === 48 ? 47 : id)),
      'red',
      0,
    );
    assert.deepEqual(chineseCheckersStartingCornerPieces(state, 'red'), [0]);
    assert.deepEqual(chineseCheckersStartingCornerPieces(state, 'blue'), [47]);
  });
});

describe('Chinese checkers starting-corner deadline: the bot', () => {
  it('generates exactly the kernel’s moves once the corner is closed', () => {
    let compared = 0;
    for (let g = 0; g < 30; g += 1) {
      let state = createChineseCheckersGame({ ...RULES, homeDeadlineMove: null });
      while (state.status.type === 'playing' && state.ply < 120) {
        if (state.ply % 5 === 0) {
          // The same board read at a ply past both sides' deadline.
          const ply = 120 + (state.turn === 'red' ? 0 : 1);
          const parsed = parseChineseCheckersPosition(chineseCheckersPosition(state), RULES, ply);
          if (parsed.ok && parsed.state.status.type === 'playing') {
            const kernel = getChineseCheckersLegalMoves(parsed.state).map(key).sort();
            const bot = chineseCheckersBotMoves(parsed.state).map(key).sort();
            assert.deepEqual(bot, kernel, chineseCheckersPosition(parsed.state));
            compared += 1;
          }
        }
        state = play(state, randomChineseCheckersMove(state, 7919 * g + state.ply)!);
      }
    }
    assert.ok(compared >= 300, `only ${compared} positions`);
    // And the planted pass-through: the chain is generated, the stop is not.
    const bot = chineseCheckersBotMoves(at(PASS_RED, PASS_BLUE, 'red', 100)).map(key);
    assert.ok(bot.includes('12-10'));
    assert.ok(!bot.includes('12-3'));
  });

  it('no level picks a move that loses by the deadline while another exists', () => {
    const last = at(RED_LAGGARD, BLUE_CLEAR, 'red', 98);
    // Red's tip piece (0) can step out to 1 or 2 only, which are still in the
    // corner: every Red move loses here. One move earlier, the bot must start
    // leaving; on move 50 with the piece one step from the edge, it must leave.
    const edge = [9, 24, 25, 26, 30, 31, 32, 17, 18, 19];
    const lastEdge = at(edge, BLUE_CLEAR, 'red', 98);
    for (let level = 1; level <= 8; level += 1) {
      for (let seed = 1; seed <= 6; seed += 1) {
        const result = chooseChineseCheckersMove(lastEdge, {
          level: level as ChineseCheckersBotLevel,
          seed,
          maxNodes: 2000,
        });
        assert.ok(result);
        const after = play(lastEdge, result.move);
        assert.equal(
          after.status.type,
          'playing',
          `level ${level} seed ${seed}: ${key(result.move)}`,
        );
      }
      // With no way out, the bot still returns a move.
      assert.ok(
        chooseChineseCheckersMove(last, {
          level: level as ChineseCheckersBotLevel,
          seed: 1,
          maxNodes: 500,
        }),
      );
    }
  });

  it('the search sees the loss: analysis scores a position with no way out as lost', () => {
    // Red's tip piece is walled in by Blue (1, 2, 3, 5) on Red's move 50.
    const red = [0, 24, 25, 26, 30, 31, 32, 17, 18, 19];
    const blue = [1, 2, 3, 5, 21, 22, 15, 28, 29, 34];
    const lost = at(red, blue, 'red', 98);
    const analysis = analyseChineseCheckersPosition(lost, { maxNodes: 5000 });
    assert.ok(analysis);
    assert.ok(analysis.score < -CHINESE_CHECKERS_BOT_WIN_SCORE / 2, String(analysis.score));
    // With the deadline off, the same position is not lost.
    const off = at(red, blue, 'red', 98, { ...RULES, homeDeadlineMove: null });
    const free = analyseChineseCheckersPosition(off, { maxNodes: 5000 });
    assert.ok(free && free.score > -CHINESE_CHECKERS_BOT_WIN_SCORE / 2);
  });

  it('plans ahead: from six moves out, level 7 gets its tip piece out in time', () => {
    // Red's tip piece (0) is four steps from out; Red starts on its move 45,
    // inside the penalty window, and must spend four of its six moves on it.
    const red = [0, 24, 25, 26, 30, 31, 32, 17, 18, 19];
    let state = at(red, BLUE_CLEAR, 'red', 88);
    let seed = 1;
    while (state.status.type === 'playing' && state.ply < 104) {
      const result =
        state.turn === 'red'
          ? chooseChineseCheckersMove(state, { level: 7, seed: seed++, maxNodes: 50_000 })
          : chooseChineseCheckersMove(state, { level: 2, seed: seed++ });
      assert.ok(result);
      state = play(state, result.move);
    }
    assert.notEqual(
      state.status.type === 'finished' ? state.status.reason : 'playing',
      'home-deadline',
    );
    assert.deepEqual(chineseCheckersStartingCornerPieces(state, 'red'), []);
  });

  // A level 4 self-play game whose laggard the other bot walled in while
  // filling its own target, when each side was charged for the other's corner
  // pieces too (games 59, 61, 69, 77 and 96 of the first 100, seeds as below).
  // The charge is now the searching side's own, and these finish normally.
  it('does not wall in the opponent: the level 4 games once lost to the deadline finish by home', () => {
    for (const g of [59, 61, 69, 77, 96]) {
      let seed = 1000 * g + 1;
      let state = createChineseCheckersGame(RULES);
      while (state.status.type === 'playing') {
        const result = chooseChineseCheckersMove(state, { level: 4, seed: seed++ });
        assert.ok(result);
        const next = applyChineseCheckersMove(state, result.move);
        assert.ok(next.ok);
        state = next.state;
      }
      assert.equal(state.status.type === 'finished' && state.status.reason, 'home', `game ${g}`);
    }
  });
  // The home-exit guard: from own move 16 under the 50-move deadline (the last
  // 70% of it), a bot with a piece still in its starting corner plays a move
  // that brings one nearer out whenever it has one, picked by its own ranking.
  // Weak levels used to leave the corner late and were walled in by the
  // opponent's arrivals (level 1 lost 18 of 30 to level 6 by the deadline).
  // Here, on own move 30 with the tip piece home, levels 1 to 7 played another
  // move in 18 of 28 picks for Red and 21 of 28 for Blue before the guard.
  const guardCases = [
    { side: 'red', red: RED_LAGGARD, blue: BLUE_CLEAR, ply: 58, tip: 0 },
    { side: 'blue', red: RED_CLEAR, blue: BLUE_LAGGARD, ply: 59, tip: 48 },
  ] as const;
  const pick = (state: ChineseCheckersState, level: number, seed: number) => {
    const result = chineseCheckersEngines
      .forLevel(level as ChineseCheckersBotLevel)
      .chooseMove(state, { level: level as ChineseCheckersBotLevel, seed, maxNodes: 2000 });
    assert.ok(result && !(result instanceof Promise), 'the level engines answer synchronously');
    return result.move;
  };

  it('near the deadline, every level moves its starting-corner piece out', () => {
    for (const c of guardCases) {
      const state = at(c.red, c.blue, c.side, c.ply);
      assert.equal(chineseCheckersOwnMoveNumber(c.ply), 30);
      for (let level = 1; level <= 7; level += 1) {
        for (let seed = 1; seed <= 4; seed += 1) {
          const move = pick(state, level, seed);
          assert.equal(move.from, c.tip, `${c.side} level ${level} seed ${seed}: ${key(move)}`);
        }
      }
    }
  });

  it('the guard starts at own move 16: on move 15 the bot plays as with no deadline', () => {
    for (const c of guardCases) {
      const ply = c.ply - 30;
      assert.equal(chineseCheckersOwnMoveNumber(ply), 15);
      const on = at(c.red, c.blue, c.side, ply);
      const off = at(c.red, c.blue, c.side, ply, { ...RULES, homeDeadlineMove: null });
      for (let level = 1; level <= 7; level += 1) {
        for (let seed = 1; seed <= 4; seed += 1) {
          assert.equal(key(pick(on, level, seed)), key(pick(off, level, seed)), `level ${level}`);
        }
      }
    }
  });

  it('with the deadline off the guard is off: the same positions play as before it (pinned)', () => {
    // Levels 1 to 7, seeds 1 to 4, from the commit before the guard.
    const pinned = {
      red: '26-37 0-1 31-36 31-36 26-37 0-1 25-38 25-36 30-36 0-1 32-38 0-2 0-2 0-2 0-2 0-2 31-36 0-2 31-36 30-36 31-36 31-36 31-36 31-36 31-36 31-36 31-36 31-36',
      blue: '48-47 36-31 48-46 22-24 35-24 23-17 30-16 28-16 48-47 29-8 48-47 35-24 48-47 28-16 29-8 48-46 29-8 29-8 29-8 48-46 29-8 29-8 29-8 21-15 29-8 29-8 29-8 21-15',
    };
    for (const c of guardCases) {
      const off = at(c.red, c.blue, c.side, c.ply, { ...RULES, homeDeadlineMove: null });
      const moves: string[] = [];
      for (let level = 1; level <= 7; level += 1)
        for (let seed = 1; seed <= 4; seed += 1) moves.push(key(pick(off, level, seed)));
      assert.equal(moves.join(' '), pinned[c.side]);
    }
  });

  it('analysis is not guarded: its best move is the same with the deadline on and off', () => {
    // Blue's case: at this budget analysis prefers a middle piece (29-8).
    for (const c of [guardCases[1]]) {
      const on = analyseChineseCheckersPosition(at(c.red, c.blue, c.side, c.ply), {
        maxNodes: 3000,
      });
      const off = analyseChineseCheckersPosition(
        at(c.red, c.blue, c.side, c.ply, { ...RULES, homeDeadlineMove: null }),
        { maxNodes: 3000 },
      );
      assert.ok(on && off);
      assert.equal(key(on.bestMove), key(off.bestMove));
      assert.notEqual(on.bestMove.from, c.tip, 'the case would not show the guard');
    }
  });
});
