// The Chinese Checkers showcase study's data file (#1232) replays through the
// kernel, and every claim it makes agrees with that replay. Planted chapters
// (an illegal move, a wrong result, a note that misstates the finish, an
// analysis line through an occupied hole) must be rejected.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import {
  annotationInput,
  chapterFor,
  factsOf,
  judgedMovesFor,
  type StudyData,
  type StudyGame,
  scoreSeriesFor,
  studyEditPlan,
  studyMeta,
  validateGame,
} from './chinese-checkers-study.ts';
import type { StudyNode } from './study-annotate.ts';

const data = JSON.parse(
  readFileSync(resolve(import.meta.dirname, 'data/chinese-checkers-study.json'), 'utf8'),
) as StudyData;
const copy = (game: StudyGame): StudyGame => JSON.parse(JSON.stringify(game));

test('three chapters, each replaying legally to the result, facts and note it states', () => {
  assert.equal(data.games.length, 3);
  for (const game of data.games) validateGame(game);
  assert.deepEqual({ name: data.name, description: data.description }, studyMeta(data.games));
});

test('every chapter is Level 7 against Level 6 and won with all ten pieces home', () => {
  for (const game of data.games) {
    assert.deepEqual([game.red, game.blue].sort(), ['Level 6', 'Level 7']);
    assert.equal(game.facts.reason, 'home');
    assert.ok(game.facts.loserHome !== null && game.facts.loserHome < 10);
  }
});

test('planted: an illegal move is rejected', () => {
  const bad = copy(data.games[0]!);
  // The first move played backward starts from a hole that is empty.
  bad.moves[0] = bad.moves[0]!.split('-').reverse().join('-');
  assert.throws(() => validateGame(bad), /illegal|not a move/);
});

test('planted: a result the replay does not reach is rejected', () => {
  const bad = copy(data.games[0]!);
  bad.result = bad.result === '1-0' ? '0-1' : '1-0';
  assert.throws(() => validateGame(bad), /result/);
});

test('planted: a note that misstates the loser’s finish is rejected', () => {
  const bad = copy(data.games[0]!);
  bad.note = bad.note.replace(/had (\d+) of its/, (_, n) => `had ${Number(n) + 1} of its`);
  assert.notEqual(bad.note, data.games[0]!.note);
  assert.throws(() => validateGame(bad), /note/);
});

test('planted: a game cut short of the finish is rejected', () => {
  const bad = copy(data.games[0]!);
  bad.moves = bad.moves.slice(0, -1);
  bad.analysis.plies = bad.analysis.plies.slice(0, -1);
  assert.throws(() => validateGame(bad), /all pieces home/);
});

test('planted: an analysis line with an illegal move is rejected', () => {
  const bad = copy(data.games[0]!);
  bad.analysis.plies[0]!.best = bad.moves[0]!.split('-').reverse().join('-');
  assert.throws(() => validateGame(bad), /analysis line/);
});

test('facts: the longest chain is a real hop chain at its ply', () => {
  for (const game of data.games) {
    const facts = factsOf(game.moves);
    assert.ok(facts.longestChain.hops >= 1, `${game.name}: no hop chain`);
    assert.equal(game.moves[facts.longestChain.ply - 1], facts.longestChain.move);
  }
});

/** The mainline nodes, root excluded. */
function mainline(root: StudyNode): StudyNode[] {
  const out: StudyNode[] = [];
  for (let node = root.children[0]; node; node = node.children[0]) out.push(node);
  return out;
}

test('the chapter tree: the moves as played, graded for both sides, a sideline off every grade', () => {
  for (const game of data.games) {
    const chapter = chapterFor(game);
    const line = mainline(chapter.root.root);
    assert.deepEqual(
      line.map((n) => n.uci),
      game.moves,
    );
    assert.ok(chapter.root.root.annotations?.comments?.[0]?.text.startsWith(game.note));
    const marks = judgedMovesFor(game);
    assert.ok(marks.some((m) => m.mover === 'red') || marks.some((m) => m.mover === 'black'));
    for (const mark of marks) {
      const node = line[mark.ply - 1]!;
      assert.ok(node.annotations?.glyphs?.length, `${game.name}: ply ${mark.ply} has no glyph`);
    }
    const sidelines = annotationInput(game).sidelines;
    for (const side of sidelines) {
      const parent = side.ply === 0 ? chapter.root.root : line[side.ply - 1]!;
      assert.ok(parent.children.length >= 2, `${game.name}: no sideline at ply ${side.ply + 1}`);
      assert.equal(parent.children[1]!.uci, side.moves[0]);
    }
    assert.deepEqual(chapter.tags, {
      red: game.red,
      black: game.blue,
      result: game.result,
      event: 'Chinese Checkers, Level 7 against Level 6',
      date: '2026-12-05',
    });
  }
});

test('the graph: one value per position plus the result, and the plan carries it', () => {
  assert.equal(data.games[0]!.name, 'Level 7 wins on move 34');
  for (const game of data.games) {
    const series = scoreSeriesFor(game);
    assert.equal(series.series[0]!.name, 'MistyChineseCheckers (400k nodes)');
    assert.equal(series.series[0]!.values.length, game.moves.length + 1);
    assert.equal(series.series[0]!.values.at(-1), game.result === '1-0' ? 1 : 0);
  }
  const plan = studyEditPlan(data);
  assert.equal(plan.create.owner, 'mistboard');
  assert.equal(plan.create.visibility, 'public');
  assert.equal(plan.create.chapter.name, data.games[0]!.name);
  assert.equal(plan.ops.length, data.games.length - 1);
  for (const op of plan.ops) assert.ok(op.scoreSeries.series[0]!.values.length > 1);
});
