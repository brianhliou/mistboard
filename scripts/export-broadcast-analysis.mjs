#!/usr/bin/env node
// Export the site's stored whole-game analysis of broadcast boards
// (game_analysis rows under `broadcast:<boardId>`, one engine id and depth) as
// JSONL beside each board's moves and archive link, for the corpus miner's
// site-analysis source (`xiangqi-corpus-mine.ts --analysis-export`, #1253).
//
// Read only: run it through prod:db's read-only session, and the export also
// opens its own READ ONLY transaction, so a mistake here cannot write.
//
//   npm run prod:db -- --read-only node scripts/export-broadcast-analysis.mjs \
//     --out ../xiangqi-corpus/site-analysis/broadcast-analysis.jsonl
//
// One line a board: { v: 1, boardId, engineId, depth, sourceUrl, moves, plies,
// analysedAt }. `moves` are the board's moves now; the miner refuses a game
// whose moves differ from them. Progress checkpoints (`<engineId>!progress`)
// are a different engine id and never match. An existing file is never
// overwritten.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const DEFAULT_ENGINE_ID = 'pikafish-xiangqi-analysis@6';
export const DEFAULT_DEPTH = 12;
const PAGE = 500;
const SQUARE = /^[a-i](?:10|[1-9])$/;

/**
 * One export line from a joined (game_analysis, board) row, or a reason it is
 * not one. Pure: the test pins it without a database.
 */
export function broadcastAnalysisExportRecord(row) {
  const boardId = row.board_id;
  if (typeof boardId !== 'string' || !boardId) return { ok: false, reason: 'no-board-id' };
  if (row.room_id !== `broadcast:${boardId}`) return { ok: false, reason: 'room-board-differ' };
  if (!Array.isArray(row.moves)) return { ok: false, reason: 'moves-not-array' };
  const moves = [];
  for (const move of row.moves) {
    if (!SQUARE.test(move?.from ?? '') || !SQUARE.test(move?.to ?? ''))
      return { ok: false, reason: 'move-not-squares' };
    // Keep from and to only: the hash the miner compares is over those.
    moves.push({ from: move.from, to: move.to });
  }
  if (!Array.isArray(row.plies)) return { ok: false, reason: 'plies-not-array' };
  const analysedAt =
    row.created_at instanceof Date
      ? row.created_at.toISOString()
      : typeof row.created_at === 'string'
        ? row.created_at
        : null;
  return {
    ok: true,
    record: {
      v: 1,
      boardId,
      engineId: row.engine_id,
      depth: row.depth,
      sourceUrl: typeof row.source_url === 'string' && row.source_url ? row.source_url : null,
      moves,
      plies: row.plies,
      analysedAt,
    },
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      'engine-id': { type: 'string', default: DEFAULT_ENGINE_ID },
      depth: { type: 'string', default: String(DEFAULT_DEPTH) },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const depth = Number(values.depth);
  if (values.help || !values.out || !Number.isInteger(depth)) {
    console.log(
      `usage: node scripts/export-broadcast-analysis.mjs --out <file.jsonl> [--engine-id ${DEFAULT_ENGINE_ID}] [--depth ${DEFAULT_DEPTH}]`,
    );
    process.exit(values.help ? 0 : 1);
  }
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is required (run through npm run prod:db -- --read-only ...)');
    process.exit(1);
  }
  const out = resolve(values.out);
  if (existsSync(out)) {
    console.error(`${out} exists; refusing to overwrite it`);
    process.exit(1);
  }
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const lines = [];
  const skipped = {};
  try {
    await client.query('BEGIN READ ONLY');
    let after = '';
    for (;;) {
      const { rows } = await client.query(
        `SELECT ga.room_id, ga.engine_id, ga.depth, ga.plies, ga.created_at,
                b.id AS board_id, b.source_url, b.moves
           FROM game_analysis ga
           JOIN xiangqi_broadcast_boards b ON ga.room_id = 'broadcast:' || b.id
          WHERE ga.room_id LIKE 'broadcast:%'
            AND ga.engine_id = $1
            AND ga.depth = $2
            AND b.id > $3
          ORDER BY b.id
          LIMIT ${PAGE}`,
        [values['engine-id'], depth, after],
      );
      for (const row of rows) {
        const result = broadcastAnalysisExportRecord(row);
        if (result.ok) lines.push(JSON.stringify(result.record));
        else skipped[result.reason] = (skipped[result.reason] ?? 0) + 1;
      }
      if (rows.length < PAGE) break;
      after = rows[rows.length - 1].board_id;
    }
    await client.query('ROLLBACK');
  } finally {
    await client.end();
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, lines.length ? `${lines.join('\n')}\n` : '', { flag: 'wx' });
  console.log(
    JSON.stringify({
      out,
      engineId: values['engine-id'],
      depth,
      boards: lines.length,
      skipped,
    }),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
