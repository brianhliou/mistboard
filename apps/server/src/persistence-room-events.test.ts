import { DARK_XIANGQI_SPEC_ID } from '@mistboard/game';
import type { DarkXiangqiEvent } from './dark-xiangqi-runtime.js';
import {
  appendRoomEvent,
  loadRoomEventLog,
  loadRoomEvents,
  loadRoomsEvents,
  undoRoomMoves,
} from './persistence.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';

test('appendRoomEvent rejects mismatched room ids before writing', async () => {
  await assert.rejects(
    appendRoomEvent('dxq_expected', 0, {
      type: 'room-created',
      at: 1,
      roomId: 'dxq_other',
      gameSpecId: DARK_XIANGQI_SPEC_ID,
    } satisfies DarkXiangqiEvent),
    /event roomId mismatch/,
  );
});

definePersistenceTests('room events', () => {
  test('generic room events round-trip Dark Xiangqi canonical events', async () => {
    const events: DarkXiangqiEvent[] = [
      {
        type: 'room-created',
        at: 1,
        roomId: 'dxq_persisted',
        gameSpecId: DARK_XIANGQI_SPEC_ID,
      },
      {
        type: 'move-played',
        at: 2,
        roomId: 'dxq_persisted',
        color: 'red',
        move: { from: 'b3', to: 'b4' },
      },
    ];

    for (const [seq, event] of events.entries()) {
      await appendRoomEvent('dxq_persisted', seq, event);
    }

    assert.deepEqual(await loadRoomEvents<DarkXiangqiEvent>('dxq_persisted'), events);
    assert.equal(await loadRoomEvents<DarkXiangqiEvent>('dxq_missing'), null);
  });

  test('an undo marks its moves and is appended in one step; readers see the game that stands', async () => {
    const roomId = 'xq_undone';
    const move = (at: number, color: string) => ({
      type: 'move-played',
      at,
      roomId,
      color,
      move: { from: 'b3', to: 'b4' },
    });
    const log = [
      { type: 'room-created', at: 1, roomId, gameSpecId: 'xiangqi' },
      move(10, 'red'),
      move(20, 'black'),
      move(30, 'red'),
      move(40, 'black'),
    ];
    for (const [seq, event] of log.entries()) await appendRoomEvent(roomId, seq, event);
    const restored = { type: 'position-restored', at: 100, roomId, color: 'red', plies: 2 };

    // A seq already taken refuses the append and leaves the moves alone.
    await assert.rejects(undoRoomMoves(roomId, 4, restored, [3, 4]));
    assert.deepEqual(await loadRoomEventLog(roomId), log);

    await undoRoomMoves(roomId, 5, restored, [3, 4]);
    await appendRoomEvent(roomId, 6, move(107, 'red'));
    assert.deepEqual(await loadRoomEventLog(roomId), [
      ...log.slice(0, 3),
      { ...log[3], type: 'move-undone' },
      { ...log[4], type: 'move-undone' },
      restored,
      move(107, 'red'),
    ]);
    // Seven seconds of thought after the undo stay seven seconds.
    const standing = [...log.slice(0, 3), move(27, 'red')];
    assert.deepEqual(await loadRoomEvents(roomId), standing);
    assert.deepEqual((await loadRoomsEvents([roomId])).get(roomId), standing);
  });
});
