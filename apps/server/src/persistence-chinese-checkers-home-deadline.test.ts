// A Chinese checkers game lost by the starting-corner deadline (#1232) is
// stored with its own termination: migration 221 widens games_termination_check
// to accept it, and the tenant maps the kernel reason onto it. Without the
// migration the insert is refused by the constraint and this test fails.

import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersMove,
  type ChineseCheckersState,
  createChineseCheckersGame,
  randomChineseCheckersMove,
} from '@mistboard/game';
import { chineseCheckersTenant } from './chinese-checkers-tenant.js';
import { getPool } from './persistence-db.js';
import { recordGameEnd } from './persistence-games.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';
import { appendTenantRuntimeEvent, createTenantRuntimeRoom } from './variant-tenant/runtime.js';

const ROOM_ID = 'ccp_deadline-persist';

/** Red never moves its tip piece (hole 0); Blue plays at random. */
function deadlineLoss(): ChineseCheckersMove[] {
  let state: ChineseCheckersState = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
  const moves: ChineseCheckersMove[] = [];
  let seed = 1;
  while (state.status.type === 'playing') {
    let move = randomChineseCheckersMove(state, seed++);
    while (move && state.turn === 'red' && move.from === 0)
      move = randomChineseCheckersMove(state, seed++);
    assert.ok(move);
    moves.push(move);
    const next = applyChineseCheckersMove(state, move);
    assert.ok(next.ok);
    state = next.state;
  }
  return moves;
}

definePersistenceTests('chinese checkers starting-corner deadline', () => {
  test('persistence stores a Chinese checkers deadline loss as home-deadline', async () => {
    const created = createTenantRuntimeRoom(chineseCheckersTenant, ROOM_ID, { now: 1_000 });
    assert.ok(created.ok);
    const room = created.room;
    for (const [color, clientId] of [
      ['red', 'c-red'],
      ['blue', 'c-blue'],
    ] as const) {
      appendTenantRuntimeEvent(chineseCheckersTenant, room, {
        type: 'seat-assigned',
        at: 1_001,
        roomId: ROOM_ID,
        clientId,
        seat: color,
      });
    }
    deadlineLoss().forEach((move, i) => {
      appendTenantRuntimeEvent(chineseCheckersTenant, room, {
        type: 'move-played',
        at: 2_000 + i,
        roomId: ROOM_ID,
        color: i % 2 === 0 ? 'red' : 'blue',
        move,
      });
    });
    assert.deepEqual(room.projection.state.status, {
      type: 'finished',
      winner: 'blue',
      reason: 'home-deadline',
    });
    const summary = chineseCheckersTenant.persistence.buildGameSummary?.(room);
    assert.ok(summary);
    assert.equal(summary.termination, 'home-deadline');
    assert.equal(summary.result, 'blue-wins');
    await recordGameEnd(ROOM_ID, summary);
    const stored = await getPool().query(
      'SELECT variant, result, termination, ply_count FROM games WHERE room_id = $1',
      [ROOM_ID],
    );
    assert.deepEqual(stored.rows, [
      {
        variant: 'chinese-checkers',
        result: 'blue-wins',
        termination: 'home-deadline',
        ply_count: 99,
      },
    ]);
  });
});
