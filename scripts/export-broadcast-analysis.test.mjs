import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { broadcastAnalysisExportRecord } from './export-broadcast-analysis.mjs';

const plies = [
  { ply: 0, cp: 20, mate: null, best: 'h3e3', second: { move: 'b3e3', cp: 15, mate: null } },
  { ply: 1, cp: 25, mate: null, best: 'h10g8', pv: ['h10g8', 'h1g3'] },
  { ply: 2, cp: 30, mate: null, best: null },
];
const row = (over = {}) => ({
  room_id: 'broadcast:open-2020-r01t01',
  engine_id: 'pikafish-xiangqi-analysis@6',
  depth: 12,
  plies,
  created_at: new Date('2026-10-01T12:00:00.000Z'),
  board_id: 'open-2020-r01t01',
  source_url: 'http://www.dpxq.com/hldcg/search/view_m_21.html',
  moves: [
    { from: 'h3', to: 'e3', san: 'C2=5' },
    { from: 'h10', to: 'g8' },
  ],
  ...over,
});

test('a joined analysis row becomes one export line, plies untouched and moves reduced to squares', () => {
  assert.deepEqual(broadcastAnalysisExportRecord(row()), {
    ok: true,
    record: {
      v: 1,
      boardId: 'open-2020-r01t01',
      engineId: 'pikafish-xiangqi-analysis@6',
      depth: 12,
      sourceUrl: 'http://www.dpxq.com/hldcg/search/view_m_21.html',
      moves: [
        { from: 'h3', to: 'e3' },
        { from: 'h10', to: 'g8' },
      ],
      plies,
      analysedAt: '2026-10-01T12:00:00.000Z',
    },
  });
  const noLink = broadcastAnalysisExportRecord(row({ source_url: '', created_at: null }));
  assert.equal(noLink.record.sourceUrl, null);
  assert.equal(noLink.record.analysedAt, null);
});

test('planted bad rows are skipped with a reason, never exported', () => {
  const reason = (over) => broadcastAnalysisExportRecord(row(over)).reason;
  assert.equal(reason({ board_id: null }), 'no-board-id');
  assert.equal(reason({ room_id: 'broadcast:other-board' }), 'room-board-differ');
  assert.equal(reason({ moves: null }), 'moves-not-array');
  // Pikafish UCI (ranks 0-9) is not the board's dialect.
  assert.equal(reason({ moves: [{ from: 'h2', to: 'e0' }] }), 'move-not-squares');
  assert.equal(reason({ moves: [{ from: 'h11', to: 'e3' }] }), 'move-not-squares');
  assert.equal(reason({ plies: { plies } }), 'plies-not-array');
});

test('without DATABASE_URL the export refuses before connecting', () => {
  const script = fileURLToPath(new URL('./export-broadcast-analysis.mjs', import.meta.url));
  const env = { ...process.env };
  delete env.DATABASE_URL;
  assert.throws(
    () =>
      execFileSync(process.execPath, [script, '--out', '/nonexistent/x.jsonl'], {
        env,
        stdio: 'pipe',
      }),
    (error) => error.status === 1 && /DATABASE_URL is required/.test(String(error.stderr)),
  );
});
