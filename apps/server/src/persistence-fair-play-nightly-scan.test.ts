import { randomUUID } from 'node:crypto';
import {
  applyStandardXiangqiMove,
  createInitialStandardXiangqiState,
  getStandardXiangqiLegalMoves,
} from '@mistboard/game';
import { runFairPlayNightlyScan } from './fair-play-nightly-scan.js';
import { getPool } from './persistence-db.js';
import { loadScanPuzzlePace, loadScanSeats } from './persistence-fair-play-nightly-scan.js';
import { createScanReport, listPlayerReports } from './persistence-player-reports.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';

const NOW = new Date();
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const deps = {
  loadSeats: loadScanSeats,
  loadPuzzlePace: loadScanPuzzlePace,
  fileReport: createScanReport,
};

const clock = (active: string | null, since: number | null) => ({
  activeColor: active,
  incrementMs: 0,
  initialMs: 600_000,
  remainingMs: { red: 600_000, black: 600_000 },
  runningSince: since,
});

/** A legal xiangqi game of `plies` moves: red's moves take `redMs(i)`, black's
 * 3 s, then black resigns. */
function timedLog(roomId: string, plies: number, redMs: (ply: number) => number): unknown[] {
  let state = createInitialStandardXiangqiState(roomId);
  let at = 0;
  const log: unknown[] = [
    { type: 'room-created', roomId, at: 0, gameSpecId: 'xiangqi' },
    { type: 'clock-started', roomId, at: 0, clock: clock(null, null) },
  ];
  for (let ply = 0; ply < plies; ply += 1) {
    const legal = getStandardXiangqiLegalMoves(state);
    assert.ok(legal.length > 0, `ply ${ply} has a legal move`);
    const move = legal[(ply * 7 + 3) % legal.length]!;
    const color = ply % 2 === 0 ? 'red' : 'black';
    at += color === 'red' ? redMs(ply) : 3000;
    log.push({ type: 'move-played', roomId, at, color, move });
    state = applyStandardXiangqiMove(state, move);
    if (state.status.type !== 'playing') throw new Error(`game ended at ply ${ply}`);
  }
  log.push({ type: 'seat-resigned', roomId, at: at + 1000, color: 'black' });
  return log;
}

async function plantGame(
  id: string,
  opts: {
    account: string;
    startedAt: Date;
    endedAt: Date;
    plies?: number;
    log?: unknown[];
    mode?: string;
    initialMs?: number | null;
  },
) {
  const db = getPool();
  await db.query(
    `INSERT INTO games (room_id, variant, result, termination, ply_count, started_at, ended_at, mode, status, rated, initial_ms, increment_ms)
     VALUES ($1, 'xiangqi', 'red-wins', 'resignation', $2, $3, $4, $5, 'completed', FALSE, $6, 0)`,
    [
      id,
      opts.plies ?? 20,
      opts.startedAt,
      opts.endedAt,
      opts.mode ?? 'pve',
      opts.initialMs === undefined ? 600_000 : opts.initialMs,
    ],
  );
  await db.query(
    `INSERT INTO game_participants (game_id, color, subject_type, subject_id, display_name)
     VALUES ($1, 'red', 'user', $2, 'Player'),
            ($1, 'black', 'engine-version', 'pikafish@1', 'Xiangqi bot L5')`,
    [id, opts.account],
  );
  for (const [seq, event] of (opts.log ?? []).entries()) {
    await db.query(
      'INSERT INTO events (room_id, seq, type, payload) VALUES ($1, $2, $3, $4::jsonb)',
      [id, seq, (event as { type: string }).type, JSON.stringify(event)],
    );
  }
}

async function plantSolves(account: string, count: number, seconds: number) {
  for (let i = 0; i < count; i += 1) {
    const viewed = minutesAgo(60 + i);
    await getPool().query(
      `INSERT INTO puzzle_quality_sessions
         (puzzle_id, session_id, variant, viewed_at, started_at, completed_at, outcome, user_id)
       VALUES ('fpn-puzzle', $1, 'xiangqi', $2, $2, $3, 'solved', $4)`,
      [randomUUID(), viewed, new Date(viewed.getTime() + seconds * 1000), account],
    );
  }
}

definePersistenceTests('fair-play nightly scan', () => {
  test('files machine-pace play into the reports queue once per account and signal', async () => {
    const db = getPool();
    const accounts = ['fpn_bot', 'fpn_fast', 'fpn_multi', 'fpn_staff', 'fpn_solver', 'fpn_reader'];
    for (const id of accounts) {
      await db.query(
        `INSERT INTO users (id, email, handle, display_name) VALUES ($1, $2, $1, $1)`,
        [id, `${id}@example.test`],
      );
    }
    await db.query(`UPDATE users SET stats_excluded_at = now() WHERE id = 'fpn_staff'`);
    await db.query(`INSERT INTO puzzles (id, variant, title, seq, goal_type, solution_plies, data, source_kind)
      VALUES ('fpn-puzzle', 'xiangqi', 'Scan', 990001, 'mate', 1, '{}', 'mined')`);

    // Machine pace: 120 ms on every move of a 100-ply game.
    await plantGame('fpn_bot_game', {
      account: 'fpn_bot',
      startedAt: minutesAgo(120),
      endedAt: minutesAgo(110),
      plies: 100,
      log: timedLog('fpn_bot_game', 100, () => 120),
    });
    // A fast human: a quick opening and some instant replies, a real think on
    // the rest; median over the line.
    await plantGame('fpn_fast_game', {
      account: 'fpn_fast',
      startedAt: minutesAgo(120),
      endedAt: minutesAgo(100),
      plies: 100,
      log: timedLog('fpn_fast_game', 100, (ply) => (ply < 10 || ply % 6 === 0 ? 150 : 900)),
    });
    // Three games at once, and the same for a stats-excluded account.
    for (const [account, prefix] of [
      ['fpn_multi', 'fpn_m'],
      ['fpn_staff', 'fpn_s'],
    ] as const) {
      for (let i = 0; i < 3; i += 1) {
        await plantGame(`${prefix}${i}`, {
          account,
          startedAt: minutesAgo(90 - i),
          endedAt: minutesAgo(60 - i),
        });
      }
    }
    // Correspondence and untimed games never overlap anything.
    await plantGame('fpn_r0', {
      account: 'fpn_reader',
      startedAt: minutesAgo(300),
      endedAt: minutesAgo(20),
      initialMs: null,
    });
    await plantGame('fpn_r1', {
      account: 'fpn_reader',
      startedAt: minutesAgo(300),
      endedAt: minutesAgo(21),
      initialMs: null,
    });
    await plantGame('fpn_r2', {
      account: 'fpn_reader',
      startedAt: minutesAgo(300),
      endedAt: minutesAgo(22),
      initialMs: null,
    });
    // Games that ended before the window are not read.
    for (let i = 0; i < 3; i += 1) {
      await plantGame(`fpn_old${i}`, {
        account: 'fpn_fast',
        startedAt: minutesAgo(26 * 60 + i),
        endedAt: minutesAgo(25 * 60),
      });
    }
    // Twelve solves a second after opening; the reader solves at a human pace.
    await plantSolves('fpn_solver', 12, 1);
    await plantSolves('fpn_reader', 12, 20);
    await plantSolves('fpn_staff', 12, 1);

    // Both long games replay, so the fast human is judged on its times, not
    // skipped for want of them.
    const read = await loadScanSeats(minutesAgo(24 * 60), NOW, (seats) => {
      return new Set(
        seats
          .filter((seat) => seat.plyCount >= 100)
          .map((seat) => `${seat.gameId}\u0000${seat.color}`),
      );
    });
    const replayed = read.filter((seat) => seat.moves !== null).map((seat) => seat.accountId);
    assert.deepEqual(replayed.sort(), ['fpn_bot', 'fpn_fast']);
    assert.ok(
      read.every((seat) => seat.accountId !== 'fpn_staff' && seat.accountId !== 'fpn_reader'),
    );

    const dry = await runFairPlayNightlyScan(deps, { now: NOW, dryRun: true });
    assert.deepEqual(dry.found, { overlapping_games: 1, fast_moves: 1, fast_puzzles: 1 });
    assert.equal(dry.filed, 0);
    assert.equal((await listPlayerReports('open')).total, 0);

    const first = await runFairPlayNightlyScan(deps, { now: NOW, dryRun: false });
    assert.equal(first.filed, 3);
    const { reports: open } = await listPlayerReports('open');
    assert.deepEqual(
      open
        .map((report) => [report.reportedId, report.signal, report.reason, report.reporterHandle])
        .sort(),
      [
        ['fpn_bot', 'fast_moves', 'cheat', null],
        ['fpn_multi', 'overlapping_games', 'cheat', null],
        ['fpn_solver', 'fast_puzzles', 'cheat', null],
      ],
    );
    const fast = open.find((report) => report.signal === 'fast_moves')!;
    assert.deepEqual(
      fast.games.map((game) => game.id),
      ['fpn_bot_game'],
    );
    assert.match(fast.details, /median think time 120 ms over \d+ of its own moves in 1 game /);
    const multi = open.find((report) => report.signal === 'overlapping_games')!;
    assert.deepEqual(multi.games.map((game) => game.id).sort(), ['fpn_m0', 'fpn_m1', 'fpn_m2']);

    // The next night files nothing new while those reports are open.
    const second = await runFairPlayNightlyScan(deps, { now: NOW, dryRun: false });
    assert.equal(second.filed, 0);
    assert.equal(second.alreadyOpen, 3);
    assert.equal((await listPlayerReports('open')).total, 3);

    // A person's report on the same account is not blocked by the scan's.
    await db.query(
      `INSERT INTO player_reports (id, reporter_id, reported_id, reason, details)
       VALUES ('fpn_person', 'fpn_reader', 'fpn_bot', 'cheat', 'Moves instantly every time.')`,
    );
    // A dismissed scan report mutes that signal for the account for a week.
    await db.query(`UPDATE player_reports SET status = 'dismissed', closed_at = $2 WHERE id = $1`, [
      fast.id,
      new Date(NOW.getTime() - 6 * 86_400_000),
    ]);
    const muted = await runFairPlayNightlyScan(deps, { now: NOW, dryRun: false });
    assert.equal(muted.filed, 0);
    assert.equal(muted.alreadyOpen, 3);
    // Past the week, a later finding files again.
    await db.query(`UPDATE player_reports SET closed_at = $2 WHERE id = $1`, [
      fast.id,
      new Date(NOW.getTime() - 8 * 86_400_000),
    ]);
    const third = await runFairPlayNightlyScan(deps, { now: NOW, dryRun: false });
    assert.equal(third.filed, 1);
    assert.equal(third.alreadyOpen, 2);

    // Nothing else about the accounts changed.
    const flags = await db.query(
      `SELECT count(*)::int AS n FROM users
       WHERE id = ANY($1::text[]) AND (play_disabled_at IS NOT NULL OR fair_play_marked_at IS NOT NULL)`,
      [accounts],
    );
    assert.equal(flags.rows[0].n, 0);
  });
});
