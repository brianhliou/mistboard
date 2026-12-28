/**
 * Undo against a bot with a real store: the marked moves and the new event land
 * together, a restarted server continues from the position given back, and a
 * second server holding a stale copy takes nothing back twice.
 */

import { getStandardXiangqiLegalMoves } from '@mistboard/game';
import { appendRoomEvent, loadRoomEventLog, loadRoomEvents } from './persistence.js';
import { getPool } from './persistence-db.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';
import { appendTenantEvent, undoTenantMove } from './variant-tenant/events.js';
import { getOrLoadTenantRoom } from './variant-tenant/hydration.js';
import { clearTenantRuntimeTimers } from './variant-tenant/lifecycle.js';
import { XIANGQI_DEFAULT_ENGINE_ID } from './xiangqi-engine-catalog.js';
import type { XiangqiEvent, XiangqiRuntimeRoom } from './xiangqi-runtime.js';
import { xiangqiTenant } from './xiangqi-tenant.js';

const quiet = { scheduleEngineMove: () => {} } as never;

definePersistenceTests('undo against a bot', () => {
  test('the store, a restart and a second server all agree on the undone game', async (t) => {
    const roomId = 'xq_undo_store';
    const setup: XiangqiEvent[] = [
      {
        type: 'room-created',
        at: 1_000,
        roomId,
        gameSpecId: 'xiangqi',
        timeControl: { initialMs: 600_000, incrementMs: 0 },
      },
      { type: 'seat-assigned', at: 2_000, roomId, clientId: 'person', seat: 'red' },
      {
        type: 'seat-assigned',
        at: 3_000,
        roomId,
        clientId: XIANGQI_DEFAULT_ENGINE_ID,
        seat: 'black',
      },
    ];
    for (const [seq, event] of setup.entries()) await appendRoomEvent(roomId, seq, event);
    const open = async (): Promise<XiangqiRuntimeRoom> => {
      const rooms = new Map<string, XiangqiRuntimeRoom>();
      const room = await getOrLoadTenantRoom(xiangqiTenant, rooms as never, roomId);
      assert.ok(room);
      t.after(() => clearTenantRuntimeTimers(room));
      return room as XiangqiRuntimeRoom;
    };
    const play = async (room: XiangqiRuntimeRoom, pick = 0): Promise<void> => {
      const { state } = room.projection;
      assert.equal(state.status.type, 'playing');
      const color = (state.status as { turn: 'red' | 'black' }).turn;
      const move = getStandardXiangqiLegalMoves(state)[pick]!;
      await appendTenantEvent(
        xiangqiTenant,
        room,
        { type: 'move-played', at: Date.now(), roomId, color, move },
        quiet,
      );
    };

    const first = await open();
    for (let i = 0; i < 4; i += 1) await play(first);
    const stale = await open();
    assert.equal(await undoTenantMove(xiangqiTenant, first, 'red', quiet), true);
    assert.deepEqual(await loadRoomEventLog(roomId), JSON.parse(JSON.stringify(first.events)));

    // The other server still shows the move: its undo finds the store ahead of
    // it, takes nothing back, and leaves it with the game as it is.
    assert.equal(await undoTenantMove(xiangqiTenant, stale, 'red', quiet), false);
    assert.equal(stale.projection.state.moveNumber, first.projection.state.moveNumber);

    const again = await open();
    assert.deepEqual(again.projection.state, first.projection.state);
    assert.equal(again.events.length, first.events.length);
    await play(again, 1);
    await play(again, 1);

    const moves = await getPool().query<{ n: number }>(
      `SELECT count(*)::int AS n FROM events WHERE room_id = $1 AND type = 'move-played'`,
      [roomId],
    );
    assert.equal(moves.rows[0]!.n, 4, 'SQL counts the moves of the game that stands');
    const standing = await loadRoomEvents(roomId);
    assert.deepEqual(
      standing?.map(({ type }) => type),
      [...Array(1).fill('room-created'), 'seat-assigned', 'seat-assigned'].concat(
        Array(4).fill('move-played'),
      ),
    );
  });
});
