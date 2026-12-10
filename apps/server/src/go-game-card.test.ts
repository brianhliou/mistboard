import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { after, before, test } from 'node:test';
import * as game from '@mistboard/game';
import { SGF_CONTENT_TYPE } from './game-export-shared.js';
import { resolveGameExport } from './game-export-tenant.js';
import { goCardTotal, goPointsInZi } from './go-registration.js';
import {
  renderTenantGameCard,
  serveTenantGameOgImage,
  type TenantGameCardStore,
  tenantGameCard,
} from './og-game-tenant.js';
import type { GameRecord } from './persistence.js';
import { attachProfileBoards, resetProfileBoardCache } from './profile-game-boards.js';
import { variantTenantForRoomId } from './variant-tenant/registry.js';

// The share card and SGF export of a finished Go game (#1231). Both read the
// stored log; the card is drawn only for a caller the Go gate admitted.
const FLAG = 'MISTBOARD_GO_ENABLED';
const original = process.env[FLAG];
before(() => {
  process.env[FLAG] = 'true';
});
after(() => {
  if (original === undefined) delete process.env[FLAG];
  else process.env[FLAG] = original;
});

type Step = [game.GoRoomMove, game.GoColor];
const at = (x: number, y: number) => y * 9 + x;
const place = (x: number, y: number, seat: game.GoColor): Step => [
  { type: 'place', point: at(x, y) },
  seat,
];

/** A stored log: the room's opening events, then each canonical move as the
 *  runtime logs it. A room opened today records its komi (7) in the setup;
 *  `legacy` writes a log from before 2026-12-09, with no setup, which replays
 *  at the 7.5 komi it was played at. */
function storedLog(
  roomId: string,
  steps: readonly Step[],
  { ending, legacy = false }: { ending?: 'white-resigns'; legacy?: boolean } = {},
) {
  const events: Record<string, unknown>[] = [
    {
      type: 'room-created',
      at: 1,
      roomId,
      gameSpecId: game.GO_SPEC_ID,
      ...(legacy ? {} : { setup: game.goRoomSetup() }),
    },
    { type: 'seat-assigned', at: 2, roomId, seat: 'black', clientId: 'alice' },
    { type: 'seat-assigned', at: 3, roomId, seat: 'white', clientId: 'bob' },
  ];
  let state = game.createGoRoomState(roomId, legacy ? game.GO_ROOM_LEGACY_KOMI : undefined);
  for (const [move, seat] of steps) {
    const canonical = game.canonicalGoRoomMove(state, move, seat);
    assert.ok(canonical, `refused ${JSON.stringify(move)} for ${seat}`);
    state = game.applyGoRoomMove(state, canonical);
    events.push({
      type: 'move-played',
      at: events.length + 1,
      roomId,
      color: seat,
      move: canonical,
    });
  }
  if (ending === 'white-resigns')
    events.push({ type: 'seat-resigned', at: events.length + 1, roomId, color: 'white' });
  return events as unknown as readonly { type: string; roomId: string }[];
}

const SCORED_STEPS: readonly Step[] = [
  place(2, 2, 'black'),
  place(6, 6, 'white'),
  place(2, 6, 'black'),
  place(6, 2, 'white'),
  place(4, 4, 'black'),
  [{ type: 'pass' }, 'white'],
  [{ type: 'pass' }, 'black'],
  [{ type: 'accept' }, 'black'],
  [{ type: 'accept' }, 'white'],
];

/** Black walls the D file and White the F file; then Black drops a stone into
 *  White's side (H5) and White one into Black's (B5). After both pass, both
 *  intruders are marked dead and both seats accept: Black 36, White 36 + komi.
 *  The server's proposal depends on the room's seed, so only the stones it
 *  left alive are toggled. */
function deadSteps(roomId: string): Step[] {
  const play: Step[] = [
    ...Array.from({ length: 9 }, (_, y) => [place(3, y, 'black'), place(5, y, 'white')]).flat(),
    place(7, 4, 'black'),
    place(1, 4, 'white'),
    [{ type: 'pass' }, 'black'],
    [{ type: 'pass' }, 'white'],
  ];
  const proposed = new Set(finishedState(roomId, play).scoring?.dead ?? []);
  const toggles = [at(1, 4), at(7, 4)]
    .filter((point) => !proposed.has(point))
    .map((point): Step => [{ type: 'toggle-dead', point }, 'black']);
  return [...play, ...toggles, [{ type: 'accept' }, 'black'], [{ type: 'accept' }, 'white']];
}

function finishedState(
  roomId: string,
  steps: readonly Step[],
  komi: number = game.GO_DEFAULT_KOMI,
): game.GoRoomState {
  let state = game.createGoRoomState(roomId, komi);
  for (const [move, seat] of steps) {
    const canonical = game.canonicalGoRoomMove(state, move, seat);
    assert.ok(canonical);
    state = game.applyGoRoomMove(state, canonical);
  }
  return state;
}

function record(roomId: string, overrides: Partial<GameRecord> = {}): GameRecord {
  return {
    roomId,
    variant: game.GO_SPEC_ID,
    mode: 'pvp',
    result: 'white-wins',
    termination: 'score',
    plyCount: 0,
    startedAt: new Date('2026-11-24T10:00:00Z'),
    endedAt: new Date('2026-11-24T10:20:00Z'),
    whiteName: null,
    blackName: null,
    corpusId: null,
    rated: false,
    visibility: 'public',
    participants: (['black', 'white'] as const).map((color) => ({
      color,
      displayName: color === 'black' ? 'alice' : 'bob',
      subjectType: 'user',
      subjectId: color === 'black' ? 'alice' : 'bob',
      visibility: 'public',
    })),
    ...overrides,
  };
}

function storeFor(
  roomId: string,
  events: readonly { type: string; roomId: string }[],
  overrides: Partial<GameRecord> = {},
): TenantGameCardStore {
  const summary = record(roomId, overrides);
  return {
    summary: async () => summary,
    events: async () => events,
    analysis: async () => assert.fail('Go has no stored analysis'),
  };
}

function exportOf(roomId: string, events: readonly unknown[], overrides: Partial<GameRecord> = {}) {
  return resolveGameExport({
    roomId,
    format: 'sgf',
    summary: {
      ...record(roomId, overrides),
      jobId: null,
      gameIndex: null,
      whiteEngineId: null,
      blackEngineId: null,
      timeControl: null,
      initialMs: 600_000,
      incrementMs: 5_000,
    },
    events,
  });
}

function finalRoom(
  events: readonly unknown[],
  roomId: string,
  lang?: 'en' | 'zh-hans' | 'zh-hant',
) {
  const position = variantTenantForRoomId(roomId)?.card;
  assert.ok(position && position.layout === 'go');
  const final = position.finalPosition(events, roomId, lang);
  assert.ok(final, 'a finished Go log has a final position');
  return final;
}

test('a scored game exports SGF with the stored result and only the stones and passes', () => {
  const roomId = 'go_22222222-2222-4222-8222-222222222222';
  const events = storedLog(roomId, SCORED_STEPS);
  const resolved = exportOf(roomId, events);
  assert.equal(resolved.status, 200);
  if (resolved.status !== 200) return;
  assert.equal(resolved.contentType, SGF_CONTENT_TYPE);
  const sgf = resolved.body;
  assert.match(sgf, /^\(;GM\[1\]FF\[4\]CA\[UTF-8\]SZ\[9\]KM\[7\]RU\[Chinese\]/);
  assert.match(sgf, /PB\[alice\]PW\[bob\]/);
  // Five stones and two passes; the two accepts are scoring actions, not plies.
  assert.equal((sgf.match(/;[BW]\[/g) ?? []).length, 7);
  assert.ok(sgf.endsWith(';B[ee];W[];B[])'), sgf);

  const parsed = game.parseGoSgf(sgf);
  assert.ok(parsed.ok);
  // The RE is the kernel's finalized score, the one both seats accepted.
  let state = game.createGoRoomState(roomId);
  for (const [move, seat] of SCORED_STEPS) {
    const canonical = game.canonicalGoRoomMove(state, move, seat);
    assert.ok(canonical);
    state = game.applyGoRoomMove(state, canonical);
  }
  assert.equal(state.status.type, 'finished');
  assert.ok(state.go.result);
  assert.equal(parsed.declaredResult, game.goResultString(state.go.result));
  assert.deepEqual(parsed.state.board, state.go.board);
  assert.deepEqual(parsed.state.moves, state.go.moves);
});

test('a resignation exports the winner with R from the stored ending', () => {
  const roomId = 'go_33333333-3333-4333-8333-333333333333';
  const steps = [place(4, 4, 'black'), place(3, 3, 'white')];
  const resigned = exportOf(roomId, storedLog(roomId, steps, { ending: 'white-resigns' }), {
    result: 'black-wins',
    termination: 'resignation',
  });
  assert.equal(resigned.status, 200);
  if (resigned.status !== 200) return;
  // White resigned, so Black won: SGF writes the winner.
  assert.match(resigned.body, /RE\[B\+R\]/);
  assert.ok(resigned.body.endsWith(';B[ee];W[df])'), resigned.body);
});

test('an unfinished game has no SGF and no card', async () => {
  const roomId = 'go_44444444-4444-4444-8444-444444444444';
  const events = storedLog(roomId, [place(4, 4, 'black')]);
  assert.equal(exportOf(roomId, events).status, 403);
  assert.equal(await tenantGameCard(roomId, storeFor(roomId, events), { admitted: true }), null);
});

test('the card draws every stone of the final position and rings the last one', async () => {
  const roomId = 'go_55555555-5555-4555-8555-555555555555';
  const events = storedLog(roomId, SCORED_STEPS);
  const store = storeFor(roomId, events);
  const entry = await tenantGameCard(roomId, store, { admitted: true });
  assert.ok(entry, 'an admitted caller gets the finished Go card');
  assert.equal(entry.card.layout, 'go');
  const svg = await renderTenantGameCard(entry, store);
  const final = finalRoom(events, roomId);
  const stones = final.board.filter((cell) => cell !== null).length;
  assert.equal(stones, 5);
  assert.equal((svg.match(/class="go-stone /g) ?? []).length, stones);
  assert.equal((svg.match(/class="go-stone go-stone--black"/g) ?? []).length, 3);
  assert.equal((svg.match(/class="go-stone go-stone--white"/g) ?? []).length, 2);
  // The last stone placed was Black's tengen; the passes after it ring nothing.
  assert.equal(final.lastMove, at(4, 4));
  assert.equal((svg.match(/class="go-last"/g) ?? []).length, 1);
  assert.match(svg, />alice<\/text>/);
  assert.match(svg, />bob<\/text>/);
  assert.ok(final.result);
  assert.ok(svg.includes(final.result), `caption carries ${final.result}`);
});

test('a scored card crosses the accepted dead stones and shows each side its point total', async () => {
  // A game from before 2026-12-09, at 7.5 komi: its log has no setup, and it
  // still counts, totals and captions at 7.5.
  const roomId = 'go_77777777-7777-4777-8777-777777777777';
  const steps = deadSteps(roomId);
  const events = storedLog(roomId, steps, { legacy: true });
  const state = finishedState(roomId, steps, game.GO_ROOM_LEGACY_KOMI);
  assert.equal(state.status.type === 'finished' && state.status.reason, 'score');
  const score = state.go.result;
  assert.ok(score);
  // The kernel's own count of the same position and dead set.
  const recount = game.scoreGo(state.go, state.scoring?.dead ?? []);
  assert.ok(recount.ok);
  assert.deepEqual(score.dead, [at(1, 4), at(7, 4)]);
  assert.deepEqual(recount.score.dead, score.dead);
  assert.equal(score.black, 36);
  assert.equal(score.white, 36);
  assert.equal(score.komi, 7.5);

  const final = finalRoom(events, roomId);
  assert.deepEqual(final.dead, recount.score.dead);
  assert.deepEqual(final.totals, { black: 36, white: 43.5 });
  assert.deepEqual(final.totalLabels, { black: '36', white: '43.5' });

  const store = storeFor(roomId, events);
  const entry = await tenantGameCard(roomId, store, { admitted: true });
  assert.ok(entry);
  const svg = await renderTenantGameCard(entry, store);
  // Every stone is still drawn; the two dead ones faded and crossed.
  assert.equal((svg.match(/class="go-stone /g) ?? []).length, 20);
  const crossed = [...svg.matchAll(/data-go-dead="(\d+)"/g)].map((match) => Number(match[1]));
  assert.deepEqual(crossed, [at(1, 4), at(7, 4)]);
  for (const point of crossed)
    assert.match(svg, new RegExp(`data-go-stone="${point}" class="go-stone [^"]* go-dead"`));
  // The last stone placed (B5) is dead, so it gets the cross, not the ring.
  assert.equal(final.lastMove, at(1, 4));
  assert.equal((svg.match(/class="go-last"/g) ?? []).length, 0);
  // Totals beside the names, not match points; the result line is unchanged.
  assert.match(svg, /font-size="40" font-weight="700">36<\/text>/);
  assert.match(svg, /font-size="40" font-weight="700">43\.5<\/text>/);
  assert.doesNotMatch(svg, /font-weight="700">[01]<\/text>/);
  assert.ok(svg.includes('White won by 7.5 points'), 'the result line stays');
});

test('a scored card draws the counted territory on every empty and dead point', async () => {
  const roomId = 'go_7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a';
  const steps = deadSteps(roomId);
  const events = storedLog(roomId, steps);
  const score = finishedState(roomId, steps).go.result;
  assert.ok(score);
  const final = finalRoom(events, roomId);
  // The kernel's ownership, the one the review board draws, not a recount.
  assert.deepEqual(final.ownership, score.ownership);

  const store = storeFor(roomId, events);
  const entry = await tenantGameCard(roomId, store, { admitted: true });
  assert.ok(entry);
  const svg = await renderTenantGameCard(entry, store);
  const squares = (owner: game.GoColor) =>
    [...svg.matchAll(new RegExp(`go-territory--${owner}" data-go-territory="(\\d+)"`, 'g'))]
      .map((match) => Number(match[1]))
      .sort((a, b) => a - b);
  const files = (from: number, to: number) =>
    Array.from({ length: 9 }, (_, y) =>
      Array.from({ length: to - from + 1 }, (_, i) => at(from + i, y)),
    )
      .flat()
      .sort((a, b) => a - b);
  // Black's side is files A to C (27 points, the dead White intruder at B5
  // among them), White's G to J; the E file between the walls is neutral, and
  // a living stone carries no square.
  assert.deepEqual(squares('black'), files(0, 2));
  assert.deepEqual(squares('white'), files(6, 8));
  for (const point of [at(1, 4), at(7, 4)])
    assert.match(svg, new RegExp(`data-go-territory="${point}"`));
  for (let y = 0; y < 9; y += 1)
    for (const x of [3, 4, 5])
      assert.doesNotMatch(svg, new RegExp(`data-go-territory="${at(x, y)}"`));
});

test('a resigned card keeps 1 and 0 and crosses nothing', async () => {
  const roomId = 'go_99999999-9999-4999-8999-999999999999';
  const events = storedLog(roomId, [place(4, 4, 'black'), place(3, 3, 'white')], {
    ending: 'white-resigns',
  });
  const final = finalRoom(events, roomId);
  assert.deepEqual(final.dead, []);
  assert.equal(final.totals, null);
  assert.equal(final.totalLabels, null);
  assert.equal(finalRoom(events, roomId, 'zh-hant').totalLabels, null);
  assert.equal(final.ownership, null);
  const store = storeFor(roomId, events, { result: 'black-wins', termination: 'resignation' });
  const entry = await tenantGameCard(roomId, store, { admitted: true });
  assert.ok(entry);
  const svg = await renderTenantGameCard(entry, store);
  assert.doesNotMatch(svg, /go-dead/);
  // Never counted, so no territory either.
  assert.doesNotMatch(svg, /go-territory/);
  assert.match(svg, /font-size="40" font-weight="700">1<\/text>/);
  assert.match(svg, /font-size="40" font-weight="700">0<\/text>/);
  assert.ok(svg.includes('Black won by resignation'));
});

test('a card asked for in a zh script writes its result line and name in that script', async () => {
  // A 7.5-komi game (logged before 2026-12-09) keeps the quarter-子 margin.
  const scoredId = 'go_7b7b7b7b-7b7b-4b7b-8b7b-7b7b7b7b7b7b';
  const scoredEvents = storedLog(scoredId, deadSteps(scoredId), { legacy: true });
  const scored = storeFor(scoredId, scoredEvents);
  const scoredEntry = await tenantGameCard(scoredId, scored, { admitted: true });
  assert.ok(scoredEntry);
  const hant = await renderTenantGameCard(scoredEntry, scored, new Map(), 'zh-hant');
  // Chinese rules count the margin in 子, two points each: 7.5 points is 3¾子.
  assert.ok(hant.includes('>白方勝3又3/4子</text>'), 'the zh-hant margin line');
  assert.ok(!hant.includes('目'), 'no Japanese-style 目 margin');
  assert.ok(hant.includes('>圍棋</text>'), 'the zh-hant name');
  assert.ok(!hant.includes('White won'), 'no English result line left');
  const scoredHans = await renderTenantGameCard(scoredEntry, scored, new Map(), 'zh-hans');
  assert.ok(scoredHans.includes('>白方胜3又3/4子</text>'), 'the zh-hans margin line');
  const scoredEn = await renderTenantGameCard(scoredEntry, scored);
  assert.ok(scoredEn.includes('>White won by 7.5 points</text>'), 'English stays in points');
  // The zh totals are in 子 too (36 points is 18, 43.5 is 21又3/4), so they
  // differ by the 3又3/4 the line states; English keeps 36 and 43.5.
  const totalsIn = (svg: string) =>
    [
      ...svg.matchAll(/text-anchor="end"[^>]*font-size="40" font-weight="700">([^<]+)<\/text>/g),
    ].map((m) => m[1]);
  for (const svg of [hant, scoredHans]) {
    assert.deepEqual(totalsIn(svg), ['18', '21又3/4']);
    assert.doesNotMatch(svg, /font-weight="700">(36|43\.5)<\/text>/);
  }
  assert.deepEqual(totalsIn(scoredEn), ['36', '43.5']);
  // Totals minus each other equal the stated margin, in either unit.
  const zhTotals = finalRoom(scoredEvents, scoredId, 'zh-hant');
  assert.ok(zhTotals.totals);
  assert.deepEqual(zhTotals.totalLabels, { black: '18', white: '21又3/4' });
  const margin = zhTotals.totals.white - zhTotals.totals.black;
  assert.equal(margin, 7.5);
  assert.ok(hant.includes(`>白方勝${goPointsInZi(margin)}子</text>`));
  assert.ok(scoredEn.includes(`>White won by ${margin} points</text>`));
  // The board is the same picture in any language.
  assert.equal((hant.match(/data-go-territory=/g) ?? []).length, 54);

  const resignedId = 'go_9a9a9a9a-9a9a-4a9a-8a9a-9a9a9a9a9a9a';
  const resignedEvents = storedLog(resignedId, [place(4, 4, 'black'), place(3, 3, 'white')], {
    ending: 'white-resigns',
  });
  const resigned = storeFor(resignedId, resignedEvents, {
    result: 'black-wins',
    termination: 'resignation',
  });
  const resignedEntry = await tenantGameCard(resignedId, resigned, { admitted: true });
  assert.ok(resignedEntry);
  const hans = await renderTenantGameCard(resignedEntry, resigned, new Map(), 'zh-hans');
  assert.ok(hans.includes('>黑方中盘胜</text>'), 'the zh-hans resignation line');
  assert.ok(hans.includes('>围棋</text>'), 'the zh-hans name');
  assert.ok(!hans.includes('Black won'));
  // English stays the default and is unchanged.
  const en = await renderTenantGameCard(resignedEntry, resigned);
  assert.ok(en.includes('>Black won by resignation</text>'));
  assert.ok(en.includes('>Go</text>'));
});

test("a game at today's 7 komi counts, captions and exports at 7", async () => {
  const roomId = 'go_7d7d7d7d-7d7d-4d7d-8d7d-7d7d7d7d7d7d';
  const steps = deadSteps(roomId);
  const events = storedLog(roomId, steps);
  const score = finishedState(roomId, steps).go.result;
  assert.ok(score);
  assert.deepEqual([score.black, score.white, score.komi, score.margin], [36, 36, 7, 7]);
  const final = finalRoom(events, roomId);
  assert.deepEqual(final.totals, { black: 36, white: 43 });
  const store = storeFor(roomId, events);
  const entry = await tenantGameCard(roomId, store, { admitted: true });
  assert.ok(entry);
  const en = await renderTenantGameCard(entry, store);
  assert.ok(en.includes('>White won by 7 points</text>'));
  const hans = await renderTenantGameCard(entry, store, new Map(), 'zh-hans');
  assert.ok(hans.includes('>白方胜3又1/2子</text>'));
  const resolved = exportOf(roomId, events);
  assert.equal(resolved.status, 200);
  if (resolved.status !== 200) return;
  assert.match(resolved.body, /KM\[7\]/);
  assert.match(resolved.body, /RE\[W\+7\]/);
});

/** Both walls on the middle files, Black's bent one point left on row 5:
 *  Black 44, White 37 + 7 komi = 44, a tie (jigo). */
function jigoSteps(): Step[] {
  const walls = Array.from({ length: 9 }, (_, y) => {
    const bend = y === 4 ? 1 : 0;
    return [place(4 - bend, y, 'black'), place(5 - bend, y, 'white')];
  }).flat();
  return [
    ...walls,
    [{ type: 'pass' }, 'black'],
    [{ type: 'pass' }, 'white'],
    [{ type: 'accept' }, 'black'],
    [{ type: 'accept' }, 'white'],
  ];
}

test('a tie at komi 7 is a draw on the card and RE[0] KM[7] in the SGF', async () => {
  const roomId = 'go_7e7e7e7e-7e7e-4e7e-8e7e-7e7e7e7e7e7e';
  const steps = jigoSteps();
  const state = finishedState(roomId, steps);
  assert.deepEqual(state.status, { type: 'finished', winner: null, reason: 'score' });
  const events = storedLog(roomId, steps);
  const final = finalRoom(events, roomId);
  assert.deepEqual(final.totals, { black: 44, white: 44 });
  const store = storeFor(roomId, events, { result: 'draw' });
  const entry = await tenantGameCard(roomId, store, { admitted: true });
  assert.ok(entry);
  const en = await renderTenantGameCard(entry, store);
  assert.ok(en.includes('>Drawn on points</text>'), 'the draw line');
  assert.doesNotMatch(en, /won by/);
  assert.match(en, /font-size="40" font-weight="700">44<\/text>/);
  const hans = await renderTenantGameCard(entry, store, new Map(), 'zh-hans');
  assert.ok(hans.includes('>数子和棋</text>'));
  const hant = await renderTenantGameCard(entry, store, new Map(), 'zh-hant');
  assert.ok(hant.includes('>數子和棋</text>'));

  const resolved = exportOf(roomId, events, { result: 'draw' });
  assert.equal(resolved.status, 200);
  if (resolved.status !== 200) return;
  assert.match(resolved.body, /KM\[7\]/);
  assert.match(resolved.body, /RE\[0\]/);
  const parsed = game.parseGoSgf(resolved.body);
  assert.ok(parsed.ok);
  assert.equal(parsed.declaredResult, '0');
});

test('a points margin reads in 子 as Chinese rules write it, quarters and halves included', () => {
  assert.equal(goPointsInZi(7.5), '3又3/4');
  assert.equal(goPointsInZi(0.5), '1/4');
  assert.equal(goPointsInZi(1.5), '3/4');
  assert.equal(goPointsInZi(2.5), '1又1/4');
  // Whole-number komi (a parsed position or SGF) gives halves and whole 子.
  assert.equal(goPointsInZi(1), '1/2');
  assert.equal(goPointsInZi(3), '1又1/2');
  assert.equal(goPointsInZi(2), '1');
  assert.equal(goPointsInZi(12), '6');
});

test('a side total reads in points in English and in 子 in the zh scripts', () => {
  assert.equal(goCardTotal(43.5), '43.5');
  assert.equal(goCardTotal(36, 'en'), '36');
  assert.equal(goCardTotal(36, 'zh-hant'), '18');
  assert.equal(goCardTotal(43.5, 'zh-hans'), '21又3/4');
  // The widest 9x9 total: 81 points plus 7.5 komi is 44又1/4 子.
  assert.equal(goCardTotal(88.5, 'zh-hant'), '44又1/4');
  assert.equal(goCardTotal(0, 'zh-hant'), '0');
});

test('the widest zh total fits its slot without running into a long name', async () => {
  // 81.5 points (40又3/4) for White, beside the bot's name and a long one.
  const roomId = 'go_7c7c7c7c-7c7c-4c7c-8c7c-7c7c7c7c7c7c';
  const events = storedLog(roomId, deadSteps(roomId));
  const store = storeFor(roomId, events);
  const entry = await tenantGameCard(roomId, store, { admitted: true });
  assert.ok(entry);
  const wide = {
    ...entry,
    players: ['Go Bot Level 8', 'Stone Garden Player'] as [string, string],
    card: {
      ...entry.card,
      finalPosition: (log: readonly unknown[], id: string, lang?: 'en' | 'zh-hans' | 'zh-hant') => {
        assert.ok(entry.card.layout === 'go');
        const final = entry.card.finalPosition(log, id, lang);
        return final && { ...final, totalLabels: { black: '18', white: '40又3/4' } };
      },
    },
  } as typeof entry;
  const svg = await renderTenantGameCard(wide, store, new Map(), 'zh-hant');
  const score = svg.match(/<text x="(\d+(?:\.\d+)?)"[^>]*text-anchor="end"[^>]*>40又3\/4<\/text>/);
  assert.ok(score, 'the wide total is drawn right-aligned');
  // Every name line ends before the score's left edge (og-card-board's
  // textWidth estimate: a CJK glyph 1em, anything else 0.56em). The shared
  // layout narrows the name column by the widest score and wraps at spaces;
  // a single word it cannot wrap shrinks only to 30px, so in zh a one-word
  // name past about 13 characters runs into the total (about 17 in English).
  const scoreLeft = Number(score[1]) - (5 * 0.56 + 1) * 40;
  const names = [
    ...svg.matchAll(
      /<text x="(\d+(?:\.\d+)?)" y="[^"]*" fill="#f3f4f6"[^>]*font-size="(\d+)"[^>]*>([^<]+)<\/text>/g,
    ),
  ].filter((match) => /Go|Bot|Level|Stone|Garden|Player|8/.test(match[3]!));
  assert.ok(names.length >= 2, 'the names are drawn');
  for (const [, x, size, line] of names) {
    const width = [...line!].length * 0.56 * Number(size);
    assert.ok(Number(x) + width <= scoreLeft, `"${line}" ends before the total`);
  }
});

test('the card is refused without admission, the way the hidden game page is', async () => {
  const roomId = 'go_66666666-6666-4666-8666-666666666666';
  const store = storeFor(roomId, storedLog(roomId, SCORED_STEPS));
  assert.equal(await tenantGameCard(roomId, store), null);
  assert.equal(await tenantGameCard(roomId, store, { admitted: false }), null);
});

function probe() {
  const seen = {
    status: 0,
    headers: {} as Record<string, string>,
    bytes: 0,
    body: undefined as Buffer | undefined,
  };
  const response = {
    writeHead(status: number, headers: Record<string, string> = {}) {
      seen.status = status;
      seen.headers = headers;
    },
    setHeader() {},
    end(body?: Buffer) {
      seen.bytes = body?.length ?? 0;
      seen.body = body;
    },
  } as unknown as ServerResponse;
  return { seen, response };
}

test('with the flag on, the served card stays private and a warmed one is no guest hit', async () => {
  // The flag is on wherever admins play Go, so it cannot be what makes a card
  // public: while Go is hidden, a CDN must never hold the PNG.
  assert.equal(game.gameSpecForId(game.GO_SPEC_ID).publicSurface, 'hidden');
  const roomId = 'go_88888888-8888-4888-8888-888888888888';
  const store = storeFor(roomId, storedLog(roomId, SCORED_STEPS));
  const admin = probe();
  await serveTenantGameOgImage(roomId, admin.response, store, undefined, { admitted: true });
  assert.equal(admin.seen.status, 200);
  assert.equal(admin.seen.headers['content-type'], 'image/png');
  assert.equal(admin.seen.headers['cache-control'], 'private, no-store');
  assert.ok(admin.seen.bytes > 0);
  // The PNG is now in the in-memory cache; a caller the gate did not admit
  // still gets the default card, never the cached one.
  const guest = probe();
  await serveTenantGameOgImage(roomId, guest.response, store);
  assert.equal(guest.seen.status, 302);
});

test('each language is its own cached card, and still never a guest hit', async () => {
  const roomId = 'go_8b8b8b8b-8b8b-4b8b-8b8b-8b8b8b8b8b8b';
  const store = storeFor(roomId, storedLog(roomId, SCORED_STEPS));
  const served: Buffer[] = [];
  for (const lang of [undefined, 'zh-hans', 'zh-hant'] as const) {
    const admin = probe();
    await serveTenantGameOgImage(roomId, admin.response, store, undefined, {
      admitted: true,
      ...(lang ? { lang } : {}),
    });
    assert.equal(admin.seen.status, 200, lang);
    assert.equal(admin.seen.headers['cache-control'], 'private, no-store', lang);
    assert.ok(admin.seen.body, lang);
    served.push(admin.seen.body);
  }
  // A warmed English card is not what a zh request gets back, nor one zh
  // script the other's.
  const [en, hans, hant] = served as [Buffer, Buffer, Buffer];
  assert.ok(!en.equals(hans) && !en.equals(hant) && !hans.equals(hant));
  const guest = probe();
  await serveTenantGameOgImage(roomId, guest.response, store, undefined, { lang: 'zh-hans' });
  assert.equal(guest.seen.status, 302);
});

test('a Go profile row draws its final stones, and only for a caller the Go gate admits', async () => {
  const roomId = 'go_5c5c5c5c-5c5c-4c5c-8c5c-5c5c5c5c5c5c';
  const events = storedLog(roomId, deadSteps(roomId));
  const loads: string[][] = [];
  const deps = {
    cardForRoomId: (id: string) => variantTenantForRoomId(id)?.card ?? null,
    loadRoomsEvents: async (ids: readonly string[]) => {
      loads.push([...ids]);
      return new Map([[roomId, events as readonly unknown[]]]);
    },
  };
  const rows = [{ roomId, variant: game.GO_SPEC_ID }];
  resetProfileBoardCache();
  try {
    // Not admitted: no board and no log read, cold or warm.
    assert.equal((await attachProfileBoards(rows, deps))[0]?.finalBoard, null);
    assert.equal(
      (await attachProfileBoards(rows, deps, { goAdmitted: false }))[0]?.finalBoard,
      null,
    );
    assert.deepEqual(loads, [], 'a refused Go row read its log');

    const board = (await attachProfileBoards(rows, deps, { goAdmitted: true }))[0]?.finalBoard;
    assert.ok(board && board.shape === 'intersection');
    assert.deepEqual([board.files, board.ranks, board.river, board.palaces], [9, 9, null, []]);
    // Both walls and both dead intruders, as they stood: 9 + 9 + 2 stones.
    assert.equal(board.pieces.length, 20);
    assert.ok(board.pieces.every(([, , ink]) => ink === 'black' || ink === 'white'));
    // Point (x, y) is file x, rank y + 1, as the Go board and the card label it.
    assert.ok(board.pieces.some(([f, r, ink]) => f === 3 && r === 1 && ink === 'black'));
    assert.ok(board.pieces.some(([f, r, ink]) => f === 5 && r === 9 && ink === 'white'));
    assert.ok(board.pieces.some(([f, r, ink]) => f === 7 && r === 5 && ink === 'black'));
    assert.ok(board.pieces.some(([f, r, ink]) => f === 1 && r === 5 && ink === 'white'));

    // Warm now, and still nothing for a caller who is not admitted.
    assert.equal((await attachProfileBoards(rows, deps))[0]?.finalBoard, null);
    assert.equal(loads.length, 1);
  } finally {
    resetProfileBoardCache();
  }
});
