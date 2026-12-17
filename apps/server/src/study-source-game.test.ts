// A Banqi chapter copies its source game's stored analysis only once the game
// is finished: the chapter-from-game writer is the gate, and a live game's
// analysis rows are never even read.
import assert from 'node:assert/strict';
import test from 'node:test';
import { getBanqiLegalMoves } from '@mistboard/game';
import type { BanqiDecision } from './banqi-analysis.js';
import { banqiTenant } from './banqi-tenant.js';
import type { RecentEveGameRecord } from './persistence.js';
import type { StoredPlyEval } from './persistence-game-analysis.js';
import { buildStudyFromGame, setStudyFromGameStoreForTests } from './study-from-game.js';
import { type SourceGameReads, studySourceGameAnalysis } from './study-source-game.js';
import { buildTenantGameSummary } from './variant-tenant/events.js';
import './variant-tenant/register-tenants.js';
import {
  applyTenantEvent,
  createTenantRuntimeRoom,
  createTenantRuntimeRoomFromEvents,
  replayTenantEvents,
} from './variant-tenant/runtime.js';

process.env.MISTBOARD_BANQI_ENABLED = 'true';

type Event = { type: string; at: number; roomId: string; [key: string]: unknown };

/** A site Banqi game: the tenant deals, both seats sit, the first legal move
 *  is played `plies` times, then (unless `finish` is false) the mover resigns. */
function banqiGame(roomId: string, plies: number, finish: boolean) {
  const created = createTenantRuntimeRoom(banqiTenant, roomId, { now: 1 });
  if (!created.ok) throw new Error(created.error);
  const events: Event[] = [created.room.events[0] as Event];
  let at = 2;
  for (const [index, seat] of banqiTenant.colors.entries())
    events.push({ type: 'seat-assigned', at: at++, roomId, clientId: `c${index}`, seat });
  let projection = replayTenantEvents(banqiTenant, events as never);
  for (let ply = 0; ply < plies; ply += 1) {
    const status = projection.state.status;
    if (status.type !== 'playing') break;
    const move = getBanqiLegalMoves(projection.state)[ply % 3];
    if (!move) break;
    const event = { type: 'move-played', at: at++, roomId, color: status.turn, move };
    events.push(event);
    projection = applyTenantEvent(banqiTenant, projection, event as never);
  }
  const status = projection.state.status;
  if (finish && status.type === 'playing')
    events.push({ type: 'seat-resigned', at: at++, roomId, color: status.turn });
  const done = createTenantRuntimeRoomFromEvents(banqiTenant, [
    ...events,
    ...(finish ? [] : [{ type: 'seat-resigned', at, roomId, color: 'red' }]),
  ] as never);
  assert.ok(done.ok);
  const record: RecentEveGameRecord = {
    ...buildTenantGameSummary(banqiTenant, done.room),
    // The summary's end is the resignation's time (for a live game, one the
    // log never reached).
    endedAt: new Date(finish ? events.at(-1)!.at : at),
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
  };
  return { events, record };
}

function spyReads(plies: StoredPlyEval[], decisions: BanqiDecision[] | null) {
  const asked: string[] = [];
  const reads: SourceGameReads = {
    build: buildStudyFromGame,
    analysis: async (roomId) => {
      asked.push(`analysis ${roomId}`);
      return plies;
    },
    decisions: async (roomId) => {
      asked.push(`decisions ${roomId}`);
      return decisions;
    },
  };
  return { reads, asked };
}

const evals = (count: number): StoredPlyEval[] =>
  Array.from({ length: count }, (_, ply) => ({ ply, cp: 10 - ply, mate: null, best: null }));

test('an unfinished source game gives the chapter nothing, and its analysis is never read', async () => {
  const live = banqiGame('bq_srclive', 6, false);
  setStudyFromGameStoreForTests({
    // A live room has no stored summary; a summary claiming an end the log
    // never reached is refused the same way.
    getGameSummary: async () => ({ ...live.record, roomId: 'bq_srclive' }),
    loadRoomEvents: async () => live.events,
  });
  try {
    const { reads, asked } = spyReads(evals(7), []);
    assert.equal(await studySourceGameAnalysis('banqi', 'bq_srclive', reads), null);
    assert.deepEqual(asked, []);
  } finally {
    setStudyFromGameStoreForTests(null);
  }
});

test('a finished source game gives its stored evals and its line as a chapter spells it', async () => {
  const done = banqiGame('bq_srcdone', 6, true);
  setStudyFromGameStoreForTests({
    getGameSummary: async () => done.record,
    loadRoomEvents: async () => done.events,
  });
  try {
    const built = await buildStudyFromGame('banqi', 'bq_srcdone');
    assert.ok(built.ok, JSON.stringify(built));
    const row = (ply: number, candidates?: BanqiDecision['candidates']): BanqiDecision => ({
      ply,
      mover: 'red',
      bestWin: 50,
      playedWin: 50,
      realizedWin: 60,
      playedRank: 1,
      ...(candidates ? { candidates } : {}),
    });
    const { reads } = spyReads(evals(7), [
      row(1, [{ move: 'a0a0', win: 50, played: true }]),
      // An older cached row without candidates cannot be stored on a chapter.
      row(3),
    ]);
    const game = await studySourceGameAnalysis('banqi', 'bq_srcdone', reads);
    assert.ok(game);
    assert.equal(game.rootFen, built.tree.rootFen);
    const mainline: string[] = [];
    for (let node = built.tree.root.children[0]; node; node = node.children[0])
      mainline.push(node.uci);
    assert.deepEqual(game.moves, mainline);
    assert.equal(game.moves.length, 6);
    assert.equal(game.plies.length, 7);
    assert.deepEqual(
      game.decisions?.rows.map((entry) => entry.ply),
      [1],
    );
    // Only Banqi has a copy path.
    assert.equal(await studySourceGameAnalysis('jieqi', 'bq_srcdone', reads), null);
  } finally {
    setStudyFromGameStoreForTests(null);
  }
});
