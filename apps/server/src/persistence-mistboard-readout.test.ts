import { renderMistboardReadoutMarkdown } from './mistboard-readout.js';
import { getPool } from './persistence-db.js';
import {
  collectBotTiming,
  collectDeploys,
  collectMistboardReadoutFacts,
  collectPlay,
  collectReach,
  collectWeeklyTrend,
  generateMistboardReadout,
  latestMistboardReadout,
  resolveAutoReadoutTrigger,
} from './persistence-mistboard-readout.js';
import { collectReadoutMilestones } from './persistence-readout-milestones.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';

type ParticipantFixture = {
  color: 'white' | 'black' | 'red';
  subjectType: 'guest' | 'user' | 'engine-version' | 'bot';
  subjectId: string;
  engineId?: string;
};

async function insertGame(input: {
  roomId: string;
  variant: string;
  mode: 'pvp' | 'pve' | 'eve';
  endedAt: string;
  status?: 'completed' | 'aborted';
  result?: string;
  termination?: string;
  rated?: boolean;
  // Clock as stored: null for an untimed game. Default 10+5.
  clock?: { initialMs: number; incrementMs: number } | null;
  participants: ParticipantFixture[];
}): Promise<void> {
  const status = input.status ?? 'completed';
  const clock =
    input.clock === undefined ? { initialMs: 600_000, incrementMs: 5_000 } : input.clock;
  await getPool().query(
    `INSERT INTO games
       (room_id, variant, mode, status, result, termination, ply_count, started_at, ended_at, rated,
        initial_ms, increment_ms)
     VALUES ($1, $2, $3, $4, $5, $6, 20, $7::timestamptz - interval '10 minutes', $7, $8, $9, $10)`,
    [
      input.roomId,
      input.variant,
      input.mode,
      status,
      // games_status_shape_check: a completed row carries a result, an aborted
      // row carries a termination and no result.
      status === 'completed' ? (input.result ?? 'white-wins') : null,
      status === 'completed' ? (input.termination ?? 'checkmate') : 'engine-failure',
      input.endedAt,
      input.rated ?? false,
      clock?.initialMs ?? null,
      clock?.incrementMs ?? null,
    ],
  );
  for (const participant of input.participants) {
    await getPool().query(
      `INSERT INTO game_participants
         (game_id, color, subject_type, subject_id, display_name, engine_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        input.roomId,
        participant.color,
        participant.subjectType,
        participant.subjectId,
        participant.subjectId,
        participant.engineId ?? null,
      ],
    );
  }
}

definePersistenceTests('Mistboard readout', () => {
  test('play splits counted games by opponent, PvP by time class, and PvP concentration on the top 5', async () => {
    await getPool().query(`INSERT INTO users (id, email, handle, display_name, created_at, stats_excluded_at)
      VALUES ('u1', 'u1@example.com', 'u1', 'U1', '2026-06-01', NULL),
             ('ux', 'ux@example.com', 'ux', 'UX', '2026-06-01', now())`);
    const seat = (color: 'white' | 'black', subjectId: string): ParticipantFixture => ({
      color,
      subjectType: subjectId.startsWith('u') ? 'user' : 'guest',
      subjectId,
    });
    const blitz = { initialMs: 180_000, incrementMs: 2_000 };
    const day = 86_400_000;
    const games: Array<[string, 'pvp' | 'pve', string, string, string, typeof blitz | null]> = [
      ['c-blitz-1', 'pvp', '2026-12-08', 'g1', 'g2', blitz],
      ['c-blitz-2', 'pvp', '2026-12-08', 'g1', 'g3', blitz],
      ['c-blitz-3', 'pvp', '2026-12-09', 'g1', 'g2', blitz],
      ['c-bullet', 'pvp', '2026-12-09', 'g8', 'g9', { initialMs: 60_000, incrementMs: 0 }],
      ['c-rapid', 'pvp', '2026-12-10', 'g4', 'g5', { initialMs: 600_000, incrementMs: 5_000 }],
      [
        'c-classical',
        'pvp',
        '2026-12-10',
        'g6',
        'u1',
        { initialMs: 1_800_000, incrementMs: 20_000 },
      ],
      ['c-corr', 'pvp', '2026-12-11', 'u1', 'g7', { initialMs: 3 * day, incrementMs: 0 }],
      ['c-untimed', 'pvp', '2026-12-11', 'g2', 'g3', null],
      // The operator against a person counts as that person's game, but the
      // excluded seat is never a player (excludedFromStats).
      ['c-excluded', 'pvp', '2026-12-11', 'g1', 'ux', blitz],
      // The operator against himself is left out.
      ['c-self', 'pvp', '2026-12-11', 'ux', 'ux', blitz],
      ['p-blitz', 'pvp', '2026-12-01', 'g1', 'g2', blitz],
      ['p-rapid', 'pvp', '2026-12-02', 'g4', 'u1', { initialMs: 600_000, incrementMs: 5_000 }],
      ['p-pve', 'pve', '2026-12-02', 'g1', 'bot', blitz],
      ['old', 'pvp', '2026-11-20', 'g1', 'g2', blitz],
    ];
    for (const [roomId, mode, endedAt, white, black, clock] of games) {
      await insertGame({
        roomId,
        mode,
        variant: 'xiangqi',
        endedAt: `${endedAt}T12:00:00Z`,
        clock,
        participants: [
          seat('white', white),
          black === 'bot'
            ? { color: 'black', subjectType: 'bot', subjectId: 'bot' }
            : seat('black', black),
        ],
      });
    }
    for (const roomId of ['c-pve-1', 'c-pve-2']) {
      await insertGame({
        roomId,
        mode: 'pve',
        variant: 'xiangqi',
        endedAt: '2026-12-12T12:00:00Z',
        participants: [
          seat('white', 'g1'),
          { color: 'black', subjectType: 'bot', subjectId: 'bot' },
        ],
      });
    }
    const play = await collectPlay(getPool(), {
      periodStart: new Date('2026-12-07T00:00:00Z'),
      periodEnd: new Date('2026-12-14T00:00:00Z'),
      previousPeriodStart: new Date('2026-11-30T00:00:00Z'),
    });
    assert.deepEqual(play, {
      pvpGames: 9,
      previousPvpGames: 2,
      pveGames: 2,
      previousPveGames: 1,
      pvpByTimeClass: [
        { timeClass: 'bullet', count: 1, previous: 0 },
        { timeClass: 'blitz', count: 4, previous: 1 },
        { timeClass: 'rapid', count: 1, previous: 1 },
        { timeClass: 'classical', count: 1, previous: 0 },
        { timeClass: 'correspondence', count: 1, previous: 0 },
        { timeClass: 'untimed', count: 1, previous: 0 },
      ],
      // g1..g9 and u1; ux is excluded.
      pvpPlayers: 10,
      previousPvpPlayers: 4,
      // Top 5 by games: g1 4, g2 3, g3 2, u1 2, then g4 first of the one-game
      // players. Only c-bullet (g8 vs g9) has none of them.
      pvpTop5Games: 8,
    });
  });

  test('reach drops the top five seats per week, counts first games ever, and returns a week-1 cohort', async () => {
    const guest = (color: 'white' | 'black', subjectId: string): ParticipantFixture => ({
      color,
      subjectType: 'guest',
      subjectId,
    });
    const bot: ParticipantFixture = { color: 'black', subjectType: 'bot', subjectId: 'bot' };
    // [roomId, day, white, black or 'bot']
    const games: Array<[string, string, string, string]> = [
      // Old history: h1, t3, t4, t5 and r1 played before the three weeks.
      ['old-h1', '2026-11-01', 'h1', 'bot'],
      ['old-t3', '2026-11-01', 't3', 'bot'],
      ['old-t4', '2026-11-01', 't4', 'bot'],
      ['old-t5', '2026-11-01', 't5', 'bot'],
      ['old-r1', '2026-11-10', 'r1', 'bot'],
      // Earlier week (11-23 to 11-30): e1 and e2 are new; e1 comes back.
      ['e-e1', '2026-11-25', 'e1', 'bot'],
      ['e-e2', '2026-11-26', 'e2', 'bot'],
      // Previous week (11-30 to 12-07): t2 and p1 are new; t2 comes back.
      ['p-h1-1', '2026-12-01', 'h1', 'bot'],
      ['p-h1-2', '2026-12-01', 'h1', 'bot'],
      ['p-h1-3', '2026-12-02', 'h1', 'bot'],
      ['p-e1', '2026-12-02', 'e1', 'bot'],
      ['p-p1', '2026-12-03', 'p1', 'bot'],
      ['p-t2', '2026-12-03', 't2', 'bot'],
      ['p-t3', '2026-12-04', 't3', 'bot'],
      ['p-t4', '2026-12-04', 't4', 'bot'],
      ['p-t5', '2026-12-05', 't5', 'bot'],
      // This week (12-07 to 12-14): h1 is the heavy seat.
      ...[1, 2, 3, 4, 5, 6].map((n): [string, string, string, string] => [
        `c-h1-${n}`,
        '2026-12-08',
        'h1',
        'bot',
      ]),
      ['c-h1-n3', '2026-12-09', 'h1', 'n3'],
      ...['t2', 't3', 't4', 't5'].flatMap(
        (id): Array<[string, string, string, string]> => [
          [`c-${id}-1`, '2026-12-09', id, 'bot'],
          [`c-${id}-2`, '2026-12-10', id, 'bot'],
        ],
      ),
      ['c-n1-n2', '2026-12-11', 'n1', 'n2'],
      ['c-r1', '2026-12-12', 'r1', 'bot'],
      // After the period: never counted.
      ['late-n4', '2026-12-14', 'n4', 'bot'],
    ];
    for (const [roomId, day, white, black] of games) {
      await insertGame({
        roomId,
        mode: black === 'bot' ? 'pve' : 'pvp',
        variant: 'xiangqi',
        endedAt: `${day}T12:00:00Z`,
        participants: [guest('white', white), black === 'bot' ? bot : guest('black', black)],
      });
    }
    // Bot against bot is never a counted game.
    await insertGame({
      roomId: 'c-eve',
      mode: 'eve',
      variant: 'xiangqi',
      endedAt: '2026-12-10T12:00:00Z',
      participants: [{ ...bot, color: 'white' }, bot],
    });
    const reach = await collectReach(getPool(), {
      periodStart: new Date('2026-12-07T00:00:00Z'),
      periodEnd: new Date('2026-12-14T00:00:00Z'),
      previousPeriodStart: new Date('2026-11-30T00:00:00Z'),
    });
    assert.deepEqual(reach, {
      // Top five this week: h1 7, then t2..t5 2 each. h1's PvP game against n3
      // drops out with its bot games; n1 vs n2 and r1's game remain.
      gamesWithoutTopFive: 2,
      // Top five last week: h1 3, then the one-game seats by id (e1, p1, t2,
      // t3). t4's and t5's games remain.
      previousGamesWithoutTopFive: 2,
      // n1, n2, n3. r1 and h1 played this week but are not new.
      newPlayers: 3,
      // p1 and t2; e1's first game was the week before.
      previousNewPlayers: 2,
      // t2 came back this week; p1 did not.
      newPlayersReturned: 1,
      earlierNewPlayers: 2,
      earlierNewPlayersReturned: 1,
      // This week: h1 vs n3 and n1 vs n2, once each; the other 15 games have
      // returning players only (t2 was new last week, so its games are here).
      // Last week: p1's and t2's games are new; the other 7 are not.
      playerGames: {
        withNewPlayer: 2,
        returningOnly: 15,
        previousWithNewPlayer: 2,
        previousReturningOnly: 7,
      },
      // No seat here carries an engine id.
      firstBot: {
        current: { players: 0, notTimedOut: 0, won: 0 },
        previous: { players: 0, notTimedOut: 0, won: 0 },
      },
    });

    // Through the collected product, so the stored report carries it.
    const facts = await collectMistboardReadoutFacts(getPool(), new Date('2026-12-14T00:00:00Z'));
    assert.deepEqual(facts.product?.reach, reach);
  });

  test('first bot counts only new players whose first counted game was xiangqi level 2, timeouts apart', async () => {
    await getPool().query(`INSERT INTO users (id, email, handle, display_name, created_at, stats_excluded_at)
      VALUES ('ux', 'ux@example.com', 'ux', 'UX', '2026-06-01', now())`);
    const level2 = 'fairy-stockfish-xiangqi-level-2';
    const level3 = 'fairy-stockfish-xiangqi-level-3';
    type Case = {
      id: string;
      day: string;
      who: string;
      engineId?: string;
      variant?: string;
      result?: string;
      termination?: string;
      color?: 'red' | 'black';
    };
    const cases: Case[] = [
      // This week, first games against level 2: two wins (one as black), a
      // loss, a draw, and a win and a loss on time.
      { id: 'win', day: '2026-12-08', who: 'a1' },
      { id: 'win-black', day: '2026-12-08', who: 'a2', color: 'black', result: 'black-wins' },
      { id: 'loss', day: '2026-12-08', who: 'a3', result: 'black-wins' },
      { id: 'draw', day: '2026-12-08', who: 'a4', result: 'draw', termination: 'stalemate' },
      { id: 'flagged', day: '2026-12-08', who: 'a5', result: 'black-wins', termination: 'timeout' },
      { id: 'bot-flagged', day: '2026-12-08', who: 'a6', termination: 'timeout' },
      // A win because the bot failed to move says nothing about the level.
      { id: 'bot-failed', day: '2026-12-08', who: 'a7', termination: 'engine-failure' },
      // A second game never replaces the first.
      { id: 'loss-again', day: '2026-12-09', who: 'a1', result: 'black-wins' },
      // First game against another level, then level 2.
      { id: 'other-level', day: '2026-12-08', who: 'b1', engineId: level3 },
      { id: 'other-level-2', day: '2026-12-09', who: 'b1' },
      // The same Fairy-Stockfish level in another variant is another engine.
      {
        id: 'other-variant',
        day: '2026-12-08',
        who: 'b2',
        variant: 'duck-xiangqi',
        engineId: 'fairy-stockfish-duck-xiangqi-level-2',
      },
      // Last week: one win, one loss. The winner's games this week are not
      // first games, though they are against level 2.
      { id: 'prev-win', day: '2026-12-01', who: 'c1' },
      { id: 'prev-loss', day: '2026-12-02', who: 'c2', result: 'black-wins' },
      { id: 'prev-back', day: '2026-12-10', who: 'c1' },
      // Older history, back this week against level 2: not new.
      { id: 'old', day: '2026-10-01', who: 'd1', engineId: level3 },
      { id: 'old-back', day: '2026-12-10', who: 'd1' },
      // The operator's account is no player.
      { id: 'operator', day: '2026-12-08', who: 'ux' },
    ];
    for (const entry of cases) {
      const color = entry.color ?? 'red';
      const engineId = entry.engineId ?? level2;
      await insertGame({
        roomId: entry.id,
        mode: 'pve',
        variant: entry.variant ?? 'xiangqi',
        endedAt: `${entry.day}T12:00:00Z`,
        result: entry.result ?? 'red-wins',
        termination: entry.termination,
        participants: [
          { color, subjectType: entry.who === 'ux' ? 'user' : 'guest', subjectId: entry.who },
          {
            color: color === 'red' ? 'black' : 'red',
            subjectType: 'bot',
            subjectId: `fairy-stockfish-level-${engineId.at(-1)}`,
            engineId,
          },
        ],
      });
    }
    const reach = await collectReach(getPool(), {
      periodStart: new Date('2026-12-07T00:00:00Z'),
      periodEnd: new Date('2026-12-14T00:00:00Z'),
      previousPeriodStart: new Date('2026-11-30T00:00:00Z'),
    });
    assert.deepEqual(reach.firstBot, {
      current: { players: 7, notTimedOut: 4, won: 2 },
      previous: { players: 2, notTimedOut: 2, won: 1 },
    });
    assert.deepEqual(reach.playerGames, {
      withNewPlayer: 11,
      returningOnly: 2,
      previousWithNewPlayer: 2,
      previousReturningOnly: 0,
    });
  });

  test('milestone counts reuse counted seats and games, and rated games exclude every bot seat', async () => {
    await getPool().query(`INSERT INTO users (id, email, handle, display_name, created_at, stats_excluded_at)
      VALUES ('one', 'one@example.com', 'one', 'One', '2026-06-01', NULL),
             ('two', 'two@example.com', 'two', 'Two', '2026-11-01', NULL),
             ('internal', 'internal@example.com', 'internal', 'Internal', '2026-11-01', now())`);
    const human = { color: 'white' as const, subjectType: 'user' as const, subjectId: 'one' };
    const other = { color: 'black' as const, subjectType: 'user' as const, subjectId: 'two' };
    const guest = { color: 'black' as const, subjectType: 'guest' as const, subjectId: 'browser' };
    const bot = { color: 'black' as const, subjectType: 'bot' as const, subjectId: 'bot' };
    for (const [roomId, mode, seat, endedAt] of [
      ['rated-pvp', 'pvp', other, '2026-09-01'],
      ['rated-pve', 'pve', bot, '2026-11-01'],
      ['bot-disguised-as-pvp', 'pvp', bot, '2026-11-01'],
      ['engine-disguised-as-pvp', 'pvp', { ...bot, subjectType: 'engine-version' }, '2026-11-01'],
      ['guest-pvp', 'pvp', guest, '2026-11-01'],
      ['bot-ladder', 'eve', bot, '2026-11-01'],
    ] as const) {
      await insertGame({
        roomId,
        mode,
        variant: 'xiangqi',
        rated: roomId !== 'guest-pvp',
        endedAt,
        participants: [human, seat],
      });
    }
    const now = new Date('2026-11-14T17:23:00Z');
    const counts = await collectReadoutMilestones(getPool(), now);
    assert.deepEqual(counts.completedGames, { total: 5, last30Days: 4 });
    assert.deepEqual(counts.players, { total: 3, last30Days: 1 });
    assert.deepEqual(counts.accounts, { total: 2, last30Days: 1 });
    assert.deepEqual(counts.pvpGames, { total: 2, last30Days: 1 });
    assert.deepEqual(counts.ratedGames, { total: 1, last30Days: 0 });
  });

  test('milestone inventory and first solves exclude hidden/private rows and dedupe guests and accounts', async () => {
    const now = new Date('2026-11-14T17:23:00Z');
    const baseline = await collectReadoutMilestones(getPool(), now);
    await getPool().query(`INSERT INTO users (id, email, handle, display_name, created_at)
      VALUES ('solver', 'solver@example.com', 'solver', 'Solver', '2026-06-01')`);
    await getPool().query(`INSERT INTO puzzles (id, variant, title, seq, goal_type, solution_plies, data, source_kind, created_at, hidden_reason)
      VALUES ('milestone-offered', 'xiangqi', 'Offered', 100000, 'mate', 1, '{}', 'mined', '2026-11-01', NULL),
             ('milestone-hidden', 'xiangqi', 'Hidden', 100001, 'mate', 1, '{}', 'mined', '2026-11-01', 'withheld')`);
    await getPool().query(`INSERT INTO puzzle_attempts (user_id, puzzle_id, variant, solved, created_at)
      VALUES ('solver', 'milestone-offered', 'xiangqi', TRUE, '2026-09-01')`);
    await getPool().query(`INSERT INTO puzzle_quality_sessions
      (puzzle_id, session_id, variant, outcome, completed_at, user_id, device_id)
      VALUES ('milestone-offered', '00000000-0000-4000-8000-000000000001', 'xiangqi', 'solved', '2026-11-01', 'solver', 'same-browser'),
             ('milestone-offered', '00000000-0000-4000-8000-000000000002', 'xiangqi', 'solved', '2026-11-01', NULL, 'guest-browser'),
             ('milestone-offered', '00000000-0000-4000-8000-000000000003', 'xiangqi', 'solved', '2026-11-02', NULL, 'guest-browser'),
             ('milestone-offered', '00000000-0000-4000-8000-000000000004', 'xiangqi', 'solved', '2026-11-02', NULL, NULL)`);
    await getPool().query(`INSERT INTO studies (id, owner_id, name, visibility, created_at)
      VALUES ('milestone-public', 'solver', 'Public', 'public', '2026-11-01'),
             ('milestone-private', 'solver', 'Private', 'private', '2026-11-01'),
             ('milestone-unlisted', 'solver', 'Unlisted', 'unlisted', '2026-11-01')`);
    await getPool().query(`INSERT INTO xiangqi_broadcast_tours (slug, name, payload, listed, created_at)
      VALUES ('event', '2026测试象棋赛', '{}', TRUE, '2026-11-01'),
             ('duplicate', '2026测试象棋赛', '{}', TRUE, '2026-11-02'),
             ('stray', 'Stray tour', '{}', FALSE, '2026-11-02')`);
    const counts = await collectReadoutMilestones(getPool(), now);
    assert.deepEqual(counts.puzzlesSolved, { total: 2, last30Days: 1 });
    assert.equal(counts.puzzlesOffered?.total, baseline.puzzlesOffered!.total + 1);
    assert.equal(counts.puzzlesOffered?.last30Days, baseline.puzzlesOffered!.last30Days + 1);
    assert.deepEqual(counts.studies, { total: 1, last30Days: 1 });
    assert.deepEqual(counts.broadcasts, { total: 1, last30Days: 1 });
    const first = await generateMistboardReadout({
      trigger: 'manual',
      now,
      runtime: {
        revision: null,
        activeGames: 0,
        databaseRequired: true,
        persistence: 'enabled',
        persistenceErrors: { count1m: 0, lastAt: null },
      },
      db: getPool(),
    });
    assert.deepEqual((await latestMistboardReadout())?.milestones, first.report.milestones);
    assert.ok(!first.report.actions.some((a) => a.code.startsWith('site-milestone')));
  });
  const deliveryRuntime = {
    revision: null,
    activeGames: 0,
    databaseRequired: true,
    persistence: 'enabled' as const,
    persistenceErrors: { count1m: 0, lastAt: null },
  };
  const deliveryNow = new Date('2026-11-03T17:23:00Z');
  const deliveryReport = (now = deliveryNow) =>
    generateMistboardReadout({
      trigger: 'manual',
      now,
      runtime: deliveryRuntime,
      db: getPool(),
    });
  async function sends(count: number) {
    await getPool().query(
      `INSERT INTO login_email_requests (request_id, email, requested_at, provider_email_id)
      SELECT 'login-' || n, 'player@example.com', $1::timestamptz - interval '1 hour', 'provider-' || n
      FROM generate_series(1, $2::int) n ON CONFLICT DO NOTHING`,
      [deliveryNow, count],
    );
    await getPool().query(
      `INSERT INTO email_delivery_events
      (event_id, provider_email_id, event_type, recipients, occurred_at)
      SELECT 'sent-' || n, 'provider-' || n, 'email.sent', ARRAY['player@example.com'], $1::timestamptz - interval '1 hour'
      FROM generate_series(1, $2::int) n ON CONFLICT DO NOTHING`,
      [deliveryNow, count],
    );
  }
  async function deliveryEvent(
    id: string,
    provider: string,
    type: string,
    at = new Date(deliveryNow.getTime() - 1000),
  ) {
    await getPool().query(
      `INSERT INTO email_delivery_events
      (event_id, provider_email_id, event_type, recipients, occurred_at)
      VALUES ($1, $2, $3, ARRAY['player@example.com'], $4)`,
      [id, provider, type, at],
    );
  }

  test('login delivery aggregates enforce rate boundaries, dedupe snapshots, recover, and re-cross', async () => {
    const zero = await deliveryReport();
    assert.equal(zero.report.loginEmailDelivery?.last7d.sent, 0);
    assert.ok(!zero.report.collectorErrors.some((e) => e.section === 'loginEmailDelivery'));
    await sends(19);
    await deliveryEvent('bounce-1', 'provider-1', 'email.bounced');
    await deliveryEvent('suppressed-1', 'provider-2', 'email.suppressed');
    await deliveryEvent('bounce-retry', 'provider-1', 'email.bounced');
    await deliveryEvent('unrelated', 'non-login', 'email.complained');
    const belowFloor = await deliveryReport();
    assert.equal(belowFloor.report.loginEmailDelivery?.last7d.sent, 19);
    assert.equal(belowFloor.report.loginEmailDelivery?.last7d.bounced, 1);
    assert.ok(!belowFloor.report.actions.some((a) => a.code === 'login-email-delivery-rate'));
    await sends(20);
    const crossed = await deliveryReport();
    assert.ok(crossed.report.actions.some((a) => a.code === 'login-email-delivery-rate'));
    const unchanged = await deliveryReport();
    assert.equal(unchanged.report.alertKey, crossed.report.alertKey);
    assert.equal(unchanged.previousAlertKey, crossed.report.alertKey);
    await sends(40);
    const exactly = await deliveryReport();
    assert.ok(!exactly.report.actions.some((a) => a.code === 'login-email-delivery-rate'));
    await deliveryEvent('bounce-2', 'provider-3', 'email.bounced');
    const recrossed = await deliveryReport();
    assert.ok(recrossed.report.actions.some((a) => a.code === 'login-email-delivery-rate'));
    assert.notEqual(recrossed.report.alertKey, exactly.report.alertKey);
    assert.doesNotMatch(
      JSON.stringify(recrossed.report.loginEmailDelivery),
      /player@example|provider-/,
    );
    const input = {
      trigger: 'daily' as const,
      now: deliveryNow,
      runtime: deliveryRuntime,
      db: getPool(),
    };
    const first = await generateMistboardReadout(input);
    const reused = await generateMistboardReadout(input);
    assert.equal(reused.reused, true);
    assert.deepEqual(reused.report.loginEmailDelivery, first.report.loginEmailDelivery);
  });

  test('login complaints alert on new messages even when the rolling count stays flat', async () => {
    await sends(20);
    await deliveryEvent(
      'old-complaint',
      'provider-1',
      'email.complained',
      new Date(deliveryNow.getTime() - 7 * 86400000 + 1000),
    );
    const first = await deliveryReport();
    assert.equal(first.report.loginEmailDelivery?.last7d.complained, 1);
    assert.equal(
      first.report.actions.find((a) => a.code === 'login-email-complaint-new')?.dedupeKey,
      'login-email-complaint-new:1',
    );
    const unchanged = await deliveryReport();
    assert.ok(!unchanged.report.actions.some((a) => a.code === 'login-email-complaint-new'));
    await deliveryEvent('old-retry', 'provider-1', 'email.complained');
    const retry = await deliveryReport();
    assert.equal(retry.report.loginEmailDelivery?.complaintsReceived, 1);
    assert.ok(!retry.report.actions.some((a) => a.code === 'login-email-complaint-new'));
    // Age the first complaint and its duplicate out before a different message
    // arrives. Occurrence counts stay at one; cumulative arrivals rise to two.
    const later = new Date(deliveryNow.getTime() + 8 * 86400000);
    await deliveryEvent(
      'new-complaint',
      'provider-2',
      'email.complained',
      new Date(later.getTime() - 1000),
    );
    const next = await deliveryReport(later);
    assert.equal(next.report.loginEmailDelivery?.last7d.complained, 1);
    assert.equal(next.report.loginEmailDelivery?.complaintsReceived, 2);
    assert.ok(next.report.actions.some((a) => a.code === 'login-email-complaint-new'));
    assert.notEqual(next.report.alertKey, first.report.alertKey);
    // A late webhook for a third message predating both rolling windows still
    // counts as a new complaint at collection time.
    await deliveryEvent(
      'late-complaint',
      'provider-3',
      'email.complained',
      new Date('2026-09-01T00:00:00Z'),
    );
    const late = await deliveryReport(later);
    assert.equal(late.report.loginEmailDelivery?.last30d.complained, 2);
    assert.equal(late.report.loginEmailDelivery?.complaintsReceived, 3);
    assert.ok(late.report.actions.some((a) => a.code === 'login-email-complaint-new'));
  });

  test('login collector failure is null and unknown; recovery retains complaint observations', async (t) => {
    await sends(20);
    await deliveryEvent('complaint', 'provider-1', 'email.complained');
    const initial = await deliveryReport();
    const pool = getPool();
    const mock = t.mock.method(
      pool,
      'query',
      new Proxy(pool.query, {
        apply(target, self, args) {
          if (typeof args[0] === 'string' && args[0].includes('FROM email_delivery_events')) {
            throw new Error('collector test failure');
          }
          return Reflect.apply(target, self, args);
        },
      }),
    );
    try {
      const facts = await collectMistboardReadoutFacts(pool, deliveryNow);
      assert.equal(facts.loginEmailDelivery, null);
      assert.ok(facts.collectorErrors?.some((e) => e.section === 'loginEmailDelivery'));
      const failed = await deliveryReport();
      assert.equal(failed.report.verdict, 'unknown');
      assert.equal(failed.report.loginEmailComplaintsSeen, 1);
    } finally {
      mock.mock.restore();
    }
    const recovered = await deliveryReport();
    assert.equal(recovered.report.loginEmailDelivery?.complaintsReceived, 1);
    assert.ok(!recovered.report.actions.some((a) => a.code === 'login-email-complaint-new'));
    assert.equal(
      initial.report.loginEmailComplaintsSeen,
      recovered.report.loginEmailComplaintsSeen,
    );
  });

  test('stored older snapshots without login delivery facts remain usable', async () => {
    const first = await deliveryReport();
    await getPool().query(
      `UPDATE ops_readout_snapshots SET schema_version = 1,
      payload = (payload - 'loginEmailDelivery' - 'loginEmailComplaintsSeen') || '{"schemaVersion":1}'::jsonb
      WHERE id = $1`,
      [first.report.snapshotId],
    );
    const old = await latestMistboardReadout();
    assert.equal(old?.schemaVersion, 1);
    assert.equal(old?.loginEmailDelivery, undefined);
    await sends(20);
    await deliveryEvent('new-complaint', 'provider-1', 'email.complained');
    const next = await deliveryReport();
    assert.ok(next.report.actions.some((a) => a.code === 'login-email-complaint-new'));
  });

  // #1065: per-variant bot timing. Window for 2026-11-12: 11-05 to 11-12.
  const botNow = new Date('2026-11-12T17:23:00Z');
  const botReport = () =>
    generateMistboardReadout({
      trigger: 'manual',
      now: botNow,
      runtime: deliveryRuntime,
      db: getPool(),
    });
  const human = { color: 'red' as const, subjectType: 'guest' as const, subjectId: 'guest-1' };
  const bot = { color: 'black' as const, subjectType: 'bot' as const, subjectId: 'misty' };
  async function event(roomId: string, seq: number, type: string, payload: object) {
    await getPool().query(
      'INSERT INTO events (room_id, seq, type, payload) VALUES ($1, $2, $3, $4::jsonb)',
      [roomId, seq, type, JSON.stringify(payload)],
    );
  }
  async function decision(
    roomId: string,
    ply: number,
    payload: Record<string, unknown>,
    type = 'live-engine-decision',
  ) {
    await getPool().query(
      `INSERT INTO game_debug_artifacts (game_id, ply, artifact_type, payload)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [roomId, ply, type, JSON.stringify(payload)],
    );
  }
  async function seedBotTiming() {
    await getPool().query(
      `INSERT INTO users (id, email, handle, display_name, created_at, stats_excluded_at)
       VALUES ('owner', 'owner@example.com', 'owner', 'Owner', '2026-06-01T00:00:00Z', '2026-06-02T00:00:00Z')`,
    );
    const at = '2026-11-10T12:00:00Z';
    const flag = (roomId: string, extra: Partial<Parameters<typeof insertGame>[0]> = {}) =>
      insertGame({
        roomId,
        variant: 'xiangqi',
        mode: 'pve',
        endedAt: at,
        result: 'red-wins',
        termination: 'timeout',
        participants: [human, bot],
        ...extra,
      });
    // Planted: the bot's clock ran out (the clock-expired event names its seat).
    await flag('bt-flag');
    await event('bt-flag', 1, 'clock-expired', { color: 'black' });
    // Planted: no clock-expired event, the bot seat (an unprofiled engine) lost.
    await flag('bt-flag-noevent', {
      variant: 'jieqi',
      participants: [
        human,
        { color: 'black', subjectType: 'engine-version', subjectId: 'pikafish-jieqi' },
      ],
    });
    // The human flagged: a timeout, but not the bot's.
    await flag('bt-human-flag', { result: 'black-wins' });
    await event('bt-human-flag', 1, 'clock-expired', { color: 'red' });
    // A drawn timeout with no event names no flagged seat.
    await flag('bt-draw-noevent', { result: 'draw' });
    // Excluded game modes and accounts: bot-vs-bot, PvP, the operator's own game.
    await flag('bt-eve', {
      mode: 'eve',
      participants: [{ ...bot, color: 'red' }, bot],
    });
    await event('bt-eve', 1, 'clock-expired', { color: 'black' });
    await flag('bt-pvp', {
      mode: 'pvp',
      participants: [human, { color: 'black', subjectType: 'guest', subjectId: 'guest-2' }],
    });
    await flag('bt-owner', {
      participants: [{ color: 'red', subjectType: 'user', subjectId: 'owner' }, bot],
    });
    await event('bt-owner', 1, 'clock-expired', { color: 'black' });
    // Outside the window.
    await flag('bt-old', { endedAt: '2026-10-30T12:00:00Z' });
    await event('bt-old', 1, 'clock-expired', { color: 'black' });

    // Replies: think 100..2000 ms, the even ones paced 1000 ms more. Compute
    // alone has p95 1900; compute plus wait has p95 2800.
    await insertGame({
      roomId: 'bt-replies',
      variant: 'xiangqi',
      mode: 'pve',
      endedAt: at,
      participants: [human, bot],
    });
    for (let i = 1; i <= 20; i++) {
      await decision('bt-replies', i, {
        think_time_ms: i * 100,
        ...(i % 2 === 0 ? { pace_wait_ms: 1000, pace_reason: 'paced' } : {}),
      });
    }
    // Not replies the percentile may read: no think time, another artifact type,
    // a correspondence game's day-long reply, the operator's game.
    await decision('bt-replies', 21, { think_time_ms: null });
    await decision('bt-replies', 22, { think_time_ms: 900_000 }, 'live-engine-fail-closed');
    await insertGame({
      roomId: 'bt-corr',
      variant: 'xiangqi',
      mode: 'pve',
      endedAt: at,
      participants: [human, bot],
    });
    await event('bt-corr', 0, 'room-created', { timeControl: { daysPerMove: 3 } });
    await decision('bt-corr', 1, { think_time_ms: 900_000, pace_reason: 'correspondence' });
    await decision('bt-owner', 1, { think_time_ms: 900_000 });
  }

  test('bot timing counts bot losses on time and p95 replies per variant over counted PvE games', async () => {
    await seedBotTiming();
    const timing = await collectBotTiming(getPool(), botNow);
    assert.deepEqual(timing.variants, [
      {
        variant: 'jieqi',
        botGames: 1,
        timeLosses: 1,
        timeLossRoomIds: ['bt-flag-noevent'],
        replies: 0,
        p95ReplyMs: null,
        pacedReplies: 0,
      },
      {
        variant: 'xiangqi',
        // bt-flag, bt-human-flag, bt-draw-noevent, bt-replies, bt-corr.
        botGames: 5,
        timeLosses: 1,
        timeLossRoomIds: ['bt-flag'],
        replies: 20,
        p95ReplyMs: 2800,
        pacedReplies: 10,
      },
    ]);
  });

  test('the KataGo jungle figures read the katago block on its decisions, failures on any clock', async () => {
    const at = '2026-11-10T12:00:00Z';
    const katagoSeat = {
      color: 'black' as const,
      subjectType: 'bot' as const,
      subjectId: 'katago',
    };
    const move = (wait: number | null, extra: Record<string, unknown> = {}) => ({
      engine_id: 'katago-jungle',
      think_time_ms: 900,
      failed_closed: false,
      katago: {
        queue_wait_ms: wait,
        start_ms: 0,
        search_ms: 700,
        process: 'warm',
        restart: false,
        retried: false,
        queue_timeouts: 0,
        engine_failures: 0,
        ...extra,
      },
    });
    const jungle = (roomId: string, extra: Partial<Parameters<typeof insertGame>[0]> = {}) =>
      insertGame({
        roomId,
        variant: 'jungle',
        mode: 'pve',
        endedAt: at,
        participants: [human, katagoSeat],
        ...extra,
      });
    // Waits 10, 20, ..., 200 ms and four over 300 ms: 24 moves, p95 is 500.
    await jungle('kg-busy');
    for (let i = 1; i <= 20; i++) await decision('kg-busy', i, move(i * 10));
    await decision('kg-busy', 21, move(320, { process: 'cold', start_ms: 1_650, restart: true }));
    await decision('kg-busy', 22, move(400, { retried: true, engine_failures: 1 }));
    await decision('kg-busy', 23, move(500));
    await decision('kg-busy', 24, move(900));
    // Planted failures: a queue timeout that still got a move, then an engine
    // resignation (failed closed), on a correspondence clock; and a loss on time.
    await jungle('kg-queue');
    await event('kg-queue', 0, 'room-created', { timeControl: { daysPerMove: 3 } });
    await decision('kg-queue', 1, move(5_000, { retried: true, queue_timeouts: 1 }));
    await jungle('kg-resign', { result: 'red-wins', termination: 'resignation' });
    await decision('kg-resign', 1, {
      ...move(null, { retried: true, queue_timeouts: 2 }),
      failed_closed: true,
    });
    await jungle('kg-flag', { result: 'red-wins', termination: 'timeout' });
    await event('kg-flag', 1, 'clock-expired', { color: 'black' });
    // Not counted: a MistyJungle game, bot-vs-bot, and Flip Jungle.
    await jungle('kg-misty', { participants: [human, bot] });
    await decision('kg-misty', 1, { engine_id: 'misty-jungle', think_time_ms: 100 });
    await jungle('kg-eve', {
      mode: 'eve',
      participants: [{ ...katagoSeat, color: 'red' }, katagoSeat],
    });
    await decision('kg-eve', 1, move(9_000, { queue_timeouts: 1 }));
    await jungle('kg-flip', { variant: 'jungle-flip' });
    await decision('kg-flip', 1, move(9_000));

    const timing = await collectBotTiming(getPool(), botNow);
    assert.deepEqual(timing.katagoJungle, {
      // kg-busy's 24; kg-queue is correspondence, kg-resign has no wait.
      moves: 24,
      slowWaitMoves: 4,
      p95QueueWaitMs: 500,
      maxQueueWaitMs: 900,
      coldStarts: 1,
      restarts: 1,
      retriedMoves: 1,
      // Same end time: newest-first by room id, listed oldest first.
      queueTimeoutRoomIds: ['kg-queue', 'kg-resign'],
      engineResignRoomIds: ['kg-resign'],
      timeLossRoomIds: ['kg-flag'],
    });
  });

  test('bot engine failures read every bot: failed-closed decisions, engine-failure forfeits, engine-unavailable aborts', async () => {
    await getPool().query(
      `INSERT INTO users (id, email, handle, display_name, created_at, stats_excluded_at)
       VALUES ('owner', 'owner@example.com', 'owner', 'Owner', '2026-06-01T00:00:00Z', '2026-06-02T00:00:00Z')`,
    );
    const at = '2026-11-10T12:00:00Z';
    const pve = (roomId: string, extra: Partial<Parameters<typeof insertGame>[0]> = {}) =>
      insertGame({
        roomId,
        variant: 'xiangqi',
        mode: 'pve',
        endedAt: at,
        result: 'red-wins',
        termination: 'resignation',
        participants: [human, bot],
        ...extra,
      });
    const unavailable = async (roomId: string) =>
      getPool().query(
        `UPDATE games SET termination = 'abandoned', aborted_reason = 'engine-unavailable'
         WHERE room_id = $1`,
        [roomId],
      );
    // Planted: a xiangqi bot resigned on a failed-closed decision; a Gomoku
    // bot forfeited (engine-failure abort); a Duck bot's engine was unreachable.
    await pve('ef-xq-resign');
    await decision('ef-xq-resign', 9, { engine_id: 'pikafish', move: null, failed_closed: true });
    await pve('ef-gmk-forfeit', { variant: 'gomoku', status: 'aborted' });
    // The same Gomoku forfeit as it is saved now: the bot's loss.
    await pve('ef-gmk-lost', {
      variant: 'gomoku',
      result: 'red-wins',
      termination: 'engine-failure',
    });
    await pve('ef-duck-unavail', { variant: 'duck-xiangqi', status: 'aborted' });
    await unavailable('ef-duck-unavail');
    // Quiet: a good decision, a human abandoning, the old fail-closed artifact
    // type, bot-vs-bot, the operator's game, a game outside the window.
    await pve('ef-xq-ok');
    await decision('ef-xq-ok', 1, { engine_id: 'pikafish', move: 'h2e2', failed_closed: false });
    await pve('ef-human-abort', { status: 'aborted' });
    await getPool().query(
      `UPDATE games SET termination = 'abandoned', aborted_reason = 'abandoned' WHERE room_id = 'ef-human-abort'`,
    );
    await pve('ef-old-type');
    await decision('ef-old-type', 1, { failed_closed: true }, 'live-engine-fail-closed');
    await pve('ef-eve', { mode: 'eve', participants: [{ ...bot, color: 'red' }, bot] });
    await decision('ef-eve', 1, { failed_closed: true });
    await pve('ef-owner', {
      participants: [{ color: 'red', subjectType: 'user', subjectId: 'owner' }, bot],
    });
    await decision('ef-owner', 1, { failed_closed: true });
    await pve('ef-old', { variant: 'gomoku', status: 'aborted', endedAt: '2026-10-30T12:00:00Z' });

    const timing = await collectBotTiming(getPool(), botNow);
    assert.deepEqual(timing.engineFailures, [
      { variant: 'duck-xiangqi', resignedRoomIds: [], abortedRoomIds: ['ef-duck-unavail'] },
      {
        variant: 'gomoku',
        resignedRoomIds: ['ef-gmk-lost'],
        abortedRoomIds: ['ef-gmk-forfeit'],
      },
      { variant: 'xiangqi', resignedRoomIds: ['ef-xq-resign'], abortedRoomIds: [] },
    ]);

    // Through the stored readouts: told once, then quiet.
    const first = await botReport();
    const told = first.report.actions.filter((a) => a.code === 'bot-engine-failures');
    assert.equal(told.length, 3);
    assert.ok(told.every((a) => !/—/.test(a.text)));
    const second = await botReport();
    assert.deepEqual(
      second.report.actions.filter((a) => a.code === 'bot-engine-failures'),
      [],
    );
  });

  test('a bot loss on time alerts once across stored readouts, survives a failed collector, and old snapshots', async (t) => {
    await seedBotTiming();
    const first = await botReport();
    assert.deepEqual(
      first.report.actions.filter((a) => a.code === 'bot-time-losses').map((a) => a.dedupeKey),
      ['bot-time-losses:jieqi:bt-flag-noevent,xiangqi:bt-flag'],
    );
    assert.match(
      renderMistboardReadoutMarkdown(first.report),
      /- Bot timing, last 7 days[^\n]*xiangqi 5 games, 1 lost on time, p95 reply 2\.8 s/,
    );
    const again = await botReport();
    assert.ok(!again.report.actions.some((a) => a.code === 'bot-time-losses'));

    const pool = getPool();
    const mock = t.mock.method(
      pool,
      'query',
      new Proxy(pool.query, {
        apply(target, self, args) {
          if (typeof args[0] === 'string' && args[0].includes('JOIN game_debug_artifacts a')) {
            throw new Error('collector test failure');
          }
          return Reflect.apply(target, self, args);
        },
      }),
    );
    try {
      const facts = await collectMistboardReadoutFacts(pool, botNow);
      assert.equal(facts.botTiming, null);
      assert.ok(facts.collectorErrors?.some((e) => e.section === 'botTiming'));
    } finally {
      mock.mock.restore();
    }

    // A snapshot stored before the section existed: parses, and the next
    // readout tells the window's losses (it cannot know they were told).
    const stored = await latestMistboardReadout();
    await getPool().query(
      `UPDATE ops_readout_snapshots SET payload = payload - 'botTiming' WHERE id = $1`,
      [stored?.snapshotId],
    );
    const old = await latestMistboardReadout();
    assert.equal(old?.botTiming, undefined);
    const afterOld = await botReport();
    assert.deepEqual(
      afterOld.report.actions.filter((a) => a.code === 'bot-time-losses').map((a) => a.dedupeKey),
      ['bot-time-losses:jieqi:bt-flag-noevent,xiangqi:bt-flag'],
    );
  });

  test('weekly generation is durable and idempotent', async () => {
    const input = {
      trigger: 'weekly' as const,
      now: new Date('2026-07-20T17:23:00Z'),
      runtime: {
        revision: 'revision-1',
        activeGames: 0,
        databaseRequired: true,
        persistence: 'enabled' as const,
        persistenceErrors: { count1m: 0, lastAt: null },
      },
      db: getPool(),
    };
    const first = await generateMistboardReadout(input);
    const second = await generateMistboardReadout(input);

    assert.equal(first.reused, false);
    assert.equal(second.reused, true);
    assert.equal(second.report.snapshotId, first.report.snapshotId);
    assert.equal((await latestMistboardReadout())?.snapshotId, first.report.snapshotId);
    const stored = await getPool().query<{ count: number }>(
      `SELECT count(*)::int AS count FROM ops_readout_snapshots`,
    );
    assert.equal(stored.rows[0]?.count, 1);
  });

  test('product facts count people and periods, not just finished games', async () => {
    // periodStart 2026-07-13, periodEnd 2026-07-20, previous week from 07-06.
    // A counted seat needs a users row behind it (the exclusion flag lives
    // there), so the signed-in player exists as an account, created before the
    // previous period so it does not count as a new account.
    await getPool().query(
      `INSERT INTO users (id, email, handle, display_name, created_at)
       VALUES ('user-1', 'one@example.com', 'one', 'One', '2026-06-01T09:00:00Z')`,
    );
    await insertGame({
      roomId: 'room-current-pvp',
      variant: 'xiangqi',
      mode: 'pvp',
      endedAt: '2026-07-15T12:00:00Z',
      participants: [
        { color: 'white', subjectType: 'guest', subjectId: 'guest-1' },
        { color: 'black', subjectType: 'user', subjectId: 'user-1' },
      ],
    });
    await insertGame({
      roomId: 'room-current-pve',
      variant: 'xiangqi',
      mode: 'pve',
      endedAt: '2026-07-16T12:00:00Z',
      participants: [
        { color: 'white', subjectType: 'user', subjectId: 'user-1' },
        { color: 'black', subjectType: 'engine-version', subjectId: 'engine-1' },
      ],
    });
    await insertGame({
      roomId: 'room-previous-pvp',
      variant: 'jieqi',
      mode: 'pvp',
      endedAt: '2026-07-10T12:00:00Z',
      participants: [
        { color: 'white', subjectType: 'guest', subjectId: 'guest-2' },
        { color: 'black', subjectType: 'user', subjectId: 'user-1' },
      ],
    });
    await insertGame({
      roomId: 'room-current-aborted',
      variant: 'xiangqi',
      mode: 'pvp',
      status: 'aborted',
      endedAt: '2026-07-17T12:00:00Z',
      participants: [{ color: 'white', subjectType: 'guest', subjectId: 'guest-3' }],
    });
    // A prod smoke probe: a pve room created and pregame-aborted by a script,
    // with no guest or user seat at all. It is not demand (#424).
    await insertGame({
      roomId: 'room-current-probe',
      variant: 'fortress-xiangqi',
      mode: 'pve',
      status: 'aborted',
      endedAt: '2026-07-17T13:00:00Z',
      participants: [],
    });
    await insertGame({
      roomId: 'room-current-eve',
      variant: 'xiangqi',
      mode: 'eve',
      endedAt: '2026-07-18T12:00:00Z',
      participants: [],
    });
    // An operator account excluded from statistics, playing its own second
    // browser: neither the account nor its game reaches any product figure.
    // (Against a guest browser no excluded account has used, the game would
    // count: persistence-counted-games-excluded.test.ts.)
    await getPool().query(
      `INSERT INTO users (id, email, handle, display_name, created_at, stats_excluded_at)
       VALUES ('user-op', 'op@example.com', 'op', 'Op', '2026-07-14T09:00:00Z', now())`,
    );
    await getPool().query(
      `INSERT INTO stats_excluded_devices (device_id, account_id) VALUES ('guest-4', 'user-op')`,
    );
    await insertGame({
      roomId: 'room-current-internal',
      variant: 'jieqi',
      mode: 'pvp',
      endedAt: '2026-07-18T13:00:00Z',
      participants: [
        { color: 'white', subjectType: 'user', subjectId: 'user-op' },
        { color: 'black', subjectType: 'guest', subjectId: 'guest-4' },
      ],
    });

    const { report } = await generateMistboardReadout({
      trigger: 'manual',
      now: new Date('2026-07-20T17:23:00Z'),
      dryRun: true,
      runtime: {
        revision: null,
        activeGames: 0,
        databaseRequired: true,
        persistence: 'enabled',
        persistenceErrors: { count1m: 0, lastAt: null },
      },
      db: getPool(),
    });

    const product = report.product;
    assert.ok(product);
    // Bot-vs-bot and aborted rows stay out of the headline count, and out of
    // the player count: neither is a person choosing to play. The aborted
    // count itself holds guest-3's abort and not the seatless probe.
    assert.equal(product.completedGames, 2);
    assert.equal(product.previousCompletedGames, 1);
    assert.equal(product.abortedGames, 1);
    // Players are accounts plus guest browsers (a guest seat's subject id is
    // the device id since migration 137): guest-1 and user-1 this week,
    // guest-2 and user-1 the week before. The aborted guest-3 seat and the
    // excluded user-op / guest-4 game count for nobody.
    assert.equal(product.humanPlayers, 2);
    assert.equal(product.previousHumanPlayers, 2);
    assert.equal(product.signedInPlayers, 1);
    // user-1 played in the previous week too; guest-1 is new.
    assert.equal(product.returningPlayers, 1);
    // 28 days back from periodEnd (07-20) covers both weeks.
    assert.equal(product.activeAccounts28d, 3);
    assert.equal(product.previousActiveAccounts28d, 0);
    assert.deepEqual(product.completedGamesByMode, { eve: 1, pve: 1, pvp: 1 });
    assert.deepEqual(product.completedGamesByVariant, [{ variant: 'xiangqi', count: 2 }]);
    // The week before, counted live by the same query.
    assert.deepEqual(product.previousCompletedGamesByVariant, [{ variant: 'jieqi', count: 1 }]);
    // guest-2 and user-1 had played by 07-13; guest-1 had not.
    assert.equal(product.activeAccounts28dAtPreviousPeriodEnd, 2);
    assert.equal(product.accountsCreated, 0);
  });

  test('the weekly trend counts eight Monday weeks live, keeps empty weeks and stops at the period end', async () => {
    const guests = (a: string, b: string): ParticipantFixture[] => [
      { color: 'white', subjectType: 'guest', subjectId: a },
      { color: 'black', subjectType: 'guest', subjectId: b },
    ];
    // Week of 11-16 (Mon) to 11-22: two games, three people.
    await insertGame({
      roomId: 'w1-a',
      variant: 'xiangqi',
      mode: 'pvp',
      endedAt: '2026-11-16T00:30:00Z',
      participants: guests('g1', 'g2'),
    });
    await insertGame({
      roomId: 'w1-b',
      variant: 'xiangqi',
      mode: 'pvp',
      endedAt: '2026-11-22T23:30:00Z',
      participants: guests('g2', 'g3'),
    });
    // Week of 11-23 has none: it must still appear, as zero.
    // Week of 11-30, after the 11-30 period end: never counted for that week.
    await insertGame({
      roomId: 'w3-a',
      variant: 'xiangqi',
      mode: 'pvp',
      endedAt: '2026-11-30T00:00:00Z',
      participants: guests('g4', 'g5'),
    });
    const trend = await collectWeeklyTrend(getPool(), new Date('2026-11-30T00:00:00Z'));
    assert.equal(trend.length, 8);
    assert.equal(trend[0]?.periodEnd, '2026-10-12T00:00:00.000Z');
    assert.deepEqual(trend.slice(-2), [
      { periodEnd: '2026-11-23T00:00:00.000Z', completedGames: 2, humanPlayers: 3 },
      { periodEnd: '2026-11-30T00:00:00.000Z', completedGames: 0, humanPlayers: 0 },
    ]);
    // A Wednesday run anchors on the Monday before it, so 11-30's game is not in yet.
    const midweek = await collectWeeklyTrend(getPool(), new Date('2026-12-02T10:00:00Z'));
    assert.deepEqual(midweek.at(-1), {
      periodEnd: '2026-11-30T00:00:00.000Z',
      completedGames: 0,
      humanPlayers: 0,
    });
  });

  test('auto creates the weekly when this week has none, and the daily once it exists', async () => {
    const runtime = {
      revision: null,
      activeGames: 0,
      databaseRequired: true,
      persistence: 'enabled' as const,
      persistenceErrors: { count1m: 0, lastAt: null },
    };
    // A Tuesday run after a missed Monday: the 11-30 week has no weekly.
    const tuesday = new Date('2026-12-01T17:23:00Z');
    // A daily already stored for Monday does not count as the weekly.
    await generateMistboardReadout({
      trigger: 'daily',
      now: new Date('2026-11-30T17:23:00Z'),
      runtime,
      db: getPool(),
      refreshCalibration: async () => ({}) as never,
    });
    assert.equal(await resolveAutoReadoutTrigger(tuesday, getPool()), 'weekly');
    const { report } = await generateMistboardReadout({
      trigger: 'weekly',
      now: tuesday,
      runtime,
      db: getPool(),
      refreshCalibration: async () => ({}) as never,
    });
    assert.equal(report.periodStart, '2026-11-23T00:00:00.000Z');
    assert.equal(report.periodEnd, '2026-11-30T00:00:00.000Z');
    assert.equal(await resolveAutoReadoutTrigger(tuesday, getPool()), 'daily');
    assert.equal(
      await resolveAutoReadoutTrigger(new Date('2026-12-06T23:00:00Z'), getPool()),
      'daily',
    );
    // The next Monday is a new week with no weekly yet.
    assert.equal(
      await resolveAutoReadoutTrigger(new Date('2026-12-07T17:23:00Z'), getPool()),
      'weekly',
    );
  });

  test('a backfill builds the named week, skips the calibration refresh and stores beside the old weeks', async () => {
    const runtime = {
      revision: 'live-revision',
      activeGames: 3,
      databaseRequired: true,
      persistence: 'enabled' as const,
      persistenceErrors: { count1m: 0, lastAt: null },
    };
    let refreshes = 0;
    const refreshCalibration = (async () => {
      refreshes += 1;
      return {};
    }) as never;
    await insertGame({
      roomId: 'backfill-week',
      variant: 'xiangqi',
      mode: 'pvp',
      endedAt: '2026-11-18T12:00:00Z',
      participants: [
        { color: 'white', subjectType: 'guest', subjectId: 'b1' },
        { color: 'black', subjectType: 'guest', subjectId: 'b2' },
      ],
    });
    const now = new Date('2026-12-02T10:00:00Z');
    const daily = await generateMistboardReadout({
      trigger: 'daily',
      now,
      runtime,
      db: getPool(),
      refreshCalibration,
    });
    refreshes = 0;
    const { report, reused } = await generateMistboardReadout({
      trigger: 'weekly',
      now,
      periodEnd: new Date('2026-11-23T00:00:00Z'),
      runtime,
      db: getPool(),
      refreshCalibration,
    });
    assert.equal(reused, false);
    assert.equal(refreshes, 0);
    assert.equal(report.periodStart, '2026-11-16T00:00:00.000Z');
    assert.equal(report.periodEnd, '2026-11-23T00:00:00.000Z');
    assert.equal(report.product?.completedGames, 1);
    assert.equal(report.puzzles, null);
    assert.ok(report.backfill?.sections.includes('runtime'));
    assert.equal(report.trend.at(-1)?.periodEnd, '2026-11-23T00:00:00.000Z');
    // Written later, the old week still does not become the latest readout,
    // so the next daily compares its alerts with today's daily.
    assert.equal((await latestMistboardReadout())?.snapshotId, daily.report.snapshotId);
    // Running it again reuses the stored week; it does not shadow a newer one.
    assert.equal(
      (
        await generateMistboardReadout({
          trigger: 'weekly',
          now,
          periodEnd: new Date('2026-11-23T00:00:00Z'),
          runtime,
          db: getPool(),
          refreshCalibration,
        })
      ).reused,
      true,
    );
    // The scheduled weekly does refresh calibration.
    await generateMistboardReadout({
      trigger: 'weekly',
      now,
      runtime,
      db: getPool(),
      refreshCalibration,
    });
    assert.equal(refreshes, 1);
    assert.equal(
      (await latestMistboardReadout(getPool(), { trigger: 'weekly' }))?.periodEnd,
      '2026-11-30T00:00:00.000Z',
    );
    // A backfill must name a completed Monday week.
    await assert.rejects(
      generateMistboardReadout({
        trigger: 'weekly',
        now,
        periodEnd: new Date('2026-11-24T00:00:00Z'),
        runtime,
        db: getPool(),
        refreshCalibration,
      }),
    );
    await assert.rejects(
      generateMistboardReadout({
        trigger: 'weekly',
        now,
        periodEnd: new Date('2026-12-07T00:00:00Z'),
        runtime,
        db: getPool(),
        refreshCalibration,
      }),
    );
  });

  test('dry run does not store a snapshot', async () => {
    const result = await generateMistboardReadout({
      trigger: 'manual',
      now: new Date('2026-07-22T17:23:00Z'),
      dryRun: true,
      runtime: {
        revision: null,
        activeGames: 0,
        databaseRequired: true,
        persistence: 'enabled',
        persistenceErrors: { count1m: 0, lastAt: null },
      },
      db: getPool(),
    });
    assert.match(result.report.snapshotId, /^readout_dry_/);
    assert.equal(await latestMistboardReadout(), null);
  });

  test('deploys reads the week of drain summaries and keeps the disruptive ones', async () => {
    const summary = (occurredAt: string, payload: Record<string, unknown>) =>
      getPool().query(
        `INSERT INTO room_lifecycle_audit (kind, occurred_at, build_revision, payload)
         VALUES ('drain_summary', $1, 'rev-1', $2::jsonb)`,
        [occurredAt, JSON.stringify(payload)],
      );
    const at = Date.parse('2026-10-16T21:34:00Z');
    // Committed after 4 minutes, nobody refused: not disruptive.
    await summary('2026-10-16T21:57:00Z', {
      outcome: 'lapsed',
      activatedAt: at,
      endedAt: at + 900_000,
      durationMs: 900_000,
      committed: true,
      commitWaitMs: 241_000,
      refusedCreates: 0,
    });
    // Refused a create: disruptive however short.
    await summary('2026-10-16T23:53:00Z', {
      outcome: 'shutdown',
      activatedAt: at + 8_000_000,
      endedAt: at + 8_040_000,
      durationMs: 40_000,
      committed: true,
      commitWaitMs: 31_000,
      refusedCreates: 1,
    });
    // Outside the week.
    await summary('2026-10-01T00:00:00Z', {
      outcome: 'cancelled',
      activatedAt: at - 20 * 86_400_000,
      endedAt: at - 20 * 86_400_000 + 900_000,
      durationMs: 900_000,
      committed: false,
      refusedCreates: 9,
    });
    await getPool().query(
      `INSERT INTO room_lifecycle_audit (kind, occurred_at, payload) VALUES ('drain_restart_committed', $1, '{}'::jsonb)`,
      ['2026-10-16T21:38:00Z'],
    );

    const deploys = await collectDeploys(getPool(), new Date('2026-10-17T17:23:00Z'));
    assert.equal(deploys.drains, 2);
    assert.deepEqual(
      deploys.disruptive.map((drain) => [drain.heldMs, drain.refusedCreates, drain.buildRevision]),
      [[31_000, 1, 'rev-1']],
    );
  });
});
