// Every weekly problem goes to readers as "one first move works". This proves
// it on each run, and proves the prover: it must reject problems that are known
// to be unsound, for the reason they are unsound.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { getStandardXiangqiLegalMoves, parseStandardXiangqiFen } from '@mistboard/game';
import { buildChapter, planSeed, STUDY } from './weekly-problems/chapter.mjs';
import { checkProblem, checkTexts, loadProblems } from './weekly-problems/check.mjs';
import {
  judge,
  legalMoves,
  moveCode,
  moveName,
  parseFen,
  play,
} from './weekly-problems/solver.mjs';

const { problems } = loadProblems();

test('every listed problem is sound, and its stored proof is current', () => {
  assert.equal(problems.length, 12);
  for (const problem of problems) {
    const { faults, proved } = checkProblem(problem);
    assert.deepEqual([...faults, ...checkTexts(problem)], [], problem.id);
    assert.deepEqual(problem.defences, proved.defences, problem.id);
    assert.deepEqual(problem.verification.exact, proved.exact, problem.id);
    assert.equal(problem.verification.engine.agrees, true, problem.id);
  }
  assert.equal(new Set(problems.map((p) => p.id)).size, 12);
  assert.equal(new Set(problems.map((p) => p.fen.split(' ')[0])).size, 12);
});

test('a seed adds the next problems only, and never shows one early', () => {
  const titles = (plan) => plan.add.map((problem) => problem.title.en);
  const chapter = (i, gamebook = true) => ({
    id: `c${i}`,
    name: problems[i].title.en,
    gamebook,
  });
  assert.deepEqual(titles(planSeed(null, problems, 1)), [problems[0].title.en]);
  assert.equal(planSeed(null, problems, 1).create, true);
  assert.deepEqual(titles(planSeed([chapter(0)], problems, 2)), [problems[1].title.en]);
  // Run twice: nothing to do.
  const again = planSeed([chapter(0), chapter(1)], problems, 2);
  assert.deepEqual([again.create, again.add, again.hide], [false, [], []]);
  // A chapter a dead run left showing its solution is repaired.
  assert.deepEqual(planSeed([chapter(0, false)], problems, 1).hide, ['c0']);
  assert.throws(() => planSeed([chapter(1)], problems, 2), /chapter 1 is/);
  for (const bad of [Number.NaN, 0, 1.5, 13]) {
    assert.throws(() => planSeed(null, problems, bad), /--through/);
  }
});

test("every email's problem is on the list, under that name", () => {
  const source = readFileSync(
    new URL('../apps/server/src/weekly-email-issues.ts', import.meta.url),
    'utf8',
  );
  const named = [...source.matchAll(/^ {4}problem: '([^']+)',$/gm)].map((match) => match[1]);
  assert.equal(named.length, [...source.matchAll(/^ {4}id: '/gm)].length);
  assert.deepEqual(
    named,
    problems.slice(0, named.length).map((problem) => problem.title.en),
  );
});

/** A listed problem with a different position or claim, everything else kept. */
const planted = (fen, mateIn, solution) => ({ ...problems[0], fen, mateIn, solution });

test('an unsound problem on the list is rejected, for the right reason', () => {
  const cases = [
    // Sandbags Dam the River, a classical mate in 3 with a choice after one defence.
    [
      '3k1a2N/4a4/2n5r/N2C1P3/9/C8/9/3A1c3/3pAr1n1/4K3c r - - 0 1',
      3,
      'a7c8 d10e10 a5e5 d10d9 e5e9',
      /there is a choice/,
    ],
    // The Horned Beast Bars the Way: two first moves mate in the same four.
    ['3k3c1/r3P4/r2a5/N8/C8/9/9/3R2n2/4Ap3/1R1AK3c r - - 0 1', 4, 'b1b10', /2 first moves win/],
    // Claimed one move longer than it takes.
    ['5kc1c/1C2P4/b4N3/4P4/9/9/9/9/4p3r/2RK5 r - - 0 1', 3, 'c1c10', /mates faster, in 2/],
    // Claimed one move shorter.
    ['4k4/3P2P2/b2N2R2/7r1/2b6/9/9/3n5/4p3r/2R2K3 r - - 0 1', 2, 'g8e8', /no forced mate in 2/],
    // Wins, but by leaving Black without a move: not a mate to a reader.
    [
      '3ak4/4a1P2/9/9/9/8R/9/9/5r3/4KA3 r - - 0 1',
      3,
      'i5i10 f2f10 i10g10 f10g10 g9g10',
      /without a check/,
    ],
    // Black to move.
    ['4k4/3P2P2/b2N2R2/7r1/2b6/9/9/3n5/4p3r/2R2K3 b - - 0 1', 3, 'g8e8', /Red is not to move/],
  ];
  for (const [fen, mateIn, solution, reason] of cases) {
    const { faults } = checkProblem(planted(fen, mateIn, solution.split(' ')));
    assert.match(faults.join('; '), reason, fen);
  }
  // A sound position with the wrong solution printed under it.
  const { fen, mateIn, solution } = problems[0];
  const wrong = planted(fen, mateIn, [...solution.slice(0, -1), 'c1c8']);
  assert.match(checkProblem(wrong).faults.join('; '), /not in the proved tree/);
});

// The verdicts of the public audit study (mistboard.com/study/dMzqT71w), reached
// by a different solver. Checks only, because these run to seven moves.
test('the prover agrees with the published audit of the manuals', () => {
  const audit = [
    [
      'Joining Forces Against the Yellow Turbans',
      6,
      '5ab2/3ka4/2Ncb4/9/9/C8/9/3R3r1/3rAp3/4K4 r - - 0 1',
      'sound',
    ],
    [
      'Rats Fighting Over a Burrow',
      7,
      '3k2b2/4P4/crR1b2Rc/9/9/9/9/1C3N1C1/4p1r2/2p2K3 r - - 0 1',
      /there is a choice/,
    ],
    [
      'One Torch for Epang Palace',
      7,
      '4k1br1/r3aPRN1/2Rab1P1n/6C2/9/9/9/5A3/3p1p2n/4K2c1 r - - 0 1',
      /there is a choice/,
    ],
    [
      'The Horned Beast Bars the Way',
      4,
      '3k3c1/r3P4/r2a5/N8/C8/9/9/3R2n2/4Ap3/1R1AK3c r - - 0 1',
      /2 first moves win/,
    ],
    [
      'The Maple Stripped of Its Red',
      8,
      '2b1k1r2/N2PcP2R/R2aba2r/n3C3C/2n3p2/9/2c1p1p2/3p1K3/4p4/9 r - - 0 1',
      /first moves win/,
    ],
    [
      'Racing for the Boat at the Ford',
      7,
      '2bak4/4aPP2/4b4/3N5/2r1C4/9/9/C2R2nr1/4Ap3/3AK3c r - - 0 1',
      /mates faster, in 4/,
    ],
    [
      'Recommending a Worthy on Horseback',
      7,
      '3k1ab2/n1P6/3ab4/2pN5/4p1c2/1N7/9/4B4/5p3/1rBCK1Crc r - - 0 1',
      /mates faster, in 5/,
    ],
  ];
  for (const [name, n, fen, verdict] of audit) {
    const report = judge(fen, n, { checksOnly: true });
    if (verdict === 'sound') assert.equal(report.sound, true, name);
    else assert.match(report.faults.join('; '), verdict, name);
  }
  const [, n, fen] = audit.find(([name]) => name === 'The Horned Beast Bars the Way');
  assert.match(judge(fen, n).faults.join('; '), /2 first moves win/, 'full width');
});

function toFen(board, side) {
  const rows = [];
  for (let rank = 9; rank >= 0; rank -= 1) {
    let row = '';
    for (let file = 0; file < 9; file += 1) {
      const piece = board[rank * 9 + file];
      const letter = '1kabnrcp'[Math.abs(piece)];
      row += piece > 0 ? letter.toUpperCase() : letter;
    }
    rows.push(row.replace(/1+/g, (run) => String(run.length)));
  }
  return `${rows.join('/')} ${side === 1 ? 'r' : 'b'} - - 0 1`;
}

test('the move generator matches the game package', () => {
  const compare = (board, side) => {
    const parsed = parseStandardXiangqiFen(toFen(board, side));
    assert.equal(parsed.ok, true, parsed.error);
    const theirs = getStandardXiangqiLegalMoves(parsed.state).map((m) => `${m.from}${m.to}`);
    const ours = legalMoves(board, side).map((m) => moveName(m.move));
    assert.deepEqual(ours.sort(), theirs.sort());
  };
  let seed = 7;
  const random = (n) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const start = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR r - - 0 1';
  let positions = 0;
  for (const fen of [start, start, start, ...problems.map((p) => p.fen)]) {
    let { board, side } = parseFen(fen);
    for (let ply = 0; ply < (fen === start ? 60 : 12); ply += 1) {
      compare(board, side);
      positions += 1;
      const moves = legalMoves(board, side);
      if (moves.length === 0) break;
      board = moves[random(moves.length)].next;
      side = -side;
    }
  }
  assert.ok(positions > 200, `${positions} positions compared`);
});

test('a chapter plays legally and says nothing about the answer before it is found', () => {
  for (const problem of problems) {
    const chapter = buildChapter(problem);
    const main = [];
    for (let node = chapter.root.root.children[0]; node; node = node.children[0]) main.push(node);
    assert.deepEqual(
      main.map((n) => n.uci),
      problem.solution,
      problem.id,
    );

    let { board, side } = parseFen(problem.fen);
    for (const node of main) {
      assert.ok(
        legalMoves(board, side).some((m) => moveName(m.move) === node.uci),
        node.uci,
      );
      board = play(board, moveCode(node.uci));
      side = -side;
    }

    // Every reply Black has is in the tree, on and off the printed line.
    const first = play(parseFen(problem.fen).board, moveCode(problem.solution[0]));
    assert.deepEqual(
      main[0].children.map((n) => n.uci).sort(),
      legalMoves(first, -1)
        .map((m) => moveName(m.move))
        .sort(),
    );

    // Red's own moves carry no text until the last one, and what is shown on the
    // way (prompt, count) names no point on the board.
    const shown = [chapter.root.root, ...main.slice(0, -1)];
    for (const node of shown) {
      for (const { text, i18n } of node.annotations?.comments ?? []) {
        for (const t of [text, ...Object.values(i18n)]) assert.doesNotMatch(t, /[a-i](10|[1-9])/);
      }
    }
    assert.match(main.at(-1).annotations.comments[0].text, /no\. \d+\.$/);
    for (const name of [chapter.name, STUDY.name, STUDY.description]) {
      assert.doesNotMatch(name, /[a-i](10|[1-9])\b/);
    }
  }
});
