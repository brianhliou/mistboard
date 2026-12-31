import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import {
  CORRESPONDENCE_ELIGIBLE_SPEC_IDS,
  type RoomTimeControl,
  type VariantId,
} from '@mistboard/game';
import {
  assert,
  definePersistenceTests,
  pg,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';
import type { HttpApiContext } from './routes/lib.js';
// Side-effect import: populates the server tenant registry the way index.ts
// does. isBotSpecPlayable resolves a non-chess spec through that registry, so
// without this every tenant-variant bot create rejects as unplayable.
import './variant-tenant/register-tenants.js';
import { InternalEngineClientError } from './internal-engine-client.js';
import { JIEQI_DEFAULT_ENGINE_ID } from './jieqi-engine.js';
import { logger } from './obs.js';
import { currentRoomPairing } from './room-pairing.js';
import { refusesSecondBotGame, resolveBotRoomRequest, tryHandle } from './routes/rooms.js';
// The multi-variant resolve tests exercise Misty's banqi entry, which needs
// the banqi tenant registered (isBotSpecPlayable reads the launch flag through
// the tenant registry; the flag itself is read lazily per request).
import './variant-tenant/register-tenants.js';

process.env.MISTBOARD_BANQI_ENABLED = 'true';

import type { Room } from './server-types.js';
import { roomFixture } from './test-builders.js';
import { registeredVariantTenants } from './variant-tenant/registry.js';

type ResponseCapture = {
  body: string;
  headers: Record<string, string | string[]>;
  status: number | null;
};

type RoomCreateArgs = {
  engineId: string;
  mode: 'pvp' | 'pve';
  options?: {
    creatorPreference?: 'white' | 'black';
    engineColor?: 'white' | 'black';
    engineReservationId?: string;
    botId?: string;
    randomSeating?: boolean;
    region?: string;
  };
  rated?: boolean;
  timeControl?: RoomTimeControl;
  variant: VariantId;
};

definePersistenceTests('room bot play requests', () => {
  test('room creation resolves a bot id to its active engine and play settings', async () => {
    await insertBotProfile('play-bot', 'Play Bot', 'public');
    let reserved: { color: 'white' | 'black'; engineId: string } | null = null;
    let created: RoomCreateArgs | null = null;
    const ctx = createContext({
      createRoom: async (mode, variant, engineId, timeControl, rated, options) => {
        created = { engineId, mode, options, rated, timeControl, variant };
        return roomFixture({
          id: 'bot-room',
          mode,
          pveBotId: options?.botId ?? null,
          pveEngineId: engineId,
          randomEngine: mode === 'pve',
          timeControl,
          variant,
        });
      },
      reserveLiveEngineSeat: async (engineId, color) => {
        reserved = { color, engineId };
        return 'reservation-1';
      },
    });
    const response = captureResponse();

    const handled = await tryHandle(
      ctx,
      jsonPost({ botId: 'play-bot', mode: 'pve', preferredColor: 'white' }),
      response,
      '/api/rooms',
    );

    assert.equal(handled, true);
    assert.equal(response.status, 201);
    assert.deepEqual(reserved, { color: 'black', engineId: 'python-v2-v1.6' });
    assert.deepEqual(created, {
      engineId: 'python-v2-v1.6',
      mode: 'pve',
      options: { engineColor: 'black', engineReservationId: 'reservation-1', botId: 'play-bot' },
      rated: false,
      // The fixture's stored standing clock is the house 3+2, which fog engines
      // cannot honor (#283); the bot default overrides it rather than 400-ing
      // the create.
      timeControl: { initialMs: 600_000, incrementMs: 5_000 },
      variant: 'dark-chess',
    });
    assert.equal((JSON.parse(response.body) as { url?: string }).url, '/room/bot-room');
  });

  // The one-click "play this bot" buttons name no side. The bot profile carries a
  // hardcoded preferredColor of 'random' that this route used to fall back on,
  // which coin-flipped every such start; the profile field is advertising, not a
  // room default, so an unnamed side leaves the human on the opening move.
  test('a bot-id create that names no side seats the human as White', async () => {
    await insertBotProfile('sideless-bot', 'Sideless Bot', 'public');
    let reserved: { color: 'white' | 'black'; engineId: string } | null = null;
    const ctx = createContext({
      createRoom: async (mode, variant, engineId, timeControl) =>
        roomFixture({
          id: 'sideless-room',
          mode,
          pveEngineId: engineId,
          randomEngine: mode === 'pve',
          timeControl,
          variant,
        }),
      reserveLiveEngineSeat: async (engineId, color) => {
        reserved = { color, engineId };
        return 'reservation-1';
      },
    });
    const response = captureResponse();

    const handled = await tryHandle(
      ctx,
      jsonPost({ botId: 'sideless-bot', mode: 'pve' }),
      response,
      '/api/rooms',
    );

    assert.equal(handled, true);
    assert.equal(response.status, 201);
    assert.deepEqual(reserved, { color: 'black', engineId: 'python-v2-v1.6' });
  });

  test('a fog bot profile stored at an unplayable pace starts at the bot default, not a 400', async () => {
    // Bot profiles carry a standing clock in the DB. The fog rows predate the
    // engine floor and sit at the house 3+2 (#283). A bot-id create that omits a
    // time control must still start a game: the bot default overrides the stored pace
    // rather than rejecting it, so no profile migration is needed to keep bot
    // play working. Caught by hosted CI, which runs the Postgres-gated tests
    // this file's other cases live in.
    await insertBotProfile('paced-bot', 'Paced Bot', 'public');
    const startedPaces: (RoomTimeControl | undefined)[] = [];
    const ctx = createContext({
      createRoom: async (mode, _variant, _engineId, timeControl) => {
        startedPaces.push(timeControl);
        return roomFixture({ id: 'paced-bot-room', mode, timeControl });
      },
    });
    const response = captureResponse();

    const handled = await tryHandle(
      ctx,
      jsonPost({ botId: 'paced-bot', mode: 'pve' }),
      response,
      '/api/rooms',
    );

    assert.equal(handled, true);
    assert.equal(response.status, 201);
    assert.deepEqual(startedPaces, [{ initialMs: 600_000, incrementMs: 5_000 }]);
  });

  // The bot's stored pace is the house 3+2 on every real row, and it is one
  // pace per BOT where the pace belongs to the VARIANT. A jieqi bot create that
  // names no clock has to resolve to the bot default, or the Quick Pairing
  // chip advertises 10+5 while the room starts at 3+2 — the pace guests could
  // not finish a game in, which is the whole reason the default moved.
  //
  // Asserted on resolveBotRoomRequest rather than through tryHandle: that is
  // where the pace is resolved, and it runs BEFORE tenant dispatch, so a tenant
  // variant like jieqi never reaches the chess-path room factory a context
  // fixture can hook.
  test('a bot create that names no pace resolves to the bot default', async () => {
    await insertBotProfile('jieqi-bot', 'Jieqi Bot', 'public', 'jieqi', JIEQI_DEFAULT_ENGINE_ID);
    const resolved = await withJieqiEnabled(() =>
      resolveBotRoomRequest(captureResponse(), { botId: 'jieqi-bot', mode: 'pve' }),
    );
    // 10+5, NOT the 180000/2000 this fixture just wrote into the row.
    assert.deepEqual(resolved?.timeControl, { initialMs: 600_000, incrementMs: 5_000 });
  });

  test('a fog bot create that names no pace resolves to the bot default too', async () => {
    await insertBotProfile('fog-bot', 'Fog Bot', 'public', 'dark-chess');
    const resolved = await resolveBotRoomRequest(captureResponse(), {
      botId: 'fog-bot',
      mode: 'pve',
    });
    assert.deepEqual(resolved?.timeControl, { initialMs: 600_000, incrementMs: 5_000 });
  });

  test('an explicit pace still outranks the bot default', async () => {
    await insertBotProfile(
      'jieqi-bot-explicit',
      'Jieqi Bot',
      'public',
      'jieqi',
      JIEQI_DEFAULT_ENGINE_ID,
    );
    const resolved = await withJieqiEnabled(() =>
      resolveBotRoomRequest(captureResponse(), {
        botId: 'jieqi-bot-explicit',
        mode: 'pve',
        timeControl: { initialMs: 180_000, incrementMs: 2_000 },
      }),
    );
    assert.deepEqual(resolved?.timeControl, { initialMs: 180_000, incrementMs: 2_000 });
  });

  test('room creation rejects a bot id combined with a client-selected engine', async () => {
    await insertBotProfile('play-bot', 'Play Bot', 'public');
    const response = captureResponse();

    const handled = await tryHandle(
      createContext(),
      jsonPost({ botId: 'play-bot', engineId: 'python-v2-v1.6', mode: 'pve' }),
      response,
      '/api/rooms',
    );

    assert.equal(handled, true);
    assert.equal(response.status, 400);
    assert.deepEqual(JSON.parse(response.body), { error: 'bot_engine_conflict' });
  });

  test('a legacy bot id canonicalizes to the merged identity before the lookup', async () => {
    await insertMistyProfile();
    const response = captureResponse();

    const resolved = await resolveBotRoomRequest(response, {
      botId: 'misty-dark-chess',
      mode: 'pve',
    });

    assert.ok(resolved);
    assert.equal(resolved.botId, 'misty');
    assert.equal(resolved.gameSpecId, 'dark-chess');
    assert.equal(resolved.engineId, 'python-v2-v1.6');
  });

  test('a multi-variant bot resolves the per-spec engine for a supported spec', async () => {
    await insertMistyProfile();
    const response = captureResponse();

    const resolved = await resolveBotRoomRequest(response, {
      botId: 'misty',
      gameSpecId: 'banqi',
      mode: 'pve',
      timeControl: { initialMs: 60_000, incrementMs: 1_000 },
    });

    assert.ok(resolved);
    assert.equal(resolved.botId, 'misty');
    assert.equal(resolved.gameSpecId, 'banqi');
    assert.equal(resolved.engineId, 'misty-banqi');
    // Caller-chosen pace passes through; the tenant gate downstream validates it.
    assert.deepEqual(resolved.timeControl, { initialMs: 60_000, incrementMs: 1_000 });
  });

  // Misty fronts the in-process tile bot. The roster names the engine, but the
  // pair is allowed only once migration 170 adds the spec to her row, so this
  // runs the migration's own SQL over the row migration 111 wrote.
  test('migration 170 lets Misty start a Xiangqi Mahjong game on the tile bot', async () => {
    await insertMistyProfile();
    await runSql(
      readFileSync(
        new URL('../migrations/170_xiangqi_mahjong_misty_support.sql', import.meta.url),
        'utf8',
      ),
    );
    const before = process.env.MISTBOARD_XIANGQI_MAHJONG_ENABLED;
    process.env.MISTBOARD_XIANGQI_MAHJONG_ENABLED = 'true';
    try {
      const resolved = await resolveBotRoomRequest(captureResponse(), {
        botId: 'misty',
        gameSpecId: 'xiangqi-mahjong',
        mode: 'pve',
      });
      assert.ok(resolved);
      assert.equal(resolved.botId, 'misty');
      assert.equal(resolved.engineId, 'misty-xiangqi-mahjong');
    } finally {
      if (before === undefined) delete process.env.MISTBOARD_XIANGQI_MAHJONG_ENABLED;
      else process.env.MISTBOARD_XIANGQI_MAHJONG_ENABLED = before;
    }
  });

  test('a spec outside the bot roster rejects with bot_game_spec_conflict', async () => {
    await insertMistyProfile();
    const response = captureResponse();

    const resolved = await resolveBotRoomRequest(response, {
      botId: 'misty',
      gameSpecId: 'xiangqi',
      mode: 'pve',
    });

    assert.equal(resolved, null);
    assert.equal(response.status, 400);
    assert.deepEqual(JSON.parse(response.body), { error: 'bot_game_spec_conflict' });
  });
});

function createContext(
  overrides: Partial<Pick<HttpApiContext, 'createRoom' | 'reserveLiveEngineSeat'>> = {},
): HttpApiContext {
  return {
    abandonRoom: async () => ({ ok: false, error: 'not_found' }),
    activeGameCount: () => 0,
    annotationsFile: '',
    createRoom: async () => roomFixture({ id: 'room' }),
    databaseRequired: true,
    drainDeadlineMs: () => null,
    inMemoryGameSummary: () => null,
    refusesCreate: () => false,
    liveClockIncrementMs: 2_000,
    liveClockInitialMs: 180_000,
    lobbyQueue: [],
    lobbyTickets: new Map(),
    pveBuiltinEngineClientId: 'python-v2-v1.6',
    releaseLiveEngineReservation: () => {},
    reserveLiveEngineSeat: async () => 'reservation',
    rooms: new Map<string, Room>(),
    ...overrides,
  };
}

function captureResponse(): ServerResponse & ResponseCapture {
  const capture = {
    body: '',
    headers: {} as Record<string, string | string[]>,
    status: null as number | null,
    // Like a real ServerResponse, writeHead sets statusCode.
    statusCode: 200,
    writeHead(status: number, headers?: Record<string, string | string[]>) {
      capture.status = status;
      capture.statusCode = status;
      capture.headers = headers ?? {};
      return capture;
    },
    end(chunk?: string) {
      capture.body += chunk ?? '';
      return capture;
    },
  };
  return capture as unknown as ServerResponse & ResponseCapture;
}

function jsonPost(body: Record<string, unknown>): IncomingMessage {
  const request = Readable.from([JSON.stringify(body)]) as unknown as IncomingMessage;
  request.method = 'POST';
  request.headers = { accept: 'application/json', 'content-type': 'application/json' };
  return request;
}

// The merged Misty row as migration 111 writes it (the harness truncates
// bot_profiles between tests, so each test re-inserts what it needs).
async function insertMistyProfile(): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO bot_profiles
         (id, display_name, bio, owner_type, active_engine_id, default_game_spec_id,
          supported_game_spec_ids, play_initial_ms, play_increment_ms, visibility)
       VALUES ('misty', 'Misty', '', 'system', 'python-v2-v1.6', 'dark-chess',
               ARRAY['dark-chess', 'dark-xiangqi', 'banqi', 'jungle', 'jungle-flip'],
               180000, 2000, 'public')`,
    );
  } finally {
    await client.end();
  }
}

// jieqi PvE is behind a launch flag that isBotSpecPlayable resolves through the
// tenant registry, so a bot create for it rejects as unplayable with the flag
// off, whatever the pace logic does.
async function runSql(sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

async function withJieqiEnabled<T>(run: () => Promise<T>): Promise<T> {
  const before = process.env.MISTBOARD_JIEQI_ENABLED;
  process.env.MISTBOARD_JIEQI_ENABLED = 'true';
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.MISTBOARD_JIEQI_ENABLED;
    else process.env.MISTBOARD_JIEQI_ENABLED = before;
  }
}

async function insertBotProfile(
  id: string,
  displayName: string,
  visibility: 'private' | 'unlisted' | 'public',
  // Every row is written at the house 3+2, exactly as the real rows are: the
  // create route must resolve the pace from shared policy and ignore this.
  gameSpecId = 'dark-chess',
  engineId = 'python-v2-v1.6',
): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO bot_profiles
         (id, display_name, bio, owner_type, active_engine_id, default_game_spec_id,
          supported_game_spec_ids, play_initial_ms, play_increment_ms, visibility)
       VALUES ($1, $2, '', 'system', $5, $4,
               ARRAY[$4], 180000, 2000, $3)`,
      [id, displayName, visibility, gameSpecId, engineId],
    );
  } finally {
    await client.end();
  }
}

// An engine that cannot honor a pace must not be handed one: Misty's per-move
// cost in fog has a floor the 1s and 2s increments do not cover, so it loses on
// time in long games (#283). The picker narrows to paces that clear the floor;
// this is the defense in depth that a hand-crafted POST hits.
test('a fog PvE create that names no pace starts at the bot default, not the house default', async () => {
  // The room factory's default clock is the house 3+2 — the pace the floor
  // exists to refuse (#283). Callers that omit a time control (the prod engine
  // smokes, API clients) would bypass the floor entirely if it only validated
  // explicit input, so an omitted pace RESOLVES to the bot default here.
  const startedPaces: (RoomTimeControl | undefined)[] = [];
  const base = createContext({
    createRoom: async (mode, _variant, _engineId, timeControl) => {
      startedPaces.push(timeControl);
      return roomFixture({ id: 'defaulted-room', mode, timeControl });
    },
  });
  const ctx: HttpApiContext = { ...base, databaseRequired: false };

  const response = captureResponse();
  await tryHandle(ctx, jsonPost({ mode: 'pve', variant: 'dark-chess' }), response, '/api/rooms');
  assert.equal(response.status, 201);

  // A human game with no named pace still takes the room factory default: the
  // bot default is a PvE rule, not a new global default.
  const human = captureResponse();
  await tryHandle(ctx, jsonPost({ mode: 'pvp', variant: 'dark-chess' }), human, '/api/rooms');
  assert.equal(human.status, 201);

  assert.deepEqual(startedPaces, [{ initialMs: 600_000, incrementMs: 5_000 }, undefined]);
});

// An omitted side means "nobody asked", and nobody asking must not cost the
// player the opening move. Every tenant route already reads it that way through
// resolveFirstMoverHumanSeat; chess and fog chess used to coin-flip instead, so
// the same request produced a different contract depending on the variant.
test('a fog PvE create that names no side seats the human as White', async () => {
  const engineSeats: ('white' | 'black' | undefined)[] = [];
  const base = createContext({
    createRoom: async (mode, variant, _engineId, timeControl, _rated, options) => {
      engineSeats.push(options?.engineColor);
      return roomFixture({ id: 'sided-room', mode, timeControl, variant });
    },
  });
  const ctx: HttpApiContext = { ...base, databaseRequired: false };

  const omitted = captureResponse();
  await tryHandle(ctx, jsonPost({ mode: 'pve', variant: 'dark-chess' }), omitted, '/api/rooms');
  assert.equal(omitted.status, 201);

  // An explicit pick is still honored, and still names the HUMAN's seat.
  const chosen = captureResponse();
  await tryHandle(
    ctx,
    jsonPost({ mode: 'pve', variant: 'dark-chess', preferredColor: 'black' }),
    chosen,
    '/api/rooms',
  );
  assert.equal(chosen.status, 201);

  assert.deepEqual(engineSeats, ['black', 'white']);
});

// One live bot game at a time per account or guest browser (#1459). A second
// timed bot game is refused with the game in progress, so the client can link
// to it; friend rooms, the admin Banqi canary and requests with no identity
// (release smokes, engine probes) are untouched.
function liveBotRoom(id: string, deviceId: string, overrides: Partial<Room> = {}): Room {
  const at = Date.now() - 1_000;
  return {
    ...roomFixture({ id, mode: 'pve', variant: 'dark-chess' }),
    events: [{ type: 'move-played', at }],
    mode: 'pve',
    projection: {
      state: { status: { type: 'playing', turn: 'white' } },
      seats: { white: 'client-human-1', black: 'python-v2-v1.6' },
    },
    seatTokens: { white: { deviceId, revokedAt: null, userId: null } },
    timeControl: { initialMs: 600_000, incrementMs: 5_000 },
    ...overrides,
  } as unknown as Room;
}

function withDevice(request: IncomingMessage, deviceId: string): IncomingMessage {
  request.headers['x-mistboard-device-id'] = deviceId;
  return request;
}

test('a second live bot game from the same guest browser is refused with the game in progress (#1459)', async () => {
  const created: string[] = [];
  const base = createContext({
    createRoom: async (mode, variant) => {
      created.push(mode);
      return roomFixture({ id: `new-${created.length}`, mode, variant });
    },
  });
  const ctx: HttpApiContext = { ...base, databaseRequired: false };
  ctx.rooms.set('bot-live', liveBotRoom('bot-live', 'device-guest-1'));

  const refused = captureResponse();
  await tryHandle(
    ctx,
    withDevice(jsonPost({ mode: 'pve', variant: 'dark-chess' }), 'device-guest-1'),
    refused,
    '/api/rooms',
  );
  assert.equal(refused.status, 409, refused.body);
  const body = JSON.parse(refused.body) as Record<string, unknown>;
  assert.equal(body.error, 'bot_game_in_progress');
  assert.equal(body.roomId, 'bot-live');
  assert.equal(body.url, '/room/bot-live');
  // Only the card entry rides along: no seat tokens, device ids or board.
  assert.ok(!refused.body.includes('device-guest-1'), refused.body);
  assert.ok(!refused.body.includes('"state"'), refused.body);

  // The same refusal for a bot game in another variant (the tenant routes).
  const tenant = captureResponse();
  await tryHandle(
    ctx,
    withDevice(jsonPost({ mode: 'pve', gameSpecId: 'banqi' }), 'device-guest-1'),
    tenant,
    '/api/rooms',
  );
  assert.equal(tenant.status, 409, tenant.body);

  // A friend room is never blocked, and another browser starts its bot game.
  const friend = captureResponse();
  await tryHandle(
    ctx,
    withDevice(jsonPost({ mode: 'pvp', variant: 'dark-chess' }), 'device-guest-1'),
    friend,
    '/api/rooms',
  );
  assert.equal(friend.status, 201, friend.body);
  const other = captureResponse();
  await tryHandle(
    ctx,
    withDevice(jsonPost({ mode: 'pve', variant: 'dark-chess' }), 'device-guest-2'),
    other,
    '/api/rooms',
  );
  assert.equal(other.status, 201, other.body);
  // No identity at all (release smokes, engine probes): not limited.
  const anonymous = captureResponse();
  await tryHandle(ctx, jsonPost({ mode: 'pve', variant: 'dark-chess' }), anonymous, '/api/rooms');
  assert.equal(anonymous.status, 201, anonymous.body);
  assert.deepEqual(created, ['pvp', 'pve', 'pve']);
});

test('creating bot rooms first and joining them later is refused at the second create (#1459)', async () => {
  let ctx: HttpApiContext;
  let made = 0;
  const base = createContext({
    createRoom: async () => {
      made += 1;
      // Open and unjoined: no seat token yet, as right after the create answer.
      const room = liveBotRoom(`made-${made}`, 'unused', { seatTokens: {} } as Partial<Room>);
      ctx.rooms.set(room.id, room);
      return room;
    },
  });
  ctx = { ...base, databaseRequired: false };
  const post = (device: string) =>
    withDevice(jsonPost({ mode: 'pve', variant: 'dark-chess' }), device);

  const first = captureResponse();
  await tryHandle(ctx, post('device-burst-1'), first, '/api/rooms');
  assert.equal(first.status, 201, first.body);
  const second = captureResponse();
  await tryHandle(ctx, post('device-burst-1'), second, '/api/rooms');
  assert.equal(second.status, 409, second.body);
  assert.equal(JSON.parse(second.body).roomId, 'made-1');
  // Another browser is not affected.
  const other = captureResponse();
  await tryHandle(ctx, post('device-burst-2'), other, '/api/rooms');
  assert.equal(other.status, 201, other.body);
  // Once the first room ends, the next create goes through.
  ctx.rooms.delete('made-1');
  const after = captureResponse();
  await tryHandle(ctx, post('device-burst-1'), after, '/api/rooms');
  assert.equal(after.status, 201, after.body);
  assert.equal(made, 3);
});

test('a stats-excluded (test) account may run a second bot game; a counted account may not (#1459)', async () => {
  const ctx: HttpApiContext = { ...createContext({}), databaseRequired: false };
  ctx.rooms.set(
    'bot-live',
    liveBotRoom('bot-live', 'device-acct-1', {
      seatTokens: { white: { deviceId: 'device-acct-1', revokedAt: null, userId: 'u-tester' } },
    } as Partial<Room>),
  );
  const body = { mode: 'pve', variant: 'dark-chess' };
  const account = (statsExcludedAt: Date | null) =>
    ({ id: 'u-tester', statsExcludedAt }) as unknown as Parameters<typeof refusesSecondBotGame>[4];

  const counted = captureResponse();
  assert.equal(
    await refusesSecondBotGame(
      ctx,
      withDevice(jsonPost(body), 'device-acct-2'),
      counted,
      body,
      account(null),
    ),
    true,
  );
  assert.equal(counted.status, 409);

  const tester = captureResponse();
  assert.equal(
    await refusesSecondBotGame(
      ctx,
      withDevice(jsonPost(body), 'device-acct-2'),
      tester,
      body,
      account(new Date('2026-01-01T00:00:00Z')),
    ),
    false,
  );
});

test('a finished, paused or correspondence bot game does not block a new one (#1459)', async () => {
  for (const [label, overrides] of [
    [
      'finished',
      {
        projection: {
          state: { status: { type: 'finished', result: 'white' } },
          seats: { white: 'client-human-1', black: 'python-v2-v1.6' },
        },
      },
    ],
    [
      'paused',
      {
        projection: {
          paused: true,
          state: { status: { type: 'playing', turn: 'white' } },
          seats: { white: 'client-human-1', black: 'python-v2-v1.6' },
        },
      },
    ],
    ['correspondence', { timeControl: { initialMs: 86_400_000, incrementMs: 0, daysPerMove: 1 } }],
  ] as const) {
    const ctx: HttpApiContext = { ...createContext(), databaseRequired: false };
    ctx.rooms.set(
      'bot-old',
      liveBotRoom('bot-old', 'device-guest-1', overrides as unknown as Partial<Room>),
    );
    const response = captureResponse();
    await tryHandle(
      ctx,
      withDevice(jsonPost({ mode: 'pve', variant: 'dark-chess' }), 'device-guest-1'),
      response,
      '/api/rooms',
    );
    assert.equal(response.status, 201, `${label}: ${response.body}`);
  }
});

test('the admin Banqi engine canary is exempt from the one-bot-game limit (#1459)', async () => {
  const ctx: HttpApiContext = { ...createContext(), databaseRequired: false };
  ctx.rooms.set('bot-live', liveBotRoom('bot-live', 'device-guest-1'));
  const response = captureResponse();
  await tryHandle(
    ctx,
    withDevice(
      jsonPost({
        engineId: 'private-banqi-worker',
        gameSpecId: 'banqi',
        internalEngineTest: true,
        mode: 'pve',
      }),
      'device-guest-1',
    ),
    response,
    '/api/rooms',
  );
  // Not the limit's 409: the canary path answers for itself (admin_required
  // for this signed-out request).
  assert.notEqual(response.status, 409, response.body);
  assert.match(response.body, /admin_required/);
});

// Custom time (#1375): a casual Fog Chess friend game takes any pace in the room
// clock range. A bot game takes only 5+5 and 10+5 (#1431, decided 2026-12-14):
// the bot holds an engine seat for the whole game, so a custom pace, 15+10 or
// Classical is refused before a seat is reserved.
test('fog chess rooms take a custom pace for friends, a bot game only 5+5 or 10+5 (#1431)', async () => {
  const startedPaces: (RoomTimeControl | undefined)[] = [];
  let reservations = 0;
  const base = createContext({
    createRoom: async (mode, _variant, _engineId, timeControl) => {
      startedPaces.push(timeControl);
      return roomFixture({ id: 'custom-room', mode, timeControl });
    },
  });
  const ctx: HttpApiContext = {
    ...base,
    databaseRequired: false,
    reserveLiveEngineSeat: async (...args) => {
      reservations += 1;
      return base.reserveLiveEngineSeat(...args);
    },
  };
  const create = async (mode: 'pve' | 'pvp', timeControl: RoomTimeControl) => {
    const response = captureResponse();
    const handled = await tryHandle(
      ctx,
      jsonPost({ mode, variant: 'dark-chess', rated: false, timeControl }),
      response,
      '/api/rooms',
    );
    assert.equal(handled, true);
    return response;
  };

  // A friend game: no floor, anywhere in the room clock range.
  for (const timeControl of [
    { initialMs: 30_000, incrementMs: 0 },
    { initialMs: 2_700_000, incrementMs: 15_000 },
  ]) {
    const response = await create('pvp', timeControl);
    assert.equal(response.status, 201, JSON.stringify(timeControl));
  }

  // A bot game at a custom pace (above the old 5+5 floor too) or at 30+20 is
  // refused before a room or a seat exists.
  for (const timeControl of [
    { initialMs: 900_000, incrementMs: 10_000 },
    { initialMs: 2_700_000, incrementMs: 15_000 },
    { initialMs: 1_800_000, incrementMs: 20_000 },
    { initialMs: 240_000, incrementMs: 10_000 },
    { initialMs: 30_000, incrementMs: 0 },
  ]) {
    const response = await create('pve', timeControl);
    assert.equal(response.status, 400, JSON.stringify(timeControl));
    assert.deepEqual(JSON.parse(response.body), { error: 'engine_time_control_unsupported' });
  }
  assert.equal(reservations, 0);

  // 5+5 and 10+5 start, at exactly the pace asked for.
  for (const timeControl of [
    { initialMs: 300_000, incrementMs: 5_000 },
    { initialMs: 600_000, incrementMs: 5_000 },
  ]) {
    const response = await create('pve', timeControl);
    assert.equal(response.status, 201, JSON.stringify(timeControl));
  }

  assert.deepEqual(startedPaces, [
    { initialMs: 30_000, incrementMs: 0 },
    { initialMs: 2_700_000, incrementMs: 15_000 },
    { initialMs: 300_000, incrementMs: 5_000 },
    { initialMs: 600_000, incrementMs: 5_000 },
  ]);
});

// #1431: a full worker answers 503 engine_busy and logs one `live_engine_busy`
// line, apart from an unreachable worker's `live_engine_reservation_failed`.
test('a fog chess bot create on a full worker answers engine_busy and logs live_engine_busy', async (t) => {
  const warnings: Array<Record<string, unknown>> = [];
  t.mock.method(logger, 'warn', (fields: Record<string, unknown>) => warnings.push(fields));
  const createWith = async (error: InternalEngineClientError) => {
    const base = createContext({
      reserveLiveEngineSeat: async () => {
        throw error;
      },
    });
    const response = captureResponse();
    await tryHandle(
      { ...base, databaseRequired: false },
      jsonPost({
        mode: 'pve',
        variant: 'dark-chess',
        timeControl: { initialMs: 600_000, incrementMs: 5_000 },
      }),
      response,
      '/api/rooms',
    );
    return response;
  };

  const full = await createWith(
    new InternalEngineClientError('http_error', 'engine_capacity_full', { status: 429 }),
  );
  assert.equal(full.status, 503);
  assert.deepEqual(JSON.parse(full.body), { error: 'engine_busy' });

  const down = await createWith(new InternalEngineClientError('timeout', 'timed out'));
  assert.equal(down.status, 503);
  assert.deepEqual(JSON.parse(down.body), { error: 'engine_unavailable' });

  assert.deepEqual(
    warnings.map((fields) => [fields.kind, fields.game_spec_id, fields.status]),
    [
      ['live_engine_busy', 'dark-chess', 429],
      ['live_engine_reservation_failed', 'dark-chess', null],
    ],
  );
});

test('room creation rejects a fog chess bot game at a pace the engine cannot honor', async () => {
  for (const timeControl of [
    { initialMs: 180_000, incrementMs: 2_000 },
    { initialMs: 60_000, incrementMs: 1_000 },
  ]) {
    const response = captureResponse();
    const handled = await tryHandle(
      createContext(),
      jsonPost({ mode: 'pve', variant: 'dark-chess', timeControl }),
      response,
      '/api/rooms',
    );

    assert.equal(handled, true);
    assert.equal(response.status, 400);
    assert.deepEqual(JSON.parse(response.body), { error: 'engine_time_control_unsupported' });
  }
});

test('the engine floor admits 5+5 and 10+5 and leaves human games alone', async () => {
  // Collected rather than assigned to a `let`: a callback write does not narrow,
  // so reading a property off the captured value would type as `never`.
  const startedPaces: (RoomTimeControl | undefined)[] = [];
  const base = createContext({
    createRoom: async (mode, _variant, _engineId, timeControl) => {
      startedPaces.push(timeControl);
      return roomFixture({ id: 'paced-room', mode, timeControl });
    },
  });
  // No Postgres in this unit path; the floor is checked before the persistence gate.
  const ctx: HttpApiContext = { ...base, databaseRequired: false };

  for (const initialMs of [300_000, 600_000]) {
    const floored = captureResponse();
    await tryHandle(
      ctx,
      jsonPost({
        mode: 'pve',
        variant: 'dark-chess',
        timeControl: { initialMs, incrementMs: 5_000 },
      }),
      floored,
      '/api/rooms',
    );
    assert.equal(floored.status, 201, `${initialMs}+5000`);
  }
  assert.deepEqual(startedPaces, [
    { initialMs: 300_000, incrementMs: 5_000 },
    { initialMs: 600_000, incrementMs: 5_000 },
  ]);

  // PvP at the same pace the bot is refused: the floor belongs to the engine,
  // not to Fog Chess, so humans keep every official control.
  const human = captureResponse();
  await tryHandle(
    ctx,
    jsonPost({
      mode: 'pvp',
      variant: 'dark-chess',
      timeControl: { initialMs: 180_000, incrementMs: 2_000 },
    }),
    human,
    '/api/rooms',
  );
  assert.equal(human.status, 201);
  assert.deepEqual(startedPaces, [
    { initialMs: 300_000, incrementMs: 5_000 },
    { initialMs: 600_000, incrementMs: 5_000 },
    { initialMs: 180_000, incrementMs: 2_000 },
  ]);
});

// How the two people were paired (#1229): every PvP create on this route is a
// friend link (a correspondence invite is its own value), and the scope ends
// with the request.
test('a PvP chess room is created inside the friend-link pairing scope (#1229)', async () => {
  const pairings: (string | undefined)[] = [];
  const base = createContext({
    createRoom: async (mode, variant) => {
      pairings.push(currentRoomPairing());
      return roomFixture({ id: 'paired-room', mode, variant });
    },
  });
  const ctx: HttpApiContext = { ...base, databaseRequired: false };
  const response = captureResponse();
  await tryHandle(ctx, jsonPost({ mode: 'pvp', variant: 'dark-chess' }), response, '/api/rooms');
  assert.equal(response.status, 201);
  assert.deepEqual(pairings, ['friend-link']);
  assert.equal(currentRoomPairing(), undefined);
});

test('a tenant room and a correspondence invite each create inside their own pairing scope (#1229)', async () => {
  const specId = CORRESPONDENCE_ELIGIBLE_SPEC_IDS.find((id) =>
    registeredVariantTenants().some(
      (entry) => entry.gameSpecId === id && entry.createCorrespondenceRoom,
    ),
  );
  assert.ok(specId, 'a tenant spec with a correspondence invite factory');
  const registration = registeredVariantTenants().find((entry) => entry.gameSpecId === specId)!;
  const seen: { route: string; pairing: string | undefined }[] = [];
  const http = registration.http as { handleCreate: typeof registration.http.handleCreate };
  const originalHandleCreate = http.handleCreate;
  const originalCorrespondence = registration.createCorrespondenceRoom;
  const flagBefore = process.env.MISTBOARD_CORRESPONDENCE_ENABLED;
  http.handleCreate = async (_ctx, _request, response) => {
    seen.push({ route: 'tenant', pairing: currentRoomPairing() });
    response.writeHead(201, { 'content-type': 'application/json' });
    response.end('{}');
  };
  (registration as { createCorrespondenceRoom?: unknown }).createCorrespondenceRoom = async () => {
    seen.push({ route: 'correspondence', pairing: currentRoomPairing() });
    return { ok: true, room: { id: 'invite-room', gameSpecId: specId } };
  };
  process.env.MISTBOARD_CORRESPONDENCE_ENABLED = 'true';
  try {
    const ctx = {
      ...createContext(),
      databaseRequired: false,
      isPersistenceInitialized: () => true,
    } as HttpApiContext;
    const live = captureResponse();
    await tryHandle(ctx, jsonPost({ mode: 'pvp', gameSpecId: specId }), live, '/api/rooms');
    assert.equal(live.status, 201, live.body);
    const invite = captureResponse();
    await tryHandle(
      ctx,
      jsonPost({ mode: 'correspondence', gameSpecId: specId, daysPerMove: 3 }),
      invite,
      '/api/rooms',
    );
    assert.equal(invite.status, 201, invite.body);
  } finally {
    http.handleCreate = originalHandleCreate;
    (registration as { createCorrespondenceRoom?: unknown }).createCorrespondenceRoom =
      originalCorrespondence;
    if (flagBefore === undefined) delete process.env.MISTBOARD_CORRESPONDENCE_ENABLED;
    else process.env.MISTBOARD_CORRESPONDENCE_ENABLED = flagBefore;
  }
  assert.deepEqual(seen, [
    { route: 'tenant', pairing: 'friend-link' },
    { route: 'correspondence', pairing: 'correspondence-friend-link' },
  ]);
});
