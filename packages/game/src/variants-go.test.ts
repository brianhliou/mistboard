import assert from 'node:assert/strict';
import test from 'node:test';
import * as game from './index.js';

type GoState = game.GoState;
type GoBoardSize = game.GoBoardSize;

function rng(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

function pt(name: string, size: GoBoardSize = 9): number {
  const point = game.parseGoPoint(name, size);
  if (point === null) throw new Error(`bad point ${name}`);
  return point;
}

/** A position from stone lists, built through the position string. */
function setup(
  size: GoBoardSize,
  black: readonly string[],
  white: readonly string[],
  turn: 'b' | 'w' = 'b',
  komi = 7.5,
): GoState {
  const cells: string[] = Array(size * size).fill('.');
  for (const name of black) cells[pt(name, size)] = 'B';
  for (const name of white) cells[pt(name, size)] = 'W';
  const rows: string[] = [];
  for (let row = size - 1; row >= 0; row -= 1) {
    rows.push(
      cells
        .slice(row * size, (row + 1) * size)
        .join('')
        .replace(/\.+/g, (run) => String(run.length)),
    );
  }
  const parsed = game.parseGoPosition(`${rows.join('/')} ${turn} 0 0,0 ${komi}`);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.state;
}

/** A position from a diagram: rows top (row 9) to bottom, X black, O white. */
function diagram(rows: readonly string[], komi = 7.5, turn: 'b' | 'w' = 'b'): GoState {
  const encoded = rows
    .map((row) =>
      row
        .replace(/X/g, 'B')
        .replace(/O/g, 'W')
        .replace(/\.+/g, (run) => String(run.length)),
    )
    .join('/');
  const parsed = game.parseGoPosition(`${encoded} ${turn} 0 0,0 ${komi}`);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.state;
}

function play(state: GoState, ...moves: string[]): GoState {
  let current = state;
  for (const text of moves) {
    const move = game.parseGoMove(text, current.size);
    if (!move) throw new Error(`bad move ${text}`);
    const result = game.playGoMove(current, move);
    if (!result.ok) throw new Error(`${text}: ${result.reason}`);
    current = result.state;
  }
  return current;
}

function rejection(state: GoState, text: string): game.GoMoveRejection {
  const move = game.parseGoMove(text, state.size);
  if (!move) throw new Error(`bad move ${text}`);
  const result = game.playGoMove(state, move);
  assert.equal(result.ok, false, `${text} should be rejected`);
  const check = game.checkGoMove(state, move);
  assert.equal(check.ok, false);
  if (result.ok || check.ok) throw new Error('unreachable');
  assert.equal(check.reason, result.reason);
  return result.reason;
}

function score(state: GoState, dead: readonly string[] = []): game.GoScore {
  const result = game.scoreGo(
    state,
    dead.map((name) => pt(name, state.size)),
  );
  if (!result.ok) throw new Error(`score failed: ${result.reason}`);
  assert.equal(
    result.score.black + result.score.white + result.score.neutral,
    state.size * state.size,
  );
  return result.score;
}

// ---- Configuration and coordinates ----

test('Go boards are 9, 13 or 19 and komi steps in halves', () => {
  for (const size of game.GO_BOARD_SIZES) {
    const state = game.createGoState({ size });
    assert.equal(state.board.length, size * size);
    assert.equal(state.turn, 'black');
    assert.equal(state.phase, 'play');
    assert.equal(state.rules.komi, game.GO_DEFAULT_KOMI);
    assert.deepEqual(state.rules, { ruleset: 'chinese', komi: 7 });
  }
  for (const size of [0, 8, 10, 15, 21]) {
    assert.throws(() => game.createGoState({ size: size as GoBoardSize }));
  }
  for (const komi of [7.3, Number.NaN, Number.POSITIVE_INFINITY, 82]) {
    assert.throws(() => game.createGoState({ size: 9, komi }));
  }
  assert.equal(game.createGoState({ size: 9, komi: -2.5 }).rules.komi, -2.5);
  assert.equal(game.createGoState({ size: 19, komi: 0 }).rules.komi, 0);
});

test('Go coordinates skip I and count rows from the bottom', () => {
  assert.equal(pt('A1'), 0);
  assert.equal(pt('J1'), 8);
  assert.equal(pt('A2'), 9);
  assert.equal(pt('J9'), 80);
  assert.equal(pt('D4', 19), 3 * 19 + 3);
  assert.equal(pt('T19', 19), 360);
  assert.equal(game.formatGoPoint(80, 9), 'J9');
  assert.equal(game.formatGoPoint(3 * 19 + 3, 19), 'D4');
  for (let point = 0; point < 169; point += 1) {
    assert.equal(game.parseGoPoint(game.formatGoPoint(point, 13), 13), point);
  }
  for (const bad of ['I5', 'a1', 'K1', 'A10', 'A0', 'A01', 'D4\n', ' D4', 'D', '', 'Pass']) {
    assert.equal(game.parseGoPoint(bad, 9), null, bad);
  }
  assert.equal(game.parseGoPoint('T20', 19), null);
  assert.deepEqual(game.parseGoMove('pass', 9), { type: 'pass' });
  assert.equal(game.parseGoMove('PASS', 9), null);
  assert.equal(game.formatGoMove({ type: 'pass' }, 9), 'pass');
  assert.throws(() => game.formatGoPoint(81, 9));
});

// ---- Hand cases ----

test('Go captures a single stone and a multi-stone group', () => {
  const single = setup(9, ['D5', 'F5', 'E4'], ['E5']);
  const move = game.playGoMove(single, { type: 'place', point: pt('E6') });
  assert.ok(move.ok);
  assert.deepEqual(move.captured, [pt('E5')]);
  assert.equal(move.state.board[pt('E5')], null);
  assert.equal(move.state.prisoners.black, 1);
  assert.equal(move.state.turn, 'white');

  const multi = setup(9, ['D5', 'D6', 'F5', 'F6', 'E4'], ['E5', 'E6']);
  const big = game.playGoMove(multi, { type: 'place', point: pt('E7') });
  assert.ok(big.ok);
  assert.deepEqual(big.captured, [pt('E5'), pt('E6')]);
  assert.equal(big.state.prisoners.black, 2);
  assert.equal(big.state.prisoners.white, 0);

  // One stone taking two separate groups at once.
  const two = setup(9, ['A2', 'C2', 'D1'], ['A1', 'C1']);
  const both = game.playGoMove(two, { type: 'place', point: pt('B1') });
  assert.ok(both.ok);
  assert.deepEqual(both.captured, [pt('A1'), pt('C1')]);
  assert.equal(both.state.prisoners.black, 2);
});

test('Go allows a capture that would otherwise be suicide', () => {
  // Black E4 has no empty neighbour; it is legal because it takes D4.
  const ko = setup(9, ['D5', 'C4', 'D3'], ['E5', 'F4', 'E3', 'D4']);
  const check = game.checkGoMove(ko, { type: 'place', point: pt('E4') });
  assert.deepEqual(check, { ok: true, captured: [pt('D4')] });
  // A corner stone that fills the opponent's last liberty.
  const corner = setup(9, ['A3', 'B2', 'C1'], ['A2', 'B1']);
  const takes = game.playGoMove(corner, { type: 'place', point: pt('A1') });
  assert.ok(takes.ok);
  assert.deepEqual(
    takes.captured,
    [pt('B1'), pt('A2')].sort((a, b) => a - b),
  );
});

test('Go rejects single and multi-stone suicide', () => {
  const single = setup(9, [], ['A2', 'B1']);
  assert.equal(rejection(single, 'A1'), 'suicide');
  assert.ok(!game.getGoLegalPoints(single).includes(pt('A1')));

  const multi = setup(9, ['B1'], ['A2', 'B2', 'C1']);
  assert.equal(rejection(multi, 'A1'), 'suicide');
  assert.ok(!game.getGoLegalPoints(multi).includes(pt('A1')));

  // Filling the last liberty of an own group that captures nothing.
  const group = setup(9, ['A1', 'B1'], ['A2', 'B2', 'C2', 'D1']);
  assert.equal(rejection(group, 'C1'), 'suicide');
  assert.ok(!game.getGoLegalPoints(group).includes(pt('C1')));
  // The same point is legal for White, who fills it and takes two.
  const white = setup(9, ['A1', 'B1'], ['A2', 'B2', 'C2', 'D1'], 'w');
  const capture = game.playGoMove(white, { type: 'place', point: pt('C1') });
  assert.ok(capture.ok);
  assert.deepEqual(capture.captured, [pt('A1'), pt('B1')]);
});

test('Go rejects an immediate ko retake until a move elsewhere', () => {
  const start = setup(9, ['D5', 'C4', 'D3'], ['E5', 'F4', 'E3', 'D4']);
  const taken = play(start, 'E4');
  assert.equal(taken.board[pt('D4')], null);
  assert.equal(rejection(taken, 'D4'), 'superko');
  assert.ok(!game.getGoLegalPoints(taken).includes(pt('D4')));
  const later = play(taken, 'J9', 'J8');
  assert.ok(game.getGoLegalPoints(later).includes(pt('D4')));
  const retaken = play(later, 'D4');
  assert.equal(retaken.board[pt('E4')], null);
  assert.equal(retaken.prisoners.white, 1);
});

test('Go positional superko rejects a longer cycle that simple ko allows', () => {
  // Send two, return one: Black A1, White C1 takes two, Black B1 takes one
  // and would recreate the starting board. Simple ko only compares with the
  // board two plies back (Black on A1 and B1), so it would allow B1.
  const start = setup(9, ['B1', 'C2', 'D1'], ['A2', 'B2']);
  const sent = play(start, 'A1');
  const back = play(sent, 'C1');
  assert.equal(back.prisoners.white, 2);
  assert.equal(back.board[pt('A1')], null);
  assert.equal(back.board[pt('B1')], null);
  const twoPliesBack = sent.board;
  const check = game.checkGoMove(back, { type: 'place', point: pt('B1') });
  assert.deepEqual(check, { ok: false, reason: 'superko' });
  // The board B1 would make is the root, not the board two plies back.
  assert.notDeepEqual(start.board, twoPliesBack);
  assert.equal(rejection(back, 'B1'), 'superko');
  // The rule binds whoever is to move, not only the side that made it.
  assert.ok(game.getGoLegalPoints(back).includes(pt('A1')));
});

test('Go pass is always legal in play and two passes open scoring', () => {
  const empty = game.createGoState({ size: 9 });
  assert.deepEqual(game.checkGoMove(empty, { type: 'pass' }), { ok: true, captured: [] });
  const moves = game.getGoLegalMoves(empty);
  assert.equal(moves.length, 82);
  assert.deepEqual(moves.at(-1), { type: 'pass' });

  // A board where Black has no legal placement still has pass.
  const rows = Array(9).fill('OOOOOOOOO');
  rows[0] = 'O.O.O.O.O';
  rows[8] = '.OOOOOOOO';
  const crowded = diagram(rows);
  assert.deepEqual(game.getGoLegalPoints(crowded), []);
  assert.deepEqual(game.getGoLegalMoves(crowded), [{ type: 'pass' }]);

  const once = play(empty, 'pass');
  assert.equal(once.phase, 'play');
  assert.equal(once.consecutivePasses, 1);
  assert.equal(once.turn, 'white');
  const twice = play(once, 'pass');
  assert.equal(twice.phase, 'scoring');
  assert.equal(twice.consecutivePasses, 2);
  assert.deepEqual(game.getGoLegalMoves(twice), []);
  assert.deepEqual(game.getGoLegalPoints(twice), []);
  assert.equal(rejection(twice, 'E5'), 'not-in-play');
  assert.equal(rejection(twice, 'pass'), 'not-in-play');

  // A placement resets the pass count.
  const reset = play(empty, 'pass', 'E5');
  assert.equal(reset.consecutivePasses, 0);
  assert.equal(play(reset, 'pass').phase, 'play');
});

test('Go rejects occupied and off-board points with typed reasons', () => {
  const state = play(game.createGoState({ size: 9 }), 'E5');
  assert.equal(rejection(state, 'E5'), 'occupied');
  for (const point of [-1, 81, 1.5, Number.NaN]) {
    assert.deepEqual(game.playGoMove(state, { type: 'place', point }), {
      ok: false,
      reason: 'invalid-point',
    });
  }
});

test('Go resumes from scoring with the opponent of the last passer and finalizes', () => {
  const start = play(game.createGoState({ size: 9 }), 'E5', 'pass', 'pass');
  assert.equal(start.phase, 'scoring');
  assert.equal(start.turn, 'white');
  // Finalize and resume only from scoring.
  assert.deepEqual(game.resumeGoPlay(play(game.createGoState({ size: 9 }), 'E5')), {
    ok: false,
    reason: 'not-scoring',
  });
  assert.equal(game.finalizeGo(play(game.createGoState({ size: 9 }), 'E5')).ok, false);

  const resumed = game.resumeGoPlay(start);
  assert.ok(resumed.ok);
  assert.equal(resumed.state.phase, 'play');
  assert.equal(resumed.state.consecutivePasses, 0);
  // Black passed last, so White moves.
  assert.equal(resumed.state.turn, 'white');
  const afterOnePass = play(resumed.state, 'D4', 'pass');
  assert.equal(afterOnePass.phase, 'play');
  const scoringAgain = play(afterOnePass, 'pass');
  assert.equal(scoringAgain.phase, 'scoring');

  assert.deepEqual(game.finalizeGo(scoringAgain, [pt('A1')]), {
    ok: false,
    reason: 'empty-point',
    point: pt('A1'),
  });
  const finished = game.finalizeGo(scoringAgain, [pt('D4')]);
  assert.ok(finished.ok);
  assert.equal(finished.state.phase, 'finished');
  assert.equal(finished.state.result?.black, 81);
  assert.equal(finished.state.result?.winner, 'black');
  assert.equal(finished.state.result?.margin, 74);
  assert.deepEqual(finished.state.result?.dead, [pt('D4')]);
  assert.equal(game.goResultString(finished.state.result!), 'B+74');
  assert.equal(rejection(finished.state, 'A1'), 'not-in-play');
  assert.equal(game.resumeGoPlay(finished.state).ok, false);
  assert.equal(game.finalizeGo(finished.state).ok, false);
  assert.throws(() => game.goPosition(finished.state));

  // A move list replays through the resume without a marker.
  const replayed = game.replayGoMoves(game.createGoState({ size: 9 }), scoringAgain.moves);
  assert.ok(replayed.ok);
  assert.deepEqual(replayed.state.board, scoringAgain.board);
  assert.equal(replayed.state.phase, 'scoring');
  assert.deepEqual(
    game.replayGoMoves(game.createGoState({ size: 9 }), [
      { type: 'place', point: 4 },
      { type: 'place', point: 4 },
    ]),
    {
      ok: false,
      ply: 1,
      reason: 'occupied',
    },
  );
});

// ---- Scoring ----

const WALLS = [
  '....XO...',
  '....XO...',
  '....XO...',
  '....XO...',
  '....XO...',
  '....XO...',
  '....XO...',
  '....XO...',
  '....XO...',
];

test('Go area score counts stones and single-colour regions', () => {
  const walls = diagram(WALLS);
  const result = score(walls);
  assert.equal(result.black, 45);
  assert.equal(result.white, 36);
  assert.equal(result.neutral, 0);
  assert.equal(result.komi, 7.5);
  assert.equal(result.winner, 'black');
  assert.equal(result.margin, 1.5);
  assert.equal(result.ownership[pt('A1')], 'black');
  assert.equal(result.ownership[pt('J9')], 'white');

  const tie = score(diagram(WALLS, 9));
  assert.equal(tie.winner, null);
  assert.equal(tie.margin, 0);
  assert.equal(game.goResultString(tie), '0');

  const empty = score(game.createGoState({ size: 9 }));
  assert.deepEqual([empty.black, empty.white, empty.neutral], [0, 0, 81]);
  assert.equal(empty.winner, 'white');
  assert.equal(game.goResultString(empty), 'W+7');
});

// Black 44, White 37: at the default komi of 7 the count is level.
const JIGO = [
  '....XO...',
  '....XO...',
  '....XO...',
  '....XO...',
  '...XO....',
  '....XO...',
  '....XO...',
  '....XO...',
  '....XO...',
];

test('Go at komi 7 scores a seven-point Black lead as a tie (jigo), ', () => {
  const ended = play(diagram(JIGO, game.GO_DEFAULT_KOMI), 'pass', 'pass');
  assert.equal(ended.phase, 'scoring');
  const finished = game.finalizeGo(ended, []);
  assert.ok(finished.ok);
  const result = finished.state.result!;
  assert.deepEqual([result.black, result.white, result.komi], [44, 37, 7]);
  assert.equal(result.winner, null);
  assert.equal(result.margin, 0);
  assert.equal(game.goResultString(result), '0');
  // The same board at the old 7.5 is White's by half a point.
  const old = score(diagram(JIGO, 7.5));
  assert.equal(old.winner, 'white');
  assert.equal(game.goResultString(old), 'W+0.5');
});

test('Go area score removes the agreed dead stones', () => {
  const rows = [...WALLS];
  rows[1] = '....XO.X.'; // Black H8 inside White's area
  rows[7] = '.O..XO...'; // White B2 inside Black's area
  const state = diagram(rows);
  const alive = score(state);
  assert.deepEqual([alive.black, alive.white, alive.neutral], [10, 10, 61]);
  const agreed = score(state, ['B2', 'H8']);
  assert.deepEqual([agreed.black, agreed.white, agreed.neutral], [45, 36, 0]);
  assert.deepEqual(agreed.dead, [pt('B2'), pt('H8')]);
  assert.equal(agreed.ownership[pt('B2')], 'black');
  assert.equal(agreed.ownership[pt('H8')], 'white');
  assert.deepEqual(game.scoreGo(state, [pt('A1')]), {
    ok: false,
    reason: 'empty-point',
    point: pt('A1'),
  });
  assert.deepEqual(game.scoreGo(state, [81]), { ok: false, reason: 'invalid-point', point: 81 });
  // Scoring never changes the state.
  assert.equal(state.board[pt('B2')], 'white');
});

test('Go area score leaves a seki liberty neutral and counts eyes inside it', () => {
  const seki = diagram([
    '..XO.....',
    '..XO.....',
    '..XO.....',
    '..XO.....',
    '..XO.....',
    '..XO.....',
    'XXXOOOO..',
    'OOOXXXO..',
    '.O.X.XOO.',
  ]);
  // Both C1 placements are self-atari into a capture: neither side plays.
  assert.ok(game.getGoLegalPoints(seki).includes(pt('C1')));
  const result = score(seki);
  assert.equal(result.black, 27);
  assert.equal(result.white, 53);
  assert.equal(result.neutral, 1);
  assert.equal(result.ownership[pt('C1')], null);
  assert.equal(result.ownership[pt('E1')], 'black');
  assert.equal(result.ownership[pt('A1')], 'white');
  assert.equal(result.winner, 'white');
  assert.equal(result.margin, 33.5);
});

// ---- Position string and SGF ----

test('Go position string round-trips and rejects malformed input', () => {
  const empty = game.createGoState({ size: 9 });
  assert.equal(game.goPosition(empty), '9/9/9/9/9/9/9/9/9 b 0 0,0 7');
  assert.equal(empty.root, '9/9/9/9/9/9/9/9/9 b 0 0,0 7');
  const state = play(game.createGoState({ size: 13, komi: 6.5 }), 'D4', 'N13', 'pass');
  const text = game.goPosition(state);
  assert.equal(text, '12W/13/13/13/13/13/13/13/13/3B9/13/13/13 w 1 0,0 6.5');
  const parsed = game.parseGoPosition(text);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.state.board, state.board);
  assert.equal(parsed.state.turn, 'white');
  assert.equal(parsed.state.consecutivePasses, 1);
  assert.deepEqual(parsed.state.hash, state.hash);
  assert.equal(game.goPosition(parsed.state), text);
  const scoring = game.parseGoPosition('9/9/9/9/9/9/9/9/9 w 2 3,4 -0.5');
  assert.ok(scoring.ok);
  assert.equal(scoring.state.phase, 'scoring');
  assert.deepEqual(scoring.state.prisoners, { black: 3, white: 4 });
  for (const bad of [
    '9/9/9/9/9/9/9/9 b 0 0,0 7.5',
    '9/9/9/9/9/9/9/9/8 b 0 0,0 7.5',
    '9/9/9/9/9/9/9/9/9B b 0 0,0 7.5',
    '9/9/9/9/9/9/9/9/9 x 0 0,0 7.5',
    '9/9/9/9/9/9/9/9/9 b 3 0,0 7.5',
    '9/9/9/9/9/9/9/9/9 b 0 0 7.5',
    '9/9/9/9/9/9/9/9/9 b 0 0,0 7.3',
    '9/9/9/9/9/9/9/9/9 b 0 0,0',
    '9/9/9/9/9/9/9/9/X8 b 0 0,0 7.5',
    '9/9/9/9/9/9/9/9/09 b 0 0,0 7.5',
    // A stone with no liberty cannot be on the board.
    '9/9/9/9/9/9/9/W8/BW7 b 0 0,0 7.5',
  ]) {
    assert.equal(game.parseGoPosition(bad).ok, false, bad);
  }
});

test('Go SGF exports moves, passes and the result, and imports the main line', () => {
  let state = play(game.createGoState({ size: 9 }), 'C3', 'G7', 'pass', 'E5', 'pass', 'pass');
  const finished = game.finalizeGo(state, []);
  assert.ok(finished.ok);
  state = finished.state;
  const sgf = game.goToSgf(state);
  assert.equal(
    sgf,
    '(;GM[1]FF[4]CA[UTF-8]SZ[9]KM[7]RU[Chinese]RE[W+8];B[cg];W[gc];B[];W[ee];B[];W[])',
  );
  const parsed = game.parseGoSgf(sgf);
  assert.ok(parsed.ok);
  assert.equal(parsed.declaredResult, 'W+8');
  assert.deepEqual(parsed.state.moves, state.moves);
  assert.deepEqual(parsed.state.board, state.board);
  assert.equal(parsed.state.phase, 'scoring');

  // FF[3] pass, escapes, comments, variations (first one wins), defaults.
  const loose = game.parseGoSgf(
    '(;GM[1]SZ[9]C[a comment \\] with a bracket]PB[x];B[ee]C[x](;W[tt];B[dd])(;W[cc]))(;GM[1]SZ[19];B[aa])',
  );
  assert.ok(loose.ok);
  assert.equal(loose.state.size, 9);
  assert.equal(loose.state.rules.komi, game.GO_DEFAULT_KOMI);
  assert.deepEqual(
    loose.state.moves.map((move) => game.formatGoMove(move, 9)),
    ['E5', 'pass', 'D6'],
  );
  const nineteen = game.parseGoSgf('(;GM[1]FF[4];B[pd])');
  assert.ok(nineteen.ok);
  assert.equal(nineteen.state.size, 19);
  assert.equal(nineteen.state.board[pt('Q16', 19)], 'black');
  const komi = game.parseGoSgf('(;SZ[13:13]KM[6.5]RU[cn])');
  assert.ok(komi.ok);
  assert.equal(komi.state.rules.komi, 6.5);

  for (const bad of [
    '(;GM[2]SZ[9])',
    '(;SZ[7])',
    '(;SZ[9:13])',
    '(;SZ[9]RU[Japanese])',
    '(;SZ[9]HA[2])',
    '(;SZ[9]AB[ee])',
    '(;SZ[9]KM[7.3])',
    '(;SZ[9];W[ee])',
    '(;SZ[9];B[ee];W[ee])',
    '(;SZ[9];B[zz])',
    '(;SZ[9];B[ee]W[dd])',
    '(;SZ[9]C[unterminated',
    'no tree',
  ]) {
    assert.equal(game.parseGoSgf(bad).ok, false, bad);
  }
  // Only games from an empty board export.
  assert.throws(() => game.goToSgf(setup(9, ['E5'], [])));
});

test('Go SGF points count from the top-left; kernel points from the bottom-left (#1231)', () => {
  // The four corners and tengen, each through both directions.
  for (const [name, point, letters] of [
    ['A9', 72, 'aa'],
    ['J9', 80, 'ia'],
    ['A1', 0, 'ai'],
    ['J1', 8, 'ii'],
    ['E5', 40, 'ee'],
  ] as const) {
    assert.equal(pt(name), point, name);
    assert.equal(game.goSgfPoint(point, 9), letters, name);
    assert.equal(game.parseGoSgfPoint(letters, 9), point, name);
  }
  assert.throws(() => game.goSgfPoint(81, 9));
  assert.throws(() => game.goSgfPoint(-1, 9));
});

test('Go SGF carries players, a pass as an empty move, and the result it is given (#1231)', () => {
  const state = play(game.createGoState({ size: 9 }), 'A9', 'pass', 'J1');
  const sgf = game.goToSgf(state, {
    players: { black: 'Ann ]x', white: 'Bot\\2' },
    result: 'W+R',
  });
  assert.equal(
    sgf,
    '(;GM[1]FF[4]CA[UTF-8]SZ[9]KM[7]RU[Chinese]PB[Ann \\]x]PW[Bot\\\\2]RE[W+R];B[aa];W[];B[ii])',
  );
  const parsed = game.parseGoSgf(sgf);
  assert.ok(parsed.ok);
  assert.equal(parsed.declaredResult, 'W+R');
  assert.deepEqual(parsed.state.moves, state.moves);
  // A null result writes no RE; an unfinished game with no option has none either.
  assert.ok(!game.goToSgf(state, { result: null }).includes('RE['));
  assert.ok(!game.goToSgf(state).includes('RE['));
});

// ---- Differential test against a naive reference ----
//
// The reference shares no code with the kernel: its own top-left coordinates,
// a string board, a fresh flood fill for every candidate, and superko as a
// Set of every earlier full-board string.

type RefStone = 'B' | 'W';
type RefAttempt =
  | { ok: true; cells: string[]; captured: number }
  | { ok: false; reason: 'occupied' | 'suicide' | 'superko' };

class ReferenceGo {
  cells: string[];
  turn: RefStone = 'B';
  passes = 0;
  scoring = false;
  readonly seen = new Set<string>();
  /** Stone counts of every earlier board: two equal boards have equal counts,
   * so the full-board string is built only when the counts have been seen. */
  readonly seenCounts = new Set<number>([0]);
  readonly stones = { B: 0, W: 0 };
  readonly captured = { B: 0, W: 0 };

  private readonly adjacent: number[][];

  constructor(readonly size: number) {
    this.cells = Array(size * size).fill('.');
    this.seen.add(this.cells.join(''));
    this.adjacent = [];
    for (let index = 0; index < size * size; index += 1) {
      const x = index % size;
      const y = (index - x) / size;
      const out: number[] = [];
      if (x > 0) out.push(index - 1);
      if (x < size - 1) out.push(index + 1);
      if (y > 0) out.push(index - size);
      if (y < size - 1) out.push(index + size);
      this.adjacent.push(out);
    }
  }

  neighbors(index: number): readonly number[] {
    return this.adjacent[index]!;
  }

  private readonly marks: Int32Array = new Int32Array(19 * 19);
  private mark = 0;

  group(cells: readonly string[], index: number): { stones: number[]; liberties: number } {
    // A fresh mark per fill: stones and counted liberties share one array.
    this.mark += 1;
    const mark = this.mark;
    const marks = this.marks;
    const color = cells[index];
    const stones = [index];
    marks[index] = mark;
    let liberties = 0;
    for (let k = 0; k < stones.length; k += 1) {
      for (const next of this.adjacent[stones[k]!]!) {
        if (marks[next] === mark) continue;
        if (cells[next] === '.') {
          marks[next] = mark;
          liberties += 1;
        } else if (cells[next] === color) {
          marks[next] = mark;
          stones.push(next);
        }
      }
    }
    return { stones, liberties };
  }

  /** Places the stone, removes dead enemies, judges, and puts the board back
   * unless `keep` and the move is legal. */
  attempt(index: number, keep = false): RefAttempt {
    const cells = this.cells;
    if (cells[index] !== '.') return { ok: false, reason: 'occupied' };
    cells[index] = this.turn;
    const enemy = this.turn === 'B' ? 'W' : 'B';
    const removed: number[] = [];
    for (const neighbor of this.neighbors(index)) {
      if (cells[neighbor] !== enemy) continue;
      const group = this.group(cells, neighbor);
      if (group.liberties > 0) continue;
      for (const stone of group.stones) {
        cells[stone] = '.';
        removed.push(stone);
      }
    }
    let result: RefAttempt;
    if (this.group(cells, index).liberties === 0) result = { ok: false, reason: 'suicide' };
    else if (this.repeats(removed.length)) result = { ok: false, reason: 'superko' };
    else result = { ok: true, cells: keep ? cells : cells.slice(), captured: removed.length };
    if (!keep || !result.ok) {
      for (const stone of removed) cells[stone] = enemy;
      cells[index] = '.';
    }
    return result;
  }

  /** Legality only, without copying the board. */
  isLegal(index: number): boolean {
    const cells = this.cells;
    if (cells[index] !== '.') return false;
    cells[index] = this.turn;
    const enemy = this.turn === 'B' ? 'W' : 'B';
    const removed: number[] = [];
    for (const neighbor of this.neighbors(index)) {
      if (cells[neighbor] !== enemy) continue;
      const group = this.group(cells, neighbor);
      if (group.liberties > 0) continue;
      for (const stone of group.stones) {
        cells[stone] = '.';
        removed.push(stone);
      }
    }
    const legal = this.group(cells, index).liberties > 0 && !this.repeats(removed.length);
    for (const stone of removed) cells[stone] = enemy;
    cells[index] = '.';
    return legal;
  }

  private countsAfter(removed: number): number {
    const own = this.stones[this.turn] + 1;
    const enemy = this.stones[this.turn === 'B' ? 'W' : 'B'] - removed;
    return this.turn === 'B' ? own * 1000 + enemy : enemy * 1000 + own;
  }

  /** Superko on the board as it stands mid-attempt. */
  private repeats(removed: number): boolean {
    return this.seenCounts.has(this.countsAfter(removed)) && this.seen.has(this.cells.join(''));
  }

  legal(): number[] {
    const out: number[] = [];
    for (let index = 0; index < this.cells.length; index += 1) {
      if (this.isLegal(index)) out.push(index);
    }
    return out;
  }

  play(index: number): void {
    const result = this.attempt(index, true);
    if (!result.ok) throw new Error(`reference refused ${index}: ${result.reason}`);
    this.seen.add(this.cells.join(''));
    this.seenCounts.add(this.countsAfter(result.captured));
    this.stones[this.turn] += 1;
    this.stones[this.turn === 'B' ? 'W' : 'B'] -= result.captured;
    this.captured[this.turn] += result.captured;
    this.turn = this.turn === 'B' ? 'W' : 'B';
    this.passes = 0;
  }

  pass(): void {
    this.passes += 1;
    this.turn = this.turn === 'B' ? 'W' : 'B';
    if (this.passes >= 2) this.scoring = true;
  }

  resume(): void {
    this.scoring = false;
    this.passes = 0;
  }

  score(dead: readonly number[]): {
    black: number;
    white: number;
    neutral: number;
    owner: (RefStone | null)[];
  } {
    const cells = this.cells.slice();
    for (const index of dead) cells[index] = '.';
    const owner: (RefStone | null)[] = cells.map((cell) =>
      cell === '.' ? null : (cell as RefStone),
    );
    const visited = new Set<number>();
    for (let index = 0; index < cells.length; index += 1) {
      if (cells[index] !== '.' || visited.has(index)) continue;
      const region = [index];
      visited.add(index);
      const touches = new Set<string>();
      for (let k = 0; k < region.length; k += 1) {
        for (const next of this.neighbors(region[k]!)) {
          if (cells[next] !== '.') touches.add(cells[next]!);
          else if (!visited.has(next)) {
            visited.add(next);
            region.push(next);
          }
        }
      }
      if (touches.size === 1) {
        const color = [...touches][0] as RefStone;
        for (const point of region) owner[point] = color;
      }
    }
    const black = owner.filter((cell) => cell === 'B').length;
    const white = owner.filter((cell) => cell === 'W').length;
    return { black, white, neutral: cells.length - black - white, owner };
  }
}

/** Kernel point (bottom-left origin) <-> reference index (top-left origin).
 * The flip is its own inverse. */
function flip(point: number, size: number): number {
  const x = point % size;
  const row = (point - x) / size;
  return (size - 1 - row) * size + x;
}

type KernelUnderTest = {
  readonly name: string;
  legalPoints(state: GoState): number[];
  score(state: GoState, dead: number[]): game.GoScore;
};

function realScore(state: GoState, dead: number[]): game.GoScore {
  const result = game.scoreGo(state, dead);
  if (!result.ok) throw new Error(`scoreGo refused ${result.point}: ${result.reason}`);
  return result.score;
}

const KERNEL: KernelUnderTest = {
  name: 'kernel',
  legalPoints: game.getGoLegalPoints,
  score: realScore,
};

function rejectedWith(state: GoState, reason: game.GoMoveRejection): number[] {
  const out: number[] = [];
  const legal = new Set(game.getGoLegalPoints(state));
  for (let point = 0; point < state.board.length; point += 1) {
    if (state.board[point] !== null || legal.has(point)) continue;
    const check = game.checkGoMove(state, { type: 'place', point });
    if (!check.ok && check.reason === reason) out.push(point);
  }
  return out;
}

function boardString(board: readonly (game.GoColor | null)[], size: number): string {
  const cells: string[] = Array(board.length);
  for (let point = 0; point < board.length; point += 1) {
    const color = board[point];
    cells[flip(point, size)] = color === 'black' ? 'B' : color === 'white' ? 'W' : '.';
  }
  return cells.join('');
}

const MUTANTS: KernelUnderTest[] = [
  {
    name: 'superko disabled',
    legalPoints: (state) => [...game.getGoLegalPoints(state), ...rejectedWith(state, 'superko')],
    score: realScore,
  },
  {
    name: 'suicide allowed',
    legalPoints: (state) => [...game.getGoLegalPoints(state), ...rejectedWith(state, 'suicide')],
    score: realScore,
  },
  {
    name: 'dame counted for Black',
    legalPoints: game.getGoLegalPoints,
    score: (state, dead) => {
      const real = realScore(state, dead);
      const ownership = [...real.ownership];
      let moved = 0;
      for (let point = 0; point < ownership.length; point += 1) {
        if (ownership[point] === null) {
          ownership[point] = 'black';
          moved += 1;
        }
      }
      return { ...real, ownership, black: real.black + moved, neutral: real.neutral - moved };
    },
  },
];

/** Superko replaced by simple ko: only the board before the opponent's last
 * move is forbidden. Random games seldom build a longer cycle, so this one is
 * a named weak spot of the differential (the hand case catches it). */
const SIMPLE_KO_MUTANT: KernelUnderTest = {
  name: 'simple ko only',
  legalPoints: (state) => {
    const legal = game.getGoLegalPoints(state);
    const superko = rejectedWith(state, 'superko');
    if (superko.length === 0) return legal;
    const root = game.parseGoPosition(state.root);
    if (!root.ok) throw new Error(root.error);
    const before = game.replayGoMoves(root.state, state.moves.slice(0, -1));
    if (!before.ok) throw new Error('replay failed');
    const forbidden = state.moves.length > 0 ? boardString(before.state.board, state.size) : null;
    const probe = new ReferenceGo(state.size);
    probe.cells = boardString(state.board, state.size).split('');
    probe.turn = state.turn === 'black' ? 'B' : 'W';
    for (const point of superko) {
      const attempt = probe.attempt(flip(point, state.size));
      if (attempt.ok && attempt.cells.join('') !== forbidden) legal.push(point);
    }
    return legal;
  },
  score: realScore,
};

function sorted(points: readonly number[]): number[] {
  return [...points].sort((a, b) => a - b);
}

function compareScore(
  kernel: KernelUnderTest,
  state: GoState,
  ref: ReferenceGo,
  dead: number[],
  where: string,
): string | null {
  const size = state.size;
  const got = kernel.score(state, dead);
  const want = ref.score(dead.map((point) => flip(point, size)));
  if (got.black !== want.black || got.white !== want.white || got.neutral !== want.neutral) {
    return `${where}: score ${got.black}/${got.white}/${got.neutral}, reference ${want.black}/${want.white}/${want.neutral}`;
  }
  for (let point = 0; point < size * size; point += 1) {
    const owner = got.ownership[point];
    const expected = want.owner[flip(point, size)];
    if ((owner === 'black' ? 'B' : owner === 'white' ? 'W' : null) !== expected) {
      return `${where}: ownership differs at ${game.formatGoPoint(point, size)}`;
    }
  }
  const diff = want.black - want.white - got.komi;
  const winner = diff > 0 ? 'black' : diff < 0 ? 'white' : null;
  if (got.winner !== winner || got.margin !== Math.abs(diff))
    return `${where}: winner or margin differs`;
  return null;
}

function runGame(kernel: KernelUnderTest, size: GoBoardSize, seed: number): string | null {
  const random = rng(seed);
  let state = game.createGoState({ size });
  const ref = new ReferenceGo(size);
  const cap = 4 * size * size;
  let resumed = false;
  for (let ply = 0; ; ply += 1) {
    const where = `${size}x${size} seed ${seed} ply ${ply}`;
    if ((state.phase === 'scoring') !== ref.scoring) return `${where}: phase differs`;
    if (state.phase === 'scoring') {
      const dead: number[] = [];
      for (let point = 0; point < state.board.length; point += 1) {
        if (state.board[point] !== null && random() < 0.1) dead.push(point);
      }
      const problem = compareScore(kernel, state, ref, dead, `${where} (scoring)`);
      if (problem) return problem;
      if (!resumed && random() < 0.2) {
        const back = game.resumeGoPlay(state);
        if (!back.ok) return `${where}: resume refused`;
        state = back.state;
        ref.resume();
        resumed = true;
        continue;
      }
      const finished = game.finalizeGo(state, dead);
      if (!finished.ok || finished.state.phase !== 'finished') return `${where}: finalize refused`;
      const sgf = game.parseGoSgf(game.goToSgf(finished.state));
      if (!sgf.ok) return `${where}: SGF import failed: ${sgf.error}`;
      if (sgf.declaredResult !== game.goResultString(finished.state.result!))
        return `${where}: SGF RE differs`;
      assert.deepEqual(sgf.state.moves, finished.state.moves, `${where}: SGF moves`);
      assert.deepEqual(sgf.state.board, finished.state.board, `${where}: SGF board`);
      return null;
    }

    const got = sorted(kernel.legalPoints(state));
    const want = sorted(ref.legal().map((index) => flip(index, size)));
    if (got.join() !== want.join()) {
      const extra = got.filter((point) => !want.includes(point));
      const missing = want.filter((point) => !got.includes(point));
      return `${where}: legal points differ, kernel extra [${extra.map((p) => game.formatGoPoint(p, size))}] missing [${missing.map((p) => game.formatGoPoint(p, size))}]`;
    }
    // Each checkGoMove call re-analyses the board, so the typed reason of
    // every illegal empty point is compared on every fourth ply.
    const legal = new Set(want);
    for (let point = 0; ply % 4 === 0 && point < state.board.length; point += 1) {
      if (state.board[point] !== null || legal.has(point)) continue;
      const check = game.checkGoMove(state, { type: 'place', point });
      const expected = ref.attempt(flip(point, size));
      if (check.ok || expected.ok || check.reason !== expected.reason) {
        return `${where}: rejection reason differs at ${game.formatGoPoint(point, size)}`;
      }
    }
    if (ply % 7 === 0) {
      const problem = compareScore(kernel, state, ref, [], `${where} (mid-game)`);
      if (problem) return problem;
    }

    const own = ref.turn;
    const candidates = want.filter((point) =>
      ref.neighbors(flip(point, size)).some((index) => ref.cells[index] !== own),
    );
    const move: game.GoMove =
      ply >= cap || candidates.length === 0 || random() < 0.03
        ? { type: 'pass' }
        : { type: 'place', point: candidates[Math.floor(random() * candidates.length)]! };
    const played = game.playGoMove(state, move);
    if (!played.ok) return `${where}: kernel refused its own legal move (${played.reason})`;
    state = played.state;
    if (move.type === 'pass') ref.pass();
    else ref.play(flip(move.point, size));

    if (boardString(state.board, size) !== ref.cells.join('')) return `${where}: boards differ`;
    if (state.prisoners.black !== ref.captured.B || state.prisoners.white !== ref.captured.W) {
      return `${where}: prisoners differ`;
    }
    if (state.turn !== (ref.turn === 'B' ? 'black' : 'white')) return `${where}: turn differs`;
    if (ply % 11 === 0) {
      const parsed = game.parseGoPosition(game.goPosition(state));
      if (!parsed.ok) return `${where}: position string rejected: ${parsed.error}`;
      if (
        boardString(parsed.state.board, size) !== ref.cells.join('') ||
        parsed.state.turn !== state.turn ||
        parsed.state.consecutivePasses !== state.consecutivePasses ||
        parsed.state.hash.hi !== state.hash.hi ||
        parsed.state.hash.lo !== state.hash.lo
      ) {
        return `${where}: position string round trip differs`;
      }
    }
  }
}

// 10,300 games by default (about a minute); MISTBOARD_GO_DIFF_SCALE=10 runs
// ten times as many with fresh seeds past the default range.
const SCALE = Math.max(0, Number(process.env.MISTBOARD_GO_DIFF_SCALE ?? '1') || 1);
const DIFF_PLAN: readonly { size: GoBoardSize; games: number }[] = [
  { size: 9, games: Math.round(9300 * SCALE) },
  { size: 13, games: Math.round(800 * SCALE) },
  { size: 19, games: Math.round(200 * SCALE) },
];

for (const { size, games } of DIFF_PLAN) {
  test(`Go kernel matches a naive reference over ${games} seeded ${size}x${size} games`, () => {
    for (let index = 0; index < games; index += 1) {
      const problem = runGame(KERNEL, size, size * 1_000_003 + index);
      assert.equal(problem, null, problem ?? '');
    }
  });
}

test('Go differential catches mutant kernels', (t) => {
  for (const mutant of MUTANTS) {
    let caught = 0;
    for (let index = 0; index < 200; index += 1) {
      if (runGame(mutant, 9, 77_000 + index) !== null) caught += 1;
    }
    t.diagnostic(`${mutant.name}: caught in ${caught} of 200 games`);
    assert.ok(caught > 0, `${mutant.name} passed the differential`);
  }
  let simpleKo = 0;
  for (let index = 0; index < 200; index += 1) {
    if (runGame(SIMPLE_KO_MUTANT, 9, 77_000 + index) !== null) simpleKo += 1;
  }
  // Random games reach this only through passes (a pass, then a ko retake
  // across the scoring resume) or a rare longer cycle; the hand case is the
  // guaranteed catch, so the count is reported, not asserted.
  t.diagnostic(`${SIMPLE_KO_MUTANT.name} (weak spot): caught in ${simpleKo} of 200 games`);
  const back = play(setup(9, ['B1', 'C2', 'D1'], ['A2', 'B2']), 'A1', 'C1');
  assert.ok(SIMPLE_KO_MUTANT.legalPoints(back).includes(pt('B1')), 'simple ko allows the cycle');
  assert.ok(!game.getGoLegalPoints(back).includes(pt('B1')));
});
