// node --test scripts/aws-mine/aws-mine.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkReceipt, estimateSpend } from './fetch.mjs';
import { parseLaunchOptions, readDryRun, resumeUpdate, runInstancesArgs } from './launch.mjs';
import { minerArgs, runBox, workerConcurrency } from './lib/box.mjs';
import { ENGINE_ID } from './lib/config.mjs';
import {
  eligibleGames,
  parseRungs,
  planShards,
  shardOf,
  splitByShard,
  stratifiedSample,
} from './lib/games.mjs';
import {
  claimKey,
  claimNext,
  doneKey,
  heartbeat,
  isStale,
  markDone,
  workLoop,
} from './lib/lease.mjs';
import { memoryStore } from './lib/memory-store.mjs';
import { renderUserData } from './lib/user-data.mjs';
import { runStatus } from './status.mjs';

const P = 'runs/t/';
const MIN = 60 * 1000;
const STALE = 15 * MIN;

function fakeClock(start = Date.parse('2026-12-04T00:00:00Z')) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => {
    t += ms;
  };
  return now;
}

test('two claimers never both win one shard', async () => {
  for (let round = 0; round < 25; round += 1) {
    const store = memoryStore({ jitter: true });
    const claims = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        claimNext(store, { prefix: P, shardCount: 4, owner: `box-${i}`, now: Date.now }),
      ),
    );
    const won = claims.filter(Boolean).map((c) => c.shard);
    assert.equal(new Set(won).size, won.length, `shard won twice: ${won}`);
    assert.equal(won.length, 4);
  }
});

test('two claimers racing for one stale shard: one takes it over', async () => {
  for (let round = 0; round < 25; round += 1) {
    const now = fakeClock();
    const store = memoryStore({ clock: now, jitter: true });
    await claimNext(store, { prefix: P, shardCount: 1, owner: 'dead', now });
    now.advance(STALE + MIN);
    const claims = await Promise.all(
      ['a', 'b', 'c'].map((owner) =>
        claimNext(store, { prefix: P, shardCount: 1, owner, now, staleMs: STALE }),
      ),
    );
    assert.equal(claims.filter(Boolean).length, 1);
  }
});

// The takeover check, as a function of the stale test, so the planted
// failure below can show the check is what makes it pass.
async function assertStaleTakenOver(checkStale) {
  const now = fakeClock();
  const store = memoryStore({ clock: now });
  const first = await claimNext(store, { prefix: P, shardCount: 1, owner: 'dead', now });
  now.advance(STALE + MIN);
  const second = await claimNext(store, {
    prefix: P,
    shardCount: 1,
    owner: 'alive',
    now,
    staleMs: STALE,
    checkStale,
  });
  assert.ok(second, 'stale claim was not taken over');
  assert.equal(second.shard, 0);
  assert.equal(second.takeover, true);
  // The dead holder's next heartbeat finds its claim gone.
  assert.equal(
    await heartbeat(store, { prefix: P, shard: 0, etag: first.etag, owner: 'dead', now }),
    null,
  );
}

test('a stale claim is taken over', async () => {
  await assertStaleTakenOver(isStale);
});

test('planted failure: with the stale check disabled the takeover test fails', async () => {
  await assert.rejects(
    assertStaleTakenOver(() => false),
    /stale claim was not taken over/,
  );
});

test('a fresh claim is not taken over', async () => {
  const now = fakeClock();
  const store = memoryStore({ clock: now });
  await claimNext(store, { prefix: P, shardCount: 1, owner: 'a', now });
  now.advance(STALE - MIN);
  assert.equal(
    await claimNext(store, { prefix: P, shardCount: 1, owner: 'b', now, staleMs: STALE }),
    null,
  );
});

test('a done shard is never reclaimed, even with a stale claim', async () => {
  const now = fakeClock();
  const store = memoryStore({ clock: now });
  await claimNext(store, { prefix: P, shardCount: 1, owner: 'a', now });
  await markDone(store, { prefix: P, shard: 0, body: { owner: 'a' } });
  now.advance(24 * 60 * MIN);
  assert.equal(
    await claimNext(store, { prefix: P, shardCount: 1, owner: 'b', now, staleMs: STALE }),
    null,
  );
  // Done but never claimed (claim object deleted) is not pending either.
  store.objects.delete(claimKey(P, 0));
  assert.equal(
    await claimNext(store, { prefix: P, shardCount: 1, owner: 'b', now, staleMs: STALE }),
    null,
  );
});

test('a heartbeat keeps a long shard fresh; a lost claim is reported to the miner', async () => {
  const now = fakeClock();
  const store = memoryStore({ clock: now });
  let sawLost = false;
  const slot = workLoop(store, {
    prefix: P,
    shardCount: 1,
    owner: 'a',
    now,
    staleMs: STALE,
    heartbeatMs: 5,
    mine: async (_shard, lease) => {
      // An hour of mining, with the heartbeat running against the fake clock.
      for (let i = 0; i < 6; i += 1) {
        now.advance(10 * MIN);
        await new Promise((r) => setTimeout(r, 15));
        const rival = await claimNext(store, {
          prefix: P,
          shardCount: 1,
          owner: 'b',
          now,
          staleMs: STALE,
        });
        assert.equal(rival, null, 'a heartbeating claim was taken over');
      }
      // Now someone steals it (as a takeover after a long stall would).
      const claim = store.objects.get(claimKey(P, 0));
      await store.putIfMatch(claimKey(P, 0), '{"owner":"thief"}', claim.etag);
      for (let i = 0; i < 20 && !lease.lost(); i += 1) await new Promise((r) => setTimeout(r, 5));
      sawLost = lease.lost();
      return { summary: {} };
    },
  });
  const result = await slot;
  assert.equal(sawLost, true);
  assert.deepEqual(result.lost, [0]);
  assert.equal(
    store.objects.has(doneKey(P, 0)),
    false,
    'a lost shard must not be marked done by the loser',
  );
});

test('boxes mine every shard once, then exit and shut down once each', async () => {
  const store = memoryStore({ jitter: true });
  const mined = [];
  const shutdowns = { a: 0, b: 0 };
  const box = (owner) =>
    runBox({
      store,
      prefix: P,
      shardCount: 9,
      owner,
      slots: 2,
      heartbeatMs: 1000,
      statusMs: 1000,
      mineShard: async (shard) => {
        mined.push(shard);
        await new Promise((r) => setTimeout(r, 2));
        return { summary: { gamesScanned: 10, candidates: 2, verified: 1 } };
      },
      shutdown: async () => {
        shutdowns[owner] += 1;
      },
    });
  const [a, b] = await Promise.all([box('a'), box('b')]);
  assert.deepEqual(
    [...mined].sort((x, y) => x - y),
    [0, 1, 2, 3, 4, 5, 6, 7, 8],
  );
  assert.equal(a.done.length + b.done.length, 9);
  assert.deepEqual(shutdowns, { a: 1, b: 1 });
  assert.equal(JSON.parse(await store.get(`${P}boxes/a.json`)).phase, 'finished');
  // status.mjs reads the same objects.
  await store.put(
    `${P}input/manifest.json`,
    JSON.stringify({ runId: 't', shardCount: 9, games: 90 }),
  );
  const status = await runStatus(store, { prefix: P });
  assert.equal(status.complete, true);
  assert.equal(status.totals.verified, 9);
});

test('a failing shard stops that slot and leaves the claim to go stale', async () => {
  const now = fakeClock();
  const store = memoryStore({ clock: now });
  const result = await runBox({
    store,
    prefix: P,
    shardCount: 3,
    owner: 'a',
    slots: 1,
    now,
    mineShard: async (shard) => {
      if (shard === 1) throw new Error('miner exit 1');
      return { summary: {} };
    },
    shutdown: async () => {},
  });
  assert.deepEqual(result.failed, [1]);
  assert.equal(result.phase, 'finished-with-failures');
  now.advance(STALE + MIN);
  const first = await claimNext(store, {
    prefix: P,
    shardCount: 3,
    owner: 'b',
    now,
    staleMs: STALE,
  });
  assert.deepEqual([first.shard, first.takeover], [2, false], 'never-claimed shards go first');
  const retry = await claimNext(store, {
    prefix: P,
    shardCount: 3,
    owner: 'b',
    now,
    staleMs: STALE,
  });
  assert.deepEqual([retry.shard, retry.takeover], [1, true]);
});

const UD = {
  bucket: 'b-1',
  region: 'us-east-1',
  runId: 'aws-x',
  bundleSha256: 'a'.repeat(64),
  maxMinutes: 180,
  instanceType: 'c7a.16xlarge',
};

test('user-data schedules the hard stop first and powers off on every exit', () => {
  const script = renderUserData(UD);
  const lines = script.split('\n').filter((l) => l && !l.startsWith('#') && !l.startsWith('set '));
  assert.equal(lines[0], 'shutdown -h +180');
  assert.match(script, /trap finish EXIT/);
  assert.match(script, /finish\(\) \{[\s\S]*shutdown -h now[\s\S]*\}/);
  assert.match(script, /sha256sum -c/);
  assert.ok(Buffer.byteLength(script) < 16 * 1024);
  assert.throws(() => renderUserData({ ...UD, bucket: 'x; rm -rf /' }), /unsafe/);
  assert.throws(() => renderUserData({ ...UD, maxMinutes: 0 }), /maxMinutes/);
});

test('run-instances asks for terminate on shutdown, spot with a price cap, and the run tag', () => {
  const args = runInstancesArgs({
    ami: 'ami-1',
    instanceType: 'c7a.16xlarge',
    count: 1,
    subnetId: 'subnet-1',
    securityGroupId: 'sg-1',
    maxPrice: 1.1,
    userDataFile: '/tmp/ud',
    runId: 'aws-x',
    dryRun: true,
  });
  assert.equal(args[args.indexOf('--instance-initiated-shutdown-behavior') + 1], 'terminate');
  const market = JSON.parse(args[args.indexOf('--instance-market-options') + 1]);
  assert.equal(market.MarketType, 'spot');
  assert.equal(market.SpotOptions.MaxPrice, '1.1');
  assert.ok(args.includes('--dry-run'));
  assert.ok(args.some((a) => a.includes('Key=mistboard-run,Value=aws-x')));
  assert.throws(() => runInstancesArgs({ maxPrice: undefined }), /price cap/);
});

test('launch refuses to start without a price cap', () => {
  const base = ['--source', '/s', '--games', '/g', '--classification', '/c'];
  assert.throws(() => parseLaunchOptions(base), /price cap/);
  assert.throws(() => parseLaunchOptions([...base, '--max-price', '0']), /price cap/);
  assert.throws(() => parseLaunchOptions([...base, '--max-price', 'cheap']), /price cap/);
  assert.equal(parseLaunchOptions([...base, '--max-price', '1.2']).maxPrice, 1.2);
});

test('dry-run output is classified', () => {
  assert.equal(readDryRun('An error occurred (DryRunOperation) when calling ...').ok, true);
  const no = readDryRun(
    'An error occurred (UnauthorizedOperation) when calling the RunInstances operation: You are not authorized. Encoded authorization failure message: abc123',
  );
  assert.equal(no.code, 'UnauthorizedOperation');
  assert.doesNotMatch(no.line, /abc123/);
});

test('the miner runs under the shared engine id with the box vCPUs', () => {
  const args = minerArgs({
    manifest: { miner: 'm.ts', rungs: '4-10', profile: 'v3', shardCount: 8, engineId: ENGINE_ID },
    data: '/d',
    engineDir: '/e',
    concurrency: 64,
    shard: 3,
    root: '/r',
    out: '/o',
  });
  assert.equal(args[args.indexOf('--engine-id-as') + 1], 'pikafish-e5c4810e9889-c07e94a5c7cb');
  assert.equal(args[args.indexOf('--shard') + 1], '3/8');
  assert.equal(args[args.indexOf('--concurrency') + 1], '64');
});

test('the shard plan matches the miner hash split and the sample is equal per rung', () => {
  const games = Array.from({ length: 700 }, (_, i) => ({
    id: i,
    gameId: `dpxq-${i}`,
    rung: 4 + (i % 7),
  }));
  const plan = planShards(games, 5);
  for (const { shard, games: ids } of plan)
    for (const id of ids) assert.equal(shardOf(id, 5), shard);
  const sample = stratifiedSample(games, { total: 72, seed: 1 });
  const perRung = {};
  for (const g of sample.games) perRung[g.rung] = (perRung[g.rung] ?? 0) + 1;
  assert.deepEqual(perRung, { 4: 11, 5: 11, 6: 10, 7: 10, 8: 10, 9: 10, 10: 10 });
  assert.deepEqual(sample.counts, perRung);
  assert.deepEqual(stratifiedSample(games, { total: 72, seed: 1 }), sample);
});

test('a tampered shard file fails its receipt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aws-mine-receipt-'));
  writeFileSync(join(dir, 'metrics.json'), '{"verified":1}');
  writeFileSync(
    join(dir, 'receipt.json'),
    JSON.stringify({
      files: { 'metrics.json': '2e8d3b0b0c2c0a6ce8d0f43d7f8ea7a1b6c1f2bf1ea4b1aa1d2b2a7d40a3e0e0' },
    }),
  );
  assert.deepEqual(checkReceipt(dir), ['metrics.json']);
});

test('spend estimate bills each box from launch to its last status', () => {
  const at = '2026-12-04T00:00:00.000Z';
  const est = estimateSpend({
    launches: [{ instanceIds: ['i-1', 'i-2'], at, spotPrice: 1, maxMinutes: 180 }],
    boxes: [{ owner: 'i-1', finishedAt: '2026-12-04T01:30:00.000Z' }],
    now: Date.parse('2026-12-04T10:00:00Z'),
  });
  assert.equal(est.hours, 1.5 + 3);
  assert.equal(est.usd, 4.5);
});

test('slots split the box vCPUs, so a box never runs more engine workers than cores', () => {
  // bench-v5-1000-1204: two slots on 32 vCPUs each took 32 workers, and
  // movetime-capped searches turned into search-time-cap rejects.
  assert.equal(workerConcurrency({ vcpus: 32, slots: 2 }), 16);
  assert.equal(workerConcurrency({ vcpus: 64, slots: 2 }), 32);
  assert.equal(workerConcurrency({ vcpus: 64, slots: 1 }), 64);
  assert.equal(workerConcurrency({ vcpus: 3, slots: 8 }), 1);
  assert.equal(workerConcurrency({ manifestConcurrency: 10, vcpus: 64, slots: 2 }), 10);
});

test('a shard slice selects exactly the games the full files give that shard', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aws-mine-split-'));
  const moves = '7747'.repeat(30);
  const games = [];
  const rows = [];
  for (let id = 1; id <= 60; id += 1) {
    games.push(JSON.stringify({ id, moves }));
    rows.push(
      JSON.stringify({
        source: 'dpxq',
        id,
        rung: 4 + (id % 8),
        uses: { localMining: true, puzzlePosition: true },
      }),
    );
  }
  // A later row for id 7 clears it off: last row wins, in the slice too.
  rows.push(JSON.stringify({ source: 'dpxq', id: 7, rung: 5, uses: { localMining: false } }));
  // A duplicate games line for id 9 (first wins), a malformed line, a non-dpxq row.
  games.push(JSON.stringify({ id: 9, moves: '7747' }));
  games.push('{not json');
  rows.push(
    JSON.stringify({
      source: 'other',
      id: 11,
      rung: 4,
      uses: { localMining: true, puzzlePosition: true },
    }),
  );
  const gamesText = `${games.join('\n')}\n`;
  const rowsText = `${rows.join('\n')}\n`;
  const full = { gamesFile: join(dir, 'g.jsonl'), classificationFile: join(dir, 'c.jsonl') };
  writeFileSync(full.gamesFile, gamesText);
  writeFileSync(full.classificationFile, rowsText);
  const rungs = parseRungs('4-10');
  const shardCount = 5;
  const all = eligibleGames({ ...full, rungs });
  assert.ok(!all.some((g) => g.id === 7), 'id 7 is cleared off by its last row');
  const slices = splitByShard(gamesText, rowsText, shardCount);
  let seen = 0;
  for (let shard = 0; shard < shardCount; shard += 1) {
    const g = join(dir, `g${shard}.jsonl`);
    const c = join(dir, `c${shard}.jsonl`);
    writeFileSync(g, slices.games[shard].join('\n'));
    writeFileSync(c, slices.classification[shard].join('\n'));
    const fromSlice = eligibleGames({ gamesFile: g, classificationFile: c, rungs }).map(
      (x) => x.line,
    );
    const fromFull = all.filter((x) => shardOf(x.gameId, shardCount) === shard).map((x) => x.line);
    assert.deepEqual(fromSlice, fromFull, `shard ${shard}`);
    seen += fromSlice.length;
  }
  assert.equal(seen, all.length);
  // Planted failure: routing a row to the wrong shard loses its game.
  const moved = slices.classification[0].shift();
  slices.classification[1].push(moved);
  writeFileSync(join(dir, 'c0.jsonl'), slices.classification[0].join('\n'));
  writeFileSync(join(dir, 'g0.jsonl'), slices.games[0].join('\n'));
  const broken = eligibleGames({
    gamesFile: join(dir, 'g0.jsonl'),
    classificationFile: join(dir, 'c0.jsonl'),
    rungs,
  });
  assert.notEqual(broken.length, all.filter((x) => shardOf(x.gameId, shardCount) === 0).length);
});

test('a resume may change slots and box scripts, never the miner', () => {
  const run = { slots: 2, sourceTree: 'tree-a', bundleSha256: 'a'.repeat(64), contentHash: 'c1' };
  const kept = resumeUpdate(run, { slots: null, built: null });
  assert.equal(kept.changed, false);
  assert.equal(kept.manifest.slots, 2);
  const more = resumeUpdate(run, { slots: 8, built: null });
  assert.equal(more.changed, true);
  assert.equal(more.manifest.slots, 8);
  const rebundled = resumeUpdate(run, {
    slots: null,
    built: {
      sourceTree: 'tree-a',
      bundleSha256: 'b'.repeat(64),
      contentHash: 'c2',
      sourceGitHead: 'h',
    },
  });
  assert.equal(rebundled.rebundled, true);
  assert.equal(rebundled.manifest.bundleSha256, 'b'.repeat(64));
  assert.deepEqual(rebundled.manifest.bundleHistory, [
    { bundleSha256: 'a'.repeat(64), contentHash: 'c1' },
  ]);
  assert.throws(
    () =>
      resumeUpdate(run, {
        slots: null,
        built: { sourceTree: 'tree-b', bundleSha256: 'b'.repeat(64) },
      }),
    /keeps the miner/,
  );
  assert.equal(parseLaunchOptions(['--resume', 'run-x', '--max-price', '1']).slots, null);
  assert.throws(
    () => parseLaunchOptions(['--resume', 'run-x', '--max-price', '1', '--slots', '9']),
    /1-8/,
  );
});

test('a terminated box reads as silent, and its stale shards need no resume while another box mines', async () => {
  const now = fakeClock();
  const store = memoryStore({ clock: now });
  await store.put(
    `${P}input/manifest.json`,
    JSON.stringify({ runId: 't', shardCount: 3, games: 30 }),
  );
  const box = (owner, active) =>
    store.put(
      `${P}boxes/${owner}.json`,
      JSON.stringify({
        owner,
        phase: 'mining',
        lastSeen: new Date(now()).toISOString(),
        active,
        done: [],
      }),
    );
  // The old box held shard 0, then was terminated mid-shard.
  await store.put(`${P}claims/shard-0000.json`, JSON.stringify({ owner: 'old' }));
  await box('old', [0]);
  now.advance(20 * 60 * 1000);
  await store.put(`${P}claims/shard-0001.json`, JSON.stringify({ owner: 'new' }));
  await box('new', [1]);
  const status = await runStatus(store, { prefix: P, now: now() });
  assert.deepEqual(status.stale, [0]);
  assert.equal(status.boxes.find((b) => b.owner === 'old').phase, 'silent');
  assert.equal(status.needsResume, false);
  // Planted failure: once the new box falls silent too, the run needs a resume.
  now.advance(20 * 60 * 1000);
  const later = await runStatus(store, { prefix: P, now: now() });
  assert.equal(later.boxes.find((b) => b.owner === 'new').phase, 'silent');
  assert.equal(later.needsResume, true);
});
