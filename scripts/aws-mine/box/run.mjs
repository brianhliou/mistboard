#!/usr/bin/env node
// The box's miner loop, started by box/start.sh once the engine passed its
// bench gate. Claims shards from S3, runs the miner on each with a heartbeat,
// syncs the shard's outputs and new evidence parts every SYNC minutes, on a
// spot interruption notice and at the end, then marks the shard done. Exits
// when nothing is claimable; start.sh powers the box off after it.
//
// Env (set by start.sh): BUCKET REGION RUN_ID IID WORK DATA ENGINE_DIR SHARDS_DIR
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, relative } from 'node:path';
import { minerArgs, runBox, workerConcurrency } from '../lib/box.mjs';
import { runPrefix } from '../lib/config.mjs';
import { splitByShard } from '../lib/games.mjs';
import { shardName } from '../lib/lease.mjs';
import { aws, s3Store } from '../lib/s3.mjs';

const env = process.env;
const { BUCKET, REGION, RUN_ID, IID, WORK, DATA, ENGINE_DIR, SHARDS_DIR } = env;
const prefix = runPrefix(RUN_ID);
const s3 = (key) => `s3://${BUCKET}/${prefix}${key}`;
const opts = { region: REGION };
const store = s3Store({ bucket: BUCKET, region: REGION });
const log = (event) => console.log(JSON.stringify({ at: new Date().toISOString(), ...event }));

const manifest = JSON.parse(await store.get(`${prefix}input/manifest.json`));
const engine = JSON.parse(readFileSync(join(ENGINE_DIR, 'engine.json'), 'utf8'));
const concurrency = workerConcurrency({
  manifestConcurrency: manifest.concurrency,
  vcpus: availableParallelism(),
  slots: manifest.slots ?? 1,
});
const priorDir = join(DATA, 'prior');
// Split once: each shard's miner then loads its own ~1/shardCount slice.
const slices = splitByShard(
  readFileSync(join(DATA, 'games.jsonl'), 'utf8'),
  readFileSync(join(DATA, 'classification.jsonl'), 'utf8'),
  manifest.shardCount,
);
const syncers = new Map();

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** Real (not symlinked prior) evidence parts under a shard's root. */
function ownParts(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) walk(path);
      else if (/^part-.*\.jsonl$/.test(name)) out.push(relative(root, path));
    }
  };
  if (existsSync(root)) walk(root);
  return out.sort();
}

async function syncShard(name, root, out) {
  // Only this shard's own parts: the prior store is symlinked in and skipped.
  await aws(opts, [
    's3',
    'sync',
    root,
    s3(`shards/${name}/store/`),
    '--no-follow-symlinks',
    '--exclude',
    '*',
    '--include',
    '*part-*.jsonl',
    '--only-show-errors',
  ]);
  await aws(opts, ['s3', 'sync', out, s3(`shards/${name}/out/`), '--only-show-errors']);
}

async function mineShard(shard, lease) {
  const name = shardName(shard);
  const dir = join(SHARDS_DIR, name);
  const root = join(dir, 'root');
  const out = join(dir, 'out');
  const data = join(dir, 'data');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  mkdirSync(out, { recursive: true });
  mkdirSync(data, { recursive: true });
  const lines = (rows) => (rows.length ? `${rows.join('\n')}\n` : '');
  writeFileSync(join(data, 'games.jsonl'), lines(slices.games[shard]));
  writeFileSync(join(data, 'classification.jsonl'), lines(slices.classification[shard]));
  if (existsSync(priorDir)) await run('cp', ['-rs', `${priorDir}/.`, `${root}/`]);
  // A takeover resumes from the parts the previous holder synced.
  await aws(opts, ['s3', 'sync', s3(`shards/${name}/store/`), root, '--only-show-errors']);
  const sync = () => syncShard(name, root, out);
  syncers.set(shard, sync);
  const started = Date.now();
  const child = spawn(
    join(WORK, 'node_modules/.bin/tsx'),
    minerArgs({ manifest, data, engineDir: ENGINE_DIR, concurrency, shard, root, out }),
    {
      cwd: WORK,
      stdio: [
        'ignore',
        openSync(join(dir, 'miner.stdout'), 'w'),
        openSync(join(out, 'miner.log'), 'w'),
      ],
    },
  );
  const exited = new Promise((resolve) =>
    child.on('exit', (code, signal) => resolve({ code, signal })),
  );
  const ticker = setInterval(() => {
    if (lease.lost()) child.kill('SIGTERM');
  }, 5000);
  const syncTicker = setInterval(
    () => sync().catch((error) => log({ event: 'sync-failed', shard, error: String(error) })),
    (manifest.syncMinutes ?? 10) * 60 * 1000,
  );
  let result;
  try {
    result = await exited;
  } finally {
    clearInterval(ticker);
    clearInterval(syncTicker);
    syncers.delete(shard);
  }
  if (lease.lost()) return {};
  await sync();
  if (result.code !== 0) throw new Error(`miner exit ${result.code ?? result.signal} on ${name}`);
  const files = {};
  for (const f of readdirSync(out)) if (f !== 'miner.log') files[f] = sha256File(join(out, f));
  for (const part of ownParts(root)) files[`store/${part}`] = sha256File(join(root, part));
  const metrics = JSON.parse(readFileSync(join(out, 'metrics.json'), 'utf8'));
  const receipt = {
    type: 'shard-receipt',
    runId: RUN_ID,
    shard,
    files,
    usage: {
      attempts: [{ n: 1, seconds: Math.round((Date.now() - started) / 100) / 10, state: 'done' }],
    },
    box: { instanceId: IID, engine },
  };
  writeFileSync(join(out, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`);
  await sync();
  return {
    summary: {
      gamesScanned: metrics.gamesScanned,
      candidates: metrics.candidates,
      verified: metrics.verified,
      wallMs: metrics.wallMs,
    },
  };
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: 'inherit' });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exit ${code}`))));
  });
}

// Spot gives two minutes' notice: push every running shard's evidence now.
async function watchInterruption() {
  const base = 'http://169.254.169.254/latest';
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 15000));
    try {
      const token = await (
        await fetch(`${base}/api/token`, {
          method: 'PUT',
          headers: { 'X-aws-ec2-metadata-token-ttl-seconds': '300' },
        })
      ).text();
      const res = await fetch(`${base}/meta-data/spot/instance-action`, {
        headers: { 'X-aws-ec2-metadata-token': token },
      });
      if (res.status === 200) {
        log({ event: 'spot-interruption', notice: await res.text() });
        await Promise.allSettled([...syncers.values()].map((sync) => sync()));
        await store.put(
          `${prefix}boxes/${IID}.json`,
          JSON.stringify({ owner: IID, phase: 'interrupted', lastSeen: new Date().toISOString() }),
        );
        return;
      }
    } catch {
      // metadata unreachable: keep polling
    }
  }
}

watchInterruption();
log({ event: 'start', runId: RUN_ID, shardCount: manifest.shardCount, concurrency, engine });
const result = await runBox({
  store,
  prefix,
  shardCount: manifest.shardCount,
  owner: IID,
  slots: manifest.slots ?? 1,
  staleMs: (manifest.staleMinutes ?? 15) * 60 * 1000,
  heartbeatMs: (manifest.heartbeatMinutes ?? 2) * 60 * 1000,
  info: {
    instanceType: env.INSTANCE_TYPE,
    az: env.AZ,
    concurrency,
    engine,
    bundleSha256: env.BUNDLE_SHA256,
  },
  mineShard,
  log,
  shutdown: async () => {}, // start.sh uploads the log and powers off
});
log({ event: 'exit', ...result });
process.exit(0);
