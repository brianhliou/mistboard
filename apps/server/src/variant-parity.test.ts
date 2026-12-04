import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { GAME_SPECS, type GameSpec, type GameSpecId } from '@mistboard/game';
import { FLAIR_KEYS } from './flair.js';
import { handleApiRequest } from './http-api.js';
import { close, getPool, init } from './persistence-db.js';
import { GAME_VARIANTS_BY_RATING_POOL } from './persistence-profiles.js';
import type { HttpApiContext } from './routes/lib.js';
import { isClientRoute } from './server-policy.js';
import { SHARED_ROOM_HTTP_SURFACES } from './variant-room-surfaces.js';
import './variant-tenant/register-tenants.js';
import { registeredVariantTenants } from './variant-tenant/registry.js';

// Step 1 of #1052: these are test declarations, not a second runtime registry.
// `rated` already exists. The manifest step will add `flair` and `routeBase`.
// Until then, public playable specs owe flair and a direct game route.
const KNOWN_FLAIR_GAPS = new Set<GameSpecId>([
  'ffq-banqi', // Public casual launch does not add variant flair.
  'three-kingdoms-banqi', // Launched without variant flair; pin the absence explicitly.
  'xiangqi-mahjong', // Launched without variant flair; do not silently skip it.
]);

type Declaration = GameSpec & { flair: boolean; routeBase: string | null };
const declarations: Declaration[] = GAME_SPECS.map((spec) => ({
  ...spec,
  flair: spec.publicSurface !== 'hidden',
  routeBase: spec.id === 'chess' ? null : spec.id === 'dark-chess' ? '/game' : `/${spec.id}/game`,
}));

const rootUrl = new URL('../../../', import.meta.url);
const root = fileURLToPath(rootUrl);
const readFile = (file: string) => readFileSync(new URL(file, rootUrl), 'utf8');

function latestRatingCheck(): Set<string> {
  // drift-check is a CLI with a top-level process.exit and no exports. Execute
  // only its actual helpers, verbatim, instead of copying its migration parser
  // or changing runtime tooling in this test-only issue.
  const source = readFile('scripts/drift-check.mjs');
  const helper = (name: string) => {
    const match = source.match(new RegExp(`function ${name}\\([^]*?\\n}`));
    assert.ok(match, `drift-check helper ${name} must remain discoverable`);
    return match[0];
  };
  const constraints = runInNewContext(
    `${helper('quotedValues')}\n${helper('latestNamedConstraints')}\nlatestNamedConstraints()`,
    {
      readFile,
      gitLines: (args: string[]) =>
        execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim().split('\n'),
    },
  ) as Map<string, Set<string>>;
  const values = constraints.get('user_ratings_variant_check');
  assert.ok(values, 'latest user_ratings CHECK must exist');
  return values;
}

const ratingCheck = latestRatingCheck();
const tenants = registeredVariantTenants();
const poolVariants: Readonly<Record<string, readonly string[]>> = GAME_VARIANTS_BY_RATING_POOL;

// Chess is study-only: its nominal `fog` metadata is shared with Fog Chess,
// not a claim on that pool (see its GAME_SPECS entry). Test absence using its
// own id, rather than incorrectly demanding removal of Fog Chess's CHECK.
const ownedPool = (spec: GameSpec) => (spec.id === 'chess' ? spec.id : spec.ratingPoolBase);

const surfaces = {
  'lobby supportsRated': (spec: Declaration) => {
    // Fog Chess's registration is correspondence-only, lobby:null. Its live
    // lobby is the legacy route in routes/lobby.ts, not a tenant capability.
    const expected = spec.rated === true && spec.id !== 'dark-chess';
    const actual = tenants.some((t) => t.gameSpecId === spec.id && t.lobby?.supportsRated);
    assert.equal(actual, expected, `${spec.id}: lobby supportsRated`);
  },
  GAME_VARIANTS_BY_RATING_POOL: (spec: Declaration) => {
    assert.equal(
      poolVariants[ownedPool(spec)]?.includes(spec.id) ?? false,
      spec.rated === true,
      `${spec.id}: GAME_VARIANTS_BY_RATING_POOL`,
    );
  },
  'latest user_ratings CHECK': (spec: Declaration) => {
    assert.equal(ratingCheck.has(ownedPool(spec)), spec.rated === true, `${spec.id}: rating CHECK`);
  },
  'server flair keys': (spec: Declaration) => {
    assert.equal(
      (FLAIR_KEYS as readonly string[]).includes(`variant-${spec.id}`),
      spec.flair && !KNOWN_FLAIR_GAPS.has(spec.id),
      `${spec.id}: server flair keys`,
    );
  },
  'client route prefixes': (spec: Declaration) => {
    const probe = `${spec.routeBase ?? `/${spec.id}/game`}/parity-room`;
    assert.equal(
      isClientRoute(probe),
      spec.routeBase !== null,
      `${spec.id}: client route prefixes`,
    );
  },
};

function assertParity(specs: readonly Declaration[], surface: keyof typeof surfaces): void {
  for (const spec of specs.filter((s) => s.runtimeStatus === 'live')) surfaces[surface](spec);
}

for (const surface of Object.keys(surfaces) as (keyof typeof surfaces)[]) {
  test(`variant parity: ${surface} for every live spec (on and off)`, () => {
    assertParity(declarations, surface);
  });
  test(`variant parity rejects planted Gomoku capability off: ${surface}`, () => {
    // Like publicSpecPredicate, feed the SAME checker a copied spec list.
    // All actual surfaces stay untouched, so a forgotten hand-list entry is
    // distinguishable from changing both expected and actual together.
    const planted = declarations.map((spec) =>
      spec.id !== 'gomoku'
        ? spec
        : {
            ...spec,
            ...(surface === 'server flair keys'
              ? { flair: false }
              : surface === 'client route prefixes'
                ? { routeBase: null }
                : { rated: false }),
          },
    );
    assert.throws(() => assertParity(planted, surface), {
      code: 'ERR_ASSERTION',
      message: /gomoku/,
    });
  });
}

for (const surface of [
  'lobby supportsRated',
  'GAME_VARIANTS_BY_RATING_POOL',
  'latest user_ratings CHECK',
] as const) {
  test(`variant parity rejects planted Three Kingdoms rated off: ${surface}`, () => {
    const planted = declarations.map((spec) =>
      spec.id === 'three-kingdoms-banqi' ? { ...spec, rated: false } : spec,
    );
    assert.throws(() => assertParity(planted, surface), {
      code: 'ERR_ASSERTION',
      message: /three-kingdoms-banqi/,
    });
  });
}

test('known flair gaps are live, public, and still absent from the server allowlist', () => {
  for (const id of KNOWN_FLAIR_GAPS) {
    const spec = declarations.find((s) => s.id === id);
    assert.equal(spec?.runtimeStatus, 'live');
    assert.equal(spec?.flair, true);
    assert.equal((FLAIR_KEYS as readonly string[]).includes(`variant-${id}`), false);
  }
});

async function invokeApi(
  ctx: HttpApiContext,
  method: string,
  url: string,
  body?: Record<string, unknown>,
): Promise<{ status: number; body: string }> {
  const payload = body ? JSON.stringify(body) : '';
  const request = Object.assign(Readable.from(payload ? [Buffer.from(payload)] : []), {
    method,
    url,
    headers: {
      cookie: 'mistboard_session=parity.token',
      ...(payload ? { 'content-type': 'application/json' } : {}),
    },
  }) as unknown as IncomingMessage;
  let status = 0;
  let responseBody = '';
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const response = Object.assign(
    new Writable({
      write(chunk, _encoding, callback) {
        responseBody += chunk.toString();
        callback();
      },
    }),
    {
      setHeader() {
        return this;
      },
      writeHead(code: number) {
        status = code;
        return this;
      },
    },
  ) as unknown as ServerResponse;
  response.on('finish', finish);
  await handleApiRequest(ctx, request, response);
  await done;
  return { status, body: responseBody };
}

async function assertSharedRoomSurfaces(specs: readonly Declaration[]): Promise<void> {
  const publicPlayable = specs.filter(
    (s) => s.runtimeStatus === 'live' && s.publicSurface !== 'hidden' && s.routeBase !== null,
  );
  assert.ok(publicPlayable.length > 0, 'at least one public playable variant must be checked');
  for (const spec of publicPlayable) {
    const tenant = tenants.find((entry) => entry.gameSpecId === spec.id);
    if (spec.id !== 'dark-chess') {
      assert.ok(tenant?.roomIdPrefix, `${spec.id}: expected registered tenant roomIdPrefix`);
    }
    const roomId = `${tenant?.roomIdPrefix ?? ''}parity-room`;
    const ctx = {
      rooms: new Map(),
      inMemoryGameSummary: (id: string) =>
        id === roomId
          ? {
              roomId,
              variant: spec.id,
              mode: 'pvp',
              result: 'draw',
              termination: 'draw',
              plyCount: 10,
              startedAt: new Date(0),
              endedAt: new Date(1),
              rated: false,
              visibility: 'public',
              participants: [],
            }
          : null,
    } as unknown as HttpApiContext;
    for (const surface of SHARED_ROOM_HTTP_SURFACES) {
      const path = surface.pathForRoom(roomId);
      for (const method of surface.methods) {
        const isReport = path.endsWith('/report');
        const body = method === 'POST' ? (isReport ? {} : { text: 'good game' }) : undefined;
        const result = await invokeApi(ctx, method, path, body);
        const expected = isReport ? [400] : [200, 201];
        assert.ok(
          expected.includes(result.status),
          `${spec.id} (${roomId}): ${surface.label} ${method} ${path} returned ${result.status} (${result.body})`,
        );
      }
    }
  }
}

function mockParityDb(t: test.TestContext): void {
  init('postgres://mistboard@127.0.0.1:9/never-connect');
  t.after(async () => {
    await close();
  });
  t.mock.method(getPool(), 'query', async (sql: string, params: unknown[] = []) => {
    if (sql.includes('UPDATE account_sessions')) {
      return {
        rows: [
          {
            id: 'parity-player',
            handle: 'parity-player',
            account_role: 'player',
            created_at: new Date(0),
          },
        ],
      };
    }
    if (sql.includes('FROM room_seat_tokens')) return { rowCount: 1, rows: [{ '?column?': 1 }] };
    if (sql.includes('FROM chat_timeouts')) return { rows: [] };
    if (sql.includes('FROM chat_lines') && sql.includes('COUNT(*)')) {
      return { rows: [{ count: '0' }] };
    }
    if (sql.includes('FROM chat_lines')) return { rows: [] };
    if (sql.includes('INSERT INTO chat_lines') || sql.includes('DELETE FROM chat_lines')) {
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes('FROM game_favorites') || sql.includes('INSERT INTO game_favorites')) {
      return { rows: [{ accessible: true, favorited: false }] };
    }
    if (sql.includes('SELECT games.room_id')) {
      const roomId = String(params[0] ?? '');
      const variant =
        tenants.find((entry) => entry.roomIdPrefix && roomId.startsWith(entry.roomIdPrefix))
          ?.gameSpecId ?? 'dark-chess';
      return {
        rows: [
          {
            room_id: roomId,
            variant,
            mode: 'pvp',
            result: 'draw',
            termination: 'draw',
            ply_count: 10,
            started_at: new Date(0),
            ended_at: new Date(1),
            visibility: 'public',
          },
        ],
      };
    }
    if (sql.includes('FROM game_participants')) return { rows: [] };
    return { rows: [] };
  });
}

test('variant parity: shared room HTTP surfaces (chat, favorite, crosstable) stay open for every public playable variant', async (t) => {
  mockParityDb(t);
  const previousFfq = process.env.MISTBOARD_FFQ_BANQI_ENABLED;
  process.env.MISTBOARD_FFQ_BANQI_ENABLED = 'true';
  t.after(() => {
    if (previousFfq === undefined) delete process.env.MISTBOARD_FFQ_BANQI_ENABLED;
    else process.env.MISTBOARD_FFQ_BANQI_ENABLED = previousFfq;
  });
  await assertSharedRoomSurfaces(declarations);
});

test('variant parity rejects a public variant whose HTTP guard closes room chat', async (t) => {
  mockParityDb(t);
  const previousFfq = process.env.MISTBOARD_FFQ_BANQI_ENABLED;
  process.env.MISTBOARD_FFQ_BANQI_ENABLED = 'false';
  t.after(() => {
    if (previousFfq === undefined) delete process.env.MISTBOARD_FFQ_BANQI_ENABLED;
    else process.env.MISTBOARD_FFQ_BANQI_ENABLED = previousFfq;
  });
  await assert.rejects(() => assertSharedRoomSurfaces(declarations), {
    code: 'ERR_ASSERTION',
    message: /ffq-banqi.*player chat/,
  });
});
