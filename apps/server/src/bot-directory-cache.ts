// The public bot directory (listPublicBots), cached in memory for /api/bots and
// the server-rendered /bots page (#1475). The directory counts every public
// bot seat through the counted-game filter twice (lifetime and per variant),
// about 0.45 s of database time on prod in 2026-12 and 3 s or more under load,
// and a bot's record moves by a game or two a minute, so one read per
// BOT_DIRECTORY_CACHE_MS serves every visitor.
//
// Stale-while-revalidate: an expired read returns the last value at once and
// refreshes behind it. Concurrent misses share one in-flight query, and a
// failed refresh keeps the last good value. Only the first read, with nothing
// cached, waits for the query or sees its error. Which bots are playable right
// now (engine availability, launch flags, hidden specs) is the callers' filter,
// applied after this, so a bot whose engine goes away still drops out at once.

import type { BotDirectoryEntry } from './persistence.js';
import * as persistence from './persistence.js';

export const BOT_DIRECTORY_CACHE_MS = 60_000;

type Loader = () => Promise<BotDirectoryEntry[]>;

let cached: { value: BotDirectoryEntry[]; at: number } | null = null;
let inFlight: Promise<BotDirectoryEntry[]> | null = null;
// Bumped on clear, so a query that started before the clear never writes its
// result into the cache after it.
let generation = 0;

export function clearBotDirectoryCache(): void {
  cached = null;
  inFlight = null;
  generation += 1;
}

function refresh(nowMs: number, load: Loader): Promise<BotDirectoryEntry[]> {
  if (!inFlight) {
    const started = generation;
    const query = load()
      .then((value) => {
        if (generation === started) cached = { value, at: nowMs };
        return value;
      })
      .finally(() => {
        if (inFlight === query) inFlight = null;
      });
    inFlight = query;
  }
  return inFlight;
}

export async function getCachedPublicBots(
  nowMs: number = Date.now(),
  load: Loader = () => persistence.listPublicBots(),
): Promise<BotDirectoryEntry[]> {
  if (!cached) return refresh(nowMs, load);
  if (nowMs - cached.at >= BOT_DIRECTORY_CACHE_MS) {
    // The old value answers this caller; a failed refresh leaves it in place
    // and the next expired read tries again.
    refresh(nowMs, load).catch(() => undefined);
  }
  return cached.value;
}
