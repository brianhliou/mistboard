import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeFinalBoardRows,
  encodeFinalBoardRows,
  type FinalBoard,
  type FinalBoardCell,
  isFinalBoardPlacementVariant,
} from '@mistboard/board-render';
import {
  ATOMIC_XIANGQI_SPEC_ID,
  CHESS_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
  GAME_SPECS,
  type GomokuOpening,
  JIEQI_SPEC_ID,
  STANDARD_JIEQI_DEAL,
  XIANGQI_SPEC_ID,
} from '@mistboard/game';
import { resolvePositionOg, startPositionFen } from './og-position.js';
import {
  attachProfileBoards,
  cellsOf,
  type ProfileBoardDeps,
  profileCardForRoomId,
  resetProfileBoardCache,
} from './profile-game-boards.js';
import { markUnavailableGames } from './replayable-games.js';
import { variantTenantForRoomId } from './variant-tenant/registry.js';

// The pieces a board names, at [file, rank].
function cellsIn(board: FinalBoard | null | undefined): FinalBoardCell[] {
  assert.ok(board && board.variant !== 'xiangqi-mahjong');
  const cells = decodeFinalBoardRows(board.variant, board.rows);
  assert.ok(cells, board.rows);
  return cells;
}

function nameAt(cells: FinalBoardCell[], file: number, rank: number): string | null {
  const cell = cells.find((c) => c.file === file && c.rank === rank);
  if (!cell) return null;
  return cell.kind === 'piece' ? `${cell.color} ${cell.role}` : cell.kind;
}

const GOMOKU_SETUP: GomokuOpening = {
  stones: [
    { square: 'h8', color: 'white' },
    { square: 'i8', color: 'black' },
    { square: 'h9', color: 'white' },
    { square: 'i9', color: 'black' },
  ],
  turn: 'black',
};

function gomokuEvents(roomId: string, setup?: GomokuOpening): unknown[] {
  return [
    { type: 'room-created', at: 1, roomId, gameSpecId: 'gomoku', ...(setup ? { setup } : {}) },
    ...['a1', 'a15', 'b1', 'c15', 'c1', 'e15', 'd1', 'g15', 'e1'].map((to, index) => ({
      type: 'move-played',
      at: index + 2,
      roomId,
      color: index % 2 ? 'white' : 'black',
      move: { to },
    })),
  ];
}

test('Gomoku profile thumbnails include dealt stones and the deciding placement', async () => {
  const original = process.env.MISTBOARD_GOMOKU_ENABLED;
  process.env.MISTBOARD_GOMOKU_ENABLED = 'true';
  try {
    for (const setup of [undefined, GOMOKU_SETUP]) {
      resetProfileBoardCache();
      const roomId = `gmk_profile_${setup ? 'dealt' : 'legacy'}`;
      const [row] = await attachProfileBoards(
        [{ roomId, variant: 'gomoku' }],
        await deps({ [roomId]: gomokuEvents(roomId, setup) }),
      );
      const board = row?.finalBoard;
      const cells = cellsIn(board);
      assert.equal(cells.length, 9 + (setup?.stones.length ?? 0));
      assert.equal(nameAt(cells, 4, 1), 'black stone');
      assert.equal(nameAt(cells, 0, 15), 'white stone');
      if (setup) assert.equal(nameAt(cells, 7, 8), 'white stone');
      assert.deepEqual(Object.keys(board ?? {}).sort(), ['rows', 'variant']);
    }
  } finally {
    if (original === undefined) delete process.env.MISTBOARD_GOMOKU_ENABLED;
    else process.env.MISTBOARD_GOMOKU_ENABLED = original;
    resetProfileBoardCache();
  }
});

test('Gomoku thumbnails refuse live, aborted and illegal logs', async () => {
  const original = process.env.MISTBOARD_GOMOKU_ENABLED;
  process.env.MISTBOARD_GOMOKU_ENABLED = 'true';
  try {
    const roomId = 'gmk_profile_invalid';
    const full = gomokuEvents(roomId, GOMOKU_SETUP);
    for (const events of [
      full.slice(0, -1),
      [full[0], { type: 'game-aborted', at: 2, roomId, reason: 'no-start' }],
      full.map((event, index) =>
        index === 2
          ? { type: 'move-played', at: 3, roomId, color: 'white', move: { to: 'a1' } }
          : event,
      ),
    ]) {
      resetProfileBoardCache();
      const rows = await attachProfileBoards(
        [{ roomId, variant: 'gomoku' }],
        await deps({ [roomId]: events }),
      );
      assert.equal(rows[0]?.finalBoard, null);
    }
  } finally {
    if (original === undefined) delete process.env.MISTBOARD_GOMOKU_ENABLED;
    else process.env.MISTBOARD_GOMOKU_ENABLED = original;
    resetProfileBoardCache();
  }
});

test('Gomoku profile boards respect the flag before and after the cache is warm', async () => {
  const original = process.env.MISTBOARD_GOMOKU_ENABLED;
  const roomId = 'gmk_profile_flag';
  const loads: string[][] = [];
  const boardDeps = await deps({ [roomId]: gomokuEvents(roomId, GOMOKU_SETUP) }, loads);
  const rows = [{ roomId, variant: 'gomoku' }];
  resetProfileBoardCache();
  try {
    delete process.env.MISTBOARD_GOMOKU_ENABLED;
    assert.equal((await attachProfileBoards(rows, boardDeps))[0]?.finalBoard, null);
    assert.deepEqual(loads, [], 'disabled thumbnail must not read its log');
    process.env.MISTBOARD_GOMOKU_ENABLED = 'true';
    assert.ok((await attachProfileBoards(rows, boardDeps))[0]?.finalBoard);
    process.env.MISTBOARD_GOMOKU_ENABLED = 'false';
    assert.equal((await attachProfileBoards(rows, boardDeps))[0]?.finalBoard, null);
    process.env.MISTBOARD_GOMOKU_ENABLED = 'true';
    assert.ok((await attachProfileBoards(rows, boardDeps))[0]?.finalBoard);
    assert.equal(loads.length, 1);
  } finally {
    if (original === undefined) delete process.env.MISTBOARD_GOMOKU_ENABLED;
    else process.env.MISTBOARD_GOMOKU_ENABLED = original;
    resetProfileBoardCache();
  }
});

// Same fixture shapes as og-game-tenant.test.ts: real tenant logs replayed by
// the real registered cards.

function preamble(roomId: string, gameSpecId: string, setup?: unknown): unknown[] {
  return [
    { type: 'room-created', at: 1, roomId, gameSpecId, ...(setup ? { setup } : {}) },
    { type: 'seat-assigned', at: 2, roomId, clientId: 'r', seat: 'red' },
    { type: 'seat-assigned', at: 3, roomId, clientId: 'b', seat: 'black' },
  ];
}

const XQ_ROOM = 'xq_profile';
function xiangqiMoves(roomId: string): unknown[] {
  return [
    { type: 'move-played', at: 10, roomId, color: 'red', move: { from: 'h3', to: 'e3' } },
    { type: 'move-played', at: 11, roomId, color: 'black', move: { from: 'h10', to: 'g8' } },
    { type: 'move-played', at: 12, roomId, color: 'red', move: { from: 'b1', to: 'c3' } },
  ];
}
function finishedXiangqiEvents(roomId = XQ_ROOM): unknown[] {
  return [
    ...preamble(roomId, XIANGQI_SPEC_ID),
    ...xiangqiMoves(roomId),
    { type: 'seat-resigned', at: 13, roomId, color: 'black' },
  ];
}

const JQ_ROOM = 'jq_profile';
function finishedJieqiEvents(): unknown[] {
  return [
    ...preamble(JQ_ROOM, JIEQI_SPEC_ID, STANDARD_JIEQI_DEAL),
    { type: 'move-played', at: 4, roomId: JQ_ROOM, color: 'red', move: { from: 'b3', to: 'b10' } },
    { type: 'seat-resigned', at: 5, roomId: JQ_ROOM, color: 'black' },
  ];
}

async function liveCards(): Promise<ProfileBoardDeps['cardForRoomId']> {
  await import('./variant-tenant/register-tenants.js');
  return profileCardForRoomId;
}

async function deps(
  logs: Record<string, unknown[]>,
  loads: string[][] = [],
): Promise<ProfileBoardDeps> {
  return {
    cardForRoomId: await liveCards(),
    loadRoomsEvents: async (roomIds) => {
      loads.push([...roomIds]);
      return new Map(roomIds.flatMap((id) => (logs[id] ? [[id, logs[id]] as const] : [])));
    },
  };
}

test('a finished xiangqi game carries the pieces of its final position', async () => {
  resetProfileBoardCache();
  const [row] = await attachProfileBoards(
    [{ roomId: XQ_ROOM, variant: 'xiangqi' }],
    await deps({ [XQ_ROOM]: finishedXiangqiEvents() }),
  );
  // The final position, not the start: horse b1-c3, cannon h3-e3, horse h10-g8.
  assert.deepEqual(row?.finalBoard, {
    variant: 'xiangqi',
    rows: 'rheakae1r/9/1c4hc1/p1p1p1p1p/9/9/P1P1P1P1P/1CH1C4/9/R1EAKAEHR',
  });
});

test('a xiangqi game ending on a move keeps the deciding move in its final board', async () => {
  resetProfileBoardCache();
  const roomId = 'xq_profile_repetition';
  const cycle = [
    { from: 'a1', to: 'a2' },
    { from: 'a10', to: 'a9' },
    { from: 'a2', to: 'a1' },
    { from: 'a9', to: 'a10' },
  ];
  const plies = 8;
  const events = [
    ...preamble(roomId, XIANGQI_SPEC_ID),
    ...Array.from({ length: plies }, (_, i) => ({
      type: 'move-played',
      at: 10 + i,
      roomId,
      color: i % 2 === 0 ? 'red' : 'black',
      move: cycle[i % cycle.length],
    })),
  ];
  const boardDeps = await deps({ [roomId]: events });
  const card = boardDeps.cardForRoomId(roomId);
  assert.ok(
    card &&
      card.layout !== 'match' &&
      card.layout !== 'gomoku' &&
      card.layout !== 'go' &&
      card.layout !== 'chinese-checkers',
  );
  const terminalFen = card.fenAtPly(events, roomId, plies);
  assert.ok(terminalFen);
  assert.equal(terminalFen.split(/\s+/)[1], '-');
  const precedingFen = card.fenAtPly(events, roomId, plies - 1);
  assert.ok(precedingFen);
  const preceding = resolvePositionOg(card.variant, precedingFen);
  assert.ok(preceding);

  const [row] = await attachProfileBoards([{ roomId, variant: 'xiangqi' }], boardDeps);
  const board = row?.finalBoard;
  assert.ok(board);
  const cells = cellsIn(board);
  assert.equal(nameAt(cells, 0, 10), 'black chariot');
  assert.equal(nameAt(cells, 0, 9), null);
  assert.notDeepEqual(board, xiangqiBoard(preceding.board));
  const final = resolvePositionOg(card.variant, terminalFen);
  assert.ok(final);
  assert.deepEqual(board, xiangqiBoard(final.board));
});

function xiangqiBoard(board: Parameters<typeof cellsOf>[0]): FinalBoard {
  return { variant: 'xiangqi', rows: encodeFinalBoardRows('xiangqi', cellsOf(board)) };
}

const generalCaptureMoves = [
  { from: 'h3', to: 'e3' },
  { from: 'e7', to: 'e6' },
  { from: 'e4', to: 'e5' },
  { from: 'e6', to: 'e5' },
  { from: 'e3', to: 'e10' },
];

for (const fixture of [
  {
    roomId: 'dxq_profile_capture',
    variant: DARK_XIANGQI_SPEC_ID,
    moves: generalCaptureMoves,
  },
  {
    roomId: 'dkx_profile_capture',
    variant: DUCK_XIANGQI_SPEC_ID,
    moves: generalCaptureMoves.map((move, i) => ({
      ...move,
      duckTo: i === generalCaptureMoves.length - 1 ? null : i % 2 === 0 ? 'a5' : 'b5',
    })),
  },
  {
    roomId: 'axq_profile_capture',
    variant: ATOMIC_XIANGQI_SPEC_ID,
    moves: [
      // Clear file b, then take the advisor beside the general with a chariot.
      { from: 'b3', to: 'b10' },
      { from: 'b8', to: 'a8' },
      { from: 'a1', to: 'a2' },
      { from: 'a7', to: 'a6' },
      { from: 'a2', to: 'b2' },
      { from: 'a6', to: 'a5' },
      { from: 'b2', to: 'b9' },
      { from: 'c7', to: 'c6' },
      { from: 'b9', to: 'd9' },
      { from: 'c6', to: 'c5' },
      { from: 'd9', to: 'd10' },
    ],
  },
]) {
  test(`${fixture.variant}: a captured general falls back to the preceding board`, async () => {
    resetProfileBoardCache();
    const { roomId, variant, moves } = fixture;
    const events = [
      ...preamble(roomId, variant),
      ...moves.map((move, i) => ({
        type: 'move-played',
        at: 10 + i,
        roomId,
        color: i % 2 === 0 ? 'red' : 'black',
        move,
      })),
    ];
    const boardDeps = await deps({ [roomId]: events });
    const card = boardDeps.cardForRoomId(roomId);
    assert.ok(
      card &&
        card.layout !== 'match' &&
        card.layout !== 'gomoku' &&
        card.layout !== 'go' &&
        card.layout !== 'chinese-checkers',
    );
    const terminalFen = card.fenAtPly(events, roomId, moves.length);
    assert.ok(terminalFen, 'the real tenant replay finishes on the capture');
    assert.ok(!terminalFen.split(' ')[0]?.includes('k'), 'the black general is gone');
    assert.equal(resolvePositionOg(card.variant, terminalFen), null);
    const precedingFen = card.fenAtPly(events, roomId, moves.length - 1);
    assert.ok(precedingFen);
    const preceding = resolvePositionOg(card.variant, precedingFen);
    assert.ok(preceding);

    assert.ok(isFinalBoardPlacementVariant(card.variant));
    const rows = await attachProfileBoards([{ roomId, variant }], boardDeps);
    assert.deepEqual(JSON.parse(JSON.stringify(rows)), [
      {
        roomId,
        variant,
        finalBoard: { variant, rows: encodeFinalBoardRows(card.variant, cellsOf(preceding.board)) },
      },
    ]);
  });
}

test('a jieqi board says which side a face-down piece is, never what it is', async () => {
  resetProfileBoardCache();
  const rows = await attachProfileBoards(
    [{ roomId: JQ_ROOM, variant: 'jieqi' }],
    await deps({ [JQ_ROOM]: finishedJieqiEvents() }),
  );
  const cells = cellsIn(rows[0]?.finalBoard);
  // Face up: both generals, as in every deal, and the piece that moved. It took
  // one of the other 29.
  assert.equal(cells.filter((c) => c.kind === 'piece').length, 3);
  assert.equal(cells.filter((c) => c.kind === 'face-down').length, 28);
  assert.equal(nameAt(cells, 4, 1), 'red general');
  assert.equal(nameAt(cells, 0, 1), 'face-down');
});

// ── every launched kind ─────────────────────────────────────────────────────

// Standard chess is registered for studies only: there are no games of it.
const LAUNCHED = GAME_SPECS.filter(
  (spec) => spec.runtimeStatus === 'live' && spec.id !== CHESS_SPEC_ID,
).map((spec) => spec.id);

// A log every kind can have: the deal, one seat each, and a resignation. Read
// off the tenant itself, so a kind added to GAME_SPECS is covered without a
// fixture. Fog Chess has no tenant and needs a move to have a position.
async function launchedLog(
  spec: string,
  end: 'resigned' | 'aborted' | 'live',
): Promise<{ roomId: string; events: unknown[] }> {
  if (spec === 'dark-chess') {
    const roomId = 'room_profile_chess';
    return {
      roomId,
      events: [
        { type: 'room-created', at: 1, roomId, variant: spec },
        { type: 'seat-assigned', at: 2, roomId, clientId: 'w', seat: 'white' },
        { type: 'seat-assigned', at: 3, roomId, clientId: 'b', seat: 'black' },
        { type: 'move-played', at: 4, roomId, color: 'white', move: { from: 'e2', to: 'e4' } },
        ...(end === 'resigned' ? [{ type: 'seat-resigned', at: 5, roomId, color: 'black' }] : []),
        ...(end === 'aborted' ? [{ type: 'game-aborted', at: 5, roomId, reason: 'no-start' }] : []),
      ],
    };
  }
  const module = (await import(`./${spec}-tenant.js`)) as Record<string, unknown>;
  const tenant = Object.values(module).find(
    (value) => (value as { gameSpecId?: string } | null)?.gameSpecId === spec,
  ) as
    | {
        colors: string[];
        roomIdPrefix: string;
        rules: { createSetup?: (options: object) => unknown };
      }
    | undefined;
  assert.ok(tenant, `${spec}: no tenant in ${spec}-tenant.ts`);
  const roomId = `${tenant.roomIdPrefix}profile_every_kind`;
  const setup = tenant.rules.createSetup?.({});
  return {
    roomId,
    events: [
      { type: 'room-created', at: 1, roomId, gameSpecId: spec, ...(setup ? { setup } : {}) },
      ...tenant.colors.map((seat, i) => ({
        type: 'seat-assigned',
        at: 2 + i,
        roomId,
        clientId: seat,
        seat,
      })),
      ...(end === 'resigned'
        ? [{ type: 'seat-resigned', at: 9, roomId, color: tenant.colors[1] }]
        : []),
      ...(end === 'aborted' ? [{ type: 'game-aborted', at: 9, roomId, reason: 'no-start' }] : []),
    ],
  };
}

async function withEveryGameEnabled(run: () => Promise<void>): Promise<void> {
  const flags = ['MISTBOARD_GOMOKU_ENABLED', 'MISTBOARD_CHINESE_CHECKERS_ENABLED'];
  const before = flags.map((flag) => process.env[flag]);
  for (const flag of flags) process.env[flag] = 'true';
  resetProfileBoardCache();
  try {
    await run();
  } finally {
    for (const [i, flag] of flags.entries()) {
      if (before[i] === undefined) delete process.env[flag];
      else process.env[flag] = before[i];
    }
    resetProfileBoardCache();
  }
}

async function profileRows(
  kinds: readonly string[],
  end: 'resigned' | 'aborted' | 'live',
  goAdmitted = true,
): Promise<Array<{ roomId: string; variant: string; finalBoard: FinalBoard | null }>> {
  const logs: Record<string, unknown[]> = {};
  const rows: Array<{ roomId: string; variant: string }> = [];
  for (const variant of kinds) {
    const { roomId, events } = await launchedLog(variant, end);
    logs[roomId] = events;
    rows.push({ roomId, variant });
  }
  resetProfileBoardCache();
  // The two steps both profile routes send their rows through (routes/users.ts).
  const boardDeps = await deps(logs);
  const marked = await markUnavailableGames(
    rows,
    {
      registrationForRoomId: variantTenantForRoomId,
      loadRoomsEvents: boardDeps.loadRoomsEvents,
    },
    true,
  );
  return attachProfileBoards(marked, boardDeps, { goAdmitted });
}

test('a Go game has a board only for a viewer admitted to Go', async () => {
  await withEveryGameEnabled(async () => {
    const [shut] = await profileRows(['go'], 'resigned', false);
    assert.equal(shut?.finalBoard, null);
    const [open] = await profileRows(['go'], 'resigned', true);
    assert.equal(open?.finalBoard?.variant, 'go');
  });
});

test('every launched kind has a final board', async () => {
  await withEveryGameEnabled(async () => {
    for (const row of await profileRows(LAUNCHED, 'resigned')) {
      assert.ok(row.finalBoard, `${row.variant}: a finished game has no board`);
      assert.equal(row.finalBoard.variant, row.variant);
      if (row.finalBoard.variant === 'xiangqi-mahjong') {
        assert.ok(row.finalBoard.hands.east.length > 0);
        continue;
      }
      assert.ok(
        decodeFinalBoardRows(row.finalBoard.variant, row.finalBoard.rows),
        `${row.variant}: ${row.finalBoard.rows}`,
      );
    }
  });
});

test('an unfinished or aborted game of any kind sends no board', async () => {
  await withEveryGameEnabled(async () => {
    for (const end of ['live', 'aborted'] as const) {
      const rows = await profileRows(LAUNCHED, end);
      assert.deepEqual(JSON.parse(JSON.stringify(rows)), [
        ...rows.map(({ roomId, variant }) => ({ roomId, variant, finalBoard: null })),
      ]);
    }
  });
});

// The strongest form of "a face-down piece has no identity": two games dealt
// differently, with nothing turned over, send byte-for-byte the same payload.
test('the whole payload is the same whatever the face-down pieces are', async () => {
  const hidden = ['jieqi', 'banqi', 'jungle-flip', 'three-kingdoms-banqi'];
  await withEveryGameEnabled(async () => {
    const first = JSON.stringify(await profileRows(hidden, 'resigned'));
    for (let deal = 0; deal < 5; deal += 1) {
      assert.equal(JSON.stringify(await profileRows(hidden, 'resigned')), first);
    }
    for (const row of JSON.parse(first) as Array<{ finalBoard: FinalBoard }>) {
      // Jieqi's generals are never face down.
      assert.ok(
        cellsIn(row.finalBoard).every((cell) => cell.kind !== 'piece' || cell.role === 'general'),
      );
    }
    // Fanfanqi opens with four tiles face up, so its deals differ by those; the
    // other 28 have neither side nor piece.
    const [ffq] = await profileRows(['ffq-banqi'], 'resigned');
    const tiles = cellsIn(ffq?.finalBoard);
    assert.equal(tiles.filter((tile) => tile.kind === 'hidden').length, 28);
    assert.equal(tiles.length, 32);
  });
});

test('a finished mahjong match sends both hands and the score, never the wall', async () => {
  const [row] = await profileRows(['xiangqi-mahjong'], 'resigned');
  const board = row?.finalBoard;
  assert.ok(board?.variant === 'xiangqi-mahjong');
  assert.deepEqual(Object.keys(board).sort(), ['hands', 'melds', 'scores', 'variant', 'winner']);
  assert.ok(!JSON.stringify(row).includes('wall'));
});

test('a retired kind without a placement sends no board', async () => {
  const [row] = await profileRows(['fortress-xiangqi'], 'resigned');
  assert.equal(row?.finalBoard, null);
});

test('a game with no drawable position gets null: live log, no card, failed replay', async () => {
  resetProfileBoardCache();
  const loads: string[][] = [];
  const live = [...preamble('xq_live', XIANGQI_SPEC_ID), ...xiangqiMoves('xq_live')];
  const rows = await attachProfileBoards(
    [
      { roomId: 'xq_live', variant: 'xiangqi' },
      { roomId: 'xq_garbage', variant: 'xiangqi' },
      { roomId: 'nope_room', variant: 'unknown-game' },
    ],
    await deps({ xq_live: live, xq_garbage: [{ type: 'room-created' }, null] }, loads),
  );
  assert.deepEqual(
    rows.map((row) => row.finalBoard),
    [null, null, null],
  );
  // A room no card or chess replay can draw is never loaded.
  assert.deepEqual(loads, [['xq_live', 'xq_garbage']]);
});

test('boards are cached per room; a failed load caches nothing', async () => {
  resetProfileBoardCache();
  const loads: string[][] = [];
  const good = await deps({ [XQ_ROOM]: finishedXiangqiEvents() }, loads);
  const failing: ProfileBoardDeps = {
    ...good,
    loadRoomsEvents: async () => {
      throw new Error('db down');
    },
  };
  const rows = [{ roomId: XQ_ROOM, variant: 'xiangqi' }];
  assert.equal((await attachProfileBoards(rows, failing))[0]?.finalBoard, null);
  assert.ok((await attachProfileBoards(rows, good))[0]?.finalBoard, 'retried after the failure');
  assert.ok((await attachProfileBoards(rows, good))[0]?.finalBoard);
  assert.equal(loads.length, 1, 'the second read came from the cache');
});

test('every card board kind becomes cells, with ranks counted from 1', () => {
  const cells = (variant: Parameters<typeof startPositionFen>[0]) => {
    const resolved = resolvePositionOg(variant, startPositionFen(variant));
    assert.ok(resolved, variant);
    return cellsOf(resolved.board);
  };
  assert.equal(cells('banqi').length, 32);
  assert.ok(cells('banqi').every((cell) => cell.kind === 'hidden'));
  assert.equal(cells('jungle').length, 16);
  assert.equal(nameAt(cells('dark-chess'), 4, 1), 'white king');
  assert.equal(nameAt(cells('dark-chess'), 4, 8), 'black king');
  // The duck starts off the board.
  assert.ok(cells('duck-xiangqi').every((cell) => cell.kind === 'piece'));
});

// Fifteen rows load at once, so a board stays a short string.
test('fifteen xiangqi boards add under 2 KB to the payload', async () => {
  resetProfileBoardCache();
  const ids = Array.from({ length: 15 }, (_, i) => `xq_profile_size_${i}`);
  const loads: string[][] = [];
  const rows = ids.map((roomId) => ({ roomId, variant: 'xiangqi' }));
  const withBoards = await attachProfileBoards(
    rows,
    await deps(Object.fromEntries(ids.map((id) => [id, finishedXiangqiEvents(id)])), loads),
  );
  const added = JSON.stringify(withBoards).length - JSON.stringify(rows).length;
  assert.ok(added < 2000, `${added} bytes`);
  assert.equal(loads.length, 1, 'one event load for the page');
});
