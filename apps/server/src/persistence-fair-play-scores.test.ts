import { duckXiangqiAnalysisKeyInUse } from './duck-xiangqi-engines.js';
import { getPool } from './persistence-db.js';
import {
  finishFairPlayEngine,
  listFairPlayCandidates,
  listFlaggedFairPlayGames,
  listQueuedFairPlayScores,
  loadFairPlayBaseline,
  loadFairPlayEngineInput,
  pruneFairPlayScores,
  readFairPlayCursor,
  upsertFairPlayScore,
  writeFairPlayCursor,
} from './persistence-fair-play-scores.js';
import { loadLatestGameAnalyses } from './persistence-rivalry.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';

const hourAgo = () => new Date(Date.now() - 60 * 60_000);

async function game(
  id: string,
  opts: { mode?: string; status?: string; endedAt?: Date | null; seat?: string | null } = {},
) {
  const db = getPool();
  const status = opts.status ?? 'completed';
  const endedAt = opts.endedAt === undefined ? hourAgo() : opts.endedAt;
  const running = status === 'running';
  await db.query(
    `INSERT INTO games (room_id, variant, result, termination, ply_count, started_at, ended_at, mode, status, rated, initial_ms, increment_ms)
     VALUES ($1, 'xiangqi', $2, $3, 2, $4, $5, $6, $7, FALSE, 180000, 2000)`,
    [
      id,
      running ? null : 'black-wins',
      running ? null : 'resignation',
      new Date(Date.now() - 2 * 60 * 60_000),
      running ? null : endedAt,
      opts.mode ?? 'pve',
      status,
    ],
  );
  if (opts.seat !== null) {
    await db.query(
      `INSERT INTO game_participants (game_id, color, subject_type, subject_id, display_name)
       VALUES ($1, 'white', 'user', $2, 'Player')`,
      [id, opts.seat ?? 'fps_user'],
    );
  }
  await db.query(
    `INSERT INTO game_participants (game_id, color, subject_type, subject_id, display_name)
     VALUES ($1, 'black', 'engine-version', 'pikafish@1', 'Xiangqi bot L5')`,
    [id],
  );
  const events = [
    { type: 'room-created', roomId: id, at: 1, gameSpecId: 'xiangqi' },
    { type: 'move-played', roomId: id, at: 2, color: 'red', move: { from: 'h3', to: 'e3' } },
    { type: 'seat-resigned', roomId: id, at: 3, color: 'red' },
  ];
  for (const [seq, event] of events.entries()) {
    await db.query(
      'INSERT INTO events (room_id, seq, type, payload) VALUES ($1, $2, $3, $4::jsonb)',
      [id, seq, event.type, JSON.stringify(event)],
    );
  }
}

const signals = {
  fastReplies: { value: 0.9, line: 0.5, over: true, samples: 30 },
  flatTimes: { value: 0.1, line: 0.35, over: true, samples: 30 },
};

definePersistenceTests('fair-play scores', () => {
  test('candidates, scores, the engine lane and the flagged list round-trip through Postgres', async () => {
    const db = getPool();
    // game_analysis has no foreign key to games, so the shared TRUNCATE leaves
    // the previous run's rows behind.
    await db.query(`DELETE FROM game_analysis WHERE room_id LIKE 'fps\\_%'`);
    await db.query(
      `INSERT INTO users (id, email, handle, display_name) VALUES ('fps_user', 'fps@example.test', 'fps_user', 'FPS')`,
    );
    await game('fps_a');
    await game('fps_pvp', { mode: 'pvp' });
    await game('fps_running', { status: 'running' });
    await game('fps_fresh', { endedAt: new Date() });
    await game('fps_guest', { seat: null });
    await game('fps_gone', { seat: 'no_such_user' });

    assert.equal(await readFairPlayCursor(), null);
    const start = { endedAt: new Date(Date.now() - 7 * 24 * 60 * 60_000), roomId: '' };
    const first = await listFairPlayCandidates(start, 50);
    // Bot games only, finished and settled; a guest or vanished account has no seat.
    assert.deepEqual(
      first.seats.map((seat) => seat.gameId),
      ['fps_a'],
    );
    const seat = first.seats[0]!;
    assert.equal(seat.color, 'white');
    assert.equal(seat.accountId, 'fps_user');
    assert.equal(seat.timeClass, 'blitz');
    assert.ok(seat.moves, 'the event log replays');
    assert.ok(first.lastRead);
    await writeFairPlayCursor(first.lastRead);
    assert.deepEqual(await readFairPlayCursor(), first.lastRead);
    assert.deepEqual((await listFairPlayCandidates(first.lastRead, 50)).seats, []);

    await upsertFairPlayScore({
      gameId: 'fps_a',
      color: 'white',
      accountId: 'fps_user',
      mode: 'pve',
      variant: 'xiangqi',
      timeClass: 'blitz',
      endedAt: seat.endedAt,
      scorerVersion: 1,
      signals,
      signalsOver: 2,
      flagged: true,
      medianMs: 250,
      timedMoves: 30,
      engineStatus: 'queued',
    });
    // The game's own score is never its baseline.
    assert.deepEqual(await loadFairPlayBaseline(seat), []);
    const later = { ...seat, gameId: 'later', endedAt: new Date() };
    assert.deepEqual(await loadFairPlayBaseline(later), [{ medianMs: 250, timedMoves: 30 }]);
    // A game too short to be scored itself never feeds a baseline.
    await db.query(`UPDATE fair_play_game_scores SET timed_moves = 12 WHERE game_id = 'fps_a'`);
    assert.deepEqual(await loadFairPlayBaseline(later), []);
    await db.query(`UPDATE fair_play_game_scores SET timed_moves = 30 WHERE game_id = 'fps_a'`);

    const [queued] = await listQueuedFairPlayScores(10);
    assert.equal(queued!.gameId, 'fps_a');
    const before = await loadFairPlayEngineInput(queued!);
    assert.equal(before.analysis, null);
    await db.query(
      `INSERT INTO game_analysis (room_id, engine_id, depth, plies) VALUES
         ('fps_a', 'pikafish-xiangqi-analysis@6!progress', 12, '[]'::jsonb),
         ('fps_a', 'pikafish-xiangqi-analysis@6', 12, $1::jsonb)`,
      [JSON.stringify([{ ply: 0, cp: 0, mate: null, best: 'h2e2' }])],
    );
    const after = await loadFairPlayEngineInput(queued!);
    assert.equal(after.engineId, 'pikafish-xiangqi-analysis@6');
    assert.equal(after.analysis!.length, 1);

    // Fair play reads a Duck game's turns against one engine, the one in use. A
    // row the other one stored is not passed off as its answer, even when newer.
    const duck = duckXiangqiAnalysisKeyInUse().engineId;
    const superseded = duck.startsWith('misty-')
      ? 'fairy-stockfish-duck-xiangqi-analysis@0.3.1'
      : 'misty-duck-xiangqi-analysis@test';
    const store = (engineId: string, created: string) =>
      db.query(
        `INSERT INTO game_analysis (room_id, engine_id, depth, plies, created_at)
         VALUES ('fps_duck', $1, 8, $2::jsonb, $3::timestamptz)`,
        [engineId, JSON.stringify([{ ply: 0, cp: 0, mate: null, best: 'b3e3@h9' }]), created],
      );
    const duckGame = { ...queued!, gameId: 'fps_duck', variant: 'duck-xiangqi' as const };
    await store(superseded, '2026-12-30T12:00:00Z');
    assert.equal((await loadFairPlayEngineInput(duckGame)).analysis, null);
    assert.equal((await loadLatestGameAnalyses(['fps_duck'])).size, 0);
    await store(duck, '2026-12-29T12:00:00Z');
    assert.equal((await loadFairPlayEngineInput(duckGame)).engineId, duck);
    assert.equal((await loadLatestGameAnalyses(['fps_duck'])).get('fps_duck')?.engineId, duck);

    await finishFairPlayEngine(queued!, {
      signals,
      signalsOver: 2,
      flagged: true,
      engineStatus: 'done',
    });
    assert.deepEqual(await listQueuedFairPlayScores(10), []);

    const flagged = await listFlaggedFairPlayGames(10);
    assert.equal(flagged.length, 1);
    assert.equal(flagged[0]!.handle, 'fps_user');
    assert.equal(flagged[0]!.opponent, 'Xiangqi bot L5');
    assert.equal(flagged[0]!.engineStatus, 'done');
    assert.equal(typeof flagged[0]!.endedAt, 'string');

    // One signal over may never be stored as flagged.
    await assert.rejects(
      db.query(`UPDATE fair_play_game_scores SET signals_over = 1 WHERE game_id = 'fps_a'`),
      /fair_play_game_scores/,
    );

    // Old unflagged rows go; flagged ones stay.
    await db.query(`UPDATE fair_play_game_scores SET scored_at = now() - interval '200 days'`);
    assert.equal(await pruneFairPlayScores(), 0);
    await db.query(`UPDATE fair_play_game_scores SET flagged = FALSE, signals_over = 1`);
    assert.equal(await pruneFairPlayScores(), 1);
  });
});
