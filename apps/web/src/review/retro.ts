// "Learn from your mistakes" (lichess retrospect): walk one side's mistakes and
// blunders, stop before each on the position it was played from, and let the
// reader try a better move. A try is graded three ways, in order: the engine's
// own refutation line (the comp variation grafted by the whole-game analysis) or
// a game-ending move wins outright; the move that was actually played fails
// outright; anything else is handed to the LOCAL engine and wins when it keeps
// the mover within RETRO_TOLERANCE win% points of the position before the
// mistake (lichess: povDiff > -0.04). What counts as enough search, and how the
// engine's score reads as a win%, is the variant's to say (RetroGrading).
//
// This module is the state machine only. It knows nothing about DOM, boards or
// engines beyond the small RetroHost seam the tree controller hands it, so the
// whole flow is unit-testable with a hand-built tree.
import { goPointsLost, winPercent } from '@mistboard/game';
import type { CevalLine } from './engine/ceval-types.js';
import type { GameAnalysis, PlyEval } from './game-analysis.js';
import type { GameTreeNode, TreePath } from './game-tree.js';
import { pathKey } from './move-tree.js';

export type RetroSide = 'red' | 'black';

/** check: the browser engine is confirming the next mistake (grading.ownReadDepth)
 *  · find: waiting for a try · eval: the local engine is grading one · win / fail:
 *  the verdict · view: the reader asked for the solution · offTrack: the reader
 *  navigated away from the position to solve. */
export type RetroFeedback = 'check' | 'find' | 'eval' | 'win' | 'fail' | 'view' | 'offTrack';

export type RetroNodeRef<Node> = { node: Node; path: TreePath };

export type RetroCurrent<Node> = {
  /** The mistake: the mainline node the graded move landed on. */
  fault: RetroNodeRef<Node>;
  /** The position it was played from: where the reader is asked to find better. */
  prev: RetroNodeRef<Node>;
  /** The first node of the engine's refutation line under `prev`. */
  solution: RetroNodeRef<Node>;
};

/** How much search stands behind the lines a try is graded on. */
export interface RetroSearch {
  /** Nodes so far (KataGo: visits). */
  readonly nodes: number;
  /** The search is over; no deeper lines are coming. */
  readonly final: boolean;
}

/** How a variant's browser engine grades a try. Every field has the xiangqi
 *  answer as its default: RETRO_GRADE_DEPTH, lila's win curve, win% alone. */
export interface RetroGrading {
  /** Enough search to grade on. A finished search always is, whatever it
   *  reached: waiting longer would only leave the reader at the spinner. */
  ready?(line: CevalLine, search: RetroSearch): boolean;
  /** The line's score as win% for the side to move, on the BROWSER engine's
   *  scale (the position before the mistake is read on the stored engine's). */
  lineWinPercent?(line: CevalLine): number;
  /** False for a line from a stand-in engine whose score cannot be held against
   *  the stored analysis; the reader is told instead of misjudged. */
  comparable?(line: CevalLine): boolean;
  /** How many win% points a try may give up and still count. */
  tolerance?: number;
  /** For an engine that reports a score lead: the points a try may give up, on
   *  top of the win% test. */
  maxPointsLost?: number;
  /** Before failing a try on the stored analysis, hold it against the engine's
   *  own first move as the browser engine reads it (`host.engine.readLine`):
   *  for a game whose stored read and browser read drift apart by more than the
   *  tolerance on the same position. */
  recheckAgainstBest?: boolean;
  /** Judge everything on the browser engine's own reads, each to this depth
   *  (`host.engine.readToDepth`), and use the stored analysis only for which
   *  moves to look at and which better move to show. A marked move the browser
   *  engine reads as no worse than that better move is left out, and a try is
   *  held against its read of the better move, never a stored score. For a game
   *  whose stored scores are on another scale than the browser engine's and are
   *  sometimes contradicted by it (Duck Xiangqi). `ready`,
   *  `comparable`, `maxPointsLost` and `recheckAgainstBest` do not apply. */
  ownReadDepth?: number;
  /** With ownReadDepth: whether the better move of an analysis stored under this
   *  engine id may still be called the best one, as the move list calls it. */
  storedBestIsBest?(engineId: string): boolean;
}

/** What the tree controller lends the retro flow. Every function reads or
 *  drives the live tree; none of them is retro-specific. */
export interface RetroHost<Node> {
  analysis: GameAnalysis;
  /** Mainline nodes, index = ply (0 = the start position). */
  mainline(): Node[];
  pathTo(node: Node): TreePath;
  currentPath(): TreePath;
  currentNode(): Node;
  /** Navigate. The host re-renders and calls `onNavigate` back. */
  go(path: TreePath): void;
  /** Remove a failed try that the reader did not author (an off-mainline leaf). */
  deleteAt(path: TreePath): void;
  /** A node grafted from the whole-game analysis (the engine's line). */
  isCompNode(node: Node): boolean;
  /** The game is over at this node (checkmate, or no legal reply). */
  isTerminal(node: Node): boolean;
  /** Win% (100 / 50 / 0) of `side` at a finished node. Absent, a move that ends
   *  the game has won it. */
  finishedWinPercent?(node: Node, side: RetroSide): number;
  /** How the variant's engine grades a try; omitted, as xiangqi's does. */
  grading?: RetroGrading;
  /** Local engine, or null when the surface has none. `ensureOn` switches it
   *  on so a try gets a search; `supported` is false where the browser cannot
   *  run it (Safari), in which case a free try cannot be graded. */
  engine: {
    supported: boolean;
    ensureOn(): void;
    /** One search of the position at `node` with the settings a try gets, once
     *  the try's own search is over. Null when it gave no line or was cut off. */
    readLine?(node: Node): Promise<CevalLine | null>;
    /** The position at `node` read to a depth by a worker of the retro box's
     *  own, one at a time, whatever the panel is doing. Null when it failed. */
    readToDepth?(node: Node, depth: number): Promise<CevalLine | null>;
  } | null;
  /** Re-render the retro panel + everything that reads the retro state. */
  redraw(): void;
}

export interface RetroController<Node> {
  readonly side: RetroSide;
  current(): RetroCurrent<Node> | null;
  feedback(): RetroFeedback;
  /** Waiting for, or having just failed, a try. */
  isSolving(): boolean;
  /** [solved, total] over this side's candidates. */
  completion(): [number, number];
  /** Marked moves left out so far because the browser engine does not read them
   *  as mistakes (grading.ownReadDepth). */
  leftOut(): number;
  /** Whether the solution may be called the best move. With grading.ownReadDepth
   *  it is only known to beat the move played, since the browser engine that
   *  judged it may have one it likes more, unless grading.storedBestIsBest. */
  solutionIsBest(): boolean;
  /** A candidate ply the reader has not solved yet: its refutation line, its
   *  advice text and the engine's output stay hidden (lichess hideComputerLine). */
  hidesPly(ply: number): boolean;
  /** The mistake to draw as a warning arrow: set while solving AT the position
   *  to solve, so the reader sees what was played without being shown better. */
  showBadNode(): Node | null;
  /** Hide the local engine's readout (it would show the solution): while
   *  solving at the position to solve. */
  hideEngineOutput(): boolean;
  /** Block stepping forward into the played mistake while solving. */
  preventGoingToNextMove(): boolean;
  /** The grader cannot answer: the browser has no local engine, it failed, or
   *  the engine standing in for it scores on another scale. */
  engineUnavailable(): boolean;
  /** The host navigated (a try was played, or the reader moved around). */
  onNavigate(): void;
  /** Fresh local-engine lines for the CURRENT position (side-to-move POV). */
  onEngineLines(lines: readonly CevalLine[] | null, search?: RetroSearch): void;
  /** The local engine failed on the current position. */
  onEngineFailed(): void;
  jumpToNext(): void;
  skip(): void;
  viewSolution(): void;
  reset(): void;
}

/** Only mistakes and blunders are worth a retry (lichess evalSwings: a winning-
 *  chance drop over 0.2 raw, which is the mistake threshold); inaccuracies stay
 *  in the summary and the move list. */
const RETRO_JUDGMENTS = new Set(['mistake', 'blunder']);

/** How many win% points a free try may fall short of the pre-mistake eval and
 *  still count (lichess: povDiff > -0.04 on the [-1, 1]/2 scale = 4 points). */
export const RETRO_TOLERANCE = 4;

/** The local search grades a try once it reaches this depth: the server sweep
 *  that produced the pre-mistake eval ran at depth 12, so a shallower local
 *  reading would be compared against a deeper one. */
export const RETRO_GRADE_DEPTH = 12;

type NodeShape<Move, Truth> = GameTreeNode<Move, Truth>;

export function createRetro<Move, Truth>(
  host: RetroHost<NodeShape<Move, Truth>>,
  side: RetroSide,
): RetroController<NodeShape<Move, Truth>> {
  type Node = NodeShape<Move, Truth>;
  const grading = host.grading ?? {};
  const tolerance = grading.tolerance ?? RETRO_TOLERANCE;
  let feedback: RetroFeedback = 'find';
  let current: RetroCurrent<Node> | null = null;
  /** The try being graded by the engine (feedback 'eval'). */
  let tryPath: TreePath | null = null;
  /** The engine gave no usable answer for the try being graded. */
  let ungradable = false;
  /** This side's win% after the engine's own first move, by fault ply, as the
   *  browser engine reads it (grading.recheckAgainstBest). */
  const bestReads = new Map<number, number>();
  let solvedPlies: number[] = [];
  let candidatePlies: number[] = [];
  /** grading.ownReadDepth: what the browser engine made of each marked move. */
  const verdicts = new Map<number, Promise<boolean>>();
  const confirmed = new Set<number>();
  const leftOut = new Set<number>();
  const ownReads = new Map<string, Promise<number | null>>();

  const same = (a: TreePath, b: TreePath): boolean => pathKey(a) === pathKey(b);
  const isSolved = (ply: number): boolean => solvedPlies.includes(ply);
  const isSolving = (): boolean => feedback === 'find' || feedback === 'fail';
  const atPrev = (): boolean => !!current && same(host.currentPath(), current.prev.path);

  /** This side's mistakes/blunders that have a refutation line to learn from. */
  function findCandidates(): RetroCurrent<Node>[] {
    const nodes = host.mainline();
    const out: RetroCurrent<Node>[] = [];
    for (const move of host.analysis.moves) {
      if (move.mover !== side || !move.judgment || !RETRO_JUDGMENTS.has(move.judgment)) continue;
      const fault = nodes[move.ply];
      const prev = nodes[move.ply - 1];
      if (!fault || !prev) continue;
      const solution = prev.children.find((child) => host.isCompNode(child));
      if (!solution) continue;
      out.push({
        fault: { node: fault, path: host.pathTo(fault) },
        prev: { node: prev, path: host.pathTo(prev) },
        solution: { node: solution, path: host.pathTo(solution) },
      });
    }
    return out;
  }

  function jumpToNext(): void {
    feedback = 'find';
    tryPath = null;
    const candidates = findCandidates().filter((c) => !leftOut.has(c.fault.node.ply));
    candidatePlies = candidates.map((c) => c.fault.node.ply);
    const next = candidates.find((c) => !isSolved(c.fault.node.ply)) ?? null;
    current = next;
    const unchecked = next !== null && readsOwn() && !confirmed.has(next.fault.node.ply);
    if (unchecked) feedback = 'check';
    if (next) host.go(next.prev.path);
    host.redraw();
    if (unchecked) void check(next);
  }

  function readsOwn(): boolean {
    return grading.ownReadDepth !== undefined && Boolean(host.engine?.supported);
  }

  /** This side's win% at a node after its move, on the browser engine's own
   *  read. Null when the engine gave none. */
  function ownRead(node: Node): Promise<number | null> {
    if (host.isTerminal(node)) return Promise.resolve(host.finishedWinPercent?.(node, side) ?? 100);
    const key = pathKey(host.pathTo(node));
    const known = ownReads.get(key);
    if (known) return known;
    const asked = host.engine?.readToDepth?.(node, grading.ownReadDepth!) ?? Promise.resolve(null);
    const read = asked
      .catch(() => null)
      .then((line) => {
        // A failed read is not kept: the next try asks again.
        if (!line) ownReads.delete(key);
        return line ? moverWinPercent(line) : null;
      });
    ownReads.set(key, read);
    return read;
  }

  /** Whether the browser engine too reads the played move as worse than the
   *  stored better one. A read it could not give leaves the mark standing. */
  function isMistake(candidate: RetroCurrent<Node>): Promise<boolean> {
    const { ply } = candidate.fault.node;
    const known = verdicts.get(ply);
    if (known) return known;
    const verdict = Promise.all([
      ownRead(candidate.solution.node),
      ownRead(candidate.fault.node),
    ]).then(([best, played]) => best === null || played === null || played < best - tolerance);
    verdicts.set(ply, verdict);
    return verdict;
  }

  /** Confirm the mistake on screen before asking about it, or move on to the
   *  next; then look ahead for the one after while the reader thinks. */
  async function check(candidate: RetroCurrent<Node>): Promise<void> {
    const { ply } = candidate.fault.node;
    const real = await isMistake(candidate);
    if (feedback !== 'check' || current?.fault.node.ply !== ply) return;
    if (!real) {
      leftOut.add(ply);
      jumpToNext();
      return;
    }
    confirmed.add(ply);
    feedback = 'find';
    // The reader may have moved away, or tried a move, while the engine read.
    onNavigate();
    host.redraw();
    for (const later of findCandidates()) {
      if (later.fault.node.ply > ply && (await isMistake(later))) return;
    }
  }

  async function gradeOnOwnReads(node: Node, path: TreePath): Promise<void> {
    if (!current) return;
    const [tried, target] = await Promise.all([ownRead(node), ownRead(current.solution.node)]);
    // The reader left the try while the engine read.
    if (feedback !== 'eval' || !tryPath || !same(tryPath, path)) return;
    if (!same(host.currentPath(), path)) return;
    if (tried === null || target === null) onEngineFailed();
    else if (tried >= target - tolerance) onWin();
    else onFail();
  }

  function solveCurrent(): void {
    if (current && !isSolved(current.fault.node.ply)) solvedPlies.push(current.fault.node.ply);
  }

  function onWin(): void {
    solveCurrent();
    tryPath = null;
    feedback = 'win';
    host.redraw();
  }

  function onFail(): void {
    if (!current) return;
    const bad = { node: host.currentNode(), path: host.currentPath() };
    tryPath = null;
    feedback = 'fail';
    host.go(current.prev.path);
    // The reader's failed try is scaffolding, not authorship: drop it unless it is
    // the played move itself, the engine's line, or something they built on.
    const onMainline = host.mainline().includes(bad.node);
    if (!onMainline && !host.isCompNode(bad.node) && bad.node.children.length === 0) {
      host.deleteAt(bad.path);
    }
    host.redraw();
  }

  /** Grade a child of the position to solve. */
  function grade(node: Node, path: TreePath): void {
    if (!current) return;
    if (host.isCompNode(node)) {
      onWin();
      return;
    }
    if (node === current.fault.node) {
      onFail();
      return;
    }
    if (host.isTerminal(node) && !readsOwn()) {
      const result = host.finishedWinPercent?.(node, side) ?? 100;
      if (result >= (winBefore() ?? 0) - tolerance) onWin();
      else onFail();
      return;
    }
    feedback = 'eval';
    tryPath = path;
    ungradable = false;
    if (readsOwn()) {
      host.redraw();
      void gradeOnOwnReads(node, path);
      return;
    }
    host.engine?.ensureOn();
    host.redraw();
  }

  function onNavigate(): void {
    if (!current) return;
    const path = host.currentPath();
    const node = host.currentNode();
    if (feedback === 'eval') {
      // Left the try mid-search: back to waiting, whatever the engine says later.
      if (!tryPath || !same(path, tryPath)) {
        feedback = 'find';
        tryPath = null;
      }
      return;
    }
    if (feedback === 'offTrack') {
      if (same(path, current.prev.path)) feedback = 'find';
      return;
    }
    if (!isSolving()) return;
    if (node.parent === current.prev.node) grade(node, path);
    else if (!same(path, current.prev.path)) feedback = 'offTrack';
  }

  /** The stored analysis's read of the position to solve. */
  function evalBefore(): PlyEval | undefined {
    return host.analysis.evals.find((e) => e.ply === current!.fault.node.ply - 1);
  }
  /** This side's win% there, on the stored engine's own curve. */
  function winBefore(): number | null {
    const before = evalBefore();
    if (!before) return null;
    const redBefore = winPercent(before.cp, before.mate, host.analysis.engineId);
    return side === 'red' ? redBefore : 100 - redBefore;
  }

  /** The engine reports a position after a move from the side to move, i.e. the
   *  opponent; the mover's chances are the complement. */
  function moverWinPercent(line: CevalLine): number {
    return 100 - (grading.lineWinPercent?.(line) ?? winPercent(line.scoreCp, line.mate));
  }

  function onEngineFailed(): void {
    if (feedback !== 'eval') return;
    ungradable = true;
    host.redraw();
  }

  function onEngineLines(lines: readonly CevalLine[] | null, search?: RetroSearch): void {
    if (feedback !== 'eval' || !current || !tryPath || !lines?.length || readsOwn()) return;
    if (!same(host.currentPath(), tryPath)) return;
    const best = lines[0]!;
    const ready = grading.ready
      ? grading.ready(best, search ?? { nodes: 0, final: false })
      : best.depth >= RETRO_GRADE_DEPTH;
    if (!ready && !search?.final) return;
    if (grading.comparable && !grading.comparable(best)) {
      onEngineFailed();
      return;
    }
    const winAfter = moverWinPercent(best);
    const before = winBefore();
    if (before === null) return;
    // Win% alone lets a try off in a decided game, where points still go.
    const leadBefore = evalBefore()?.scoreLead;
    const pointsLost =
      grading.maxPointsLost !== undefined && best.scoreLead !== undefined && leadBefore != null
        ? goPointsLost(
            leadBefore,
            side === 'red' ? -best.scoreLead : best.scoreLead,
            side === 'red',
          )
        : 0;
    if (pointsLost > (grading.maxPointsLost ?? 0)) onFail();
    else if (winAfter >= before - tolerance) onWin();
    else if (grading.recheckAgainstBest) void recheck(winAfter, tryPath);
    else onFail();
  }

  /** The try fell short of the stored read. Read the engine's own move the same
   *  way, once per mistake, and fail the try only if it falls short of that too. */
  async function recheck(winAfter: number, path: TreePath): Promise<void> {
    if (!current) return;
    const { fault, solution } = current;
    let bestWin = bestReads.get(fault.node.ply);
    if (bestWin === undefined && host.engine?.readLine && !host.isTerminal(solution.node)) {
      const line = await host.engine.readLine(solution.node).catch(() => null);
      if (line && (grading.comparable?.(line) ?? true)) {
        bestWin = moverWinPercent(line);
        bestReads.set(fault.node.ply, bestWin);
      }
      // The reader left the try, or it was settled, while the engine read.
      if (feedback !== 'eval' || !tryPath || !same(tryPath, path)) return;
      if (!same(host.currentPath(), path)) return;
    }
    if (bestWin !== undefined && winAfter >= bestWin - tolerance) onWin();
    else onFail();
  }

  jumpToNext();

  return {
    side,
    current: () => current,
    feedback: () => feedback,
    isSolving,
    completion: () => [solvedPlies.length, candidatePlies.length],
    leftOut: () => leftOut.size,
    solutionIsBest: () =>
      !readsOwn() || Boolean(grading.storedBestIsBest?.(host.analysis.engineId)),
    hidesPly: (ply) => candidatePlies.includes(ply) && !isSolved(ply),
    showBadNode: () => (current && isSolving() && atPrev() ? current.fault.node : null),
    hideEngineOutput: () => (isSolving() || feedback === 'check') && atPrev(),
    preventGoingToNextMove: () => (isSolving() || feedback === 'check') && atPrev(),
    engineUnavailable: () =>
      feedback === 'eval' && (ungradable || !(host.engine?.supported ?? false)),
    onNavigate,
    onEngineLines,
    onEngineFailed,
    jumpToNext,
    skip() {
      solveCurrent();
      jumpToNext();
    },
    viewSolution() {
      if (!current) return;
      feedback = 'view';
      tryPath = null;
      solveCurrent();
      host.go(current.solution.path);
      host.redraw();
    },
    reset() {
      solvedPlies = [];
      jumpToNext();
    },
  };
}
