// Shard claims for the AWS corpus miner, over any store with S3's conditional
// writes. Pure logic: the box runs it against S3 through lib/s3.mjs, the tests
// against the in-memory store in lib/memory-store.mjs.
//
// Layout under a run prefix (runs/<run-id>/):
//   claims/shard-NNNN.json   who holds the shard; its LastModified is the heartbeat
//   done/shard-NNNN.json     written once the shard's outputs are uploaded
//
// A claim is taken with put-if-absent (If-None-Match: *). A claim whose
// heartbeat is older than staleMs may be taken over with put-if-match on the
// stale claim's ETag, so of two boxes racing for the same stale claim exactly
// one wins. A heartbeat is the same put-if-match on the holder's own ETag: if
// it fails, another box took the shard over and this one stops working on it.
// A done shard is never claimed again.

export const DEFAULT_STALE_MS = 15 * 60 * 1000;

export function shardName(index) {
  return `shard-${String(index).padStart(4, '0')}`;
}

export function claimKey(prefix, index) {
  return `${prefix}claims/${shardName(index)}.json`;
}

export function doneKey(prefix, index) {
  return `${prefix}done/${shardName(index)}.json`;
}

function indexOf(key) {
  const match = /shard-(\d+)\.json$/.exec(key);
  return match ? Number(match[1]) : null;
}

export function isStale(claim, now, staleMs) {
  return now - claim.lastModified.getTime() > staleMs;
}

/** Every shard's state from one listing of claims/ and done/. */
export async function readState(store, { prefix, shardCount, now, staleMs = DEFAULT_STALE_MS }) {
  const [claims, done] = await Promise.all([
    store.list(`${prefix}claims/`),
    store.list(`${prefix}done/`),
  ]);
  const doneSet = new Set(done.map((o) => indexOf(o.key)).filter((i) => i !== null));
  const claimBy = new Map();
  for (const object of claims) {
    const index = indexOf(object.key);
    if (index !== null) claimBy.set(index, object);
  }
  const state = { done: [], live: [], stale: [], pending: [], claims: claimBy };
  for (let index = 0; index < shardCount; index += 1) {
    if (doneSet.has(index)) state.done.push(index);
    else if (!claimBy.has(index)) state.pending.push(index);
    else if (isStale(claimBy.get(index), now, staleMs)) state.stale.push(index);
    else state.live.push(index);
  }
  return state;
}

/**
 * Claim the next shard: a never-claimed one first, then a stale one.
 * Returns { shard, etag, takeover } or null when nothing is claimable (every
 * shard is done or held by a box with a fresh heartbeat).
 */
export async function claimNext(
  store,
  { prefix, shardCount, owner, now, staleMs = DEFAULT_STALE_MS, checkStale = isStale },
) {
  const nowMs = now();
  const state = await readState(store, {
    prefix,
    shardCount,
    now: nowMs,
    staleMs: Number.POSITIVE_INFINITY,
  });
  const stale = state.live.filter((index) => checkStale(state.claims.get(index), nowMs, staleMs));
  const body = (takeover) =>
    JSON.stringify({ owner, claimedAt: new Date(nowMs).toISOString(), takeover });
  for (const index of state.pending) {
    const put = await store.putIfAbsent(claimKey(prefix, index), body(false));
    if (put.ok && (await confirmNotDone(store, prefix, index)))
      return { shard: index, etag: put.etag, takeover: false };
  }
  for (const index of stale) {
    const previous = state.claims.get(index);
    const put = await store.putIfMatch(claimKey(prefix, index), body(true), previous.etag);
    if (put.ok && (await confirmNotDone(store, prefix, index)))
      return { shard: index, etag: put.etag, takeover: true, previousOwner: previous.key };
  }
  return null;
}

// A shard can be marked done between the listing and the claim (its holder
// finished just as its heartbeat went stale): never work on it again.
async function confirmNotDone(store, prefix, index) {
  return (await store.get(doneKey(prefix, index))) === null;
}

/** Refresh the holder's heartbeat. Returns the new ETag, or null if the claim was lost. */
export async function heartbeat(store, { prefix, shard, etag, owner, now }) {
  const put = await store.putIfMatch(
    claimKey(prefix, shard),
    JSON.stringify({ owner, heartbeatAt: new Date(now()).toISOString() }),
    etag,
  );
  return put.ok ? put.etag : null;
}

export async function markDone(store, { prefix, shard, body }) {
  await store.put(doneKey(prefix, shard), JSON.stringify(body));
}

/**
 * The box's work loop for one slot: claim, mine with a heartbeat running,
 * mark done, repeat until nothing is claimable. `mine(shard, lease)` runs the
 * shard; `lease.lost()` turns true once a heartbeat fails, and the miner is
 * expected to stop. Returns what the slot did.
 */
export async function workLoop(
  store,
  {
    prefix,
    shardCount,
    owner,
    mine,
    now = Date.now,
    staleMs = DEFAULT_STALE_MS,
    heartbeatMs = 2 * 60 * 1000,
    checkStale,
    log = () => {},
  },
) {
  const result = { done: [], lost: [], failed: [] };
  for (;;) {
    const claim = await claimNext(store, { prefix, shardCount, owner, now, staleMs, checkStale });
    if (!claim) return result;
    log({ event: 'claimed', ...claim });
    let etag = claim.etag;
    let lost = false;
    let beating = Promise.resolve();
    const timer = setInterval(() => {
      beating = beating.then(async () => {
        if (lost) return;
        const next = await heartbeat(store, { prefix, shard: claim.shard, etag, owner, now });
        if (next) etag = next;
        else {
          lost = true;
          log({ event: 'claim-lost', shard: claim.shard });
        }
      });
    }, heartbeatMs);
    let outcome;
    try {
      outcome = await mine(claim.shard, { lost: () => lost, takeover: claim.takeover });
    } catch (error) {
      outcome = { error };
    } finally {
      clearInterval(timer);
      await beating;
    }
    if (lost) {
      result.lost.push(claim.shard);
      continue;
    }
    if (outcome?.error) {
      // Leave the claim to go stale: another box (or a relaunch) retries it
      // from the evidence this one synced. This slot stops taking work, so a
      // shard that fails deterministically does not loop on one box.
      log({
        event: 'shard-failed',
        shard: claim.shard,
        error: String(outcome.error).slice(0, 500),
      });
      result.failed.push(claim.shard);
      return result;
    }
    await markDone(store, {
      prefix,
      shard: claim.shard,
      body: { owner, at: new Date(now()).toISOString(), ...(outcome?.summary ?? {}) },
    });
    log({ event: 'done', shard: claim.shard });
    result.done.push(claim.shard);
  }
}
