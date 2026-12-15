// Match harness for the Go bot (#1231, slice 2): plays seeded games between
// two players through the rules kernel and scores them by area after the
// bot's own dead-stone estimate. Used by go-bot.test.ts and the calibration
// runs; not exported from the package index.

import { chooseGoMove, estimateGoDeadStones, type GoBotLevel, goBotSeed } from './go-bot.js';
import type { GoPlayoutPolicy } from './go-playout-board.js';
import { GoPlayoutBoard, GoRng } from './go-playout-board.js';
import {
  createGoState,
  type GoBoardSize,
  type GoColor,
  type GoMove,
  type GoState,
  getGoLegalPoints,
  playGoMove,
  scoreGo,
} from './variants-go.js';

/** Returns a move, or 'resign'. `ply` counts from 0 in the game. */
export type GoMatchPlayer = (state: GoState, ply: number, gameSeed: number) => GoMove | 'resign';

/** Uniform over the kernel's legal points that do not fill the mover's own eye; pass when none. */
export function goRandomPlayer(): GoMatchPlayer {
  return (state, ply, gameSeed) => {
    const rng = new GoRng(goBotSeed(gameSeed ^ 0x2545f491, ply));
    const board = GoPlayoutBoard.fromState(state);
    const me = state.turn === 'black' ? 1 : 2;
    const choices = getGoLegalPoints(state).filter(
      (point) => !board.isEyeish(board.geo.toPad[point], me),
    );
    if (choices.length === 0) return { type: 'pass' };
    return { type: 'place', point: choices[rng.int(choices.length)] };
  };
}

export function goBotPlayer(
  level: GoBotLevel,
  extra: { maxPlayouts?: number; playoutPolicy?: GoPlayoutPolicy; salt?: number } = {},
): GoMatchPlayer {
  return (state, ply, gameSeed) => {
    const decision = chooseGoMove(state, {
      level,
      seed: goBotSeed(gameSeed ^ (extra.salt ?? 0), ply),
      maxPlayouts: extra.maxPlayouts,
      playoutPolicy: extra.playoutPolicy,
    });
    return decision.resign ? 'resign' : decision.move;
  };
}

export type GoGameRecord = {
  readonly winner: GoColor | null;
  readonly margin: number;
  readonly plies: number;
  readonly ending: 'passes' | 'resign' | 'ply-cap';
};

export type GoGameOptions = {
  readonly size: GoBoardSize;
  readonly komi?: number;
  readonly seed: number;
  /** Playouts for the arbiter's dead-stone estimate (default 1,000 on 9x9). */
  readonly arbiterPlayouts?: number;
  /** Plies before the game is scored as it stands (default 4 x points). */
  readonly maxPlies?: number;
};

/** Plays one game. An illegal move throws: it is a bug, never a loss. */
export function playGoGame(
  black: GoMatchPlayer,
  white: GoMatchPlayer,
  options: GoGameOptions,
): GoGameRecord {
  let state = createGoState({ size: options.size, komi: options.komi });
  const points = options.size * options.size;
  const cap = options.maxPlies ?? 4 * points;
  let plies = 0;
  while (state.phase === 'play' && plies < cap) {
    const player = state.turn === 'black' ? black : white;
    const move = player(state, plies, options.seed);
    if (move === 'resign') {
      return {
        winner: state.turn === 'black' ? 'white' : 'black',
        margin: 0,
        plies,
        ending: 'resign',
      };
    }
    const played = playGoMove(state, move);
    if (!played.ok) throw new Error(`Illegal Go move at ply ${plies}: ${played.reason}`);
    state = played.state;
    plies += 1;
  }
  const dead = estimateGoDeadStones(state, {
    seed: goBotSeed(options.seed, 0x7fff),
    playouts: options.arbiterPlayouts ?? Math.max(200, Math.round((1000 * 81) / points)),
  });
  const scored = scoreGo(state, dead);
  if (!scored.ok) throw new Error('Go match: scoring failed');
  return {
    winner: scored.score.winner,
    margin: scored.score.margin,
    plies,
    ending: state.phase === 'play' ? 'ply-cap' : 'passes',
  };
}

export type GoMatchResult = {
  readonly games: number;
  /** Wins for `a`, counting a draw as half. */
  readonly aScore: number;
  readonly aWins: number;
  readonly bWins: number;
  readonly draws: number;
  readonly resigns: number;
  readonly plyCaps: number;
  readonly records: readonly GoGameRecord[];
};

/** `games` games, `a` taking Black in the even-numbered ones. */
export function runGoMatch(
  a: GoMatchPlayer,
  b: GoMatchPlayer,
  options: {
    size: GoBoardSize;
    komi?: number;
    games: number;
    seed: number;
    first?: number;
    arbiterPlayouts?: number;
  },
): GoMatchResult {
  let aWins = 0;
  let bWins = 0;
  let draws = 0;
  let resigns = 0;
  let plyCaps = 0;
  const records: GoGameRecord[] = [];
  const first = options.first ?? 0;
  for (let g = first; g < first + options.games; g += 1) {
    const aBlack = g % 2 === 0;
    const record = playGoGame(aBlack ? a : b, aBlack ? b : a, {
      size: options.size,
      komi: options.komi,
      seed: goBotSeed(options.seed, g),
      arbiterPlayouts: options.arbiterPlayouts,
    });
    records.push(record);
    if (record.ending === 'resign') resigns += 1;
    if (record.ending === 'ply-cap') plyCaps += 1;
    if (record.winner === null) draws += 1;
    else if ((record.winner === 'black') === aBlack) aWins += 1;
    else bWins += 1;
  }
  return {
    games: options.games,
    aScore: aWins + draws / 2,
    aWins,
    bWins,
    draws,
    resigns,
    plyCaps,
    records,
  };
}

/** Wilson 95% interval for a score of `k` out of `n`. */
export function wilsonInterval(k: number, n: number): [number, number] {
  if (n === 0) return [0, 1];
  const z = 1.959964;
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}
