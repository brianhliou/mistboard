// "New study from this game" (#1363): the study a finished hidden-deal game is
// copied into replays to the game's final position with every flip matching,
// and nothing about the deal reaches a caller before the stored game is final.
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  applyBanqiMove,
  applyFFQBanqiReplayMove,
  applyJieqiMove,
  applyJungleFlipMove,
  applyThreeKingdomsBanqiMove,
  BANQI_SPEC_ID,
  BANQI_STUDY_MOVE_OPTIONS,
  type BanqiMove,
  FFQ_BANQI_SPEC_ID,
  type FFQBanqiReplayState,
  getBanqiLegalMoves,
  getFFQBanqiLegalMoves,
  getFFQBanqiPlayerView,
  getJieqiLegalMoves,
  getJungleFlipLegalMoves,
  getThreeKingdomsBanqiLegalMoves,
  HIDDEN_PIECE_VARIANTS,
  isStudyEligibleSpecId,
  JIEQI_SPEC_ID,
  type JieqiMove,
  JUNGLE_FLIP_SPEC_ID,
  type JungleFlipMove,
  parseBanqiFen,
  parseFFQBanqiReplayMove,
  parseJieqiFen,
  parseJungleFlipFen,
  parseThreeKingdomsBanqiFen,
  serializedTreeMainline,
  serializedTreeRootFen,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  type ThreeKingdomsBanqiMove,
  validateFFQBanqiReplayTree,
} from '@mistboard/game';
import { banqiTenant } from './banqi-tenant.js';
import { ffqBanqiTenant } from './ffq-banqi-tenant.js';
import type { FinalizedGameStore } from './finalized-tenant-game.js';
import { jieqiTenant } from './jieqi-tenant.js';
import { jungleFlipTenant } from './jungle-flip-tenant.js';
import type { RecentEveGameRecord } from './persistence.js';
import { close, getPool, init } from './persistence-db.js';
import { setAdminOnlyStudyGateForTests, tryHandle } from './routes/studies.js';
import {
  buildStudyFromGame,
  STUDY_FROM_GAME_WRITERS,
  type StudyFromGameTree,
  setStudyFromGameStoreForTests,
  studyFromGameWriter,
} from './study-from-game.js';
import { threeKingdomsBanqiTenant } from './three-kingdoms-banqi-tenant.js';
import { buildTenantGameSummary } from './variant-tenant/events.js';
import './variant-tenant/register-tenants.js';
import {
  applyTenantEvent,
  createTenantRuntimeRoom,
  createTenantRuntimeRoomFromEvents,
  replayTenantEvents,
  tenantSnapshotPayload,
} from './variant-tenant/runtime.js';
import type {
  TenantGameStateLike,
  TenantRoomEvent,
  VariantTenant,
} from './variant-tenant/tenant.js';

process.env.MISTBOARD_BANQI_ENABLED = 'true';
process.env.MISTBOARD_JUNGLE_FLIP_ENABLED = 'true';
process.env.MISTBOARD_JIEQI_ENABLED = 'true';

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

// biome-ignore lint/suspicious/noExplicitAny: one fixture drives every tenant shape
type AnyTenant = VariantTenant<string, string, any, any, any, string>;
type Played = {
  roomId: string;
  events: TenantRoomEvent<string, unknown, string>[];
  /** Every finished-game log ends in a resignation unless the line ended it. */
  finished: boolean;
  /** The stored summary; a live game has none. */
  record: RecentEveGameRecord;
};

/** A site game: the tenant mints the deal, both seats take a seat, random legal
 * moves, then the side to move resigns. `finish: false` stops before the end. */
function playGame<State extends TenantGameStateLike<string>>(
  tenant: AnyTenant,
  roomId: string,
  legal: (state: State) => readonly unknown[],
  options: { plies: number; seed: number; finish?: boolean },
): Played {
  const created = createTenantRuntimeRoom(tenant, roomId, { now: 1 });
  if (!created.ok) throw new Error(created.error);
  const events: TenantRoomEvent<string, unknown, string>[] = [created.room.events[0]!];
  let at = 2;
  for (const [index, seat] of tenant.colors.entries())
    events.push({ type: 'seat-assigned', at: at++, roomId, clientId: `c${index}`, seat });
  let projection = replayTenantEvents(tenant, events);
  const random = seeded(options.seed);
  for (let ply = 0; ply < options.plies; ply += 1) {
    const status = projection.state.status as { type: string; turn?: string };
    if (status.type !== 'playing' || !status.turn) break;
    const moves = legal(projection.state as State);
    if (moves.length === 0) break;
    const event = {
      type: 'move-played' as const,
      at: at++,
      roomId,
      color: status.turn,
      move: moves[Math.floor(random() * moves.length)],
    };
    events.push(event);
    projection = applyTenantEvent(tenant, projection, event);
  }
  const status = projection.state.status as { type: string; turn?: string };
  if (options.finish !== false && status.type === 'playing' && status.turn)
    events.push({ type: 'seat-resigned', at: at++, roomId, color: status.turn });
  const hydrated = createTenantRuntimeRoomFromEvents(tenant, events);
  assert.ok(hydrated.ok);
  const finished = hydrated.room.projection.state.status.type === 'finished';
  // A live game has no stored summary; borrow a finished twin's shape so a
  // test can plant a summary that claims an end the log never reached.
  const summary = finished
    ? buildTenantGameSummary(tenant, hydrated.room)
    : { ...buildTenantGameSummary(tenant, replayFinished(tenant, events)), plyCount: 0 };
  return {
    roomId,
    events,
    finished,
    record: {
      ...summary,
      endedAt: new Date(events.at(-1)!.at),
      roomId,
      mode: 'pvp',
      rated: false,
      visibility: 'public',
      participants: [],
      whiteName: 'Alice',
      blackName: 'Bob',
      initialMs: null,
      incrementMs: null,
      jobId: null,
      gameIndex: null,
      whiteEngineId: null,
      blackEngineId: null,
      timeControl: null,
    },
  };
}

/** The same log with the side to move resigned, for a summary shape only. */
function replayFinished(tenant: AnyTenant, events: Played['events']) {
  const projection = replayTenantEvents(tenant, events);
  const turn = (projection.state.status as { turn?: string }).turn ?? tenant.colors[0]!;
  const room = createTenantRuntimeRoomFromEvents(tenant, [
    ...events,
    { type: 'seat-resigned', at: events.at(-1)!.at + 1, roomId: events[0]!.roomId, color: turn },
  ]);
  assert.ok(room.ok);
  return room.room;
}

function storeOf(game: RecentEveGameRecord | null, events: readonly unknown[] | null) {
  return {
    getGameSummary: async () => game,
    loadRoomEvents: async () => events,
  } satisfies FinalizedGameStore;
}

/** The game's own board after the deal and after every move. */
function gameBoards(
  tenant: AnyTenant,
  events: Played['events'],
  boardOf: (state: never) => unknown = (state: { board: unknown }) => state.board,
): unknown[] {
  let projection = replayTenantEvents(tenant, events.slice(0, 1));
  const boards = [boardOf(projection.state as never)];
  for (const event of events.slice(1)) {
    projection = applyTenantEvent(tenant, projection, event);
    if (event.type === 'move-played') boards.push(boardOf(projection.state as never));
  }
  return boards;
}

type StudyRules = {
  variant: string;
  tenant: AnyTenant;
  legal: (state: never) => readonly unknown[];
  roomId: string;
  /** The study's root and move rule, written here from the study validators
   * (study-chapter-decisions.ts), not from the writer under test. */
  studyBoards(tree: StudyFromGameTree): unknown[];
  /** What the study must match at each ply; the whole board by default. */
  gameBoard?: (state: never) => unknown;
};

/** Replay a dealt-FEN chapter on the study's own rules: the root must be a full
 * deal, and every token a move the study accepts. */
function dealtStudyBoards<State extends { board: unknown }, M>(
  tree: StudyFromGameTree,
  parse: (fen: string) => { ok: true; state: State; sampled: boolean } | { ok: false },
  token: RegExp,
  apply: (state: State, move: M) => State,
): unknown[] {
  const parsed = parse(serializedTreeRootFen(tree) ?? '');
  assert.ok(parsed.ok && !parsed.sampled, 'the root is the full deal');
  let state = parsed.state;
  const boards: unknown[] = [state.board];
  for (const uci of serializedTreeMainline(tree)) {
    const match = token.exec(uci);
    assert.ok(match, uci);
    const next = apply(state, { from: match[1], to: match[2] } as M);
    assert.notEqual(next, state, `the study plays ${uci}`);
    state = next;
    boards.push(state.board);
  }
  return boards;
}

/** What anyone may know of a Fanfanqi position: the observer's board (backs
 * anonymous) and every capture, covered victims included. */
function ffqPublic(state: FFQBanqiReplayState) {
  const view = getFFQBanqiPlayerView(state, 'observer');
  return { board: view.board, captured: view.captured, hp: view.hp };
}

const CASES: StudyRules[] = [
  {
    variant: BANQI_SPEC_ID,
    tenant: banqiTenant as AnyTenant,
    legal: getBanqiLegalMoves as never,
    roomId: 'bq_study',
    studyBoards: (tree) =>
      dealtStudyBoards(
        tree,
        parseBanqiFen,
        /^([a-h][1-4])([a-h][1-4])$/,
        (state, move: BanqiMove) => applyBanqiMove(state, move, BANQI_STUDY_MOVE_OPTIONS),
      ),
  },
  {
    variant: JIEQI_SPEC_ID,
    tenant: jieqiTenant as AnyTenant,
    legal: getJieqiLegalMoves as never,
    roomId: 'jq_study',
    studyBoards: (tree) =>
      dealtStudyBoards(
        tree,
        parseJieqiFen,
        /^([a-i](?:10|[1-9]))([a-i](?:10|[1-9]))$/,
        (state, move: JieqiMove) => applyJieqiMove(state, move),
      ),
  },
  {
    variant: JUNGLE_FLIP_SPEC_ID,
    tenant: jungleFlipTenant as AnyTenant,
    legal: getJungleFlipLegalMoves as never,
    roomId: 'jgf_study',
    studyBoards: (tree) =>
      dealtStudyBoards(
        tree,
        parseJungleFlipFen,
        /^([a-d][1-4])([a-d][1-4])$/,
        (state, move: JungleFlipMove) => applyJungleFlipMove(state, move),
      ),
  },
  {
    variant: THREE_KINGDOMS_BANQI_SPEC_ID,
    tenant: threeKingdomsBanqiTenant as AnyTenant,
    legal: getThreeKingdomsBanqiLegalMoves as never,
    roomId: 'tkb_study',
    studyBoards: (tree) =>
      dealtStudyBoards(
        tree,
        parseThreeKingdomsBanqiFen,
        /^([a-i][1-5])([a-i][1-5])$/,
        (state, move: ThreeKingdomsBanqiMove) => applyThreeKingdomsBanqiMove(state, move),
      ),
  },
  {
    variant: FFQ_BANQI_SPEC_ID,
    tenant: ffqBanqiTenant as AnyTenant,
    legal: getFFQBanqiLegalMoves as never,
    roomId: 'ffq_study',
    gameBoard: ffqPublic as never,
    studyBoards(tree) {
      // The study's own validator: a public replay, no dealt root.
      assert.equal(tree.rootFen, undefined);
      let state = validateFFQBanqiReplayTree(tree);
      const boards: unknown[] = [ffqPublic(state)];
      for (const uci of serializedTreeMainline(tree)) {
        const move = parseFFQBanqiReplayMove(uci);
        assert.ok(move, uci);
        state = applyFFQBanqiReplayMove(state, move);
        boards.push(ffqPublic(state));
      }
      return boards;
    },
  },
];

for (const rules of CASES) {
  test(`${rules.variant}: the study replays the game with every reveal matching`, async () => {
    for (const seed of [3, 11, 29]) {
      const played = playGame(rules.tenant, `${rules.roomId}${seed}`, rules.legal, {
        plies: 80,
        seed,
      });
      assert.ok(played.finished);
      setStudyFromGameStoreForTests(storeOf(played.record, played.events));
      try {
        const built = await buildStudyFromGame(rules.variant, played.roomId);
        assert.ok(built.ok, JSON.stringify(built));
        assert.equal(built.name, 'Alice vs Bob');
        // The first mover is `red`, whatever colour the opening flip gave.
        assert.equal(built.tags.red, 'Alice');
        assert.equal(built.tags.black, 'Bob');
        assert.match(built.tags.site, new RegExp(`/game/${played.roomId}$`));
        const study = rules.studyBoards(built.tree);
        const game = gameBoards(rules.tenant, played.events, rules.gameBoard);
        assert.equal(study.length, game.length, 'one study move per game move');
        assert.ok(study.length > 10, 'the line is long enough to have reveals and captures');
        for (const [ply, board] of study.entries())
          assert.deepEqual(board, game[ply], `ply ${ply} matches the game`);
      } finally {
        setStudyFromGameStoreForTests(null);
      }
    }
  });

  test(`${rules.variant}: no deal for a live, unfinished, private or imported game`, async () => {
    const live = playGame(rules.tenant, `${rules.roomId}live`, rules.legal, {
      plies: 6,
      seed: 5,
      finish: false,
    });
    const done = playGame(rules.tenant, `${rules.roomId}done`, rules.legal, {
      plies: 6,
      seed: 5,
    });
    const refusals: [string, FinalizedGameStore, string | string[]][] = [
      // A live room: no stored summary yet, its log still in progress.
      ['live, no summary', storeOf(null, live.events), 'not_found'],
      // A summary that claims an end the log never reached.
      [
        'unfinished log behind a summary',
        storeOf({ ...done.record, roomId: live.roomId }, live.events),
        'not_found',
      ],
      // The game finished but its log was cut back before the end.
      ['truncated log', storeOf(done.record, done.events.slice(0, -1)), 'not_found'],
      [
        'private game',
        storeOf({ ...done.record, visibility: 'private' }, done.events),
        'not_found',
      ],
      ['imported game', storeOf({ ...done.record, mode: 'imported' }, done.events), 'no_site_deal'],
      [
        'origin on the log',
        storeOf(done.record, [
          { ...done.events[0]!, origin: { kind: 'imported', event: 'Engine match' } } as never,
          ...done.events.slice(1),
        ]),
        'no_site_deal',
      ],
      [
        'no deal on the log',
        storeOf(done.record, [
          { ...done.events[0]!, setup: undefined } as never,
          ...done.events.slice(1),
        ]),
        // Fanfanqi cannot replay a log with no deal at all: the gate refuses it.
        ['no_site_deal', 'not_found'],
      ],
    ];
    for (const [label, store, error] of refusals) {
      const roomId =
        label.startsWith('live') || label.startsWith('unfinished') ? live.roomId : done.roomId;
      setStudyFromGameStoreForTests(store);
      try {
        const built = await buildStudyFromGame(rules.variant, roomId);
        assert.equal(built.ok, false, label);
        assert.deepEqual(Object.keys(built).sort(), ['error', 'ok'], `${label}: no tree`);
        assert.ok(
          ([] as string[]).concat(error).includes((built as { error: string }).error),
          `${label}: ${JSON.stringify(built)}`,
        );
      } finally {
        setStudyFromGameStoreForTests(null);
      }
    }
  });

  test(`${rules.variant}: the live room payload carries no deal`, () => {
    const live = playGame(rules.tenant, `${rules.roomId}wire`, rules.legal, {
      plies: 4,
      seed: 7,
      finish: false,
    });
    const hydrated = createTenantRuntimeRoomFromEvents(rules.tenant, live.events);
    assert.ok(hydrated.ok);
    const created = live.events[0] as { setup?: unknown };
    assert.ok(created.setup, 'the stored log holds the deal');
    for (const seat of [...rules.tenant.colors, 'spectator']) {
      const payload = JSON.stringify(
        tenantSnapshotPayload(rules.tenant, hydrated.room, {
          id: `client-${seat}`,
          seat: seat as never,
          solo: false,
        }),
      );
      assert.doesNotMatch(payload, /"setup"|"deal"|rootFen/, seat);
      assert.ok(!payload.includes(JSON.stringify(created.setup)), `${seat}: no deal on the wire`);
    }
  });
}

// ── The route: real session lookup and study serializers, SQL in memory ──

type ResponseCapture = { body: string; status: number | null };
function captureResponse(): ServerResponse & ResponseCapture {
  const capture = {
    body: '',
    status: null as number | null,
    writeHead(status: number) {
      capture.status = status;
      return capture;
    },
    end(chunk?: string) {
      capture.body += chunk ?? '';
      return capture;
    },
  };
  return capture as unknown as ServerResponse & ResponseCapture;
}

/** Hidden-deal study variants with no study-from-game writer. */
function variantsWithoutWriter(writers: Readonly<Record<string, unknown>>): string[] {
  return HIDDEN_PIECE_VARIANTS.filter(
    (variant) => isStudyEligibleSpecId(variant) && !Object.hasOwn(writers, variant),
  );
}

test('every hidden-deal study variant has a study-from-game writer', () => {
  assert.deepEqual(variantsWithoutWriter(STUDY_FROM_GAME_WRITERS), []);
  for (const variant of HIDDEN_PIECE_VARIANTS) {
    if (!isStudyEligibleSpecId(variant)) continue;
    assert.ok(studyFromGameWriter(variant), `${variant} has no study-from-game writer`);
  }
  // Planted failure: the check must name a variant whose writer is missing.
  const { jieqi: _dropped, ...withoutJieqi } = STUDY_FROM_GAME_WRITERS;
  assert.deepEqual(variantsWithoutWriter(withoutJieqi), ['jieqi']);
  // Fail closed: no writer for an unknown or open-board variant, nor a key
  // inherited from Object.prototype.
  for (const variant of ['xiangqi', 'unknown', 'toString', '__proto__', 'constructor'])
    assert.equal(studyFromGameWriter(variant), null, variant);
  assert.deepEqual(
    Object.keys(STUDY_FROM_GAME_WRITERS).sort(),
    [...HIDDEN_PIECE_VARIANTS].filter(isStudyEligibleSpecId).sort(),
  );
});

test('a game with no names saves no name tags', async () => {
  const played = playGame(banqiTenant as AnyTenant, 'bq_nameless', getBanqiLegalMoves as never, {
    plies: 12,
    seed: 7,
  });
  const record = { ...played.record, whiteName: '', blackName: '' } as RecentEveGameRecord;
  setStudyFromGameStoreForTests(storeOf(record, played.events));
  try {
    const built = await buildStudyFromGame(BANQI_SPEC_ID, played.roomId);
    assert.ok(built.ok, JSON.stringify(built));
    assert.deepEqual(Object.keys(built.tags), ['date', 'site']);
  } finally {
    setStudyFromGameStoreForTests(null);
  }
});

test('the chapter names seats as the postgame page does: a private seat stays Anonymous', async () => {
  const played = playGame(banqiTenant as AnyTenant, 'bq_names', getBanqiLegalMoves as never, {
    plies: 12,
    seed: 7,
  });
  const seat = (color: string, displayName: string, visibility: 'public' | 'private') => ({
    color,
    displayName,
    subjectType: 'user' as const,
    subjectId: displayName,
    handle: displayName,
    visibility,
  });
  const record = {
    ...played.record,
    whiteName: 'carol-real',
    participants: [seat('red', 'carol-real', 'private'), seat('black', 'dave', 'public')],
  } as RecentEveGameRecord;
  setStudyFromGameStoreForTests(storeOf(record, played.events));
  try {
    const built = await buildStudyFromGame(BANQI_SPEC_ID, played.roomId);
    assert.ok(built.ok, JSON.stringify(built));
    assert.equal(built.name, 'Anonymous vs dave');
    assert.equal(built.tags.red, 'Anonymous');
    assert.equal(built.tags.black, 'dave');
    assert.doesNotMatch(JSON.stringify(built), /carol/);
  } finally {
    setStudyFromGameStoreForTests(null);
  }
});

test('POST /api/studies/from-game creates a private study only for a finished site game', async (t) => {
  init('postgres://mistboard@127.0.0.1:9/never');
  t.after(close);
  setAdminOnlyStudyGateForTests(async () => false);
  t.after(() => setAdminOnlyStudyGateForTests(null));
  t.after(() => setStudyFromGameStoreForTests(null));
  const now = new Date('2026-12-10T12:00:00Z');
  let study: Record<string, unknown> | undefined;
  let chapter: Record<string, unknown> | undefined;
  let writes = 0;
  const query = async (sql: string, values: unknown[] = []) => {
    if (sql.includes('UPDATE account_sessions'))
      return {
        rows: [{ id: 'member', handle: 'member', display_name: 'member', account_role: 'user' }],
      };
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
    if (sql.includes('INSERT INTO studies')) {
      writes++;
      study = {
        id: values[0],
        owner_id: values[1],
        name: values[3],
        description: values[4],
        visibility: values[6],
        featured_at: null,
        created_at: now,
        updated_at: now,
      };
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO study_chapters')) {
      chapter = {
        id: values[0],
        study_id: values[1],
        name: values[2],
        variant: values[4],
        orientation: values[5],
        root: JSON.parse(values[6] as string),
        tags: JSON.parse(values[8] as string),
        version: 1,
      };
      return { rows: sql.includes('RETURNING') ? [chapter] : [] };
    }
    if (sql.includes('SELECT owner_id FROM studies')) return { rows: study ? [study] : [] };
    if (sql.includes('UPDATE studies SET updated_at')) return { rows: [] };
    if (sql.includes('FROM studies s')) return { rows: study ? [study] : [] };
    if (sql.includes('FROM study_chapters')) return { rows: chapter ? [chapter] : [] };
    assert.fail(`Unexpected study query: ${sql}`);
  };
  t.mock.method(getPool(), 'query', query);
  t.mock.method(getPool(), 'connect', async () => ({ query, release() {} }));

  async function post(body: unknown, signedIn = true) {
    const request = Readable.from([JSON.stringify(body)]) as IncomingMessage;
    request.method = 'POST';
    request.headers = signedIn ? { cookie: 'mistboard_session=member.test-token' } : {};
    const response = captureResponse();
    assert.equal(await tryHandle({}, request, response, '/api/studies/from-game'), true);
    return response;
  }

  const played = playGame(banqiTenant as AnyTenant, 'bq_route', getBanqiLegalMoves as never, {
    plies: 30,
    seed: 13,
  });
  const live = playGame(banqiTenant as AnyTenant, 'bq_routelive', getBanqiLegalMoves as never, {
    plies: 6,
    seed: 13,
    finish: false,
  });
  const deal = JSON.stringify((played.events[0] as { setup: unknown }).setup);

  setStudyFromGameStoreForTests(storeOf(played.record, played.events));
  assert.equal((await post({ gameId: played.roomId }, false)).status, 401);
  // Refusals write nothing and answer without any tree.
  for (const [gameId, status, error] of [
    ['xq_open', 400, 'unsupported_variant'],
    ['zz_nobody', 400, 'unsupported_variant'],
    [42, 400, 'unsupported_variant'],
  ] as const) {
    const response = await post({ gameId });
    assert.equal(response.status, status, response.body);
    assert.deepEqual(JSON.parse(response.body), { error });
  }
  setStudyFromGameStoreForTests(storeOf(null, live.events));
  const refused = await post({ gameId: live.roomId });
  assert.equal(refused.status, 404);
  assert.deepEqual(JSON.parse(refused.body), { error: 'not_found' });
  assert.ok(!refused.body.includes(deal));
  assert.equal(writes, 0);

  setStudyFromGameStoreForTests(storeOf(played.record, played.events));
  const response = await post({ gameId: played.roomId, visibility: 'public' });
  assert.equal(response.status, 201, response.body);
  const body = JSON.parse(response.body);
  assert.equal(body.study.visibility, 'private', 'a copied deal always starts private');
  assert.equal(body.study.name, 'Alice vs Bob');
  assert.equal(body.chapters[0].name, 'Alice vs Bob');
  assert.equal(body.chapters[0].variant, BANQI_SPEC_ID);
  assert.equal(
    serializedTreeMainline(body.chapters[0].root).length,
    played.events.filter((event) => event.type === 'move-played').length,
  );
  assert.ok(serializedTreeRootFen(body.chapters[0].root));
  assert.deepEqual(chapter?.tags, {
    red: 'Alice',
    black: 'Bob',
    date: played.record.endedAt.toISOString().slice(0, 10),
    site: `https://mistboard.com/banqi/game/${played.roomId}`,
  });
  // A name the player typed wins over the seat names.
  const named = await post({ gameId: played.roomId, name: '  My banqi notes ' });
  assert.equal(JSON.parse(named.body).study.name, 'My banqi notes');

  // Into a study the caller already has: the same chapter, no second study.
  const studyId = study?.id as string;
  const writesBefore = writes;
  const added = await post({ gameId: played.roomId, studyId });
  assert.equal(added.status, 201, added.body);
  const addedBody = JSON.parse(added.body);
  assert.deepEqual(Object.keys(addedBody), ['chapter']);
  assert.equal(addedBody.chapter.name, 'Alice vs Bob');
  assert.equal(addedBody.chapter.variant, BANQI_SPEC_ID);
  assert.deepEqual(addedBody.chapter.root, body.chapters[0].root);
  assert.equal(writes, writesBefore, 'no new study was created');

  // Refusals, each leaving the last chapter as it was and carrying no deal.
  const kept = chapter;
  async function refuse(request: unknown, status: number, error: string) {
    const answer = await post(request);
    assert.equal(answer.status, status, answer.body);
    assert.deepEqual(JSON.parse(answer.body), { error });
    assert.equal(chapter, kept);
  }
  // A game still being played stays sealed whichever study is named.
  setStudyFromGameStoreForTests(storeOf(null, live.events));
  await refuse({ gameId: live.roomId, studyId }, 404, 'not_found');
  setStudyFromGameStoreForTests(storeOf(played.record, played.events));
  await refuse({ gameId: played.roomId, studyId: 42 }, 404, 'study_not_found');
  // A study of another variant.
  chapter!.variant = 'xiangqi';
  await refuse({ gameId: played.roomId, studyId }, 400, 'variant_mismatch');
  chapter!.variant = BANQI_SPEC_ID;
  // Someone else's study answers exactly like a missing one.
  study!.owner_id = 'someone-else';
  await refuse({ gameId: played.roomId, studyId }, 404, 'study_not_found');
  study = undefined;
  await refuse({ gameId: played.roomId, studyId }, 404, 'study_not_found');
});
