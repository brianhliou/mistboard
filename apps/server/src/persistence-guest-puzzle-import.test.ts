import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createAccountSession, createUser } from './persistence.js';
import { getAdminMetrics } from './persistence-admin-metrics.js';
import { getPool } from './persistence-db.js';
import { getUserPuzzleRating, RATED_ATTEMPTS_PER_HOUR } from './persistence-puzzle-ratings.js';
import { assert, definePersistenceTests, sha256, test } from './persistence-test-support.js';
import { newPlayerPuzzleRating } from './puzzle-rating.js';
import { getPuzzleStore, type StoredPuzzle } from './puzzle-store.js';
import type { HttpApiContext } from './routes/lib.js';
import { tryHandle } from './routes/puzzles.js';

const DEVICE = 'guest-browser-1';
const START = Math.round(newPlayerPuzzleRating().rating);

type Outcome = 'solve' | 'miss' | 'reveal' | 'hint' | 'abandon' | 'open';

// Everything goes through the real routes, so the marker the import depends on
// is the one production writes.
definePersistenceTests('guest puzzle import', () => {
  test('solves and misses from the last day both move a new rating', async () => {
    const [a, b, c, d] = await xiangqi(4);
    await guestPlays(a, 'solve', { minutesAgo: 60 });
    await guestPlays(b, 'miss', { minutesAgo: 50 });
    const cookie = await account('newcomer');
    assert.deepEqual(await importGuest(cookie), { solved: 1, missed: 1 });

    const rows = await attempts('newcomer');
    assert.deepEqual(
      rows.map((row) => [row.puzzle_id, row.solved, row.rated]),
      [
        [a.id, true, true],
        [b.id, false, true],
      ],
    );
    // Applied in order, each from where the last one left off.
    assert.equal(rows[0]!.user_rating_before, START);
    assert.ok(rows[0]!.user_rating_after > START, 'the solve raises it');
    assert.equal(rows[1]!.user_rating_before, rows[0]!.user_rating_after);
    assert.ok(rows[1]!.user_rating_after < rows[1]!.user_rating_before, 'the miss lowers it');
    const rating = await getUserPuzzleRating('newcomer', 'xiangqi');
    assert.equal(rating?.rating, rows[1]!.user_rating_after);
    assert.deepEqual([rating?.attempts, rating?.solved], [2, 1]);
    // Booked at the time it was played, not the time it was imported.
    assert.ok(Math.abs(rows[0]!.minutes_ago - 60) < 2, `${rows[0]!.minutes_ago}`);

    // The account has a rating now, so later guest play adds nothing.
    await guestPlays(c, 'solve', { minutesAgo: 5 });
    await guestPlays(d, 'miss', { minutesAgo: 4 });
    assert.deepEqual(await importGuest(cookie), { solved: 0, missed: 0 });
  });

  test('hints and reveals are misses, and an unanswered puzzle is not booked', async () => {
    const [hinted, revealed, left, opened, missedThenLeft] = await xiangqi(5);
    await guestPlays(hinted, 'hint', { minutesAgo: 50 });
    await guestPlays(revealed, 'reveal', { minutesAgo: 40 });
    await guestPlays(left, 'abandon', { minutesAgo: 30 });
    await guestPlays(opened, 'open', { minutesAgo: 20 });
    // A signed-in player is booked the miss at the wrong move, whatever follows.
    await guestPlays(missedThenLeft, 'miss', { minutesAgo: 10, thenLeave: true });
    const cookie = await account('helped');
    assert.deepEqual(await importGuest(cookie), { solved: 0, missed: 3 });
    assert.deepEqual(
      (await attempts('helped')).map((row) => row.puzzle_id),
      [hinted.id, revealed.id, missedThenLeft.id],
    );
  });

  test('only the first outcome on a puzzle counts', async () => {
    const [retried, old] = await xiangqi(2);
    await guestPlays(retried, 'miss', { minutesAgo: 60 });
    await guestPlays(retried, 'solve', { minutesAgo: 30 });
    // Missed two days ago, solved today: today's solve is not a first try.
    await guestPlays(old, 'miss', { minutesAgo: 60 * 48 });
    await guestPlays(old, 'solve', { minutesAgo: 20 });
    assert.deepEqual(await importGuest(await account('retrier')), { solved: 0, missed: 1 });
  });

  test('puzzles older than a day and other browsers are left alone', async () => {
    const [old, elsewhere] = await xiangqi(2);
    await guestPlays(old, 'solve', { minutesAgo: 60 * 24 + 5 });
    await guestPlays(elsewhere, 'solve', { minutesAgo: 5, device: 'guest-browser-2' });
    assert.deepEqual(await importGuest(await account('late')), { solved: 0, missed: 0 });
    assert.equal((await attempts('late')).length, 0);
    assert.equal(await getUserPuzzleRating('late', 'xiangqi'), null);
  });

  test('outcomes a browser claims for itself are refused and never imported', async () => {
    const [forged, streaked] = await xiangqi(2);
    const sessionId = randomUUID();
    const path = `/api/puzzles/${forged.id}/quality`;
    await call('POST', path, null, { sessionId, event: 'view', deviceId: DEVICE });
    for (const event of ['solve', 'solved', 'wrong', 'hint', 'reveal']) {
      const refused = await call('POST', path, null, { sessionId, event, deviceId: DEVICE });
      assert.deepEqual([refused.status, refused.json], [400, { error: 'invalid_quality_event' }]);
    }
    // A solved row the attempt route never graded (Streak writes these).
    await guestPlays(streaked, 'solve', { minutesAgo: 10 });
    await getPool().query(
      'UPDATE puzzle_quality_sessions SET attempt_rated = NULL WHERE puzzle_id = $1',
      [streaked.id],
    );
    const cookie = await account('forger');
    // Extra fields in the import request itself change nothing.
    const response = await call('POST', '/api/puzzles/guest-import', cookie, {
      deviceId: DEVICE,
      userId: 'someone-else',
      solved: [forged.id],
      outcomes: [{ puzzleId: forged.id, outcome: 'solved' }],
    });
    assert.deepEqual([response.status, response.json], [200, { solved: 0, missed: 0 }]);
    assert.equal((await attempts('forger')).length, 0);
  });

  test('a guest puzzle is claimed once: again, by a second account, or at the same time', async () => {
    const [a, b, c] = await xiangqi(3);
    await guestPlays(a, 'solve', { minutesAgo: 30 });
    await guestPlays(b, 'miss', { minutesAgo: 20 });
    await guestPlays(c, 'solve', { minutesAgo: 10 });
    const first = await account('first');
    const second = await account('second');
    const results = await Promise.all([
      importGuest(first),
      importGuest(second),
      importGuest(first),
      importGuest(second),
    ]);
    const total = results.reduce((sum, result) => sum + result.solved + result.missed, 0);
    assert.equal(total, 3);
    assert.equal((await attempts('first')).length + (await attempts('second')).length, 3);
    assert.deepEqual(await importGuest(first), { solved: 0, missed: 0 });
    assert.deepEqual(await importGuest(second), { solved: 0, missed: 0 });
    const plays = await getPool().query('SELECT plays FROM puzzle_ratings ORDER BY puzzle_id');
    assert.deepEqual(
      plays.rows.map((row) => row.plays),
      [1, 1, 1],
    );
    // The rows still belong to the guest browser, so /metrics counts one player.
    const { rows } = await getPool().query(
      `SELECT count(*)::int AS n FROM puzzle_quality_sessions
       WHERE claimed_at IS NOT NULL AND user_id IS NULL AND device_id = $1`,
      [DEVICE],
    );
    assert.equal(rows[0]!.n, 3);
  });

  test('a solve replayed after another account claimed it is not claimable', async () => {
    const [a] = await xiangqi(1);
    await guestPlays(a, 'solve', { minutesAgo: 30 });
    assert.deepEqual(await importGuest(await account('claimer')), { solved: 1, missed: 0 });
    await guestPlays(a, 'solve', { minutesAgo: 10 });
    assert.deepEqual(await importGuest(await account('follower')), { solved: 0, missed: 0 });
  });

  test('an account with a puzzle rating imports nothing, a voided one included', async () => {
    const [own, guest] = await xiangqi(2);
    const cookie = await account('rated');
    await guestPlays(own, 'solve', { minutesAgo: 90, cookie });
    const before = await getUserPuzzleRating('rated', 'xiangqi');
    assert.equal(before?.attempts, 1);
    await guestPlays(guest, 'solve', { minutesAgo: 10 });
    assert.deepEqual(await importGuest(cookie), { solved: 0, missed: 0 });
    assert.deepEqual(await getUserPuzzleRating('rated', 'xiangqi'), before);
    // account-puzzle-reset voids an attempt by clearing rated and nothing else.
    await getPool().query(
      `UPDATE puzzle_attempts SET rated = false, user_rating_after = user_rating_before + 50
       WHERE user_id = 'rated'`,
    );
    assert.deepEqual(await importGuest(cookie), { solved: 0, missed: 0 });
    // Unclaimed, so an account that can use it still may.
    assert.deepEqual(await importGuest(await account('other')), { solved: 1, missed: 0 });
  });

  test('each variant is judged on its own', async () => {
    const [own, guest] = await xiangqi(2);
    const jungle = (await getPuzzleStore()).puzzles.find((puzzle) => puzzle.variant === 'jungle')!;
    const cookie = await account('two-games');
    await guestPlays(own, 'solve', { minutesAgo: 90, cookie });
    await guestPlays(guest, 'solve', { minutesAgo: 20 });
    await guestPlays(jungle, 'solve', { minutesAgo: 10 });
    assert.deepEqual(await importGuest(cookie), { solved: 1, missed: 0 });
    assert.equal((await getUserPuzzleRating('two-games', 'jungle'))?.attempts, 1);
    assert.equal((await getUserPuzzleRating('two-games', 'xiangqi'))?.attempts, 1);
  });

  test('play-locked and stats-excluded accounts, and signed-out callers, import nothing', async () => {
    const [a] = await xiangqi(1);
    await guestPlays(a, 'solve', { minutesAgo: 10 });
    const signedOut = await call('POST', '/api/puzzles/guest-import', null, { deviceId: DEVICE });
    assert.equal(signedOut.status, 401);
    for (const column of ['play_disabled_at', 'stats_excluded_at']) {
      const id = column.replaceAll('_', '-');
      const cookie = await account(id);
      await getPool().query(`UPDATE users SET ${column} = now() WHERE id = $1`, [id]);
      assert.deepEqual(await importGuest(cookie), { solved: 0, missed: 0 }, column);
      assert.equal((await attempts(id)).length, 0);
    }
    // Nothing was used up by the refusals.
    assert.deepEqual(await importGuest(await account('open')), { solved: 1, missed: 0 });
  });

  test('the pace rules read each puzzle’s own recorded times', async () => {
    const [fastSolve, fastMiss, slow, casual] = await xiangqi(4);
    await guestPlays(fastSolve, 'solve', { minutesAgo: 40, seconds: 1 });
    await guestPlays(fastMiss, 'miss', { minutesAgo: 30, seconds: 1 });
    await guestPlays(slow, 'solve', { minutesAgo: 20, seconds: 3 });
    await guestPlays(casual, 'solve', { minutesAgo: 10, rated: false });
    const cookie = await account('paced');
    assert.deepEqual(await importGuest(cookie), { solved: 3, missed: 1 });
    assert.deepEqual(
      (await attempts('paced')).map((row) => [row.puzzle_id, row.rated]),
      [
        [fastSolve.id, false],
        [fastMiss.id, true],
        [slow.id, true],
        [casual.id, false],
      ],
    );
  });

  test('the hourly cap counts puzzles by when they were played', async () => {
    // The cap is per account, so any mix of games fills it.
    const puzzles = (await getPuzzleStore()).puzzles.slice(0, RATED_ATTEMPTS_PER_HOUR + 2);
    assert.equal(puzzles.length, RATED_ATTEMPTS_PER_HOUR + 2);
    // One a quarter minute two hours ago, over the cap by one, then one now.
    for (const [index, puzzle] of puzzles.entries()) {
      const last = index === puzzles.length - 1;
      await getPool().query(
        `INSERT INTO puzzle_quality_sessions
           (puzzle_id, session_id, variant, device_id, viewed_at, completed_at, outcome,
            attempt_rated)
         SELECT $1, $2::uuid, $3, $4, t - interval '9 seconds', t, 'solved', true
         FROM (SELECT now() - ($5 * interval '1 second') AS t) AS at`,
        [puzzle.id, randomUUID(), puzzle.variant, DEVICE, last ? 60 : 7200 - index * 15],
      );
    }
    assert.deepEqual(await importGuest(await account('capped')), {
      solved: puzzles.length,
      missed: 0,
    });
    const rows = await attempts('capped');
    assert.deepEqual(
      rows.flatMap((row, index) => (row.rated ? [] : [index])),
      [RATED_ATTEMPTS_PER_HOUR],
    );
  });

  test('importing leaves the puzzle player count alone and answers with counts only', async () => {
    const [a, b] = await xiangqi(2);
    await guestPlays(a, 'solve', { minutesAgo: 10 });
    await guestPlays(b, 'miss', { minutesAgo: 5 });
    const players = async () =>
      (await getAdminMetrics()).weekly.map((week) => [week.puzzlePlayers, week.puzzleSolves]);
    const before = await players();
    const response = await call('POST', '/api/puzzles/guest-import', await account('counted'), {
      deviceId: DEVICE,
    });
    assert.deepEqual(Object.keys(response.json).sort(), ['missed', 'solved']);
    assert.deepEqual(await players(), before);
    assert.ok(before.some(([count]) => count === 1));
  });

  test('a scripted account is rate limited', async () => {
    const cookie = await account('hammer');
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const body = { deviceId: DEVICE };
      statuses.push((await call('POST', '/api/puzzles/guest-import', cookie, body)).status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
  });
});

async function xiangqi(count: number): Promise<StoredPuzzle[]> {
  const puzzles = (await getPuzzleStore()).puzzles.filter((p) => p.variant === 'xiangqi');
  assert.ok(puzzles.length >= count);
  return puzzles.slice(0, count);
}

async function account(id: string): Promise<string> {
  const now = new Date();
  await createUser({
    id,
    email: `${id}@example.com`,
    emailVerifiedAt: now,
    handle: id,
    displayName: id,
    now,
  });
  await createAccountSession({
    id: `sess_${id}`,
    userId: id,
    tokenHash: sha256(`tok_${id}`),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  return `mistboard_session=sess_${id}.tok_${id}`;
}

// One puzzle as the page plays it: opened, answered on the graded routes, then
// moved back to when the test says it happened.
async function guestPlays(
  puzzle: StoredPuzzle,
  outcome: Outcome,
  options: {
    minutesAgo: number;
    seconds?: number;
    device?: string;
    cookie?: string;
    rated?: boolean;
    thenLeave?: boolean;
  },
): Promise<void> {
  const cookie = options.cookie ?? null;
  const qualitySessionId = randomUUID();
  const base = `/api/puzzles/${puzzle.id}`;
  const quality = (event: string) =>
    call('POST', `${base}/quality`, cookie, {
      sessionId: qualitySessionId,
      event,
      deviceId: options.device ?? DEVICE,
    });
  const graded = (route: string, body: Record<string, unknown>) =>
    call('POST', `${base}/${route}`, cookie, {
      qualitySessionId,
      ...(options.rated === undefined ? {} : { rated: options.rated }),
      ...body,
    });
  const age = async (seconds: number, columns: readonly string[]) => {
    await getPool().query(
      `UPDATE puzzle_quality_sessions
       SET ${columns.map((column) => `${column} = ${column} - make_interval(secs => $2)`).join(', ')}
       WHERE session_id = $1::uuid`,
      [qualitySessionId, seconds],
    );
  };
  assert.equal((await quality('view')).status, 204);
  await age(options.seconds ?? 20, ['viewed_at']);
  if (outcome === 'solve') {
    const solved = await graded('attempt', { moves: solverMoves(puzzle) });
    assert.equal((solved.json.attempt as { complete?: boolean }).complete, true);
  } else if (outcome === 'miss') {
    const missed = await graded('attempt', { moves: [{ from: 'a1', to: 'a1' }] });
    assert.equal((missed.json.attempt as { code?: string }).code, 'incorrect-move');
  } else if (outcome === 'hint') {
    await graded('reveal', { mode: 'hint', playedPlyCount: 0 });
    await graded('attempt', { moves: solverMoves(puzzle) });
  } else if (outcome === 'reveal') {
    await graded('reveal', { mode: 'solution' });
  } else if (outcome === 'abandon') {
    await quality('start');
    await quality('abandon');
  }
  if (options.thenLeave) await quality('abandon');
  await age(options.minutesAgo * 60, ['viewed_at', 'completed_at', 'updated_at']);
}

// The line without the scripted replies, as the page submits it.
function solverMoves(puzzle: StoredPuzzle): unknown[] {
  return puzzle.solution.filter((_, ply) => ply % 2 === 0);
}

async function attempts(userId: string) {
  const { rows } = await getPool().query<{
    puzzle_id: string;
    solved: boolean;
    rated: boolean;
    user_rating_before: number;
    user_rating_after: number;
    minutes_ago: number;
  }>(
    `SELECT puzzle_id, solved, rated, user_rating_before, user_rating_after,
            (EXTRACT(epoch FROM (now() - created_at)) / 60)::float8 AS minutes_ago
     FROM puzzle_attempts WHERE user_id = $1 ORDER BY created_at, puzzle_id`,
    [userId],
  );
  return rows;
}

async function importGuest(cookie: string): Promise<{ solved: number; missed: number }> {
  const { status, json } = await call('POST', '/api/puzzles/guest-import', cookie, {
    deviceId: DEVICE,
  });
  assert.equal(status, 200, JSON.stringify(json));
  return json as { solved: number; missed: number };
}

// Each request comes from its own address, so the per-IP limits (shared by the
// whole process) never decide a test; the per-account one is tested above.
let address = 0;

async function call(
  method: string,
  path: string,
  cookie: string | null,
  body: Record<string, unknown>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  address += 1;
  const request = {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    socket: { remoteAddress: `10.1.${address >> 8}.${address & 255}` },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify(body));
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
  assert.equal(await tryHandle({} as HttpApiContext, request, response, url.pathname, url), true);
  return { status: captured.status, json: captured.body ? JSON.parse(captured.body) : {} };
}
