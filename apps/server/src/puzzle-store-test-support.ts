// Stands in for the puzzles table in tests that fake the database pool. The
// store reads it in two steps: a fingerprint per served row, then the content
// of the rows whose fingerprint it has not seen.

import assert from 'node:assert/strict';

export type FakePuzzleRow = { data: { id: string }; position_only?: boolean };

/** The answer to one of the puzzle store's two reads, or null when `sql` is
 *  some other query. `rows` are the served rows, in serving order. */
export function puzzleStoreRead(
  sql: string,
  values: readonly unknown[] | undefined,
  rows: () => readonly FakePuzzleRow[],
): { rows: Record<string, unknown>[] } | null {
  if (!/AS digest[^;]* FROM puzzles\b/.test(sql)) return null;
  assert.match(sql, /WHERE hidden_reason IS NULL/);
  const all = rows().map((row) => ({
    id: row.data.id,
    digest: JSON.stringify(row),
    position_only: row.position_only ?? false,
    data: row.data,
  }));
  const wanted = values?.[0] as readonly string[] | undefined;
  if (!wanted) return { rows: all.map(({ id, digest }) => ({ id, digest })) };
  // Reversed: serving order must come from the fingerprint read, which is the
  // one that sorts.
  return { rows: all.filter((row) => wanted.includes(row.id)).reverse() };
}
