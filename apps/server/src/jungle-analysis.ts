// Whole-game "Computer analysis" for Jungle (Dou Shou Qi): a fixed-strength eval of
// every ply, normalized to Red's POV, cached + coalesced. Mirrors the fortress analysis
// flow (routes/fortress-xiangqi-games.ts), but jungle is FEN-driven rather than
// `position startpos moves …`, so we reconstruct the board at each ply and evaluate the
// position directly.
//
// The backend is the strong `jungle-engine` Rust binary ONLY (no in-process fallback):
// we read its `info … score` via evaluateJungleFenNodes. There is deliberately no silent
// degradation to the TS PvE engine — if the binary is missing the caller fails closed and
// alerts (routes/jungle-games.ts), so a broken deploy surfaces instead of quietly serving
// a weaker eval. See jungleEngineBinaryAvailable() for the presence check.

import {
  applyJungleMove,
  createInitialJungleState,
  engineUciToJungleMove,
  isJungleLegalMove,
  type JungleColor,
  type JungleGameState,
  type JungleMove,
  jungleMoveToEngineUci,
  jungleRepSeedFens,
  moveJudgment,
  winPercent,
} from '@mistboard/game';
import { reportAnalysisJobProgress } from './analysis-job-progress.js';
import {
  type AnalysisProgressStore,
  liveAnalysisProgressStore,
  resolveCachedComputation,
} from './game-analysis-kernel.js';
import {
  isVacuousAnalysis,
  type SweepPlyEval,
  VacuousAnalysisError,
} from './game-analysis-sweep.js';
import { evaluateJungleFenNodes, JUNGLE_RUST_ENGINE_VERSION } from './jungle-engine.js';
import { jungleStateToEngineFen } from './jungle-fen.js';
import * as persistence from './persistence.js';

// Rust-path search budget. Node budget = CPU-independent strength, so the eval is
// reproducible across boxes (which keeps the cached series stable) and bounded in time
// and memory (the memory-crash guard: an analysis sweep can't run away).
const JUNGLE_ANALYSIS_NODES = 500_000;
const JUNGLE_ANALYSIS_MOVETIME_CAP_MS = 4_000;

// Nominal cache dimension. Jungle's real strength dial is nodes (Rust) / depth (TS),
// encoded in the engine id below; `depth` only has to be STABLE for the
// (room, engine, depth) cache key. Kept at the family default (12) for consistency.
export const JUNGLE_ANALYSIS_DEPTH = 12;

// Red-POV cp for a decisive finished position (no engine query is made there).
const TERMINAL_CP = 30_000;

// Cache engine id. Version-suffixed so an engine or config change invalidates stored
// evals. A single id: analysis is served only by the Rust engine (no fallback backend).
// Adding the better lines (2026-12-29) did NOT change it: every score is the same, so a
// game analysed before keeps its analysis and still shows its single better move.
export const JUNGLE_ANALYSIS_ENGINE_ID = `misty-jungle-analysis@${JUNGLE_RUST_ENGINE_VERSION}`;

export type JunglePositionEval = {
  /** Centipawns from RED's POV (positive = Red better); null when mate is set. */
  cp: number | null;
  /** Signed moves-to-mate from RED's POV; null otherwise. */
  mate: number | null;
  /** Best move in engine UCI ("d8d9"); already our coords (jungle has no promotions). */
  best: string | null;
};

/**
 * Evaluate a single PLAYING jungle position with the Rust engine, normalized to RED's
 * POV. The engine reports the score from the side-to-move POV; we flip it to Red when
 * Black is to move. Throws (via jungleEnginePath) when the binary is absent — callers
 * pre-check availability and fail closed.
 */
export async function evaluateJunglePosition(
  state: JungleGameState,
  repSeedFens: readonly string[] = [],
): Promise<JunglePositionEval> {
  const mover: JungleColor = state.status.type === 'playing' ? state.status.turn : 'red';
  const sign = mover === 'red' ? 1 : -1;
  const evaluation = await evaluateJungleFenNodes(jungleStateToEngineFen(state), {
    nodes: JUNGLE_ANALYSIS_NODES,
    movetimeCapMs: JUNGLE_ANALYSIS_MOVETIME_CAP_MS,
    repSeedFens,
  });
  return {
    cp: evaluation.cp == null ? null : evaluation.cp * sign,
    mate: evaluation.mate == null ? null : evaluation.mate * sign,
    best: evaluation.best,
  };
}

// Red-POV decisive eval for a finished position: the game is over, so the winner is
// known and no engine is queried (jungle's FEN builder + engines are only defined for
// live positions).
function terminalPlyEval(ply: number, state: JungleGameState): SweepPlyEval {
  if (state.status.type !== 'finished') return { ply, cp: 0, mate: null, best: null };
  const winner = state.status.winner;
  const cp = winner === 'red' ? TERMINAL_CP : winner === 'black' ? -TERMINAL_CP : 0;
  return { ply, cp, mate: null, best: null };
}

// ── The better lines ──────────────────────────────────────────────────────────────────
//
// The engine reports one move, not a line. So for the moves the review marks as an
// inaccuracy, a mistake or a blunder, the line is built here: from the position the move was played in, play the
// engine's best move, search again, and so on. Each step is the same search the sweep runs,
// so every move in the line is the engine's real choice in the position it is played in.

/** Moves in a finished better line, the sweep's own best move included. */
export const JUNGLE_LINE_PLIES = 10;
/** Most extra searches one game may cost. The worst moves get their lines first. */
export const JUNGLE_LINE_MAX_SEARCHES = 180;

/** The positions a marked move (inaccuracy, mistake, blunder) was played from, worst first. Graded exactly as the
 *  review grades (win chance given up), so the lines land on the moves it marks. */
export function jungleMistakePositions(
  moves: readonly JungleMove[],
  plies: readonly SweepPlyEval[],
): number[] {
  const found: { ply: number; loss: number }[] = [];
  moves.forEach((move, ply) => {
    const before = plies[ply];
    const after = plies[ply + 1];
    if (!before?.best || !after || before.best === jungleMoveToEngineUci(move)) return;
    const drop =
      winPercent(before.cp, before.mate, JUNGLE_ANALYSIS_ENGINE_ID) -
      winPercent(after.cp, after.mate, JUNGLE_ANALYSIS_ENGINE_ID);
    // Red plays the even positions; Red-POV win% falls on Red's mistakes and rises on Black's.
    const loss = ply % 2 === 0 ? drop : -drop;
    const judgment = moveJudgment(loss, 0);
    if (judgment) found.push({ ply, loss });
  });
  return found.sort((a, b) => b.loss - a.loss).map(({ ply }) => ply);
}

/**
 * The line from the last of `history` that opens with `best`, extended one search at a time.
 * `history` is every position of the game up to and including the one the line starts from:
 * each search is told which positions have already occurred twice, the game's and the line's
 * own, so the engine neither walks into a third repetition nor counts on one that is not
 * there. Stops at `maxPlies`, at the end of the game, or at a move the rules refuse.
 */
export async function extendJungleLine(
  history: readonly JungleGameState[],
  best: string,
  evaluate: (
    state: JungleGameState,
    repSeedFens?: readonly string[],
  ) => Promise<JunglePositionEval>,
  maxPlies: number = JUNGLE_LINE_PLIES,
): Promise<string[]> {
  const line: string[] = [];
  const states = [...history];
  let next: string | null = best;
  while (next) {
    const state = states[states.length - 1];
    const move = engineUciToJungleMove(next);
    if (!state || !move || !isJungleLegalMove(state, move)) break;
    line.push(next);
    const after = applyJungleMove(state, move);
    states.push(after);
    if (line.length >= maxPlies || after.status.type !== 'playing') break;
    next = (await evaluate(after, jungleRepSeedFens(states))).best;
  }
  return line;
}

export type JungleGameAnalysis = {
  engineId: string;
  depth: number;
  plies: SweepPlyEval[];
};

// The vacuous-sweep guard is shared across variants; re-export so existing importers
// (jungle-analysis.test.ts, routes/jungle-games.ts) keep resolving it from here.
export { isVacuousAnalysis, VacuousAnalysisError };

/**
 * Reconstruct every ply from the move list and evaluate it (Red POV). Ply 0 is the
 * initial position; ply k is the position after k moves. `evaluate` is injectable so
 * tests can drive the sweep without an engine. Reconstruction uses the same kernel
 * (createInitialJungleState + applyJungleMove) the live game did, so states — including
 * repetition/no-progress terminals — reproduce exactly. A second pass then gives each
 * move the review marks its better line (extendJungleLine).
 */
export async function analyzeJunglePostgame(
  moves: readonly JungleMove[],
  evaluate: (
    state: JungleGameState,
    repSeedFens?: readonly string[],
  ) => Promise<JunglePositionEval> = evaluateJunglePosition,
  progress?: AnalysisProgressStore<SweepPlyEval>,
): Promise<JungleGameAnalysis> {
  let state = createInitialJungleState('analysis');
  const states: JungleGameState[] = [state];
  for (const move of moves) {
    state = applyJungleMove(state, move);
    states.push(state);
  }
  // With a progress store the sweep checkpoints after every evaluated ply and
  // resumes from the last checkpoint (persist expensive output incrementally).
  const resumed = progress ? await progress.load() : null;
  const plies: SweepPlyEval[] = resumed ? [...resumed.items] : [];
  for (let ply = plies.length; ply < states.length; ply += 1) {
    const s = states[ply]!;
    if (s.status.type !== 'playing') {
      plies.push(terminalPlyEval(ply, s));
      continue;
    }
    const evaluation = await evaluate(s, jungleRepSeedFens(states.slice(0, ply + 1)));
    plies.push({ ply, cp: evaluation.cp, mate: evaluation.mate, best: evaluation.best });
    if (progress) await progress.save({ nextIndex: ply + 1, items: plies });
  }
  // The lines, checkpointed one by one like the sweep: a resumed run keeps the ones it has.
  // The waiting reader's count of positions grows by the searches planned here, so it
  // keeps moving instead of standing at its total.
  const mistakes = jungleMistakePositions(moves, plies);
  const perLine = JUNGLE_LINE_PLIES - 1;
  const planned = Math.min(mistakes.length, Math.floor(JUNGLE_LINE_MAX_SEARCHES / perLine));
  const report = (searches: number) =>
    reportAnalysisJobProgress({
      total: states.length + planned * perLine,
      completed: states.length + searches,
    });
  for (const [index, ply] of mistakes.slice(0, planned).entries()) {
    const entry = plies[ply]!;
    if (entry.pv || !entry.best) continue;
    let searches = index * perLine;
    report(searches);
    const pv = await extendJungleLine(states.slice(0, ply + 1), entry.best, async (at, seeds) => {
      const evaluation = await evaluate(at, seeds);
      searches += 1;
      report(searches);
      return evaluation;
    });
    if (pv.length === 0) continue;
    plies[ply] = { ...entry, pv };
    if (progress) await progress.save({ nextIndex: states.length, items: plies });
  }
  return { engineId: JUNGLE_ANALYSIS_ENGINE_ID, depth: JUNGLE_ANALYSIS_DEPTH, plies };
}

// ── Cache-first, coalesced resolution (mirrors resolveFortressXiangqiAnalysis) ─────

// Cache read/write, injectable for tests. Live impl reads/writes the variant-agnostic
// game_analysis table (no-ops when persistence is disabled).
export type JungleAnalysisCache = {
  get(roomId: string, engineId: string, depth: number): Promise<SweepPlyEval[] | null>;
  save(roomId: string, engineId: string, depth: number, plies: SweepPlyEval[]): Promise<void>;
};

const liveAnalysisCache: JungleAnalysisCache = {
  get: (roomId, engineId, depth) => persistence.getGameAnalysis(roomId, engineId, depth),
  save: (roomId, engineId, depth, plies) =>
    persistence.saveGameAnalysis(roomId, engineId, depth, plies),
};

/**
 * Cache-first, coalesced whole-game analysis (shared skeleton: game-analysis-kernel).
 * A finished game's eval series is immutable given (room, engine, depth): serve a stored
 * result immediately, else compute once (sharing one in-flight promise), persist it, and
 * return. `computeIfMissing = false` makes it a pure cache read (204-on-miss for the GET
 * path). A scoreless (all-null) sweep throws VacuousAnalysisError and is never cached, so
 * a fixed engine can recompute later; the route maps it to 503 analysis_engine_unavailable.
 */
export async function resolveJungleAnalysis(
  roomId: string,
  moves: readonly JungleMove[],
  cache: JungleAnalysisCache = liveAnalysisCache,
  analyze?: (moves: readonly JungleMove[]) => Promise<JungleGameAnalysis>,
  computeIfMissing = true,
): Promise<JungleGameAnalysis | null> {
  const engineId = JUNGLE_ANALYSIS_ENGINE_ID;
  const depth = JUNGLE_ANALYSIS_DEPTH;
  // Incremental checkpoints only on the real (default-analyzer) path; injected
  // analyzers (tests) keep the plain contract.
  const progress = analyze
    ? null
    : liveAnalysisProgressStore<SweepPlyEval>(roomId, engineId, depth);
  const plies = await resolveCachedComputation<SweepPlyEval[]>({
    roomId,
    engineId,
    depth,
    cache,
    computeIfMissing,
    compute: async () => {
      const analysis = analyze
        ? await analyze(moves)
        : await analyzeJunglePostgame(moves, undefined, progress ?? undefined);
      return analysis.plies;
    },
    validate: (series) => {
      if (isVacuousAnalysis(series)) throw new VacuousAnalysisError();
    },
    afterSave: progress ? () => progress.clear() : undefined,
  });
  return plies ? { engineId, depth, plies } : null;
}
