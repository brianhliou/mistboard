// The games between people behind a milestone post: by variant, by how the game
// ended, and by length. db-read-milestone.mjs runs the query and puts the
// summary in its record under `peopleGames`.
//
// One SELECT of one short row per game (hundreds of them), so every breakdown
// comes from the same rows and adds up to the same total.

// Takes the filter from persistence-counted-games.ts rather than spelling it.
// Seats are counted per game because mahjong has four; a game never has fewer
// than two, whatever its participant rows say.
export function peopleGamesQuery({ countedPublicGame }) {
  return `SELECT g.variant, g.termination, g.result, g.ply_count AS plies,
      GREATEST(2, (
        SELECT count(*) FROM game_participants p WHERE p.game_id = g.room_id
      ))::int AS seats
    FROM games g
    WHERE ${countedPublicGame('g')} AND g.mode = 'pvp'`;
}

function countBy(rows, key) {
  const counts = new Map();
  for (const row of rows) counts.set(row[key], (counts.get(row[key]) ?? 0) + 1);
  // Most games first; the name settles a tie so a re-run prints the same record.
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

function median(sorted) {
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Lengths are in moves by one side: the side that moved most, so a 7-ply game
 *  for two is 4 moves. An even number of games can put the median on a half. */
export function summarizePeopleGames(rows) {
  for (const { variant, termination, result, plies, seats } of rows) {
    if (!variant || !termination || !result) {
      throw new Error('A counted game is missing its variant, ending or result');
    }
    if (!Number.isInteger(plies) || plies < 1) throw new Error(`Invalid game length: ${plies}`);
    if (!Number.isInteger(seats) || seats < 2) throw new Error(`Invalid seat count: ${seats}`);
  }
  const games = rows.map((row) => ({ ...row, moves: Math.ceil(row.plies / row.seats) }));
  const byLength = games.toSorted((a, b) => a.moves - b.moves);
  const longest = byLength.at(-1);
  return {
    games: games.length,
    draws: games.filter((game) => game.result === 'draw').length,
    variants: countBy(games, 'variant').map(([variant, count]) => ({ variant, games: count })),
    endings: countBy(games, 'termination').map(([ending, count]) => ({
      ending,
      games: count,
      draws: games.filter((g) => g.termination === ending && g.result === 'draw').length,
    })),
    medianMoves: median(byLength.map((game) => game.moves)),
    longestMoves: longest?.moves ?? null,
    longestVariant: longest?.variant ?? null,
  };
}
