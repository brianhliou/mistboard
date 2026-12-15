import assert from 'node:assert/strict';
import test from 'node:test';
import {
  readXiangqiPositionOnlyPuzzle,
  validateStandardXiangqiPuzzle,
  type XiangqiPuzzle,
} from '@mistboard/game';
import {
  positionPacketFixture,
  positionPuzzleFixture,
} from './fixtures/xiangqi-position-packet.js';
import {
  readXiangqiPositionPacket,
  XIANGQI_POSITION_PACKET_V2_ENGINE,
  XIANGQI_POSITION_PACKET_V2_PROFILE,
  XIANGQI_POSITION_PACKET_V2_VERSION,
  type XiangqiPositionPacketV2,
  xiangqiPositionPacketHash,
  xiangqiPositionPuzzleHash,
} from './xiangqi-puzzle-position-packet.js';

test('position-only mate and advantage packets bind every solver turn', () => {
  for (const winning of [false, true]) {
    const packet = positionPacketFixture(winning);
    assert.equal(readXiangqiPositionPacket(packet).items.length, 1);
    assert.match(xiangqiPositionPacketHash(packet), /^[a-f0-9]{64}$/);
  }
});

test('complete serialized position-only payload contains no game history or reference', () => {
  const puzzle = readXiangqiPositionOnlyPuzzle(positionPuzzleFixture());
  const text = JSON.stringify(puzzle);
  for (const marker of ['sourceGame', 'history', 'moveLog', 'lastMove', 'showcaseSourceGameId'])
    assert.ok(!text.includes(marker));
  assert.deepEqual(puzzle.initial.positionCounts, {});
  assert.ok(puzzle.credit?.event);
});

test('a legal forced-start line cannot acquire approval from a claimed winning score', () => {
  const puzzle = positionPuzzleFixture(true);
  puzzle.initial.board = {
    e1: { color: 'red', role: 'general' },
    a3: { color: 'red', role: 'chariot' },
    d10: { color: 'black', role: 'general' },
    e3: { color: 'black', role: 'chariot' },
    d2: { color: 'black', role: 'chariot' },
    h2: { color: 'black', role: 'horse' },
  };
  puzzle.solution = [
    { from: 'a3', to: 'e3' },
    { from: 'h2', to: 'f3' },
    { from: 'e3', to: 'f3' },
  ];
  assert.equal(validateStandardXiangqiPuzzle(puzzle as XiangqiPuzzle).ok, true);
  assert.throws(() => readXiangqiPositionOnlyPuzzle(puzzle), /starting choice/);
});

function plant(root: unknown, path: string, value: unknown) {
  const keys = path.split('.');
  let target = root as Record<string, unknown>;
  for (const key of keys.slice(0, -1)) target = target[key] as Record<string, unknown>;
  const key = keys.at(-1)!;
  if (value === undefined) delete target[key];
  else target[key] = value;
}

test('planted history is refused at every nesting level', () => {
  for (const [path, value] of [
    ['sourceGame', { gameId: 'PRIVATE_GAME', ply: 50 }],
    ['initial.moveLog', ['PRIVATE_HISTORY']],
    ['initial.lastMove', { from: 'a1', to: 'a2' }],
    ['initial.positionCounts', { PRIVATE_HISTORY: 1 }],
    ['solution.0.history', 'PRIVATE_HISTORY'],
    ['credit.history', 'PRIVATE_HISTORY'],
  ] as const) {
    const puzzle = structuredClone(positionPuzzleFixture());
    plant(puzzle, path, value);
    assert.throws(() => readXiangqiPositionOnlyPuzzle(puzzle));
  }
});

test('missing credit, misleading goal, invalid link and untyped rule stamps are refused', () => {
  for (const [path, value] of [
    ['credit.event', undefined],
    ['credit.red', ''],
    ['credit.url', 'javascript:alert(1)'],
    ['title', 'Find the winning move'],
    ['initial.progressClockLimit', '60'],
  ] as const) {
    const puzzle = structuredClone(positionPuzzleFixture());
    plant(puzzle, path, value);
    assert.throws(() => readXiangqiPositionOnlyPuzzle(puzzle));
  }
});

test('changed puzzle, engine, profile, review or incomplete audit fail closed', () => {
  for (const [path, value] of [
    ['items.0.puzzle.credit.event', 'Different event'],
    ['engine.networkSha256', '0'.repeat(64)],
    ['engine.binarySha256', '0'.repeat(64)],
    ['verificationProfile.baselineNodes.1', 1_000_000],
    ['items.0.review.puzzleHash', '0'.repeat(64)],
    ['items.0.audit.turns.length', 1],
    ['items.0.audit.turns.0.mateGoalAttempts.0.complete', false],
    ['items.0.audit.turns.0.mateGoalAttempts.0.winningMoves.1', { from: 'a1', to: 'a2' }],
  ] as const) {
    const packet = structuredClone(positionPacketFixture());
    plant(packet, path, value);
    assert.throws(() => readXiangqiPositionPacket(packet));
  }
});

test('winning-advantage scores, depth and legal alternatives are recomputed', () => {
  for (const [path, value] of [
    ['items.0.audit.turns.0.searches.1.lines.1.score.cp', 999],
    ['items.0.audit.turns.0.searches.1.lines.0.depth', 1],
    ['items.0.audit.turns.0.searches.1.lines.1.pvUci', ['a9a0']],
    ['items.0.audit.turns.0.searches.1.lines.length', 2],
    ['items.0.audit.turns.0.searches.1.nodes', 1],
  ] as const) {
    const packet = structuredClone(positionPacketFixture(true));
    plant(packet, path, value);
    assert.throws(() => readXiangqiPositionPacket(packet));
  }
});

test('reading a packet detaches its puzzle and receipts from mutable caller data', () => {
  const value = positionPacketFixture();
  const result = readXiangqiPositionPacket(value);
  value.items[0]!.puzzle.credit!.event = 'mutated';
  value.items[0]!.audit.turns.length = 0;
  assert.notEqual(result.items[0]!.puzzle.credit!.event, 'mutated');
  assert.equal(result.version, 'xiangqi-position-packet-v1');
  assert.equal(result.items[0]!.audit.turns.length, 2);
});

function positionPacketV2Fixture(winning = false): XiangqiPositionPacketV2 {
  const puzzle = readXiangqiPositionOnlyPuzzle({
    ...positionPuzzleFixture(winning),
    credit: { ...positionPuzzleFixture(winning).credit, year: 2024 },
  });
  const puzzleHash = xiangqiPositionPuzzleHash(puzzle);
  return {
    version: XIANGQI_POSITION_PACKET_V2_VERSION,
    source: 'dpxq',
    profile: { ...XIANGQI_POSITION_PACKET_V2_PROFILE },
    engine: { ...XIANGQI_POSITION_PACKET_V2_ENGINE },
    items: [
      {
        puzzle,
        verdict: {
          puzzleHash,
          runId: 'full-v5-r1-3-1206',
          evals: 6,
          verifyBestCp: winning ? 520 : 29998,
          verifySecondCp: winning ? -50 : 200,
          solutionPlies: puzzle.solution.length,
          proofs: winning
            ? []
            : [
                {
                  move: { ...puzzle.solution[0]! },
                  mateIn: 2,
                  method: 'kernel',
                  verdict: 'pass',
                  reason: 'unique-within-mate-goal',
                },
              ],
        },
        review: { puzzleHash, note: 'Stratified v5 sample reviewed 2026-12-06' },
      },
    ],
  };
}

test('v2 position-only mate and winning packets validate and hash cleanly', () => {
  for (const winning of [false, true]) {
    const packet = positionPacketV2Fixture(winning);
    const parsed = readXiangqiPositionPacket(packet);
    assert.equal(parsed.version, XIANGQI_POSITION_PACKET_V2_VERSION);
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.items[0]!.puzzle.credit?.year, 2024);
    assert.match(xiangqiPositionPacketHash(packet), /^[a-f0-9]{64}$/);
  }
});

test('v2 position packets fail closed on tampered profile, verdict, proofs or planted fields', () => {
  for (const [path, value] of [
    ['profile.profileHash', '0'.repeat(64)],
    ['engine.engineId', 'pikafish-other'],
    ['engine.networkSha256', '0'.repeat(64)],
    ['items.0.verdict.puzzleHash', '0'.repeat(64)],
    ['items.0.verdict.runId', 'BAD RUN'],
    ['items.0.verdict.evals', -1],
    ['items.0.verdict.verifySecondCp', 29998],
    ['items.0.verdict.proofs.length', 0],
    ['items.0.verdict.proofs.0.move.to', 'a1'],
    ['items.0.verdict.proofs.0.mateIn', 3],
    ['items.0.verdict.scan', { ply: 10 }],
    ['items.0.review.puzzleHash', '0'.repeat(64)],
  ] as const) {
    const packet = structuredClone(positionPacketV2Fixture(false));
    plant(packet, path, value);
    assert.throws(() => readXiangqiPositionPacket(packet), `expected failure for ${path}`);
  }
  for (const [path, value] of [
    ['items.0.verdict.verifyBestCp', 250],
    ['items.0.verdict.verifySecondCp', 400],
  ] as const) {
    const packet = structuredClone(positionPacketV2Fixture(true));
    plant(packet, path, value);
    assert.throws(() => readXiangqiPositionPacket(packet), `expected failure for ${path}`);
  }
});
