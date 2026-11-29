import assert from 'node:assert/strict';
import test from 'node:test';
import { attachPilotEvidence } from './build-puzzle-board-review.ts';
import { positionAt, type ReviewCase, traceLine } from './puzzle-review/model.ts';

function fixture(): ReviewCase {
  return {
    id: 'puzzle',
    code: 'test',
    puzzleHash: 'hash',
    decision: {
      disposition: 'withhold-candidate',
      reason: 'insufficient-separation',
      firstProblemPly: 0,
    },
    puzzle: {
      title: 'Material',
      goal: { type: 'winning-advantage' },
      initial: {
        id: 'puzzle',
        moveNumber: 1,
        progressClock: 3,
        positionCounts: {},
        status: { type: 'playing', turn: 'red' },
        board: {
          d1: { color: 'red', role: 'general' },
          e10: { color: 'black', role: 'general' },
          a1: { color: 'red', role: 'chariot' },
          a5: { color: 'black', role: 'horse' },
        },
      },
      solution: [
        { from: 'a1', to: 'a5' },
        { from: 'e10', to: 'e9' },
        { from: 'a5', to: 'a6' },
      ],
    },
    positions: [
      {
        solutionPly: 0,
        source: 'corpus',
        searches: [
          { lines: [{ rank: 1, score: { cp: 300, mate: null }, depth: 22, pvUci: ['a0a4'] }] },
        ],
      },
    ],
  };
}
const profile = {
  engineRef: 'engine',
  patchSha256: 'patch',
  networkSha256: 'net',
  binarySha256: 'binary',
};

test('line playback uses the selected solver position and leaves source puzzle history untouched', () => {
  const c = fixture(),
    before = JSON.stringify(c.puzzle);
  const initial = traceLine(c.puzzle.initial, ['a0a4', 'e9e8', 'a4a5']);
  assert.equal(initial.steps[0]?.captured, 'horse');
  assert.equal(initial.steps[0]?.san, 'Rxa5');
  assert.equal(initial.states[1]?.board.a5?.role, 'chariot');
  assert.equal(initial.states[1]?.board.a1, undefined);
  const later = positionAt(c.puzzle, 2);
  assert.equal(later.board.e9?.role, 'general');
  const branch = traceLine(later, ['a4a5']);
  assert.equal(branch.steps[0]?.san, 'Ra6');
  assert.equal(branch.states[1]?.board.a6?.role, 'chariot');
  assert.equal(JSON.stringify(c.puzzle), before);
  assert.throws(() => traceLine(later, ['a0a4']), /Illegal continuation/);
  assert.throws(() => positionAt(c.puzzle, 3), /Invalid puzzle position/);
});

test('earlier-pilot evidence fills a later unsearched turn without replacing matched corpus scores', () => {
  const c = fixture();
  const pilot = {
    summary: { profile },
    cases: [
      {
        id: c.id,
        positions: [
          {
            ply: 2,
            state: positionAt(c.puzzle, 2),
            error: null,
            complete: true,
            searches: [
              { lines: [{ rank: 1, score: { cp: 600, mate: null }, depth: 24, tokens: ['a4a5'] }] },
            ],
            forcedSearches: [],
          },
        ],
      },
    ],
  };
  attachPilotEvidence([c], profile, pilot);
  assert.deepEqual(
    c.positions.map((p) => [p.solutionPly, p.source]),
    [
      [0, 'corpus'],
      [2, 'pilot'],
    ],
  );
  assert.equal(c.positions[0]?.searches[0]?.lines[0]?.score.cp, 300);
  assert.equal(c.positions[1]?.searches[0]?.lines[0]?.pvUci[0], 'a4a5');
  const changed = structuredClone(pilot);
  delete changed.cases[0]!.positions[0]!.state.board.a5;
  assert.throws(() => attachPilotEvidence([fixture()], profile, changed), /Pilot position changed/);
  assert.throws(
    () => attachPilotEvidence([fixture()], { ...profile, networkSha256: 'different' }, pilot),
    /Pilot profile mismatch/,
  );
  assert.throws(() => attachPilotEvidence([fixture()], {}, pilot), /Missing engine profile/);
});
