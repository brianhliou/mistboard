import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import test from 'node:test';
import {
  createInitialXiangqiState,
  JIEQI_SPEC_ID,
  JUNGLE_SPEC_ID,
  STANDARD_JIEQI_DEAL,
  standardXiangqiFen,
  XIANGQI_MAHJONG_SPEC_ID,
  XIANGQI_SPEC_ID,
  type XmjSeat,
  type XmjTile,
  xmjOrderedTiles,
} from '@mistboard/game';
import { tenantCardBinding } from './game-card-tenant.js';
import {
  CARD_PLY_MIN_SWING,
  cardPly,
  outcomeLine,
  renderTenantGameCard,
  serveTenantGameOgImage,
  TENANT_GAME_OG_IMAGE_VERSION,
  type TenantGameCardStore,
  tenantGameCard,
  tenantGamePageMeta,
  tenantGameRoutePage,
} from './og-game-tenant.js';
import { isPositionOgVariant, publicPositionFen } from './og-position.js';
import { OG_HEIGHT, OG_WIDTH } from './og-primitives.js';
import { OG_CARD_ZOOM, pngSize, svgToPng } from './og-raster.js';
import type { GameParticipant, GameRecord } from './persistence.js';
import type { StoredPlyEval } from './persistence-game-analysis.js';
import { type TenantManagedRoom, variantTenantForRoomId } from './variant-tenant/registry.js';
import { xiangqiTenant } from './xiangqi-tenant.js';

// ── fixtures (the shapes game-export-tenant.test.ts uses) ────────────────────

function participant(
  color: GameParticipant['color'],
  displayName: string,
  visibility: GameParticipant['visibility'] = 'public',
): GameParticipant {
  return { color, displayName, subjectType: 'user', subjectId: displayName, visibility };
}

function gameRecord(overrides: Partial<GameRecord>): GameRecord {
  return {
    roomId: 'xq_card',
    variant: XIANGQI_SPEC_ID,
    mode: 'pvp',
    result: 'red-wins',
    termination: 'resignation',
    plyCount: 3,
    startedAt: new Date('2026-09-12T14:30:00Z'),
    endedAt: new Date('2026-09-12T14:38:42Z'),
    whiteName: null,
    blackName: null,
    corpusId: null,
    rated: false,
    visibility: 'public',
    participants: [participant('red', 'alice'), participant('black', 'bob')],
    ...overrides,
  };
}

function preamble(roomId: string, gameSpecId: string, setup?: unknown): unknown[] {
  return [
    { type: 'room-created', at: 1, roomId, gameSpecId, ...(setup ? { setup } : {}) },
    { type: 'seat-assigned', at: 2, roomId, clientId: 'r', seat: 'red' },
    { type: 'seat-assigned', at: 3, roomId, clientId: 'b', seat: 'black' },
  ];
}

const XQ_ROOM = 'xq_card';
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

const JQ_ROOM = 'jq_card';
function finishedJieqiEvents(): unknown[] {
  return [
    ...preamble(JQ_ROOM, JIEQI_SPEC_ID, STANDARD_JIEQI_DEAL),
    { type: 'move-played', at: 4, roomId: JQ_ROOM, color: 'red', move: { from: 'b3', to: 'b10' } },
    { type: 'seat-resigned', at: 5, roomId: JQ_ROOM, color: 'black' },
  ];
}

const XMJ_ROOM = 'xmj_card';
function finishedXmjEvents(firstDealer: XmjSeat = 'east', hands = 3): unknown[] {
  // Each dealer wins a heavenly hand for 6 tai; three hands end 12 to 6.
  const dealt: XmjTile[] = ['rK', 'rA', 'rE', 'rP', 'rP', 'bR', 'bH', 'bC', 'bA'];
  const rest = xmjOrderedTiles();
  for (const tile of dealt) rest.splice(rest.indexOf(tile), 1);
  const wall = [...dealt, ...rest];
  const events: unknown[] = [
    {
      type: 'room-created',
      at: 1,
      roomId: XMJ_ROOM,
      gameSpecId: XIANGQI_MAHJONG_SPEC_ID,
      setup: { firstDealer, walls: Array.from({ length: hands }, () => wall) },
    },
  ];
  for (let hand = 0; hand < hands; hand += 1) {
    const by = hand % 2 === 0 ? firstDealer : firstDealer === 'east' ? 'west' : 'east';
    const actions =
      hand === 0 ? (['self-draw'] as const) : (['next-hand', 'next-hand', 'self-draw'] as const);
    for (const [index, action] of actions.entries()) {
      const color = action === 'next-hand' && index === 1 ? (by === 'east' ? 'west' : 'east') : by;
      const at = events.length * 1_000;
      events.push({
        type: 'move-played',
        at,
        roomId: XMJ_ROOM,
        color,
        move: { by: color, at, action },
      });
    }
  }
  return events;
}

const xiangqiCard = tenantCardBinding(xiangqiTenant, {
  variant: 'xiangqi',
  analysis: { engineId: 'test-engine', depth: 1 },
  fen: standardXiangqiFen,
});

function store(overrides: Partial<TenantGameCardStore>): TenantGameCardStore {
  return {
    summary: async () => null,
    events: async () => null,
    analysis: async () => null,
    ...overrides,
  };
}

async function loadRegistry(): Promise<void> {
  await import('./variant-tenant/register-tenants.js');
}

// ── fenAtPly ────────────────────────────────────────────────────────────────

test('fenAtPly walks a finished log to the asked ply, and only a finished log', () => {
  const events = finishedXiangqiEvents();
  const start = standardXiangqiFen(createInitialXiangqiState('fixture'));
  assert.equal(xiangqiCard.fenAtPly(events, XQ_ROOM, 0), start);
  const afterOne = xiangqiCard.fenAtPly(events, XQ_ROOM, 1);
  assert.ok(afterOne && afterOne !== start, 'ply 1 is a different position');
  const final = xiangqiCard.fenAtPly(events, XQ_ROOM, 3);
  assert.ok(final && final !== afterOne);
  assert.equal(xiangqiCard.fenAtPly(events, XQ_ROOM, 4), null, 'past the end');
  assert.equal(xiangqiCard.fenAtPly(events, XQ_ROOM, -1), null);
  // Same moves, no resignation: the game is live, so no ply is drawn — not
  // even the start position.
  const live = [...preamble(XQ_ROOM, XIANGQI_SPEC_ID), ...xiangqiMoves(XQ_ROOM)];
  assert.equal(xiangqiCard.fenAtPly(live, XQ_ROOM, 0), null);
  assert.equal(xiangqiCard.fenAtPly(live, XQ_ROOM, 2), null);
  // Another room's log is refused.
  assert.equal(xiangqiCard.fenAtPly(finishedXiangqiEvents('xq_other'), XQ_ROOM, 1), null);
});

test('a jieqi card FEN is the public spelling: no deal field, face-down pieces stay face-down', async () => {
  await loadRegistry();
  const { variantTenantForRoomId } = await import('./variant-tenant/registry.js');
  const card = variantTenantForRoomId(JQ_ROOM)?.card;
  assert.ok(card, 'jieqi registers a card');
  assert.notEqual(card.layout, 'match');
  if (
    card.layout === 'match' ||
    card.layout === 'gomoku' ||
    card.layout === 'go' ||
    card.layout === 'chinese-checkers'
  )
    return;
  const events = finishedJieqiEvents();
  for (const ply of [0, 1]) {
    const fen = card.fenAtPly(events, JQ_ROOM, ply);
    assert.ok(fen, `ply ${ply}`);
    // The card's own public projection of the FEN is the FEN: nothing hidden
    // rode along to be stripped.
    assert.equal(publicPositionFen('jieqi', fen), fen);
    assert.equal(fen.trim().split(/\s+/).length, 5, 'five-field engine FEN, no sixth deal field');
  }
  // (That the public FEN renders byte-identically across deals is pinned in
  // og-position.test.ts; the card only has to hand over the public spelling.)
});

// ── cardPly ─────────────────────────────────────────────────────────────────

function evals(cps: Array<number | null>): StoredPlyEval[] {
  return cps.map((cp, ply) => ({ ply, cp, mate: null, best: 'x' }));
}

test('cardPly picks the position before the largest swing, else the final position', () => {
  // Red POV: flat, then Black blunders at ply 2 (+300), then Red blunders
  // harder at ply 3 (-900). The card shows the position BEFORE ply 3.
  assert.equal(cardPly(evals([0, 10, 300, -900]), 3), 2);
  // Nothing clears the floor: final position.
  assert.equal(cardPly(evals([0, 20, 40, 30]), 3), 3);
  assert.equal(cardPly([], 3), 3);
  // A missing eval on either side of a pair skips that pair, not the game.
  assert.equal(cardPly(evals([0, null, 900, 950]), 3), 3);
  assert.equal(cardPly(evals([0, 900, null, 950]), 3), 0);
  // An unstable ply is never trusted on either side.
  const unstable = evals([0, 900, 950]);
  unstable[1] = { ...unstable[1]!, unstable: true };
  assert.equal(cardPly(unstable, 2), 2);
  // Mate distances still register as swings.
  assert.equal(cardPly([...evals([0, 5]), { ply: 2, cp: null, mate: 3, best: 'x' }], 2), 1);
  assert.ok(CARD_PLY_MIN_SWING >= 5, 'at least lichess inaccuracy');
});

// ── outcome line ────────────────────────────────────────────────────────────

test('outcomeLine names the winner, not the ink, and refuses undecided games', () => {
  assert.equal(outcomeLine(gameRecord({})), 'alice won by resignation');
  assert.equal(
    outcomeLine(gameRecord({ result: 'black-wins', termination: 'checkmate' })),
    'bob won by checkmate',
  );
  assert.equal(
    outcomeLine(gameRecord({ result: 'draw', termination: 'repetition' })),
    'Drawn by repetition',
  );
  assert.equal(outcomeLine(gameRecord({ result: 'draw', termination: 'weird' })), 'Drawn');
  // A private seat is 'Anonymous' on the card, as on the review page.
  assert.equal(
    outcomeLine(gameRecord({ participants: [participant('red', 'alice', 'private')] })),
    'Anonymous won by resignation',
  );
  assert.equal(outcomeLine(gameRecord({ result: '' })), null);
  assert.equal(outcomeLine(gameRecord({ result: 'east-wins', participants: [] })), null);
});

// ── page meta ───────────────────────────────────────────────────────────────

test('tenant game page meta: title, outcome, canonical review URL, versioned card', async () => {
  await loadRegistry();
  const summary = async (roomId: string) =>
    roomId === XQ_ROOM ? gameRecord({ roomId: XQ_ROOM, plyCount: 31 }) : null;
  const meta = await tenantGamePageMeta('/xiangqi/game/xq_card', store({ summary }));
  assert.ok(meta);
  assert.equal(meta.title, 'alice vs bob · Xiangqi | Mistboard');
  assert.equal(
    meta.description,
    'alice won by resignation after 16 moves. Replay this Xiangqi game move by move on Mistboard.',
  );
  assert.equal(meta.urlPath, '/xiangqi/game/xq_card');
  assert.equal(meta.imagePath, `/og/game/xq_card.png?v=${TENANT_GAME_OG_IMAGE_VERSION}`);
  // /room/:id is the URL in a player's address bar; it canonicalises to the review URL.
  const room = await tenantGamePageMeta('/room/xq_card', store({ summary }));
  assert.equal(room?.urlPath, '/xiangqi/game/xq_card');
});

test('tenant game page meta fails closed', async () => {
  await loadRegistry();
  let summaryCalls = 0;
  const summary = async (roomId: string) => {
    summaryCalls += 1;
    return roomId === XQ_ROOM ? gameRecord({ roomId: XQ_ROOM }) : null;
  };
  // A tenant room id under ANOTHER tenant's route base: no card.
  assert.equal(await tenantGamePageMeta('/jieqi/game/xq_card', store({ summary })), null);
  // The chess route base is not a tenant base either.
  assert.equal(await tenantGamePageMeta('/game/xq_card', store({ summary })), null);
  // Not a game page at all: no DB read.
  summaryCalls = 0;
  assert.equal(await tenantGamePageMeta('/xiangqi', store({ summary })), null);
  assert.equal(await tenantGamePageMeta('/rules/xiangqi', store({ summary })), null);
  assert.equal(summaryCalls, 0);
  // A chess room id (registry miss) is not a tenant card and never reads the DB.
  assert.equal(await tenantGamePageMeta('/room/abc123', store({ summary })), null);
  assert.equal(summaryCalls, 0);
  // Unfinished (no completed row): nothing.
  assert.equal(await tenantGamePageMeta('/xiangqi/game/xq_live', store({ summary })), null);
  // A record whose variant disagrees with the prefix: nothing.
  const wrongVariant = async () => gameRecord({ roomId: XQ_ROOM, variant: JIEQI_SPEC_ID });
  assert.equal(
    await tenantGamePageMeta('/xiangqi/game/xq_card', store({ summary: wrongVariant })),
    null,
  );
});

test('live tenant previews use engine names and guest fallbacks without reading moves', async () => {
  await loadRegistry();
  const meta = await tenantGameRoutePage('/jieqi/game/jq_live', {
    ...store({}),
    room: async () => ({
      id: 'jq_live',
      clients: [],
      pendingWrites: Promise.resolve(),
      projection: {
        state: { status: { type: 'playing' } },
        seats: { black: 'pikafish-jieqi-level-4', red: 'guest-private-id' },
      },
      pveBotId: 'pikafish-level-4',
      get events(): never {
        return assert.fail('A live preview must not read moves or setup');
      },
    }),
  });
  assert.deepEqual(meta, {
    noindex: true,
    meta: {
      title: 'Guest vs Pikafish Level 4 · Jieqi, live · Mistboard',
      description: 'Guest vs Pikafish Level 4. Live Jieqi game on Mistboard.',
      urlPath: '/jieqi/game/jq_live',
    },
  });
});

test('live preview default lookup reads the registered room map without Postgres', async () => {
  await loadRegistry();
  const rooms = variantTenantForRoomId('jq_preview_memory')!.rooms as Map<
    string,
    TenantManagedRoom
  >;
  rooms.set('jq_preview_memory', {
    id: 'jq_preview_memory',
    clients: [],
    pendingWrites: Promise.resolve(),
    projection: {
      state: { status: { type: 'playing' } },
      seats: { red: 'r', black: 'b' },
    },
  });
  try {
    const page = await tenantGameRoutePage('/jieqi/game/jq_preview_memory');
    assert.equal(page?.meta?.title, 'Guest vs Guest · Jieqi, live · Mistboard');
    assert.equal(page?.meta?.imagePath, undefined);
  } finally {
    rooms.delete('jq_preview_memory');
  }
});

test('tenant preview lookup preserves finished cards and refuses nonpublic records', async () => {
  await loadRegistry();
  const publicStore = store({ summary: async () => gameRecord({}) });
  const finished = await tenantGameRoutePage('/xiangqi/game/xq_card', publicStore);
  assert.deepEqual(finished, {
    noindex: true,
    meta: await tenantGamePageMeta('/xiangqi/game/xq_card', publicStore),
  });
  for (const visibility of ['private', 'unlisted', 'link'] as const) {
    const hiddenStore = store({ summary: async () => gameRecord({ visibility }) });
    assert.deepEqual(await tenantGameRoutePage('/xiangqi/game/xq_card', hiddenStore), {
      noindex: true,
    });
    assert.equal(await tenantGamePageMeta('/xiangqi/game/xq_card', hiddenStore), null);
    assert.equal(await tenantGameCard(XQ_ROOM, hiddenStore), null);
  }
});

test('tenant preview lookup fails closed for playtests, read failures and unloaded rooms', async () => {
  await loadRegistry();
  let tkReads = 0;
  const missingTk = store({
    summary: async () => {
      tkReads += 1;
      return null;
    },
  });
  assert.deepEqual(await tenantGameRoutePage('/three-kingdoms-banqi/game/tkb_preview', missingTk), {
    noindex: true,
  });
  assert.equal(tkReads, 0, 'runtime-disabled route previews do not read game data');
  assert.deepEqual(
    await tenantGameRoutePage(
      '/xiangqi/game/xq_error',
      store({
        summary: async () => {
          throw new Error('unavailable');
        },
      }),
    ),
    { noindex: true },
  );
  assert.deepEqual(
    await tenantGameRoutePage(
      '/xiangqi/game/xq_unloaded',
      store({
        events: async () => [{ type: 'room-created', roomId: 'xq_unloaded' }],
      }),
    ),
    { noindex: true },
  );
  // The archive and live room URLs keep their existing route policies.
  const noReads = store({
    summary: async () => assert.fail('unrelated route must not read a game'),
  });
  assert.equal(await tenantGameRoutePage('/historical-xiangqi/game/123', noReads), null);
  assert.equal(await tenantGameRoutePage('/room/jq_live', noReads), null);
});

test('a game embed of a real tenant room is not a tenant review route', async () => {
  await loadRegistry();
  // The optional prefix of the review route regex also matches /embed/game/:id.
  // Claimed as a tenant route, a real room id under /embed resolved to no
  // registration and served the 404 shell (2026-11-07 to 2026-11-27).
  const noReads = store({
    summary: async () => assert.fail('an embed must not read a game for route meta'),
  });
  assert.ok(variantTenantForRoomId(XQ_ROOM), 'fixture id belongs to a tenant');
  assert.equal(await tenantGameRoutePage(`/embed/game/${XQ_ROOM}`, noReads), null);
  assert.equal(await tenantGameRoutePage(`/embed/game/${XQ_ROOM}/`, noReads), null);
  assert.equal(await tenantGamePageMeta(`/embed/game/${XQ_ROOM}`, noReads), null);
});

// ── the card ────────────────────────────────────────────────────────────────

test('the card draws the analysed turning point, else the final position, else the pairing', async () => {
  await loadRegistry();
  const record = gameRecord({ roomId: XQ_ROOM, plyCount: 3 });
  const base = store({
    summary: async () => record,
    events: async () => finishedXiangqiEvents() as { type: string; roomId: string }[],
  });
  const entry = await tenantGameCard(XQ_ROOM, base);
  assert.ok(entry);
  assert.deepEqual(entry.players, ['alice', 'bob']);
  if (
    entry.card.layout === 'match' ||
    entry.card.layout === 'gomoku' ||
    entry.card.layout === 'go' ||
    entry.card.layout === 'chinese-checkers'
  )
    assert.fail('xiangqi uses a board card');

  // Analysed: Red POV collapses at ply 2 -> the position after ply 1 is drawn.
  const asked: string[] = [];
  const analysed = {
    ...base,
    analysis: async (_room: string, engineId: string) => {
      asked.push(engineId);
      return evals([0, 20, -800, -790]);
    },
  };
  const turning = await renderTenantGameCard(entry, analysed);
  assert.deepEqual(asked, [entry.card.analysis?.engineId]);
  // The caption is the two seats and the variant, nothing else: the result and
  // the move count live in the og:description, not on the board's card. Black
  // (bob) sits at the top of the column, level with the top of the board; red
  // (alice) at the bottom.
  assert.match(turning, />alice<\/text>/);
  assert.match(turning, />bob<\/text>/);
  assert.ok(turning.indexOf('>bob</text>') < turning.indexOf('>alice</text>'), 'black above red');
  assert.match(turning, />Xiangqi<\/text>/);
  assert.match(turning, /mistboard\.com/);
  assert.doesNotMatch(turning, /won by|Move \d|moves/);
  // The board is the shared renderer's nested <svg>.
  assert.ok((turning.match(/<svg/g) ?? []).length >= 2, 'a board is drawn');
  // Red's horse is still on b1 in the position BEFORE ply 2 (b1-c3 is ply 3),
  // and the black horse has already left h10 (ply 2): the drawn position is
  // the analysed turning point, not the final one.
  const final = await renderTenantGameCard(entry, base);
  assert.notEqual(turning, final, 'the analysed pick differs from the final position');

  // No event log (or an unplayable one): the pairing carries a board-less card.
  const bare = await renderTenantGameCard(entry, { ...base, events: async () => null });
  assert.equal((bare.match(/<svg/g) ?? []).length, 1, 'no board');
  assert.match(bare, /alice vs bob/);
  assert.match(bare, /Xiangqi/);
});

// The red leopard walks up the d file into the black den while the black tiger
// steps to and fro. The parser refuses a piece in the den as a place to start
// from, and the card used to fall back to the position before it.
const JGL_ROOM = 'jgl_card';
function denEvents(): unknown[] {
  const path = ['c3', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8', 'd9'];
  const events = preamble(JGL_ROOM, JUNGLE_SPEC_ID);
  for (let i = 0; i + 1 < path.length; i += 1) {
    const at = 10 + 2 * i;
    const step = i % 2 === 0 ? { from: 'a9', to: 'a8' } : { from: 'a8', to: 'a9' };
    events.push({
      type: 'move-played',
      at,
      roomId: JGL_ROOM,
      color: 'red',
      move: { from: path[i], to: path[i + 1] },
    });
    if (i + 2 < path.length)
      events.push({
        type: 'move-played',
        at: at + 1,
        roomId: JGL_ROOM,
        color: 'black',
        move: step,
      });
  }
  return events;
}

test('a Jungle game won in the den is drawn with the winner in it, not one move earlier', async () => {
  await loadRegistry();
  const events = denEvents();
  const plyCount = events.filter((e) => (e as { type: string }).type === 'move-played').length;
  assert.equal(plyCount, 13);
  const withLog = store({
    summary: async () =>
      gameRecord({ roomId: JGL_ROOM, variant: JUNGLE_SPEC_ID, termination: 'race', plyCount }),
    events: async () => events as { type: string; roomId: string }[],
  });
  const entry = await tenantGameCard(JGL_ROOM, withLog);
  assert.ok(entry);
  if (!('fenAtPly' in entry.card)) assert.fail('jungle uses a board card');
  const last = entry.card.fenAtPly(events as never, JGL_ROOM, plyCount);
  assert.match(last ?? '', /^t2P2l\//, 'the leopard is on the den rank');
  const drawn = await renderTenantGameCard(entry, withLog);
  // The same card with the log's last position hidden is the picture it used to
  // draw; the two boards must differ.
  const card = entry.card;
  const oneEarlier = {
    ...entry,
    card: {
      ...card,
      fenAtPly: (log: readonly unknown[], roomId: string, ply: number) =>
        card.fenAtPly(log as never, roomId, Math.min(ply, plyCount - 1)),
    },
  } as typeof entry;
  assert.notEqual(drawn, await renderTenantGameCard(oneEarlier, withLog));
  // A position link still refuses it: nobody can play on from there.
  assert.equal(publicPositionFen('jungle', last ?? ''), null);
});

test('a jieqi card never carries a glyph on a face-down piece', async () => {
  await loadRegistry();
  const record = gameRecord({
    roomId: JQ_ROOM,
    variant: JIEQI_SPEC_ID,
    plyCount: 1,
    participants: [participant('red', 'alice'), participant('black', 'bob')],
  });
  const entry = await tenantGameCard(
    JQ_ROOM,
    store({
      summary: async () => record,
      events: async () => finishedJieqiEvents() as { type: string; roomId: string }[],
    }),
  );
  assert.ok(entry);
  if (
    entry.card.layout === 'match' ||
    entry.card.layout === 'gomoku' ||
    entry.card.layout === 'go' ||
    entry.card.layout === 'chinese-checkers'
  )
    assert.fail('jieqi uses a board card');
  assert.equal(entry.card.analysis, null, 'jieqi picks no analysed ply');
  const svg = await renderTenantGameCard(
    entry,
    store({ events: async () => finishedJieqiEvents() as { type: string; roomId: string }[] }),
  );
  assert.match(svg, /Jieqi/);
  // After one move, one piece has revealed (b3 cannon to b10). Every other
  // piece off the back rank is face-down: the card draws them as discs, and
  // the deal's identities (32 glyphs) are NOT on it. The kings and the one
  // revealed piece are the only glyph paths.
  const glyphs = (svg.match(/<path /g) ?? []).length;
  assert.ok(
    glyphs > 0 && glyphs <= 3 * 2,
    `only the two generals and the revealed piece carry glyphs (${glyphs} paths)`,
  );
});

// ── registry conformance ────────────────────────────────────────────────────

test('an XMJ match card renders both players, final tai and winner to a full-size PNG', async () => {
  await loadRegistry();
  const base = store({
    summary: async () =>
      gameRecord({
        roomId: XMJ_ROOM,
        variant: XIANGQI_MAHJONG_SPEC_ID,
        result: 'east-wins',
        termination: 'points',
        participants: [participant('east', 'alice'), participant('west', 'bob')],
      }),
    events: async () => finishedXmjEvents() as { type: string; roomId: string }[],
  });
  const entry = await tenantGameCard(XMJ_ROOM, base);
  assert.ok(entry, 'XMJ registers a finished-match card without a board');
  const svg = await renderTenantGameCard(entry, base);
  for (const text of [
    'alice',
    'bob',
    '12 tai',
    '6 tai',
    'alice won on points',
    'Xiangqi Mahjong',
    'mistboard.com',
  ]) {
    assert.ok(svg.includes(`>${text}</text>`), text);
  }
  const meta = await tenantGamePageMeta(`/room/${XMJ_ROOM}`, base);
  assert.equal(meta?.title, 'alice vs bob · Xiangqi Mahjong | Mistboard');
  assert.equal(meta?.urlPath, `/xiangqi-mahjong/game/${XMJ_ROOM}`);
  assert.equal(meta?.imagePath, `/og/game/${XMJ_ROOM}.png?v=${TENANT_GAME_OG_IMAGE_VERSION}`);
  assert.match(meta?.description ?? '', /alice won on points/);
  assert.match(meta?.description ?? '', /12 tai.*6 tai/);
  assert.equal(await tenantGamePageMeta(`/xiangqi/game/${XMJ_ROOM}`, base), null);
  // Serialize everything the card can expose, including its metadata: no
  // concealed hand, tile, setup or wall may ride along with the public totals.
  const payload = JSON.stringify({ entry, svg, meta });
  assert.doesNotMatch(payload, /"(?:walls|setup|hands|tiles)"/);
  for (const tile of new Set(xmjOrderedTiles())) assert.ok(!payload.includes(`"${tile}"`), tile);
  let status = 0;
  let headers: Record<string, string> = {};
  let png: Buffer = Buffer.alloc(0);
  const response = {
    writeHead(code: number, values: Record<string, string>) {
      status = code;
      headers = values;
    },
    end(body: Buffer) {
      png = body;
    },
  } as unknown as ServerResponse;
  await serveTenantGameOgImage(XMJ_ROOM, response, base);
  assert.equal(status, 200);
  assert.equal(headers['content-type'], 'image/png');
  assert.equal(headers['x-og-cache'], 'MISS');
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.deepEqual(pngSize(png), {
    width: OG_WIDTH * OG_CARD_ZOOM,
    height: OG_HEIGHT * OG_CARD_ZOOM,
  });
});

test('XMJ cards escape names and bound long Latin and CJK text within the frame', async () => {
  await loadRegistry();
  const base = store({
    summary: async () =>
      gameRecord({
        roomId: XMJ_ROOM,
        variant: XIANGQI_MAHJONG_SPEC_ID,
        result: 'east-wins',
        termination: 'points',
        participants: [
          participant('east', `<&${'W'.repeat(100)}`),
          participant('west', '棋'.repeat(100)),
        ],
      }),
    events: async () => finishedXmjEvents() as { type: string; roomId: string }[],
  });
  const entry = await tenantGameCard(XMJ_ROOM, base);
  assert.ok(entry);
  const svg = await renderTenantGameCard(entry, base);
  assert.ok(svg.includes('&lt;&amp;'));
  assert.ok(!svg.includes('W'.repeat(40)));
  assert.ok(!svg.includes('棋'.repeat(30)));
  assert.ok(svg.includes('…'));
  assert.doesNotMatch(svg, /<filter|<image/);
  assert.deepEqual(pngSize(await svgToPng(svg)), {
    width: OG_WIDTH * OG_CARD_ZOOM,
    height: OG_HEIGHT * OG_CARD_ZOOM,
  });
});

test('XMJ cards follow west wins, ties and private display names', async () => {
  await loadRegistry();
  for (const [result, hands, outcome] of [
    ['west-wins', 3, 'Anonymous won on points'],
    ['draw', 2, 'Drawn'],
  ] as const) {
    const base = store({
      summary: async () =>
        gameRecord({
          roomId: XMJ_ROOM,
          variant: XIANGQI_MAHJONG_SPEC_ID,
          result,
          termination: result === 'draw' ? 'draw' : 'points',
          participants: [
            participant('east', 'alice'),
            participant('west', 'secret-name', 'private'),
          ],
        }),
      events: async () => finishedXmjEvents('west', hands) as { type: string; roomId: string }[],
    });
    const entry = await tenantGameCard(XMJ_ROOM, base);
    assert.ok(entry);
    const svg = await renderTenantGameCard(entry, base);
    assert.ok(svg.includes(`>${outcome}</text>`));
    assert.ok(svg.includes('>Anonymous</text>'));
    assert.ok(!svg.includes('secret-name'));
    const totals = [...svg.matchAll(/>(\d+) tai<\/text>/g)].map((match) => Number(match[1]));
    assert.deepEqual(totals, result === 'draw' ? [6, 6] : [6, 12]);
  }
});

test('XMJ cards refuse live, between-hand, aborted, missing and mismatched logs', async () => {
  await loadRegistry();
  const full = finishedXmjEvents() as { type: string; roomId: string }[];
  const created = full[0]!;
  const { variantTenantForRoomId } = await import('./variant-tenant/registry.js');
  const card = variantTenantForRoomId(XMJ_ROOM)?.card;
  assert.equal(card?.layout, 'match');
  if (card?.layout !== 'match') assert.fail('XMJ uses a match card');
  assert.equal(card.finalScores(full, 'xmj_other'), null);
  for (const events of [
    null,
    [],
    [created],
    full.slice(0, 2), // One hand won, but the match has hands left.
    [created, { type: 'game-aborted', at: 2, roomId: XMJ_ROOM, reason: 'no-start' }],
    finishedXiangqiEvents(),
  ]) {
    const base = store({
      summary: async () =>
        gameRecord({
          roomId: XMJ_ROOM,
          variant: XIANGQI_MAHJONG_SPEC_ID,
          result: 'east-wins',
          termination: 'points',
          participants: [participant('east', 'alice'), participant('west', 'bob')],
        }),
      events: async () => events as { type: string; roomId: string }[] | null,
    });
    assert.equal(await tenantGameCard(XMJ_ROOM, base), null);
    assert.equal(await tenantGamePageMeta(`/room/${XMJ_ROOM}`, base), null);
  }
});

test('tenants with review URLs bind cards except Fanfanqi, which exports without a card', async () => {
  await loadRegistry();
  const { registeredVariantTenants } = await import('./variant-tenant/registry.js');
  let cards = 0;
  for (const entry of registeredVariantTenants()) {
    if (entry.card?.layout === 'gomoku' || entry.card?.layout === 'chinese-checkers') {
      assert.ok(
        entry.finishedGameOpensRoom || entry.reviewRouteBase,
        `${entry.kind}: a card needs a page`,
      );
      assert.equal(entry.card.variant, entry.gameSpecId, entry.kind);
      assert.equal(entry.card.finalPosition([], `${entry.roomIdPrefix}x`), null);
      continue;
    }
    if (entry.card?.layout === 'go') {
      // Go draws stones from a replay like Gomoku; its page and card are both
      // admin-only while the variant is hidden (go-http.ts).
      assert.equal(entry.reviewRouteBase, '/go/game', entry.kind);
      assert.equal(entry.export?.gameRouteBase, '/go/game', entry.kind);
      assert.equal(entry.card.variant, entry.gameSpecId, entry.kind);
      assert.equal(entry.card.finalPosition([], `${entry.roomIdPrefix}x`), null);
      continue;
    }
    if (entry.card?.layout === 'match') {
      assert.equal(entry.finishedGameOpensRoom, true, `${entry.kind}: match cards need a page`);
      assert.equal(entry.card.variant, entry.gameSpecId, entry.kind);
      assert.equal(entry.card.finalScores([], `${entry.roomIdPrefix}x`), null);
      continue;
    }
    if (entry.gameSpecId === 'three-kingdoms-banqi') {
      // TK has no seatBoard: its card uses a masked public FEN and the
      // explicit review route, never the secret deal. Its export is the masked
      // one (three-kingdoms-banqi-export.test.ts guards what it may carry).
      assert.equal(entry.export?.gameRouteBase, '/three-kingdoms-banqi/game');
      assert.equal(entry.reviewRouteBase, '/three-kingdoms-banqi/game');
      assert.equal(entry.seatBoard, undefined);
      assert.ok(entry.card);
      assert.equal(entry.card.variant, entry.gameSpecId);
      assert.equal(entry.card.fenAtPly([], `${entry.roomIdPrefix}x`, 0), null);
      continue;
    }
    if (!entry.export) {
      assert.ok(!entry.card, `${entry.kind}: a card needs the export's review URL`);
      continue;
    }
    if (entry.gameSpecId === 'ffq-banqi') {
      assert.equal(entry.export.gameRouteBase, '/ffq-banqi/game');
      assert.equal(entry.card, null, 'masked exports do not enable a share card');
      continue;
    }
    assert.ok(entry.card, `${entry.kind}: a review URL wants a share card (#368)`);
    assert.ok(
      isPositionOgVariant(entry.card.variant),
      `${entry.kind}: card variant '${entry.card.variant}' has a position renderer`,
    );
    assert.equal(entry.card.variant, entry.gameSpecId, entry.kind);
    // Fail closed on garbage, every tenant.
    assert.equal(entry.card.fenAtPly([], `${entry.roomIdPrefix}x`, 0), null);
    cards += 1;
  }
  assert.ok(cards >= 8, `expected the eight review tenants, saw ${cards}`);
});
