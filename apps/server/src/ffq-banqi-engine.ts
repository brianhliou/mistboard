// Hidden admin FFQ playtest (#809). No release asset is installed yet.
import { accessSync, constants, statSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  type EngineTurnRequest,
  type EngineTurnResponse,
  FFQ_BANQI_LADDER,
  type FFQBanqiMove,
  type FFQBanqiPlayerView,
} from '@mistboard/game';
import { LONG_CLOCK_POOL_QUEUE_TIMEOUT_MS } from './engine-time-budget.js';
import type { EngineId } from './engines/types.js';
import { runUciEval, UciEnginePool, type UciEval } from './uci-engine-harness.js';

export const FFQ_BANQI_ENGINE_ID = 'misty-ffq-banqi';
export const FFQ_BANQI_ENGINE_NAME = 'MistyFFQ';
// Engine source: github.com/brianhliou/misty-ffq-banqi v0.1.0 (scripts/fetch-release-asset.sh).
export const FFQ_BANQI_ENGINE_VERSION = '0.1.0';
export const FFQ_BANQI_ENGINE_BINARY = 'ffq-banqi-engine';
export const FFQ_BANQI_ENGINE_MOVETIME_CAP_MS = 3_000;
export const FFQ_BANQI_RANDOM_ENGINE_ID = 'misty-ffq-banqi-level-1';
export type FFQBanqiEngineTier = {
  id: EngineId;
  /** The level the id was offered as; a retired tier keeps its old level. */
  level: number;
  nodes: number;
  movetimeCapMs: number;
  evaluation: 'random' | 'classical';
  /** A rung of the eight-level ladder (to 2026-12-03): resolvable, never offered. */
  retired?: true;
};
// Seven classical levels; level 8 is held for a trained net (#1331). Provisional,
// as TK's first ladder was: calibrate with paired EvE runs before any rating claim.
export const FFQ_BANQI_PLAYABLE_ENGINES: readonly FFQBanqiEngineTier[] = FFQ_BANQI_LADDER.map(
  (rung) => ({
    id: rung.id,
    level: rung.level,
    nodes: rung.nodes,
    movetimeCapMs: rung.movetimeCapMs ?? FFQ_BANQI_ENGINE_MOVETIME_CAP_MS,
    evaluation: rung.nodes === 0 ? 'random' : 'classical',
  }),
);
// The eight-level ladder's L5-L8, whose node budgets the re-level changed. Games,
// participant rows and engine-version rows store these ids, so each keeps the
// level and search it was played at; a room still on one keeps playing it. The
// stored review analysis also runs on level-7 (25k nodes, ffq-banqi-analysis.ts).
export const FFQ_BANQI_RETIRED_ENGINES: readonly FFQBanqiEngineTier[] = (
  [
    [5, 5_000],
    [6, 10_000],
    [7, 25_000],
    [8, 50_000],
  ] as const
).map(([level, nodes]) => ({
  id: `misty-ffq-banqi-level-${level}`,
  level,
  nodes,
  movetimeCapMs: FFQ_BANQI_ENGINE_MOVETIME_CAP_MS,
  evaluation: 'classical',
  retired: true,
}));
export const FFQ_BANQI_ALL_ENGINE_TIERS: readonly FFQBanqiEngineTier[] = [
  ...FFQ_BANQI_PLAYABLE_ENGINES,
  ...FFQ_BANQI_RETIRED_ENGINES,
];
/** Resolves every FFQ id a room or record may hold, retired rungs included. */
export function ffqBanqiEngineTierFor(id: string | undefined): FFQBanqiEngineTier | null {
  return FFQ_BANQI_ALL_ENGINE_TIERS.find((tier) => tier.id === id) ?? null;
}
/** An FFQ engine seat (live rooms, replays, records), retired rungs included. */
export const isFFQBanqiEngineClientId = (id: string | undefined): boolean =>
  ffqBanqiEngineTierFor(id) !== null;
/** An id a new game may seat: the current ladder only. */
export const isFFQBanqiLadderEngineId = (id: string | undefined): boolean =>
  FFQ_BANQI_PLAYABLE_ENGINES.some((tier) => tier.id === id);
export const ffqBanqiEngineDisplayName = (id: string): string => {
  const tier = ffqBanqiEngineTierFor(id);
  return tier ? `Misty Level ${tier.level}` : id;
};
/**
 * L7's version since its search went from 50k to 1M nodes under the same id
 * (2026-12-17): the stamp keeps its ratings and records apart from the old search's.
 */
export const FFQ_BANQI_FULL_LEVEL_7_ID = 'misty-ffq-banqi-classical-level-7';
export const FFQ_BANQI_FULL_LEVEL_7_VERSION = `${FFQ_BANQI_ENGINE_VERSION} · full-20261217`;
export const ffqBanqiEngineVersion = (id: string | undefined): string | null =>
  !isFFQBanqiEngineClientId(id)
    ? null
    : id === FFQ_BANQI_FULL_LEVEL_7_ID
      ? FFQ_BANQI_FULL_LEVEL_7_VERSION
      : FFQ_BANQI_ENGINE_VERSION;

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
export function ffqBanqiEnginePath(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
): string | null {
  const explicit = env.MISTBOARD_FFQ_BANQI_ENGINE_PATH;
  const candidates = explicit
    ? [resolve(explicit)]
    : [resolve(cwd, 'bin', FFQ_BANQI_ENGINE_BINARY), `/app/bin/${FFQ_BANQI_ENGINE_BINARY}`];
  return candidates.find(executable) ?? null;
}
/** The ladder's strongest level, which the EvE worker capability checks. */
export const FFQ_BANQI_STRONGEST_ENGINE_ID = FFQ_BANQI_PLAYABLE_ENGINES.at(-1)!.id;
export function ffqBanqiEngineAvailable(id: string = FFQ_BANQI_STRONGEST_ENGINE_ID): boolean {
  const tier = ffqBanqiEngineTierFor(id);
  return tier !== null && (tier.evaluation === 'random' || ffqBanqiEnginePath() !== null);
}
// The protocol retains FFQ's integer coordinates. Both view and FEN contain
// only the bot seat's public facts; no event log, setup, seed or deal crosses it.
export type FFQBanqiEngineRequest = EngineTurnRequest<FFQBanqiMove> & {
  gameSpecId: 'ffq-banqi';
  position: { view: FFQBanqiPlayerView; fen: string };
  nodes: number;
  movetimeCapMs: number;
};
export type FFQBanqiEngineResponse = EngineTurnResponse<FFQBanqiMove> & {
  /** UCI score, from the side to move's POV; absent for scoreless providers. */
  cp?: number | null;
  mate?: number | null;
  /** The whole search report (depth, nodes, PV) for the engine-decision artifact. */
  search?: UciEval;
};
export type FFQBanqiEngineProvider = (
  request: FFQBanqiEngineRequest,
) => Promise<FFQBanqiEngineResponse>;
export const ffqBanqiMoveToUci = (move: FFQBanqiMove): string => {
  const square = (n: number) => `${String.fromCharCode(97 + (n % 4))}${Math.floor(n / 4)}`;
  return `${square(move.from)}${square(move.to)}`;
};
export function uciToFFQBanqiMove(uci: string): FFQBanqiMove | null {
  if (!/^[a-d][0-7][a-d][0-7]$/.test(uci)) return null;
  const square = (s: string) => Number(s[1]) * 4 + s.charCodeAt(0) - 97;
  return { from: square(uci.slice(0, 2)), to: square(uci.slice(2)) };
}
export function buildFFQBanqiEngineCommands(request: FFQBanqiEngineRequest): string[] {
  return [
    'uci',
    'ucinewgame',
    'isready',
    `position fen ${request.position.fen}`,
    `go nodes ${request.nodes} movetime ${request.movetimeCapMs}`,
  ];
}
const pool = new UciEnginePool({
  name: 'ffq-banqi',
  maxProcessesEnvVar: 'MISTBOARD_FFQ_BANQI_MAX_PROCESSES',
  queueTimeoutEnvVar: 'MISTBOARD_FFQ_BANQI_QUEUE_TIMEOUT_MS',
  defaultMaxProcesses: 2,
  // Level 7 holds a slot for up to its 8 s backstop.
  defaultQueueTimeoutMs: LONG_CLOCK_POOL_QUEUE_TIMEOUT_MS,
  queueTimeoutMessage: 'FFQ banqi engine concurrency queue timed out',
});
export const ffqBanqiLiveEngineMove: FFQBanqiEngineProvider = async (request) => {
  const bin = ffqBanqiEnginePath();
  if (!bin)
    throw new Error(
      'FFQ banqi engine unavailable: set MISTBOARD_FFQ_BANQI_ENGINE_PATH to an executable ffq-banqi-engine',
    );
  const release = await pool.acquire();
  try {
    const result = await runUciEval({
      bin,
      commands: buildFFQBanqiEngineCommands(request),
      timeoutMs: request.movetimeCapMs + 4_000,
      timeoutMessage: 'FFQ banqi engine move timed out',
    });
    const move = result.best ? uciToFFQBanqiMove(result.best) : null;
    if (
      !move ||
      !request.legalMoves.some((legal) => legal.from === move.from && legal.to === move.to)
    )
      throw new Error('FFQ banqi engine returned no legal move');
    return {
      protocolVersion: request.protocolVersion,
      gameId: request.gameId,
      sessionId: request.sessionId,
      move,
      cp: result.cp,
      mate: result.mate,
      search: result,
    };
  } finally {
    release();
  }
};
