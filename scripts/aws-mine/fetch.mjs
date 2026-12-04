#!/usr/bin/env node
// Bring a finished run home in the Modal launcher's layout, so every reader of
// mining-runs/ works unchanged:
//   ~/projects/xiangqi-corpus/mining-runs/<profileId>/<run-id>/
//     manifest.json  shards/shard-NNNN/{judgments.jsonl,review.json,
//     setup-games.json,metrics.json,receipt.json,store/...}
//     judgments.jsonl review.json setup-games.json metrics.json store/  (merged)
// Each shard's files are checked against its receipt, the merge is the Modal
// launcher's own merge_shards, and an estimated spend row goes to
// ~/.local/share/mistboard/aws-spend.jsonl (latest row per run counts).
//
//   node scripts/aws-mine/fetch.mjs --run-id <id> [--partial] [--dest <dir>]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadConfig,
  MINING_RUNS,
  PROFILE_AWS,
  parseArgs,
  requireConfig,
  runPrefix,
  SPEND_LEDGER,
} from './lib/config.mjs';
import { shardName } from './lib/lease.mjs';
import { aws, s3Store } from './lib/s3.mjs';
import { runStatus } from './status.mjs';

const MODAL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../modal');

/** Files whose sha256 differs from the shard's receipt (empty = intact). */
export function checkReceipt(dir) {
  const receipt = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'));
  const bad = [];
  for (const [name, want] of Object.entries(receipt.files)) {
    const path = join(dir, name);
    const got = existsSync(path)
      ? createHash('sha256').update(readFileSync(path)).digest('hex')
      : null;
    if (got !== want) bad.push(name);
  }
  return bad;
}

/**
 * Spot spend estimate: each launched box billed at its launch-time spot price
 * from launch to its last status (finishedAt, else lastSeen), or to the hard
 * stop when it never reported. Cost Explorer holds the real bill.
 */
export function estimateSpend({ launches, boxes, now = Date.now() }) {
  const byId = new Map(boxes.map((b) => [b.owner, b]));
  let usd = 0;
  let hours = 0;
  for (const launch of launches) {
    for (const id of launch.instanceIds ?? []) {
      const box = byId.get(id);
      const end = box?.finishedAt ?? box?.lastSeen;
      const start = Date.parse(launch.at);
      const ms = end
        ? Date.parse(end) - start
        : Math.min(now - start, launch.maxMinutes * 60 * 1000);
      const h = Math.max(0, ms) / 3_600_000;
      hours += h;
      usd += h * launch.spotPrice;
    }
  }
  return { usd, hours };
}

async function main(argv) {
  const a = parseArgs(argv, ['partial']);
  const runId = a['run-id'];
  if (!runId) throw new Error('--run-id <id>');
  const { bucket, region } = requireConfig(loadConfig());
  const opts = { profile: PROFILE_AWS, region };
  const store = s3Store({ bucket, profile: PROFILE_AWS, region });
  const prefix = runPrefix(runId);
  const status = await runStatus(store, { prefix });
  if (!status.complete && !a.partial)
    throw new Error(`${status.done}/${status.shardCount} shards done; wait, or pass --partial`);
  const manifest = JSON.parse(await store.get(`${prefix}input/manifest.json`));

  const stage = join(MINING_RUNS, `.aws-fetch-${runId}`);
  mkdirSync(stage, { recursive: true });
  await aws(opts, ['s3', 'sync', `s3://${bucket}/${prefix}shards/`, stage, '--only-show-errors']);
  const doneShards = [];
  for (const object of await store.list(`${prefix}done/`)) {
    const match = /shard-(\d+)\.json$/.exec(object.key);
    if (match) doneShards.push(Number(match[1]));
  }
  doneShards.sort((x, y) => x - y);
  if (!doneShards.length) throw new Error('No finished shards yet');

  const first = JSON.parse(
    readFileSync(join(stage, shardName(doneShards[0]), 'out/metrics.json'), 'utf8'),
  );
  const dest = a.dest ? resolve(a.dest) : join(MINING_RUNS, first.profileId, runId);
  if (existsSync(join(dest, 'manifest.json')))
    throw new Error(`${dest} already holds a run; pass --dest to fetch elsewhere`);
  const shardDirs = [];
  for (const shard of doneShards) {
    const from = join(stage, shardName(shard));
    const to = join(dest, 'shards', shardName(shard));
    mkdirSync(dirname(to), { recursive: true });
    rmSync(to, { recursive: true, force: true });
    renameSync(join(from, 'out'), to);
    if (existsSync(join(from, 'store'))) renameSync(join(from, 'store'), join(to, 'store'));
    rmSync(join(to, 'miner.log'), { force: true });
    const bad = checkReceipt(to);
    if (bad.length) throw new Error(`${to}: receipt mismatch on ${bad.join(', ')}`);
    shardDirs.push(to);
  }
  rmSync(stage, { recursive: true, force: true });

  const merged = execFileSync(
    'python3',
    [
      '-c',
      [
        'import json, sys',
        `sys.path.insert(0, ${JSON.stringify(MODAL_DIR)})`,
        'from pathlib import Path',
        'from xiangqi_corpus_mine import merge_shards',
        'dirs = [Path(p) for p in json.loads(sys.argv[1])]',
        'print(json.dumps(merge_shards(dirs, Path(sys.argv[2]))))',
      ].join('\n'),
      JSON.stringify(shardDirs),
      dest,
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  const metrics = JSON.parse(merged.trim().split('\n').pop());

  const launches = [];
  for (const object of await store.list(`${prefix}launches/`))
    launches.push(JSON.parse(await store.get(object.key)));
  const boxes = [];
  for (const object of await store.list(`${prefix}boxes/`))
    boxes.push(JSON.parse(await store.get(object.key)));
  const spend = estimateSpend({ launches, boxes });
  const { shards, ...identity } = manifest;
  writeFileSync(
    join(dest, 'manifest.json'),
    `${JSON.stringify(
      {
        runId,
        identity: { ...identity, kind: 'xiangqi-corpus-mine-aws' },
        shards,
        fetchedShards: doneShards,
        partial: doneShards.length < manifest.shardCount,
        spend: { estimate: true, boxHours: spend.hours, launches },
        spentUsd: Math.round(spend.usd * 100) / 100,
        createdAt: manifest.createdAt,
        fetchedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );
  mkdirSync(dirname(SPEND_LEDGER), { recursive: true });
  appendFileSync(
    SPEND_LEDGER,
    `${JSON.stringify({
      period: new Date().toISOString().slice(0, 7),
      run: runId,
      item: 'spot-estimate',
      usd: Math.round(spend.usd * 1e6) / 1e6,
      note: `${spend.hours.toFixed(2)} box-hours at launch spot price; Cost Explorer has the bill`,
      at: new Date().toISOString(),
    })}\n`,
  );
  console.log(
    `${dest}: ${doneShards.length} shards, verified ${metrics.verified}, ~$${spend.usd.toFixed(2)}`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
