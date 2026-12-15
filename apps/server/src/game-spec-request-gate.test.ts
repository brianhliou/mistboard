import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
import { GAME_SPECS, gameSpecForId, RETIRED_GAME_SPEC_IDS } from '@mistboard/game';
import { chineseCheckersRooms } from './chinese-checkers-registration.js';
import { chineseCheckersEnabled, goEnabled, gomokuEnabled } from './feature-flags.js';
import { gateGameSpecRequest } from './game-spec-request-gate.js';
import { goRooms } from './go-registration.js';
import { gomokuRooms } from './gomoku-registration.js';
import type { HttpApiContext } from './routes/lib.js';
import { tryHandle } from './routes/rooms.js';
// Importing register-tenants registers every tenant (module-scope side effect
// of each *-registration.ts module), so the registry-driven test below sees
// the same tenant set the server boots with.
import './variant-tenant/register-tenants.js';
import { registeredVariantTenants, variantTenantForSpecId } from './variant-tenant/registry.js';

test('game spec gate passes current chess requests', () => {
  assert.deepEqual(gateGameSpecRequest({ variant: 'dark-chess' }), { type: 'pass' });
  assert.deepEqual(gateGameSpecRequest({ gameSpecId: 'dark-chess' }), { type: 'pass' });
  assert.deepEqual(gateGameSpecRequest({}), { type: 'pass' });
  // The WS dispatch passes url.searchParams.get('gameSpecId'), so an absent
  // query param arrives as null: treat it like undefined.
  assert.deepEqual(gateGameSpecRequest({ gameSpecId: null }), { type: 'pass' });
});

test('the chess-stack gate still rejects Gomoku; only its registered tenant serves it', () => {
  for (const enabled of [false, true]) {
    withFlag('MISTBOARD_GOMOKU_ENABLED', enabled, () => {
      assert.equal(gomokuEnabled(), enabled);
      assert.equal(
        registeredVariantTenants().some((tenant) => tenant.gameSpecId === 'gomoku'),
        true,
      );
      for (const input of [{ gameSpecId: 'gomoku' }, { variant: 'gomoku' }]) {
        assert.deepEqual(gateGameSpecRequest(input), {
          type: 'reject',
          error: enabled ? 'gomoku_not_integrated' : 'gomoku_disabled',
          httpStatus: enabled ? 501 : 404,
          wsCloseReason: enabled ? 'game spec not integrated' : 'game spec disabled',
        });
      }
    });
  }
});

test('POST /api/rooms admits only flag-enabled Gomoku PvP and PvE; legacy selectors stay closed', async () => {
  const name = 'MISTBOARD_GOMOKU_ENABLED';
  const before = process.env[name];
  try {
    for (const value of [undefined, 'false', '1', 'true']) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
      assert.equal(gomokuEnabled(), value === 'true');
      for (const mode of ['pvp', 'pve']) {
        for (const selector of [{ gameSpecId: 'gomoku' }, { variant: 'gomoku' }]) {
          const request = Readable.from([
            Buffer.from(JSON.stringify({ ...selector, mode })),
          ]) as unknown as IncomingMessage;
          request.method = 'POST';
          request.headers = {};
          let status = 0;
          let payload = '';
          const response = {
            writeHead(code: number) {
              status = code;
            },
            end(body: string) {
              payload = body;
            },
          } as unknown as ServerResponse;
          // No chess room factory: a fallback into chess must fail.
          assert.equal(
            await tryHandle(
              {
                databaseRequired: false,
                refusesCreate: () => false,
                drainDeadlineMs: () => null,
              } as unknown as HttpApiContext,
              request,
              response,
              '/api/rooms',
            ),
            true,
          );
          const enabled = value === 'true';
          if (enabled && 'gameSpecId' in selector && mode === 'pve') {
            // The bot runs in the human's browser (#768 build 3); the room still
            // opens unrated through the same gate.
            assert.equal(status, 201);
            const data = JSON.parse(payload);
            assert.match(data.roomId, /^gmk_/);
            assert.equal(data.mode, 'pve');
            assert.equal(data.gameSpecId, 'gomoku');
            assert.equal(data.rated, false);
          } else if (enabled && 'gameSpecId' in selector && mode === 'pvp') {
            assert.equal(status, 201);
            const data = JSON.parse(payload);
            assert.match(data.roomId, /^gmk_/);
            // Every field read by room navigation and the setup/lobby handoff.
            assert.deepEqual(data, {
              roomId: data.roomId,
              url: `/room/${data.roomId}`,
              mode: 'pvp',
              gameSpecId: 'gomoku',
              rated: false,
              region: 'global',
              timeControl: { initialMs: 300_000, incrementMs: 0 },
            });
          } else {
            assert.equal(status, enabled ? 501 : 404);
            assert.deepEqual(JSON.parse(payload), {
              error: !enabled
                ? 'gomoku_disabled'
                : 'gameSpecId' in selector
                  ? 'gomoku_unsupported_surface'
                  : 'gomoku_not_integrated',
            });
          }
        }
      }
    }
  } finally {
    gomokuRooms.clear();
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  }
});

test('the chess-stack gate rejects Go 9x9 whatever the flag; only its tenant serves it', () => {
  for (const enabled of [false, true]) {
    withFlag('MISTBOARD_GO_ENABLED', enabled, () => {
      assert.equal(goEnabled(), enabled);
      assert.equal(
        registeredVariantTenants().some((tenant) => tenant.gameSpecId === 'go'),
        true,
      );
      for (const input of [{ gameSpecId: 'go' }, { variant: 'go' }]) {
        assert.deepEqual(gateGameSpecRequest(input), {
          type: 'reject',
          error: enabled ? 'go_not_integrated' : 'go_disabled',
          httpStatus: enabled ? 501 : 404,
          wsCloseReason: enabled ? 'game spec not integrated' : 'game spec disabled',
        });
      }
    });
  }
});

test('POST /api/rooms opens Go 9x9 by its gameSpecId only with the flag on, against the bot or between people (admins: go-access.test.ts)', async () => {
  const name = 'MISTBOARD_GO_ENABLED';
  const before = process.env[name];
  try {
    for (const value of [undefined, 'false', '1', 'true']) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
      const enabled = value === 'true';
      assert.equal(goEnabled(), enabled);
      for (const mode of ['pvp', 'pve']) {
        for (const selector of [{ gameSpecId: 'go' }, { variant: 'go' }]) {
          const request = Readable.from([
            Buffer.from(JSON.stringify({ ...selector, mode, engineId: 'go-bot-level-3' })),
          ]) as unknown as IncomingMessage;
          request.method = 'POST';
          request.headers = {};
          let status = 0;
          let payload = '';
          const response = {
            writeHead(code: number) {
              status = code;
            },
            end(body: string) {
              payload = body;
            },
          } as unknown as ServerResponse;
          assert.equal(
            await tryHandle(
              {
                databaseRequired: false,
                refusesCreate: () => false,
                drainDeadlineMs: () => null,
              } as unknown as HttpApiContext,
              request,
              response,
              '/api/rooms',
            ),
            true,
          );
          // A casual room between people opens too, since the invite-link
          // play of 190c12c09; only the legacy selector stays closed.
          if (enabled && 'gameSpecId' in selector) {
            assert.equal(status, 201);
            const data = JSON.parse(payload);
            assert.match(data.roomId, /^go_/);
            assert.equal(data.mode, mode);
            assert.equal(data.gameSpecId, 'go');
            assert.equal(data.rated, false);
          } else {
            assert.equal(status, enabled ? 501 : 404);
            assert.deepEqual(JSON.parse(payload), {
              error: enabled ? 'go_not_integrated' : 'go_disabled',
            });
          }
        }
      }
    }
  } finally {
    goRooms.clear();
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  }
});

// Rated Go (#1231) goes through the generic rated gate, as Chinese checkers
// does: refused with rated play off, and for a guest with it on; a rated bot
// game is refused at any setting; hidden behind the flag either way (an admin
// with the flag off: go-access.test.ts).
test('POST /api/rooms: rated Go needs the flag, a pvp room and an account', async () => {
  const name = 'MISTBOARD_GO_ENABLED';
  const before = process.env[name];
  const ratedBefore = process.env.MISTBOARD_RATED_ENABLED;
  const post = async (body: Record<string, unknown>) => {
    const request = Readable.from([
      Buffer.from(JSON.stringify(body)),
    ]) as unknown as IncomingMessage;
    request.method = 'POST';
    request.headers = {};
    let status = 0;
    let payload = '';
    const response = {
      writeHead(code: number) {
        status = code;
      },
      end(text: string) {
        payload = text;
      },
    } as unknown as ServerResponse;
    await tryHandle(
      {
        databaseRequired: false,
        refusesCreate: () => false,
        drainDeadlineMs: () => null,
      } as unknown as HttpApiContext,
      request,
      response,
      '/api/rooms',
    );
    return { status, data: JSON.parse(payload) as Record<string, unknown> };
  };
  const timeControl = { initialMs: 180_000, incrementMs: 2_000 };
  try {
    for (const enabled of [false, true]) {
      if (enabled) process.env[name] = 'true';
      else delete process.env[name];
      const disabled = { status: 404, data: { error: 'go_disabled' } };
      for (const [rated, expected] of [
        ['false', { status: 403, data: { error: 'rated_disabled' } }],
        ['true', { status: 401, data: { error: 'rated_requires_account' } }],
      ] as const) {
        process.env.MISTBOARD_RATED_ENABLED = rated;
        assert.deepEqual(
          await post({ gameSpecId: 'go', mode: 'pvp', rated: true, timeControl }),
          enabled ? expected : disabled,
          `rated pvp with rated play ${rated}`,
        );
        assert.deepEqual(
          await post({
            gameSpecId: 'go',
            mode: 'pve',
            engineId: 'go-bot-level-3',
            rated: true,
            timeControl,
          }),
          enabled ? { status: 501, data: { error: 'go_unsupported_surface' } } : disabled,
          `rated pve with rated play ${rated}`,
        );
      }
    }
  } finally {
    goRooms.clear();
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
    if (ratedBefore === undefined) delete process.env.MISTBOARD_RATED_ENABLED;
    else process.env.MISTBOARD_RATED_ENABLED = ratedBefore;
  }
});

test('game spec gate leaves free-string variants to parseVariantId', () => {
  // parseVariantId (routes/lib.ts) owns the legacy collapse: every free string
  // maps to plain dark chess. Legacy clients rely on that, so the gate only
  // rejects a variant string that names a known non-chess spec, a retired
  // spec, or a deleted Draft960 spelling (a client that asked for the draft
  // must not silently get a Fog Chess room without one).
  assert.deepEqual(gateGameSpecRequest({ variant: 'fog' }), { type: 'pass' });
  assert.deepEqual(gateGameSpecRequest({ variant: 'anything-else' }), { type: 'pass' });
  for (const variant of ['draft960', 'dark-draft960', 'fog-draft960']) {
    const decision = gateGameSpecRequest({ variant });
    assert.equal(decision.type === 'reject' && decision.error, 'unknown_game_spec', variant);
    assert.equal(decision.type === 'reject' && decision.httpStatus, 404, variant);
  }
});

test('game spec gate rejects unknown game spec ids', () => {
  // Fail closed: an id the registry does not know cannot be served by the
  // chess stack, and passing it would silently create a dark-chess room.
  for (const gameSpecId of ['fog', 'not-a-spec', '', 42]) {
    assert.deepEqual(
      gateGameSpecRequest({ gameSpecId }),
      {
        type: 'reject',
        error: 'unknown_game_spec',
        httpStatus: 404,
        wsCloseReason: 'unknown game spec',
      },
      `gameSpecId ${JSON.stringify(gameSpecId)}`,
    );
  }
});

test('game spec gate treats legacy Dark Xiangqi variant requests as disabled by default', () => {
  withFlag('MISTBOARD_DARK_XIANGQI_ENABLED', false, () => {
    assert.deepEqual(gateGameSpecRequest({ variant: 'dark-xiangqi' }), {
      type: 'reject',
      error: 'dark_xiangqi_disabled',
      httpStatus: 404,
      wsCloseReason: 'game spec disabled',
    });
  });
});

const RETIRED = {
  type: 'reject',
  error: 'retired_game_spec',
  httpStatus: 410,
  wsCloseReason: 'game spec retired',
} as const;

test('game spec gate refuses every retired spec, by id and by legacy variant, whatever the flag', () => {
  // Retirement is decided in packages/game (runtimeStatus 'retired'); the
  // gate reads it and never consults a launch flag for a retired id. Fortress
  // and Atomic Xiangqi retired on 2026-10-11 with their tenants kept, so their
  // finished games replay while every create path answers 410. Hong Kong
  // mahjong followed on 2026-11-06.
  assert.deepEqual([...RETIRED_GAME_SPEC_IDS].sort(), [
    'atomic-xiangqi',
    'fortress-xiangqi',
    'mahjong',
  ]);
  for (const id of RETIRED_GAME_SPEC_IDS) {
    assert.deepEqual(gateGameSpecRequest({ gameSpecId: id }), RETIRED, `gameSpecId ${id}`);
    assert.deepEqual(gateGameSpecRequest({ variant: id }), RETIRED, `variant ${id}`);
  }
});

test('game spec gate answers the deleted Draft960 ids as unknown', () => {
  // dark-draft960 and its pre-rename alias fog-draft960 were deleted with the
  // draft phase (2026-09-12, #396): no spec, no alias, so 404 rather than 410.
  for (const gameSpecId of ['fog-draft960', 'dark-draft960']) {
    const decision = gateGameSpecRequest({ gameSpecId });
    assert.equal(decision.type === 'reject' && decision.error, 'unknown_game_spec', gameSpecId);
  }
});

// Unlaunched (#1232): the flag is the only door, and behind it the only rooms
// are casual: against the bot, or an invite room between two people. A rated
// or correspondence request is refused rather than opened, and a legacy
// selector never reaches the chess stack.
test('POST /api/rooms opens Chinese checkers only behind its flag; rated needs a pvp room and an account', async () => {
  const name = 'MISTBOARD_CHINESE_CHECKERS_ENABLED';
  const before = process.env[name];
  const ratedBefore = process.env.MISTBOARD_RATED_ENABLED;
  const post = async (body: Record<string, unknown>) => {
    const request = Readable.from([
      Buffer.from(JSON.stringify(body)),
    ]) as unknown as IncomingMessage;
    request.method = 'POST';
    request.headers = {};
    let status = 0;
    let payload = '';
    const response = {
      writeHead(code: number) {
        status = code;
      },
      end(text: string) {
        payload = text;
      },
    } as unknown as ServerResponse;
    assert.equal(
      await tryHandle(
        {
          databaseRequired: false,
          refusesCreate: () => false,
          drainDeadlineMs: () => null,
        } as unknown as HttpApiContext,
        request,
        response,
        '/api/rooms',
      ),
      true,
    );
    return { status, data: JSON.parse(payload) as Record<string, unknown> };
  };
  try {
    for (const value of [undefined, 'false', '1', 'true']) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
      const enabled = value === 'true';
      assert.equal(chineseCheckersEnabled(), enabled);
      for (const input of [{ gameSpecId: 'chinese-checkers' }, { variant: 'chinese-checkers' }]) {
        assert.deepEqual(gateGameSpecRequest(input), {
          type: 'reject',
          httpStatus: enabled ? 501 : 404,
          error: enabled ? 'chinese_checkers_not_integrated' : 'chinese_checkers_disabled',
          wsCloseReason: enabled ? 'game spec not integrated' : 'game spec disabled',
        });
      }
      const bot = await post({
        gameSpecId: 'chinese-checkers',
        mode: 'pve',
        preferredColor: 'red',
        engineId: 'chinese-checkers-level-1',
      });
      if (enabled) {
        assert.equal(bot.status, 201);
        assert.match(String(bot.data.roomId), /^ccp_/);
        assert.equal(bot.data.gameSpecId, 'chinese-checkers');
        assert.equal(bot.data.mode, 'pve');
        assert.equal(bot.data.rated, false);
      } else {
        assert.deepEqual(bot, { status: 404, data: { error: 'chinese_checkers_disabled' } });
      }
      // An invite room between two people: casual, its URL the link to send.
      const invite = await post({
        gameSpecId: 'chinese-checkers',
        mode: 'pvp',
        preferredColor: 'random',
        timeControl: { initialMs: 300_000, incrementMs: 5_000 },
      });
      if (enabled) {
        assert.equal(invite.status, 201, JSON.stringify(invite.data));
        assert.match(String(invite.data.roomId), /^ccp_/);
        assert.equal(invite.data.url, `/room/${invite.data.roomId}`);
        assert.equal(invite.data.mode, 'pvp');
        assert.equal(invite.data.rated, false);
        const room = chineseCheckersRooms.get(String(invite.data.roomId));
        assert.ok(room, 'the invite room is live');
        assert.equal(
          room.events.some((event) => event.type === 'seat-assigned'),
          false,
          'no bot takes the second seat of an invite room',
        );
      } else {
        assert.deepEqual(invite, { status: 404, data: { error: 'chinese_checkers_disabled' } });
      }
      // Rated PvP (#1232) is the generic rated gate's: refused with rated play
      // off, and for a guest with it on; hidden behind the flag either way.
      const ratedPvp = {
        gameSpecId: 'chinese-checkers',
        mode: 'pvp',
        rated: true,
        timeControl: { initialMs: 180_000, incrementMs: 2_000 },
      };
      for (const [rated, expected] of [
        ['false', { status: 403, data: { error: 'rated_disabled' } }],
        ['true', { status: 401, data: { error: 'rated_requires_account' } }],
      ] as const) {
        process.env.MISTBOARD_RATED_ENABLED = rated;
        assert.deepEqual(
          await post(ratedPvp),
          enabled ? expected : { status: 404, data: { error: 'chinese_checkers_disabled' } },
          `rated pvp with rated play ${rated}`,
        );
      }
      for (const refused of [
        { gameSpecId: 'chinese-checkers', mode: 'pve', rated: true },
        { gameSpecId: 'chinese-checkers', mode: 'pvp', daysPerMove: 3 },
      ]) {
        assert.deepEqual(
          await post(refused),
          enabled
            ? { status: 501, data: { error: 'chinese_checkers_unsupported_surface' } }
            : { status: 404, data: { error: 'chinese_checkers_disabled' } },
          JSON.stringify(refused),
        );
      }
      assert.deepEqual(await post({ variant: 'chinese-checkers', mode: 'pve' }), {
        status: enabled ? 501 : 404,
        data: { error: enabled ? 'chinese_checkers_not_integrated' : 'chinese_checkers_disabled' },
      });
      if (enabled) {
        assert.deepEqual(
          await post({ gameSpecId: 'chinese-checkers', mode: 'pve', engineId: 'rapfi-level-1' }),
          { status: 400, data: { error: 'invalid_engine' } },
        );
      }
    }
  } finally {
    chineseCheckersRooms.clear();
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
    if (ratedBefore === undefined) delete process.env.MISTBOARD_RATED_ENABLED;
    else process.env.MISTBOARD_RATED_ENABLED = ratedBefore;
  }
});

test('game spec gate keeps rejecting legacy variant spellings for tenant specs', () => {
  for (const variant of ['jieqi']) {
    assert.equal(gateGameSpecRequest({ variant }).type, 'reject', `variant ${variant}`);
  }
});

const FFQ_SELECTORS = [
  { gameSpecId: 'ffq-banqi' },
  { variant: 'ffq-banqi' },
  { gameSpecId: 'ffq-banqi', variant: 'ffq-banqi' },
  { gameSpecId: 'dark-chess', variant: 'ffq-banqi' },
  { gameSpecId: 'ffq-banqi', variant: 'dark-chess' },
  { gameSpecId: 'banqi', variant: 'ffq-banqi' },
  { gameSpecId: 'unknown', variant: 'ffq-banqi' },
];

const ffqRegistrations = (['hidden', 'casual'] as const).flatMap((surface) =>
  [false, true].map((registered) => ({ surface, registered })),
);
for (const { surface, registered } of ffqRegistrations) {
  for (const flag of [undefined, false, true]) {
    for (const accountRole of [null, 'player', 'admin'] as const) {
      test(`FFQ selectors: surface=${surface}, registered=${registered}, flag=${flag}, account=${accountRole ?? 'guest'}`, () => {
        const spec = gameSpecForId('ffq-banqi');
        const priorSurface = spec.publicSurface;
        spec.publicSurface = surface;
        const registration = variantTenantForSpecId('ffq-banqi');
        assert.ok(registration);
        const original = registration.gameSpecId;
        if (!registered) registration.gameSpecId = 'test-missing-ffq';
        try {
          withFlag('MISTBOARD_FFQ_BANQI_ENABLED', flag, () => {
            const enabled = flag === true && (surface === 'casual' || accountRole === 'admin');
            for (const input of FFQ_SELECTORS) {
              assert.deepEqual(
                gateGameSpecRequest(input, accountRole ? { accountRole } : null),
                enabled && registered
                  ? { type: 'pass' }
                  : {
                      type: 'reject',
                      error: enabled ? 'ffq_banqi_not_integrated' : 'ffq_banqi_disabled',
                      httpStatus: enabled ? 501 : 404,
                      wsCloseReason: enabled ? 'game spec not integrated' : 'game spec disabled',
                    },
                JSON.stringify(input),
              );
            }
          });
        } finally {
          registration.gameSpecId = original;
          spec.publicSurface = priorSurface;
        }
      });
    }
  }
}

test('FFQ registers its own tenant for enabled admin requests', () => {
  assert.equal(
    registeredVariantTenants().some((tenant) => tenant.gameSpecId === 'ffq-banqi'),
    true,
  );
});

test('game spec gate rejects every runtimeStatus future spec by canonical and legacy selectors', () => {
  // A kernel may exist before a tenant does. Known-but-unrouted must stay
  // distinguishable from unknown_game_spec, and neither selector may fall
  // through into a Fog Chess room. FFQ has its own flag/account matrix above.
  for (const spec of GAME_SPECS.filter(
    (s) => s.runtimeStatus === 'future' && s.id !== 'ffq-banqi',
  )) {
    for (const input of [{ gameSpecId: spec.id }, { variant: spec.id }]) {
      assert.deepEqual(
        gateGameSpecRequest(input),
        {
          type: 'reject',
          error: `${spec.id.replaceAll('-', '_')}_not_integrated`,
          httpStatus: 501,
          wsCloseReason: 'game spec not integrated',
        },
        JSON.stringify(input),
      );
    }
  }
});

test('game spec gate fails closed for every registered tenant spec', () => {
  // The gate guards the chess fallback: a tenant spec that passes here would
  // silently create a dark-chess room whenever the tenant registry misses
  // (e.g. a registration import dropped from register-tenants.ts). Tenants
  // with ownsSpecRouting=false (dark-chess correspondence) are skipped: the
  // chess stack IS that spec's primary surface (see variant-tenant/registry.ts).
  //
  // Exhaustiveness is enforced at compile time: GATED_GAME_SPECS in
  // game-spec-request-gate.ts satisfies a Record keyed by every non-chess
  // GameSpecId, so a new union member fails the build until it gets a gate
  // entry. This runtime loop stays as belt-and-braces against a spec landing
  // in CHESS_STACK_SPEC_IDS while a tenant still owns its routing.
  const tenants = registeredVariantTenants().filter((tenant) => tenant.ownsSpecRouting);
  assert.ok(tenants.length > 0, 'expected registered tenants; did register-tenants.ts load?');
  for (const tenant of tenants) {
    for (const input of [{ gameSpecId: tenant.gameSpecId }, { variant: tenant.gameSpecId }]) {
      assert.equal(
        gateGameSpecRequest(input).type,
        'reject',
        `${tenant.gameSpecId}: gate passed ${JSON.stringify(input)}; a registry miss would fall open into the chess stack (check the spec's entry in GATED_GAME_SPECS in game-spec-request-gate.ts)`,
      );
    }
  }
});

function withFlag(name: string, enabled: boolean | undefined, fn: () => void): void {
  const before = process.env[name];
  if (enabled === undefined) delete process.env[name];
  else process.env[name] = String(enabled);
  try {
    fn();
  } finally {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  }
}
