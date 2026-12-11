import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  applyStandardXiangqiMove,
  createInitialXiangqiState,
  getStandardXiangqiLegalMoves,
  makeXiangqiPuzzleInitial,
  readXiangqiPositionOnlyPuzzle,
  standardXiangqiEngineFen,
  type XiangqiMove,
  xiangqiMoveToPikafishUci,
} from '../../packages/game/src/index.ts';
import {
  assembleMinedXiangqiPuzzle,
  XIANGQI_SOLVER_GATE_DEFAULTS,
} from '../../packages/game/src/puzzles-xiangqi-mining.ts';
import type { XiangqiGameState } from '../../packages/game/src/variants-xiangqi.ts';
import { parseXiangqiScoredLines } from './xiangqi-pikafish-uci.ts';
import { buildXiangqiPositionPacket } from './xiangqi-position-packet.ts';
import {
  buildDefenceProvedLine,
  buildGatedLine,
  dhtmlxqMeta,
  loadJsonGames,
  mineXiangqiPuzzleGame,
  XIANGQI_TRIMMED_ADVANTAGE_MIN_MATERIAL_SHARE,
  type XiangqiPuzzleMinerMetrics,
  type XiangqiPuzzleMinerOptions,
  xiangqiAdvantageLineEndAtMaterial,
} from './xiangqi-puzzle-miner.ts';

test('DPXQ packet creation derives one captured setup move from the local game before auditing', async () => {
  const id = 'xq-mined-dpxq-packet-2';
  const moves: XiangqiMove[] = [
    { from: 'h3', to: 'h10' },
    { from: 'i10', to: 'h10' },
    { from: 'b3', to: 'b10' },
    { from: 'a7', to: 'a6' },
    { from: 'b10', to: 'd10' },
  ];
  let state = createInitialXiangqiState(id);
  for (const move of moves.slice(0, 2)) state = applyStandardXiangqiMove(state, move);
  const puzzle = readXiangqiPositionOnlyPuzzle({
    id,
    variant: 'xiangqi',
    title: 'Red winning advantage',
    initial: {
      id,
      board: state.board,
      status: state.status,
      moveNumber: 1,
      progressClock: 0,
      positionCounts: {},
      progressClockLimit: 60,
    },
    solution: moves.slice(2),
    goal: { type: 'winning-advantage', winner: 'red', centipawns: 1000 },
    themes: ['winning', 'winning-material'],
    credit: {
      name: 'DPXQ',
      event: 'Fixture',
      red: 'Red',
      black: 'Black',
      url: 'http://www.dpxq.com/hldcg/search/view_m_1.html',
    },
  });
  const positions = new Map<string, { state: XiangqiGameState; best: XiangqiMove }>();
  let current = puzzle.initial;
  for (const [ply, move] of puzzle.solution.entries()) {
    if (ply % 2 === 0)
      positions.set(standardXiangqiEngineFen(current), { state: current, best: move });
    current = applyStandardXiangqiMove(current, move);
  }
  const engine = {
    newGame: async () => {},
    analyzeFen: async (fen: string) => {
      const position = positions.get(fen)!;
      assert.ok(position);
      const other = getStandardXiangqiLegalMoves(position.state)
        .filter((m) => m.from !== position.best.from || m.to !== position.best.to)
        .slice(0, 2);
      return [position.best, ...other].map((m, i) => ({
        rank: i + 1,
        score: { cp: i === 0 ? 1000 : -100 * i, mate: null },
        depth: 30,
        pvUci: [xiangqiMoveToPikafishUci(m)],
      }));
    },
  };
  const input = {
    puzzles: [puzzle],
    games: [{ id: 'dpxq-packet', moves }],
    reviewNote: 'Fixture review',
    engine,
  };
  const packet = await buildXiangqiPositionPacket(input);
  const emitted = packet.items[0]!.puzzle;
  assert.deepEqual(emitted.setupMove, {
    from: 'i10',
    to: 'h10',
    captured: { color: 'red', role: 'cannon' },
  });
  assert.deepEqual(emitted.initial.lastMove, moves[1]);
  assert.equal(puzzle.initial.lastMove, undefined);
  assert.doesNotMatch(JSON.stringify(packet), /sourceGame|history|moveLog/);
  assert.equal(JSON.stringify(packet).includes(JSON.stringify(moves[0])), false);
  await assert.rejects(buildXiangqiPositionPacket({ ...input, games: [] }), /Missing local/);
});

const initial: XiangqiGameState = {
  id: 'miner-endpoint',
  moveNumber: 1,
  progressClock: 0,
  positionCounts: {},
  status: { type: 'playing', turn: 'red' },
  board: {
    d1: { color: 'red', role: 'general' },
    a1: { color: 'red', role: 'chariot' },
    e10: { color: 'black', role: 'general' },
    a5: { color: 'black', role: 'horse' },
    a8: { color: 'black', role: 'cannon' },
  },
};
const options = (maxSolutionPlies = 3) =>
  ({
    ...XIANGQI_SOLVER_GATE_DEFAULTS,
    verifyNodes: 25_000_000,
    verifyDepth: 0,
    maxSolutionPlies,
    quietKey: false,
  }) as XiangqiPuzzleMinerOptions;
function fake(mode: 'normal' | 'near-tie' | 'illegal' | 'unfinished-mate' | 'ambiguous-followup') {
  let calls = 0;
  return {
    newGame: async () => {},
    analyzeFen: async (_fen: string, _limits: unknown, ranks: number) => {
      if (ranks === 1)
        return parseXiangqiScoredLines(['info depth 30 multipv 1 score cp -600 pv e9e8'], 1);
      const ply = Math.floor(calls++ / 2) * 2;
      const best = mode === 'unfinished-mate' ? 'mate 2' : 'cp 600';
      const second = mode === 'near-tie' || (mode === 'ambiguous-followup' && ply > 0) ? 550 : -400;
      const token = mode === 'illegal' ? 'a0b1' : ply === 0 ? 'a0a4' : 'a4a7';
      return parseXiangqiScoredLines(
        [
          `info depth 30 multipv 1 score ${best} pv ${token}`,
          `info depth 30 multipv 2 score cp ${second} pv ${ply === 0 ? 'a0b0' : 'a4b4'}`,
          `info depth 30 multipv 3 score cp -500 pv ${ply === 0 ? 'a0a1' : 'a4a5'}`,
        ],
        3,
      );
    },
  };
}
function assemble(
  built: Extract<Awaited<ReturnType<typeof buildGatedLine>>, { ok: true }>,
  minSolutionPlies: number,
) {
  return assembleMinedXiangqiPuzzle(
    {
      gameId: 'fixture',
      blunderPly: 1,
      postBlunderState: initial,
      pv: built.pv,
      verifyScore: built.verifyScore,
      swingCp: 600,
    },
    { maxSolutionPlies: 3, minSolutionPlies, floorAfterTrim: true },
  );
}

test('a short verified key remains offline when it misses the final length floor', async () => {
  const built = await buildGatedLine(fake('normal'), initial, options(1));
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.deepEqual(assemble(built, 3), { ok: false, reason: 'too-short' });
  assert.equal(assemble(built, 1).ok, true);
});

test('a near-tie root is rejected by the shared multi-budget verifier', async () => {
  const built = await buildGatedLine(fake('near-tie'), initial, options());
  assert.equal(built.ok, false);
  if (built.ok) return;
  assert.equal(built.reason, 'near-tie');
});

test('an illegal engine continuation cannot produce a mined puzzle', async () => {
  const built = await buildGatedLine(fake('illegal'), initial, options());
  assert.equal(built.ok, false);
  if (built.ok) return;
  assert.equal(built.reason, 'illegal-engine-pv');
});

test('an engine mate score without a forced board mate is rejected before assembly', async () => {
  const built = await buildGatedLine(fake('unfinished-mate'), initial, options(1));
  assert.equal(built.ok, false);
  if (built.ok) return;
  assert.equal(built.reason, 'mate-goal-not-forced');
});

test('a complete uniquely verified material payoff remains mineable', async () => {
  const built = await buildGatedLine(fake('normal'), initial, options());
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.equal(built.pv.length, 3);
  const result = assemble(built, 3);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.puzzle.solution.length, 3);
});

test('an ambiguous follow-up cannot publish only its earlier preparation capture', async () => {
  const built = await buildGatedLine(fake('ambiguous-followup'), initial, options());
  assert.equal(built.ok, false);
  if (built.ok) return;
  assert.equal(built.reason, 'followup-not-unique');
});

// Decided 2026-12-03: an advantage puzzle ends once the material is won (the
// lichess rule). The v4 line builder, given a later solver turn with more than
// one good move, ends the line at the solver's last capture before it, if
// that is still three plies and nets most of the root advantage.
const sq = (text: string): XiangqiMove => {
  const [from, to] = text.split('-') as [XiangqiMove['from'], XiangqiMove['to']];
  return { from, to };
};
const position = (id: string, board: XiangqiGameState['board']): XiangqiGameState => ({
  id,
  moveNumber: 1,
  progressClock: 0,
  positionCounts: {},
  status: { type: 'playing', turn: 'red' },
  board,
});
/** Red chariot wins the a6 piece, then shuffles; Black's general steps. Red is
 * up 0.5 before the line on board A (chariot 9 against horse 4 and cannon
 * 4.5). */
const boardA = () =>
  position('material-end-a', {
    d1: { color: 'red', role: 'general' },
    a1: { color: 'red', role: 'chariot' },
    e10: { color: 'black', role: 'general' },
    a6: { color: 'black', role: 'horse' },
    i10: { color: 'black', role: 'cannon' },
  });
/** Planted: the a6 piece is a soldier (1), and the horse that carries the
 * advantage sits on b7, won only at the ambiguous turn. Red is down 0.5. */
const boardB = () =>
  position('material-end-b', {
    d1: { color: 'red', role: 'general' },
    a1: { color: 'red', role: 'chariot' },
    e10: { color: 'black', role: 'general' },
    a6: { color: 'black', role: 'soldier' },
    b7: { color: 'black', role: 'horse' },
    i10: { color: 'black', role: 'cannon' },
  });
const LINE_A = ['a1-a2', 'e10-e9', 'a2-a6', 'e9-e10', 'a6-b6', 'e10-e9', 'b6-b7'].map(sq);
/**
 * An engine scripted on the line: at each solver ply the line's move scores
 * +600 and two other legal moves score -400 and -500, except at
 * `ambiguousPly`, where the runner-up scores +580 (more than one good move).
 * Defender plies answer with the line's move.
 */
function lineEngine(state: XiangqiGameState, line: XiangqiMove[], ambiguousPly: number) {
  const at = new Map<string, { state: XiangqiGameState; ply: number }>();
  let cur = makeXiangqiPuzzleInitial(state, state.id);
  for (const [ply, move] of line.entries()) {
    at.set(standardXiangqiEngineFen(cur), { state: cur, ply });
    cur = applyStandardXiangqiMove(cur, move);
  }
  const token = (m: XiangqiMove) => xiangqiMoveToPikafishUci(m);
  return {
    newGame: async () => {},
    analyzeFen: async (fen: string, _limits: unknown, ranks: number) => {
      const here = at.get(fen);
      assert.ok(here, `unscripted position ${fen}`);
      const move = line[here.ply]!;
      if (here.ply % 2 === 1)
        return parseXiangqiScoredLines(
          [`info depth 30 multipv 1 score cp -600 pv ${token(move)}`],
          1,
        );
      const others = getStandardXiangqiLegalMoves(here.state)
        .filter((m) => m.from !== move.from || m.to !== move.to)
        .slice(0, 2);
      const second = here.ply === ambiguousPly ? 580 : -400;
      return parseXiangqiScoredLines(
        [
          `info depth 30 multipv 1 score cp 600 pv ${token(move)}`,
          `info depth 30 multipv 2 score cp ${second} pv ${token(others[0]!)}`,
          `info depth 30 multipv 3 score cp -500 pv ${token(others[1]!)}`,
        ],
        ranks,
      );
    },
  };
}
const v4Options = (materialEnd = true) =>
  ({
    ...options(29),
    maxAdvantageSolutionPlies: 7,
    minSolutionPlies: 3,
    ...(materialEnd
      ? {
          advantageEndsAtMaterial: {
            minMaterialShare: XIANGQI_TRIMMED_ADVANTAGE_MIN_MATERIAL_SHARE,
          },
        }
      : {}),
  }) as XiangqiPuzzleMinerOptions;

test('v4: a line ambiguous at a later solver ply after a clean capture is kept, trimmed to the capture', async () => {
  const built = await buildDefenceProvedLine(
    lineEngine(boardA(), LINE_A, 6),
    boardA(),
    v4Options(),
  );
  assert.equal(built.ok, true, !built.ok ? built.reason : '');
  if (!built.ok) return;
  assert.deepEqual(built.pv, LINE_A.slice(0, 3));
  // Horse won (400) against the 0.6 x (600 - 50) = 330 it had to reach.
  assert.deepEqual(built.materialEnd, {
    ambiguousPly: 6,
    ambiguousReason: 'insufficient-separation',
    netCp: 400,
    neededCp: 330,
  });
  assert.equal(built.verifyScore.scoreCp, 600);
});

test('v4 without the material end (v3) still rejects the same line as followup-not-unique', async () => {
  const built = await buildDefenceProvedLine(
    lineEngine(boardA(), LINE_A, 6),
    boardA(),
    v4Options(false),
  );
  assert.equal(built.ok, false);
  assert.equal(!built.ok && built.reason, 'followup-not-unique');
});

test('planted: a small grab kept while the advantage came from a later piece win is trimmed-material-short', async () => {
  // The kept line wins a soldier (100); the +600 came from the horse taken at
  // the ambiguous turn. Needed: 0.6 x (600 + 50) = 390.
  const built = await buildDefenceProvedLine(
    lineEngine(boardB(), LINE_A, 6),
    boardB(),
    v4Options(),
  );
  assert.equal(built.ok, false, 'the material guard must refuse the soldier grab');
  assert.equal(!built.ok && built.reason, 'trimmed-material-short');
  const end = xiangqiAdvantageLineEndAtMaterial(
    makeXiangqiPuzzleInitial(boardB(), 'material-end-b'),
    LINE_A.slice(0, 6),
    600,
    3,
    XIANGQI_TRIMMED_ADVANTAGE_MIN_MATERIAL_SHARE,
  );
  assert.deepEqual(end, { ok: false, reason: 'trimmed-material-short', netCp: 100, neededCp: 390 });
});

test('v4: a trim that leaves fewer than the minimum plies still rejects as followup-not-unique', async () => {
  // Ambiguous at the capture itself: what is left before it is one quiet ply.
  const built = await buildDefenceProvedLine(
    lineEngine(boardA(), LINE_A, 2),
    boardA(),
    v4Options(),
  );
  assert.equal(built.ok, false);
  assert.equal(!built.ok && built.reason, 'followup-not-unique');
});

test('the material end counts the reply to the last kept move, so a recapture nets nothing', () => {
  // Board A with a black chariot on a10 guarding a6: a2xa6 is met by a10xa6.
  const board = { ...boardA().board, a10: { color: 'black' as const, role: 'chariot' as const } };
  const initial = makeXiangqiPuzzleInitial(position('material-end-c', board), 'material-end-c');
  const line = ['a1-a2', 'e10-e9', 'a2-a6', 'a10-a6'].map(sq);
  const end = xiangqiAdvantageLineEndAtMaterial(initial, line, 600, 3, 0.6);
  assert.equal(end.ok, false);
  assert.equal(!end.ok && end.reason, 'trimmed-material-short');
  assert.equal(!end.ok && end.netCp, -500);
});

test('DhtmlXQ metadata carries the archive page the source credit needs (#712)', () => {
  const raw = [
    '[DhtmlXQ_title]Title only[/DhtmlXQ_title]',
    '[DhtmlXQ_date]1987.5.3[/DhtmlXQ_date]',
    '[DhtmlXQ_result]黑胜[/DhtmlXQ_result]',
    '[DhtmlXQ_red]R[/DhtmlXQ_red]',
    '[DhtmlXQ_black]B[/DhtmlXQ_black]',
    '[DhtmlXQ_source_url]http://www.dpxq.com/hldcg/search/view_m_7.html[/DhtmlXQ_source_url]',
  ].join('\n');
  assert.deepEqual(dhtmlxqMeta(raw, 'view_m_7', 'dpxq-archive-test'), {
    event: 'Title only',
    playedOn: '1987-05-03',
    result: '0-1',
    redName: 'R',
    blackName: 'B',
    sourceSlug: 'dpxq-archive-test',
    sourceUrl: 'http://www.dpxq.com/hldcg/search/view_m_7.html',
    sourceGameId: 'view_m_7',
  });
});

test('a JSON games export loads in order, skips short games and honours offset and limit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xq-miner-json-'));
  const file = join(dir, 'games.json');
  const moves = (n: number) => Array.from({ length: n }, () => 'h3e3');
  writeFileSync(
    file,
    JSON.stringify({
      games: [
        { id: 'a', moves: moves(30) },
        { id: 'short', moves: moves(5) },
        { id: 'b', moves: moves(30), meta: { sourceSlug: 'elephantchess-pvp' } },
        { id: 'c', moves: moves(30) },
      ],
    }),
  );
  const games = loadJsonGames({ gamesFile: file, plyMin: 20, seed: 0, offset: 1, limit: 1 });
  assert.deepEqual(
    games.map((game) => [game.id, game.meta?.sourceSlug]),
    [['b', 'elephantchess-pvp']],
  );
});

test('the mining path retains verified short candidates through its offline hook only', async () => {
  const retained: unknown[] = [];
  const metrics = {
    gamesRequested: 1,
    gamesLoaded: 1,
    gamesScanned: 0,
    gamesFailed: 0,
    gamesIllegalReplay: 0,
    positionsEvaluated: 0,
    verifyEvals: 0,
    candidates: 0,
    verified: 0,
    rejects: {},
    themes: {},
  } as XiangqiPuzzleMinerMetrics;
  const records = await mineXiangqiPuzzleGame(
    {
      newGame: async () => {},
      analyzeMoves: async (moves) => [
        { rank: 1, score: { cp: moves.length === 2 ? 600 : 0, mate: null }, pvUci: ['h2e2'] },
      ],
      analyzeFen: async () =>
        parseXiangqiScoredLines(
          [
            'info depth 30 multipv 1 score cp 600 pv e2e6',
            'info depth 30 multipv 2 score cp -300 pv h0g2',
            'info depth 30 multipv 3 score cp -400 pv a0a1',
          ],
          3,
        ),
    },
    {
      id: 'fixture',
      moves: [
        { from: 'h3', to: 'e3' },
        { from: 'h10', to: 'g8' },
      ],
    },
    {
      ...options(1),
      minSolutionPlies: 3,
      floorAfterTrim: true,
      minPly: 0,
      scanNodes: 100,
      swingCp: 199,
      winCp: 199,
      decidedCp: 635,
      perGame: 3,
    },
    metrics,
    new Set(),
    {
      shortCandidateVerified: async (record) => {
        retained.push(record);
      },
    },
  );
  assert.deepEqual(records, []);
  assert.equal(retained.length, 1);
  assert.equal(metrics.verified, 0);
  assert.deepEqual(metrics.rejects, { 'too-short': 1 });
});

test('verification starts with fresh puzzle history rather than the source-game clock', async () => {
  const engine = fake('normal');
  const seen: string[] = [];
  const result = await buildGatedLine(
    {
      newGame: engine.newGame,
      analyzeFen: async (fen, limits, ranks) => {
        seen.push(fen);
        return engine.analyzeFen(fen, limits, ranks);
      },
    },
    { ...initial, progressClock: 59, positionCounts: { stale: 3 } },
    options(1),
  );
  assert.equal(result.ok, true);
  assert.ok(seen.length === 2 && seen.every((fen) => fen.endsWith(' - - 0 1')));
});
