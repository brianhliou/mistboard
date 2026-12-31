// Resetting one account's program-played games (#1458): only the account's
// finished PvE games against bots or engines in the window go, with every row
// keyed to those rooms, backed up first; games with a person or a guest stay;
// a game whose rating moved stops the run; the window's achievements go and
// whatever the remaining games still earn comes back; a second apply for the
// same account and window is refused; the dry run writes nothing.

import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetAccountGames, restoreAccountGames } from './account-games-reset.js';
import { createUser, evaluateAchievements } from './persistence.js';
import { getPool } from './persistence-db.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';

const NOW = new Date('2026-12-01T00:00:00Z');
const SINCE = new Date('2026-12-10T00:00:00Z');
const UNTIL = new Date('2026-12-12T00:00:00Z');
const TARGET = 'u_gracct';
const OTHER = 'u_grother';

type Seat = {
  color: 'red' | 'black';
  subjectType: 'user' | 'guest' | 'bot' | 'engine-version';
  subjectId: string;
  eloAfter?: number;
  botLevel?: number;
};

async function q(text: string, params: unknown[] = []) {
  return getPool().query(text, params);
}

async function seedGame(
  roomId: string,
  opts: {
    mode: 'pvp' | 'pve';
    status?: 'completed' | 'aborted';
    result?: string | null;
    rated?: boolean;
    endedAt: string;
    seats: Seat[];
  },
): Promise<void> {
  const status = opts.status ?? 'completed';
  await q(
    `INSERT INTO games (room_id, variant, result, termination, ply_count, started_at, ended_at,
       mode, status, visibility, rated)
     VALUES ($1, 'xiangqi', $2, 'resignation', 30, $3::timestamptz - interval '10 minutes', $3,
       $4, $5, 'public', $6)`,
    [
      roomId,
      status === 'aborted' ? null : (opts.result ?? 'red-wins'),
      opts.endedAt,
      opts.mode,
      status,
      opts.rated ?? false,
    ],
  );
  for (const seat of opts.seats) {
    await q(
      `INSERT INTO game_participants
         (game_id, color, subject_type, subject_id, display_name, visibility, elo_after, bot_level)
       VALUES ($1, $2, $3, $4, $4, 'public', $5, $6)`,
      [
        roomId,
        seat.color,
        seat.subjectType,
        seat.subjectId,
        seat.eloAfter ?? null,
        seat.botLevel ?? null,
      ],
    );
  }
}

const me: Seat = { color: 'red', subjectType: 'user', subjectId: TARGET };
const bot = (id = 'bot-1', level = 3): Seat => ({
  color: 'black',
  subjectType: 'bot',
  subjectId: id,
  botLevel: level,
});
const hour = (day: string, h: number) => `${day}T${String(h).padStart(2, '0')}:00:00Z`;

async function seedRoomRows(roomId: string): Promise<void> {
  // Some of these tables sit outside the harness's per-test TRUNCATE.
  for (const [table, column] of [
    ['events', 'room_id'],
    ['room_seat_tokens', 'room_id'],
    ['game_analysis', 'room_id'],
    ['room_lifecycle_audit', 'room_id'],
  ] as const) {
    await q(`DELETE FROM ${table} WHERE ${column} = $1`, [roomId]);
  }
  await q(`DELETE FROM chat_lines WHERE room IN ('game:' || $1, 'player:' || $1)`, [roomId]);
  await q(`INSERT INTO events (room_id, seq, type, payload) VALUES ($1, 1, 'move', '{}')`, [
    roomId,
  ]);
  await q(
    `INSERT INTO room_seat_tokens (room_id, seat, client_id, token_hash)
     VALUES ($1, 'red', 'client-1', 'hash-1')`,
    [roomId],
  );
  await q(
    `INSERT INTO game_analysis (room_id, engine_id, depth, plies) VALUES ($1, 'pikafish', 12, '[]')`,
    [roomId],
  );
  for (const room of [`game:${roomId}`, `player:${roomId}`]) {
    await q(`INSERT INTO chat_lines (id, room, body_text) VALUES ($1, $2, 'gg')`, [
      `line-${room}`,
      room,
    ]);
  }
  await q(`INSERT INTO room_lifecycle_audit (room_id, kind) VALUES ($1, 'closed')`, [roomId]);
  await q('INSERT INTO game_favorites (user_id, game_id) VALUES ($1, $2)', [OTHER, roomId]);
}

async function roomRowCounts(roomId: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const [table, where, key] of [
    ['games', 'room_id = $1', roomId],
    ['game_participants', 'game_id = $1', roomId],
    ['events', 'room_id = $1', roomId],
    ['room_seat_tokens', 'room_id = $1', roomId],
    ['game_analysis', 'room_id = $1', roomId],
    ['chat_lines', `room IN ('game:' || $1, 'player:' || $1)`, roomId],
    ['room_lifecycle_audit', 'room_id = $1', roomId],
    ['game_favorites', 'game_id = $1', roomId],
  ] as const) {
    const { rows } = await q(`SELECT COUNT(*)::int AS n FROM ${table} WHERE ${where}`, [key]);
    out[table] = rows[0].n;
  }
  return out;
}

async function awards(userId: string): Promise<Record<string, { at: string; source: string }>> {
  const { rows } = await q(
    `SELECT achievement_id, awarded_at, source_id FROM user_achievements
     WHERE user_id = $1 ORDER BY achievement_id`,
    [userId],
  );
  return Object.fromEntries(
    rows.map((r) => [r.achievement_id, { at: r.awarded_at.toISOString(), source: r.source_id }]),
  );
}

const WINDOW_PVE = [
  ...Array.from({ length: 12 }, (_, i) => `win_${String(i + 1).padStart(2, '0')}`),
  'aborted_1',
  'loss_1',
  'engine_1',
];

async function fixture(): Promise<void> {
  for (const [id, handle] of [
    [TARGET, 'gracct'],
    [OTHER, 'grother'],
  ] as const) {
    await createUser({
      id,
      email: `${handle}@example.com`,
      emailVerifiedAt: NOW,
      handle,
      displayName: handle,
      now: NOW,
    });
  }
  // Before the window: the account's first game, a bot win. Stays.
  await seedGame('pre_1', { mode: 'pve', endedAt: '2026-12-05T10:00:00Z', seats: [me, bot()] });
  // In the window, against programs: twelve wins (wins:10 is reached here),
  // an aborted game, a loss to another bot, and a win over an engine version.
  for (let i = 0; i < 12; i += 1) {
    await seedGame(WINDOW_PVE[i]!, {
      mode: 'pve',
      endedAt: hour('2026-12-10', i + 1),
      seats: [me, bot()],
    });
  }
  await seedGame('aborted_1', {
    mode: 'pve',
    status: 'aborted',
    endedAt: hour('2026-12-10', 14),
    seats: [me, bot()],
  });
  await seedGame('loss_1', {
    mode: 'pve',
    result: 'black-wins',
    endedAt: hour('2026-12-10', 15),
    seats: [me, bot('bot-2', 5)],
  });
  await seedGame('engine_1', {
    mode: 'pve',
    endedAt: hour('2026-12-10', 16),
    seats: [me, { color: 'black', subjectType: 'engine-version', subjectId: 'python-v2-test' }],
  });
  // In the window, with people: a PvP win (the account's first PvP game), a
  // game with a guest, and a PvE-mode room that holds a guest. All stay.
  await seedGame('pvp_in', {
    mode: 'pvp',
    endedAt: hour('2026-12-11', 1),
    seats: [me, { color: 'black', subjectType: 'user', subjectId: OTHER }],
  });
  await seedGame('guest_in', {
    mode: 'pvp',
    endedAt: hour('2026-12-11', 2),
    seats: [me, { color: 'black', subjectType: 'guest', subjectId: 'guest-1' }],
  });
  await seedGame('pveguest_in', {
    mode: 'pve',
    endedAt: hour('2026-12-11', 3),
    seats: [me, { color: 'black', subjectType: 'guest', subjectId: 'guest-2' }],
  });
  // Another account's bot game in the window. Stays.
  await seedGame('other_pve', {
    mode: 'pve',
    endedAt: hour('2026-12-11', 4),
    seats: [{ color: 'red', subjectType: 'user', subjectId: OTHER }, bot()],
  });
  // After the window: eight bot wins.
  for (let i = 1; i <= 8; i += 1) {
    await seedGame(`post_${String(i).padStart(3, '0')}`, {
      mode: 'pve',
      endedAt: hour('2026-12-15', i),
      seats: [me, bot()],
    });
  }
  await seedRoomRows('win_01');
  await seedRoomRows('pvp_in');
  await evaluateAchievements({ userIds: [TARGET, OTHER] });
  // An award after the window that leaned on the removed wins.
  await q(
    `INSERT INTO user_achievements (user_id, achievement_id, awarded_at, source_kind, source_id)
     VALUES ($1, 'wins:50', '2026-12-15T08:00:00Z', 'game', 'post_008')`,
    [TARGET],
  );
}

definePersistenceTests('account games reset (#1458)', () => {
  test('the fixture earns its awards from the window games', async () => {
    await fixture();
    const held = await awards(TARGET);
    assert.equal(held['first-game']?.source, 'pre_1');
    assert.equal(held['first-pvp']?.source, 'pvp_in');
    assert.equal(held['wins:10']?.source, 'win_09');
  });

  test('dry run reports the rooms and the achievement change, and writes nothing', async () => {
    await fixture();
    const snapshot = async () => ({
      games: (await q('SELECT room_id FROM games ORDER BY room_id')).rows,
      awards: (await q('SELECT * FROM user_achievements ORDER BY user_id, achievement_id')).rows,
      events: (await q('SELECT * FROM events ORDER BY room_id, seq')).rows,
    });
    const before = await snapshot();
    const dir = mkdtempSync(join(tmpdir(), 'games-reset-'));
    const report = await resetAccountGames({ user: '@gracct', since: SINCE, until: UNTIL, dir });
    assert.equal(report.applied, false);
    assert.deepEqual(report.rooms.map((r) => r.roomId).sort(), [...WINDOW_PVE].sort());
    assert.deepEqual(report.byResult, { win: 13, aborted: 1, loss: 1 });
    assert.deepEqual(report.byDay, { '2026-12-10': 15 });
    assert.equal(report.byOpponent['bot-1 L3'], 13);
    assert.equal(report.byOpponent['bot-2 L5'], 1);
    assert.equal(report.byOpponent['python-v2-test'], 1);
    assert.equal(report.keptInWindow, 3);
    assert.equal(report.rows.games, 15);
    assert.equal(report.rows.events, 1);
    assert.equal(report.rows.chat_lines, 2);
    const removed = Object.fromEntries(
      report.achievements.removed.map((a) => [a.achievementId, a.reason]),
    );
    assert.deepEqual(removed, {
      'first-pvp': 'window',
      'wins:10': 'removed-room',
      'wins:50': 'no-longer-qualifies',
    });
    const back = Object.fromEntries(
      report.achievements.reAwarded.map((a) => [a.achievementId, a.sourceId]),
    );
    assert.deepEqual(back, { 'first-pvp': 'pvp_in', 'wins:10': 'post_006' });
    assert.deepEqual(report.achievements.otherPending, []);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(readdirSync(dir), []);
  });

  test('apply backs up and removes only the window PvE games, then re-awards', async () => {
    await fixture();
    const otherAwards = await awards(OTHER);
    const dir = mkdtempSync(join(tmpdir(), 'games-reset-'));
    const report = await resetAccountGames({
      user: 'gracct@example.com',
      since: SINCE,
      until: UNTIL,
      apply: true,
      dir,
    });
    assert.equal(report.applied, true);
    assert.equal(report.rooms.length, 15);

    const { rows: left } = await q('SELECT room_id FROM games ORDER BY room_id');
    assert.deepEqual(
      left.map((r) => r.room_id),
      [
        'guest_in',
        'other_pve',
        ...Array.from({ length: 8 }, (_, i) => `post_00${i + 1}`),
        'pre_1',
        'pveguest_in',
        'pvp_in',
      ].sort(),
    );
    assert.deepEqual(await roomRowCounts('win_01'), {
      games: 0,
      game_participants: 0,
      events: 0,
      room_seat_tokens: 0,
      game_analysis: 0,
      chat_lines: 0,
      room_lifecycle_audit: 0,
      game_favorites: 0,
    });
    assert.deepEqual(await roomRowCounts('pvp_in'), {
      games: 1,
      game_participants: 2,
      events: 1,
      room_seat_tokens: 1,
      game_analysis: 1,
      chat_lines: 2,
      room_lifecycle_audit: 1,
      game_favorites: 1,
    });

    // Window awards went; what the remaining games earn came back.
    const held = await awards(TARGET);
    assert.equal(held['first-game']?.source, 'pre_1');
    assert.deepEqual(held['first-pvp'], {
      at: hour('2026-12-11', 1).replace('Z', '.000Z'),
      source: 'pvp_in',
    });
    assert.equal(held['wins:10']?.source, 'post_006');
    assert.equal(held['wins:50'], undefined);
    assert.deepEqual(await awards(OTHER), otherAwards);
    assert.equal(report.after.games, report.before.games - 15);

    // The backup holds every deleted row, written before the delete.
    assert.ok(report.backupPath);
    const backup = JSON.parse(readFileSync(report.backupPath!, 'utf8'));
    assert.equal(backup.tables.games.length, 15);
    assert.equal(backup.tables.game_participants.length, 30);
    assert.equal(backup.tables.events.length, 1);
    assert.equal(backup.tables.room_seat_tokens.length, 1);
    assert.equal(backup.tables.chat_lines.length, 2);
    assert.equal(backup.tables.game_favorites.length, 1);
    assert.deepEqual(
      backup.tables.user_achievements
        .map((r: { achievement_id: string }) => r.achievement_id)
        .sort(),
      ['first-pvp', 'wins:10', 'wins:50'],
    );

    // A second apply for the same account and window is refused.
    await assert.rejects(
      resetAccountGames({ user: '@gracct', since: SINCE, until: UNTIL, apply: true, dir }),
      /already applied/,
    );
  });

  test('a selected game whose rating moved stops the run, dry or applied', async () => {
    await fixture();
    await seedGame('rated_pve', {
      mode: 'pve',
      rated: true,
      endedAt: hour('2026-12-11', 6),
      seats: [{ ...me, eloAfter: 1520 }, bot()],
    });
    const dir = mkdtempSync(join(tmpdir(), 'games-reset-'));
    await assert.rejects(
      resetAccountGames({ user: '@gracct', since: SINCE, until: UNTIL, dir }),
      /moved a rating.*rated_pve/,
    );
    await assert.rejects(
      resetAccountGames({ user: '@gracct', since: SINCE, until: UNTIL, apply: true, dir }),
      /moved a rating/,
    );
    const { rows } = await q('SELECT COUNT(*)::int AS n FROM games');
    assert.equal(rows[0].n, 29);
    assert.deepEqual(readdirSync(dir), []);
  });

  test('an unknown account or a reversed window is refused', async () => {
    await fixture();
    await assert.rejects(
      resetAccountGames({ user: '@nobody', since: SINCE, until: UNTIL }),
      /no account matches/,
    );
    await assert.rejects(
      resetAccountGames({ user: '@gracct', since: UNTIL, until: SINCE }),
      /until must be after since/,
    );
  });

  // Restore (#1481). Rows are compared as JSON, so at the millisecond
  // precision the backup keeps; a column that differs below that is not seen.
  const roomRows = async (roomId: string) => {
    const out: Record<string, unknown> = {};
    for (const [table, where, order] of [
      ['games', 'room_id = $1', 'room_id'],
      ['game_participants', 'game_id = $1', 'color'],
      ['events', 'room_id = $1', 'seq'],
      ['room_seat_tokens', 'room_id = $1', 'seat'],
      ['game_analysis', 'room_id = $1', 'engine_id'],
      ['chat_lines', `room IN ('game:' || $1, 'player:' || $1)`, 'id'],
      ['room_lifecycle_audit', 'room_id = $1', 'kind'],
      ['game_favorites', 'game_id = $1', 'user_id'],
    ] as const) {
      const { rows } = await q(`SELECT * FROM ${table} WHERE ${where} ORDER BY ${order}`, [roomId]);
      out[table] = JSON.parse(JSON.stringify(rows));
    }
    return out;
  };

  const resetFixture = async () => {
    await fixture();
    const dir = mkdtempSync(join(tmpdir(), 'games-reset-'));
    const before = await roomRows('win_01');
    const reset = await resetAccountGames({
      user: 'gracct@example.com',
      since: SINCE,
      until: UNTIL,
      apply: true,
      dir,
    });
    assert.ok(reset.backupPath);
    return { dir, before, backupPath: reset.backupPath as string };
  };

  test('restore puts one room back row for row and leaves the rest removed', async () => {
    const { dir, before, backupPath } = await resetFixture();
    assert.equal((await roomRowCounts('win_01')).games, 0);

    const report = await restoreAccountGames({
      backupPath,
      roomIds: ['win_01'],
      apply: true,
      dir,
    });
    assert.equal(report.applied, true);
    assert.equal(report.userId, TARGET);
    assert.equal(report.rows.games, 1);
    assert.equal(report.rows.game_participants, 2);
    assert.equal(report.rows.chat_lines, 2);
    assert.deepEqual(await roomRows('win_01'), before);
    assert.equal(report.after?.games, report.before.games + 1);
    assert.ok(Array.isArray(report.awarded));

    // Every other window room stays removed.
    const { rows: others } = await q(
      `SELECT room_id FROM games WHERE room_id = ANY($1::text[]) ORDER BY room_id`,
      [['win_02', 'win_12', 'aborted_1', 'loss_1', 'engine_1']],
    );
    assert.deepEqual(others, []);
    assert.equal((await roomRowCounts('win_02')).game_participants, 0);

    const log = readFileSync(join(dir, 'restored.jsonl'), 'utf8').trim().split('\n');
    assert.equal(log.length, 1);
    assert.deepEqual(JSON.parse(log[0]!).roomIds, ['win_01']);

    // Planted failure: a second restore of the same room is refused.
    await assert.rejects(
      restoreAccountGames({ backupPath, roomIds: ['win_01'], apply: true, dir }),
      /already present: win_01/,
    );
    assert.deepEqual(await roomRows('win_01'), before);
  });

  test('restore dry run writes nothing, and a room outside the backup is refused', async () => {
    const { dir, backupPath } = await resetFixture();
    const report = await restoreAccountGames({ backupPath, roomIds: ['win_01'], dir });
    assert.equal(report.applied, false);
    assert.equal(report.rows.games, 1);
    assert.equal(report.rows.events, 1);
    assert.equal(report.awarded, undefined);
    assert.deepEqual(await roomRowCounts('win_01'), {
      games: 0,
      game_participants: 0,
      events: 0,
      room_seat_tokens: 0,
      game_analysis: 0,
      chat_lines: 0,
      room_lifecycle_audit: 0,
      game_favorites: 0,
    });
    assert.equal(readdirSync(dir).includes('restored.jsonl'), false);

    // Planted failures: pvp_in was never removed, so it is not in the backup;
    // one bad id stops the whole run, the good room included.
    for (const apply of [false, true]) {
      await assert.rejects(
        restoreAccountGames({ backupPath, roomIds: ['win_01', 'pvp_in'], apply, dir }),
        /not in this backup: pvp_in/,
      );
    }
    assert.equal((await roomRowCounts('win_01')).games, 0);
    await assert.rejects(
      restoreAccountGames({ backupPath, roomIds: [], dir }),
      /at least one room/,
    );
  });
});
