import type { IncomingMessage, ServerResponse } from 'node:http';
import { createAccountSession, createUser, recordGameEnd } from './persistence.js';
import { closeUserAccount } from './persistence-auth.js';
import { getPool } from './persistence-db.js';
import {
  closePlayerReports,
  createPlayerReport,
  listPlayerReports,
  markFromPlayerReports,
  previewFairPlayMark,
  REPORT_DAILY_LIMIT,
  type ReportReason,
  reportableGameIds,
} from './persistence-player-reports.js';
import { assert, definePersistenceTests, sha256, test } from './persistence-test-support.js';
import { tryHandle } from './routes/player-reports.js';

definePersistenceTests('player reports', () => {
  const now = new Date();

  async function seedUsers(...ids: string[]) {
    for (const id of ids) {
      await createUser({
        id,
        email: `${id}@example.com`,
        emailVerifiedAt: now,
        handle: id,
        displayName: id,
        now,
      });
    }
  }

  // Games bob won against carol, rated so that a mark refunds carol.
  async function seedGames(...ids: string[]) {
    for (const player of ['bob', 'carol']) {
      await getPool().query(
        `INSERT INTO user_ratings (user_id, variant, time_class, elo_rating, games_played, rating_deviation, last_rated_at)
         VALUES ($1, 'xiangqi', 'blitz', 1500, 20, 80, now()) ON CONFLICT DO NOTHING`,
        [player],
      );
    }
    for (const id of ids) {
      await recordGameEnd(id, {
        variant: 'xiangqi',
        mode: 'pvp',
        result: 'red-wins',
        termination: 'resignation',
        plyCount: 10,
        rated: false,
        startedAt: now,
        endedAt: now,
        initialMs: 180_000,
        incrementMs: 2_000,
        whiteClient: null,
        blackClient: null,
        whiteName: null,
        blackName: null,
        corpusId: null,
        visibility: 'public',
        participants: (['red', 'black'] as const).map((color) => ({
          color,
          subjectType: 'user' as const,
          subjectId: color === 'red' ? 'bob' : 'carol',
          displayName: color,
          visibility: 'public' as const,
        })),
      });
      await getPool().query(
        `UPDATE game_participants SET elo_before = 1500,
           elo_after = CASE WHEN subject_id = 'bob' THEN 1510 ELSE 1490 END
         WHERE game_id = $1`,
        [id],
      );
    }
  }

  let nextId = 0;
  const file = (
    reporterId: string,
    reportedId: string,
    reason: ReportReason = 'other',
    extra: { gameIds?: string[]; now?: Date } = {},
  ) => {
    nextId += 1;
    return createPlayerReport({
      id: `r${nextId}`,
      reporterId,
      reportedId,
      reason,
      details: 'a description',
      gameIds: extra.gameIds ?? [],
      now: extra.now ?? now,
    });
  };
  const openIds = async () => (await listPlayerReports('open')).reports.map((r) => r.id);
  const value = async (sql: string) => (await getPool().query(sql)).rows[0]?.value;
  const markState = async () => ({
    marked: await value(
      "SELECT fair_play_marked_at IS NOT NULL AS value FROM users WHERE id='bob'",
    ),
    refunds: await value('SELECT count(*)::int AS value FROM fair_play_refunds'),
    carol: Number(
      await value("SELECT elo_rating AS value FROM user_ratings WHERE user_id='carol'"),
    ),
  });

  test('only games the player took part in can back a report', async () => {
    await seedUsers('bob', 'carol', 'dave');
    await seedGames('g1', 'g2');
    assert.deepEqual(await reportableGameIds('bob', ['g2', 'nope', 'g1']), ['g2', 'g1']);
    assert.deepEqual(await reportableGameIds('dave', ['g1']), []);
    assert.deepEqual(await reportableGameIds('bob', []), []);
  });

  test('one open report per reporter, player and reason, and again once closed', async () => {
    await seedUsers('alice', 'bob', 'carol');
    // Sent at once: the rule holds without help from timing.
    const twins = await Promise.all([file('alice', 'bob'), file('alice', 'bob')]);
    assert.deepEqual(twins.map((r) => r.ok).sort(), [false, true]);
    assert.deepEqual(await file('alice', 'bob'), { ok: false, error: 'already_reported' });
    assert.deepEqual(await file('alice', 'bob', 'abuse'), { ok: true });
    assert.deepEqual(await file('carol', 'bob'), { ok: true });
    await closePlayerReports({
      reportedId: 'bob',
      reportIds: await openIds(),
      outcome: 'dismissed',
      closedBy: null,
      now,
    });
    assert.deepEqual(await file('alice', 'bob'), { ok: true });
    // The index itself refuses a second one, whatever the code above it does.
    await assert.rejects(
      getPool().query(
        `INSERT INTO player_reports (id, reporter_id, reported_id, reason, details)
         VALUES ('raw', 'alice', 'bob', 'other', 'a description')`,
      ),
      /player_reports_one_open/,
    );
  });

  test('the daily cap holds for reports sent at once and counts closed ones', async () => {
    const players = Array.from({ length: REPORT_DAILY_LIMIT + 4 }, (_, i) => `p${i}`);
    await seedUsers('alice', 'bob', ...players);
    const results = await Promise.all(players.map((player) => file('alice', player)));
    assert.equal(results.filter((r) => r.ok).length, REPORT_DAILY_LIMIT);
    assert.equal(
      results.filter((r) => !r.ok && r.error === 'daily_limit').length,
      players.length - REPORT_DAILY_LIMIT,
    );
    await getPool().query("UPDATE player_reports SET status = 'handled', closed_at = now()");
    assert.deepEqual(await file('alice', 'bob'), { ok: false, error: 'daily_limit' });
    // Another reporter is unaffected, and a day later so is this one.
    assert.deepEqual(await file('p0', 'bob'), { ok: true });
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000 + 1);
    assert.deepEqual(await file('alice', 'bob', 'other', { now: tomorrow }), { ok: true });
  });

  test('the queue is newest first with game variants; closing keeps who, what and when', async () => {
    await seedUsers('alice', 'bob', 'carol', 'admin');
    await seedGames('g1');
    const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
    await file('alice', 'bob', 'cheat', { gameIds: ['g1', 'gone'], now: at(0) });
    await file('carol', 'bob', 'abuse', { now: at(1) });
    const { reports, total } = await listPlayerReports('open');
    assert.equal(total, 2);
    assert.deepEqual(
      reports.map((r) => [r.reporterHandle, r.reportedHandle, r.reason, r.games]),
      [
        ['carol', 'bob', 'abuse', []],
        [
          'alice',
          'bob',
          'cheat',
          [
            { id: 'g1', variant: 'xiangqi' },
            { id: 'gone', variant: null },
          ],
        ],
      ],
    );
    assert.equal((await listPlayerReports('open', 1)).total, 2);

    // Only the reports named are closed, and only once.
    const close = (reportIds: string[], reportedId = 'bob') =>
      closePlayerReports({
        reportedId,
        reportIds,
        outcome: 'handled',
        closedBy: 'admin',
        now: at(5),
      });
    assert.deepEqual(await close([reports[1]!.id], 'carol'), {
      ok: false,
      error: 'reports_not_open',
    });
    assert.equal((await close([reports[1]!.id])).ok, true);
    assert.deepEqual(await close([reports[1]!.id]), { ok: false, error: 'reports_not_open' });
    assert.deepEqual(await openIds(), [reports[0]!.id]);
    const closed = (await listPlayerReports('closed')).reports;
    assert.deepEqual(
      closed.map((r) => [r.id, r.status, r.closedByHandle, r.closedAt?.getTime()]),
      [[reports[1]!.id, 'handled', 'admin', at(5).getTime()]],
    );
  });

  test('a mark refunds, closes the reports named and leaves later ones open', async () => {
    await seedUsers('alice', 'bob', 'carol', 'admin');
    await seedGames('g1', 'g2');
    await file('alice', 'bob', 'cheat');
    const seen = await openIds();
    await file('carol', 'bob', 'cheat');
    assert.deepEqual(await previewFairPlayMark('bob'), { alreadyMarked: false, refunds: 2 });
    assert.equal((await markState()).marked, false, 'a preview writes nothing');
    assert.equal(await previewFairPlayMark('nobody'), null);

    const mark = (reportIds: string[], expectedRefunds: number) =>
      markFromPlayerReports({
        reportedId: 'bob',
        reportIds,
        expectedRefunds,
        closedBy: 'admin',
        now,
      });
    assert.deepEqual(await mark(seen, 2), {
      ok: true,
      closed: 1,
      refunds: 2,
      alreadyMarked: false,
    });
    const after = await markState();
    assert.equal(after.marked, true);
    assert.equal(after.refunds, 2);
    assert.ok(after.carol > 1500);
    const rest = await openIds();
    assert.equal(rest.length, 1);

    // Already marked: the reports still close, and nothing is refunded twice.
    assert.deepEqual(await previewFairPlayMark('bob'), { alreadyMarked: true, refunds: 0 });
    assert.deepEqual(await mark(rest, 0), {
      ok: true,
      closed: 1,
      refunds: 0,
      alreadyMarked: true,
    });
    assert.deepEqual(await markState(), after);
    assert.deepEqual(await mark(rest, 0), { ok: false, error: 'reports_not_open' });
  });

  test('a mark that fails or no longer matches the confirmed count changes nothing', async () => {
    await seedUsers('alice', 'bob', 'carol');
    await seedGames('g1', 'g2');
    await file('alice', 'bob', 'cheat');
    const reportIds = await openIds();
    const before = await markState();
    const mark = (expectedRefunds: number) =>
      markFromPlayerReports({ reportedId: 'bob', reportIds, expectedRefunds, closedBy: null, now });

    // The mark and its refunds were already written when the count is compared.
    assert.deepEqual(await mark(1), { ok: false, error: 'refunds_changed', refunds: 2 });
    assert.deepEqual(await markState(), before);
    assert.deepEqual(await openIds(), reportIds);

    // The reports were already closed when the refund write fails.
    await getPool().query(`CREATE FUNCTION planted_failure() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'planted refund failure'; END $$`);
    await getPool().query(`CREATE TRIGGER planted BEFORE INSERT ON fair_play_refunds
      FOR EACH ROW EXECUTE FUNCTION planted_failure()`);
    try {
      await assert.rejects(mark(2), /planted refund failure/);
    } finally {
      await getPool().query('DROP TRIGGER planted ON fair_play_refunds');
      await getPool().query('DROP FUNCTION planted_failure()');
    }
    assert.deepEqual(await markState(), before);
    assert.deepEqual(await openIds(), reportIds);
    assert.equal((await mark(2)).ok, true);
  });

  test('two admins deciding at once: one outcome stands', async () => {
    await seedUsers('alice', 'bob', 'carol');
    await seedGames('g1');
    await file('alice', 'bob', 'cheat');
    const reportIds = await openIds();
    const base = { reportedId: 'bob', reportIds, closedBy: null, now };
    const [dismissed, marked] = await Promise.all([
      closePlayerReports({ ...base, outcome: 'dismissed' }),
      markFromPlayerReports({ ...base, expectedRefunds: 1 }),
    ]);
    assert.notEqual(dismissed.ok, marked.ok);
    assert.equal((await markState()).marked, marked.ok);
  });

  test('a closed or removed account breaks neither the queue nor the removal', async () => {
    await seedUsers('alice', 'bob', 'carol');
    await file('alice', 'bob');
    await file('alice', 'carol');
    for (const id of ['alice', 'bob']) {
      const closed = await closeUserAccount(
        id,
        {
          closedEmailHash: `hash-${id}`,
          closedHandle: `closed-${id}`,
          placeholderEmail: `closed-${id}@example.com`,
        },
        now,
      );
      assert.equal(closed.ok, true);
    }
    assert.deepEqual(
      (await listPlayerReports('open')).reports
        .map((r) => [r.reporterHandle, r.reportedHandle])
        .sort(),
      [
        ['closed-alice', 'carol'],
        ['closed-alice', 'closed-bob'],
      ],
    );
    await getPool().query("DELETE FROM users WHERE id = 'alice'");
    assert.deepEqual(
      (await listPlayerReports('open')).reports.map((r) => r.reporterHandle),
      [null, null],
    );
    await getPool().query("DELETE FROM users WHERE id = 'bob'");
    const { reports, total } = await listPlayerReports('open');
    assert.deepEqual([total, reports.map((r) => r.reportedHandle)], [1, ['carol']]);
  });

  test('over HTTP: signed out, player and admin each get only their own side', async () => {
    await seedUsers('alice', 'bob', 'carol', 'admin');
    await seedGames('g1');
    await getPool().query("UPDATE users SET account_role = 'admin' WHERE id = 'admin'");
    const cookies: Record<string, string> = {};
    for (const id of ['alice', 'bob', 'carol', 'admin']) cookies[id] = await sessionCookie(id);
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const body = {
        username: 'bob',
        reason: 'cheat',
        details: 'https://mistboard.com/xiangqi/game/g1',
      };
      assert.equal((await call('POST', '/api/reports', null, body)).status, 401);
      assert.equal((await call('GET', '/api/reports/target?username=bob', null)).status, 401);
      const target = await call('GET', '/api/reports/target?username=bob', cookies.alice!);
      assert.deepEqual(target.json, { player: { handle: 'bob' }, blocked: false });
      assert.equal((await call('POST', '/api/reports', cookies.alice!, body)).status, 200);
      // Someone else's report is invisible to a second reporter.
      const second = await call('POST', '/api/reports', cookies.carol!, body);
      assert.deepEqual([second.status, second.json], [200, { ok: true }]);
      const repeat = await call('POST', '/api/reports', cookies.alice!, body);
      assert.deepEqual([repeat.status, repeat.json], [409, { error: 'already_reported' }]);

      const adminCalls = [
        ['GET', '/api/admin/reports'],
        ['GET', '/api/admin/reports?status=closed'],
        ['GET', '/api/admin/reports/bob/mark'],
        ['POST', '/api/admin/reports/bob/mark'],
        ['POST', '/api/admin/reports/bob/close'],
      ] as const;
      for (const cookie of [null, cookies.alice!, cookies.bob!]) {
        for (const [method, path] of adminCalls) {
          const refused = await call(method, path, cookie, {});
          assert.deepEqual([refused.status, refused.json], [403, { error: 'admin_required' }]);
        }
      }

      const queue = await call('GET', '/api/admin/reports', cookies.admin!);
      const players = queue.json.players as { playerId: string; reports: { id: string }[] }[];
      assert.deepEqual([queue.json.total, players.length], [2, 1]);
      const marked = await call('POST', '/api/admin/reports/bob/mark', cookies.admin!, {
        reportIds: players[0]!.reports.map((r) => r.id),
        expectedRefunds: 1,
      });
      assert.deepEqual(
        [marked.status, marked.json],
        [200, { closed: 2, refunds: 1, alreadyMarked: false }],
      );
      const history = await call('GET', '/api/admin/reports?status=closed', cookies.admin!);
      const closed = history.json.reports as { status: string; closedByHandle: string }[];
      assert.deepEqual(
        closed.map((r) => [r.status, r.closedByHandle]),
        [
          ['marked', 'admin'],
          ['marked', 'admin'],
        ],
      );
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
    }
  });
});

async function sessionCookie(userId: string): Promise<string> {
  const token = `tok_${userId}`;
  await createAccountSession({
    id: `sess_${userId}`,
    userId,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  return `mistboard_session=sess_${userId}.${token}`;
}

async function call(
  method: string,
  path: string,
  cookie: string | null,
  body?: Record<string, unknown>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const request = {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    async *[Symbol.asyncIterator]() {
      if (body) yield Buffer.from(JSON.stringify(body));
    },
  } as unknown as IncomingMessage;
  const captured = { status: 0, body: '' };
  const response = {
    writeHead(status: number) {
      captured.status = status;
      return response;
    },
    end(chunk?: string) {
      captured.body += chunk ?? '';
      return response;
    },
  } as unknown as ServerResponse;
  const url = new URL(path, 'http://test.local');
  assert.equal(await tryHandle({}, request, response, url.pathname, url), true);
  return { status: captured.status, json: JSON.parse(captured.body) };
}
