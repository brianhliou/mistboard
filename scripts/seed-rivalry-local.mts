#!/usr/bin/env node
// Dev-only local Postgres fixture for the rivalry page (#1428).
//   node --import tsx scripts/seed-rivalry-local.mts
// Two accounts, @rvconan and @rvbo, with 24 counted games between them across
// Xiangqi and Jieqi, at two clocks, with move logs and stored analysis on the
// Xiangqi games, so every card on /@/rvconan/vs/rvbo has enough to show.
// Prints a session cookie for @rvconan (set it on the dev origin to see the
// page as one of the two players). Re-running rewrites the same rows.
// This script only connects to the fixed local QA DB; it never reads env files.
import { createHash } from 'node:crypto';
import { STANDARD_JIEQI_DEAL } from '@mistboard/game';
import pg from 'pg';
import {
  createAccountSession,
  createUser,
  findUserByHandle,
  init,
  recordGameEnd,
  saveGameAnalysis,
} from '../apps/server/src/persistence.js';
import { close } from '../apps/server/src/persistence-db.js';

const DATABASE_URL = 'postgres://mistboard:mistboard@localhost:5435/mistboard';
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.now();

const ACCOUNTS = [
  { id: 'rvseed_conan', handle: 'rvconan', displayName: 'Conan' },
  { id: 'rvseed_bo', handle: 'rvbo', displayName: 'Bo' },
] as const;

// Legal ten-ply Xiangqi openings, so the Openings card and the moment boards
// have real positions.
const OPENINGS: string[][] = [
  ['h3-e3', 'h10-g8', 'h1-g3', 'i10-h10', 'i1-h1', 'b10-c8', 'b1-c3', 'a10-b10', 'a1-b1', 'h8-h4'],
  ['c1-e3', 'h10-g8', 'b1-a3', 'g10-e8', 'h1-g3', 'b10-c8', 'a1-b1', 'a10-b10', 'g4-g5', 'c7-c6'],
  ['b1-c3', 'h10-g8', 'c4-c5', 'g7-g6', 'h1-g3', 'b10-c8', 'a1-b1', 'a10-b10', 'b3-b7', 'h8-i8'],
  ['c4-c5', 'g7-g6', 'b1-c3', 'h10-g8', 'h3-e3', 'b10-c8', 'h1-g3', 'i10-h10', 'i1-h1', 'a10-a9'],
];

type Seat = 'red' | 'black';
type Result = 'red-wins' | 'black-wins' | 'draw';
type SeedGame = {
  variant: 'xiangqi' | 'jieqi';
  conan: Seat;
  winner: 'conan' | 'bo' | 'draw';
  clock: 'blitz' | 'rapid';
  daysAgo: number;
  opening?: number;
  // Red's eval, centipawns, at each ply: a steady game or one that swings.
  // Odd plies follow Red's move, even plies Black's, so each drop lands on
  // the move of the player who made it.
  swing?: 'steady' | 'conan-blunders' | 'bo-blunders' | 'comeback';
};

// Conan wins the long games and Bo the fast ones, so the headline and the
// Clock card have something to say.
const GAMES: SeedGame[] = [];
for (let i = 0; i < 14; i += 1) {
  const clock = i % 2 === 0 ? 'rapid' : 'blitz';
  const winner =
    i === 6 ? 'draw' : clock === 'rapid' ? (i === 10 ? 'bo' : 'conan') : i === 3 ? 'conan' : 'bo';
  GAMES.push({
    variant: 'xiangqi',
    conan: i % 2 === 0 ? 'red' : 'black',
    winner,
    clock,
    daysAgo: 60 - i * 4,
    // Conan opens with the central cannon whenever he has Red, so one opening
    // has the five games its card needs.
    opening: i % 2 === 0 ? 0 : 1 + (i % 3),
    swing: i === 4 ? 'comeback' : i === 9 ? 'conan-blunders' : i === 12 ? 'bo-blunders' : 'steady',
  });
}
for (let i = 0; i < 10; i += 1) {
  GAMES.push({
    variant: 'jieqi',
    conan: i % 2 === 0 ? 'black' : 'red',
    winner: i === 5 ? 'draw' : i % 3 === 0 ? 'bo' : 'conan',
    clock: i % 2 === 0 ? 'blitz' : 'rapid',
    daysAgo: 58 - i * 5,
  });
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function moveEvents(roomId: string, moves: string[]): unknown[] {
  return moves.map((move, index) => {
    const [from, to] = move.split('-');
    return {
      type: 'move-played',
      at: 10 + index,
      roomId,
      color: index % 2 === 0 ? 'red' : 'black',
      move: { from, to },
    };
  });
}

function evalCurve(swing: SeedGame['swing'], conanIsRed: boolean, plies: number): number[] {
  // Positive is good for Conan; flipped to Red's view at the end.
  const conanCp = Array.from({ length: plies + 1 }, (_, ply) => {
    switch (swing) {
      case 'conan-blunders':
        return ply < 6 ? 40 : -450;
      case 'bo-blunders':
        return ply < 6 ? -20 : 520;
      case 'comeback':
        // Climbs back a step at a time, so the game's own biggest drop stays
        // smaller than the swing game's and it is free to be the comeback.
        return ply < 5 ? 30 : ply < 8 ? -380 : [-100, 100, 300][ply - 8]!;
      default:
        return 20 + ply * 3;
    }
  });
  return conanCp.map((cp) => (conanIsRed ? cp : -cp));
}

async function main(): Promise<void> {
  init(DATABASE_URL);
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    for (const account of ACCOUNTS) {
      if (await findUserByHandle(account.handle)) continue;
      await createUser({
        id: account.id,
        email: `${account.handle}@example.com`,
        emailVerifiedAt: new Date(NOW - 90 * DAY_MS),
        handle: account.handle,
        displayName: account.displayName,
        now: new Date(NOW - 90 * DAY_MS),
      });
    }
    const conanId = ACCOUNTS[0].id;
    const boId = ACCOUNTS[1].id;
    for (const [index, game] of GAMES.entries()) {
      const prefix = game.variant === 'xiangqi' ? 'xq' : 'jq';
      const roomId = `${prefix}_rvseed_${index}`;
      const moves =
        game.variant === 'xiangqi' ? OPENINGS[game.opening ?? 0]! : ['b3-b10', 'a10-b10'];
      const plyCount = moves.length;
      const loser: Seat | null =
        game.winner === 'draw'
          ? null
          : game.winner === 'conan'
            ? game.conan === 'red'
              ? 'black'
              : 'red'
            : game.conan;
      const result: Result = loser === null ? 'draw' : loser === 'red' ? 'black-wins' : 'red-wins';
      const startedAt = new Date(NOW - game.daysAgo * DAY_MS);
      const [initialMs, incrementMs] = game.clock === 'blitz' ? [180_000, 2_000] : [600_000, 5_000];
      const seat = (color: Seat) => {
        const userId = (color === game.conan) === true ? conanId : boId;
        return {
          color,
          displayName: userId === conanId ? 'Conan' : 'Bo',
          subjectType: 'user' as const,
          subjectId: userId,
          visibility: 'public' as const,
        };
      };
      // recordGameEnd keeps an existing row, so a re-run replaces this seed's own row.
      await client.query('DELETE FROM games WHERE room_id = $1', [roomId]);
      await recordGameEnd(roomId, {
        variant: game.variant,
        mode: 'pvp',
        result,
        termination: result === 'draw' ? 'draw' : 'resignation',
        plyCount,
        startedAt,
        endedAt: new Date(startedAt.getTime() + 12 * 60_000),
        whiteClient: 'browser-a',
        blackClient: 'browser-b',
        whiteName: null,
        blackName: null,
        corpusId: null,
        visibility: 'public',
        initialMs,
        incrementMs,
        participants: [seat('red'), seat('black')],
      } as Parameters<typeof recordGameEnd>[1]);

      const events: unknown[] = [
        {
          type: 'room-created',
          at: 1,
          roomId,
          gameSpecId: game.variant,
          ...(game.variant === 'jieqi' ? { setup: STANDARD_JIEQI_DEAL } : {}),
        },
        { type: 'seat-assigned', at: 2, roomId, clientId: 'r', seat: 'red' },
        { type: 'seat-assigned', at: 3, roomId, clientId: 'b', seat: 'black' },
        ...moveEvents(roomId, moves),
        // A draw's log just stops: the boards read only the moves.
        ...(loser ? [{ type: 'seat-resigned', at: 40, roomId, color: loser }] : []),
      ];
      await client.query('DELETE FROM events WHERE room_id = $1', [roomId]);
      for (const [seq, event] of events.entries()) {
        await client.query(
          'INSERT INTO events (room_id, seq, type, payload) VALUES ($1, $2, $3, $4::jsonb)',
          [roomId, seq, (event as { type: string }).type, JSON.stringify(event)],
        );
      }
      if (game.variant === 'xiangqi') {
        const curve = evalCurve(game.swing, game.conan === 'red', plyCount);
        await client.query('DELETE FROM game_analysis WHERE room_id = $1', [roomId]);
        await saveGameAnalysis(
          roomId,
          'fairy-stockfish-xiangqi-analysis@1',
          16,
          curve.map((cp, ply) => ({ ply, cp, mate: null, best: null })) as never,
        );
      }
    }

    const sessionId = 'sess_rvseed_conan';
    const token = 'tok_rvseed_conan_local_only';
    await client.query('DELETE FROM account_sessions WHERE id = $1', [sessionId]);
    await createAccountSession({
      id: sessionId,
      userId: conanId,
      tokenHash: sha256(token),
      expiresAt: new Date(NOW + 7 * DAY_MS),
    });
    console.log(`seeded ${GAMES.length} games: /@/rvconan/vs/rvbo`);
    console.log(`signed in as @rvconan: mistboard_session=${sessionId}.${token}`);
  } finally {
    await client.end();
    await close();
  }
}

await main();
