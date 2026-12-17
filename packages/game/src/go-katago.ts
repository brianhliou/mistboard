// KataGo for the Go 9x9 levels (#1231): the level table and the GTP
// dialect, kept beside the kernel so the live bot (apps/server) and the ladder
// script (scripts/go-katago-ladder.ts) speak it the same way: the engine we
// rated is the engine we serve.
//
// Levels 1 to 8 on an empty 9x9 start are KataGo only, and
// fail closed (decided 2026-12-13): a server without the level's net, or a
// KataGo move that fails, ends the game as an engine failure, never a weaker
// stand-in. GTP coordinates are the kernel's own (columns A-T without I, rows
// from the bottom), so a move needs no translation beyond formatGoMove.

import type { GoBotLevel } from './go-bot.js';
import { GoPlayoutBoard, GoRng } from './go-playout-board.js';
import {
  checkGoMove,
  createGoState,
  formatGoMove,
  type GoMove,
  type GoState,
  getGoLegalPoints,
  goPosition,
  parseGoMove,
} from './variants-go.js';

/** `small` is b6c96, `large` b10c128, `kata9x9` the 9x9 finetune
 * kata9x9-b18c384nbt-20231025 (the game review's net, run in its own GTP
 * process for level 8), and `human` the b6c96 main net with KataGo's Human SL
 * model (b18c384nbt-humanv0) loaded beside it. */
export type GoKatagoNet = 'small' | 'large' | 'kata9x9' | 'human';

/** The search keys set before every genmove. Every level sets every key, so a
 * level sharing a warm process never inherits the previous level's values. */
export const GO_KATAGO_PARAM_KEYS = [
  'maxVisits',
  'chosenMoveTemperature',
  'chosenMoveTemperatureEarly',
  'chosenMovePrune',
  'chosenMoveTemperatureOnlyBelowProb',
] as const;
export type GoKatagoParamKey = (typeof GO_KATAGO_PARAM_KEYS)[number];

/** The Human SL keys, set before every genmove on the human process (and only
 * there: KataGo refuses them without a human model). */
export const GO_KATAGO_HUMAN_PARAM_KEYS = [
  'humanSLProfile',
  'humanSLChosenMoveProp',
  'humanSLChosenMoveIgnorePass',
] as const;

/** A KataGo Human SL profile: a rank in the 2016 pre-AlphaZero style. */
export type GoKatagoHumanProfile = `preaz_${number}${'k' | 'd'}`;

const HUMAN_PROFILE = /^preaz_(?:(?:[1-9]|1\d|20)k|[1-9]d)$/;

export function isGoKatagoHumanProfile(value: string): value is GoKatagoHumanProfile {
  return HUMAN_PROFILE.test(value);
}

type GoKatagoSpecBase = {
  readonly params: Readonly<Record<GoKatagoParamKey, number>>;
  /** Chance of a uniformly random legal move (not filling an own eye) instead
   * of asking the engine, drawn from the level's seed. Never once the opponent
   * has passed, as in the TypeScript bot. 0 on every served level since
   * 2026-11-24; the ladder script sets it to rebuild the retired levels. */
  readonly randomMove: number;
};

export type GoKatagoLevelSpec =
  | (GoKatagoSpecBase & {
      readonly net: 'small' | 'large' | 'kata9x9';
      readonly human?: undefined;
    })
  | (GoKatagoSpecBase & {
      readonly net: 'human';
      /** The rank the level imitates (humanSLProfile). */
      readonly human: { readonly profile: GoKatagoHumanProfile };
    });

// KataGo's own defaults: temperature 0.1 after the opening, 0.5 early, and
// chosenMovePrune 1 (drop moves with under one visit before choosing); the
// temperature applies to every move (OnlyBelowProb 1).
const SHARP = {
  chosenMoveTemperature: 0.1,
  chosenMoveTemperatureEarly: 0.5,
  chosenMovePrune: 1,
  chosenMoveTemperatureOnlyBelowProb: 1,
} as const;

/** One visit of the small net, picking from its policy at `temperature` from
 * the first move on. Prune 0 keeps every legal move in the draw: with KataGo's
 * default of 1 the same temperatures all play close to the net's top move.
 * KataGo refuses a temperature above 5. Never served: the 2026-11-24 levels 4
 * to 6 (temperatures 4, 3 and 2.5), kept for the ladder script's `--try` to
 * rebuild. Measured with scripts/go-katago-ladder.ts on an M-series Mac
 * (2026-11-24), each line its own match: 6 beat 5 65-35 of 100 (+108 Elo, 95%
 * [+37, +178]); 5 beat 4 80-20 of 100 (+241 [+157, +325]); 4 beat TypeScript
 * level 3 136-64 of 200 (+131 [+80, +182]). */
export const goKatagoLooseSpec = (temperature: number): GoKatagoLevelSpec => ({
  net: 'small',
  params: {
    maxVisits: 1,
    chosenMoveTemperature: temperature,
    chosenMoveTemperatureEarly: temperature,
    chosenMovePrune: 0,
    chosenMoveTemperatureOnlyBelowProb: 1,
  },
  randomMove: 0,
});

/** Every stone is drawn from the Human SL model's policy for `profile`
 * (humanSLChosenMoveProp 1). Whether to pass is the main net's: with
 * humanSLChosenMoveIgnorePass KataGo passes only when its own search would,
 * so that search gets 32 visits of the small net rather than one draw from its
 * raw policy. Checked on 54 games between human levels (2026-12-10) with a
 * 300-visit search of the large net: 3 first passes gave up more than 2
 * points, none of them the game. The human policy fills an eye of its own now
 * and then (11 stones in those games, one of them 8.6 points), so a move that
 * does is asked again of the main net (GoKatagoProvider.decide).
 * Temperatures as in KataGo's gtp_human5k_example.cfg: they only damp moves the human
 * policy gives under 1%, so the common human moves keep their human odds and
 * the rare stray ones mostly go. After the opponent passes the main net plays
 * sharp (GO_KATAGO_HUMAN_AFTER_PASS).
 *
 * With `temperature` every move of the human policy is flattened by it (no
 * 1% threshold): the weakest levels, where the ranks below 12k sit too close
 * together on 9x9 to step by rank alone. */
export const goKatagoHumanSpec = (
  profile: GoKatagoHumanProfile,
  temperature?: number,
): GoKatagoLevelSpec => ({
  net: 'human',
  human: { profile },
  params:
    temperature === undefined
      ? {
          maxVisits: 32,
          chosenMoveTemperature: 0.7,
          chosenMoveTemperatureEarly: 0.85,
          chosenMovePrune: 0,
          chosenMoveTemperatureOnlyBelowProb: 0.01,
        }
      : {
          maxVisits: 32,
          chosenMoveTemperature: temperature,
          chosenMoveTemperatureEarly: temperature,
          chosenMovePrune: 0,
          chosenMoveTemperatureOnlyBelowProb: 1,
        },
  randomMove: 0,
});

/** Level 8's visit cap: far over what its longest search reaches, so time
 * alone ends the search (the server sizes it from the clock). */
export const GO_KATAGO_TOP_MAX_VISITS = 20_000;

/**
 * 1 to 3 are the Human SL 20k rank, its policy flattened by a temperature
 * that falls level by level (decided 2026-12-13: Go is KataGo from 1 to 8).
 * Below 12k the ranks sit too close together on 9x9 to step by rank: 12k beat
 * 15k 23-6-1, 15k beat 18k 20-8-2, 18k beat 20k 20-9-1. Target 85 to 95% a
 * step; go-katago-ladder.ts, 9x9, komi 7, both colours, 60 games a step,
 * 2026-12-13, score with a Wilson 95% interval:
 *   1 (2.5) beat a random mover 56-3-1   94% [85, 98]
 *   2 (1.6) beat 1              54-5-1   91% [81, 96]
 *   3 (0.85) beat 2             49-6-5   86% [75, 92]
 *   4 (10k) beat 3              50-9-1   84% [73, 91]
 *   5 (2k) beat 4               54-4-2   92% [82, 96]
 *   6 beat 5                    55-4-1   93% [83, 97]
 * 4 over 3 is a game short of 85% in that run; over four runs with 3 at 0.8 to
 * 0.9 it scored 215.5 of 240, 90% [85, 93].
 * Tried and dropped (30-game screens unless named): 3 at 1.0 beat 2 75%; 3 at
 * 0.65 beat 2 93% and 4 at 12k beat it 80%; 4 at 12k beat 3 as 18k (1.0) 72%
 * and as 15k (1.0) 52%; 4 at 12k beat 3 73%, at 11k 78% of 60, at 9k and 7k
 * left 5 at 4k 73% and 50%; 5 at 4k beat 4 at 10k 83% of 60; 1 at 3.0 beat a
 * random mover 88% of 60; 2 at 1.7 beat 1 79% of 60.
 *
 * 4 and 5 play as human ranks (KataGo's Human SL model, pre-AlphaZero style);
 * 6 and 7 are the large net searching 4 and 400 visits a move: 7 is level 8
 * as served before 2026-12-17 (decided 2026-12-17, so the step to 8 is not a
 * cliff), under the same 2 s cap. 8 is the 9x9
 * finetune (kata9x9-b18c384nbt, the review net) on four threads, searching
 * until its time is spent (server-go-bots.ts sizes it from the clock). Runs
 * 2026-12-10, 40 games, dead stones read by KataGo as on the server.
 * Wins-losses-draws, and Elo with a 95% interval:
 *   old 7 (100 visits) beat 6  36-0-4 of 40 (+512 [+282, +741])
 *   old 8 (400 visits, now 7) beat old 7  30-3-7 of 40 (+285 [+143, +427])
 * 8 as served, 2026-12-17, M3 Max shared with other work (load 8 to 14):
 *   8 at 6 s beat old 8 (now 7) 20-0-0 of 20 (100% [84, 100]; median 169
 *                              visits a move, old 8 401)
 *   8 at 2 s beat old 8 (now 7) 17-0-0 of the 17 games played out
 *   8 at 2 s beat old 7        11-0-1 of 12 (+545 [+146, +943]), no kills
 * Every game 8 lost in those runs was a kill at its pass after a pass, before
 * the hard limit gained its pass headroom (GO_TOP_PASS_HEADROOM_MS).
 * Tried and dropped: 7 at 4, 12 and 40 visits lost to old 8 37-0-3, 38-0-2 and
 * 39-0-1 of 40; as 6, the 3d rank lost to 7 at 12 visits 36-0-4.
 */
export const GO_KATAGO_LEVELS: Readonly<Partial<Record<GoBotLevel, GoKatagoLevelSpec>>> = {
  1: goKatagoHumanSpec('preaz_20k', 2.5),
  2: goKatagoHumanSpec('preaz_20k', 1.6),
  3: goKatagoHumanSpec('preaz_20k', 0.85),
  4: goKatagoHumanSpec('preaz_10k'),
  5: goKatagoHumanSpec('preaz_2k'),
  6: { net: 'large', params: { maxVisits: 4, ...SHARP }, randomMove: 0 },
  7: { net: 'large', params: { maxVisits: 400, ...SHARP }, randomMove: 0 },
  8: { net: 'kata9x9', params: { maxVisits: GO_KATAGO_TOP_MAX_VISITS, ...SHARP }, randomMove: 0 },
};

export function goKatagoLevelSpec(level: GoBotLevel): GoKatagoLevelSpec | null {
  return GO_KATAGO_LEVELS[level] ?? null;
}

/** True for a level only KataGo plays: there is no TypeScript stand-in for it.
 * Every level since 2026-12-13; the TypeScript search keeps only the positions
 * KataGo is not asked (goKatagoEligible). */
export function goKatagoPlaysLevel(level: GoBotLevel): boolean {
  return GO_KATAGO_LEVELS[level] !== undefined;
}

/** The spec a server with `nets` plays at `level`: the table's when its net is
 * there, else null. Null for a KataGo level means the server cannot play it
 * (the game fails closed); there is no fallback spec. */
export function goKatagoServedSpec(
  level: GoBotLevel,
  nets: ReadonlySet<GoKatagoNet>,
): GoKatagoLevelSpec | null {
  const spec = GO_KATAGO_LEVELS[level];
  return spec && nets.has(spec.net) ? spec : null;
}

/** The rules the kernel plays, as `kata-get-rules` reports them after
 * `kata-set-rules chinese-ogs`: area scoring, positional superko, no suicide,
 * no button, no handicap bonus. friendlyPassOk only changes how KataGo itself
 * passes, never the result, so it is not asserted. */
export const GO_KATAGO_RULES = {
  scoring: 'AREA',
  ko: 'POSITIONAL',
  suicide: false,
  tax: 'NONE',
  hasButton: false,
  whiteHandicapBonus: 'N',
} as const;

/** Null when the reply matches the kernel, else what differs. */
export function goKatagoRulesMismatch(reply: string): string | null {
  let rules: Record<string, unknown>;
  try {
    rules = JSON.parse(reply) as Record<string, unknown>;
  } catch {
    return `kata-get-rules is not JSON: ${reply.slice(0, 80)}`;
  }
  if (rules === null || typeof rules !== 'object') return 'kata-get-rules is not an object';
  const wrong = Object.entries(GO_KATAGO_RULES)
    .filter(([key, value]) => rules[key] !== value)
    .map(([key, value]) => `${key}=${JSON.stringify(rules[key])} (want ${JSON.stringify(value)})`);
  return wrong.length === 0 ? null : wrong.join(', ');
}

/** KataGo is used only for games the kernel started from the empty 9x9 board
 * with a komi GTP can carry; anything else is the TypeScript bot's. */
export function goKatagoEligible(state: GoState): boolean {
  return state.phase === 'play' && goKatagoPositionEligible(state);
}

/** The board, komi and start KataGo can be given, in any phase. */
export function goKatagoPositionEligible(state: GoState): boolean {
  if (state.size !== 9) return false;
  if (!Number.isFinite(state.rules.komi) || !Number.isInteger(state.rules.komi * 2)) return false;
  return state.root === goPosition(createGoState({ size: 9, komi: state.rules.komi }));
}

export const GO_KATAGO_DEAD_COMMAND = 'final_status_list dead';

/**
 * A `final_status_list dead` reply (after "= "): vertices separated by
 * whitespace, empty when nothing is dead. Null unless every vertex is a point
 * on this board holding a stone: one bad vertex discards the whole read.
 */
export function parseGoKatagoDeadList(state: GoState, text: string): number[] | null {
  const dead = new Set<number>();
  for (const vertex of text.trim().split(/\s+/)) {
    if (vertex === '') continue;
    const move = parseGoMove(vertex.toUpperCase(), state.size);
    if (move?.type !== 'place' || !state.board[move.point]) return null;
    dead.add(move.point);
  }
  return [...dead].sort((a, b) => a - b);
}

/** The stones two reads both call dead. */
export function goKatagoAgreedDead(a: readonly number[], b: readonly number[]): number[] {
  const other = new Set(b);
  return a.filter((point) => other.has(point)).sort((x, y) => x - y);
}

/** The whole position, replayed from the server's canonical moves on every
 * request: nothing the engine remembers from an earlier game is trusted. */
export function goKatagoSyncCommands(state: GoState): string[] {
  const commands = ['clear_board', `komi ${state.rules.komi}`];
  for (const move of state.moves) {
    commands.push(`play ${move.color === 'black' ? 'B' : 'W'} ${formatGoMove(move, state.size)}`);
  }
  return commands;
}

/**
 * The kata-set-param lines before a genmove in `state`: every search key, and
 * on a human level every Human SL key too. A human level draws from the human
 * policy, which never passes (IgnorePass), until the opponent has passed; then
 * that move is the main net's alone (prop 0), so it passes once the game is
 * over instead of playing on into its own eyes.
 */
/** A human level once the opponent has passed: the main net's best move, no
 * sampling, so it answers the pass by passing or by a move that matters, never
 * by a drawn filler stone inside its own territory. */
export const GO_KATAGO_HUMAN_AFTER_PASS = {
  chosenMoveTemperature: 0,
  chosenMoveTemperatureEarly: 0,
} as const;

export function goKatagoParamCommands(
  spec: GoKatagoLevelSpec,
  state: GoState,
  /** Leave this move to the main net though the opponent has not passed. */
  mainNet = false,
): string[] {
  const mainNetPlays = mainNet || state.consecutivePasses > 0;
  const params =
    spec.net === 'human' && mainNetPlays
      ? { ...spec.params, ...GO_KATAGO_HUMAN_AFTER_PASS }
      : spec.params;
  const commands = GO_KATAGO_PARAM_KEYS.map((key) => `kata-set-param ${key} ${params[key]}`);
  if (spec.net !== 'human') return commands;
  const humanProp = mainNetPlays ? 0 : 1;
  const values: Record<(typeof GO_KATAGO_HUMAN_PARAM_KEYS)[number], string> = {
    humanSLProfile: spec.human.profile,
    humanSLChosenMoveProp: String(humanProp),
    humanSLChosenMoveIgnorePass: 'true',
  };
  return [
    ...commands,
    ...GO_KATAGO_HUMAN_PARAM_KEYS.map((key) => `kata-set-param ${key} ${values[key]}`),
  ];
}

/** genmove with KataGo's analysis of the root: one `info` line (at most one
 * candidate, and rootInfo with the search's real visits and winrate) before
 * `play <vertex>`. The move is chosen exactly as plain genmove chooses it. */
export function goKatagoGenmoveCommand(state: GoState): string {
  return `kata-genmove_analyze ${state.turn === 'black' ? 'b' : 'w'} rootInfo true maxmoves 1`;
}

/** What KataGo's search did for one move: the root's visits (tree reuse
 * included) and the mover's winrate (the site config reports winrates for
 * the side to move). */
export type GoKatagoSearchStats = { readonly visits: number; readonly winRate: number };

export type GoKatagoReply =
  | { readonly kind: 'move'; readonly move: GoMove; readonly search: GoKatagoSearchStats | null }
  | { readonly kind: 'resign' }
  | { readonly kind: 'invalid'; readonly reason: string };

/** The rootInfo of a kata-genmove_analyze reply, or null when it has none (a
 * search of no visits prints no info line). */
export function parseGoKatagoRootInfo(text: string): GoKatagoSearchStats | null {
  const root = /\brootInfo\b(.*)$/m.exec(text)?.[1];
  if (!root) return null;
  const visits = Number(/\bvisits (\d+)/.exec(root)?.[1]);
  const winRate = Number(/\bwinrate ([-+0-9.eE]+)/.exec(root)?.[1]);
  if (!Number.isFinite(visits) || !Number.isFinite(winRate)) return null;
  return { visits, winRate: Math.min(1, Math.max(0, winRate)) };
}

/** A genmove reply's text (after "= "), checked against the kernel: a bare
 * vertex (genmove) or info lines then `play <vertex>` (kata-genmove_analyze). */
export function parseGoKatagoGenmove(state: GoState, text: string): GoKatagoReply {
  const played = /^play\s+(\S+)\s*$/m.exec(text)?.[1];
  const search = played === undefined ? null : parseGoKatagoRootInfo(text);
  const trimmed = (played ?? text).trim();
  if (trimmed.toLowerCase() === 'resign') return { kind: 'resign' };
  const move = parseGoMove(
    trimmed.toLowerCase() === 'pass' ? 'pass' : trimmed.toUpperCase(),
    state.size,
  );
  if (!move) return { kind: 'invalid', reason: `unparsed vertex ${JSON.stringify(trimmed)}` };
  const check = checkGoMove(state, move);
  if (!check.ok) return { kind: 'invalid', reason: `illegal in the kernel: ${check.reason}` };
  return { kind: 'move', move, search };
}

/** True when `move` puts a stone in an eye the mover already owns. */
export function goMoveFillsOwnEye(state: GoState, move: GoMove): boolean {
  if (move.type !== 'place') return false;
  const board = GoPlayoutBoard.fromState(state);
  return board.isEyeish(board.geo.toPad[move.point]!, state.turn === 'black' ? 1 : 2);
}

/** The level's mistboard-side random move, or null to ask the engine. */
export function goKatagoRandomMove(
  state: GoState,
  spec: GoKatagoLevelSpec,
  seed: number,
): GoMove | null {
  if (spec.randomMove <= 0 || state.consecutivePasses > 0) return null;
  const rng = new GoRng(seed ^ 0x6b617461);
  if (rng.next() >= spec.randomMove) return null;
  const board = GoPlayoutBoard.fromState(state);
  const me = state.turn === 'black' ? 1 : 2;
  const choices = getGoLegalPoints(state).filter(
    (point) => !board.isEyeish(board.geo.toPad[point]!, me),
  );
  if (choices.length === 0) return null;
  return { type: 'place', point: choices[rng.int(choices.length)]! };
}
