import { readFairPlaySwitch, writeFairPlaySwitch } from './fair-play-switch.js';
import type { AnalysisJobWaitRow } from './game-analysis-jobs.js';
import { getPool } from './persistence-db.js';
import { loadFairPlayAdminSummary, recordAnalysisJobWait } from './persistence-fair-play-admin.js';
import { upsertFairPlayScore } from './persistence-fair-play-scores.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';

const DAY = 24 * 60 * 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);

async function user(id: string) {
  await getPool().query(
    `INSERT INTO users (id, email, handle, display_name) VALUES ($1, $2, $1, $1)`,
    [id, `${id}@example.test`],
  );
}

async function game(id: string, variant: string) {
  await getPool().query(
    `INSERT INTO games (room_id, variant, result, termination, ply_count, started_at, ended_at, mode, status, rated, initial_ms, increment_ms)
     VALUES ($1, $2, 'black-wins', 'resignation', 60, $3, $3, 'pve', 'completed', FALSE, 180000, 2000)`,
    [id, variant, ago(3 * 60 * 60_000)],
  );
}

async function score(
  gameId: string,
  accountId: string,
  variant: string,
  opts: { flagged: boolean; engineStatus?: 'not_needed' | 'queued' | 'done'; scoredAgo?: number },
) {
  await game(gameId, variant);
  const over = { value: 0.1, line: 0.35, over: true, samples: 30 };
  const under = { value: 0.9, line: 0.35, over: false, samples: 30 };
  await upsertFairPlayScore({
    gameId,
    color: 'red',
    accountId,
    mode: 'pve',
    variant,
    timeClass: 'blitz',
    endedAt: ago(3 * 60 * 60_000),
    scorerVersion: 1,
    signals: opts.flagged ? { flatTimes: over, fastReplies: over } : { flatTimes: under },
    signalsOver: opts.flagged ? 2 : 0,
    flagged: opts.flagged,
    medianMs: 2000,
    timedMoves: 30,
    engineStatus: opts.engineStatus ?? 'not_needed',
  });
  if (opts.scoredAgo !== undefined) {
    await getPool().query('UPDATE fair_play_game_scores SET scored_at = $2 WHERE game_id = $1', [
      gameId,
      ago(opts.scoredAgo),
    ]);
  }
}

function wait(
  requester: AnalysisJobWaitRow['requester'],
  finishedAgo: number,
  waitMs: number | null,
  outcome: AnalysisJobWaitRow['outcome'] = 'ok',
): AnalysisJobWaitRow {
  const finishedAt = ago(finishedAgo);
  return {
    variant: 'xiangqi',
    kind: 'analysis',
    lane: 'local',
    requester,
    outcome,
    enqueuedAt: new Date(finishedAt.getTime() - (waitMs ?? 0) - 1000),
    startedAt: waitMs === null ? null : new Date(finishedAt.getTime() - 1000),
    finishedAt,
    waitMs,
    runMs: waitMs === null ? null : 1000,
  };
}

definePersistenceTests('fair-play admin', () => {
  test('the switch starts off, keeps on_since across timing and full, and keeps it when turned off', async () => {
    await user('fpa_admin');
    const before = await readFairPlaySwitch(getPool(), {});
    assert.equal(before.mode, 'off');
    assert.equal(before.changedAt, null);

    const timing = await writeFairPlaySwitch('timing', 'fpa_admin', getPool(), {});
    assert.equal(timing.mode, 'timing');
    assert.equal(timing.changedBy, 'fpa_admin');
    assert.ok(timing.onSince);
    const full = await writeFairPlaySwitch('full', null, getPool(), {});
    assert.equal(full.mode, 'full');
    assert.equal(
      full.onSince?.getTime(),
      timing.onSince!.getTime(),
      'timing to full keeps on_since',
    );
    const again = await writeFairPlaySwitch('full', 'fpa_admin', getPool(), {});
    assert.equal(
      again.changedAt?.getTime(),
      full.changedAt!.getTime(),
      'same mode changes nothing',
    );
    const off = await writeFairPlaySwitch('off', 'fpa_admin', getPool(), {});
    assert.equal(off.mode, 'off');
    assert.equal(off.onSince?.getTime(), timing.onSince!.getTime());

    const killed = await readFairPlaySwitch(getPool(), { MISTBOARD_FAIR_PLAY_SCORER: 'off' });
    await writeFairPlaySwitch('full', null, getPool(), {});
    const killedFull = await readFairPlaySwitch(getPool(), { MISTBOARD_FAIR_PLAY_SCORER: 'off' });
    assert.equal(killed.effectiveMode, 'off');
    assert.equal(killedFull.mode, 'full');
    assert.equal(killedFull.effectiveMode, 'off');
    assert.equal(killedFull.hardKilled, true);

    await assert.rejects(
      getPool().query(`UPDATE fair_play_switch SET mode = 'loud' WHERE id = 1`),
      /check constraint/,
    );
  });

  test('PLANTED: the summary counts a flagged game per variant, its account, the engine lane and player waits', async () => {
    await user('fpa_cheat');
    await user('fpa_honest');
    // The planted flagged game, scored an hour ago: it must count in both windows.
    await score('fpa_g1', 'fpa_cheat', 'xiangqi', { flagged: true, engineStatus: 'queued' });
    await score('fpa_g2', 'fpa_honest', 'xiangqi', { flagged: false });
    await score('fpa_g3', 'fpa_honest', 'jieqi', { flagged: false });
    // Scored three days ago: in the 7-day window only.
    await score('fpa_g4', 'fpa_cheat', 'jieqi', {
      flagged: true,
      engineStatus: 'done',
      scoredAgo: 3 * DAY,
    });
    // Scored ten days ago: in neither.
    await score('fpa_g5', 'fpa_cheat', 'xiangqi', { flagged: true, scoredAgo: 10 * DAY });

    // The switch went on two days ago (set directly to place it in the past).
    await writeFairPlaySwitch('full', null, getPool(), {});
    await getPool().query('UPDATE fair_play_switch SET on_since = $1, changed_at = $1', [
      ago(2 * DAY),
    ]);
    for (const row of [
      wait('player', 60 * 60_000, 1000),
      wait('player', 2 * 60 * 60_000, 3000),
      wait('player', 3 * 60 * 60_000, null, 'dropped'),
      wait('fair_play', 30 * 60_000, 0),
      wait('fair_play', 40 * 60_000, 0, 'failed'),
      wait('system', 50 * 60_000, 9000),
      // Before the switch went on: 4 days ago, inside the 7 days before on_since.
      wait('player', 4 * DAY, 200),
      wait('player', 5 * DAY, 400),
      // Older than the 7 days before on_since: excluded from the before read.
      wait('player', 10 * DAY, 99_000),
    ]) {
      await recordAnalysisJobWait(row);
    }

    const summary = await loadFairPlayAdminSummary(await readFairPlaySwitch(getPool(), {}));
    const [day, week] = summary.windows;
    assert.equal(day!.days, 1);
    assert.deepEqual(day!.totals, { scored: 3, flagged: 1, flagRate: 1 / 3 });
    assert.deepEqual(
      day!.variants.map((v) => [v.variant, v.scored, v.flagged]),
      [
        ['jieqi', 1, 0],
        ['xiangqi', 2, 1],
      ],
    );
    assert.equal(day!.variants.find((v) => v.variant === 'xiangqi')!.flagRate, 0.5);
    assert.deepEqual(
      day!.topAccounts.map((a) => [a.handle, a.scored, a.flagged]),
      [['fpa_cheat', 1, 1]],
    );
    assert.equal(day!.engine.queued, 1);
    assert.equal(day!.engine.analysesRun, 2);
    assert.equal(day!.engine.analysesFailed, 1);
    assert.equal(day!.playerWaits.jobs, 2, 'player jobs only, the system sweep is not a player');
    assert.equal(day!.playerWaits.dropped, 1);
    assert.equal(day!.playerWaits.medianWaitMs, 2000);

    assert.deepEqual(week!.totals, { scored: 4, flagged: 2, flagRate: 0.5 });
    assert.deepEqual(
      week!.topAccounts.map((a) => [a.handle, a.scored, a.flagged]),
      [['fpa_cheat', 2, 2]],
    );
    assert.equal(week!.engine.done, 1);
    assert.equal(week!.playerWaits.jobs, 4);

    assert.equal(summary.switch.mode, 'full');
    assert.ok(summary.switch.onSince);
    const before = summary.playerWaitsBeforeOn!;
    assert.equal(before.jobs, 2);
    assert.equal(before.medianWaitMs, 300);
  });

  test('with the switch never on there is no before read', async () => {
    const summary = await loadFairPlayAdminSummary(await readFairPlaySwitch(getPool(), {}));
    assert.equal(summary.playerWaitsBeforeOn, null);
    assert.equal(summary.windows[0]!.totals.scored, 0);
    assert.equal(summary.windows[0]!.playerWaits.medianWaitMs, null);
  });
});
