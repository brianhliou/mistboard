import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import {
  BOT_DIRECTORY_CACHE_MS,
  clearBotDirectoryCache,
  getCachedPublicBots,
} from './bot-directory-cache.js';
import type { BotDirectoryEntry } from './persistence.js';

const roster = (...ids: string[]) => ids.map((id) => ({ id }) as unknown as BotDirectoryEntry);

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => clearBotDirectoryCache());

test('concurrent first reads share one query', async () => {
  let loads = 0;
  const pending = deferred<BotDirectoryEntry[]>();
  const load = () => {
    loads += 1;
    return pending.promise;
  };
  const reads = [getCachedPublicBots(0, load), getCachedPublicBots(0, load)];
  pending.resolve(roster('misty'));
  const [first, second] = await Promise.all(reads);
  assert.equal(loads, 1);
  assert.deepEqual(first, roster('misty'));
  assert.deepEqual(second, roster('misty'));
});

test('a read inside the window does not query', async () => {
  let loads = 0;
  const load = async () => {
    loads += 1;
    return roster('misty');
  };
  await getCachedPublicBots(0, load);
  assert.deepEqual(await getCachedPublicBots(BOT_DIRECTORY_CACHE_MS - 1, load), roster('misty'));
  assert.equal(loads, 1);
});

test('an expired read answers with the old value and starts exactly one refresh', async () => {
  await getCachedPublicBots(0, async () => roster('misty'));
  let loads = 0;
  const pending = deferred<BotDirectoryEntry[]>();
  const slow = () => {
    loads += 1;
    return pending.promise;
  };
  // The refresh has not finished, yet both callers get the cached value at once.
  assert.deepEqual(await getCachedPublicBots(BOT_DIRECTORY_CACHE_MS, slow), roster('misty'));
  assert.deepEqual(await getCachedPublicBots(BOT_DIRECTORY_CACHE_MS + 1, slow), roster('misty'));
  assert.equal(loads, 1);
  pending.resolve(roster('misty', 'pikafish'));
  await settle();
  const fresh = async () => {
    loads += 1;
    return roster('never');
  };
  // The refresh landed and restarted the window from the time it began.
  assert.deepEqual(
    await getCachedPublicBots(2 * BOT_DIRECTORY_CACHE_MS - 1, fresh),
    roster('misty', 'pikafish'),
  );
  assert.equal(loads, 1);
});

test('a failed refresh keeps serving the old value, and the next expired read retries', async () => {
  await getCachedPublicBots(0, async () => roster('misty'));
  let loads = 0;
  const failing = async (): Promise<BotDirectoryEntry[]> => {
    loads += 1;
    throw new Error('database down');
  };
  assert.deepEqual(await getCachedPublicBots(BOT_DIRECTORY_CACHE_MS, failing), roster('misty'));
  await settle();
  assert.deepEqual(await getCachedPublicBots(BOT_DIRECTORY_CACHE_MS + 1, failing), roster('misty'));
  await settle();
  assert.equal(loads, 2, 'each expired read after a failure tries one refresh');
  const recovered = async () => roster('misty', 'pikafish');
  await getCachedPublicBots(BOT_DIRECTORY_CACHE_MS + 2, recovered);
  await settle();
  assert.deepEqual(
    await getCachedPublicBots(BOT_DIRECTORY_CACHE_MS + 3, recovered),
    roster('misty', 'pikafish'),
  );
});

test('a failed first read rejects and caches nothing', async () => {
  await assert.rejects(
    getCachedPublicBots(0, async () => {
      throw new Error('database down');
    }),
    /database down/,
  );
  let loads = 0;
  const load = async () => {
    loads += 1;
    return roster('misty');
  };
  assert.deepEqual(await getCachedPublicBots(1, load), roster('misty'));
  assert.equal(loads, 1);
});

test('a query that started before a clear never fills the cache after it', async () => {
  const pending = deferred<BotDirectoryEntry[]>();
  const read = getCachedPublicBots(0, () => pending.promise);
  clearBotDirectoryCache();
  pending.resolve(roster('from-before-the-clear'));
  await read;
  let loads = 0;
  const load = async () => {
    loads += 1;
    return roster('misty');
  };
  assert.deepEqual(await getCachedPublicBots(1, load), roster('misty'));
  assert.equal(loads, 1);
});
