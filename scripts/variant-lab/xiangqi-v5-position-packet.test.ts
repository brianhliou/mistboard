import assert from 'node:assert/strict';
import test from 'node:test';
import {
  XIANGQI_POSITION_PACKET_V2_ENGINE,
  XIANGQI_POSITION_PACKET_V2_PROFILE,
  XIANGQI_POSITION_PACKET_V2_VERSION,
} from '../../apps/server/src/xiangqi-puzzle-position-packet.ts';
import {
  applyStandardXiangqiMove,
  createInitialXiangqiState,
  standardXiangqiPositionKey,
  type XiangqiMove,
} from '../../packages/game/src/index.ts';
import {
  buildXiangqiV5PositionPacket,
  parsePlayedOnYear,
  type V5RunInput,
} from './xiangqi-v5-position-packet.ts';

function makeSampleRun(
  idSuffix: string,
  gameId = 'dpxq-9999',
): {
  run: V5RunInput;
  posKey: string;
} {
  const moves: XiangqiMove[] = [
    { from: 'h3', to: 'h10' },
    { from: 'i10', to: 'h10' },
    { from: 'b3', to: 'b10' },
    { from: 'a7', to: 'a6' },
    { from: 'b10', to: 'd10' },
  ];
  let state = createInitialXiangqiState(`xq-mined-${gameId}-2`);
  for (const move of moves.slice(0, 2)) state = applyStandardXiangqiMove(state, move);
  const initial = {
    id: `xq-mined-${gameId}-2`,
    board: state.board,
    status: state.status,
    moveNumber: 1,
    progressClock: 0,
    positionCounts: {},
    progressClockLimit: 60,
  };
  const puzzle = {
    kind: 'puzzle-review',
    publishable: false,
    policyVersion: XIANGQI_POSITION_PACKET_V2_PROFILE.profileId,
    id: `xq-mined-${gameId}-2`,
    variant: 'xiangqi',
    title: 'Red winning advantage',
    initial,
    solution: moves.slice(2),
    goal: { type: 'winning-advantage', winner: 'red', centipawns: 520 },
    themes: ['winning', 'winning-material', 'middlegame'],
    credit: {
      name: 'DPXQ',
      event: `Test Championship ${idSuffix}`,
      red: 'Red Player',
      black: 'Black Player',
      url: 'http://www.dpxq.com/hldcg/search/view_m_9999.html',
    },
  };
  return {
    posKey: standardXiangqiPositionKey(initial as Parameters<typeof standardXiangqiPositionKey>[0]),
    run: {
      runId: `test-v5-${idSuffix}`,
      profileId: XIANGQI_POSITION_PACKET_V2_PROFILE.profileId,
      profileHash: XIANGQI_POSITION_PACKET_V2_PROFILE.profileHash,
      engineId: XIANGQI_POSITION_PACKET_V2_ENGINE.engineId,
      packets: [puzzle],
      setupGames: [{ id: gameId, moves: moves.slice(0, 2) }],
      judgments: [
        {
          gameId,
          postBlunderPly: 2,
          verdict: 'pass',
          evidence: {
            evals: 8,
            verifyBestCp: 520,
            verifySecondCp: -40,
            solutionPlies: 3,
          },
        },
      ],
    },
  };
}

test('parsePlayedOnYear accepts YYYY and YYYY-MM-DD and rejects non-years', () => {
  assert.equal(parsePlayedOnYear('1989'), 1989);
  assert.equal(parsePlayedOnYear('2024-05-12'), 2024);
  assert.equal(parsePlayedOnYear('unknown'), undefined);
  assert.equal(parsePlayedOnYear('99'), undefined);
  assert.equal(parsePlayedOnYear(null), undefined);
});

test('buildXiangqiV5PositionPacket binds setupMove, enriches credit year, and dedupes across runs', () => {
  const first = makeSampleRun('r1', 'dpxq-9999');
  const duplicate = makeSampleRun('r2', 'dpxq-9998');
  const { packet, packetSha256, stats } = buildXiangqiV5PositionPacket({
    runs: [first.run, duplicate.run],
    reviewNote: 'Reviewed v5 sample 2026-12-06',
    yearsByGameId: new Map([['dpxq-9999', 2023]]),
  });
  assert.equal(packet.version, XIANGQI_POSITION_PACKET_V2_VERSION);
  assert.match(packetSha256, /^[a-f0-9]{64}$/);
  assert.equal(stats.total, 1);
  assert.equal(stats.withYear, 1);
  assert.equal(stats.skippedCrossRun, 1);
  assert.equal(stats.skippedExcluded, 0);
  const item = packet.items[0]!;
  assert.equal(item.puzzle.credit?.year, 2023);
  assert.deepEqual(item.puzzle.setupMove, {
    from: 'i10',
    to: 'h10',
    captured: { color: 'red', role: 'cannon' },
  });
  assert.deepEqual(item.puzzle.initial.lastMove, { from: 'i10', to: 'h10' });
});

test('buildXiangqiV5PositionPacket skips excluded prod positions and refuses mismatched profile', () => {
  const sample = makeSampleRun('r1');
  assert.throws(
    () =>
      buildXiangqiV5PositionPacket({
        runs: [sample.run],
        reviewNote: 'Reviewed',
        excludePositionKeys: new Set([sample.posKey]),
      }),
    /Incompatible position-packet profile/,
  );
  const badProfile = { ...sample.run, profileHash: '0'.repeat(64) };
  assert.throws(
    () =>
      buildXiangqiV5PositionPacket({
        runs: [badProfile],
        reviewNote: 'Reviewed',
      }),
    /does not match pinned v5 profile/,
  );
});
