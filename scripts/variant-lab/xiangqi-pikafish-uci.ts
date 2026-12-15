// Shared Pikafish UCI layer for the standard-xiangqi puzzle pipeline (#185).
//
// The miner (xiangqi-puzzle-miner.ts) and the uniqueness audit
// (xiangqi-puzzle-uniqueness-audit.ts) must judge a solver ply IDENTICALLY, or
// the audit stops being an independent re-verification of the mined corpus and
// becomes a second, drifting definition (that drift is exactly what #185
// documents). Everything verdict-shaping that used to be copied into both
// scripts lives here, once:
//
//   - the UCI subprocess driver (same MultiPV plumbing, same timeout),
//   - `info` line parsing to raw XiangqiUciScore lines. No local mate folding:
//     normalization is xiangqiUciScoreToCp from @mistboard/game, so mate
//     scores land on one cp axis in both tools (the audit's old inline copy
//     disagreed on `mate 0`),
//   - analyzeXiangqiSolverPly, the ONE way a solver ply is judged: search the
//     standalone FEN via standardXiangqiEngineFen (history-free, the position
//     a solver actually sees), expanding MultiPV past immediate wins, then
//     apply the shared winning-chance separation gate,
//   - the gate's default knobs, so the two CLIs cannot drift on defaults.
//
// The gate itself (and its scalar unit tests) stays engine-free in
// packages/game/src/puzzles-xiangqi-mining.ts; this module owns the engine
// plumbing that feeds it. Contract test: xiangqi-uniqueness-gate.test.ts
// (runs without an engine via a fake analyzeFen).
//
// Deliberately NOT imported here: apps/server engine-path resolution. The
// CLIs resolve binary + net and pass them in, so this module (and its test)
// never needs a local Pikafish install.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Readable, Writable } from 'node:stream';
import {
  classifyXiangqiSolverMoveUniqueness,
  XIANGQI_SOLVER_GATE_DEFAULTS,
  XIANGQI_SOLVER_SCORE_PROFILE,
  type XiangqiSolverUniquenessOptions,
  type XiangqiUciScore,
  type XiangqiVerifyLine,
  xiangqiSolverMoveCoverage,
  xiangqiUciScoreToCp,
} from '../../packages/game/src/puzzles-xiangqi-mining.ts';
import type { XiangqiGameState } from '../../packages/game/src/variants-xiangqi.ts';
import { standardXiangqiEngineFen } from '../../packages/game/src/xiangqi-position.ts';

// ── Shared gate defaults ─────────────────────────────────────────────────────

// Defaults live beside the pure gate so every caller shares the same scale.
export { XIANGQI_SOLVER_GATE_DEFAULTS };

// ── UCI `info` line parsing ──────────────────────────────────────────────────

/** One MultiPV line of a completed search: raw UCI score (side-to-move POV,
 *  exactly one of cp/mate set) plus the full PV move-token list. */
export type XiangqiScoredLine = {
  rank: number;
  score: XiangqiUciScore;
  pvUci: string[];
  depth?: number;
  nodes?: number;
};

const MULTIPV_RE = /\bmultipv (\d+)\b/;
const SCORE_RE = /\bscore (cp|mate) (-?\d+)\b/;
const PV_RE = /\bpv (.+)$/;

/** Compare one complete MultiPV output snapshot. Pikafish prints ranks 1..N
 * together, but an interrupted update can mix depths, reorder moves and emit
 * bounds. Never join ranks across updates: that can invent a common depth and
 * even duplicate a root move. Keep the deepest complete exact snapshot. */
export function parseXiangqiScoredLines(
  lines: readonly string[],
  expectedRanks?: number,
): XiangqiScoredLine[] {
  const count =
    expectedRanks ??
    Math.max(
      0,
      ...lines
        .filter((line) => line.startsWith('info ') && SCORE_RE.test(line) && PV_RE.test(line))
        .map((line) => Number(MULTIPV_RE.exec(line)?.[1] ?? '1')),
    );
  if (count < 1) return [];
  let snapshot: XiangqiScoredLine[] = [];
  let exact = true;
  let best: XiangqiScoredLine[] = [];
  for (const line of lines) {
    if (!line.startsWith('info ')) continue;
    const score = SCORE_RE.exec(line);
    const pv = PV_RE.exec(line);
    const depth = /\bdepth (\d+)/.exec(line);
    if (!score || !pv || !depth) continue;
    const rank = Number(MULTIPV_RE.exec(line)?.[1] ?? '1');
    if (rank === 1) {
      snapshot = [];
      exact = true;
    }
    if (rank !== snapshot.length + 1) {
      snapshot = [];
      continue;
    }
    exact &&= !/\b(?:lowerbound|upperbound)\b/.test(line);
    const value = Number(score[2]);
    snapshot.push({
      rank,
      score: score[1] === 'mate' ? { cp: null, mate: value } : { cp: value, mate: null },
      pvUci: pv[1]!.trim().split(/\s+/),
      depth: Number(depth[1]),
      nodes: Number(/\bnodes (\d+)/.exec(line)?.[1] ?? 0),
    });
    if (
      snapshot.length === count &&
      exact &&
      snapshot.every((entry) => entry.depth === snapshot[0]!.depth) &&
      new Set(snapshot.map((entry) => entry.pvUci[0])).size === count &&
      (snapshot[0]!.depth ?? 0) >= (best[0]?.depth ?? 0)
    )
      best = [...snapshot];
  }
  return best;
}

/** Normalize a parsed line to the gate's input shape via the SHARED
 *  xiangqiUciScoreToCp (mates fold in near XIANGQI_MATE_SCORE_CP; `mate 0` =
 *  the side to move is already mated = strongly negative). Returns undefined
 *  for a missing or malformed line. */
export function xiangqiScoredLineToVerifyLine(
  line: XiangqiScoredLine | null | undefined,
): XiangqiVerifyLine | undefined {
  if (!line) return undefined;
  const cp = xiangqiUciScoreToCp(line.score);
  if (cp === null) return undefined;
  return { scoreCp: cp, mate: line.score.mate };
}

// ── Engine driver ────────────────────────────────────────────────────────────

/** Search stops at the first reached limit. Depth is a target, not a minimum
 * when combined with a node/time cap; callers must inspect completed depth. */
export type XiangqiSearchLimits = { depth?: number; nodes?: number; movetimeMs?: number };

export function goCommand(limits: XiangqiSearchLimits): string {
  const parts = ['go'];
  if (limits.depth) parts.push(`depth ${limits.depth}`);
  if (limits.nodes) parts.push(`nodes ${limits.nodes}`);
  if (limits.movetimeMs) parts.push(`movetime ${limits.movetimeMs}`);
  if (parts.length === 1) throw new Error('XiangqiSearchLimits needs depth and/or nodes');
  return parts.join(' ');
}

const ANALYZE_TIMEOUT_MS = 240_000;

/** Thin driver around a mainline-Pikafish subprocess. One in-flight request at
 *  a time; kill() on error paths, quit() for a clean shutdown. */
export class PikafishEngine {
  #proc: ChildProcessByStdio<Writable, Readable, null>;
  #buf = '';
  #waiter: {
    pred: (line: string) => boolean;
    resolve: (lines: string[]) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
    lines: string[];
  } | null = null;
  #multipv = 1;
  net: string;
  lastSearch?: {
    limits: XiangqiSearchLimits;
    multipv: number;
    elapsedMs: number;
    rawInfo: string[];
  };

  constructor(
    binary: string,
    net: string,
    readonly hashMb = 16,
  ) {
    if (
      createHash('sha256').update(readFileSync(net)).digest('hex') !==
      XIANGQI_SOLVER_SCORE_PROFILE.networkSha256
    )
      throw new Error('Puzzle score calibration requires the pinned CC0 network');
    this.#proc = spawn(binary, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.#proc.stdout.setEncoding('utf8');
    this.#proc.stdout.on('data', (chunk: string) => this.#onData(chunk));
    this.net = net;
  }

  #onData(chunk: string): void {
    this.#buf += chunk;
    let nl = this.#buf.indexOf('\n');
    while (nl >= 0) {
      const line = this.#buf.slice(0, nl).trim();
      this.#buf = this.#buf.slice(nl + 1);
      const w = this.#waiter;
      if (w) {
        w.lines.push(line);
        if (w.pred(line)) {
          clearTimeout(w.timer);
          this.#waiter = null;
          w.resolve(w.lines);
        }
      }
      nl = this.#buf.indexOf('\n');
    }
  }

  #request(cmds: string[], pred: (line: string) => boolean): Promise<string[]> {
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        this.#waiter = null;
        rej(new Error(`pikafish request timed out: ${cmds[cmds.length - 1]}`));
      }, ANALYZE_TIMEOUT_MS);
      timer.unref();
      this.#waiter = { pred, resolve: res, reject: rej, timer, lines: [] };
      for (const cmd of cmds) this.#proc.stdin.write(`${cmd}\n`);
    });
  }

  async init(): Promise<void> {
    await this.#request(['uci'], (l) => l === 'uciok');
    // Mainline Pikafish requires an absolute NNUE EvalFile (same setoption the
    // server engine path sends in xiangqi-pikafish-engine.ts).
    await this.#request(
      [
        'setoption name Threads value 1',
        `setoption name Hash value ${this.hashMb}`,
        `setoption name EvalFile value ${this.net}`,
        'isready',
      ],
      (l) => l.startsWith('readyok'),
    );
  }

  async newGame(): Promise<void> {
    await this.#request(['ucinewgame', 'setoption name Clear Hash', 'isready'], (l) =>
      l.startsWith('readyok'),
    );
  }

  async #search(position: string, limits: XiangqiSearchLimits, multipv: number): Promise<string[]> {
    const cmds: string[] = [];
    if (multipv !== this.#multipv) {
      cmds.push(`setoption name MultiPV value ${multipv}`);
      this.#multipv = multipv;
    }
    cmds.push(position, goCommand(limits));
    const started = Date.now();
    this.lastSearch = undefined;
    const rawInfo = await this.#request(cmds, (l) => l.startsWith('bestmove'));
    this.lastSearch = { limits: { ...limits }, multipv, elapsedMs: Date.now() - started, rawInfo };
    return rawInfo;
  }

  /** Analyze a game-history position (`position startpos moves ...`). The
   *  miner's cheap scan pass walks real games this way. */
  async analyzeMoves(
    movesUci: readonly string[],
    limits: XiangqiSearchLimits,
    multipv: number,
  ): Promise<XiangqiScoredLine[]> {
    const position =
      movesUci.length > 0 ? `position startpos moves ${movesUci.join(' ')}` : 'position startpos';
    return parseXiangqiScoredLines(await this.#search(position, limits, multipv), multipv);
  }

  /** Analyze a standalone position (`position fen ...`), history-free. This is
   *  the canonical entry for judging puzzle positions: it is exactly the
   *  position a solver sees, so miner and audit verdicts cannot diverge on
   *  game-history context (#185). */
  async analyzeFen(
    fen: string,
    limits: XiangqiSearchLimits,
    multipv: number,
  ): Promise<XiangqiScoredLine[]> {
    return parseXiangqiScoredLines(
      await this.#search(`position fen ${fen}`, limits, multipv),
      multipv,
    );
  }

  kill(): void {
    if (this.#waiter) {
      clearTimeout(this.#waiter.timer);
      this.#waiter = null;
    }
    this.#proc.kill();
  }

  quit(): void {
    if (this.#waiter) {
      clearTimeout(this.#waiter.timer);
      this.#waiter = null;
    }
    this.#proc.stdin.write('quit\n');
    this.#proc.stdin.end();
  }
}

// ── Canonical solver-ply judgment ────────────────────────────────────────────

export type XiangqiSolverPlyAnalysis = {
  /** Raw MultiPV lines (rank order); lines[0].pvUci[0] is the engine best. */
  lines: XiangqiScoredLine[];
  /** Normalized best / runner-up, solver POV (gate inputs). */
  best: XiangqiVerifyLine | undefined;
  second: XiangqiVerifyLine | undefined;
  /** The shared separation gate's verdict on this ply. */
  unique: boolean;
  /** Structured reason for metrics/audit output, including deterministic near ties. */
  reason: ReturnType<typeof classifyXiangqiSolverMoveUniqueness>['reason'];
  moveCoverage: ReturnType<typeof xiangqiSolverMoveCoverage>;
};

/** Judge one solver ply the ONE canonical way, shared by the miner's verify
 *  pass and the audit: search the standalone FEN (standardXiangqiEngineFen,
 *  history-free) at MultiPV 2 under `limits`, normalize via
 *  xiangqiUciScoreToCp, and apply isXiangqiSolverMoveUnique. Any future gate
 *  or position-loading change lands on both tools by construction. */
export async function analyzeXiangqiSolverPly(
  engine: Pick<PikafishEngine, 'analyzeFen' | 'newGame'>,
  state: XiangqiGameState,
  limits: XiangqiSearchLimits,
  gate: XiangqiSolverUniquenessOptions,
  minimumMultiPv = 2,
): Promise<XiangqiSolverPlyAnalysis> {
  // Every solver position must start with a fresh hash. The gated re-mine's
  // four residual near-ties came from two processes giving boundary positions
  // different hash/history context. Clearing here makes miner and later audit
  // searches independent and apples-to-apples.
  await engine.newGame();
  const moveCoverage = xiangqiSolverMoveCoverage(state);
  const lines = await engine.analyzeFen(
    standardXiangqiEngineFen(state),
    limits,
    Math.min(moveCoverage.legalMoveCount, Math.max(minimumMultiPv, moveCoverage.requiredMultiPv)),
  );
  const best = xiangqiScoredLineToVerifyLine(lines[0]);
  const second = xiangqiScoredLineToVerifyLine(lines[1]);
  const normalized = lines
    .map(xiangqiScoredLineToVerifyLine)
    .filter((line): line is XiangqiVerifyLine => line !== undefined);
  const verdict = classifyXiangqiSolverMoveUniqueness(best, second, gate, {
    lines: normalized,
    legalMoveCount: moveCoverage.legalMoveCount,
  });
  return { lines, best, second, unique: verdict.unique, reason: verdict.reason, moveCoverage };
}
