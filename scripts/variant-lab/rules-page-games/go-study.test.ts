import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkGoRows,
  type GoEvalRow,
  goDeadFromOwnership,
  goStoredPlies,
  goStudyIntro,
  goStudyTree,
  gradeGoMoves,
} from './go-study.ts';

const ROOT = '9/9/9/9/9/9/9/9/9 b 0 0,0 7.5';
const MOVES = ['E5', 'C3', 'G7', 'D4', 'pass', 'pass'];

// Black's lead by position. Black E5 is KataGo's own move; White C3 gives up
// 3 points; Black G7 gives up 12 (the planted blunder); White D4 is KataGo's
// move; the passes cost nothing.
const LEADS = [0.5, 0.5, 3.5, -8.5, -8.5, -8.5, -8.5];
const BEST = ['E5', 'E3', 'C7', 'D4', 'pass', 'pass', 'pass'];

function rows(leads = LEADS): GoEvalRow[] {
  return leads.map((scoreLead, ply) => ({
    ply,
    turn: ply % 2 === 0 ? 'black' : 'white',
    played: MOVES[ply] ?? null,
    winrate: 0.5 + scoreLead / 40,
    scoreLead,
    best: BEST[ply]!,
    pv: [BEST[ply]!],
    visits: 400,
  }));
}

test('a planted blunder is flagged on points lost, and a KataGo move never is', () => {
  const graded = gradeGoMoves(rows(), MOVES);
  assert.deepEqual(
    graded.map((move) => [move.played, move.mover, move.pointsLost, move.judgment]),
    [
      ['E5', 'black', 0, null],
      ['C3', 'white', 3, 'inaccuracy'],
      ['G7', 'black', 12, 'blunder'],
      ['D4', 'white', 0, null],
      ['pass', 'black', 0, null],
      ['pass', 'white', 0, null],
    ],
  );
  // The mover's own lead: White's C3 went from -0.5 to -3.5 for White.
  assert.deepEqual([graded[1]!.before, graded[1]!.after], [-0.5, -3.5]);
});

test('the grade bands: 2, 5 and 10 points', () => {
  const graded = (lost: number) =>
    gradeGoMoves(rows([0, 0, lost, lost, lost, lost, lost]), MOVES)[1]!.judgment;
  assert.equal(graded(1.9), null);
  assert.equal(graded(2), 'inaccuracy');
  assert.equal(graded(5), 'mistake');
  assert.equal(graded(10), 'blunder');
});

test('the stored record: one ply per position, Black win rate as cp, Black lead in points', () => {
  const plies = goStoredPlies(rows());
  assert.equal(plies.length, MOVES.length + 1);
  assert.deepEqual(plies[3], {
    ply: 3,
    cp: Math.round((2 * (0.5 - 8.5 / 40) - 1) * 1000),
    mate: null,
    best: 'D4',
    pv: ['D4'],
    scoreLead: -8.5,
  });
  for (const ply of plies)
    assert.deepEqual(Object.keys(ply).sort(), ['best', 'cp', 'mate', 'ply', 'pv', 'scoreLead']);
});

test('the tree carries the blunder glyph and its note on the move that earned it', () => {
  const tree = goStudyTree({
    rootFen: ROOT,
    moves: MOVES,
    graded: gradeGoMoves(rows(), MOVES),
    intro: 'intro',
  });
  assert.equal(tree.rootFen, ROOT);
  const line = [];
  for (let node = tree.root.children[0]; node; node = node.children[0]) line.push(node);
  assert.deepEqual(
    line.map((node) => node.uci),
    MOVES,
  );
  assert.deepEqual(line[2]!.annotations, {
    glyphs: [4],
    comments: [
      {
        text: 'This gave up 12 points. KataGo preferred C7.',
        i18n: {
          'zh-Hans': '这一手损失 12 目。KataGo 认为应下 C7。',
          'zh-Hant': '這一手損失 12 目。KataGo 認為應下 C7。',
        },
      },
    ],
  });
  assert.deepEqual(line[1]!.annotations?.glyphs, [6]);
  assert.equal(line[0]!.annotations, undefined);
});

test('dead stones come from KataGo ownership, top row first', () => {
  // 3x3: a Black stone at A1 (bottom left) in White's area, a White stone at
  // C3 (top right) in White's area, a Black stone at B2 in Black's.
  const board: ('black' | 'white' | null)[] = Array(9).fill(null);
  board[0] = 'black'; // A1
  board[4] = 'black'; // B2
  board[8] = 'white'; // C3
  const ownership = [
    [-0.2, -0.3, -0.9], // row 3
    [0.1, 0.8, 0.0], // row 2
    [-0.95, 0.0, 0.0], // row 1
  ].flat();
  assert.deepEqual(goDeadFromOwnership(board, 3, ownership), [0]);
  assert.throws(() => goDeadFromOwnership(board, 3, ownership.slice(1)), /8 points/);
});

test('rows that do not follow the game are refused', () => {
  assert.throws(() => checkGoRows(rows().slice(1), MOVES), /rows for/);
  const off = rows();
  off[2] = { ...off[2]!, played: 'A1' };
  assert.throws(() => checkGoRows(off, MOVES), /row 2 played A1/);
});

test("the study intro names the game record's komi", () => {
  const intro = goStudyIntro({
    black: 'KataGo Level 7',
    white: 'KataGo Level 8',
    komi: 7,
    visits: 250,
  });
  assert.match(intro, /on a 9x9 board, 7 komi, area scoring/);
  assert.doesNotMatch(intro, /7\.5/);
});
