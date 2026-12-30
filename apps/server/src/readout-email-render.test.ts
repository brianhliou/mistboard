import assert from 'node:assert/strict';
import test from 'node:test';
import { CONTENT_CAVEATS } from './content-readout.js';
import { escapeHtml } from './email-layout.js';
import { buildMistboardReadout, type MistboardReadoutFacts } from './mistboard-readout.js';
import { buildReadoutSummary, readoutDelta, renderReadoutEmail } from './readout-email-render.js';

const product = {
  accountsCreated: 4,
  previousAccountsCreated: 5,
  completedGames: 100,
  previousCompletedGames: 50,
  completedGamesByMode: { pve: 100 },
  completedGamesByVariant: [{ variant: 'jieqi', count: 100 }],
  abortedGames: 0,
  humanPlayers: 20,
  previousHumanPlayers: 10,
  returningPlayers: 6,
  signedInPlayers: 8,
  activeAccounts28d: 40,
};
function report(extra: Partial<MistboardReadoutFacts> = {}) {
  return buildMistboardReadout({
    snapshotId: 'readout_email',
    trigger: 'weekly',
    now: new Date('2026-11-02T18:00:00Z'),
    runtime: {
      revision: 'test',
      activeGames: 0,
      databaseRequired: true,
      persistence: 'enabled',
      persistenceErrors: { count1m: 0, lastAt: null },
    },
    facts: { product, puzzles: null, mining: null, engines: null, ...extra },
  });
}
const comparison = {
  periodStart: '2026-10-19T00:00:00.000Z',
  periodEnd: '2026-10-26T00:00:00.000Z',
  product: {
    ...product,
    completedGames: 50,
    humanPlayers: 10,
    returningPlayers: 5,
    activeAccounts28d: 30,
    completedGamesByVariant: [{ variant: 'jieqi', count: 50 }],
  },
  broadcastBoards: 100,
  engineFailedTasks: 5,
  actionKeys: [],
};

test('weekly metrics use the exact prior weekly snapshot and label rolling windows', () => {
  const rendered = renderReadoutEmail(report({ comparison }));
  assert.match(rendered.text, /Returning players: 6 · \+1 \(\+20%\) vs 5/);
  assert.match(rendered.text, /40 vs 30.*overlapping rolling windows/);
  assert.match(rendered.text, /2026-10-26 to 2026-11-01/);
  assert.doesNotMatch(rendered.text, /Mining:|356 published|Production revision:/);
});

test('the week before returning players is counted live, so it shows without a stored prior weekly', () => {
  const { text } = renderReadoutEmail(
    report({ product: { ...product, previousReturningPlayers: 3 }, comparison: undefined }),
  );
  assert.match(text, /Returning players: 6 · \+3 \(\+100%\) vs 3/);
  // The live count wins over a stored snapshot's figure when both exist.
  const both = renderReadoutEmail(
    report({ product: { ...product, previousReturningPlayers: 3 }, comparison }),
  );
  assert.match(both.text, /Returning players: 6 · \+3 \(\+100%\) vs 3/);
});

test('missing, stale, or redefined baselines show unavailable rather than zero', () => {
  for (const value of [
    undefined,
    { ...comparison, periodEnd: '2026-10-25T00:00:00.000Z' },
    { ...comparison, product: { ...comparison.product, completedGames: 49 } },
  ]) {
    const { text } = renderReadoutEmail(report({ comparison: value }));
    assert.match(text, /Returning players: 6 · Comparison unavailable/);
    assert.match(text, /Completed human games: 100 · \+50 \(\+100%\) vs 50/);
  }
});

test('a one-game drift from the stored weekly keeps the live variant and 28-day comparisons', () => {
  // The recount found 50 games last week; the snapshot stored that week says 49.
  const drifted = {
    ...comparison,
    product: {
      ...comparison.product,
      completedGames: 49,
      completedGamesByVariant: [{ variant: 'jieqi', count: 29 }],
    },
  };
  const live = {
    ...product,
    completedGamesByVariant: [
      { variant: 'jieqi', count: 70 },
      { variant: 'xiangqi', count: 25 },
      { variant: 'banqi', count: 5 },
    ],
    previousCompletedGamesByVariant: [
      { variant: 'jieqi', count: 30 },
      { variant: 'xiangqi', count: 20 },
    ],
    previousReturningPlayers: 5,
    activeAccounts28dAtPreviousPeriodEnd: 31,
  };
  const rendered = renderReadoutEmail(report({ product: live, comparison: drifted }));
  assert.match(rendered.text, /^Jieqi: 70 \/ 30 \/ \+40 \(\+133%\)$/m);
  assert.match(rendered.text, /^Xiangqi: 25 \/ 20 \/ \+5 \(\+25%\)$/m);
  assert.match(rendered.text, /^Banqi: 5 \/ 0 \/ \+5 \(new\)$/m);
  assert.match(rendered.text, /Jieqi accounts for 80% of the additional games\./);
  assert.match(rendered.text, /28-day active players: 40 vs 31 at last week's check/);
  assert.doesNotMatch(rendered.html, /Comparison unavailable/);

  // The live counts need no stored weekly at all.
  const alone = renderReadoutEmail(report({ product: live, comparison: undefined }));
  assert.match(alone.text, /^Jieqi: 70 \/ 30 \//m);

  // A snapshot from before the live field still compares against a stored
  // weekly that agrees with it, and says so when they disagree.
  const old = renderReadoutEmail(report({ comparison }));
  assert.match(old.text, /^Jieqi: 100 \/ 50 \/ \+50 \(\+100%\)$/m);
  const oldDrifted = renderReadoutEmail(report({ comparison: drifted }));
  assert.match(oldDrifted.text, /^Jieqi: 100 \/ unavailable \/ Comparison unavailable$/m);
  assert.doesNotMatch(oldDrifted.text, /accounts for|28-day active|undefined|NaN/);
});

test('zero baselines and absent data do not manufacture percentages or a healthy result', () => {
  assert.equal(readoutDelta(3, 0), '+3 (new)');
  assert.equal(readoutDelta(0, 0), '0 (flat)');
  const { html, text } = renderReadoutEmail(
    report({ product: null, collectorErrors: [{ section: 'product', code: 'collector_failed' }] }),
  );
  assert.match(html, /Some data is unavailable/);
  assert.match(text, /Missing data is not a healthy result/);
  assert.doesNotMatch(text, /No action needed/);
  assert.doesNotMatch(html, /Infinity|NaN/);
});

test('action content is escaped in HTML and daily mail stays concise', () => {
  const value = report();
  value.actions = [
    {
      code: 'test',
      severity: 'action',
      dedupeKey: 'test',
      ownerIssue: null,
      text: '<img src=x onerror=alert(1)>',
    },
  ];
  value.trigger = 'daily';
  const { html, text } = renderReadoutEmail(value);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(text, /Completed human games|Variant games/);
});

test('identical action keys are ongoing, while new keys are labelled new', () => {
  const value = report({ comparison: { ...comparison, actionKeys: ['old'] } });
  value.actions = [
    { code: 'one', severity: 'action', dedupeKey: 'old', ownerIssue: null, text: 'One' },
    { code: 'two', severity: 'action', dedupeKey: 'new', ownerIssue: null, text: 'Two' },
  ];
  const { text } = renderReadoutEmail(value);
  assert.match(text, /Ongoing review: One/);
  assert.match(text, /New: Two/);
});

test('urgent problems precede the three-item cap and cleared conditions are explicit', () => {
  const value = report();
  value.actions = [0, 1, 2].map((index) => ({
    code: `watch-${index}`,
    severity: 'watch' as const,
    dedupeKey: `watch-${index}`,
    ownerIssue: null,
    text: `Watch ${index}`,
  }));
  value.actions.push({
    code: 'engines-missing',
    severity: 'blocked',
    dedupeKey: 'missing',
    ownerIssue: null,
    text: 'Restore engine serving',
  });
  const result = renderReadoutEmail(value);
  assert.match(result.html, /URGENT/);
  assert.ok(result.text.indexOf('Restore engine serving') < result.text.indexOf('Watch 0'));
  assert.match(result.text, /1 more action in the full report/);
  value.actions = [
    {
      code: 'puzzle-outliers-resolved',
      severity: 'watch',
      dedupeKey: 'cleared',
      ownerIssue: null,
      text: 'The flag has cleared',
    },
  ];
  const cleared = renderReadoutEmail(value);
  assert.match(cleared.text, /Resolved: The flag has cleared/);
  assert.match(cleared.text, /No follow-up is needed/);
});

test('page summary and email share the same decisions and daily periods are explicit', () => {
  const value = report({ comparison });
  const summary = buildReadoutSummary(value);
  const email = renderReadoutEmail(value);
  assert.ok(email.text.includes(summary.summary));
  assert.equal(summary.metrics[2].previous, 5);
  value.trigger = 'daily';
  assert.match(buildReadoutSummary(value).period, /rolling 7 complete UTC days/);
  assert.doesNotMatch(buildReadoutSummary(value).title, /this week/);
});

test('weekly email renders every shared content caveat in HTML and text', () => {
  const value = report();
  const summary = buildReadoutSummary(value);
  const email = renderReadoutEmail(value);
  assert.deepEqual(summary.contentCaveats, [...CONTENT_CAVEATS]);
  for (const line of [...summary.content, ...summary.contentCaveats]) {
    assert.ok(email.text.includes(line), `Text includes: ${line}`);
    assert.ok(email.html.includes(escapeHtml(line)), `HTML includes: ${line}`);
  }
});

test('weekly email reads content only once through the shared summary', () => {
  const value = report();
  let reads = 0;
  Object.defineProperty(value, 'content', {
    get() {
      reads++;
      return undefined;
    },
  });
  renderReadoutEmail(value);
  assert.equal(reads, 1);
});

test('schema-v1 history without player fields stays readable rather than inventing counts', () => {
  const value = report();
  value.schemaVersion = 1;
  delete (value.product as Partial<NonNullable<typeof value.product>>).humanPlayers;
  delete (value.product as Partial<NonNullable<typeof value.product>>).previousHumanPlayers;
  delete (value.product as Partial<NonNullable<typeof value.product>>).returningPlayers;
  const summary = buildReadoutSummary(value);
  assert.equal(
    summary.metrics.some((metric) => metric.label === 'Players'),
    false,
  );
  assert.doesNotMatch(renderReadoutEmail(value).text, /NaN|undefined/);
});

test('email evidence and history links point into the consolidated Ops area', () => {
  const value = report();
  const rendered = renderReadoutEmail(value);
  assert.match(rendered.html, /\/ops/);
  assert.doesNotMatch(rendered.html, /\/readouts|\/metrics/);
});

test('readout includes guest conversion counts and labels open windows without browser identities', () => {
  const value = report();
  value.product!.guestSignInConversion = [
    { weekStart: '2026-10-12', guests: 4, signedInWithin7d: 1, complete: true },
    { weekStart: '2026-10-19', guests: 2, signedInWithin7d: 0, complete: false },
  ];
  const { text, html } = renderReadoutEmail(value);
  for (const body of [text, html]) {
    assert.match(body, /2026-10-12: 1\/4/);
    assert.match(body, /2026-10-19: 0\/2 \(window still open\)/);
    assert.match(body, /earlier sign-ins cannot be backfilled/);
  }
});

test('the weekly email shows opponent, PvP time control and PvP concentration, and an old snapshot shows none', () => {
  const value = report();
  value.product = {
    ...value.product!,
    play: {
      pvpGames: 277,
      previousPvpGames: 48,
      pveGames: 410,
      previousPveGames: 450,
      pvpByTimeClass: [
        { timeClass: 'blitz', count: 200, previous: 30 },
        { timeClass: 'classical', count: 12, previous: 0 },
      ],
      pvpPlayers: 40,
      previousPvpPlayers: 22,
      pvpTop5Games: 233,
    },
  };
  const rendered = renderReadoutEmail(value);
  assert.match(rendered.text, /Opponent and time control: current \/ previous week \/ change/);
  assert.match(rendered.text, /Games vs people: 277 \/ 48 \//);
  assert.match(rendered.text, /Vs people, classical: 12 \/ 0 \//);
  assert.match(
    rendered.text,
    /PvP concentration: the top 5 players sit in 233 of 277 PvP games \(84%\), among 40 PvP players\./,
  );
  assert.match(rendered.html, /Opponent and time control/);
  assert.match(rendered.html, /Vs people, blitz/);
  assert.doesNotMatch(rendered.text, /NaN|undefined/);

  const old = renderReadoutEmail(report());
  assert.doesNotMatch(old.text, /Opponent and time control|PvP concentration/);
  assert.doesNotMatch(old.html, /Opponent and time control/);
});

test('the weekly email and the page summary carry the reach lines, and an old snapshot carries none', () => {
  const value = report();
  value.product = {
    ...value.product!,
    reach: {
      gamesWithoutTopFive: 1_957,
      previousGamesWithoutTopFive: 1_746,
      newPlayers: 343,
      previousNewPlayers: 296,
      newPlayersReturned: 24,
      earlierNewPlayers: 360,
      earlierNewPlayersReturned: 21,
      playerGames: {
        withNewPlayer: 1_550,
        returningOnly: 1_027,
        previousWithNewPlayer: 1_002,
        previousReturningOnly: 931,
      },
      firstBot: {
        current: { players: 65, notTimedOut: 50, won: 27 },
        previous: { players: 310, notTimedOut: 258, won: 237 },
      },
    },
  };
  const lines = [
    'Games without the five busiest players: 1,957 (was 1,746)',
    'New players: 343 (was 296)',
    'Games with a new player: 1,550 (was 1,002); returning players only: 1,027 (was 931)',
    'New players who came back the next week: 24 of 296 (8%); the week before 21 of 360 (6%)',
    'First game against Fairy-Stockfish level 2: 65 new players (was 310); won 27 of 50 (54%), timeouts left out; the week before 237 of 258 (92%); target 50 to 70%',
  ];
  assert.deepEqual(buildReadoutSummary(value).reach, lines);
  const rendered = renderReadoutEmail(value);
  for (const line of lines) {
    assert.ok(rendered.text.includes(line), line);
    assert.ok(rendered.html.includes(escapeHtml(line)), line);
  }
  // The summary line carries the same count beside the total.
  assert.match(
    rendered.text,
    /Completed games [^\n]*; 1,957 without the five busiest players, \+211 \(\+12%\)/,
  );
  // The main numbers come before the actions.
  assert.ok(rendered.text.indexOf(lines[0]!) < rendered.text.indexOf('What needs attention'));
  for (const body of [rendered.text, rendered.html]) {
    assert.match(body, /is the cohort figure/);
    assert.match(
      body,
      /The \/stats page counts Pacific-time weeks and only public variants, so its weekly number differs from this one\./,
    );
    assert.doesNotMatch(body, /not a cohort-retention rate/);
  }

  // A snapshot stored between 2026-12-14 and 2026-12-29 has reach without the
  // games split or the first bot: the three older lines, nothing invented.
  const between = JSON.parse(JSON.stringify(value)) as typeof value;
  delete between.product!.reach!.playerGames;
  delete between.product!.reach!.firstBot;
  assert.deepEqual(buildReadoutSummary(between).reach, [lines[0], lines[1], lines[3]]);
  assert.doesNotMatch(renderReadoutEmail(between).text, /Fairy-Stockfish|undefined|NaN/);

  // A snapshot stored before the reach figures: no lines, no cohort sentence.
  const old = report();
  delete old.product!.reach;
  const stored = JSON.parse(JSON.stringify(old)) as typeof old;
  assert.deepEqual(buildReadoutSummary(stored).reach, []);
  const oldRendered = renderReadoutEmail(stored);
  for (const body of [oldRendered.text, oldRendered.html]) {
    assert.doesNotMatch(body, /five busiest|New players|cohort figure|undefined|NaN/);
    assert.match(body, /\/stats page counts Pacific-time weeks/);
  }
});
