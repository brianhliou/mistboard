import assert from 'node:assert/strict';
import test from 'node:test';
import { buildElephantChessPuzzleQualityReport } from './elephantchess-puzzle-quality-report.js';
import {
  buildMistboardReadout,
  deployDrainFromSummary,
  drainRefusedCount,
  ELEPHANTCHESS_PILOT_RUN_ID,
  isDisruptiveDrain,
  type MistboardReadoutBotEngineFailures,
  type MistboardReadoutBotTimingVariant,
  type MistboardReadoutDeployDrain,
  type MistboardReadoutFacts,
  type MistboardReadoutKatagoJungle,
  type MistboardReadoutPlay,
  type MistboardReadoutProduct,
  type MistboardReadoutRuntime,
  type MistboardReadoutV1,
  readoutPeriods,
  readoutSnapshotKey,
  renderBotTiming,
  renderKatagoJungle,
  renderMistboardReadoutMarkdown,
  renderPlay,
  renderReachLines,
  renderTrend,
  weeklyPeriodEnd,
} from './mistboard-readout.js';
import type { PuzzleQualityAggregate } from './persistence-puzzle-quality.js';
import { decideReadoutEmail } from './readout-email.js';
import { MILESTONE_METRICS, type ReadoutMilestones } from './readout-milestones.js';

const runtime: MistboardReadoutRuntime = {
  revision: 'abc123',
  activeGames: 0,
  databaseRequired: true,
  persistence: 'enabled',
  persistenceErrors: { count1m: 0, lastAt: null },
};

const baseProduct: MistboardReadoutProduct = {
  accountsCreated: 2,
  previousAccountsCreated: 1,
  completedGames: 8,
  previousCompletedGames: 5,
  completedGamesByMode: { pvp: 6, pve: 2 },
  completedGamesByVariant: [{ variant: 'xiangqi', count: 8 }],
  abortedGames: 0,
  humanPlayers: 4,
  previousHumanPlayers: 3,
  returningPlayers: 2,
  signedInPlayers: 1,
};

const emptyFacts: MistboardReadoutFacts = {
  product: baseProduct,
  puzzles: null,
  mining: null,
  engines: { tasks: {}, failedTasks: 0, unclaimedTasks: 0 },
};

function factsWithProduct(overrides: Partial<MistboardReadoutProduct>): MistboardReadoutFacts {
  return { ...emptyFacts, product: { ...baseProduct, ...overrides } };
}

function reportWith(
  facts: MistboardReadoutFacts,
  previousReport?: ReturnType<typeof buildMistboardReadout>,
) {
  return buildMistboardReadout({
    snapshotId: 'readout_case',
    trigger: 'weekly',
    now: new Date('2026-07-20T17:23:00Z'),
    runtime,
    facts,
    previousReport,
  });
}

test('site milestones cross once at 999 to 1,000, then stay quiet', () => {
  const milestoneReport = (total: number, previousReport?: ReturnType<typeof reportWith>) =>
    reportWith(
      Object.assign({}, emptyFacts, {
        milestones: { completedGames: { total, last30Days: 0 } },
      }),
      previousReport,
    );
  const before = milestoneReport(999);
  const crossed = milestoneReport(1000, before);
  const action = crossed.actions.find((entry) => entry.code === 'site-milestone-crossed');
  assert.ok(action, 'the first report at 1,000 must request a milestone post');
  assert.equal(action.severity, 'action');
  assert.match(
    action.text,
    /Completed human games.*1,000.*2026-07-20.*Draft the milestone post\.$/,
  );
  assert.ok(
    !milestoneReport(1001, crossed).actions.some((a) => a.code.startsWith('site-milestone')),
  );
  assert.ok(
    !milestoneReport(1500, crossed).actions.some((a) => a.code.startsWith('site-milestone')),
  );
});

test('the first milestone is 100: crossing 10 stays quiet', () => {
  const at9 = milestoneReport({ ratedGames: { total: 9, last30Days: 0 } });
  const at10 = milestoneReport({ ratedGames: { total: 10, last30Days: 0 } }, at9);
  assert.ok(!at10.actions.some((a) => a.code === 'site-milestone-crossed'));
  const at99 = milestoneReport({ ratedGames: { total: 99, last30Days: 0 } }, at10);
  const at100 = milestoneReport({ ratedGames: { total: 100, last30Days: 0 } }, at99);
  assert.deepEqual(
    at100.actions.filter((a) => a.code === 'site-milestone-crossed').map((a) => a.dedupeKey),
    ['site-milestone-crossed:ratedGames:100'],
  );
});

function milestoneReport(
  milestones: ReadoutMilestones,
  previousReport?: ReturnType<typeof reportWith>,
) {
  return reportWith({ ...emptyFacts, milestones }, previousReport);
}

test('milestones bootstrap silently, persist totals, and emit only the highest power crossed', () => {
  const first = milestoneReport({ accounts: { total: 99_999, last30Days: 500 } });
  assert.deepEqual(first.actions, []);
  assert.deepEqual(first.milestoneTotalsSeen, { accounts: 99_999 });
  const before = milestoneReport({ accounts: { total: 9, last30Days: 0 } });
  const jump = milestoneReport({ accounts: { total: 1001, last30Days: 0 } }, before);
  assert.deepEqual(
    jump.actions.map((a) => a.dedupeKey),
    ['site-milestone-crossed:accounts:1000'],
  );
  // A v2 snapshot from before this feature is also a bootstrap.
  const legacy = reportWith(emptyFacts);
  delete legacy.milestoneTotalsSeen;
  assert.deepEqual(
    milestoneReport({ accounts: { total: 1001, last30Days: 0 } }, legacy).actions,
    [],
  );
});

test('every fixed site total participates, with guest solve coverage stated in the action', () => {
  for (const metric of Object.keys(MILESTONE_METRICS)) {
    const before = milestoneReport({ [metric]: { total: 99, last30Days: 0 } });
    const crossed = milestoneReport({ [metric]: { total: 100, last30Days: 0 } }, before);
    assert.equal(crossed.actions.length, 1, metric);
    assert.equal(crossed.actions[0]?.dedupeKey, `site-milestone-crossed:${metric}:100`);
    if (metric === 'puzzlesSolved')
      assert.match(crossed.actions[0]!.text, /recorded guest browsers/);
  }
});

test('milestone heads-ups use the 30-day pace at the inclusive 14-day boundary, once per milestone', () => {
  const before = milestoneReport({ accounts: { total: 85, last30Days: 30 } });
  assert.deepEqual(before.actions, []);
  assert.deepEqual(
    milestoneReport({ accounts: { total: 85, last30Days: 30 } }, before).actions,
    [],
  );
  assert.deepEqual(milestoneReport({ accounts: { total: 86, last30Days: 0 } }, before).actions, []);
  const near = milestoneReport({ accounts: { total: 86, last30Days: 30 } }, before);
  assert.equal(near.actions[0]?.severity, 'watch');
  assert.equal(near.actions[0]?.dedupeKey, 'site-milestone-near:accounts:100');
  assert.match(near.actions[0]!.text, /100.*2026-08-03.*14 days/);
  const repeated = milestoneReport({ accounts: { total: 87, last30Days: 30 } }, near);
  const stalled = milestoneReport({ accounts: { total: 87, last30Days: 0 } }, repeated);
  assert.deepEqual(repeated.actions, []);
  assert.deepEqual(stalled.actions, []);
  const recovered = milestoneReport({ accounts: { total: 90, last30Days: 30 } }, stalled);
  assert.deepEqual(recovered.actions, []);
  const crossed = milestoneReport({ accounts: { total: 100, last30Days: 30 } }, recovered);
  assert.equal(crossed.actions[0]?.code, 'site-milestone-crossed');
  const next = milestoneReport({ accounts: { total: 999, last30Days: 30 } }, crossed);
  assert.equal(next.actions[0]?.dedupeKey, 'site-milestone-near:accounts:1000');
  assert.notEqual(next.alertKey, near.alertKey);
});

test('failed milestone collectors skip actions and preserve both edge and heads-up history', () => {
  const before = milestoneReport({ accounts: { total: 999, last30Days: 0 } });
  const failed = milestoneReport({ accounts: null, players: { total: 10, last30Days: 0 } }, before);
  assert.deepEqual(failed.actions, []);
  assert.equal(failed.milestones?.accounts, null);
  assert.equal(failed.milestoneTotalsSeen?.accounts, 999);
  const recovered = milestoneReport({ accounts: { total: 1000, last30Days: 0 } }, failed);
  assert.equal(recovered.actions[0]?.dedupeKey, 'site-milestone-crossed:accounts:1000');
  const near = milestoneReport({ accounts: { total: 999, last30Days: 30 } }, before);
  const failedAfterNear = milestoneReport({ accounts: null }, near);
  assert.deepEqual(
    milestoneReport({ accounts: { total: 999, last30Days: 30 } }, failedAfterNear).actions,
    [],
  );
  for (const total of [Number.NaN, Infinity, -1]) {
    assert.deepEqual(milestoneReport({ accounts: { total, last30Days: 30 } }, before).actions, []);
  }
});

test('a held calibration move raises an action once and keeps the edge across collector failure', () => {
  const held = {
    botId: 'pikafish',
    engineId: 'pikafish-xiangqi-level-8',
    gameSpecId: 'xiangqi',
    timeClass: 'blitz' as const,
    recipe: 'engines-111111111111',
    netSha256: 'a'.repeat(64),
    previousRating: 1800,
    estimatedRating: 1500,
  };
  const facts = { ...emptyFacts, engines: { ...emptyFacts.engines!, heldRatings: [held] } };
  const first = reportWith(facts);
  assert.ok(first.actions.some((action) => action.code === 'bot-ratings-calibration-held'));
  const repeated = reportWith(
    { ...facts, engines: { ...facts.engines, heldRatings: [{ ...held, estimatedRating: 1490 }] } },
    first,
  );
  assert.ok(!repeated.actions.some((action) => action.code === 'bot-ratings-calibration-held'));
  assert.match(renderMistboardReadoutMarkdown(repeated), /calibration rating held/);
  const unavailable = reportWith({ ...emptyFacts, engines: null }, repeated);
  assert.ok(
    !reportWith(facts, unavailable).actions.some(
      (action) => action.code === 'bot-ratings-calibration-held',
    ),
  );
  const cleared = reportWith(
    { ...emptyFacts, engines: { ...emptyFacts.engines!, heldRatings: [] } },
    repeated,
  );
  assert.ok(
    reportWith(facts, cleared).actions.some(
      (action) => action.code === 'bot-ratings-calibration-held',
    ),
  );
});

test('a planted stale bot rating triggers once, and remains listed until re-rated', () => {
  const stale = {
    botId: 'pikafish',
    gameSpecId: 'xiangqi',
    timeClass: 'blitz' as const,
    engineId: 'pikafish-xiangqi-level-8',
    measured: { recipe: 'engines-000000000000', netSha256: 'a'.repeat(64) },
    current: { recipe: 'engines-111111111111', netSha256: 'b'.repeat(64) },
  };
  const facts = {
    ...emptyFacts,
    engines: { ...emptyFacts.engines!, staleRatings: [stale] },
  };
  const first = reportWith(facts);
  const action = first.actions.find((entry) => entry.code === 'bot-ratings-stale');
  assert.ok(action, 'must flag a rating measured on a different engine build or net');
  assert.match(action.text, /pikafish.*xiangqi.*rating measured on an older build/);
  const repeated = reportWith(facts, first);
  assert.ok(!repeated.actions.some((entry) => entry.code === 'bot-ratings-stale'));
  assert.match(renderMistboardReadoutMarkdown(repeated), /pikafish.*older build/);
  const unavailable = reportWith({ ...emptyFacts, engines: null }, repeated);
  assert.ok(
    !reportWith(facts, unavailable).actions.some((entry) => entry.code === 'bot-ratings-stale'),
  );
  const bumped = reportWith(
    {
      ...facts,
      engines: {
        ...facts.engines,
        staleRatings: [{ ...stale, current: { ...stale.current, recipe: 'engines-222222222222' } }],
      },
    },
    first,
  );
  assert.ok(bumped.actions.some((entry) => entry.code === 'bot-ratings-stale'));
  assert.notEqual(bumped.alertKey, first.alertKey);
  const clear = reportWith(
    { ...emptyFacts, engines: { ...emptyFacts.engines!, staleRatings: [] } },
    repeated,
  );
  assert.ok(!clear.actions.some((entry) => entry.code === 'bot-ratings-stale'));
  assert.ok(reportWith(facts, clear).actions.some((entry) => entry.code === 'bot-ratings-stale'));
});

test('readout periods use complete UTC days and a previous comparison week', () => {
  assert.deepEqual(readoutPeriods(new Date('2026-07-22T18:30:00Z')), {
    periodStart: new Date('2026-07-15T00:00:00Z'),
    periodEnd: new Date('2026-07-22T00:00:00Z'),
    previousPeriodStart: new Date('2026-07-08T00:00:00Z'),
  });
});

test('a weekly covers the last completed Monday-to-Monday UTC week on any run day', () => {
  // 2026-11-30 is a Monday. The Monday run, a late Tuesday run and the Sunday
  // before the next Monday all report the week of 11-23 to 11-29.
  const week = {
    periodStart: new Date('2026-11-23T00:00:00Z'),
    periodEnd: new Date('2026-11-30T00:00:00Z'),
    previousPeriodStart: new Date('2026-11-16T00:00:00Z'),
  };
  assert.deepEqual(readoutPeriods(new Date('2026-11-30T17:23:00Z'), 'weekly'), week);
  assert.deepEqual(readoutPeriods(new Date('2026-12-01T17:23:00Z'), 'weekly'), week);
  assert.deepEqual(readoutPeriods(new Date('2026-12-06T23:59:00Z'), 'weekly'), week);
  // The first second of the next Monday moves on a week.
  assert.equal(
    weeklyPeriodEnd(new Date('2026-12-07T00:00:00Z')).toISOString(),
    '2026-12-07T00:00:00.000Z',
  );
  // Tuesday and Sunday runs of the same week share the Monday run's key.
  const key = 'readout:v1:weekly-ending:2026-11-30';
  assert.equal(readoutSnapshotKey('weekly', new Date('2026-11-30T17:23:00Z')), key);
  assert.equal(readoutSnapshotKey('weekly', new Date('2026-12-01T17:23:00Z')), key);
  assert.equal(readoutSnapshotKey('weekly', new Date('2026-12-06T12:00:00Z')), key);
  // A daily run keeps its rolling seven days.
  assert.deepEqual(
    readoutPeriods(new Date('2026-12-02T18:30:00Z')).periodEnd,
    new Date('2026-12-02T00:00:00Z'),
  );
});

test("the trend shows every week it is given and appends a daily run's rolling count", () => {
  const points = [
    { periodEnd: '2026-11-23T00:00:00.000Z', completedGames: 40, humanPlayers: 10 },
    // A week whose weekly never ran still has a point, at its live count.
    { periodEnd: '2026-11-30T00:00:00.000Z', completedGames: 0, humanPlayers: 0 },
  ];
  const weekly = buildMistboardReadout({
    snapshotId: 'readout_trend_weekly',
    trigger: 'weekly',
    now: new Date('2026-11-30T17:23:00Z'),
    runtime,
    facts: { ...factsWithProduct({ completedGames: 0 }), trend: points },
  });
  // The last point is this weekly's own week: not repeated.
  assert.equal(renderTrend(weekly), '- Completed-game trend, oldest first: 40 0');
  const daily = buildMistboardReadout({
    snapshotId: 'readout_trend_daily',
    trigger: 'daily',
    now: new Date('2026-12-02T17:23:00Z'),
    runtime,
    facts: { ...factsWithProduct({ completedGames: 9 }), trend: points },
  });
  assert.equal(renderTrend(daily), '- Completed-game trend, oldest first: 40 0 9');
});

test('returning players show the week before beside this week', () => {
  const report = reportWith(factsWithProduct({ returningPlayers: 2, previousReturningPlayers: 5 }));
  assert.match(renderMistboardReadoutMarkdown(report), /2 returning \(5 the week before\)/);
  const without = reportWith(factsWithProduct({ returningPlayers: 2 }));
  assert.doesNotMatch(renderMistboardReadoutMarkdown(without), /the week before\)/);
});

test('a backfilled weekly names its week and marks the live-only sections', () => {
  const report = buildMistboardReadout({
    snapshotId: 'readout_backfill',
    trigger: 'weekly',
    now: new Date('2026-12-02T10:00:00Z'),
    periodEnd: new Date('2026-11-16T00:00:00Z'),
    runtime,
    facts: emptyFacts,
  });
  assert.equal(report.periodEnd, '2026-11-16T00:00:00.000Z');
  assert.equal(report.periodStart, '2026-11-09T00:00:00.000Z');
  assert.equal(report.snapshotKey, 'readout:v1:weekly-ending:2026-11-16');
  assert.ok(report.backfill);
  const markdown = renderMistboardReadoutMarkdown(report);
  assert.match(markdown, /\*\*Week:\*\* 2026-11-09 to 2026-11-15 \(UTC\)/);
  assert.match(markdown, /\*\*Backfilled:\*\*/);
  assert.match(markdown, /Puzzles: not available for a backfilled week/);
  assert.doesNotMatch(markdown, /\u2014/);
});

test('decision fingerprint ignores snapshot identity and generation time', () => {
  const first = buildMistboardReadout({
    snapshotId: 'readout_one',
    trigger: 'manual',
    now: new Date('2026-07-22T10:00:00Z'),
    runtime,
    facts: emptyFacts,
  });
  const second = buildMistboardReadout({
    snapshotId: 'readout_two',
    trigger: 'manual',
    now: new Date('2026-07-22T20:00:00Z'),
    runtime,
    facts: emptyFacts,
  });
  assert.equal(first.decisionFingerprint, second.decisionFingerprint);
});

test('puzzle gates and qualified outliers become owned, deduplicated actions', () => {
  const puzzles = buildElephantChessPuzzleQualityReport({
    aggregates: [qualityAggregate({ sessions: 100, starts: 1_000, reveals: 60 })],
    pilotRunId: ELEPHANTCHESS_PILOT_RUN_ID,
    generatedAt: '2026-07-22T00:00:00Z',
  });
  const report = buildMistboardReadout({
    snapshotId: 'readout_gate',
    trigger: 'weekly',
    now: new Date('2026-07-20T17:23:00Z'),
    runtime,
    facts: { ...emptyFacts, puzzles },
  });

  assert.equal(report.verdict, 'action');
  assert.deepEqual(
    report.actions.map((action) => ({ code: action.code, issue: action.ownerIssue })),
    [
      { code: 'puzzle-outlier-set-changed', issue: 156 },
      { code: 'puzzle-plumbing-ready', issue: 156 },
      { code: 'puzzle-quality-gate-ready', issue: 156 },
    ],
  );
  assert.match(renderMistboardReadoutMarkdown(report), /1 sample-qualified outliers/);
});

test('a changed puzzle set alerts again while an unchanged set stays quiet', () => {
  const facts = (puzzleId: string) => ({
    ...emptyFacts,
    puzzles: buildElephantChessPuzzleQualityReport({
      aggregates: [
        qualityAggregate({
          puzzleId,
          starts: 20,
          wrongAttempts: 60,
          countedRetryStarts: 20,
          countedRetryWrongAttempts: 60,
          countedRetryPlayers: 12,
        }),
      ],
      pilotRunId: ELEPHANTCHESS_PILOT_RUN_ID,
    }),
  });
  const first = reportWith(facts('puzzle-one'));
  const same = reportWith(facts('puzzle-one'), first);
  const changed = reportWith(facts('puzzle-two'), first);
  assert.deepEqual(outlierCodes(first), ['puzzle-outlier-set-changed']);
  assert.deepEqual(outlierCodes(same), []);
  assert.deepEqual(outlierCodes(changed), ['puzzle-outlier-set-changed']);
  assert.notEqual(first.alertKey, changed.alertKey);
});

// Retry-heavy outliers, one per entry; `reveals: 10` adds the high-reveal flag.
function outlierFacts(
  ...puzzles: Array<{ puzzleId: string; sessions?: number; reveals?: number }>
): MistboardReadoutFacts {
  return {
    ...emptyFacts,
    puzzles: buildElephantChessPuzzleQualityReport({
      aggregates: puzzles.map(({ puzzleId, sessions = 20, reveals = 0 }) =>
        qualityAggregate({
          puzzleId,
          sessions,
          starts: 20,
          reveals,
          wrongAttempts: 60,
          countedRetryStarts: 20,
          countedRetryWrongAttempts: 60,
          countedRetryPlayers: 12,
        }),
      ),
      pilotRunId: ELEPHANTCHESS_PILOT_RUN_ID,
    }),
  };
}

function dailyReport(
  day: string,
  facts: MistboardReadoutFacts,
  previousReport: MistboardReadoutV1 | null = null,
): MistboardReadoutV1 {
  return buildMistboardReadout({
    snapshotId: `readout_${day}`,
    trigger: 'daily',
    now: new Date(`${day}T17:23:00Z`),
    runtime,
    facts,
    previousReport,
  });
}

function outlierCodes(report: MistboardReadoutV1): string[] {
  return report.actions
    .map((action) => action.code)
    .filter((code) => code === 'puzzle-outlier-set-changed' || code === 'puzzle-outliers-resolved');
}

test('an unchanged outlier set raises no action on the second day, even when its order moves', () => {
  const dayOne = dailyReport(
    '2026-12-20',
    outlierFacts({ puzzleId: 'xq-a', sessions: 30 }, { puzzleId: 'xq-b', sessions: 20 }),
  );
  assert.deepEqual(outlierCodes(dayOne), ['puzzle-outlier-set-changed']);
  assert.equal(dayOne.verdict, 'action');

  // More sessions on xq-b reorders the quality report's list; the set is the same.
  const dayTwo = dailyReport(
    '2026-12-21',
    outlierFacts({ puzzleId: 'xq-a', sessions: 30 }, { puzzleId: 'xq-b', sessions: 40 }),
    dayOne,
  );
  assert.deepEqual(
    dayTwo.puzzles?.outliers.map((outlier) => outlier.puzzleId),
    ['xq-b', 'xq-a'],
  );
  assert.deepEqual(outlierCodes(dayTwo), []);
  assert.equal(dayTwo.verdict, 'healthy');
  assert.equal(
    decideReadoutEmail({
      report: dayTwo,
      reused: false,
      previousAlertKey: dayOne.alertKey,
      enabled: true,
    }).send,
    false,
  );
  assert.equal(dayTwo.puzzleOutliersSeen, dayOne.puzzleOutliersSeen);
});

test('an outlier set that gains, loses or reflags a puzzle raises the action that day', () => {
  const base = dailyReport('2026-12-20', outlierFacts({ puzzleId: 'xq-a' }, { puzzleId: 'xq-b' }));
  const steady = dailyReport(
    '2026-12-21',
    outlierFacts({ puzzleId: 'xq-a' }, { puzzleId: 'xq-b' }),
    base,
  );
  const added = dailyReport(
    '2026-12-22',
    outlierFacts({ puzzleId: 'xq-a' }, { puzzleId: 'xq-b' }, { puzzleId: 'xq-c' }),
    steady,
  );
  const removed = dailyReport('2026-12-22', outlierFacts({ puzzleId: 'xq-a' }), steady);
  const reflagged = dailyReport(
    '2026-12-22',
    outlierFacts({ puzzleId: 'xq-a', reveals: 10 }, { puzzleId: 'xq-b' }),
    steady,
  );
  for (const report of [added, removed, reflagged]) {
    assert.deepEqual(outlierCodes(report), ['puzzle-outlier-set-changed']);
    assert.equal(report.verdict, 'action');
    assert.notEqual(report.alertKey, steady.alertKey);
  }
  const keys = [base, added, removed, reflagged].map(
    (report) =>
      report.actions.find((action) => action.code === 'puzzle-outlier-set-changed')?.dedupeKey,
  );
  assert.equal(new Set(keys).size, 4);
});

test('the first report after the edge rule lands stays quiet on a set already reported', () => {
  // A snapshot written before 2026-12-22: no carried fingerprint, and its
  // action keyed on the old order-sensitive hash.
  const stored = dailyReport(
    '2026-12-21',
    outlierFacts({ puzzleId: 'xq-a', sessions: 30 }, { puzzleId: 'xq-b', sessions: 20 }),
  );
  delete stored.puzzleOutliersSeen;
  stored.actions = stored.actions.map((action) =>
    action.code === 'puzzle-outlier-set-changed'
      ? { ...action, dedupeKey: 'puzzle-outliers:0123456789abcdef' }
      : action,
  );
  const today = dailyReport(
    '2026-12-22',
    outlierFacts({ puzzleId: 'xq-a', sessions: 31 }, { puzzleId: 'xq-b', sessions: 45 }),
    stored,
  );
  assert.deepEqual(outlierCodes(today), []);
  assert.equal(today.verdict, 'healthy');
});

test('a set that clears after an unchanged day resolves once', () => {
  const reported = dailyReport('2026-12-20', outlierFacts({ puzzleId: 'xq-a' }));
  const unchanged = dailyReport('2026-12-21', outlierFacts({ puzzleId: 'xq-a' }), reported);
  assert.deepEqual(outlierCodes(unchanged), []);
  const cleared = dailyReport('2026-12-22', outlierFacts(), unchanged);
  assert.deepEqual(outlierCodes(cleared), ['puzzle-outliers-resolved']);
  const resolved = cleared.actions.find((action) => action.code === 'puzzle-outliers-resolved');
  assert.equal(resolved?.ownerIssue, 156);
  assert.equal(resolved?.dedupeKey, `puzzle-outliers-resolved:${reported.puzzleOutliersSeen}`);
  const after = dailyReport('2026-12-23', outlierFacts(), cleared);
  assert.deepEqual(outlierCodes(after), []);
});

test('the outlier set keeps its edge across a failed puzzle collector', () => {
  const reported = dailyReport('2026-12-20', outlierFacts({ puzzleId: 'xq-a' }));
  const blind = dailyReport(
    '2026-12-21',
    {
      ...emptyFacts,
      puzzles: null,
      collectorErrors: [{ section: 'puzzles', code: 'collector_failed' }],
    },
    reported,
  );
  assert.deepEqual(outlierCodes(blind), []);
  assert.equal(blind.puzzleOutliersSeen, reported.puzzleOutliersSeen);
  assert.deepEqual(
    outlierCodes(dailyReport('2026-12-22', outlierFacts({ puzzleId: 'xq-a' }), blind)),
    [],
  );
  assert.deepEqual(
    outlierCodes(dailyReport('2026-12-22', outlierFacts({ puzzleId: 'xq-b' }), blind)),
    ['puzzle-outlier-set-changed'],
  );
  assert.deepEqual(outlierCodes(dailyReport('2026-12-22', outlierFacts(), blind)), [
    'puzzle-outliers-resolved',
  ]);
});

test('collector failure produces unknown rather than healthy', () => {
  const report = buildMistboardReadout({
    snapshotId: 'readout_partial',
    trigger: 'daily',
    now: new Date('2026-07-22T17:23:00Z'),
    runtime,
    facts: {
      ...emptyFacts,
      product: null,
      collectorErrors: [{ section: 'product', code: 'collector_failed' }],
    },
  });
  assert.equal(report.verdict, 'unknown');
  assert.match(renderMistboardReadoutMarkdown(report), /Product activity unavailable/);
});

test('a cleared puzzle outlier set emits one transition action', () => {
  const previousPuzzles = buildElephantChessPuzzleQualityReport({
    aggregates: [qualityAggregate({ sessions: 100, starts: 1_000, reveals: 60 })],
    pilotRunId: ELEPHANTCHESS_PILOT_RUN_ID,
    generatedAt: '2026-07-20T00:00:00Z',
  });
  const previousReport = buildMistboardReadout({
    snapshotId: 'readout_previous_outliers',
    trigger: 'weekly',
    now: new Date('2026-07-20T17:23:00Z'),
    runtime,
    facts: { ...emptyFacts, puzzles: previousPuzzles },
  });
  const clearedPuzzles = buildElephantChessPuzzleQualityReport({
    aggregates: [qualityAggregate({ sessions: 100, starts: 1_000, reveals: 0 })],
    pilotRunId: ELEPHANTCHESS_PILOT_RUN_ID,
    generatedAt: '2026-07-21T00:00:00Z',
  });
  const clearedReport = buildMistboardReadout({
    snapshotId: 'readout_cleared_outliers',
    trigger: 'daily',
    now: new Date('2026-07-21T17:23:00Z'),
    runtime,
    facts: { ...emptyFacts, puzzles: clearedPuzzles },
    previousReport,
  });
  assert.equal(
    clearedReport.actions.filter((action) => action.code === 'puzzle-outliers-resolved').length,
    1,
  );
  assert.equal(
    clearedReport.actions.find((action) => action.code === 'puzzle-outliers-resolved')?.ownerIssue,
    156,
  );

  const nextReport = buildMistboardReadout({
    snapshotId: 'readout_after_clear',
    trigger: 'daily',
    now: new Date('2026-07-22T17:23:00Z'),
    runtime,
    facts: { ...emptyFacts, puzzles: clearedPuzzles },
    previousReport: clearedReport,
  });
  assert.equal(
    nextReport.actions.some((action) => action.code === 'puzzle-outliers-resolved'),
    false,
  );
});

test('a checkpoint already cleared last time does not re-announce itself', () => {
  // The regression this file exists to prevent: sessions only go up, so the
  // level stays true forever and every verdict from the crossing onward was
  // pinned at watch.
  const puzzles = buildElephantChessPuzzleQualityReport({
    aggregates: [qualityAggregate({ sessions: 100, starts: 40 })],
    pilotRunId: ELEPHANTCHESS_PILOT_RUN_ID,
    generatedAt: '2026-07-20T00:00:00Z',
  });
  const crossing = reportWith({ ...emptyFacts, puzzles });
  assert.equal(
    crossing.actions.some((action) => action.code === 'puzzle-plumbing-ready'),
    true,
  );
  assert.equal(crossing.verdict, 'watch');

  const stillReady = buildElephantChessPuzzleQualityReport({
    aggregates: [qualityAggregate({ sessions: 414, starts: 239 })],
    pilotRunId: ELEPHANTCHESS_PILOT_RUN_ID,
    generatedAt: '2026-07-21T00:00:00Z',
  });
  const later = reportWith({ ...emptyFacts, puzzles: stillReady }, crossing);
  assert.equal(
    later.actions.some((action) => action.code === 'puzzle-plumbing-ready'),
    false,
  );
  assert.equal(later.verdict, 'healthy');
});

test('a previous report with no puzzle section does not replay an old crossing', () => {
  const puzzles = buildElephantChessPuzzleQualityReport({
    aggregates: [qualityAggregate({ sessions: 414, starts: 239 })],
    pilotRunId: ELEPHANTCHESS_PILOT_RUN_ID,
    generatedAt: '2026-07-21T00:00:00Z',
  });
  const blindPrevious = reportWith({
    ...emptyFacts,
    puzzles: null,
    collectorErrors: [{ section: 'puzzles', code: 'collector_failed' }],
  });
  const report = reportWith({ ...emptyFacts, puzzles }, blindPrevious);
  assert.equal(
    report.actions.some((action) => action.code === 'puzzle-plumbing-ready'),
    false,
  );
});

test('a halved week raises an action and a doubled week raises a watch', () => {
  const dropped = reportWith(factsWithProduct({ completedGames: 22, previousCompletedGames: 46 }));
  assert.equal(dropped.verdict, 'action');
  assert.match(dropped.actions[0]!.text, /fell to 22 from 46/);

  const surged = reportWith(
    factsWithProduct({ completedGames: 78, previousCompletedGames: 22, humanPlayers: 17 }),
  );
  assert.equal(surged.verdict, 'watch');
  assert.match(surged.actions[0]!.text, /rose to 78 from 22.*17 players/);

  const stopped = reportWith(factsWithProduct({ completedGames: 0, previousCompletedGames: 46 }));
  assert.equal(stopped.actions[0]!.code, 'product-activity-stopped');
});

test('a week that doubled on one player is not a surge to chase', () => {
  // The 2026-09-21 weekly: 156 from 69, 129 of them one jieqi regular. Without
  // that player the week is 27 games, below the week before.
  const onePlayer = reportWith(
    factsWithProduct({
      completedGames: 156,
      previousCompletedGames: 69,
      humanPlayers: 36,
      topPlayerGames: 129,
    }),
  );
  assert.equal(onePlayer.actions.length, 0);
  assert.equal(onePlayer.verdict, 'healthy');
  assert.match(
    renderMistboardReadoutMarkdown(onePlayer),
    /Busiest player: 129 of the 156 completed games \(83%\)/,
  );

  // The same totals spread across people still fire.
  const manyPeople = reportWith(
    factsWithProduct({
      completedGames: 156,
      previousCompletedGames: 69,
      humanPlayers: 36,
      topPlayerGames: 9,
    }),
  );
  assert.equal(manyPeople.actions[0]?.code, 'product-activity-surged');

  // A snapshot from before the fact existed keeps the old behaviour.
  const unknown = reportWith(
    factsWithProduct({ completedGames: 156, previousCompletedGames: 69, humanPlayers: 36 }),
  );
  assert.equal(unknown.actions[0]?.code, 'product-activity-surged');
});

test('the reach lines render beside the busiest player, and an old snapshot renders none', () => {
  const report = reportWith(
    factsWithProduct({
      completedGames: 2_400,
      previousCompletedGames: 2_100,
      topPlayerGames: 200,
      reach: {
        gamesWithoutTopFive: 1_957,
        previousGamesWithoutTopFive: 1_746,
        newPlayers: 343,
        previousNewPlayers: 296,
        newPlayersReturned: 24,
        earlierNewPlayers: 360,
        earlierNewPlayersReturned: 21,
      },
    }),
  );
  const markdown = renderMistboardReadoutMarkdown(report);
  assert.match(
    markdown,
    /- Busiest player: 200 of the 2400 completed games \(8%\)\n- Games without the five busiest players: 1,957 \(was 1,746\)\n- New players: 343 \(was 296\)\n- New players who came back the next week: 24 of 296 \(8%\); the week before 21 of 360 \(6%\)\n/,
  );
  // An empty cohort reads as a count, never a divided-by-zero percentage.
  const empty = renderReachLines({
    gamesWithoutTopFive: 0,
    previousGamesWithoutTopFive: 0,
    newPlayers: 0,
    previousNewPlayers: 0,
    newPlayersReturned: 0,
    earlierNewPlayers: 0,
    earlierNewPlayersReturned: 0,
  });
  assert.equal(empty[2], 'New players who came back the next week: 0 of 0; the week before 0 of 0');
  assert.equal(empty.length, 3);

  // The games split and the first bot (2026-12-29) render once stored.
  const full = structuredClone(report);
  full.product!.reach!.playerGames = {
    withNewPlayer: 1_550,
    returningOnly: 850,
    previousWithNewPlayer: 1_002,
    previousReturningOnly: 1_098,
  };
  full.product!.reach!.firstBot = {
    current: { players: 3, notTimedOut: 0, won: 0 },
    previous: { players: 310, notTimedOut: 258, won: 237 },
  };
  const fullMarkdown = renderMistboardReadoutMarkdown(full);
  assert.match(
    fullMarkdown,
    /\n- Games with a new player: 1,550 \(was 1,002\); returning players only: 850 \(was 1,098\)\n/,
  );
  assert.match(
    fullMarkdown,
    /\n- First game against Fairy-Stockfish level 2: 3 new players \(was 310\); won 0 of 0, timeouts left out; the week before 237 of 258 \(92%\); target 50 to 70%\n/,
  );

  const legacy = JSON.parse(JSON.stringify(report)) as typeof report;
  delete legacy.product!.reach;
  const legacyMarkdown = renderMistboardReadoutMarkdown(legacy);
  assert.doesNotMatch(legacyMarkdown, /five busiest|New players|undefined|NaN/);
  assert.match(legacyMarkdown, /Busiest player: 200 of the 2400/);
});

test('a high abort share fires on the crossing, once', () => {
  // Steady volume, so the week-over-week rules stay quiet.
  const steady = { completedGames: 60, previousCompletedGames: 60 };
  const quiet = reportWith(factsWithProduct({ ...steady, abortedGames: 10 }));
  assert.equal(quiet.actions.length, 0);

  // 40% of 100 terminal games, crossing from a quiet week.
  const crossed = reportWith(factsWithProduct({ ...steady, abortedGames: 40 }), quiet);
  assert.equal(crossed.actions[0]?.code, 'product-abort-share-high');
  assert.match(
    crossed.actions[0]!.text,
    /40% of games ended without a result.*40 aborted, 60 completed/,
  );
  assert.equal(crossed.verdict, 'watch');
  assert.match(
    renderMistboardReadoutMarkdown(crossed),
    /Aborted before a result: 40 \(40% of 100 that ended\)/,
  );

  // Still high the next day: the level holds, the action does not repeat.
  const held = reportWith(
    factsWithProduct({ completedGames: 55, previousCompletedGames: 60, abortedGames: 42 }),
    crossed,
  );
  assert.equal(held.actions.length, 0);

  // Too few games for a share to mean anything.
  const tiny = reportWith(
    factsWithProduct({ completedGames: 8, previousCompletedGames: 8, abortedGames: 12 }),
    quiet,
  );
  assert.equal(tiny.actions.length, 0);
});

test('week over week noise at low volume raises nothing', () => {
  // 4 to 9 is a doubling in ratio terms and pure Poisson noise in reality.
  const report = reportWith(factsWithProduct({ completedGames: 9, previousCompletedGames: 4 }));
  assert.equal(report.actions.length, 0);
  assert.equal(report.verdict, 'healthy');

  const halved = reportWith(factsWithProduct({ completedGames: 4, previousCompletedGames: 9 }));
  assert.equal(halved.actions.length, 0);
});

test('bot games the worker never takes alert until one takes them', () => {
  const waiting = (unclaimedTasks: number): MistboardReadoutFacts => ({
    ...emptyFacts,
    engines: { tasks: { queued: 4 }, failedTasks: 0, unclaimedTasks },
  });
  const first = reportWith(waiting(4));
  assert.equal(first.verdict, 'action');
  assert.equal(first.actions[0]!.code, 'engine-tasks-unclaimed');
  assert.match(first.actions[0]!.text, /4 bot games have waited over 3 hours/);
  assert.match(renderMistboardReadoutMarkdown(first), /4 queued tasks, .*4 waiting over 3 hours/);

  // Still owed the next day, and the count has stopped growing (the scheduler
  // holds at its in-flight limit), so the alert stays up.
  assert.equal(reportWith(waiting(4), first).actions[0]!.code, 'engine-tasks-unclaimed');
  assert.equal(reportWith(waiting(0), first).actions.length, 0, 'it ends once they are played');
});

test('a queue that is only waiting for the next hourly run raises nothing', () => {
  const report = reportWith({
    ...emptyFacts,
    engines: { tasks: { queued: 5, completed: 50 }, failedTasks: 0, unclaimedTasks: 0 },
  });
  assert.equal(report.actions.length, 0);
});

test('a stored report from before the hourly worker still renders', () => {
  const old = reportWith({
    ...emptyFacts,
    engines: { tasks: { queued: 1 }, failedTasks: 0, activeWorkers: 1, staleWorkers: 2 } as never,
  });
  assert.equal(old.actions.length, 0);
  assert.match(renderMistboardReadoutMarkdown(old), /1 queued tasks, 0 failed tasks, 0 waiting/);
});

test('an unservable broadcast board alerts on the increase and names the rows', () => {
  // A board that 500s stays broken until code or data changes, so it latches
  // like a stale worker; the first sweep after the section lands fires on any
  // count because a pre-section snapshot has no baseline.
  const broken = (n: number): MistboardReadoutFacts => ({
    ...emptyFacts,
    broadcasts: {
      boards: 376,
      unservableBoards: n,
      unservableBoardIds: Array.from({ length: n }, (_, i) => `tour-r01-b${i}`),
    },
  });
  const first = reportWith(broken(2));
  assert.equal(first.verdict, 'action');
  assert.equal(first.actions[0]!.code, 'broadcast-boards-unservable');
  assert.match(first.actions[0]!.text, /2 of 376 stored broadcast boards/);
  assert.match(first.actions[0]!.text, /tour-r01-b0, tour-r01-b1/);
  assert.match(
    renderMistboardReadoutMarkdown(first),
    /Broadcasts: 376 stored boards, 2 unservable/,
  );

  const second = reportWith(broken(2), first);
  assert.equal(second.actions.length, 0);

  const worse = reportWith(broken(3), second);
  assert.equal(worse.actions[0]!.code, 'broadcast-boards-unservable');

  const fixed = reportWith(broken(0), worse);
  assert.equal(fixed.actions.length, 0);
  assert.equal(fixed.verdict, 'healthy');

  // A snapshot from before the section existed renders without the line.
  const legacy = reportWith(emptyFacts);
  assert.doesNotMatch(renderMistboardReadoutMarkdown(legacy), /Broadcasts:/);
});

test('a top event dpxq lists and we do not relay alerts the day it appears, not every day', () => {
  const women = {
    dpxqTour: '12776',
    name: '2026年全国象棋女子甲级联赛',
    startsOn: '2026-09-23',
    endsOn: '2026-09-27',
    section: 'live' as const,
    hasGameList: false,
  };
  const asian = {
    ...women,
    dpxqTour: '12526',
    name: '亚洲象棋个人锦标赛',
    section: 'upcoming' as const,
  };
  const withEvents = (
    untrackedEvents: NonNullable<MistboardReadoutFacts['broadcasts']>['untrackedEvents'],
  ): MistboardReadoutFacts => ({
    ...emptyFacts,
    broadcasts: { boards: 376, unservableBoards: 0, unservableBoardIds: [], untrackedEvents },
  });

  const first = reportWith(withEvents([women]));
  assert.equal(first.actions[0]!.code, 'broadcast-events-untracked');
  assert.match(
    first.actions[0]!.text,
    /2026年全国象棋女子甲级联赛 \(dpxq 12776, live, 09-23 to 09-27\)/,
  );
  assert.match(
    renderMistboardReadoutMarkdown(first),
    /Broadcasts: 376 stored boards, 0 unservable, 1 top event on dpxq not relayed/,
  );

  const second = reportWith(withEvents([women]), first);
  assert.equal(second.actions.length, 0, 'the standing list does not re-fire');

  const third = reportWith(withEvents([women, asian]), second);
  assert.equal(third.actions.length, 1);
  assert.match(third.actions[0]!.text, /dpxq lists 1 top event we do not relay: 亚洲/);

  const unreadable = reportWith(withEvents(null), third);
  assert.equal(unreadable.actions.length, 0);
  assert.match(renderMistboardReadoutMarkdown(unreadable), /dpxq index unreadable/);
});

// The build ships without the AB-JChess net when the authors' release does not
// answer (scripts/fetch-abjchess-net.sh soft-fails), which hides the top jieqi
// bot. That has to reach a person: the daily check emails the day it appears.
test('an engine missing on the serving box emails the day it appears, then stays in the report', () => {
  const abj = { variant: 'jieqi', binary: 'ab-jchess' };
  const daily = (
    missingEngines: MistboardReadoutRuntime['missingEngines'],
    previousReport?: ReturnType<typeof buildMistboardReadout>,
  ) =>
    buildMistboardReadout({
      snapshotId: 'readout_engines',
      trigger: 'daily',
      now: new Date('2026-10-06T17:23:00Z'),
      runtime: { ...runtime, missingEngines },
      facts: emptyFacts,
      previousReport,
    });

  const healthy = daily([]);
  assert.equal(healthy.actions.length, 0);

  const first = daily([abj], healthy);
  assert.equal(first.verdict, 'action');
  assert.equal(first.actions[0]!.code, 'engines-missing');
  assert.match(first.actions[0]!.text, /ab-jchess \(jieqi\)/);
  assert.match(first.actions[0]!.text, /abjchess-net: WARNING/);
  assert.deepEqual(
    decideReadoutEmail({
      report: first,
      reused: false,
      previousAlertKey: healthy.alertKey,
      enabled: true,
    }),
    { send: true, reason: 'daily-alert' },
  );

  // The gap latches until a build fetches the net: no second email, but every
  // report keeps naming it.
  const second = daily([abj], first);
  assert.equal(second.actions.length, 0);
  assert.match(
    renderMistboardReadoutMarkdown(second),
    /Engines missing on the serving box: ab-jchess \(jieqi\)/,
  );

  // Fixed, then lost again: a new gap, a new email.
  const again = daily([abj], daily([], second));
  assert.equal(again.actions[0]!.code, 'engines-missing');

  // A runtime that cannot see the box (the local CLI) says nothing.
  assert.equal(daily(undefined).actions.length, 0);
  assert.doesNotMatch(renderMistboardReadoutMarkdown(healthy), /Engines missing/);
});

test('new feedback alerts on arrival with paths only, and nothing else does', () => {
  const feedback = (
    received: number,
    recentPaths: Array<string | null>,
  ): MistboardReadoutFacts => ({
    ...emptyFacts,
    feedback: { received, recentPaths },
  });

  // No baseline (the first readout to count feedback): nothing to call new.
  const first = reportWith(feedback(7, ['/zh-hans/blog/cao-yanlei', '/contact', null]));
  assert.equal(first.actions.length, 0);
  assert.equal(first.verdict, 'healthy');
  assert.doesNotMatch(renderMistboardReadoutMarkdown(first), /Feedback/);

  // Nothing new the next day: quiet.
  const second = reportWith(feedback(7, ['/zh-hans/blog/cao-yanlei', '/contact', null]), first);
  assert.equal(second.actions.length, 0);

  // Two arrive: the line names the two newest pages and never a body or address.
  const third = reportWith(
    feedback(9, ['/play?ref=x', '/zh-hans/blog/cao-yanlei', '/contact']),
    second,
  );
  assert.equal(third.verdict, 'action');
  assert.equal(third.actions.length, 1);
  assert.equal(third.actions[0]!.code, 'feedback-new');
  assert.equal(third.actions[0]!.ownerIssue, null);
  assert.equal(
    third.actions[0]!.text,
    '2 new feedback messages since the last readout (`/play`, `/zh-hans/blog/cao-yanlei`). Read with npm run feedback:inbox.',
  );

  // More than three: three paths and an ellipsis.
  const many = reportWith(feedback(14, ['/a', '/b', '/c', '/d', '/e']), third);
  assert.match(
    many.actions[0]!.text,
    /^5 new feedback messages since the last readout \(`\/a`, `\/b`, `\/c`, …\)/,
  );

  // The readout lands on a public issue, and the path is whatever the client
  // sent: anything that is not a plain page path is not echoed.
  const hostile = reportWith(feedback(15, ['/x [buy now](https://spam.example) `tick`']), many);
  assert.match(
    hostile.actions[0]!.text,
    /^1 new feedback message since the last readout \(an unlisted page\)/,
  );
  assert.doesNotMatch(hostile.actions[0]!.text, /spam\.example/);

  // A failed feedback collector last time is no baseline either.
  const afterFailure = reportWith(feedback(16, ['/learn']), { ...hostile, feedback: null });
  assert.equal(afterFailure.actions.length, 0);
});

test('new feedback on consecutive days alerts both days; a standing backlog does not', () => {
  // The daily email and issue comment skip a report whose alert key matches
  // the previous one ("same problem"). Each arrival is a different message,
  // so its key has to differ, or the second day's message is never surfaced.
  const feedback = (received: number): MistboardReadoutFacts => ({
    ...emptyFacts,
    feedback: { received, recentPaths: ['/contact'] },
  });
  const baseline = reportWith(feedback(2), reportWith(feedback(2)));
  assert.equal(baseline.actions.length, 0);

  const a = reportWith(feedback(3), baseline);
  assert.equal(a.actions[0]?.code, 'feedback-new');
  assert.notEqual(a.alertKey, baseline.alertKey);

  const b = reportWith(feedback(4), a);
  assert.equal(b.actions[0]?.code, 'feedback-new');
  assert.notEqual(b.alertKey, a.alertKey, 'a second day of new feedback is not the same problem');

  const c = reportWith(feedback(4), b);
  assert.equal(c.actions.length, 0);
  assert.equal(c.verdict, 'healthy');
});

// Brian, 2026-10-16: deploys must not stop people starting games for 10 to 15
// minutes. A drain refuses creates until the release commits its restart.
test('a drain summary reads as held creates: commit wait if committed, else the whole drain', () => {
  const lapsedAfterCommit = deployDrainFromSummary(
    {
      outcome: 'lapsed',
      activatedAt: 1_000,
      endedAt: 900_000,
      durationMs: 899_000,
      committed: true,
      commitWaitMs: 241_000,
      refusedCreates: 0,
    },
    'f5ca706f',
  );
  assert.equal(lapsedAfterCommit?.heldMs, 241_000);
  assert.equal(isDisruptiveDrain(lapsedAfterCommit!), false);

  const cancelledPending = deployDrainFromSummary(
    {
      outcome: 'cancelled',
      activatedAt: 0,
      endedAt: 400_000,
      durationMs: 400_000,
      committed: false,
    },
    null,
  );
  assert.equal(cancelledPending?.heldMs, 400_000);
  assert.equal(cancelledPending?.refusedCreates, 0);
  assert.equal(isDisruptiveDrain(cancelledPending!), true);

  assert.equal(isDisruptiveDrain({ heldMs: 30_000, refusedCreates: 1 }), true);
  assert.equal(deployDrainFromSummary({ outcome: 'shutdown' }, null), null);
});

// 2026-12-13: 16 refused requests were two clients retrying every few seconds
// through the 503 (#478). The readout counts clients, and still parses the
// summaries written before refusedClients existed.
test('a drain summary reads refused clients, and an older one without them judges by requests', () => {
  const withClients = deployDrainFromSummary(
    {
      outcome: 'shutdown',
      activatedAt: 0,
      endedAt: 420_000,
      committed: true,
      commitWaitMs: 60_000,
      refusedCreates: 16,
      refusedClients: 2,
    },
    'abc123',
  );
  assert.equal(withClients?.refusedCreates, 16);
  assert.equal(withClients?.refusedClients, 2);
  assert.equal(drainRefusedCount(withClients!), 2);
  assert.equal(isDisruptiveDrain(withClients!), true);

  const older = deployDrainFromSummary(
    {
      outcome: 'shutdown',
      activatedAt: 0,
      endedAt: 420_000,
      committed: true,
      commitWaitMs: 60_000,
      refusedCreates: 3,
    },
    'abc123',
  );
  assert.equal(older?.refusedCreates, 3);
  assert.equal(older?.refusedClients, undefined);
  assert.equal(drainRefusedCount(older!), 3);
  assert.equal(isDisruptiveDrain(older!), true);
  assert.equal(isDisruptiveDrain({ ...older!, refusedCreates: 0 }), false);

  const report = buildMistboardReadout({
    snapshotId: 'readout_2026-12-13',
    trigger: 'daily',
    now: new Date('2026-12-13T17:23:00Z'),
    runtime,
    facts: {
      ...emptyFacts,
      deploys: {
        windowDays: 7,
        drains: 2,
        disruptive: [
          { ...withClients!, activatedAt: Date.parse('2026-12-13T02:51:00Z') },
          { ...older!, activatedAt: Date.parse('2026-12-12T08:00:00Z') },
        ],
      },
    },
  });
  const action = report.actions.find((entry) => entry.code === 'deploy-held-creates');
  assert.equal(action?.severity, 'action');
  assert.match(
    action!.text,
    /2026-12-13 02:51 UTC held 1\.0 min, 2 clients refused \(16 requests, shutdown\)/,
  );
  assert.match(action!.text, /2026-12-12 08:00 UTC held 1\.0 min, 3 requests refused \(shutdown\)/);
  assert.doesNotMatch(action!.text, /\u2014/);
});

test('a disruptive deploy alerts in the first readout after it, once, each one its own alert', () => {
  const drain = (at: string, heldMin: number, refused: number): MistboardReadoutDeployDrain => {
    const activatedAt = Date.parse(at);
    return {
      activatedAt,
      endedAt: activatedAt + heldMin * 60_000 + 1_000,
      outcome: 'shutdown',
      committed: true,
      heldMs: heldMin * 60_000,
      refusedCreates: refused,
      buildRevision: 'abc123',
    };
  };
  const facts = (disruptive: MistboardReadoutDeployDrain[], drains = disruptive.length) => ({
    ...emptyFacts,
    deploys: { windowDays: 7, drains, disruptive },
  });
  const at = (
    now: string,
    f: MistboardReadoutFacts,
    previousReport?: ReturnType<typeof buildMistboardReadout>,
  ) =>
    buildMistboardReadout({
      snapshotId: `readout_${now}`,
      trigger: 'daily',
      now: new Date(now),
      runtime,
      facts: f,
      previousReport,
    });

  const quiet = at('2026-10-15T17:23:00Z', facts([], 3));
  assert.equal(quiet.verdict, 'healthy');
  assert.match(
    renderMistboardReadoutMarkdown(quiet),
    /- Deploys: 3 drains in the last 7 days, 0 held new games over 5 min or refused a create/,
  );

  const sixMinutes = drain('2026-10-16T09:00:00Z', 6, 0);
  const day1 = at('2026-10-16T17:23:00Z', facts([sixMinutes], 4), quiet);
  assert.equal(day1.verdict, 'watch');
  assert.equal(day1.actions[0]?.code, 'deploy-held-creates');
  assert.equal(day1.actions[0]?.severity, 'watch');
  assert.match(day1.actions[0]!.text, /^1 deploy drain held new games, none refused: /);
  assert.match(day1.actions[0]!.text, /2026-10-16 09:00 UTC held 6\.0 min, 0 refused/);

  // Still in the window the next day, but already reported: quiet.
  const day2 = at('2026-10-17T17:23:00Z', facts([sixMinutes], 4), day1);
  assert.equal(day2.actions.length, 0);
  assert.equal(day2.verdict, 'healthy');

  // A second incident is a new alert, not "the same problem".
  const refused = drain('2026-10-18T08:00:00Z', 1, 2);
  const day3 = at('2026-10-18T17:23:00Z', facts([sixMinutes, refused]), day2);
  assert.equal(day3.actions.length, 1);
  assert.match(day3.actions[0]!.text, /^1 deploy drain turned new games away: 2026-10-18 08:00/);
  // A refused create asks for action however short the hold.
  assert.equal(day3.actions[0]?.severity, 'action');
  assert.equal(day3.verdict, 'action');
  const day4 = at(
    '2026-10-19T17:23:00Z',
    facts([sixMinutes, refused, drain('2026-10-19T08:00:00Z', 1, 1)]),
    day3,
  );
  assert.equal(day4.actions[0]?.code, 'deploy-held-creates');
  assert.notEqual(day4.alertKey, day3.alertKey);

  // A long hold that refused nobody stays a watch.
  const long = at('2026-10-20T17:23:00Z', facts([drain('2026-10-20T08:00:00Z', 12, 0)]), day4);
  assert.equal(long.actions[0]?.severity, 'watch');
  assert.equal(long.verdict, 'watch');

  // After a failed deploys collector, nothing was reported: report what is new
  // since the readout before it.
  const failed = {
    ...day1,
    deploys: null,
    collectorErrors: [{ section: 'deploys' as const, code: 'collector_failed' as const }],
  };
  const recovered = at('2026-10-17T17:23:00Z', facts([sixMinutes]), failed);
  assert.equal(recovered.actions[0]?.code, 'deploy-held-creates');
});

test('the alert key holds steady while counters move under an unchanged problem', () => {
  const first = reportWith(
    factsWithProduct({ completedGames: 22, previousCompletedGames: 46, humanPlayers: 9 }),
  );
  const second = reportWith(
    factsWithProduct({ completedGames: 21, previousCompletedGames: 47, humanPlayers: 8 }),
  );
  assert.notEqual(first.decisionFingerprint, second.decisionFingerprint);
  assert.equal(first.alertKey, second.alertKey);
  assert.notEqual(first.alertKey, reportWith(emptyFacts).alertKey);
});

test('the weekly markdown carries players, split, variants and a trend', () => {
  const report = reportWith({
    ...factsWithProduct({
      completedGames: 78,
      previousCompletedGames: 22,
      humanPlayers: 17,
      previousHumanPlayers: 7,
      returningPlayers: 4,
      signedInPlayers: 5,
      abortedGames: 2,
      completedGamesByMode: { pvp: 45, pve: 33, eve: 12 },
      completedGamesByVariant: [
        { variant: 'jieqi', count: 43 },
        { variant: 'xiangqi', count: 15 },
        { variant: 'jungle', count: 11 },
        { variant: 'banqi', count: 4 },
        { variant: 'dark-xiangqi', count: 4 },
        { variant: 'jungle-flip', count: 1 },
      ],
    }),
    trend: [
      { periodEnd: '2026-08-24T00:00:00Z', completedGames: 46, humanPlayers: null },
      { periodEnd: '2026-08-31T00:00:00Z', completedGames: 22, humanPlayers: 7 },
    ],
  });
  const markdown = renderMistboardReadoutMarkdown(report);
  assert.match(markdown, /Players: 17 \(\+10 week over week\), 4 returning, 5 signed in/);
  assert.match(markdown, /Modes: pvp 45, pve 33, plus 12 bot-vs-bot outside the count above/);
  assert.match(markdown, /Variants: jieqi 43,.*and 1 more/);
  assert.match(markdown, /Aborted before a result: 2/);
  assert.match(markdown, /trend, oldest first: 46 22 78/);
});

test('a stored v1 product renders without undefined or NaN', () => {
  // /readouts renders stored snapshots, so this renderer meets payloads written
  // before the player counts existed. The first prod load of the page printed
  // "Players: undefined (NaN week over week)" because every test until this one
  // built a fresh report.
  const v1Product = {
    accountsCreated: 3,
    previousAccountsCreated: 4,
    completedGames: 78,
    previousCompletedGames: 22,
    completedGamesByMode: { pve: 78, eve: 253 },
    completedGamesByVariant: [{ variant: 'jieqi', count: 44 }],
  } as unknown as MistboardReadoutProduct;
  const markdown = renderMistboardReadoutMarkdown(
    reportWith({ ...emptyFacts, product: v1Product }),
  );
  assert.doesNotMatch(markdown, /undefined|NaN/);
  assert.doesNotMatch(markdown, /players:/i);
  assert.match(markdown, /Completed games: 78 \(\+56 week over week\)/);
});

test('a cleared checkpoint reads as cleared rather than zero remaining', () => {
  const puzzles = buildElephantChessPuzzleQualityReport({
    aggregates: [qualityAggregate({ sessions: 414, starts: 239 })],
    pilotRunId: ELEPHANTCHESS_PILOT_RUN_ID,
    generatedAt: '2026-07-21T00:00:00Z',
  });
  const markdown = renderMistboardReadoutMarkdown(reportWith({ ...emptyFacts, puzzles }));
  assert.match(markdown, /Checkpoints: plumbing cleared, 761 starts to quality gate/);
});

test('serialized readouts exclude prohibited identity and secret keys', () => {
  const report = buildMistboardReadout({
    snapshotId: 'readout_redaction',
    trigger: 'daily',
    now: new Date('2026-07-22T17:23:00Z'),
    runtime,
    facts: emptyFacts,
  });
  const prohibited = new Set([
    'email',
    'handle',
    'ip',
    'sessionId',
    'cookie',
    'token',
    'databaseUrl',
    'failureReason',
  ]);
  const keys = collectKeys(report);
  assert.deepEqual(
    [...keys].filter((key) => prohibited.has(key)),
    [],
  );
});

function qualityAggregate(overrides: Partial<PuzzleQualityAggregate> = {}): PuzzleQualityAggregate {
  return {
    puzzleId: 'xq-pilot-1',
    variant: 'xiangqi',
    sourceKind: 'mined',
    miningCandidateId: 'candidate-1',
    miningRunId: ELEPHANTCHESS_PILOT_RUN_ID,
    sessions: 0,
    starts: 0,
    solves: 0,
    cleanSolves: 0,
    reveals: 0,
    abandons: 0,
    bounces: 0,
    inProgress: 0,
    wrongAttempts: 0,
    hints: 0,
    votesUp: 0,
    votesDown: 0,
    averageCompletionSeconds: null,
    signedInAttempts: 0,
    signedInSolves: 0,
    rating: 1_600,
    ratingDeviation: 350,
    countedRetryStarts: 0,
    countedRetryWrongAttempts: 0,
    countedRetryPlayers: 0,
    ...overrides,
  };
}

function collectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      keys.add(key);
      collectKeys(item, keys);
    }
  }
  return keys;
}

test('unknown collector sections stay under Operations before Content', () => {
  const markdown = renderMistboardReadoutMarkdown(
    reportWith({
      ...emptyFacts,
      collectorErrors: [{ section: 'mining', code: 'collector_failed' }],
    }),
  );
  const operations = markdown.match(/^## Operations\n([\s\S]*?)(?=^## )/m)?.[1];
  assert.ok(operations, 'Operations section exists');
  assert.ok(operations.includes('- Unknown sections: mining'));
  assert.doesNotMatch(markdown.slice(markdown.indexOf('## Content')), /Unknown sections:/);
});

test('the operations section carries the broadcast viewer peak only when the runtime has one', () => {
  const without = renderMistboardReadoutMarkdown(reportWith(emptyFacts));
  assert.doesNotMatch(without, /Broadcast viewers/);

  const report = buildMistboardReadout({
    snapshotId: 'readout_viewers',
    trigger: 'weekly',
    now: new Date('2026-07-20T17:23:00Z'),
    runtime: { ...runtime, broadcastViewersPeak: 14 },
    facts: emptyFacts,
  });
  assert.equal(report.production.broadcastViewersPeak, 14);
  assert.match(renderMistboardReadoutMarkdown(report), /Broadcast viewers: peak 14 open streams/);
});

function deliveryFacts(
  sent = 20,
  bounced = 1,
  suppressed = 1,
  complaintsReceived = 0,
): MistboardReadoutFacts {
  const counts = {
    requested: sent,
    sent,
    delivered: 0,
    bounced,
    suppressed,
    complained: 0,
    completed: 0,
  };
  return {
    ...emptyFacts,
    loginEmailDelivery: { last7d: counts, last30d: counts, complaintsReceived },
  };
}

test('login delivery rate needs 20 sends and strictly more than 5 percent', () => {
  for (const [sent, bounced, suppressed, alerts] of [
    [19, 1, 1, false],
    [20, 1, 0, false],
    [20, 0, 1, false],
    [20, 1, 1, true],
    [40, 1, 1, false],
    [40, 2, 1, true],
    [0, 4, 1, false],
  ] as const) {
    const report = reportWith(deliveryFacts(sent, bounced, suppressed));
    assert.equal(
      report.actions.some((a) => a.code === 'login-email-delivery-rate'),
      alerts,
      `${sent} sends, ${bounced} bounces, ${suppressed} suppressions`,
    );
  }
});

test('login delivery rate holds its alert key, clears, and alerts on re-crossing', () => {
  const first = reportWith(deliveryFacts());
  assert.equal(first.verdict, 'action');
  assert.equal(first.actions[0]?.ownerIssue, 841);
  const unchanged = reportWith(deliveryFacts(30, 2, 1), first);
  assert.equal(unchanged.alertKey, first.alertKey);
  assert.notEqual(unchanged.decisionFingerprint, first.decisionFingerprint);
  const recovered = reportWith(deliveryFacts(40, 1, 1), unchanged);
  assert.equal(recovered.verdict, 'healthy');
  assert.notEqual(recovered.alertKey, unchanged.alertKey);
  const recrossed = reportWith(deliveryFacts(40, 2, 1), recovered);
  assert.equal(recrossed.verdict, 'action');
  assert.notEqual(recrossed.alertKey, recovered.alertKey);
});

test('login complaint arrivals alert independently of rolling totals and send volume', () => {
  const baseline = reportWith(deliveryFacts(0, 0, 0));
  const first = reportWith(deliveryFacts(0, 0, 0, 1), baseline);
  assert.equal(first.actions[0]?.code, 'login-email-complaint-new');
  assert.equal(first.verdict, 'action');
  const second = reportWith(deliveryFacts(0, 0, 0, 2), first);
  assert.notEqual(second.alertKey, first.alertKey);
  assert.match(second.actions[0]!.text, /1 new login email spam complaint/);
  const unchanged = reportWith(deliveryFacts(0, 0, 0, 2), second);
  assert.equal(unchanged.actions.length, 0);
  assert.equal(unchanged.verdict, 'healthy');
  assert.equal(reportWith(deliveryFacts(0, 0, 0, 1)).verdict, 'action');
});

test('login collection failure is unknown, preserves the complaint cursor, and does not invent zero events', () => {
  const initial = reportWith(deliveryFacts(20, 0, 0, 2));
  const failed = reportWith(
    {
      ...emptyFacts,
      loginEmailDelivery: null,
      collectorErrors: [{ section: 'loginEmailDelivery', code: 'collector_failed' }],
    },
    initial,
  );
  assert.equal(failed.verdict, 'unknown');
  assert.equal(failed.loginEmailDelivery, null);
  assert.equal(failed.loginEmailComplaintsSeen, 2);
  assert.match(renderMistboardReadoutMarkdown(failed), /Login email delivery unavailable/);
  const stillFailed = reportWith(
    {
      ...emptyFacts,
      loginEmailDelivery: null,
      collectorErrors: [{ section: 'loginEmailDelivery', code: 'collector_failed' }],
    },
    failed,
  );
  assert.equal(stillFailed.alertKey, failed.alertKey);
  const recovered = reportWith(deliveryFacts(20, 0, 0, 2), stillFailed);
  assert.equal(recovered.verdict, 'healthy');
  const arrivedDuringFailure = reportWith(deliveryFacts(20, 0, 0, 3), stillFailed);
  assert.equal(arrivedDuringFailure.actions[0]?.code, 'login-email-complaint-new');
  const zero = reportWith(deliveryFacts(0, 0, 0));
  assert.equal(zero.verdict, 'healthy');
  assert.match(renderMistboardReadoutMarkdown(zero), /Login email.*0 sent/);
  const legacy = reportWith(emptyFacts);
  delete legacy.loginEmailDelivery;
  delete legacy.loginEmailComplaintsSeen;
  assert.doesNotThrow(() => renderMistboardReadoutMarkdown(legacy));
  assert.equal(reportWith(deliveryFacts(0, 0, 0, 1), legacy).verdict, 'action');
});

function botVariant(
  variant: string,
  timeLossRoomIds: string[],
  overrides: Partial<MistboardReadoutBotTimingVariant> = {},
): MistboardReadoutBotTimingVariant {
  return {
    variant,
    botGames: 10,
    timeLosses: timeLossRoomIds.length,
    timeLossRoomIds,
    replies: 200,
    p95ReplyMs: 1_840,
    pacedReplies: 150,
    ...overrides,
  };
}

function botFacts(...variants: MistboardReadoutBotTimingVariant[]): MistboardReadoutFacts {
  return { ...emptyFacts, botTiming: { variants } };
}

test('a bot loss on time alerts in the first readout that holds it, once per game', () => {
  const quiet = reportWith(botFacts(botVariant('xiangqi', []), botVariant('jieqi', [])));
  assert.equal(quiet.verdict, 'healthy');
  assert.equal(quiet.actions.length, 0);

  // Planted: one loss in one variant is an action naming the game.
  const day1 = reportWith(
    botFacts(botVariant('xiangqi', ['room_a']), botVariant('jieqi', [])),
    quiet,
  );
  assert.equal(day1.verdict, 'action');
  assert.equal(day1.actions.length, 1);
  assert.equal(day1.actions[0]?.code, 'bot-time-losses');
  assert.equal(day1.actions[0]?.ownerIssue, null);
  assert.match(
    day1.actions[0]!.text,
    /^Bots lost 1 new game on time \(xiangqi 1; 1 in the last 7 days, expected 0\): room_a\./,
  );

  // Still in the rolling window the next day: already reported, quiet.
  const day2 = reportWith(
    botFacts(botVariant('xiangqi', ['room_a']), botVariant('jieqi', [])),
    day1,
  );
  assert.equal(day2.actions.length, 0);
  assert.equal(day2.verdict, 'healthy');
  assert.notEqual(day2.alertKey, day1.alertKey);
  const day3 = reportWith(botFacts(botVariant('xiangqi', ['room_a'])), day2);
  assert.equal(day3.alertKey, day2.alertKey);

  // The old loss ages out on the day a new one arrives: the count is flat at 1,
  // and the new game still alerts as its own event.
  const day4 = reportWith(botFacts(botVariant('xiangqi', ['room_b'])), day3);
  assert.equal(day4.actions.length, 1);
  assert.match(day4.actions[0]!.text, /: room_b\./);
  const day5 = reportWith(botFacts(botVariant('xiangqi', ['room_b', 'room_c'])), day4);
  assert.equal(day5.actions.length, 1);
  assert.match(day5.actions[0]!.text, /lost 1 new game on time \(xiangqi 1; 2 in the last 7 days/);
  assert.notEqual(day5.alertKey, day4.alertKey);

  // Only the variant with a new loss is named.
  const both = reportWith(
    botFacts(botVariant('xiangqi', ['room_b', 'room_c']), botVariant('duck-xiangqi', ['room_d'])),
    day5,
  );
  assert.deepEqual(
    both.actions.map((action) => action.dedupeKey),
    ['bot-time-losses:duck-xiangqi:room_d'],
  );
});

test('new bot losses on time in several variants are one action with no owner issue', () => {
  const quiet = reportWith(botFacts(botVariant('xiangqi', [])));
  const many = reportWith(
    botFacts(
      botVariant('xiangqi', ['room_x']),
      botVariant('go', ['room_g']),
      botVariant('chinese-checkers', ['room_c']),
    ),
    quiet,
  );
  assert.equal(many.actions.length, 1);
  const action = many.actions[0]!;
  assert.equal(action.code, 'bot-time-losses');
  assert.equal(action.ownerIssue, null);
  assert.equal(
    action.dedupeKey,
    'bot-time-losses:chinese-checkers:room_c,go:room_g,xiangqi:room_x',
  );
  assert.match(
    action.text,
    /^Bots lost 3 new games on time \(chinese-checkers 1, go 1, xiangqi 1; 3 in the last 7 days, expected 0\): room_c, room_g, room_x\. Read those games'/,
  );
  // More than three new games: three room ids, then an ellipsis.
  const more = reportWith(
    botFacts(botVariant('xiangqi', ['room_x', 'room_y']), botVariant('go', ['room_g', 'room_h'])),
    quiet,
  );
  assert.equal(more.actions.length, 1);
  assert.match(more.actions[0]!.text, /: room_g, room_h, room_x, \.\.\.\. Read/);
});

test('a bot timing collector failure is unknown and the losses it hid are told after', () => {
  const day1 = reportWith(botFacts(botVariant('xiangqi', ['room_a'])));
  const failed = reportWith(
    {
      ...emptyFacts,
      botTiming: null,
      collectorErrors: [{ section: 'botTiming', code: 'collector_failed' }],
    },
    day1,
  );
  assert.equal(failed.verdict, 'unknown');
  assert.equal(failed.actions.length, 0);
  assert.match(renderMistboardReadoutMarkdown(failed), /- Bot timing unavailable\./);
  // The failed readout listed nothing, so every loss in the window is told
  // again rather than risk missing one that arrived during the failure.
  const recovered = reportWith(botFacts(botVariant('xiangqi', ['room_a', 'room_b'])), failed);
  assert.equal(recovered.actions.length, 1);
  assert.match(recovered.actions[0]!.text, /lost 2 new games on time/);
});

test('a snapshot from before bot timing parses, renders, and seeds the edge', () => {
  const legacy = reportWith(emptyFacts);
  delete legacy.botTiming;
  const markdown = renderMistboardReadoutMarkdown(legacy);
  assert.doesNotMatch(markdown, /Bot timing|undefined|NaN/);
  const stored = JSON.parse(JSON.stringify(legacy)) as typeof legacy;
  const next = reportWith(botFacts(botVariant('xiangqi', ['room_a'])), stored);
  assert.equal(next.actions[0]?.code, 'bot-time-losses');
  // No time losses after an old snapshot: nothing to say.
  assert.equal(reportWith(botFacts(botVariant('xiangqi', [])), stored).verdict, 'healthy');
});

test('the bot timing line reads per variant, busiest first, and handles no replies', () => {
  assert.equal(
    renderBotTiming({
      variants: [
        botVariant('jieqi', [], { botGames: 3, replies: 1, p95ReplyMs: 950 }),
        botVariant('xiangqi', ['room_a'], { botGames: 12, replies: 240, p95ReplyMs: 1_840 }),
        botVariant('fog-xiangqi', [], { botGames: 1, replies: 0, p95ReplyMs: null }),
      ],
    }),
    '- Bot timing, last 7 days (compute plus pacing wait): ' +
      'xiangqi 12 games, 1 lost on time, p95 reply 1.8 s over 240 replies; ' +
      'jieqi 3 games, 0 lost on time, p95 reply 0.9 s over 1 reply; ' +
      'fog-xiangqi 1 game, 0 lost on time, p95 reply n/a over 0 replies',
  );
  assert.match(renderBotTiming({ variants: [] }), /no counted PvE games/);
  const markdown = renderMistboardReadoutMarkdown(reportWith(botFacts(botVariant('xiangqi', []))));
  assert.match(markdown, /## Operations[\s\S]*- Bot timing, last 7 days[\s\S]*## Content/);
});

test('bot timing enters the decision fingerprint', () => {
  const a = reportWith(botFacts(botVariant('xiangqi', [], { p95ReplyMs: 1_000 })));
  const b = reportWith(botFacts(botVariant('xiangqi', [], { p95ReplyMs: 9_000 })));
  assert.notEqual(a.decisionFingerprint, b.decisionFingerprint);
});

// The shared KataGo jungle process (jungle-katago-monitor.ts). Each planted week
// below must trip its rule, and each quiet one must not.
//
// Blind spots, known and not tested here: the figures come from decision
// artifacts, which are written at game end, so a game still running is not seen
// and an aborted game is never seen; a game past 400 bot moves keeps only its
// first 400 decisions; bot-vs-bot, imported and stats-excluded games load the
// same process but are not counted, so traffic from them shows only as waits on
// counted moves; a game whose start failed before the first decision is seen
// only if it ended on time or with the KataGo bot seated; and a request with no
// game behind it (the prewarm on room create) can take the restart mark from
// the move after a crash.
function katagoWeek(
  overrides: Partial<MistboardReadoutKatagoJungle> = {},
): MistboardReadoutKatagoJungle {
  return {
    moves: 200,
    slowWaitMoves: 2,
    p95QueueWaitMs: 120,
    maxQueueWaitMs: 340,
    coldStarts: 3,
    restarts: 0,
    retriedMoves: 0,
    queueTimeoutRoomIds: [],
    engineResignRoomIds: [],
    timeLossRoomIds: [],
    ...overrides,
  };
}

function katagoFacts(
  katago: MistboardReadoutKatagoJungle,
  jungleTimeLosses: string[] = [],
): MistboardReadoutFacts {
  return {
    ...emptyFacts,
    botTiming: { variants: [botVariant('jungle', jungleTimeLosses)], katagoJungle: katago },
  };
}

const katagoCodes = (report: ReturnType<typeof reportWith>) =>
  report.actions.map((action) => action.code).filter((code) => code.startsWith('katago-jungle'));

test('quiet KataGo traffic raises nothing', () => {
  const quiet = reportWith(katagoFacts(katagoWeek()));
  assert.deepEqual(katagoCodes(quiet), []);
  assert.equal(quiet.verdict, 'healthy');
  // At the thresholds, not past them: still quiet.
  const edge = reportWith(katagoFacts(katagoWeek({ slowWaitMoves: 10, p95QueueWaitMs: 500 })));
  assert.deepEqual(katagoCodes(edge), []);
});

test('planted: games overlapping on the shared process warn to add a second one', () => {
  // 15% of moves waited over 0.3 s, and the 95th percentile is 0.9 s.
  const busy = reportWith(katagoFacts(katagoWeek({ slowWaitMoves: 30, p95QueueWaitMs: 900 })));
  assert.deepEqual(katagoCodes(busy), ['katago-jungle-queue-busy']);
  const action = busy.actions.find((entry) => entry.code === 'katago-jungle-queue-busy')!;
  assert.equal(action.severity, 'watch');
  assert.match(
    action.text,
    /^Jungle KataGo bot: 15% of its 200 moves in the last 7 days waited more than 0\.3 s for another game's move to finish, and 1 move in 20 waited 0\.9 s or longer\./,
  );
  assert.match(action.text, /Add a second Jungle KataGo process/);
  // Either condition alone trips it: a long tail with few slow moves...
  const tail = reportWith(katagoFacts(katagoWeek({ slowWaitMoves: 4, p95QueueWaitMs: 650 })));
  assert.deepEqual(katagoCodes(tail), ['katago-jungle-queue-busy']);
  // ...or many slow moves under a p95 of 0.5 s.
  const share = reportWith(katagoFacts(katagoWeek({ slowWaitMoves: 16, p95QueueWaitMs: 450 })));
  assert.deepEqual(katagoCodes(share), ['katago-jungle-queue-busy']);
  // Judged on level: a second busy day still warns, under the same alert key.
  const again = reportWith(
    katagoFacts(katagoWeek({ slowWaitMoves: 30, p95QueueWaitMs: 900 })),
    busy,
  );
  assert.deepEqual(katagoCodes(again), ['katago-jungle-queue-busy']);
  assert.equal(again.alertKey, busy.alertKey);
});

test('under 50 moves the rate rule stays silent, however slow', () => {
  const thin = reportWith(
    katagoFacts(katagoWeek({ moves: 49, slowWaitMoves: 30, p95QueueWaitMs: 4_000 })),
  );
  assert.deepEqual(katagoCodes(thin), []);
});

test('planted: one queue timeout alerts, at any traffic, once per game', () => {
  const quiet = reportWith(katagoFacts(katagoWeek({ moves: 3 })));
  const day1 = reportWith(
    katagoFacts(katagoWeek({ moves: 3, queueTimeoutRoomIds: ['jgl_q1'] })),
    quiet,
  );
  assert.equal(day1.verdict, 'action');
  assert.deepEqual(katagoCodes(day1), ['katago-jungle-engine-failures']);
  const action = day1.actions.find((entry) => entry.code === 'katago-jungle-engine-failures')!;
  assert.equal(action.severity, 'action');
  assert.match(
    action.text,
    /^Jungle KataGo bot, new since the last readout \(expected none\): 1 game where a move gave up waiting for the engine \(jgl_q1\)\./,
  );
  // Still in the window the next day: already told.
  const day2 = reportWith(
    katagoFacts(katagoWeek({ moves: 3, queueTimeoutRoomIds: ['jgl_q1'] })),
    day1,
  );
  assert.deepEqual(katagoCodes(day2), []);
  // A new game is a new alert key.
  const day3 = reportWith(
    katagoFacts(katagoWeek({ moves: 3, queueTimeoutRoomIds: ['jgl_q1', 'jgl_q2'] })),
    day2,
  );
  assert.deepEqual(katagoCodes(day3), ['katago-jungle-engine-failures']);
  assert.notEqual(day3.alertKey, day1.alertKey);
});

test('planted: an engine resignation or a loss on time by the KataGo bot alerts once', () => {
  const resigned = reportWith(katagoFacts(katagoWeek({ engineResignRoomIds: ['jgl_r1'] })));
  assert.deepEqual(katagoCodes(resigned), ['katago-jungle-engine-failures']);
  assert.match(
    resigned.actions[0]!.text,
    /1 game the bot resigned because the engine gave no move/,
  );

  // The KataGo loss on time is told by its own rule, not twice.
  const flagged = reportWith(
    katagoFacts(katagoWeek({ timeLossRoomIds: ['jgl_t1'] }), ['jgl_t1', 'jgl_misty']),
  );
  assert.deepEqual(
    flagged.actions.map((action) => action.code),
    ['bot-time-losses', 'katago-jungle-engine-failures'],
  );
  assert.match(flagged.actions[0]!.text, /jgl_misty/);
  assert.doesNotMatch(flagged.actions[0]!.text, /jgl_t1/);
  assert.match(flagged.actions[1]!.text, /1 game lost on time \(jgl_t1\)/);
});

test('the KataGo line renders, and an older snapshot without it still renders', () => {
  const line = renderKatagoJungle(katagoWeek({ slowWaitMoves: 30, p95QueueWaitMs: 900 }));
  assert.match(line, /^- Jungle KataGo process, last 7 days: 200 moves, 30 waited over 0\.3 s/);
  const report = reportWith(katagoFacts(katagoWeek()));
  assert.match(renderMistboardReadoutMarkdown(report), /Jungle KataGo process, last 7 days/);
  const legacy = reportWith(botFacts(botVariant('jungle', [])));
  assert.doesNotMatch(renderMistboardReadoutMarkdown(legacy), /Jungle KataGo/);
  assert.deepEqual(katagoCodes(legacy), []);
});

// Any first-party bot whose engine gave no usable move (bot-engine-failures).
// The planted weeks must trip the rule, one line per variant; the quiet ones
// must not; a KataGo jungle game is told once, by the KataGo rule.
//
// Blind spots, known and not tested here: the marks are written at game end, so
// a game still running is not seen; Jieqi's opening abort (and any tenant abort
// in a variant that writes no game start: xiangqi, banqi, jungle, flip jungle)
// leaves no games row, so it is seen only in the log and the alert email;
// Fortress Xiangqi (retired) and the Xiangqi Mahjong and Mahjong bots record no
// mark (the Mahjong bots fall back to a heuristic move and never resign); a
// game past 400 bot moves drops later decisions, so a failure that late leaves
// no artifact unless it forfeits; and bot-vs-bot, imported and stats-excluded
// games are not counted.
function engineFailures(
  variant: string,
  resignedRoomIds: string[],
  abortedRoomIds: string[] = [],
): MistboardReadoutBotEngineFailures {
  return { variant, resignedRoomIds, abortedRoomIds };
}

function engineFailureFacts(
  failures: MistboardReadoutBotEngineFailures[],
  katago?: MistboardReadoutKatagoJungle,
): MistboardReadoutFacts {
  return {
    ...emptyFacts,
    botTiming: {
      variants: [],
      engineFailures: failures,
      ...(katago ? { katagoJungle: katago } : {}),
    },
  };
}

const engineFailureActions = (report: ReturnType<typeof reportWith>) =>
  report.actions.filter((action) => action.code === 'bot-engine-failures');

test('quiet: no engine failures, or an older snapshot without the list, raises nothing', () => {
  const quiet = reportWith(engineFailureFacts([]));
  assert.deepEqual(engineFailureActions(quiet), []);
  assert.equal(quiet.verdict, 'healthy');
  const legacy = reportWith(botFacts(botVariant('xiangqi', [])));
  assert.deepEqual(engineFailureActions(legacy), []);
  assert.equal(legacy.verdict, 'healthy');
});

test('planted: engine failures in two variants alert per variant, once per game', () => {
  const day1 = reportWith(
    engineFailureFacts([
      engineFailures('gomoku', [], ['gmk_a1']),
      engineFailures('xiangqi', ['xq_r1', 'xq_r2']),
    ]),
  );
  assert.equal(day1.verdict, 'action');
  const actions = engineFailureActions(day1);
  assert.deepEqual(
    actions.map((action) => action.text),
    [
      "gomoku: 1 game aborted (gmk_a1) because the bot's engine gave no move, new since the last readout (expected none). Read those games' live-engine-decision artifacts and the server log's *_engine_failed_closed lines for the reject reason.",
      "xiangqi: 2 games the bot resigned (xq_r1, xq_r2) because the bot's engine gave no move, new since the last readout (expected none). Read those games' live-engine-decision artifacts and the server log's *_engine_failed_closed lines for the reject reason.",
    ],
  );
  assert.ok(actions.every((action) => action.severity === 'action'));
  assert.doesNotMatch(actions.map((action) => action.text).join('\n'), /—/);

  // Still in the window the next day: already told.
  const day2 = reportWith(
    engineFailureFacts([
      engineFailures('gomoku', [], ['gmk_a1']),
      engineFailures('xiangqi', ['xq_r1', 'xq_r2']),
    ]),
    day1,
  );
  assert.deepEqual(engineFailureActions(day2), []);

  // A new game in one variant is a new alert naming only that game.
  const day3 = reportWith(
    engineFailureFacts([
      engineFailures('gomoku', [], ['gmk_a1']),
      engineFailures('xiangqi', ['xq_r1', 'xq_r2'], ['xq_a3']),
    ]),
    day2,
  );
  const fresh = engineFailureActions(day3);
  assert.equal(fresh.length, 1);
  assert.match(fresh[0]!.text, /^xiangqi: 1 game aborted \(xq_a3\) because/);
  assert.notEqual(day3.alertKey, day1.alertKey);
});

test('no double report: a KataGo jungle resignation is told by the KataGo rule only', () => {
  const katago = katagoWeek({ engineResignRoomIds: ['jgl_r1'] });
  const onlyKatago = reportWith(engineFailureFacts([engineFailures('jungle', ['jgl_r1'])], katago));
  assert.deepEqual(
    onlyKatago.actions.map((action) => action.code),
    ['katago-jungle-engine-failures'],
  );
  // A MistyJungle failure beside it is still told, without the KataGo game.
  const both = reportWith(
    engineFailureFacts([engineFailures('jungle', ['jgl_r1', 'jgl_misty1'])], katago),
  );
  assert.deepEqual(both.actions.map((action) => action.code).sort(), [
    'bot-engine-failures',
    'katago-jungle-engine-failures',
  ]);
  const misty = engineFailureActions(both)[0]!;
  assert.match(misty.text, /^jungle: 1 game the bot resigned \(jgl_misty1\)/);
  assert.doesNotMatch(misty.text, /jgl_r1/);
});

const play: MistboardReadoutPlay = {
  pvpGames: 277,
  previousPvpGames: 48,
  pveGames: 410,
  previousPveGames: 450,
  pvpByTimeClass: [
    { timeClass: 'blitz', count: 200, previous: 30 },
    { timeClass: 'rapid', count: 65, previous: 18 },
    { timeClass: 'classical', count: 12, previous: 0 },
  ],
  pvpPlayers: 40,
  previousPvpPlayers: 22,
  pvpTop5Games: 233,
};

test('PvP and PvE show with their week over week change, then PvP by time control and its concentration', () => {
  const markdown = renderMistboardReadoutMarkdown(reportWith(factsWithProduct({ play })));
  assert.match(
    markdown,
    /- Modes: pve 410 \(-40 week over week\), pvp 277 \(\+229 week over week\)/,
  );
  assert.match(
    markdown,
    /- PvP by time control, change week over week: blitz 200 \(\+170\), rapid 65 \(\+47\), classical 12 \(\+12\)/,
  );
  assert.match(
    markdown,
    /- PvP players: 40 \(22 the week before\); the top 5 players sit in 233 of 277 PvP games \(84%\)/,
  );
});

test('a week with no PvP says so without a concentration share', () => {
  const lines = renderPlay({
    ...play,
    pvpGames: 0,
    pvpByTimeClass: [{ timeClass: 'blitz', count: 0, previous: 48 }],
    pvpPlayers: 0,
    pvpTop5Games: 0,
  });
  assert.equal(
    lines.some((line) => /NaN|top 5/.test(line)),
    false,
  );
  assert.ok(lines.some((line) => line.startsWith('- PvP players: 0 (22 the week before)')));
});

test('a stored snapshot from before the PvP split renders the old mode line and no play lines', () => {
  const report = reportWith(emptyFacts);
  const old = JSON.parse(JSON.stringify(report));
  assert.equal(old.product.play, undefined);
  const markdown = renderMistboardReadoutMarkdown(old);
  assert.match(markdown, /- Modes: pvp 6, pve 2/);
  assert.doesNotMatch(markdown, /PvP by time control|PvP players|pvp \d+ \(/);
});
