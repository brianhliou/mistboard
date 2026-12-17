import assert from 'node:assert/strict';
import test from 'node:test';
import { fsfUciToXiangqiSquares, type XiangqiMove } from '@mistboard/game';
import type { StoredPlyEval } from './persistence-game-analysis.js';
import {
  buildBroadcastAnalysisIndex,
  type ChapterAnalysisDeps,
  planChapterAnalysis,
  runChapterAnalysis,
  xiangqiChapterLine,
} from './study-analysis.js';

const ENGINE = 'pikafish-xiangqi-analysis@5';
const LINE = ['h3e3', 'h10g8', 'h1g3', 'i10h10', 'i1h1'];

function tree(ucis: readonly string[], rootFen?: string): unknown {
  let node: { uci?: string; children: unknown[] } = { children: [] };
  const root = node;
  for (const uci of ucis) {
    const child = { uci, children: [] as unknown[] };
    node.children.push(child);
    node = child;
  }
  return { version: 1, root, ...(rootFen ? { rootFen } : {}) };
}

function chapter(
  root: unknown,
  extra: Partial<{ variant: string; practice: boolean; gamebook: boolean }> = {},
) {
  return {
    chapterId: 'ch1',
    variant: extra.variant ?? 'xiangqi',
    root,
    practice: extra.practice ?? false,
    gamebook: extra.gamebook ?? false,
  };
}

const moves = (ucis: readonly string[]): XiangqiMove[] =>
  ucis.map((uci) => fsfUciToXiangqiSquares(uci) as XiangqiMove);

const evals = (count: number): StoredPlyEval[] =>
  Array.from({ length: count }, (_, ply) => ({ ply, cp: 20 - ply, mate: null, best: null }));

test('the chapter line stops at the first move the kernel refuses', () => {
  // b10c8 after h3e3 is fine; a1a5 (a chariot through its own soldier) is not.
  const { ucis, moves: played } = xiangqiChapterLine(tree(['h3e3', 'b10c8', 'a1a5', 'h1g3']));
  assert.deepEqual(ucis, ['h3e3', 'b10c8']);
  assert.equal(played.length, 2);
  assert.deepEqual(xiangqiChapterLine(tree(LINE), 3).ucis, LINE.slice(0, 3));
});

test('only xiangqi chapters with a readable start and moves are planned', () => {
  const opts = { engineId: ENGINE };
  assert.deepEqual(planChapterAnalysis(chapter(tree(LINE), { variant: 'jungle' }), null, opts), {
    kind: 'skip',
    reason: 'variant jungle',
  });
  assert.equal(
    planChapterAnalysis(chapter(tree(LINE), { practice: true }), null, opts).kind,
    'skip',
  );
  assert.equal(
    planChapterAnalysis(chapter(tree(LINE), { gamebook: true }), null, opts).kind,
    'skip',
  );
  // Facing generals with Red to move: not a position, so not the board the
  // reader sees (the study board falls back to the standard start).
  assert.deepEqual(
    planChapterAnalysis(chapter(tree(LINE, '4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1')), null, opts),
    { kind: 'skip', reason: 'unreadable set-up position' },
  );
  assert.deepEqual(planChapterAnalysis(chapter(tree([])), null, opts), {
    kind: 'skip',
    reason: 'no moves',
  });
  const plan = planChapterAnalysis(chapter(tree(LINE)), null, opts);
  assert.equal(plan.kind, 'run');
  assert.deepEqual(plan.kind === 'run' && plan.ucis, LINE);
});

test('a stored analysis of the same line is current; an edited line re-runs', () => {
  const stored = { engineId: ENGINE, rootFen: null, moves: LINE };
  assert.deepEqual(planChapterAnalysis(chapter(tree(LINE)), stored, { engineId: ENGINE }), {
    kind: 'current',
    plies: LINE.length,
  });
  const edited = [...LINE.slice(0, 2), 'b1c3'];
  const plan = planChapterAnalysis(chapter(tree(edited)), stored, { engineId: ENGINE });
  assert.equal(plan.kind, 'run');
  assert.equal(plan.kind === 'run' && plan.replaces, true);
  // A longer mainline (moves added) re-runs too, and so does a new engine id.
  assert.equal(
    planChapterAnalysis(chapter(tree([...LINE, 'a10a9'])), stored, { engineId: ENGINE }).kind,
    'run',
  );
  assert.equal(
    planChapterAnalysis(chapter(tree(LINE)), stored, { engineId: 'pikafish-xiangqi-analysis@6' })
      .kind,
    'run',
  );
  assert.equal(
    planChapterAnalysis(chapter(tree(LINE)), stored, { engineId: ENGINE, force: true }).kind,
    'run',
  );
});

test('a chapter that is a broadcast game copies its stored evals', async () => {
  const index = buildBroadcastAnalysisIndex([
    { id: 'other', moves: moves(['b3e3', 'h10g8']) },
    { id: 'longer', moves: moves([...LINE, 'a10a9']) },
    { id: 'exact', moves: moves(LINE) },
  ]);
  assert.equal(index.find(LINE), 'exact');
  // A shorter chapter (an opening cut from the game) is served by any board
  // that starts with it: those positions are the same positions.
  assert.ok(['longer', 'exact'].includes(index.find(LINE.slice(0, 2)) ?? ''));
  assert.equal(index.find(['b1c3']), null);

  const plan = planChapterAnalysis(chapter(tree(LINE)), null, {
    engineId: ENGINE,
    broadcasts: index,
  });
  assert.deepEqual(plan, { kind: 'reuse', boardId: 'exact', ucis: LINE, replaces: false });

  const saved: unknown[] = [];
  const deps: ChapterAnalysisDeps = {
    engineId: ENGINE,
    depth: 12,
    analyse: () => Promise.reject(new Error('must not run the engine')),
    broadcastPlies: async (boardId) => (boardId === 'exact' ? evals(LINE.length + 3) : null),
    save: async (record) => {
      saved.push(record);
    },
  };
  assert.equal(plan.kind, 'reuse');
  if (plan.kind !== 'reuse') return;
  const result = await runChapterAnalysis('ch1', plan, deps);
  assert.deepEqual(result, { plies: LINE.length, source: 'broadcast:exact' });
  const record = saved[0] as { plies: StoredPlyEval[]; moves: string[]; source: string };
  // Cut to the chapter: positions 0..5, nothing from the board's later moves.
  assert.deepEqual(
    record.plies.map((entry) => entry.ply),
    [0, 1, 2, 3, 4, 5],
  );
  assert.deepEqual(record.moves, LINE);
});

test('an engine run stores the line it ran on; an all-null sweep is refused', async () => {
  const plan = planChapterAnalysis(chapter(tree(LINE)), null, { engineId: ENGINE });
  assert.equal(plan.kind, 'run');
  if (plan.kind !== 'run') return;
  const saved: Array<{ moves: readonly string[]; source: string; rootFen: string | null }> = [];
  const deps: ChapterAnalysisDeps = {
    engineId: ENGINE,
    depth: 12,
    analyse: async (played) => ({ engineId: ENGINE, depth: 12, plies: evals(played.length + 1) }),
    broadcastPlies: async () => null,
    save: async (record) => {
      saved.push(record);
    },
  };
  assert.deepEqual(await runChapterAnalysis('ch1', plan, deps), {
    plies: LINE.length,
    source: 'engine',
  });
  assert.deepEqual(saved[0]?.moves, LINE);
  assert.equal(saved[0]?.rootFen, null);

  const silent: ChapterAnalysisDeps = {
    ...deps,
    analyse: async (played) => ({
      engineId: ENGINE,
      depth: 12,
      plies: Array.from({ length: played.length + 1 }, (_, ply) => ({
        ply,
        cp: null,
        mate: null,
        best: null,
      })),
    }),
  };
  await assert.rejects(runChapterAnalysis('ch1', plan, silent), /no scores/);
  assert.equal(saved.length, 1);
});

// A set-up chapter (a hand-set middlegame), in the tree's own spelling (ranks
// 1-10). The engine line a3a4 c6c3 a4a5 c5c4 c2a3 c3b3 in engine UCI.
const SETUP_FEN = '1r2kab2/4a4/2n1b1c2/p1c1p3p/2p6/5NP2/P1P1P3P/2N1BC3/9/R2AKAB2 w';
const SETUP_LINE = ['a4a5', 'c7c4', 'a5a6', 'c6c5', 'c3a4', 'c4b4'];
// The same game one move in, Black to move.
const SETUP_FEN_BLACK = '1r2kab2/4a4/2n1b1c2/p1c1p3p/2p6/P4NP2/2P1P3P/2N1BC3/9/R2AKAB2 b';

test('a set-up chapter runs from its FEN, and is current only against the same FEN', () => {
  const opts = { engineId: ENGINE };
  const plan = planChapterAnalysis(chapter(tree(SETUP_LINE, SETUP_FEN)), null, opts);
  assert.equal(plan.kind, 'run');
  if (plan.kind !== 'run') return;
  // Every move replays from the FEN (from the standard start a4a5 would be
  // the first move of a different game, and c7c4 would not be legal).
  assert.deepEqual(plan.ucis, SETUP_LINE);
  assert.equal(plan.rootFen, SETUP_FEN);
  assert.equal(plan.start?.status.type === 'playing' && plan.start.status.turn, 'red');

  const black = planChapterAnalysis(
    chapter(tree(SETUP_LINE.slice(1), SETUP_FEN_BLACK)),
    null,
    opts,
  );
  assert.equal(black.kind, 'run');
  assert.equal(
    black.kind === 'run' && black.start?.status.type === 'playing' && black.start.status.turn,
    'black',
  );

  const stored = { engineId: ENGINE, rootFen: SETUP_FEN, moves: SETUP_LINE };
  assert.deepEqual(planChapterAnalysis(chapter(tree(SETUP_LINE, SETUP_FEN)), stored, opts), {
    kind: 'current',
    plies: SETUP_LINE.length,
  });
  // The same moves stored from the standard start (or another FEN) are other
  // positions: re-run, never current.
  assert.equal(
    planChapterAnalysis(chapter(tree(SETUP_LINE, SETUP_FEN)), { ...stored, rootFen: null }, opts)
      .kind,
    'run',
  );
  assert.equal(
    planChapterAnalysis(
      chapter(tree(SETUP_LINE, SETUP_FEN)),
      { ...stored, rootFen: SETUP_FEN_BLACK },
      opts,
    ).kind,
    'run',
  );
  // And a standard-start chapter is not current against a set-up row of the
  // same moves.
  assert.equal(
    planChapterAnalysis(
      chapter(tree(LINE)),
      { engineId: ENGINE, rootFen: SETUP_FEN, moves: LINE },
      opts,
    ).kind,
    'run',
  );
});

test('a set-up chapter never copies a broadcast game with the same moves', () => {
  // Broadcasts start from the standard start and the index is keyed by moves
  // alone. A chapter whose FEN is the standard start spelled out replays LINE
  // legally and the index knows those moves; it still runs, from its FEN.
  const index = buildBroadcastAnalysisIndex([{ id: 'exact', moves: moves(LINE) }]);
  const standardFen = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';
  const plan = planChapterAnalysis(chapter(tree(LINE, standardFen)), null, {
    engineId: ENGINE,
    broadcasts: index,
  });
  assert.equal(plan.kind, 'run');
  assert.equal(plan.kind === 'run' && plan.rootFen, standardFen);
});

test('a set-up run hands the engine its start and stores its FEN', async () => {
  const plan = planChapterAnalysis(chapter(tree(SETUP_LINE.slice(1), SETUP_FEN_BLACK)), null, {
    engineId: ENGINE,
  });
  assert.equal(plan.kind, 'run');
  if (plan.kind !== 'run') return;
  const starts: Array<string | null> = [];
  const saved: Array<{ rootFen: string | null; moves: readonly string[] }> = [];
  const deps: ChapterAnalysisDeps = {
    engineId: ENGINE,
    depth: 12,
    analyse: async (played, start) => {
      starts.push(start?.status.type === 'playing' ? start.status.turn : null);
      return { engineId: ENGINE, depth: 12, plies: evals(played.length + 1) };
    },
    broadcastPlies: async () => null,
    save: async (record) => {
      saved.push(record);
    },
  };
  await runChapterAnalysis('ch1', plan, deps);
  assert.deepEqual(starts, ['black']);
  assert.equal(saved[0]?.rootFen, SETUP_FEN_BLACK);
  assert.deepEqual(saved[0]?.moves, SETUP_LINE.slice(1));
});

// A Banqi chapter made from a finished site game (study-from-game.ts writes
// the game's address into `site`). The dealt root and flip/move tokens are
// opaque to the planner: it compares them with the game's own spelling.
const BANQI_ROOT = 'XXXXXXXX/XXXXXXXX/XXXXXXXX/XXXXXXXX - G1A2E2R2H2C2S5g1a2e2r2h2c2s5 0 1 deal';
const BANQI_LINE = ['e2e2', 'd3d3', 'e2e3', 'c1c1', 'd3c3', 'b4b4'];
const BANQI_ENGINE = 'misty-banqi-analysis@test';
const SITE = { site: 'https://mistboard.com/banqi/game/bq_0123-abcd' };

function banqiChapter(root: unknown, tags: Record<string, unknown> = SITE) {
  return { ...chapter(root, { variant: 'banqi' }), tags };
}

test('a Banqi chapter is planned only when its site tag names a Banqi game', () => {
  const opts = { engineId: ENGINE, gameEngineIds: { banqi: BANQI_ENGINE } };
  assert.deepEqual(
    planChapterAnalysis(banqiChapter(tree(BANQI_LINE, BANQI_ROOT), {}), null, opts),
    {
      kind: 'skip',
      reason: 'not made from a site game',
    },
  );
  assert.equal(
    planChapterAnalysis(
      banqiChapter(tree(BANQI_LINE, BANQI_ROOT), { site: 'https://mistboard.com/jieqi/game/jq_1' }),
      null,
      opts,
    ).kind,
    'skip',
  );
  assert.deepEqual(planChapterAnalysis(banqiChapter(tree(BANQI_LINE, BANQI_ROOT)), null, opts), {
    kind: 'game',
    variant: 'banqi',
    roomId: 'bq_0123-abcd',
    ucis: BANQI_LINE,
    rootFen: BANQI_ROOT,
    replaces: false,
  });
  // A stored copy of a prefix the mainline still begins with is current; one
  // the mainline has left is copied again.
  const stored = { engineId: BANQI_ENGINE, rootFen: BANQI_ROOT, moves: BANQI_LINE.slice(0, 3) };
  assert.deepEqual(planChapterAnalysis(banqiChapter(tree(BANQI_LINE, BANQI_ROOT)), stored, opts), {
    kind: 'current',
    plies: 3,
  });
  const edited = [BANQI_LINE[0]!, 'a1a1', ...BANQI_LINE.slice(2)];
  assert.equal(
    planChapterAnalysis(banqiChapter(tree(edited, BANQI_ROOT)), stored, opts).kind,
    'game',
  );
});

test('a Banqi chapter copies its game analysis and flip decisions only while it follows the game', async () => {
  // The chapter follows the game for three moves, then plays its own fourth.
  const line = [...BANQI_LINE.slice(0, 3), 'a1a1', 'a1a2'];
  const plan = planChapterAnalysis(banqiChapter(tree(line, BANQI_ROOT)), null, {
    engineId: ENGINE,
    gameEngineIds: { banqi: BANQI_ENGINE },
  });
  assert.equal(plan.kind, 'game');
  if (plan.kind !== 'game') return;
  const decision = (ply: number) => ({
    ply,
    mover: 'red' as const,
    bestWin: 55,
    playedWin: 50,
    realizedWin: 61,
    playedRank: 2,
    candidates: [{ move: 'a0a0', win: 55 }],
  });
  const saved: Array<{ plies: StoredPlyEval[]; moves: string[]; source: string }> = [];
  const savedDecisions: Array<{ decisions: { ply: number }[]; source: string }> = [];
  const deps: ChapterAnalysisDeps = {
    engineId: ENGINE,
    depth: 12,
    analyse: () => Promise.reject(new Error('must not run the engine')),
    broadcastPlies: () => Promise.reject(new Error('not a broadcast')),
    sourceGame: async (variant, roomId) =>
      variant === 'banqi' && roomId === 'bq_0123-abcd'
        ? {
            rootFen: BANQI_ROOT,
            moves: BANQI_LINE,
            engineId: BANQI_ENGINE,
            depth: 12,
            plies: evals(BANQI_LINE.length + 1),
            decisions: { engineId: 'decisions@test', rows: [1, 2, 4, 6].map(decision) },
          }
        : null,
    save: async (record) => {
      saved.push(record as never);
    },
    saveDecisions: async (record) => {
      savedDecisions.push(record as never);
    },
  };
  assert.deepEqual(await runChapterAnalysis('ch1', plan, deps), {
    plies: 3,
    source: 'game:bq_0123-abcd',
  });
  // Positions 0..3 are the game's; the chapter's own moves get no grades.
  assert.deepEqual(
    saved[0]!.plies.map((entry) => entry.ply),
    [0, 1, 2, 3],
  );
  assert.deepEqual(saved[0]!.moves, BANQI_LINE.slice(0, 3));
  assert.deepEqual(
    savedDecisions[0]!.decisions.map((entry) => entry.ply),
    [1, 2],
  );

  // A game that is not finished (or has no stored analysis) gives nothing.
  saved.length = 0;
  await assert.rejects(
    runChapterAnalysis('ch1', plan, { ...deps, sourceGame: async () => null }),
    /not a finished game/,
  );
  // A chapter from another deal shares no position with the game.
  await assert.rejects(
    runChapterAnalysis('ch1', { ...plan, rootFen: `${BANQI_ROOT}x` }, deps),
    /does not follow/,
  );
  assert.equal(saved.length, 0);
});
