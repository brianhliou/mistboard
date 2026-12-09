// Game selection as the miner does it (loadDpxqJsonlGames in
// scripts/variant-lab/xiangqi-puzzle-miner.ts, xiangqiCorpusShard in
// xiangqi-corpus-mine.ts), for planning shards and drawing samples without
// running the miner. The miner stays the authority: a game it skips at load
// (an illegal replay) shows up in its metrics, not here.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const PLY_MIN = 20;

export function parseRungs(value) {
  const rungs = new Set();
  for (const part of String(value).split(',')) {
    const range = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!range) throw new Error(`Invalid rung list: ${value}`);
    const lo = Number(range[1]);
    const hi = Number(range[2] ?? range[1]);
    if (hi < lo) throw new Error(`Invalid rung range: ${part}`);
    for (let r = lo; r <= hi; r += 1) rungs.add(r);
  }
  return rungs;
}

export function shardOf(gameId, total) {
  return Number.parseInt(createHash('sha256').update(gameId).digest('hex').slice(0, 8), 16) % total;
}

/** id -> rung for every row the miner may mine. */
export function readClassification(path) {
  const allowed = new Map();
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (
      row.source === 'dpxq' &&
      typeof row.id === 'number' &&
      typeof row.rung === 'number' &&
      row.uses?.localMining === true &&
      row.uses.puzzlePosition === true
    )
      allowed.set(row.id, row.rung);
  }
  return allowed;
}

/**
 * Eligible games in id order: { id, gameId, rung, line }. `line` is the
 * games-file line verbatim, so a sample is a byte-for-byte subset.
 */
export function eligibleGames({ gamesFile, classificationFile, rungs }) {
  const allowed = readClassification(classificationFile);
  const seen = new Set();
  const games = [];
  for (const line of readFileSync(gamesFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    const rung = typeof value?.id === 'number' ? allowed.get(value.id) : undefined;
    if (rung === undefined || !rungs.has(rung) || seen.has(value.id)) continue;
    // dhtmlxq moves: four digits a ply.
    if (typeof value.moves !== 'string' || value.moves.length / 4 < PLY_MIN) continue;
    seen.add(value.id);
    games.push({ id: value.id, gameId: `dpxq-${value.id}`, rung, line });
  }
  return games.sort((a, b) => a.id - b.id);
}

/** Game ids per shard under the miner's hash split. */
export function planShards(games, shardCount) {
  const shards = Array.from({ length: shardCount }, (_, shard) => ({ shard, games: [] }));
  for (const game of games) shards[shardOf(game.gameId, shardCount)].games.push(game.gameId);
  return shards;
}

function seededKey(seed, id) {
  return createHash('sha256').update(`${seed}:${id}`).digest('hex');
}

/**
 * `total` games split equally across the rungs present (the remainder to the
 * lowest rungs), each rung's pick the first by a seeded hash of the id. Equal
 * per rung rather than proportional: the sample is a benchmark that has to
 * price and measure yield per rung, and proportional allocation would give
 * rung 10 about a fifth of rung 6's count.
 */
export function stratifiedSample(games, { total, seed = 1 }) {
  const byRung = new Map();
  for (const game of games) {
    if (!byRung.has(game.rung)) byRung.set(game.rung, []);
    byRung.get(game.rung).push(game);
  }
  const rungs = [...byRung.keys()].sort((a, b) => a - b);
  if (!rungs.length) throw new Error('No eligible games in those rungs');
  const base = Math.floor(total / rungs.length);
  const extra = total % rungs.length;
  const picked = [];
  const counts = {};
  rungs.forEach((rung, i) => {
    const want = base + (i < extra ? 1 : 0);
    const pool = byRung.get(rung);
    if (pool.length < want)
      throw new Error(`Rung ${rung} has ${pool.length} eligible games, the sample wants ${want}`);
    const chosen = pool
      .map((g) => ({ g, k: seededKey(seed, g.id) }))
      .sort((a, b) => (a.k < b.k ? -1 : 1))
      .slice(0, want)
      .map(({ g }) => g);
    counts[rung] = chosen.length;
    picked.push(...chosen);
  });
  return { games: picked.sort((a, b) => a.id - b.id), counts };
}

/**
 * The games and classification lines each shard's miner needs, so a shard
 * reads its own slice instead of loading and replaying the whole archive
 * (about 3 minutes a shard on one core, with every engine worker idle).
 * A games line with a numeric id goes to the shard of `dpxq-<id>`, the id the
 * miner hashes; a classification row the same way. Lines keep their order, and
 * every line for an id lands in one shard, so the miner's last-row-wins
 * classification and first-line-wins dedupe pick the same rows. Lines with no
 * numeric id are dropped: the miner skips them too, so only its skip counts
 * change.
 */
export function splitByShard(gamesText, classificationText, shardCount) {
  const games = Array.from({ length: shardCount }, () => []);
  const classification = Array.from({ length: shardCount }, () => []);
  const shardForId = new Map();
  const shardFor = (id) => {
    let shard = shardForId.get(id);
    if (shard === undefined) {
      shard = shardOf(`dpxq-${id}`, shardCount);
      shardForId.set(id, shard);
    }
    return shard;
  };
  const route = (text, into, keep) => {
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let value;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof value?.id !== 'number' || !keep(value)) continue;
      into[shardFor(value.id)].push(line);
    }
  };
  route(gamesText, games, () => true);
  route(classificationText, classification, (row) => row.source === 'dpxq');
  return { games, classification };
}
