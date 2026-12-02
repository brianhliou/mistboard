import { createUser } from './persistence-accounts.js';
import { getAdminMetrics } from './persistence-admin-metrics.js';
import { getPool } from './persistence-db.js';
import {
  createAccountSession,
  getWeeklyGuestSignIns,
  listActiveAccountSessions,
} from './persistence-sessions.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';

type ParticipantFixture = {
  color: 'white' | 'black';
  subjectType: 'guest' | 'user' | 'engine-version';
  subjectId: string | null;
};

async function insertGame(input: {
  roomId: string;
  variant: string;
  mode: 'pvp' | 'pve' | 'eve' | 'imported';
  endedAt: string;
  plyCount?: number;
  participants: ParticipantFixture[];
}): Promise<void> {
  await getPool().query(
    `INSERT INTO games
       (room_id, variant, mode, status, result, termination, ply_count, started_at, ended_at)
     VALUES ($1, $2, $3, 'completed', 'white-wins', 'checkmate', $5,
             $4::timestamptz - interval '10 minutes', $4)`,
    [input.roomId, input.variant, input.mode, input.endedAt, input.plyCount ?? 20],
  );
  for (const participant of input.participants) {
    await getPool().query(
      `INSERT INTO game_participants (game_id, color, subject_type, subject_id, display_name)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        input.roomId,
        participant.color,
        participant.subjectType,
        participant.subjectId,
        participant.subjectId ?? 'Guest',
      ],
    );
  }
}

definePersistenceTests('admin metrics', () => {
  test('guest conversion counts browsers once per finish week and only qualifying sign-ins within seven days', async () => {
    const now = new Date('2026-11-23T00:00:00Z');
    await createUser({
      id: 'converted-account',
      email: 'converted@example.com',
      emailVerifiedAt: now,
      handle: 'converted',
      displayName: 'Converted',
      now,
    });
    let sequence = 0;
    const game = async (
      device: string | null,
      endedAt = '2026-11-03T12:00:00Z',
      mode: 'pvp' | 'pve' = 'pvp',
      plyCount = 20,
    ) =>
      insertGame({
        roomId: `conversion-${sequence++}`,
        variant: 'jieqi',
        mode,
        endedAt,
        plyCount,
        participants: [
          { color: 'white', subjectType: 'guest', subjectId: device },
          {
            color: 'black',
            subjectType: mode === 'pvp' ? 'user' : 'engine-version',
            subjectId: mode === 'pvp' ? 'converted-account' : 'bot',
          },
        ],
      });
    const signIn = async (deviceId: string, at: string) =>
      createAccountSession({
        id: `signin-${sequence++}`,
        userId: 'converted-account',
        tokenHash: `fixture-hash-${sequence}`,
        expiresAt: new Date('2027-01-01'),
        createdAt: new Date(at),
        deviceId,
      });
    await game('converted-browser');
    await game('converted-browser', '2026-11-04T12:00:00Z');
    await signIn('converted-browser', '2026-11-05T12:00:00Z');
    await signIn('converted-browser', '2026-11-06T12:00:00Z');
    await game('unconverted-browser');
    await game('too-late-browser');
    await signIn('too-late-browser', '2026-11-10T12:00:00.001Z');
    await game('signed-in-before');
    await signIn('signed-in-before', '2026-11-03T11:59:59Z');
    await game('boundary-browser');
    await signIn('boundary-browser', '2026-11-10T12:00:00Z');
    // A later game in the same week can still precede a qualifying sign-in.
    await game('later-game-browser', '2026-11-02T00:00:00Z');
    await game('later-game-browser', '2026-11-08T12:00:00Z');
    await signIn('later-game-browser', '2026-11-15T12:00:00Z');
    await game('bot-only-browser', undefined, 'pve');
    await signIn('bot-only-browser', '2026-11-05T12:00:00Z');
    await game('too-short-browser', undefined, 'pvp', 1);
    await game(null);
    await getPool().query(
      "INSERT INTO stats_excluded_devices (device_id, account_id) VALUES ('excluded-browser', 'converted-account')",
    );
    await game('excluded-browser');
    await game('current-browser', '2026-11-22T12:00:00Z');
    await signIn('current-browser', '2026-11-23T12:00:00Z'); // after as-of
    const weeks = await getWeeklyGuestSignIns({ now, weeks: 4 });
    assert.deepEqual(
      weeks.find((week) => week.weekStart === '2026-11-02'),
      { weekStart: '2026-11-02', guests: 6, signedInWithin7d: 3, complete: true },
    );
    assert.deepEqual(
      weeks.find((week) => week.weekStart === '2026-11-16'),
      { weekStart: '2026-11-16', guests: 1, signedInWithin7d: 0, complete: false },
    );
    assert.deepEqual((await getAdminMetrics({ now, weeks: 4 })).guestSignInConversion, weeks);
    assert.doesNotMatch(JSON.stringify(weeks), /browser|@|fixture-hash/);
    assert.doesNotMatch(
      JSON.stringify(await listActiveAccountSessions('converted-account', now)),
      /browser|fixture-hash/,
    );
  });

  for (const scenario of [
    {
      name: 'ordinary Pacific week',
      now: '2026-10-21T19:00:00Z',
      weekStart: '2026-10-19T07:00:00Z',
      lastWeekStart: '2026-10-12T07:00:00Z',
      samePoint: '2026-10-14T19:00:00Z',
    },
    {
      name: 'fall daylight-saving change',
      now: '2026-11-04T20:00:00Z', // Wednesday noon PST
      weekStart: '2026-11-02T08:00:00Z',
      lastWeekStart: '2026-10-26T07:00:00Z',
      samePoint: '2026-10-28T19:00:00Z', // Wednesday noon PDT, 169 hours ago
    },
    {
      name: 'spring daylight-saving change',
      now: '2027-03-17T19:00:00Z', // Wednesday noon PDT
      weekStart: '2027-03-15T07:00:00Z',
      lastWeekStart: '2027-03-08T08:00:00Z',
      samePoint: '2027-03-10T20:00:00Z', // Wednesday noon PST, 167 hours ago
    },
  ]) {
    test(`game pace counts half-open same-point windows through ${scenario.name}`, async () => {
      const now = new Date(scenario.now);
      assert.deepEqual((await getAdminMetrics({ now, weeks: 1 })).gamePace, {
        thisWeekSoFar: 0,
        lastWeekSamePoint: 0,
        lastWeekTotal: 0,
      });
      const offset = (at: string, ms: number) => new Date(Date.parse(at) + ms).toISOString();
      let id = 0;
      const game = (
        endedAt: string,
        options: {
          mode?: 'pve' | 'eve' | 'imported';
          plyCount?: number;
          subjectType?: ParticipantFixture['subjectType'];
          subjectId?: string;
        } = {},
      ) =>
        insertGame({
          roomId: `pace-${id++}`,
          variant: 'jieqi',
          mode: options.mode ?? 'pve',
          endedAt,
          plyCount: options.plyCount,
          participants: [
            {
              color: 'white',
              subjectType: options.subjectType ?? 'guest',
              subjectId: options.subjectId ?? 'player',
            },
            { color: 'black', subjectType: 'engine-version', subjectId: 'bot' },
          ],
        });
      await game(offset(scenario.lastWeekStart, -1)); // outside last week
      await game(scenario.lastWeekStart);
      await game(offset(scenario.samePoint, -1));
      await game(scenario.samePoint); // outside same-point window
      await game(offset(scenario.samePoint, 30 * 60_000)); // catches an elapsed-168h cutoff
      await game(offset(scenario.weekStart, -1));
      await game(scenario.weekStart);
      await game(offset(scenario.now, -1));
      await game(scenario.now); // outside this week's as-of window
      await game(offset(scenario.now, 1));

      await createUser({
        id: 'operator',
        email: 'operator@example.com',
        emailVerifiedAt: now,
        handle: 'operator',
        displayName: 'Operator',
        now,
      });
      await getPool().query(`UPDATE users SET stats_excluded_at = now() WHERE id = 'operator'`);
      await getPool().query(
        `INSERT INTO stats_excluded_devices (device_id, account_id) VALUES ('internal-device', 'operator')`,
      );
      // All three pace counts inherit the canonical mode, ply and seat filters.
      for (const at of [offset(scenario.samePoint, -1), offset(scenario.now, -1)]) {
        await game(at, { mode: 'eve' });
        await game(at, { mode: 'imported' });
        await game(at, { plyCount: 1 });
        await game(at, { subjectType: 'user', subjectId: 'operator' });
        await game(at, { subjectId: 'internal-device' });
      }
      assert.deepEqual((await getAdminMetrics({ now, weeks: 1 })).gamePace, {
        thisWeekSoFar: 2,
        lastWeekSamePoint: 2,
        lastWeekTotal: 5,
      });
      // At Pacific Monday midnight the current and prior same-point windows
      // are empty, while the full last-week count remains available.
      assert.deepEqual(
        (await getAdminMetrics({ now: new Date(scenario.weekStart), weeks: 1 })).gamePace,
        {
          thisWeekSoFar: 0,
          lastWeekSamePoint: 0,
          lastWeekTotal: 5,
        },
      );
    });
  }

  test('login email delivery exposes only rolling aggregate counts, including empty windows', async () => {
    const now = new Date('2026-11-03T20:00:00Z');
    const zero = {
      requested: 0,
      sent: 0,
      delivered: 0,
      bounced: 0,
      suppressed: 0,
      complained: 0,
      completed: 0,
    };
    assert.deepEqual((await getAdminMetrics({ now, weeks: 1 })).loginEmailDelivery, {
      last7d: zero,
      last30d: zero,
    });
    await getPool().query(
      `INSERT INTO login_email_requests (request_id, email, requested_at, provider_email_id, completed_at)
      VALUES ('login', 'private@example.com', $1::timestamptz - interval '20 days', 'login-provider', $1::timestamptz - interval '1 day')`,
      [now],
    );
    await getPool().query(
      `INSERT INTO email_delivery_events (event_id, provider_email_id, event_type, recipients, occurred_at)
      VALUES ('sent', 'login-provider', 'email.sent', ARRAY['private@example.com'], $1::timestamptz - interval '20 days'),
      ('delivered', 'login-provider', 'email.delivered', ARRAY['private@example.com'], $1::timestamptz - interval '1 day'),
      ('retry', 'login-provider', 'email.delivered', ARRAY['private@example.com'], $1::timestamptz - interval '1 day'),
      ('other', 'change-provider', 'email.delivered', ARRAY['private@example.com'], $1::timestamptz - interval '1 day')`,
      [now],
    );
    const metrics = await getAdminMetrics({ now, weeks: 1 });
    assert.deepEqual(metrics.loginEmailDelivery, {
      last7d: { ...zero, delivered: 1, completed: 1 },
      last30d: { ...zero, requested: 1, sent: 1, delivered: 1, completed: 1 },
    });
    const payload = JSON.stringify(metrics);
    for (const privateValue of [
      'private@example.com',
      'login-provider',
      'change-provider',
      'requestId',
      'providerEmailId',
    ]) {
      assert.ok(!payload.includes(privateValue));
    }
  });

  test('first-game cohorts deduplicate players, split first variants and mature whole UTC weeks', async () => {
    const now = new Date('2026-10-19T00:00:00Z');
    for (const id of ['shared', 'established', 'operator']) {
      await createUser({
        id,
        email: `${id}@example.com`,
        emailVerifiedAt: now,
        handle: id,
        displayName: id,
        now,
      });
    }
    await getPool().query(`UPDATE users SET stats_excluded_at = now() WHERE id = 'operator'`);
    await getPool().query(
      `INSERT INTO stats_excluded_devices (device_id, account_id) VALUES ('internal-browser', 'operator')`,
    );
    let nextId = 0;
    const game = async (
      subjectId: string | null,
      endedAt: string,
      options: {
        subjectType?: ParticipantFixture['subjectType'];
        variant?: string;
        mode?: 'pvp' | 'pve' | 'eve' | 'imported';
        plyCount?: number;
      } = {},
    ) =>
      insertGame({
        roomId: `cohort-${nextId++}`,
        variant: options.variant ?? 'jieqi',
        mode: options.mode ?? 'pve',
        plyCount: options.plyCount,
        endedAt,
        participants: [
          { color: 'white', subjectType: options.subjectType ?? 'guest', subjectId },
          { color: 'black', subjectType: 'engine-version', subjectId: 'bot' },
        ],
      });

    // A browser and an account with the same id are two players. Ignored
    // games must not establish their first week or inflate their returns.
    await game('shared', '2026-05-31T23:59:59Z'); // before launch
    await game('shared', '2026-09-01T00:00:00Z', { plyCount: 1 });
    await game('shared', '2026-09-02T00:00:00Z', { mode: 'imported' });
    await game('shared', '2026-09-14T00:00:00Z');
    await game('shared', '2026-09-20T23:59:59Z', { subjectType: 'user', variant: 'xiangqi' });
    await game('shared', '2026-09-21T00:00:00Z', { variant: 'xiangqi' });
    await game('shared', '2026-09-27T23:59:59Z'); // same return week, counted once
    await game('shared', '2026-09-23T00:00:00Z', { subjectType: 'user', mode: 'eve' });
    await game('shared', '2026-09-24T00:00:00Z', { subjectType: 'user', plyCount: 1 });
    await game('shared', '2026-10-18T23:59:59.999Z'); // last instant of W4
    await game('later', '2026-09-21T00:00:00Z', { variant: 'xiangqi' });
    await game('later', '2026-10-18T12:00:00Z'); // W3, not W4
    await game('future', '2026-10-19T00:00:00Z'); // at now, not yet observed
    await game(null, '2026-09-14T01:00:00Z'); // unidentified guests are not players
    await game('internal-browser', '2026-09-14T02:00:00Z');
    await game('operator', '2026-09-14T03:00:00Z', { subjectType: 'user' });
    await game('established', '2026-06-01T00:00:00Z', { subjectType: 'user' });
    await game('established', '2026-09-14T04:00:00Z', { subjectType: 'user' });

    const metrics = await getAdminMetrics({ now, weeks: 6 });
    const cohorts = metrics.retentionCohorts;
    assert.equal(cohorts.length, 5); // all + each populated first-variant split
    const all = cohorts.find((c) => c.weekStart === '2026-09-14' && c.segment === 'all');
    assert.ok(all);
    assert.equal(all.players, 2);
    assert.deepEqual(all.returns, [
      { week: 1, returned: 1, percentage: 50 },
      { week: 2, returned: 0, percentage: 0 },
      { week: 3, returned: 0, percentage: 0 },
      { week: 4, returned: 1, percentage: 50 },
      { week: 5, returned: null, percentage: null },
    ]);
    const jieqi = cohorts.find((c) => c.weekStart === '2026-09-14' && c.segment === 'jieqi');
    assert.ok(jieqi);
    assert.equal(jieqi.players, 1);
    assert.deepEqual(jieqi.returns[0], { week: 1, returned: 1, percentage: 100 });
    const other = cohorts.find((c) => c.weekStart === '2026-09-14' && c.segment === 'other');
    assert.ok(other);
    assert.equal(other.players, 1);
    assert.deepEqual(other.returns[0], { week: 1, returned: 0, percentage: 0 });
    const later = cohorts.find((c) => c.weekStart === '2026-09-21' && c.segment === 'other');
    assert.ok(later);
    assert.deepEqual(later.returns[2], { week: 3, returned: 1, percentage: 100 });
    assert.deepEqual(later.returns[3], { week: 4, returned: null, percentage: null });

    const before = await getAdminMetrics({ now: new Date(now.getTime() - 1), weeks: 6 });
    const immature = before.retentionCohorts.find(
      (c) => c.weekStart === '2026-09-14' && c.segment === 'all',
    );
    assert.deepEqual(immature?.returns[3], { week: 4, returned: null, percentage: null });
  });

  test('weekly series count accounts and guest browsers, and keep engines apart', async () => {
    // now is a Wednesday; the current week starts Monday 2026-07-20 and the
    // 3-week window opens on 2026-07-06.
    const now = new Date('2026-07-22T12:00:00Z');
    await createUser({
      id: 'user-1',
      email: 'one@example.com',
      emailVerifiedAt: now,
      handle: 'one',
      displayName: 'One',
      now: new Date('2026-07-14T09:00:00Z'),
    });
    await createUser({
      id: 'user-2',
      email: 'two@example.com',
      emailVerifiedAt: now,
      handle: 'two',
      displayName: 'Two',
      now: new Date('2026-07-21T09:00:00Z'),
    });
    await getPool().query(
      `UPDATE users SET patron_since = '2026-07-21T10:00:00Z' WHERE id = 'user-2'`,
    );
    await getPool().query(
      `INSERT INTO patron_subscriptions (account_id, status, is_lifetime) VALUES ('user-2', 'active', false)`,
    );

    // Week of 07-06: guest-1's first game, vs the bot.
    await insertGame({
      roomId: 'w1-pve',
      variant: 'xiangqi',
      mode: 'pve',
      endedAt: '2026-07-08T12:00:00Z',
      participants: [
        { color: 'white', subjectType: 'guest', subjectId: 'guest-1' },
        { color: 'black', subjectType: 'engine-version', subjectId: 'engine-1' },
      ],
    });
    // Week of 07-13: guest-1 returns and user-1 appears; one bot-vs-bot game
    // that must not reach any human number.
    await insertGame({
      roomId: 'w2-pvp',
      variant: 'jieqi',
      mode: 'pvp',
      endedAt: '2026-07-15T12:00:00Z',
      participants: [
        { color: 'white', subjectType: 'guest', subjectId: 'guest-1' },
        { color: 'black', subjectType: 'user', subjectId: 'user-1' },
      ],
    });
    await insertGame({
      roomId: 'w2-eve',
      variant: 'dark-chess',
      mode: 'eve',
      endedAt: '2026-07-16T12:00:00Z',
      participants: [
        { color: 'white', subjectType: 'engine-version', subjectId: 'engine-1' },
        { color: 'black', subjectType: 'engine-version', subjectId: 'engine-2' },
      ],
    });
    await insertGame({
      roomId: 'w2-imported',
      variant: 'xiangqi',
      mode: 'imported',
      endedAt: '2026-07-16T13:00:00Z',
      participants: [],
    });
    // Week of 07-20 (current, partial): user-1 twice in one week counts once.
    await insertGame({
      roomId: 'w3-pve-a',
      variant: 'xiangqi',
      mode: 'pve',
      endedAt: '2026-07-21T12:00:00Z',
      participants: [
        { color: 'white', subjectType: 'user', subjectId: 'user-1' },
        { color: 'black', subjectType: 'engine-version', subjectId: 'engine-1' },
      ],
    });
    await insertGame({
      roomId: 'w3-pve-b',
      variant: 'xiangqi',
      mode: 'pve',
      endedAt: '2026-07-21T13:00:00Z',
      participants: [
        { color: 'white', subjectType: 'user', subjectId: 'user-1' },
        { color: 'black', subjectType: 'engine-version', subjectId: 'engine-1' },
      ],
    });
    // An operator account excluded from statistics: its week-3 game and the
    // account itself leave every count, and the game shows up only as
    // internal in the block that says what was left out.
    await createUser({
      id: 'user-op',
      email: 'op@example.com',
      emailVerifiedAt: now,
      handle: 'op',
      displayName: 'Op',
      now: new Date('2026-07-21T09:30:00Z'),
    });
    await getPool().query(`UPDATE users SET stats_excluded_at = now() WHERE id = 'user-op'`);
    // A browser the excluded account has used: its guest games are out too.
    await getPool().query(
      `INSERT INTO stats_excluded_devices (device_id, account_id) VALUES ('guest-7', 'user-op')`,
    );
    await insertGame({
      roomId: 'w2-excluded-device',
      variant: 'xiangqi',
      mode: 'pve',
      endedAt: '2026-07-16T15:00:00Z',
      participants: [
        { color: 'white', subjectType: 'guest', subjectId: 'guest-7' },
        { color: 'black', subjectType: 'engine-version', subjectId: 'engine-1' },
      ],
    });
    await insertGame({
      roomId: 'w3-internal',
      variant: 'xiangqi',
      mode: 'pvp',
      endedAt: '2026-07-21T14:00:00Z',
      participants: [
        { color: 'white', subjectType: 'user', subjectId: 'user-op' },
        { color: 'black', subjectType: 'guest', subjectId: 'guest-7' },
      ],
    });
    // A bot game the human left after the engine's opening move: completed
    // by forfeit at ply 1, so neither a game nor a player anywhere.
    await insertGame({
      roomId: 'w3-short',
      variant: 'jieqi',
      mode: 'pve',
      endedAt: '2026-07-21T16:00:00Z',
      plyCount: 1,
      participants: [
        { color: 'white', subjectType: 'engine-version', subjectId: 'engine-1' },
        { color: 'black', subjectType: 'guest', subjectId: 'guest-3' },
      ],
    });
    // A game after `now` is outside every window.
    await insertGame({
      roomId: 'future',
      variant: 'xiangqi',
      mode: 'pvp',
      endedAt: '2026-07-23T12:00:00Z',
      participants: [
        { color: 'white', subjectType: 'guest', subjectId: 'guest-9' },
        { color: 'black', subjectType: 'guest', subjectId: 'guest-8' },
      ],
    });

    await getPool().query(
      `INSERT INTO chat_lines (id, room, author_account_id, body_text, created_at) VALUES
         ('c1', 'lobby', 'user-1', 'hi', '2026-07-15T12:00:00Z'),
         ('c2', 'lobby', 'user-1', 'hidden', '2026-07-15T12:01:00Z'),
         ('c3', 'lobby', 'user-1', 'shadow', '2026-07-15T12:02:00Z'),
         ('c4', 'lobby', 'user-op', 'operator', '2026-07-15T12:03:00Z'),
         ('c5', 'player:w2-room', 'user-1', 'gg', '2026-07-15T12:04:00Z'),
         ('c6', 'game:w2-room', 'user-op', 'watching', '2026-07-15T12:05:00Z'),
         ('c7', 'study:s1', 'user-1', 'nice line', '2026-07-15T12:06:00Z')`,
    );
    await getPool().query(
      `UPDATE chat_lines SET hidden_at = now() WHERE id = 'c2';
       UPDATE chat_lines SET shadow = true WHERE id = 'c3'`,
    );
    const metrics = await getAdminMetrics({ now, weeks: 3 });

    assert.deepEqual(
      metrics.weekly.map((week) => week.weekStart),
      ['2026-07-06', '2026-07-13', '2026-07-20'],
    );
    const [w1, w2, w3] = metrics.weekly;
    assert.ok(w1 && w2 && w3);

    assert.deepEqual(
      [w1, w2, w3].map((w) => [
        w.humanGames,
        w.pvpGames,
        w.pveGames,
        w.guestGames,
        w.eveGames,
        w.internalGames,
      ]),
      [
        [1, 0, 1, 1, 0, 0],
        [1, 1, 0, 1, 1, 1],
        [2, 0, 2, 0, 0, 1],
      ],
    );
    // Players are accounts plus guest browsers: guest-1 is new in week 1 and
    // returning in week 2 beside user-1 (new); user-1 alone in week 3,
    // counted once despite two games. guest-7 sits on an excluded device.
    assert.deepEqual(
      [w1, w2, w3].map((w) => [w.players, w.signedInPlayers, w.newPlayers, w.returningPlayers]),
      [
        [1, 0, 1, 0],
        [2, 1, 1, 1],
        [1, 1, 0, 1],
      ],
    );
    // Rolling 28 days at each week's end.
    assert.deepEqual(
      [w1, w2, w3].map((w) => w.activePlayers28d),
      [1, 2, 2],
    );
    assert.deepEqual(
      [w1, w2, w3].map((w) => [w.newAccounts, w.newPatrons, w.chatLines, w.gameChatLines]),
      [
        [0, 0, 0, 0],
        // Lobby: c1 only (c2 hidden, c3 shadowed, c4 by the excluded operator).
        // Game rooms: c5 only (c6 by the operator); study chat is neither.
        [1, 0, 1, 1],
        [1, 1, 0, 0],
      ],
    );

    // user-op is not an account here, and its game is not a game.
    assert.equal(metrics.accounts, 2);
    assert.equal(metrics.humanGames, 5);
    assert.equal(metrics.activePlayers28d, 2);
    assert.equal(metrics.previousActivePlayers28d, 0);
    assert.equal(metrics.activePatrons, 1);
    assert.deepEqual(metrics.humanGamesByVariant, { xiangqi: 4, jieqi: 1 });
    // The mode split /metrics shows (off /api/stats/public since 2026-12-02):
    // the eve, imported, excluded and short games stay out, as everywhere above.
    assert.deepEqual(metrics.humanGamesByMode, { pvp: 2, pve: 3 });
    assert.deepEqual(metrics.humanGamesByResult, { 'white-wins': 5 });

    assert.equal(metrics.engines.eveGames, 1);
    assert.equal(metrics.engines.importedGames, 1);
    assert.equal(metrics.engines.manualGames, 0);
    assert.equal(metrics.engines.internalGames, 2);
    assert.equal(metrics.engines.internalGamesLast7d, 2);
    assert.equal(metrics.engines.shortGames, 1);
    assert.equal(metrics.engines.minCountedPlies, 2);
    assert.deepEqual(metrics.engines.eveByVariant, { 'dark-chess': 1 });
  });
});
