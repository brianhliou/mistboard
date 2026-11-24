// KataGo for the upper Go 9x9 levels (#1231): the level table and the GTP
// dialect, kept beside the kernel so the live bot (apps/server) and the ladder
// script (scripts/go-katago-ladder.ts) speak it the same way: the engine we
// rated is the engine we serve.
//
// Levels 1 to 3 stay the TypeScript bot. Levels 4 to 8 ask KataGo when a server
// has the binary and nets configured, and fall back to the TypeScript level
// otherwise. GTP coordinates are the kernel's own (columns A-T without I, rows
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

export type GoKatagoNet = 'small' | 'large';

/** The search keys set before every genmove. Every level sets every key, so a
 * level sharing a warm process never inherits the previous level's values. */
export const GO_KATAGO_PARAM_KEYS = [
  'maxVisits',
  'chosenMoveTemperature',
  'chosenMoveTemperatureEarly',
  'chosenMovePrune',
] as const;
export type GoKatagoParamKey = (typeof GO_KATAGO_PARAM_KEYS)[number];

export type GoKatagoLevelSpec = {
  readonly net: GoKatagoNet;
  readonly params: Readonly<Record<GoKatagoParamKey, number>>;
  /** Chance of a uniformly random legal move (not filling an own eye) instead
   * of asking the engine, drawn from the level's seed. Never once the opponent
   * has passed, as in the TypeScript bot. 0 on every served level since
   * 2026-11-24; the ladder script sets it to rebuild the retired levels. */
  readonly randomMove: number;
};

// KataGo's own defaults: temperature 0.1 after the opening, 0.5 early, and
// chosenMovePrune 1 (drop moves with under one visit before choosing).
const SHARP = {
  chosenMoveTemperature: 0.1,
  chosenMoveTemperatureEarly: 0.5,
  chosenMovePrune: 1,
} as const;

/** One visit of the small net, picking from its policy at `temperature` from
 * the first move on. Prune 0 keeps every legal move in the draw: with KataGo's
 * default of 1 the same temperatures all play close to the net's top move.
 * KataGo refuses a temperature above 5. */
const loose = (temperature: number): GoKatagoLevelSpec => ({
  net: 'small',
  params: {
    maxVisits: 1,
    chosenMoveTemperature: temperature,
    chosenMoveTemperatureEarly: temperature,
    chosenMovePrune: 0,
  },
  randomMove: 0,
});

/** Measured with scripts/go-katago-ladder.ts on an M-series Mac (2026-11-24).
 * Each line is its own match: Elo margins from separate matches do not add up.
 * Levels 4 to 6: even the b6 net's raw policy is far above TypeScript level 3,
 * so the dial is how loosely the level draws from that policy. 6 beat 5 65-35
 * of 100 (+108 Elo, 95% [+37, +178]); 5 beat 4 80-20 of 100 (+241 [+157,
 * +325]); 4 beat TypeScript level 3 136-64 of 200 (+131 [+80, +182]). Against the
 * random-move levels they replaced (a 70%, 60% and 50% share of uniformly
 * random moves), over 100 games each: 4 won 54, 5 won 60, 6 won 47.
 * Levels 7 and 8 play no random move; visits and the b10 net carry them.
 * 8 (400 visits) beat 7 (32 visits) 27-3 of 30 (+382 [+185, +578]);
 * 7 beat 6 30-0 of 30 (no upper bound; the 95% floor is +357). */
export const GO_KATAGO_LEVELS: Readonly<Partial<Record<GoBotLevel, GoKatagoLevelSpec>>> = {
  4: loose(4),
  5: loose(3),
  6: loose(2.5),
  7: { net: 'large', params: { maxVisits: 32, ...SHARP }, randomMove: 0 },
  8: { net: 'large', params: { maxVisits: 400, ...SHARP }, randomMove: 0 },
};

export function goKatagoLevelSpec(level: GoBotLevel): GoKatagoLevelSpec | null {
  return GO_KATAGO_LEVELS[level] ?? null;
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

export function goKatagoParamCommands(spec: GoKatagoLevelSpec): string[] {
  return GO_KATAGO_PARAM_KEYS.map((key) => `kata-set-param ${key} ${spec.params[key]}`);
}

export function goKatagoGenmoveCommand(state: GoState): string {
  return `genmove ${state.turn === 'black' ? 'b' : 'w'}`;
}

export type GoKatagoReply =
  | { readonly kind: 'move'; readonly move: GoMove }
  | { readonly kind: 'resign' }
  | { readonly kind: 'invalid'; readonly reason: string };

/** A genmove reply's text (after "= "), checked against the kernel. */
export function parseGoKatagoGenmove(state: GoState, text: string): GoKatagoReply {
  const trimmed = text.trim();
  if (trimmed.toLowerCase() === 'resign') return { kind: 'resign' };
  const move = parseGoMove(
    trimmed.toLowerCase() === 'pass' ? 'pass' : trimmed.toUpperCase(),
    state.size,
  );
  if (!move) return { kind: 'invalid', reason: `unparsed vertex ${JSON.stringify(trimmed)}` };
  const check = checkGoMove(state, move);
  if (!check.ok) return { kind: 'invalid', reason: `illegal in the kernel: ${check.reason}` };
  return { kind: 'move', move };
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
