// The site-analysis source for the corpus miner (#1253): site plies from
// game_analysis converted to the scan store's format, and the run that mines
// from them without scanning. Every fixture here is hand-made.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { redPovScore, type XiangqiMove } from '../../packages/game/src/index.ts';
import {
  DPXQ_RESERVE_MINING_PROFILE,
  DPXQ_SITE_ANALYSIS_MINING_PROFILE,
  readXiangqiBroadcastAnalysisExport,
  runXiangqiCorpusMining,
  scanXiangqiCorpusGame,
  type XiangqiBroadcastAnalysisExport,
  XiangqiCorpusResultStore,
  XiangqiCorpusVerifyCache,
  XiangqiSiteAnalysisSource,
  xiangqiCorpusAnalysisBudget,
  xiangqiCorpusAnalysisFromSite,
  xiangqiCorpusCandidates,
  xiangqiCorpusProfileHash,
  xiangqiCorpusVerifyPolicyHash,
} from './xiangqi-corpus-mine.ts';
import type { XiangqiScoredLine } from './xiangqi-pikafish-uci.ts';
import { replayXiangqiMinerGame, type XiangqiPuzzleMinerGame } from './xiangqi-puzzle-miner.ts';

const site = DPXQ_SITE_ANALYSIS_MINING_PROFILE;
const reserve = DPXQ_RESERVE_MINING_PROFILE;

test('the site-analysis profile is frozen, pinned, and shares the Reserve verification policy (#1253)', () => {
  assert.equal(site.id, 'dpxq-site-analysis-2026-11-v1');
  assert.equal(
    xiangqiCorpusProfileHash(site),
    'bf5c9e38ae8f220c67703d5c649d4b175a5583e109287f2b569d75511d438976',
  );
  // The Reserve profile is untouched by this one.
  assert.equal(
    xiangqiCorpusProfileHash(reserve),
    'a38fe359d7b500c1af8a1590f6489eda52d15b8412d4fd37eea1799db8e6a538',
  );
  assert.throws(() => {
    (site.analysis as { nodes: number }).nodes = 60_000;
  }, TypeError);
  // Same candidate, solution, verification and admission: one verify cache.
  for (const key of ['candidate', 'solution', 'verification', 'admission'] as const)
    assert.deepEqual(site[key], reserve[key], key);
  assert.equal(xiangqiCorpusVerifyPolicyHash(site), xiangqiCorpusVerifyPolicyHash(reserve));
  // The differences: no scan section, the site's analysis, and the verify engine's hash.
  assert.equal('scan' in site, false);
  assert.deepEqual(site.analysis, {
    from: 'game_analysis-broadcast-export',
    engineId: 'pikafish-xiangqi-analysis@6',
    depth: 12,
    nodes: 1_000_000,
    multipv: 2,
  });
  assert.equal(site.verifyEngine.hashMb, reserve.scan.hashMb);
  assert.equal(xiangqiCorpusAnalysisBudget(site), 'site-1000000n-mpv2-d12');
  assert.equal(xiangqiCorpusAnalysisBudget(reserve), 'scan-60000n-mpv2-h64');
});

// A hand-made opening: 炮二平五, 馬8進7, 馬二進三, 車9平8, 車一平二, 馬2進3.
const MOVES: XiangqiMove[] = [
  { from: 'h3', to: 'e3' },
  { from: 'h10', to: 'g8' },
  { from: 'h1', to: 'g3' },
  { from: 'i10', to: 'h10' },
  { from: 'i1', to: 'h1' },
  { from: 'b10', to: 'c8' },
];
const URL = 'http://www.dpxq.com/hldcg/search/view_m_21.html';
const BOARD = 'fixture-open-2020-fixture-open-2020-r01-r01t01';
const game = (moves = MOVES, view = 'view_m_21', id = 'dpxq-21'): XiangqiPuzzleMinerGame => ({
  id,
  contentHash: `h-${id}`,
  moves,
  meta: {
    event: 'Fixture Open',
    redName: 'Red Player',
    blackName: 'Black Player',
    sourceSlug: 'dpxq',
    sourceGameId: view,
  },
});

// Side-to-move scores per position, as the engine reports them.
const SCORES = [
  { cp: 10, mate: null },
  { cp: -20, mate: null },
  { cp: 30, mate: null },
  { cp: 300, mate: null },
  { cp: null, mate: 3 },
  { cp: 15, mate: null },
  { cp: null, mate: -2 },
];

/** The engine a scan sees: the same scores, best `a0a1`, runner-up `b0b1`. */
function fakeEngine() {
  const calls = { analyzeMoves: 0, analyzeFen: 0 };
  return {
    calls,
    engine: {
      newGame: async () => {},
      analyzeMoves: async (moves: readonly string[]): Promise<XiangqiScoredLine[]> => {
        calls.analyzeMoves += 1;
        return [
          { rank: 1, score: SCORES[moves.length]!, pvUci: ['a0a1'] },
          { rank: 2, score: { cp: -5, mate: null }, pvUci: ['b0b1'] },
        ];
      },
      analyzeFen: async (): Promise<XiangqiScoredLine[]> => {
        calls.analyzeFen += 1;
        return [];
      },
    },
  };
}

/**
 * The same scores as the site stores them: Red POV by ply parity through the
 * site's own `redPovScore`, moves in our squares (`a0a1` is our `a1a2`), with
 * the fields the miner drops.
 */
function siteRecord(over: Partial<XiangqiBroadcastAnalysisExport> = {}) {
  const plies = SCORES.map((score, ply) => {
    const sign = ply % 2 === 0 ? 1 : -1;
    const second = redPovScore(-5, null, sign);
    return {
      ply,
      ...redPovScore(score.cp, score.mate, sign),
      best: 'a1a2',
      pv: ['a1a2', 'a10a9'],
      second: { move: 'b1b2', ...second },
      ...(ply === 4 ? { rule: 'perpetual-check', offerLine: { capture: 'c4c5', pv: [] } } : {}),
    };
  });
  return {
    v: 1,
    boardId: BOARD,
    engineId: 'pikafish-xiangqi-analysis@6',
    depth: 12,
    sourceUrl: URL,
    moves: MOVES.map((m) => ({ ...m })),
    plies,
    analysedAt: '2026-10-01T00:00:00.000Z',
    ...over,
  } as XiangqiBroadcastAnalysisExport;
}

const identity = { engineId: 'pikafish-xiangqi-analysis@6', budget: 'site-1000000n-mpv2-d12' };

test('site plies convert to exactly the plies a scan of the same scores stores', async () => {
  const g = game();
  const { states } = replayXiangqiMinerGame(g);
  const converted = xiangqiCorpusAnalysisFromSite(siteRecord(), g, states, identity);
  assert.ok(converted.ok);
  const scanned = await scanXiangqiCorpusGame(fakeEngine().engine, g, reserve, {
    source: 'dpxq',
    ...identity,
  });
  // Same ply index, same Red POV, same move dialect (Pikafish UCI).
  assert.deepEqual(converted.analysis.plies, scanned.plies);
  assert.equal(converted.analysis.positions, scanned.positions);
  // Pinned by hand: Black to move at ply 1 (site -1 * -20), a perpetual verdict keeps its mate.
  assert.deepEqual(converted.analysis.plies.slice(0, 2), [
    { ply: 0, cp: 10, mate: null, best: 'a0a1', second: { move: 'b0b1', cp: -5, mate: null } },
    { ply: 1, cp: 20, mate: null, best: 'a0a1', second: { move: 'b0b1', cp: 5, mate: null } },
  ]);
  assert.deepEqual(converted.analysis.plies[4], {
    ply: 4,
    cp: null,
    mate: 3,
    best: 'a0a1',
    second: { move: 'b0b1', cp: -5, mate: null },
  });
  const testProfile = { candidate: { ...reserve.candidate, minPly: 1 } };
  assert.deepEqual(
    xiangqiCorpusCandidates(converted.analysis, states, testProfile),
    xiangqiCorpusCandidates(scanned, states, testProfile),
  );
  // An unparseable site move is null (best) or drops the runner-up.
  const odd = siteRecord();
  odd.plies[2] = { ...odd.plies[2]!, best: 'zz', second: { move: '??', cp: 1, mate: null } };
  const oddConverted = xiangqiCorpusAnalysisFromSite(odd, g, states, identity);
  assert.ok(oddConverted.ok);
  assert.deepEqual(oddConverted.analysis.plies[2], {
    ply: 2,
    cp: 30,
    mate: null,
    best: null,
    second: null,
  });
});

test('site plies past the legal prefix are dropped, and planted mismatches refuse the game', () => {
  // A recorded seventh move that is illegal: the board and the game agree on
  // the moves, the site swept all eight positions, the miner replays seven.
  const illegalTail: XiangqiMove[] = [...MOVES, { from: 'a1', to: 'a10' }];
  const g = game(illegalTail);
  const { states, illegal } = replayXiangqiMinerGame(g);
  assert.ok(illegal);
  assert.equal(states.length, MOVES.length + 1);
  const eight = siteRecord({
    moves: illegalTail,
    plies: [...siteRecord().plies, { ply: 7, cp: -30000, mate: null, best: null }],
  });
  const kept = xiangqiCorpusAnalysisFromSite(eight, g, states, identity);
  assert.ok(kept.ok);
  assert.deepEqual(
    kept.analysis.plies.map((p) => p.ply),
    [0, 1, 2, 3, 4, 5, 6],
  );
  assert.equal(kept.analysis.positions, states.length);

  const { states: base } = replayXiangqiMinerGame(game());
  const reason = (record: XiangqiBroadcastAnalysisExport, s = base, gm = game()) => {
    const result = xiangqiCorpusAnalysisFromSite(record, gm, s, identity);
    return result.ok ? 'ok' : result.reason;
  };
  // Two adjacent plies swapped, as the importer repairs a record: refused.
  const swapped = [MOVES[0]!, MOVES[2]!, MOVES[1]!, ...MOVES.slice(3)];
  assert.equal(reason(siteRecord({ moves: swapped })), 'moves-differ');
  // A board truncated before an illegal move: refused.
  assert.equal(reason(siteRecord({ moves: MOVES.slice(0, 5) })), 'moves-differ');
  // A missing ply, a misnumbered ply, a malformed score.
  assert.equal(reason(siteRecord({ plies: siteRecord().plies.slice(0, 6) })), 'ply-range');
  const misnumbered = siteRecord();
  misnumbered.plies[3] = { ...misnumbered.plies[3]!, ply: 4 };
  assert.equal(reason(misnumbered), 'ply-range');
  const malformed = siteRecord();
  malformed.plies[3] = { ...malformed.plies[3]!, cp: '12' as unknown as number };
  assert.equal(reason(malformed), 'malformed');
  // A replay whose side to move disagrees with the site's ply parity.
  const flipped = base.map((s, i) =>
    i === 1 ? { ...s, status: { type: 'playing', turn: 'red' } } : s,
  ) as typeof base;
  assert.equal(reason(siteRecord(), flipped), 'pov');
});

test('the site source finds a game by its board and refuses what it cannot tie', () => {
  const boards = new Map([
    [URL, BOARD],
    ['http://www.dpxq.com/hldcg/search/view_m_22.html', 'fixture-r01t02'],
    ['http://www.dpxq.com/hldcg/search/view_m_23.html', 'fixture-r01t03'],
  ]);
  const source = new XiangqiSiteAnalysisSource(
    [
      siteRecord(),
      siteRecord({
        boardId: 'fixture-r01t03',
        sourceUrl: 'http://www.dpxq.com/hldcg/search/view_m_99.html',
      }),
    ],
    boards,
  );
  assert.equal(source.size, 2);
  assert.equal(source.analysisFor(game())?.plies.length, MOVES.length + 1);
  assert.equal(source.whyNot(game()), null);
  assert.equal(source.whyNot(game(MOVES, 'view_m_22', 'dpxq-22')), 'no-site-analysis');
  assert.equal(source.whyNot(game(MOVES, 'view_m_23', 'dpxq-23')), 'board-link-differs');
  assert.equal(source.whyNot(game(MOVES, 'view_m_24', 'dpxq-24')), 'no-broadcast-board');
  assert.equal(source.whyNot(game(MOVES, 'game-21')), 'no-archive-link');
  assert.equal(source.whyNot(game(MOVES.slice(0, 4))), 'moves-differ');
  assert.equal(source.analysisFor(game(MOVES.slice(0, 4))), null);
  // Another grade of analysis, or one board twice, fails the load.
  assert.throws(
    () =>
      new XiangqiSiteAnalysisSource(
        [siteRecord({ engineId: 'pikafish-xiangqi-analysis@5' })],
        boards,
      ),
    /reads pikafish-xiangqi-analysis@6 depth 12/,
  );
  assert.throws(() => new XiangqiSiteAnalysisSource([siteRecord({ depth: 20 })], boards), /depth/);
  assert.throws(
    () => new XiangqiSiteAnalysisSource([siteRecord(), siteRecord()], boards),
    /in the export twice/,
  );
  // The export file round-trips; a stray line fails the load.
  const dir = mkdtempSync(join(tmpdir(), 'site-export-'));
  const file = join(dir, 'broadcast-analysis.jsonl');
  writeFileSync(file, `${JSON.stringify(siteRecord())}\n\n`);
  assert.deepEqual(readXiangqiBroadcastAnalysisExport(file), [siteRecord()]);
  writeFileSync(file, `${JSON.stringify(siteRecord())}\n{"v":2}\n`);
  assert.throws(() => readXiangqiBroadcastAnalysisExport(file), /:2 is not/);
});

test('a site-profile run mines from site analysis, scans nothing and counts what it skipped', async () => {
  const root = mkdtempSync(join(tmpdir(), 'site-run-'));
  const boards = new Map([
    [URL, BOARD],
    ['http://www.dpxq.com/hldcg/search/view_m_22.html', 'fixture-r01t02'],
  ]);
  const source = new XiangqiSiteAnalysisSource(
    [
      siteRecord(),
      siteRecord({ boardId: 'fixture-r01t02', sourceUrl: boards.keys().next().value }),
    ],
    boards,
  );
  const fake = fakeEngine();
  const games = [
    game(),
    game(MOVES, 'view_m_22', 'dpxq-22'),
    game(MOVES.slice(0, 4), 'view_m_21', 'dpxq-25'),
  ];
  const phases: string[] = [];
  const cache = () =>
    new XiangqiCorpusVerifyCache(root, 'pikafish-test', xiangqiCorpusVerifyPolicyHash(site));
  const result = await runXiangqiCorpusMining({
    games,
    profile: site,
    sources: [source],
    cache: cache(),
    concurrency: 1,
    createEngine: async () => fake.engine,
    onGame: (id, phase, detail) => phases.push(`${id} ${phase} ${detail ?? ''}`.trim()),
  });
  assert.deepEqual(phases, [
    'dpxq-21 sourced site-analysis',
    'dpxq-22 skipped board-link-differs',
    'dpxq-25 skipped moves-differ',
  ]);
  assert.deepEqual(result.metrics.analysisSourced, { 'site-analysis': 1 });
  assert.deepEqual(result.metrics.analysisMissing, { 'board-link-differs': 1, 'moves-differ': 1 });
  assert.equal(result.metrics.scansRun, 0);
  assert.equal(result.metrics.scansStoredBefore, 0);
  assert.equal(result.metrics.gamesFailed, 0);
  assert.equal(result.metrics.gamesScanned, 1);
  // No scan search ran: the only engine calls are verification's.
  assert.equal(fake.calls.analyzeMoves, 0);

  // Planted: grades never mix. A site source under the scan profile, a scan
  // store under the site profile, or a source of another budget is refused.
  const store = new XiangqiCorpusResultStore(root, 'dpxq', 'pikafish-test', 'scan-test');
  const base = { games, cache: cache(), concurrency: 1, createEngine: async () => fake.engine };
  await assert.rejects(
    runXiangqiCorpusMining({ ...base, profile: reserve, store, sources: [source] }),
    /answers pikafish-xiangqi-analysis@6 site-1000000n-mpv2-d12; dpxq-reserve-2026-11-v1 reads pikafish-test scan-test/,
  );
  await assert.rejects(
    runXiangqiCorpusMining({ ...base, profile: site, store, sources: [source] }),
    /never scans/,
  );
  await assert.rejects(
    runXiangqiCorpusMining({ ...base, profile: site, sources: [store] }),
    /answers pikafish-test scan-test/,
  );
  await assert.rejects(
    runXiangqiCorpusMining({ ...base, profile: reserve }),
    /needs a result store/,
  );
});
