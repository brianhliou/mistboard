// What one box does once its engine passed the bench gate: run `slots` claim
// loops side by side until nothing is claimable, keep its status object
// current, then shut down. Everything that touches the machine (the miner,
// `aws s3 sync`, shutdown) is passed in, so the tests drive it whole.
import { join } from 'node:path';
import { NET_NAME } from './config.mjs';
import { workLoop } from './lease.mjs';

/**
 * The miner's command line for one shard: the Modal launcher's, with
 * concurrency = the box's vCPUs and the Linux build aliased to the Mac
 * engine id so the evidence store is shared.
 */
/**
 * Engine workers per shard. Slots share the box, so each gets its share of the
 * vCPUs: verification searches carry a movetime cap as well as a node budget,
 * and an oversubscribed box hits the clock first, turning puzzles into
 * search-time-cap rejects (bench-v5-1000-1204: 64 workers on 32 vCPUs, 11 of
 * 287 candidates, against 4 of 1,373 on Modal).
 * @param {{ manifestConcurrency?: number, vcpus: number, slots?: number }} o
 */
export function workerConcurrency({ manifestConcurrency, vcpus, slots = 1 }) {
  if (manifestConcurrency) return manifestConcurrency;
  return Math.max(1, Math.floor(vcpus / Math.max(1, slots)));
}

export function minerArgs({ manifest, data, engineDir, concurrency, shard, root, out }) {
  return [
    manifest.miner,
    '--games',
    join(data, 'games.jsonl'),
    '--classification',
    join(data, 'classification.jsonl'),
    '--rungs',
    manifest.rungs,
    '--profile',
    manifest.profile,
    '--shard',
    `${shard}/${manifest.shardCount}`,
    '--concurrency',
    String(concurrency),
    '--binary',
    join(engineDir, 'pikafish'),
    '--net',
    join(engineDir, NET_NAME),
    '--engine-id-as',
    manifest.engineId,
    '--root',
    root,
    '--out',
    out,
  ];
}

export function boxStatusKey(prefix, owner) {
  return `${prefix}boxes/${owner}.json`;
}

/**
 * @param {object} deps
 * @param {object} deps.store            lease store (lib/s3.mjs or lib/memory-store.mjs)
 * @param {string} deps.prefix           runs/<run-id>/
 * @param {number} deps.shardCount
 * @param {string} deps.owner            instance id
 * @param {number} deps.slots            claim loops run side by side
 * @param {(shard: number, lease: object) => Promise<object>} deps.mineShard
 * @param {() => Promise<void>} deps.shutdown
 * @param {object} [deps.info]           written into the status object (type, az, engine)
 */
export async function runBox({
  store,
  prefix,
  shardCount,
  owner,
  slots = 1,
  mineShard,
  shutdown,
  info = {},
  now = Date.now,
  staleMs,
  heartbeatMs,
  statusMs = 5 * 60 * 1000,
  checkStale,
  log = () => {},
}) {
  const startedAt = new Date(now()).toISOString();
  const state = { done: [], lost: [], failed: [], active: new Set() };
  const writeStatus = (phase, extra = {}) =>
    store.put(
      boxStatusKey(prefix, owner),
      JSON.stringify({
        owner,
        phase,
        startedAt,
        lastSeen: new Date(now()).toISOString(),
        slots,
        active: [...state.active],
        done: state.done,
        lost: state.lost,
        failed: state.failed,
        ...info,
        ...extra,
      }),
    );
  await writeStatus('mining');
  const ticker = setInterval(() => {
    writeStatus('mining').catch((error) => log({ event: 'status-failed', error: String(error) }));
  }, statusMs);
  try {
    const loops = Array.from({ length: slots }, (_, slot) =>
      workLoop(store, {
        prefix,
        shardCount,
        owner: `${owner}/${slot}`,
        now,
        staleMs,
        heartbeatMs,
        checkStale,
        log: (event) => log({ slot, ...event }),
        mine: async (shard, lease) => {
          state.active.add(shard);
          try {
            return await mineShard(shard, lease);
          } finally {
            state.active.delete(shard);
          }
        },
      }).then((result) => {
        state.done.push(...result.done);
        state.lost.push(...result.lost);
        state.failed.push(...result.failed);
        return result;
      }),
    );
    await Promise.all(loops);
  } finally {
    clearInterval(ticker);
  }
  const phase = state.failed.length ? 'finished-with-failures' : 'finished';
  await writeStatus(phase, { finishedAt: new Date(now()).toISOString() });
  log({ event: phase, done: state.done.length, failed: state.failed.length });
  await shutdown();
  return { ...state, active: undefined, phase };
}
