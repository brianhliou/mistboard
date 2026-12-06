#!/usr/bin/env node
// A run's state from S3 alone (no EC2 calls, so it works after the boxes are
// gone): shards done / live / stale / pending, each box's last status, and
// the totals the done markers carry.
//
//   node scripts/aws-mine/status.mjs --run-id <id> [--json]
//   node scripts/aws-mine/status.mjs --list
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, PROFILE_AWS, parseArgs, requireConfig, runPrefix } from './lib/config.mjs';
import { readState } from './lib/lease.mjs';
import { aws, s3Store } from './lib/s3.mjs';

export async function runStatus(store, { prefix, now = Date.now() }) {
  const manifest = JSON.parse((await store.get(`${prefix}input/manifest.json`)) ?? 'null');
  if (!manifest) throw new Error(`No manifest at ${prefix}input/manifest.json`);
  const staleMs = (manifest.staleMinutes ?? 15) * 60 * 1000;
  const state = await readState(store, { prefix, shardCount: manifest.shardCount, now, staleMs });
  const totals = { gamesScanned: 0, candidates: 0, verified: 0 };
  for (const object of await store.list(`${prefix}done/`)) {
    const body = JSON.parse((await store.get(object.key)) ?? '{}');
    for (const key of Object.keys(totals)) totals[key] += Number(body[key] ?? 0);
  }
  const boxes = [];
  for (const object of await store.list(`${prefix}boxes/`))
    boxes.push(JSON.parse((await store.get(object.key)) ?? '{}'));
  const launches = [];
  for (const object of await store.list(`${prefix}launches/`))
    launches.push(JSON.parse((await store.get(object.key)) ?? '{}'));
  const status = {
    runId: manifest.runId,
    shardCount: manifest.shardCount,
    games: manifest.games,
    done: state.done.length,
    live: state.live,
    stale: state.stale,
    pending: state.pending.length,
    totals,
    boxes: boxes.map((b) => ({
      owner: b.owner,
      // A box that stopped reporting (terminated, reclaimed) never writes its
      // own end; past the stale window it is silent, not mining.
      phase: b.phase === 'mining' && now - Date.parse(b.lastSeen) > staleMs ? 'silent' : b.phase,
      lastSeen: b.lastSeen,
      active: b.active,
      done: b.done?.length ?? 0,
      failed: b.failed ?? [],
    })),
    launched: launches.reduce((n, l) => n + (l.count ?? 0), 0),
    complete: state.done.length === manifest.shardCount,
  };
  status.needsResume =
    !status.complete &&
    (status.stale.length > 0 || status.pending > 0) &&
    !status.boxes.some((b) => b.phase === 'mining');
  return status;
}

function print(s) {
  console.log(`run ${s.runId}: ${s.done}/${s.shardCount} shards done (${s.games} games)`);
  console.log(
    `  live ${s.live.length} [${s.live.join(' ')}]  stale ${s.stale.length} [${s.stale.join(' ')}]  pending ${s.pending}`,
  );
  console.log(
    `  scanned ${s.totals.gamesScanned}, candidates ${s.totals.candidates}, verified ${s.totals.verified}`,
  );
  console.log(`  boxes launched ${s.launched}, reported ${s.boxes.length}`);
  for (const b of s.boxes)
    console.log(
      `    ${b.owner} ${b.phase} last seen ${b.lastSeen} active [${(b.active ?? []).join(' ')}] done ${b.done}${b.failed.length ? ` failed [${b.failed.join(' ')}]` : ''}`,
    );
  if (s.complete) console.log('  complete: fetch with scripts/aws-mine/fetch.mjs');
  else if (s.needsResume)
    console.log('  unfinished shards and no box mining: launch.mjs --resume to finish them');
  else if (s.stale.length)
    console.log('  stale shards are taken over by a mining box once no pending shard is left');
}

async function main(argv) {
  const a = parseArgs(argv, ['json', 'list']);
  const { bucket, region } = requireConfig(loadConfig());
  if (a.list) {
    const out = JSON.parse(
      await aws({ profile: PROFILE_AWS, region }, [
        's3api',
        'list-objects-v2',
        '--bucket',
        bucket,
        '--prefix',
        'runs/',
        '--delimiter',
        '/',
        '--output',
        'json',
      ]),
    );
    for (const p of out.CommonPrefixes ?? []) console.log(p.Prefix.slice(5, -1));
    return;
  }
  if (!a['run-id']) throw new Error('--run-id <id> (or --list)');
  const store = s3Store({ bucket, profile: PROFILE_AWS, region });
  const status = await runStatus(store, { prefix: runPrefix(a['run-id']) });
  if (a.json) console.log(JSON.stringify(status, null, 2));
  else print(status);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
