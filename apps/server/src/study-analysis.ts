// Whole-game engine analysis for study chapters (#510, first version: studies
// owned by the site account). The analysis is the one a finished xiangqi game
// gets (analyzeXiangqiPostgame: Pikafish at the analysis node budget, MultiPV 2,
// the offered-piece pass), run on the chapter's mainline and stored with that
// line (study_chapter_analysis, migration 163). The reader charts only the
// prefix that still matches the chapter (studyAnalysisCoveredPlies), so a
// chapter edited after its run shows fewer evals, never wrong ones.
//
// This module decides, per chapter, what to do (planChapterAnalysis) and does
// it (runChapterAnalysis) behind injectable engine/storage seams; the CLI in
// study-analysis-cli.ts wires the live ones.
//
// A Banqi chapter is never run through an engine here. One made from a finished
// Mistboard Banqi game (study-from-game.ts writes the game's address into its
// `site` tag) copies the analysis and flip decisions that game already has, as
// far as the chapter's mainline still follows the game; any other Banqi
// chapter is skipped. Who may have analysis made is the
// caller's business: the CLI picks @mistboard's studies, and a later request
// path (#510) only has to change that choice, not anything here.

import {
  applyXiangqiRecordMove,
  createInitialXiangqiState,
  fsfUciToXiangqiSquares,
  parseStandardXiangqiFen,
  serializedTreeMainline,
  serializedTreeRootFen,
  studyAnalysisCoveredPlies,
  type XiangqiGameState,
  type XiangqiMove,
  xiangqiMoveToFsfUci,
} from '@mistboard/game';
import { isVacuousAnalysis } from './game-analysis-sweep.js';
import type { StoredPlyEval } from './persistence-game-analysis.js';
import type { StudyBanqiDecision, StudyDecisionsInput } from './study-chapter-decisions.js';

/** The longest line one chapter's run analyses: the game-analysis route's own
 *  cap. A longer mainline is analysed up to it, and the chart covers that much. */
export const STUDY_ANALYSIS_MAX_PLIES = 300;

export type StudyChapterForAnalysis = {
  chapterId: string;
  variant: string;
  /** The chapter's SerializedTree. */
  root: unknown;
  practice: boolean;
  gamebook: boolean;
  /** The chapter's PGN-style tags; `site` names the game a chapter came from. */
  tags?: Readonly<Record<string, unknown>> | null;
};

export type StoredChapterAnalysis = {
  engineId: string;
  rootFen: string | null;
  moves: readonly string[];
} | null;

export type ChapterAnalysisPlan =
  | { kind: 'skip'; reason: string }
  /** The stored analysis already covers this exact line with this engine. */
  | { kind: 'current'; plies: number }
  /** Copy the evals a broadcast game already has; no engine run. */
  | { kind: 'reuse'; boardId: string; ucis: string[]; replaces: boolean }
  /** Copy what the chapter's own source game (a finished site game) already
   *  has, over the prefix of `ucis` that still follows it; no engine run. */
  | {
      kind: 'game';
      variant: string;
      roomId: string;
      ucis: string[];
      rootFen: string | null;
      replaces: boolean;
    }
  /** `rootFen` is the chapter's own spelling (stored as is, so the reader's
   *  comparison is string equality); `start` is that position parsed, null for
   *  the standard start. */
  | {
      kind: 'run';
      ucis: string[];
      moves: XiangqiMove[];
      replaces: boolean;
      rootFen: string | null;
      start: XiangqiGameState | null;
    };

/**
 * The chapter's start: the parsed root FEN of a set-up position, the standard
 * start without one, or null when the FEN does not parse (the study board shows
 * the standard start then, so no analysis would describe what it shows).
 */
export function xiangqiChapterStart(root: unknown): XiangqiGameState | null {
  const rootFen = serializedTreeRootFen(root);
  if (!rootFen) return createInitialXiangqiState('study-analysis');
  const parsed = parseStandardXiangqiFen(rootFen, 'study-analysis');
  return parsed.ok ? parsed.state : null;
}

/**
 * The chapter's mainline as the board will play it: decoded from the tree's
 * UCI strings and replayed from the chapter's start (its root FEN, else the
 * standard start), stopping at the first move the record helper refuses (an
 * illegal move, or a move after mate/stalemate), the same place the study
 * board's own replay stops. Capped at `maxPlies`. Empty when the root FEN
 * does not parse.
 */
export function xiangqiChapterLine(
  root: unknown,
  maxPlies = STUDY_ANALYSIS_MAX_PLIES,
): { ucis: string[]; moves: XiangqiMove[] } {
  const ucis: string[] = [];
  const moves: XiangqiMove[] = [];
  const start = xiangqiChapterStart(root);
  if (!start) return { ucis, moves };
  let state = start;
  for (const uci of serializedTreeMainline(root)) {
    if (moves.length >= maxPlies) break;
    const move = fsfUciToXiangqiSquares(uci);
    if (!move) break;
    const next = applyXiangqiRecordMove(state, move);
    if (next === state) break;
    state = next;
    // Store the canonical spelling, which is also what the tree serializer
    // writes, so the reader's prefix comparison is string equality.
    ucis.push(xiangqiMoveToFsfUci(move));
    moves.push(move);
  }
  return { ucis, moves };
}

/** Finished broadcast games with stored analysis, looked up by their opening
 *  moves so a chapter made from one finds it without a scan per chapter. */
export type BroadcastAnalysisIndex = {
  /** A board whose moves begin with `ucis` (equal or longer), if any. */
  find(ucis: readonly string[]): string | null;
};

const INDEX_KEY_PLIES = 12;

export function buildBroadcastAnalysisIndex(
  boards: ReadonlyArray<{ id: string; moves: readonly XiangqiMove[] }>,
): BroadcastAnalysisIndex {
  const byKey = new Map<string, Array<{ id: string; ucis: string[] }>>();
  const keyOf = (ucis: readonly string[]) => ucis.slice(0, INDEX_KEY_PLIES).join(' ');
  for (const board of boards) {
    const ucis = board.moves.map((move) => xiangqiMoveToFsfUci(move));
    // A board can only serve a chapter at least as long as the key, so the
    // key is taken at every length up to it: a 6-ply chapter looks up 6 plies.
    for (let length = 1; length <= Math.min(INDEX_KEY_PLIES, ucis.length); length += 1) {
      const key = keyOf(ucis.slice(0, length));
      const list = byKey.get(key);
      if (list) list.push({ id: board.id, ucis });
      else byKey.set(key, [{ id: board.id, ucis }]);
    }
  }
  return {
    find(ucis) {
      if (ucis.length === 0) return null;
      const candidates = byKey.get(keyOf(ucis)) ?? [];
      // Prefer the board that IS the chapter's game, then any longer one.
      let longer: string | null = null;
      for (const candidate of candidates) {
        if (candidate.ucis.length < ucis.length) continue;
        if (!ucis.every((uci, index) => candidate.ucis[index] === uci)) continue;
        if (candidate.ucis.length === ucis.length) return candidate.id;
        longer ??= candidate.id;
      }
      return longer;
    },
  };
}

/** Variants whose chapters copy their source game's stored analysis, with the
 *  route study-from-game.ts writes into the `site` tag. */
const SOURCE_GAME_ROUTES: Readonly<Record<string, RegExp>> = {
  banqi: /^\/banqi\/game\/(bq_[A-Za-z0-9-]+)\/?$/,
};

/** The room id of the site game a chapter was made from, read from its `site`
 *  tag; null when the variant has no such path or the tag names no game. */
export function studyChapterSourceRoom(
  variant: string,
  tags: Readonly<Record<string, unknown>> | null | undefined,
): string | null {
  const route = Object.hasOwn(SOURCE_GAME_ROUTES, variant) ? SOURCE_GAME_ROUTES[variant]! : null;
  const site = tags?.site;
  if (!route || typeof site !== 'string') return null;
  let path: string;
  try {
    path = new URL(site).pathname;
  } catch {
    return null;
  }
  return route.exec(path)?.[1] ?? null;
}

export function planChapterAnalysis(
  chapter: StudyChapterForAnalysis,
  stored: StoredChapterAnalysis,
  opts: {
    engineId: string;
    force?: boolean;
    broadcasts?: BroadcastAnalysisIndex | null;
    /** The engine id a source-game copy is stored under, per variant: a stored
     *  copy is current only under it. */
    gameEngineIds?: Readonly<Record<string, string>>;
  },
): ChapterAnalysisPlan {
  if (chapter.variant !== 'xiangqi' && !Object.hasOwn(SOURCE_GAME_ROUTES, chapter.variant))
    return { kind: 'skip', reason: `variant ${chapter.variant}` };
  // A practice chapter's tree is never read (the engine plays the side), and a
  // gamebook opens in the lesson player, which has no chart to put it in.
  if (chapter.practice) return { kind: 'skip', reason: 'practice chapter' };
  if (chapter.gamebook) return { kind: 'skip', reason: 'gamebook chapter' };
  if (chapter.variant !== 'xiangqi') return planSourceGameCopy(chapter, stored, opts);
  // A set-up position runs from its FEN (`position fen`, Red-POV parity read
  // from its side to move); one that does not parse is not the board the
  // reader sees.
  const rootFen = serializedTreeRootFen(chapter.root);
  const start = rootFen ? xiangqiChapterStart(chapter.root) : null;
  if (rootFen && !start) return { kind: 'skip', reason: 'unreadable set-up position' };
  const { ucis, moves } = xiangqiChapterLine(chapter.root);
  if (moves.length === 0) return { kind: 'skip', reason: 'no moves' };
  const replaces = stored !== null;
  if (
    !opts.force &&
    stored &&
    stored.engineId === opts.engineId &&
    (stored.rootFen ?? null) === rootFen &&
    studyAnalysisCoveredPlies(
      { moves: stored.moves, rootFen: stored.rootFen },
      { moves: ucis, rootFen },
    ) === ucis.length &&
    stored.moves.length === ucis.length
  ) {
    return { kind: 'current', plies: ucis.length };
  }
  // Broadcast boards all start from the standard start, and the index is keyed
  // by moves alone: the same moves from a set-up position are other positions.
  const boardId = rootFen ? null : (opts.broadcasts?.find(ucis) ?? null);
  if (boardId) return { kind: 'reuse', boardId, ucis, replaces };
  return { kind: 'run', ucis, moves, replaces, rootFen, start };
}

function planSourceGameCopy(
  chapter: StudyChapterForAnalysis,
  stored: StoredChapterAnalysis,
  opts: { force?: boolean; gameEngineIds?: Readonly<Record<string, string>> },
): ChapterAnalysisPlan {
  const roomId = studyChapterSourceRoom(chapter.variant, chapter.tags);
  if (!roomId) return { kind: 'skip', reason: 'not made from a site game' };
  const rootFen = serializedTreeRootFen(chapter.root);
  const ucis = serializedTreeMainline(chapter.root).slice(0, STUDY_ANALYSIS_MAX_PLIES);
  if (ucis.length === 0) return { kind: 'skip', reason: 'no moves' };
  const engineId = opts.gameEngineIds?.[chapter.variant];
  // A copy stores the prefix that followed the game, which can be shorter than
  // the mainline; it is current while the mainline still begins with it.
  if (
    !opts.force &&
    stored &&
    engineId !== undefined &&
    stored.engineId === engineId &&
    (stored.rootFen ?? null) === rootFen &&
    stored.moves.length > 0 &&
    studyAnalysisCoveredPlies(
      { moves: stored.moves, rootFen: stored.rootFen },
      { moves: ucis, rootFen },
    ) === stored.moves.length
  ) {
    return { kind: 'current', plies: stored.moves.length };
  }
  return {
    kind: 'game',
    variant: chapter.variant,
    roomId,
    ucis,
    rootFen,
    replaces: stored !== null,
  };
}

/** A finished site game's stored analysis, with the line it describes spelled
 *  the way a chapter made from it spells it (study-from-game.ts). */
export type SourceGameAnalysis = {
  rootFen: string | null;
  moves: readonly string[];
  engineId: string;
  depth: number;
  plies: readonly StoredPlyEval[];
  /** The game's flip decisions (1-based plies), when it has them. */
  decisions: { engineId: string; rows: readonly StudyBanqiDecision[] } | null;
};

export type ChapterAnalysisDeps = {
  /** The whole-game engine pass over `moves` from `start` (null: the
   *  standard start). */
  analyse(
    moves: readonly XiangqiMove[],
    start: XiangqiGameState | null,
  ): Promise<{
    engineId: string;
    depth: number;
    plies: StoredPlyEval[];
  }>;
  /** A broadcast board's stored evals under the analysis engine, or null. */
  broadcastPlies(boardId: string): Promise<StoredPlyEval[] | null>;
  /** A finished site game's stored analysis; null when the game is missing,
   *  not finished, or has none stored. */
  sourceGame?(variant: string, roomId: string): Promise<SourceGameAnalysis | null>;
  saveDecisions?(record: StudyDecisionsInput & { chapterId: string }): Promise<void>;
  save(record: {
    chapterId: string;
    engineId: string;
    depth: number;
    rootFen: string | null;
    moves: readonly string[];
    plies: readonly StoredPlyEval[];
    source: string;
  }): Promise<void>;
  engineId: string;
  depth: number;
};

/** Carry out a `reuse` or `run` plan and store the result. Returns the plies
 *  stored, or throws (an all-null sweep is refused, never stored). */
export async function runChapterAnalysis(
  chapterId: string,
  plan: Extract<ChapterAnalysisPlan, { kind: 'reuse' | 'run' | 'game' }>,
  deps: ChapterAnalysisDeps,
): Promise<{ plies: number; source: string }> {
  if (plan.kind === 'game') return copySourceGame(chapterId, plan, deps);
  if (plan.kind === 'reuse') {
    const all = await deps.broadcastPlies(plan.boardId);
    // The board was indexed because it had a row; one deleted since is a run.
    if (!all) throw new Error(`broadcast ${plan.boardId} has no stored analysis`);
    const plies = all.filter((entry) => entry.ply <= plan.ucis.length);
    if (plies.length !== plan.ucis.length + 1) {
      throw new Error(`broadcast ${plan.boardId} analysis is missing plies`);
    }
    const source = `broadcast:${plan.boardId}`;
    await deps.save({
      chapterId,
      engineId: deps.engineId,
      depth: deps.depth,
      rootFen: null,
      moves: plan.ucis,
      plies,
      source,
    });
    return { plies: plan.ucis.length, source };
  }
  const result = await deps.analyse(plan.moves, plan.start);
  if (isVacuousAnalysis(result.plies)) {
    throw new Error('engine returned no scores (is the Pikafish binary and net reachable?)');
  }
  await deps.save({
    chapterId,
    engineId: result.engineId,
    depth: result.depth,
    rootFen: plan.rootFen,
    moves: plan.ucis,
    plies: result.plies,
    source: 'engine',
  });
  return { plies: plan.ucis.length, source: 'engine' };
}

/** Copy a source game's evals (and flip decisions) over the prefix of the
 *  chapter's mainline that still follows the game: positions past the first
 *  move the chapter changed are not the game's, so they get nothing. */
async function copySourceGame(
  chapterId: string,
  plan: Extract<ChapterAnalysisPlan, { kind: 'game' }>,
  deps: ChapterAnalysisDeps,
): Promise<{ plies: number; source: string }> {
  const game = deps.sourceGame ? await deps.sourceGame(plan.variant, plan.roomId) : null;
  if (!game) throw new Error(`game ${plan.roomId} is not a finished game with stored analysis`);
  const covered = studyAnalysisCoveredPlies(
    { moves: game.moves, rootFen: game.rootFen },
    { moves: plan.ucis, rootFen: plan.rootFen },
  );
  if (covered === 0) throw new Error(`chapter does not follow game ${plan.roomId}`);
  const plies = game.plies.filter((entry) => entry.ply <= covered);
  if (plies.length !== covered + 1)
    throw new Error(`game ${plan.roomId} analysis is missing plies`);
  if (isVacuousAnalysis(plies)) throw new Error(`game ${plan.roomId} analysis has no scores`);
  const source = `game:${plan.roomId}`;
  await deps.save({
    chapterId,
    engineId: game.engineId,
    depth: game.depth,
    rootFen: plan.rootFen,
    moves: plan.ucis.slice(0, covered),
    plies,
    source,
  });
  const rows = (game.decisions?.rows ?? []).filter((row) => row.ply <= covered);
  if (game.decisions && rows.length > 0 && deps.saveDecisions) {
    await deps.saveDecisions({
      chapterId,
      engineId: game.decisions.engineId,
      source,
      decisions: [...rows],
    });
  }
  return { plies: covered, source };
}
