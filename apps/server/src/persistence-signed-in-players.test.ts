import { createUser } from './persistence-accounts.js';
import { getPool } from './persistence-db.js';
import { getWeeklySignedInPlayers } from './persistence-sessions.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';

// #1323 counts signed-in players per week beside guest browsers. Fixtures sit
// in November 2026, after the stats launch date, with "now" a Monday so every
// week is whole.
const NOW = new Date('2026-11-23T00:00:00Z');
const OTHER = 'other-browser-0002';
const THIRD = 'third-browser-0003';

type Seat = {
  color: 'white' | 'black';
  subjectType: 'guest' | 'user' | 'engine-version';
  subjectId: string;
};

async function insertGame(input: {
  roomId: string;
  endedAt: string;
  mode?: 'pvp' | 'pve';
  seats: Seat[];
}): Promise<void> {
  await getPool().query(
    `INSERT INTO games
       (room_id, variant, mode, status, rated, result, termination, ply_count, started_at, ended_at)
     VALUES ($1, 'jieqi', $2, 'completed', false, 'white-wins', 'checkmate', 30,
             $3::timestamptz - interval '10 minutes', $3::timestamptz)`,
    [input.roomId, input.mode ?? 'pvp', input.endedAt],
  );
  for (const seat of input.seats) {
    await getPool().query(
      `INSERT INTO game_participants (game_id, color, subject_type, subject_id, display_name)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        input.roomId,
        seat.color,
        seat.subjectType,
        seat.subjectId,
        seat.subjectType === 'guest' ? 'Guest' : seat.subjectId,
      ],
    );
  }
}

async function newAccount(id: string): Promise<void> {
  await createUser({
    id,
    email: `${id}@example.com`,
    emailVerifiedAt: NOW,
    handle: `${id}-h`,
    displayName: `${id}-h`,
    now: NOW,
  });
}

definePersistenceTests('weekly signed-in players', () => {
  test('weekly signed-in players counts counted accounts beside guest browsers', async () => {
    await newAccount('week-player-a');
    await newAccount('week-player-b');
    await newAccount('week-operator');
    await getPool().query(`UPDATE users SET stats_excluded_at = $2 WHERE id = $1`, [
      'week-operator',
      NOW,
    ]);
    // Week of 11-16: a plays twice and b once, signed in; three guest browsers.
    await insertGame({
      roomId: 'week-1',
      endedAt: '2026-11-17T12:00:00Z',
      seats: [
        { color: 'white', subjectType: 'user', subjectId: 'week-player-a' },
        { color: 'black', subjectType: 'guest', subjectId: OTHER },
      ],
    });
    await insertGame({
      roomId: 'week-2',
      endedAt: '2026-11-18T12:00:00Z',
      seats: [
        { color: 'white', subjectType: 'user', subjectId: 'week-player-a' },
        { color: 'black', subjectType: 'user', subjectId: 'week-player-b' },
      ],
    });
    await insertGame({
      roomId: 'week-3',
      endedAt: '2026-11-19T12:00:00Z',
      mode: 'pve',
      seats: [
        { color: 'white', subjectType: 'guest', subjectId: THIRD },
        { color: 'black', subjectType: 'engine-version', subjectId: 'carry-engine' },
      ],
    });
    // An operator's game: the operator is not counted, the guest it played is.
    await insertGame({
      roomId: 'week-4',
      endedAt: '2026-11-20T12:00:00Z',
      seats: [
        { color: 'white', subjectType: 'user', subjectId: 'week-operator' },
        { color: 'black', subjectType: 'guest', subjectId: 'week-browser-x01' },
      ],
    });
    // Week of 11-09: b once against a bot.
    await insertGame({
      roomId: 'week-5',
      endedAt: '2026-11-10T12:00:00Z',
      mode: 'pve',
      seats: [
        { color: 'white', subjectType: 'user', subjectId: 'week-player-b' },
        { color: 'black', subjectType: 'engine-version', subjectId: 'carry-engine' },
      ],
    });

    const weeks = await getWeeklySignedInPlayers({ now: NOW, weeks: 3 });
    assert.deepEqual(weeks, [
      {
        weekStart: '2026-11-09',
        signedInPlayers: 1,
        guestBrowsers: 0,
        signedInShare: 100,
        complete: true,
      },
      {
        weekStart: '2026-11-16',
        signedInPlayers: 2,
        guestBrowsers: 3,
        signedInShare: 40,
        complete: true,
      },
      {
        weekStart: '2026-11-23',
        signedInPlayers: 0,
        guestBrowsers: 0,
        signedInShare: null,
        complete: false,
      },
    ]);
  });
});
