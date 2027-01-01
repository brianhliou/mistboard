// KataGo-AnimalChess as a Jungle move provider (#434).
//
// hzyhhzy's KataGomo branch `AnimalChess2025` (MIT, like upstream KataGo) with
// Kouza's `b10c384` net won the jungle challenge on brianhliou.com/challenges:
// 82-0-118 against MistyJungle 0.0.6 at matched time, so the bot seat is its.
// MistyJungle keeps the rung below it (jungle-engine.ts); this file is the top
// rung only. hzyhhzy agreed to the site running his engine with that net
// (hzyhhzy/KataGomo#12), credited on the bot page and /source.
//
// It speaks GTP, not UCI; it shares the harness's capacity gates, but has its own
// command/response driver. Two differences
// from every other engine we drive:
//
//   1. A move is TWO `genmove` calls. The board has a per-move stage (pick the
//      piece, then the square), so one turn is two GTP replies, each a vertex.
//   2. Its board is our left-right mirror and J is its leopard. The mapping is
//      in @mistboard/game (jungle-katago-gtp.ts) rather than here, because the
//      match harness that rated this engine has to use the identical one; if
//      they drifted, the engine we rated would not be the engine we serve.
//
// One warm process, shared by every jungle game and the EvE runner
// (jungle-katago-session.ts). Loading the net is ~0.5 s on this Mac and ~1.65 s
// on prod, which a process per move paid on every move: at 1+1 that is more
// than the increment, and the seat lost a won game on time (jgl_29484585,
// 2026-11-12). The process holds ~1 GB while it lives (katago-jungle-gtp.cfg
// has the measurements), so it exits after 10 idle minutes and is parked with
// the total engine-process cap meanwhile. Nothing is carried between moves:
// every move clears the board and the search cache and sets the full position.
//
// The third-repetition draw is the engine's to see, through our patch.
// Upstream KataGomo knows no "third occurrence is a draw" rule: its loop rules
// (game/rules.h LOOPRULE_*) are square-count violations the repeating side
// LOSES, and the seat runs loopRule NONE, the setting the net was trained and
// matched under, under which the net reads no history at all. The build carries
// katago-jungle.patch (repo root; #1452), which adds a separate rule,
// `repetitiondraw N`: search scores the Nth occurrence of a position (same
// pieces, same side to move) as a draw, counting the moves it was given and its
// own search path. It changes no net input. So every move sets
// `kata-set-rule repetitiondraw 3`, then the position after the game's last
// capture (no earlier position can recur, since captures remove pieces) and
// `play`s each move since (katagoReplayFromHistory), and the search sees every
// repeat the kernel counts. The repetition guard below stays as a backstop: each
// stage runs kata-genmove_analyze (the same search as genmove, plus its
// candidate list and win estimate), and when the move it picks still lets the
// game be drawn by repetition while it thinks it is winning, katagoJungleMove
// plays its best alternative that does not (see katagoJungleMove).
//
// The 200-ply no-capture draw is the engine's to see, and we tell it where the
// game stands. The fork has the rule natively (Rules.maxmovesNoCapture, default
// 200; the search scores reaching it a draw and the net reads the plies left),
// but `setfen` starts its count at zero, so a bare position always looked 200
// plies from the draw: the bot drifted into no-progress draws it was winning
// (guard match game 5, 2026-12-16: won from ply 117, declined captures for 60
// plies, drawn at 318). Every move now sends `mc <plies left>` before the
// position (katagoNoCaptureLimit), counted at the position it sets: with the
// moves replayed after it, the engine's count reaches the game's.
// Decided 2026-11-25: no weaker engine stands in when the clock is short; the
// shared process is the fix, and 1+1 stays on offer.
//
// Strength is a VISIT budget, not a clock: visits are CPU-independent, so the
// bot plays the same strength on a loaded box as on an idle one, and the
// movetime ceiling only bounds latency. Measured 2026-09-22 (lab/modal_katago_speed.py):
// 150 visits is ~1.7 s a move on four cores and ~3.9 s on one. The prod box runs
// ~1.45x slower than that reference and its load swings a search by ~1.5x
// (jungle-engine.ts records the same two effects), so the ceiling has to clear
// ~3.7 s in the worst case: 6 s, the same ceiling MistyJungle carries.
//
// There is no flag. Like AB-JChess, the seat is offered exactly where its binary,
// net and config resolve (katagoJungleAvailable): railpack fetches the binary
// from our engines release and the net from Kouza's Dandelion release, so prod
// has both and a dev box without them never seats a bot that cannot move.

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  applyJungleMove,
  DEFAULT_JUNGLE_PROGRESS_CLOCK_LIMIT,
  DEFAULT_JUNGLE_REPETITION_DRAW_COUNT,
  engineUciToJungleMove,
  fromKatagoVertex,
  getJungleLegalMoves,
  isJungleLegalMove,
  type JungleColor,
  type JungleGameState,
  type JungleSquare,
  junglePositionRepetitionKey,
  jungleStateToEngineFen,
  katagoGenmoveColor,
  toKatagoFen,
  toKatagoVertex,
} from '@mistboard/game';
import {
  gtpProcessSpawner,
  KATAGO_SESSION_START_TIMEOUT_MS,
  KatagoJungleSession,
} from './jungle-katago-session.js';
import { logger } from './obs.js';
import { boundedEnvInt, resolveFsfVariantIniPath, type UciEval } from './uci-engine-harness.js';

/** The engine id the top jungle seat carries. Named for its engine, not a level,
 *  like AB-JChess: a stronger engine can replace it without redefining a rung. */
export const KATAGO_JUNGLE_ENGINE_ID = 'katago-jungle';

/**
 * Binary + net identity, recorded per game so a configHash means something:
 * the KataGomo commit (katago-jungle.ref) and Kouza's b10c384 net dated
 * 2026-02-28 from Dandelion 4, then what we tell it beyond the position
 * (`guard3`: the repetition guard, gated on score from guard3, and the
 * no-capture count, 2026-12-16; `guard4`: the guard keeps the repeat when its
 * best alternative scores more than KATAGO_REPETITION_MAX_DROP below it,
 * 2026-12-17; `guard5`: the build carries katago-jungle.patch and every move
 * replays the game since its last capture under `repetitiondraw 3`, #1452). Bump it
 * when any of them moves; bot-engine-versions.ts parses it.
 */
export const KATAGO_JUNGLE_ENGINE_VERSION = 'animalchess2025-f7743af9-b10c384-20260228-guard5';

/** The GTP config the seat runs, in this directory (railpack also loads it). */
export const KATAGO_JUNGLE_CONFIG_FILE = 'katago-jungle-gtp.cfg';

export type KatagoJungleTier = {
  id: string;
  /** Search budget per stage of the move. 150 measured at 0.690 against
   *  MistyJungle over 50 games, indistinguishable from the 1,000 that scored
   *  0.705 over 200 (-0.015 ± 0.075). */
  visits: number;
  /** Latency ceiling for the whole move, process start included. */
  movetimeCapMs: number;
};

const KATAGO_JUNGLE_TIERS: ReadonlyMap<string, KatagoJungleTier> = new Map([
  [KATAGO_JUNGLE_ENGINE_ID, { id: KATAGO_JUNGLE_ENGINE_ID, visits: 150, movetimeCapMs: 6_000 }],
]);

export const KATAGO_JUNGLE_TIER_LIST: readonly KatagoJungleTier[] = [
  ...KATAGO_JUNGLE_TIERS.values(),
];

export function katagoJungleTierFor(engineId: string | undefined): KatagoJungleTier | null {
  if (!engineId) return null;
  return KATAGO_JUNGLE_TIERS.get(engineId) ?? null;
}

/** Binary or net: an env override, else the dev build, else the prod
 *  (railpack-fetched) location. Mirrors jungleEnginePath. */
function resolveAsset(envVar: string, dev: string[], candidates: string[], label: string): string {
  const explicit = process.env[envVar];
  if (explicit) {
    const resolved = resolve(explicit);
    if (!existsSync(resolved)) {
      throw new Error(`${envVar} points at ${resolved} but ${label} does not exist there`);
    }
    return resolved;
  }
  const home = process.env.HOME;
  if (home) {
    const devPath = resolve(home, ...dev);
    if (existsSync(devPath)) return devPath;
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`KataGo jungle ${label} not found. Set ${envVar}.`);
}

export function katagoJungleEnginePath(): string {
  return resolveAsset(
    'MISTBOARD_KATAGO_JUNGLE_ENGINE_PATH',
    ['projects', 'tools', 'KataGomo-animalchess', 'cpp', 'build', 'katago'],
    [resolve(process.cwd(), 'bin', 'katago-jungle'), '/app/bin/katago-jungle'],
    'binary',
  );
}

export function katagoJungleNetPath(): string {
  return resolveAsset(
    'MISTBOARD_KATAGO_JUNGLE_NET_PATH',
    ['projects', 'mistboard-engine', 'lab', 'jungle-katago-2026-09-21', 'b10c384nbt.bin.gz'],
    [
      resolve(process.cwd(), 'bin', 'katago-jungle-net.bin.gz'),
      '/app/bin/katago-jungle-net.bin.gz',
    ],
    'net',
  );
}

/** The repo's config (src/, or ../src from dist/); an env override for experiments. */
export function katagoJungleConfigPath(): string {
  const explicit = process.env.MISTBOARD_KATAGO_JUNGLE_CONFIG_PATH;
  if (explicit) {
    const resolved = resolve(explicit);
    if (!existsSync(resolved)) {
      throw new Error(
        `MISTBOARD_KATAGO_JUNGLE_CONFIG_PATH points at ${resolved} but the config does not exist there`,
      );
    }
    return resolved;
  }
  return resolveFsfVariantIniPath(KATAGO_JUNGLE_CONFIG_FILE);
}

/** True iff binary, net and config all resolve on this box: the seat is offered
 *  (and a room may be created against it) only then. */
export function katagoJungleAvailable(): boolean {
  try {
    katagoJungleEnginePath();
    katagoJungleNetPath();
    katagoJungleConfigPath();
    return true;
  } catch {
    return false;
  }
}

// The ceiling's stage split reserves this much for everything that is not a
// search, as it always has, so a move at the tier ceiling (10+5, untimed) is the
// same two 2.5 s stages it always was.
const STARTUP_RESERVE_MS = 1_000;
// Each stage searches at least this long, whatever the clock says. With only a
// handful of visits the second stage can answer "pass", which in this engine is
// a forfeit rather than a move (seen at 8 visits, never at 16 or more in
// linux/amd64 smoke runs); 300 ms is ~50 visits on the reference box.
const MIN_STAGE_MS = 300;

// A cold start: spawn and net load until the engine answers. Measured
// 2026-11-25: 437-518 ms on this Mac (12 runs); on prod the 1+1 game
// jgl_29484585 spent 2,230 ms on a move whose stages were both at the minimum,
// so the start there is ~1.63 s, about 3.3x this Mac. Only the first move after
// an idle close (or a crash) pays it; a prewarm at room creation hides it.
export const KATAGO_JUNGLE_STARTUP_MS = 1_650;
// What a move on the loaded process pays beyond its two stages: the setup
// replies and the two genmove round trips. A move at two 300 ms stages took
// 655 ms on this Mac (55 ms over, 2026-11-25); 3.3x for prod and rounded up.
export const KATAGO_JUNGLE_WARM_OVERHEAD_MS = 250;
/** The cheapest move KataGo can make on prod with the process loaded. */
export const KATAGO_JUNGLE_MIN_MOVE_MS = KATAGO_JUNGLE_WARM_OVERHEAD_MS + MIN_STAGE_MS * 2;
/** The same after a cold start, which only an idle close or a crash costs. */
export const KATAGO_JUNGLE_COLD_MIN_MOVE_MS = KATAGO_JUNGLE_STARTUP_MS + MIN_STAGE_MS * 2;
// Past both stages' maxTime the engine has had every chance to answer; a process
// still silent after this much more is stuck, and is killed.
const REPLY_SLACK_MS = 3_000;

/** Per-stage `maxTime` in seconds at the ceiling split for a `movetimeCapMs` budget. */
export function katagoStageSeconds(movetimeCapMs: number): number {
  const perStage = Math.max(MIN_STAGE_MS, (movetimeCapMs - STARTUP_RESERVE_MS) / 2);
  return Math.round(perStage) / 1000;
}

/**
 * Per-stage `maxTime` for a move whose whole wall budget is `movetimeCapMs`,
 * once it reaches the process after `waitedMs` (its queue wait, plus the start
 * when the process was cold). Never more than the ceiling split, so a move with
 * time to spare plays as it did; never less than the minimum stage.
 */
export function katagoStageSecondsForMove(movetimeCapMs: number, waitedMs = 0): number {
  const ceilingStage = Math.max(MIN_STAGE_MS, (movetimeCapMs - STARTUP_RESERVE_MS) / 2);
  const fitted = (movetimeCapMs - waitedMs - KATAGO_JUNGLE_WARM_OVERHEAD_MS) / 2;
  return Math.round(Math.max(MIN_STAGE_MS, Math.min(ceilingStage, fitted))) / 1000;
}

/** How long the loaded process may take to answer one move at a `movetimeCapMs` budget. */
export function katagoMoveDeadlineMs(movetimeCapMs: number): number {
  return Math.round(katagoStageSeconds(movetimeCapMs) * 1000) * 2 + REPLY_SLACK_MS;
}

/**
 * The no-capture plies the game has left before the kernel draws it, as the
 * engine's `mc` (maxmovesNoCapture) takes it: its own count restarts at 0 on
 * `setfen`, so the limit it is given is what remains of the kernel's 200. Both
 * count plies, both reset on a capture, and both rule a den entry first, so the
 * search reaches the draw on the ply the game would. `null` is a bare position
 * with no game behind it: the full 200.
 */
export function katagoNoCaptureLimit(state: JungleGameState | null): number {
  if (!state) return DEFAULT_JUNGLE_PROGRESS_CLOCK_LIMIT;
  return Math.max(1, DEFAULT_JUNGLE_PROGRESS_CLOCK_LIMIT - state.progressClock);
}

/** The occurrence of a position the patched engine scores as a draw: the
 *  kernel's, sent every move as `kata-set-rule repetitiondraw` (#1452). */
export const KATAGO_REPETITION_DRAW_COUNT = DEFAULT_JUNGLE_REPETITION_DRAW_COUNT;

/** One move the engine replays after the position it is set to. */
export type KatagoReplayMove = { mover: JungleColor; from: JungleSquare; to: JungleSquare };

/** The position to set and the moves to replay after it, so the engine's
 *  repetition count matches the kernel's. */
export type KatagoReplay = {
  /** Our engine FEN of the position after the game's last capture, or its start. */
  baseFen: string;
  moves: KatagoReplayMove[];
  /** `mc` at that position: what the kernel's 200 had left there. */
  noCaptureLimit: number;
};

/**
 * Where to start the engine and what to replay, from every position of the
 * game up to and including `state`. The start is the position after the last
 * capture: a capture removes a piece for good, so nothing before it can occur
 * again, and the replay stays under 200 plies (the no-capture draw ends the
 * game first). `mc` is set for that start, and the replayed plies bring the
 * engine's count to the game's, as in katagoNoCaptureLimit.
 *
 * Null when the history does not lead to `state` ply by ply (a gap, a missing
 * move, a different last position): the caller then sets the bare position, as
 * before the patch, rather than give the engine a wrong count.
 */
export function katagoReplayFromHistory(
  state: JungleGameState,
  history: readonly JungleGameState[],
): KatagoReplay | null {
  const last = history[history.length - 1];
  if (
    !last ||
    last.progressClock !== state.progressClock ||
    junglePositionRepetitionKey(last) !== junglePositionRepetitionKey(state)
  ) {
    return null;
  }
  let base = history.length - 1;
  while (base > 0 && history[base]!.progressClock !== 0) base -= 1;
  const moves: KatagoReplayMove[] = [];
  for (let i = base + 1; i < history.length; i += 1) {
    const before = history[i - 1]!;
    const after = history[i]!;
    if (
      before.status.type !== 'playing' ||
      !after.lastMove ||
      after.progressClock !== before.progressClock + 1
    ) {
      return null;
    }
    moves.push({ mover: before.status.turn, from: after.lastMove.from, to: after.lastMove.to });
  }
  const start = history[base]!;
  const noCaptureLimit = katagoNoCaptureLimit(start);
  if (moves.length >= noCaptureLimit) return null;
  return { baseFen: jungleStateToEngineFen(start), moves, noCaptureLimit };
}

/**
 * The GTP exchange for one move on the shared process: wipe what the last move
 * left (board, history, search tree), set the budget, the repetition rule, the
 * no-capture count and the full position, replay the moves since it, then the
 * two stages. No `quit`: the process stays for the next move.
 */
export function katagoMoveCommands(
  fen: string,
  mover: JungleColor,
  opts: {
    visits: number;
    movetimeCapMs: number;
    waitedMs?: number;
    /** Plies left to the no-capture draw (katagoNoCaptureLimit). Required: left
     *  out, the engine would assume a fresh count of 200 whatever the game's. */
    noCaptureLimit: number;
    /** Pieces (our squares) the first stage may not pick: the repetition re-search. */
    avoidFrom?: readonly JungleSquare[];
    /** Moves played after `fen`, replayed in order so the engine counts repeats
     *  (katagoReplayFromHistory); `mover` is the side to move after them. */
    replay?: readonly KatagoReplayMove[];
  },
): string[] {
  const { board, side } = toKatagoFen(fen);
  const colour = katagoGenmoveColor(mover);
  const stage = katagoStageSecondsForMove(opts.movetimeCapMs, opts.waitedMs ?? 0);
  // kata-genmove_analyze is genmove (same search, same choice, the move is played)
  // that also prints the root's candidates with their visits and win estimates,
  // which the repetition guard reads. `avoid <colour> <vertices> 1` bars those
  // vertices at the root only.
  const avoid =
    opts.avoidFrom && opts.avoidFrom.length > 0
      ? ` avoid ${colour} ${opts.avoidFrom.map(toKatagoVertex).join(',')} 1`
      : '';
  // maxVisits is the strength dial; maxTime is the ceiling, per genmove. Both are
  // set per call rather than baked into the config, so a tier is one place.
  // `mc` and `kata-set-rule` rebuild the engine's position from scratch
  // (gtp.cpp setRules), so they go before setfen, never after it. Each `play`
  // is one stage, as a genmove is: the piece, then its square.
  const noCaptureLimit = Math.max(1, Math.floor(opts.noCaptureLimit));
  const replay = (opts.replay ?? []).flatMap((move) => {
    const c = katagoGenmoveColor(move.mover);
    return [`play ${c} ${toKatagoVertex(move.from)}`, `play ${c} ${toKatagoVertex(move.to)}`];
  });
  return [
    'clear_board',
    'clear_cache',
    `kata-set-param maxVisits ${opts.visits}`,
    `kata-set-param maxTime ${stage.toFixed(3)}`,
    `kata-set-rule repetitiondraw ${KATAGO_REPETITION_DRAW_COUNT}`,
    `mc ${noCaptureLimit}`,
    `setfen ${board} ${side}`,
    ...replay,
    `kata-genmove_analyze ${colour}${avoid}`,
    `kata-genmove_analyze ${colour}`,
  ];
}

/** One root candidate from a kata-genmove_analyze reply, as the engine printed it. */
export type KatagoCandidate = {
  /** KataGo vertex ("G5") or "pass". */
  vertex: string;
  visits: number;
  /** Side-to-move win estimate, draws counted half (the seat's config leaves
   *  reportAnalysisWinratesAs unset, so the engine reports for the mover). */
  winrate: number;
  /** Share of draws in that estimate, 0..1 (this fork prints the draw rate, in
   *  percent, where Go KataGo prints scoreMean). */
  drawrate: number;
  /** The engine's own ranking, 0 best. */
  order: number;
};

/** Chance of winning outright: the win estimate less its half-counted draws. */
export function katagoWinChance(candidate: KatagoCandidate): number {
  return candidate.winrate - candidate.drawrate / 2;
}

export type KatagoStageAnalysis = {
  /** The vertex the stage played, or null on an error or an unreadable reply. */
  play: string | null;
  candidates: KatagoCandidate[];
};

/** Read one kata-genmove_analyze reply: "=\ninfo move .. info move ..\nplay G5". */
export function parseKatagoGenmoveAnalyze(reply: string | undefined): KatagoStageAnalysis {
  if (!reply || reply.startsWith('?')) return { play: null, candidates: [] };
  const lines = reply.split('\n').map((line) => line.trim());
  const play = /^play\s+(\S+)$/.exec(lines[lines.length - 1] ?? '')?.[1] ?? null;
  const info = [...lines].reverse().find((line) => line.startsWith('info '));
  const candidates: KatagoCandidate[] = [];
  for (const chunk of info ? info.split(/(?:^|\s)info\s+/).filter(Boolean) : []) {
    const field = (key: string) => new RegExp(`(?:^|\\s)${key}\\s+(\\S+)`).exec(chunk)?.[1];
    const vertex = field('move');
    const visits = Number(field('visits'));
    const winrate = Number(field('winrate'));
    const order = Number(field('order'));
    const drawPercent = Number(field('scoreMean'));
    if (!vertex || !Number.isFinite(visits) || !Number.isFinite(winrate)) continue;
    candidates.push({
      vertex,
      visits,
      winrate,
      drawrate: Number.isFinite(drawPercent) ? Math.min(1, Math.max(0, drawPercent / 100)) : 0,
      order: Number.isFinite(order) ? order : 1e9,
    });
  }
  return { play, candidates };
}

/** Our move for a stage-one candidate, when it is a square. */
function candidateMove(from: JungleSquare, candidate: KatagoCandidate): string | null {
  const to = fromKatagoVertex(candidate.vertex);
  return to ? `${from}${to}` : null;
}

/**
 * Whether playing `uci` in `state` lets the game end drawn by repetition: the
 * move itself makes a third occurrence, or it leaves the opponent a reply that
 * does. Counted by the kernel's own applyJungleMove and positionCounts, so the
 * guard and the game agree on what a repetition is.
 */
export function jungleMoveAllowsRepetitionDraw(state: JungleGameState, uci: string): boolean {
  const move = engineUciToJungleMove(uci);
  if (!move || !isJungleLegalMove(state, move)) return false;
  const after = applyJungleMove(state, move);
  if (after.status.type === 'finished') return after.status.reason === 'repetition';
  return getJungleLegalMoves(after).some((reply) => {
    const next = applyJungleMove(after, reply);
    return next.status.type === 'finished' && next.status.reason === 'repetition';
  });
}

/** The guard acts only when the engine scores the position (draws half) above
 *  this. A draw-heavy position scored 0.50 to 0.55 is level, and a draw there
 *  is fine. Not the outright win chance: in Jungle the draw share stays at
 *  60-75% in positions the engine is 15-19 times likelier to win than lose,
 *  and a gate on winning outright let three such games draw (2026-12-16
 *  match, games 17, 31, 45; scores 0.61-0.68). */
export const KATAGO_REPETITION_MIN_SCORE = 0.55;
/** An alternative must score above a draw (draws count half). */
export const KATAGO_REPETITION_DRAW_VALUE = 0.5;
/** An alternative is taken only if its score is at least the avoided move's
 *  score minus this margin; further below, the repeat stands. Without it a
 *  0.9993 repeat became a 0.5275 move and a 0.9912 one a 0.7139 move, and both
 *  games were lost (2026-12-17 rerun, games 4 and 8). */
export const KATAGO_REPETITION_MAX_DROP = 0.1;

/** A move the guard could play instead of the repeat, with its score. */
export type KatagoRepetitionAlternative = { move: string; winrate: number };

/** Whether an alternative scoring `winrate` may replace a repeat scoring
 *  `avoidedWinrate`: above a draw, and within KATAGO_REPETITION_MAX_DROP of it. */
export function katagoRepetitionAlternativeAcceptable(
  winrate: number,
  avoidedWinrate: number,
): boolean {
  return (
    winrate > KATAGO_REPETITION_DRAW_VALUE && winrate >= avoidedWinrate - KATAGO_REPETITION_MAX_DROP
  );
}

/** Of two refused alternatives, the one that scored higher. */
function betterRefused(
  a: KatagoRepetitionAlternative | null,
  b: KatagoRepetitionAlternative | null,
): KatagoRepetitionAlternative | null {
  if (!a) return b;
  if (!b) return a;
  return b.winrate > a.winrate ? b : a;
}

/**
 * The best stage-two alternative for the piece already picked: the engine's own
 * candidates in its order, searched (visits > 0), legal, not themselves a
 * repetition draw, scored above a draw and within KATAGO_REPETITION_MAX_DROP
 * of the avoided move (`pick`, null when there is none). `refused` is the
 * highest-scoring candidate that passed everything but that margin, for the
 * decision record.
 */
export function katagoRepetitionAlternative(
  state: JungleGameState,
  from: JungleSquare,
  stageTwo: KatagoStageAnalysis,
  exclude: string,
  avoidedWinrate: number,
): { pick: KatagoRepetitionAlternative | null; refused: KatagoRepetitionAlternative | null } {
  const ranked = [...stageTwo.candidates].sort((a, b) => a.order - b.order);
  let refused: KatagoRepetitionAlternative | null = null;
  for (const candidate of ranked) {
    if (candidate.visits <= 0 || candidate.winrate <= KATAGO_REPETITION_DRAW_VALUE) continue;
    const move = candidateMove(from, candidate);
    if (!move || move === exclude) continue;
    const parsed = engineUciToJungleMove(move);
    if (!parsed || !isJungleLegalMove(state, parsed)) continue;
    if (jungleMoveAllowsRepetitionDraw(state, move)) continue;
    if (!katagoRepetitionAlternativeAcceptable(candidate.winrate, avoidedWinrate)) {
      refused = betterRefused(refused, { move, winrate: candidate.winrate });
      continue;
    }
    return { pick: { move, winrate: candidate.winrate }, refused };
  }
  return { pick: null, refused };
}

/** The engine's estimate of the move a stage pair played: stage two's entry for
 *  the square it picked, else stage one's for the piece. */
export function katagoPlayedCandidate(
  stageOne: KatagoStageAnalysis,
  stageTwo: KatagoStageAnalysis,
): KatagoCandidate | null {
  const pick = (stage: KatagoStageAnalysis) =>
    stage.play === null
      ? undefined
      : stage.candidates.find((c) => c.vertex.toUpperCase() === stage.play?.toUpperCase());
  return pick(stageTwo) ?? pick(stageOne) ?? null;
}

export type KatagoJungleResult = {
  /** The move in our coordinates ("a1b1"), or null when the engine passed,
   *  resigned, refused the position or answered with something that is not a square. */
  best: string | null;
  /** What it was asked for and what it spent, for the decision artifact. */
  visits: number;
  elapsedMs: number;
  /** Whether the move found the process loaded ('warm') or started it ('cold'). */
  process: 'warm' | 'cold';
  /** Queue wait plus any start, before the move's commands were sent. */
  waitedMs: number;
  /** The raw GTP replies, kept for the artifact when something goes wrong. */
  replies: string[];
  /** The engine's win estimate for the move it played (mover's view, draws half). */
  winrate: number | null;
  /** The engine's chance of winning outright with its first choice (draws excluded). */
  winChance: number | null;
  /** Set when the engine's first choice let the game be drawn by repetition
   *  while it gave itself more than an even chance of winning outright: what it
   *  wanted and what happened. */
  repetition: KatagoRepetitionGuard | null;
} & KatagoMoveTiming;

export type KatagoRepetitionGuard = {
  /** The engine's first choice, which allowed the draw. */
  avoided: string;
  avoidedWinrate: number;
  /** 'square': another square for the same piece, from the search already run;
   *  'piece': a second search barring that piece; 'kept': no alternative scored
   *  above a draw and within KATAGO_REPETITION_MAX_DROP of the first choice, so
   *  the first choice stands. */
  outcome: 'square' | 'piece' | 'kept';
  /** On 'kept' only: the best alternative that scored above a draw but was
   *  refused for falling more than KATAGO_REPETITION_MAX_DROP below the first
   *  choice. Absent when nothing scored above a draw. */
  refused?: KatagoRepetitionAlternative;
};

/** Where one move's wall time went, as the decision record stores it. */
export type KatagoMoveTiming = {
  /** Behind other games' moves on the shared process. */
  queuedMs: number;
  /** Spawn and net load paid by this move; 0 when warm. */
  startMs: number;
  /** The search itself: commands sent to last reply. */
  searchMs: number;
  /** The start replaced a process a failure had killed. */
  restart: boolean;
};

// The queue waits out a cold start and two worst-case moves at the live 6 s
// ceiling (the one running and the one ahead): 26 s, under the 30 s cap
// MISTBOARD_KATAGO_JUNGLE_QUEUE_TIMEOUT_MS is clamped to.
export const KATAGO_JUNGLE_QUEUE_TIMEOUT_MS =
  KATAGO_SESSION_START_TIMEOUT_MS +
  2 * katagoMoveDeadlineMs(KATAGO_JUNGLE_TIERS.get(KATAGO_JUNGLE_ENGINE_ID)!.movetimeCapMs);

/** The GTP command line for the seat's binary, net and config. */
export function katagoJungleCommand(): { bin: string; args: string[] } {
  return {
    bin: katagoJungleEnginePath(),
    args: ['gtp', '-model', katagoJungleNetPath(), '-config', katagoJungleConfigPath()],
  };
}

let sharedSession: KatagoJungleSession | null = null;

/** The one process every jungle game shares; created on first use. */
export function katagoJungleSession(): KatagoJungleSession {
  sharedSession ??= new KatagoJungleSession({
    spawner: gtpProcessSpawner(katagoJungleCommand),
    queueTimeoutMs: () =>
      boundedEnvInt(
        'MISTBOARD_KATAGO_JUNGLE_QUEUE_TIMEOUT_MS',
        KATAGO_JUNGLE_QUEUE_TIMEOUT_MS,
        100,
        30_000,
      ),
  });
  return sharedSession;
}

/** Shutdown: kill the process and fail anything queued. The next use starts afresh. */
export function closeKatagoJungleSession(): void {
  sharedSession?.close('shut down');
  sharedSession = null;
}

/**
 * Load the net now, so a new game's first move does not pay it. Called when a
 * room is created against the KataGo seat; a no-op where the assets do not
 * resolve, and a failure is only logged (the move itself retries the start).
 */
export function prewarmKatagoJungle(session: KatagoJungleSession = katagoJungleSession()): void {
  if (!katagoJungleAvailable()) return;
  void session.prewarm().catch((err: Error) => {
    logger.warn({ kind: 'katago_jungle_prewarm_failed', error: err.message });
  });
}

// The repetition re-search (a second request barring the piece) runs only when
// the move's budget has this much room: under clock pressure the first choice
// stands, since a second search there costs time the clock may not have.
export const KATAGO_REPETITION_RESEARCH_MIN_BUDGET_MS = 3_000;

type KatagoRequestOutcome = Awaited<ReturnType<KatagoJungleSession['request']>>;

/** Stage one and two of a move's request, when its setup was accepted. */
function stagesOf(result: KatagoRequestOutcome): {
  best: string | null;
  one: KatagoStageAnalysis;
  two: KatagoStageAnalysis;
} {
  // Everything before the two genmoves is setup (rules, position, replay); a
  // refusal of any is no move. A binary without katago-jungle.patch refuses
  // `kata-set-rule repetitiondraw`, so it fails here, loudly, every move.
  const refused = result.replies.slice(0, -2).some((reply) => reply.startsWith('?'));
  if (refused)
    return {
      best: null,
      one: parseKatagoGenmoveAnalyze(undefined),
      two: parseKatagoGenmoveAnalyze(undefined),
    };
  const n = result.replies.length;
  return {
    best: katagoMoveFromReplies(result.replies),
    one: parseKatagoGenmoveAnalyze(result.replies[n - 2]),
    two: parseKatagoGenmoveAnalyze(result.replies[n - 1]),
  };
}

/**
 * One move from a full-board FEN. The FEN is server-built and trusted; the
 * engine's reply is not, so a vertex it does not recognise comes back as null
 * and the caller's engine-move guard decides what to do (it validates every
 * engine move against the kernel before it is appended, as it does for every
 * other engine). A timeout or a dead process rejects; the session has already
 * killed it, and the next move starts a fresh one.
 *
 * Given the game `state` (its positionCounts are the kernel's repetition
 * record), the move also passes the repetition guard: when the engine's choice
 * lets the game be drawn by repetition (a third occurrence by this move or by
 * any reply) and it gives itself more than an even chance of winning outright
 * (draws excluded), it plays instead its best
 * alternative that does not, still scores above a draw, and scores no more than
 * KATAGO_REPETITION_MAX_DROP below its choice. First another square
 * for the same piece from the search it already ran, then, budget allowing, a
 * second search with that piece barred. Losing or level, it keeps its choice: a
 * draw is then welcome. With no alternative inside the margin it keeps it too.
 *
 * The state also sets the engine's no-capture count (katagoNoCaptureLimit), so
 * it is required: a caller that forgot it would get a bot blind to both draws.
 * `null` says there is no game behind the position (a benchmark, a probe): no
 * repetition guard, and a fresh count of 200. With `history` (every position of
 * the game up to `state`) the engine is set to the position after the last
 * capture and replays the moves since, so its own search scores a third
 * occurrence as the draw it is; without it, or when it does not lead to
 * `state`, the engine gets the bare position and only the guard sees repeats.
 */
export async function katagoJungleMove(
  fen: string,
  mover: JungleColor,
  opts: KatagoJungleMoveOptions,
): Promise<KatagoJungleResult> {
  const visits = opts.visits ?? 150;
  const movetimeCapMs = opts.movetimeCapMs ?? 6_000;
  const session = opts.session ?? katagoJungleSession();
  const replay =
    opts.state && opts.history ? katagoReplayFromHistory(opts.state, opts.history) : null;
  if (opts.state && opts.history && !replay) {
    logger.warn({ kind: 'katago_jungle_history_mismatch', plies: opts.history.length });
  }
  const positionFen = replay?.baseFen ?? fen;
  const noCaptureLimit = replay?.noCaptureLimit ?? katagoNoCaptureLimit(opts.state);
  // The stage time is set when the move reaches the process, from what is left
  // of its budget: the seat's clock is charged the wall time, wait included.
  const ask = (spentMs: number, avoidFrom?: readonly JungleSquare[]) =>
    session.request(({ waitedMs }) => ({
      commands: katagoMoveCommands(positionFen, mover, {
        visits,
        movetimeCapMs,
        waitedMs: spentMs + waitedMs,
        noCaptureLimit,
        avoidFrom,
        replay: replay?.moves,
      }),
      deadlineMs:
        Math.round(katagoStageSecondsForMove(movetimeCapMs, spentMs + waitedMs) * 1000) * 2 +
        REPLY_SLACK_MS,
    }));
  const first = await ask(0);
  const firstStages = stagesOf(first);
  let best = firstStages.best;
  const played = katagoPlayedCandidate(firstStages.one, firstStages.two);
  let winrate = played?.winrate ?? null;
  let repetition: KatagoRepetitionGuard | null = null;
  const requests = [first];

  const state = opts.state;
  if (
    state &&
    best &&
    played &&
    played.winrate > KATAGO_REPETITION_MIN_SCORE &&
    jungleMoveAllowsRepetitionDraw(state, best)
  ) {
    const avoided = best;
    const avoidedWinrate = played.winrate;
    const piece = avoided.slice(0, 2) as JungleSquare;
    const samePiece = katagoRepetitionAlternative(
      state,
      piece,
      firstStages.two,
      avoided,
      avoidedWinrate,
    );
    let pick = samePiece.pick;
    let refused = samePiece.refused;
    let outcome: KatagoRepetitionGuard['outcome'] = 'square';
    if (!pick && movetimeCapMs >= KATAGO_REPETITION_RESEARCH_MIN_BUDGET_MS) {
      const second = await ask(first.totalMs, [piece]);
      requests.push(second);
      const stages = stagesOf(second);
      const secondWinrate = katagoPlayedCandidate(stages.one, stages.two)?.winrate ?? null;
      if (stages.best && stages.best.slice(0, 2) !== piece) {
        if (
          secondWinrate !== null &&
          secondWinrate > KATAGO_REPETITION_DRAW_VALUE &&
          !jungleMoveAllowsRepetitionDraw(state, stages.best)
        ) {
          const candidate = { move: stages.best, winrate: secondWinrate };
          if (katagoRepetitionAlternativeAcceptable(secondWinrate, avoidedWinrate)) {
            pick = candidate;
          } else {
            refused = betterRefused(refused, candidate);
          }
        }
        if (!pick) {
          const otherSquare = katagoRepetitionAlternative(
            state,
            stages.best.slice(0, 2) as JungleSquare,
            stages.two,
            stages.best,
            avoidedWinrate,
          );
          pick = otherSquare.pick;
          refused = betterRefused(refused, otherSquare.refused);
        }
      }
      outcome = 'piece';
    }
    if (pick) {
      best = pick.move;
      winrate = pick.winrate;
    } else {
      outcome = 'kept';
    }
    repetition =
      outcome === 'kept' && refused
        ? { avoided, avoidedWinrate, outcome, refused }
        : { avoided, avoidedWinrate, outcome };
    logger.info({
      kind: 'katago_jungle_repetition_guard',
      avoided,
      avoided_winrate: avoidedWinrate,
      win_chance: katagoWinChance(played),
      outcome,
      played: best,
      winrate,
      ...(repetition.refused
        ? { refused: repetition.refused.move, refused_winrate: repetition.refused.winrate }
        : {}),
    });
  }

  const sum = (key: 'totalMs' | 'waitedMs' | 'queuedMs' | 'startMs') =>
    requests.reduce((total, r) => total + r[key], 0);
  const elapsedMs = sum('totalMs');
  const waitedMs = sum('waitedMs');
  return {
    best,
    visits,
    elapsedMs,
    process: first.warm ? 'warm' : 'cold',
    waitedMs,
    replies: requests.flatMap((r) => r.replies),
    winrate,
    winChance: played ? katagoWinChance(played) : null,
    repetition,
    queuedMs: sum('queuedMs'),
    startMs: sum('startMs'),
    searchMs: Math.max(0, elapsedMs - waitedMs),
    restart: requests.some((r) => r.restart),
  };
}

export type KatagoJungleMoveOptions = {
  visits?: number;
  movetimeCapMs?: number;
  session?: KatagoJungleSession;
  /** The game the position is from, or null for a bare position (see katagoJungleMove). */
  state: JungleGameState | null;
  /** Every position of that game from its start to `state` inclusive; the
   *  engine replays the moves since the last capture (katagoReplayFromHistory). */
  history?: readonly JungleGameState[];
};

/** What the jungle seat and the EvE runner record for a KataGo move. */
export type KatagoJungleEval = UciEval & {
  process?: 'warm' | 'cold';
  katago?: KatagoMoveTiming;
  /** The engine's win estimate for the move played, and the repetition guard's
   *  record when it acted. */
  winrate?: number | null;
  repetition?: KatagoRepetitionGuard | null;
};

/**
 * The same move in the shape the jungle seat and the EvE runner record for every
 * engine (UciEval). KataGo reports no score or depth on this path, so those stay
 * empty and only the move and the wall time are real.
 */
export async function katagoJungleLiveEngineMove(
  fen: string,
  mover: JungleColor,
  opts: KatagoJungleMoveOptions,
): Promise<KatagoJungleEval> {
  const result = await katagoJungleMove(fen, mover, opts);
  if (result.best === null) {
    logger.warn({
      kind: 'katago_jungle_no_move',
      // An analyze reply carries every candidate's PV; the head says enough.
      replies: result.replies.slice(-4).map((reply) => reply.slice(0, 200)),
      elapsed_ms: result.elapsedMs,
    });
  }
  return {
    best: result.best,
    cp: null,
    mate: null,
    depth: 0,
    timeMs: result.elapsedMs,
    process: result.process,
    katago: {
      queuedMs: result.queuedMs,
      startMs: result.startMs,
      searchMs: result.searchMs,
      restart: result.restart,
    },
    winrate: result.winrate,
    repetition: result.repetition,
  };
}

/**
 * The move out of a GTP transcript, or null.
 *
 * The two halves of the move are the LAST two vertex replies: everything before
 * them acknowledges a parameter or the position, and those acknowledgements are
 * empty ("= "), so they cannot be mistaken for a square. A pass, a resignation
 * or an error ("?") leaves fewer than two, which is null rather than a guess:
 * the engine-move guard turns that into the same retry, then resignation, every
 * other engine's bad reply gets.
 */
export function katagoMoveFromReplies(replies: readonly string[]): string | null {
  // Both halves must be the last two replies that carry anything: "= G1" then
  // "= pass" is a forfeited move, not G1 paired with an earlier vertex. A
  // kata-genmove_analyze reply ("=\ninfo ...\nplay G1") carries its vertex on
  // the last line.
  const tail = replies
    .filter((reply) => reply.replace(/^[=?]\s*/, '').trim() !== '')
    .slice(-2)
    .map((reply) => {
      if (reply.startsWith('?')) return null;
      const lines = reply.split('\n');
      const text = lines.length > 1 ? (lines[lines.length - 1] ?? '') : reply;
      return /^(?:=|play)\s*([A-Ga-g][1-9])\s*$/.exec(text.trim())?.[1] ?? null;
    });
  if (tail.length < 2 || !tail[0] || !tail[1]) return null;
  const from = fromKatagoVertex(tail[0]);
  const to = fromKatagoVertex(tail[1]);
  return from && to ? `${from}${to}` : null;
}
