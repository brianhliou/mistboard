// Persistence-off behavior of the puzzle store (#183): without a DB the store
// serves the committed seed corpus directly, byte-identical and in serving
// order, so dev:memory and unit-test runtimes expose the same puzzle surface
// as prod. The DB-backed path (seed sync + round trip) is covered by the
// Postgres-gated tests in persistence-puzzles.test.ts.

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { xiangqiPuzzleTrainingTags } from '@mistboard/game';
import { loadAllSeedPuzzles, seedPuzzleContentHash } from '@mistboard/game/puzzle-seed';
import { positionPuzzleFixture } from './fixtures/xiangqi-position-packet.js';
import { close, getPool, init, isInitialized } from './persistence-db.js';
import { getPuzzleStore, playerPuzzleCount, resetPuzzleStoreForTests } from './puzzle-store.js';
import { type FakePuzzleRow, puzzleStoreRead } from './puzzle-store-test-support.js';

/** Serves `rows` as the puzzles table and returns the ids whose content the
 *  store fetched, in order. */
function servePuzzleRows(t: TestContext, rows: () => readonly FakePuzzleRow[]): string[] {
  const fetched: string[] = [];
  t.mock.method(getPool(), 'query', async (sql: string, values?: [string[]]) => {
    if (sql.includes('SELECT seed_hash')) return { rows: [{ seed_hash: seedPuzzleContentHash() }] };
    const read = puzzleStoreRead(sql, values, rows);
    assert.ok(read, `unexpected query: ${sql}`);
    fetched.push(...(values?.[0] ?? []));
    return read;
  });
  return fetched;
}

function persistedStore(t: TestContext): void {
  resetPuzzleStoreForTests();
  init('postgres://unused@127.0.0.1:9/never');
  t.after(async () => {
    await close();
    resetPuzzleStoreForTests();
  });
}

// Waits for the background refresh by its result, not a fixed time: 20 ms was
// too short on a loaded CI machine. Counts turns, since the tests mock Date.now.
async function settled(done: () => boolean | Promise<boolean>): Promise<void> {
  for (let turn = 0; turn < 2_000 && !(await done()); turn += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  // Let the refresh clear its in-flight mark after its last visible step.
  await new Promise<void>((resolve) => setImmediate(resolve));
}

test('an expired snapshot serves at once and refetches only the rows that changed', async (t) => {
  persistedStore(t);
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const seed = loadAllSeedPuzzles().filter((puzzle) => puzzle.variant === 'xiangqi');
  let corpus: { id: string; title: string }[] = seed.slice(0, 5);
  const ids = corpus.map((puzzle) => puzzle.id);
  const fetched = servePuzzleRows(t, () => corpus.map((data) => ({ data })));

  const first = await getPuzzleStore();
  assert.deepEqual(
    first.puzzles.map((puzzle) => puzzle.id),
    ids,
  );
  assert.deepEqual(fetched, ids);

  // One row edited, one withheld, one added.
  const added = seed[5]!;
  corpus = [{ ...corpus[0]!, title: 'Edited' }, ...corpus.slice(2), added];
  now += 6 * 60_000;
  fetched.length = 0;
  assert.equal(await getPuzzleStore(), first, 'the request that finds it expired does not wait');
  await settled(async () => (await getPuzzleStore()) !== first);

  const next = await getPuzzleStore();
  assert.deepEqual(fetched, [ids[0], added.id]);
  assert.deepEqual(
    next.puzzles.map((puzzle) => puzzle.id),
    [ids[0], ids[2], ids[3], ids[4], added.id],
  );
  assert.equal(next.byId.get(ids[0]!)?.title, 'Edited');
  assert.equal(next.byId.has(ids[1]!), false);
  for (const id of ids.slice(2)) {
    assert.deepEqual(next.tagsById.get(id), first.tagsById.get(id));
    assert.equal(next.difficultyById.get(id), first.difficultyById.get(id));
  }
  assert.ok(next.difficultyById.has(added.id));
});

test('a failed refresh keeps the last good corpus and the next read retries', async (t) => {
  persistedStore(t);
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const warn = t.mock.method(console, 'warn', () => {});
  const data = loadAllSeedPuzzles().find((puzzle) => puzzle.variant === 'xiangqi')!;
  let broken = false;
  let title = data.title;
  servePuzzleRows(t, () => {
    if (broken) throw new Error('database away');
    return [{ data: { ...data, title } }];
  });
  const first = await getPuzzleStore();
  now += 6 * 60_000;
  broken = true;
  assert.equal(await getPuzzleStore(), first);
  await settled(() => warn.mock.callCount() === 1);
  assert.equal(await getPuzzleStore(), first);
  await settled(() => warn.mock.callCount() === 2);
  assert.equal(warn.mock.callCount(), 2);
  broken = false;
  title = 'Recovered';
  assert.equal(await getPuzzleStore(), first);
  await settled(async () => (await getPuzzleStore()) !== first);
  assert.equal((await getPuzzleStore()).byId.get(data.id)?.title, 'Recovered');
});

test('a first load lets other work run between puzzles', async (t) => {
  persistedStore(t);
  // Repeated so the work takes many slices on any machine.
  const rows = Array.from({ length: 6 }, (_, copy) =>
    loadAllSeedPuzzles()
      .filter((puzzle) => puzzle.variant === 'xiangqi')
      .map((puzzle) => ({ data: { ...puzzle, id: `${puzzle.id}-${copy}` } })),
  ).flat();
  servePuzzleRows(t, () => rows);
  let turns = 0;
  let loading = true;
  const tick = () => {
    if (!loading) return;
    turns += 1;
    setImmediate(tick);
  };
  setImmediate(tick);
  await getPuzzleStore();
  loading = false;
  // Nothing in the fake database waits, so every turn is one the load gave up;
  // loading the corpus in one go gives up none.
  assert.ok(turns > 0);
});

test('all serving snapshots withhold a planted source history on a position-only record', async (t) => {
  resetPuzzleStoreForTests();
  init('postgres://unused@127.0.0.1:9/never');
  t.after(async () => {
    await close();
    resetPuzzleStoreForTests();
  });
  const good = positionPuzzleFixture();
  const planted = {
    ...good,
    id: 'planted-position',
    sourceGame: { gameId: 'PRIVATE_GAME_REF', ply: 50 },
    initial: { ...good.initial, id: 'planted-position', moveLog: ['PRIVATE_GAME_HISTORY'] },
  };
  servePuzzleRows(t, () => [
    { data: good, position_only: true },
    { data: planted, position_only: true },
    { data: { ...planted, id: 'stripped-credit', credit: undefined }, position_only: true },
  ]);
  t.mock.method(console, 'warn', () => {});
  const snapshot = await getPuzzleStore();
  assert.equal(snapshot.byId.has(good.id), true);
  assert.equal(snapshot.byId.has(planted.id), false);
  assert.ok(!JSON.stringify(snapshot.puzzles).includes('PRIVATE_GAME'));
});

test('persistence-off store serves the seed corpus byte-identically, in order', async () => {
  assert.equal(isInitialized(), false, 'this test expects a persistence-off runtime');
  resetPuzzleStoreForTests();
  const store = await getPuzzleStore();

  assert.equal(store.source, 'seed');
  const seed = loadAllSeedPuzzles();
  assert.ok(seed.length > 0);
  assert.equal(store.puzzles.length, seed.length);
  // Byte-level pin: the snapshot serializes exactly like the seed, which is
  // exactly how the pre-#183 in-memory arrays serialized.
  assert.equal(JSON.stringify(store.puzzles), JSON.stringify(seed));
});

test('persistence-off store resolves ids through the byId map', async () => {
  resetPuzzleStoreForTests();
  const store = await getPuzzleStore();
  const first = store.puzzles[0]!;
  assert.equal(store.byId.get(first.id), first);
  assert.equal(store.byId.get('not-a-real-puzzle'), undefined);
  assert.equal(store.byId.size, store.puzzles.length, 'ids are unique');
});

test('persistence-off store snapshot is cached across calls', async () => {
  resetPuzzleStoreForTests();
  const first = await getPuzzleStore();
  const second = await getPuzzleStore();
  assert.equal(first, second);
});

test('player provenance survives JSON storage and reload alongside derived training tags', async (t) => {
  resetPuzzleStoreForTests();
  init('postgres://unused@127.0.0.1:9/never');
  t.after(async () => {
    await close();
    resetPuzzleStoreForTests();
  });
  const seed = loadAllSeedPuzzles().find((puzzle) => puzzle.variant === 'xiangqi')!;
  assert.equal(seed.variant, 'xiangqi');
  const puzzle = {
    ...seed,
    tags: ['player:fixture-player', 'player:fixture-opponent', 'player:fixture-player'],
    themes: ['matein4'],
  };
  const stored = JSON.stringify(puzzle);
  const fetched = servePuzzleRows(t, () => [{ data: JSON.parse(stored) }]);
  for (let reload = 0; reload < 2; reload += 1) {
    const store = await getPuzzleStore();
    assert.deepEqual(store.byId.get(puzzle.id), JSON.parse(stored));
    assert.deepEqual(store.tagsById.get(puzzle.id), [
      ...(store.motifsById.get(puzzle.id) ?? []),
      ...xiangqiPuzzleTrainingTags(seed),
      'player:fixture-player',
      'player:fixture-opponent',
    ]);
    resetPuzzleStoreForTests();
  }
  assert.deepEqual(fetched, [puzzle.id, puzzle.id]);
});

test('player puzzle count matches exact tags in the discoverable snapshot only', async () => {
  resetPuzzleStoreForTests();
  const seed = await getPuzzleStore();
  const puzzle = seed.puzzles.find((puzzle) => puzzle.variant === 'xiangqi')!;
  const parked = seed.puzzles.find((puzzle) => puzzle.variant === 'jungle')!;
  const store = {
    ...seed,
    puzzles: [puzzle, parked],
    tagsById: new Map([
      [puzzle.id, ['player:fixture-player'] as const],
      [parked.id, ['player:fixture-parked'] as const],
    ]),
  };
  assert.equal(await playerPuzzleCount('fixture-player', store), 1);
  assert.equal(await playerPuzzleCount('fixture', store), 0);
  assert.equal(await playerPuzzleCount('fixture-parked', store), 0);
});
