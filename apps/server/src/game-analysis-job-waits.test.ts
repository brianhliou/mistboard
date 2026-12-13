import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type AnalysisJobWaitRow,
  analysisJobRequester,
  enqueueAnalysisJob,
  FAIR_PLAY_SWEEP_ACCOUNT_ID,
  getAnalysisJob,
  resetAnalysisJobsForTests,
  setAnalysisJobWaitSink,
} from './game-analysis-jobs.js';

test('who asked: a player, the fair-play sweep, or another system job', () => {
  assert.equal(analysisJobRequester('user_1'), 'player');
  assert.equal(analysisJobRequester(FAIR_PLAY_SWEEP_ACCOUNT_ID), 'fair_play');
  assert.equal(analysisJobRequester('system:backfill'), 'system');
});

test('every job that runs or is refused reaches the wait sink, labelled by who asked', async (t) => {
  const rows: AnalysisJobWaitRow[] = [];
  setAnalysisJobWaitSink(async (row) => {
    rows.push(row);
  });
  t.after(async () => {
    setAnalysisJobWaitSink(null);
    await resetAnalysisJobsForTests();
  });

  const started = [
    enqueueAnalysisJob({
      variant: 'xiangqi',
      roomId: 'wait_room_1',
      kind: 'analysis',
      accountId: 'user_1',
      run: async () => ({ ok: true }),
    }),
    enqueueAnalysisJob({
      variant: 'xiangqi',
      roomId: 'wait_room_2',
      kind: 'analysis',
      accountId: FAIR_PLAY_SWEEP_ACCOUNT_ID,
      run: async () => {
        throw new Error('engine gone');
      },
    }),
    enqueueAnalysisJob({
      variant: 'xiangqi',
      roomId: 'wait_room_3',
      kind: 'analysis',
      accountId: 'user_1',
      run: async () => ({ ok: true }),
    }),
  ];
  // The player's third job is over the per-account cap of 2.
  const refused = enqueueAnalysisJob({
    variant: 'xiangqi',
    roomId: 'wait_room_4',
    kind: 'analysis',
    accountId: 'user_1',
    run: async () => ({ ok: true }),
  });
  assert.equal(refused.ok, false);

  const ids = started.map((result) => (result.ok ? result.job.id : ''));
  for (let turn = 0; turn < 200; turn++) {
    if (ids.every((id) => ['done', 'failed'].includes(getAnalysisJob(id)?.status ?? ''))) break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await new Promise((resolve) => setTimeout(resolve, 5));

  const summary = rows
    .map((row) => [row.requester, row.outcome, row.waitMs === null ? 'no-wait' : 'wait'])
    .sort();
  assert.deepEqual(summary, [
    ['fair_play', 'failed', 'wait'],
    ['player', 'dropped', 'no-wait'],
    ['player', 'ok', 'wait'],
    ['player', 'ok', 'wait'],
  ]);
  for (const row of rows) {
    assert.ok(row.finishedAt.getTime() >= row.enqueuedAt.getTime());
    assert.equal(row.lane.length > 0, true);
  }
});
