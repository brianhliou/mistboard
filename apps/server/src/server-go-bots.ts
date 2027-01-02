/**
 * The bot seat at a Go table (#1231), and the dead-stone read at a table
 * between two people.
 *
 * Every level on an empty 9x9 start is KataGo only (go-katago-engine.ts);
 * other positions are chooseGoMove in @mistboard/game, run on a worker thread
 * (go-bot-search-worker.ts) so the event loop never waits on a search. KataGo
 * fails closed: a level KataGo
 * cannot play ends the game as an engine failure (goKatagoFailureEvent), never
 * with a weaker move. Each search is sized from the bot's own clock
 * (goBotMoveBudget), and the reply is then held like every other bot's
 * (goBotReplyPace), so a short game never flags. This module owns when the bot acts and what it does in scoring: it accepts a
 * dead-stone set that counts no worse for it than its own estimate, and
 * resumes play otherwise, so marking a living bot group dead gets it played
 * out rather than agreed. Before any pass of its own it reads the dead stones
 * of the position play will end in from KataGo, where the server has it
 * (go-dead-stones.ts), so the proposal stamped on the pass that ends play is
 * the engine's whichever side passes last.
 */

import {
  canonicalGoRoomMove,
  chooseGoMove,
  formatGoMove,
  type GoBotDecision,
  type GoBotLevel,
  type GoColor,
  type GoRoomMove,
  type GoRoomState,
  type GoScore,
  type GoState,
  getGoLegalPoints,
  goBotLevelForEngineId,
  goBotSeed,
  goKatagoEligible,
  goKatagoLevelSpec,
  goKatagoPlaysLevel,
  goRoomSeatMayAct,
  goRoomSeed,
  proposeGoDeadStones,
  scoreGo,
} from '@mistboard/game';
import { botEngineVersion } from './bot-engine-versions.js';
import { PACING, type ReplyPace, replyPace, replyPacePayload } from './engine-reply-pacing.js';
import { liveBotMoveTime } from './engine-time-budget.js';
import { engineErrorText, reportEngineTrouble } from './engine-trouble-alert.js';
import { prepareGoDeadRead, prepareGoPassBackRead, takeGoDeadRead } from './go-dead-stones.js';
import {
  type GoKatagoProvider,
  GoKatagoUnavailableError,
  goKatagoProvider,
  searchGoBotMove,
  warmGoDeadRead,
  warmGoKatago,
} from './go-katago-engine.js';
import { type GoEvent, type GoRuntimeRoom, goTenant } from './go-tenant.js';
import {
  buildLiveEngineDecisionPayload,
  queueEngineDecision,
} from './variant-tenant/engine-decisions.js';
import {
  scheduleTenantLifecycleTimers,
  type TenantLifecycleContext,
} from './variant-tenant/lifecycle.js';
import { applyTenantEvent, tenantClockRemainingMs } from './variant-tenant/runtime.js';

/** A reply never lands sooner than this, so a human sees their stone land first. */
const BOT_MIN_REPLY_MS = 350;
/** Wall-clock cap on one search (KataGo gets SEARCH_TIME_SHARE of it). Levels
 * 6 and 7 stop on their visit count well inside it. Under a clock the search
 * gets less (goBotMoveBudget). */
const BOT_SEARCH_CAP_MS = 2_000;
/** Level 8's cap in a long or untimed game: three times the 2 s cap, so KataGo
 * searches 4.5 s a move. Level 8 stops on time, not visits, so a longer search
 * is a deeper one; decided 2026-12-17 to think longer in long games, but not
 * past this. */
export const GO_TOP_SEARCH_CAP_MS = 6_000;
/** Level 8's cap grows from BOT_SEARCH_CAP_MS to GO_TOP_SEARCH_CAP_MS between
 * these game lengths (base clock plus 40 increments): blitz keeps the old cap. */
const TOP_CAP_FROM_GAME_MS = 10 * 60_000;
/** Extra hard-limit room for level 8 over its search. KataGo's pass in reply
 * to a pass runs work past its time cap, a roughly fixed cost that the 9x9
 * net makes slow: 2 to 5 s past a 1.5 s search on a loaded M3 Max
 * (2026-12-17). The old 2x limit killed level 8 at that pass in 13 of 20 won
 * blitz games against level 7 (then 100 visits), and 4 s of room still lost
 * 8 of 12. Since 2027-01-01 that work shares one search's time
 * (SEARCHES_AFTER_PASS in go-katago-engine.ts); the room stays as a margin. The limit is only the hung-engine kill, so the cost is a slower
 * kill, never a longer search. */
export const GO_TOP_PASS_HEADROOM_MS = 10_000;
const TOP_CAP_TO_GAME_MS = 30 * 60_000;
/** Kept back from the bot's clock: no search or hold may spend it. */
const BOT_CLOCK_RESERVE_MS = 1_000;
/** The hard limit's share of the reserve: past it KataGo is killed. */
const BOT_LIMIT_RESERVE_MS = 500;
/** The fallback when the worker fails: a short search on the event loop. */
const FALLBACK_CAP_MS = 250;
const FALLBACK_PLAYOUTS = 200;

type GoBotRoom = GoRuntimeRoom & { stopping?: boolean };
/** What a bot move's live-engine-decision records: the search and its budget. */
export type GoBotMoveRecord = {
  readonly decision: GoBotDecision;
  readonly budget: GoBotMoveBudget;
  readonly level: GoBotLevel;
  /** Who searched: KataGo, or the TypeScript search on positions KataGo is not asked. */
  readonly searcher: 'katago' | 'typescript';
  /** The bot's clock as the search was sized; the engine's load is not charged. */
  readonly remainingMs: number | null;
  readonly incrementMs: number;
  /** Wall time from the start of decide to the decision, start-up wait included. */
  readonly thinkTimeMs: number;
};

type GoBotContext = TenantLifecycleContext<GoColor, GoRoomMove, GoRoomState, string, GoBotRoom>;

function botSeat(room: GoBotRoom): { seat: GoColor; level: GoBotLevel } | null {
  for (const seat of ['black', 'white'] as const) {
    const level = goBotLevelForEngineId(room.projection.seats[seat] ?? undefined);
    if (level !== null) return { seat, level };
  }
  return null;
}

function marginFor(score: GoScore, seat: GoColor): number {
  if (score.winner === null) return 0;
  return score.winner === seat ? score.margin : -score.margin;
}

/** The proposal stamped on the pass that ended play most recently, or null. */
export function goStampedProposal(events: readonly GoEvent[]): readonly number[] | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!;
    if (event.type === 'move-played' && event.move.type === 'pass' && event.move.dead) {
      return event.move.dead;
    }
  }
  return null;
}

/**
 * The bot's answer to the dead set on the table: accept, or resume play. There
 * is one round of marking a game (go-room.ts), so a resume is always open here.
 * The accept names the marking it judged, so one changed meanwhile is refused.
 * `proposal` is its own count, the set stamped when play ended (KataGo's read
 * or the estimate); without one, the estimate.
 */
export function goBotScoringMove(
  state: GoRoomState,
  seat: GoColor,
  proposal: readonly number[] | null = null,
): GoRoomMove | null {
  if (state.go.phase !== 'scoring' || !state.scoring || state.scoring.accepted[seat]) return null;
  const dispute: GoRoomMove = { type: 'resume', by: seat };
  const onTable = scoreGo(state.go, state.scoring.dead);
  const own = scoreGo(state.go, proposal ?? proposeGoDeadStones(state.id, state.go));
  if (!onTable.ok || !own.ok) return dispute;
  return marginFor(onTable.score, seat) >= marginFor(own.score, seat)
    ? { type: 'accept', by: seat, dead: state.scoring.dead }
    : dispute;
}

function searchSeed(state: GoRoomState): number {
  return goBotSeed(goRoomSeed(state.id), state.go.moves.length);
}

/** The move to log for a search decision, with the scoring proposal stamped:
 * the read held for the ended position, else the estimate. */
function moveForDecision(state: GoRoomState, seat: GoColor, decision: GoBotDecision) {
  return canonicalGoRoomMove(state, decision.move, seat, {
    engineDead: (ended) => takeGoDeadRead(state.id, ended),
  });
}

/**
 * The move to log for the bot's search decision. Before a pass goes out it
 * reads the dead stones of the position play will end in: stamped on this
 * pass when it ends play, held for the human's pass back when it does not.
 */
export async function goBotMoveForDecision(
  state: GoRoomState,
  seat: GoColor,
  decision: GoBotDecision,
  deps: { provider?: GoKatagoProvider | null; capMs?: number } = {},
): Promise<GoRoomMove | null> {
  if (decision.move.type === 'pass') await prepareGoDeadRead(state.id, state.go, deps);
  return moveForDecision(state, seat, decision);
}

/** Synchronous, capped: the fallback when the worker fails, and for tests. */
export function goBotFallbackMove(state: GoRoomState, seat: GoColor): GoRoomMove | null {
  if (state.go.phase !== 'play' || !goRoomSeatMayAct(state, seat)) return null;
  const decision = chooseGoMove(state.go, {
    level: 1,
    seed: searchSeed(state),
    maxPlayouts: FALLBACK_PLAYOUTS,
    timeMs: FALLBACK_CAP_MS,
  });
  return (
    moveForDecision(state, seat, decision) ?? canonicalGoRoomMove(state, { type: 'pass' }, seat)
  );
}

type BotAction = { kind: 'move'; move: GoRoomMove } | { kind: 'resign' } | null;
type BotChoice = { action: BotAction; record: GoBotMoveRecord | null; loadMs: number };
type GoBotDeps = { provider?: GoKatagoProvider | null };

/**
 * The live-engine-decision payload for one bot move (the shared shape in
 * variant-tenant/engine-decisions.ts), plus what only KataGo reports: the
 * visits it actually searched (tree reuse included) against the level's
 * configured cap, and its win rate for the side it played.
 */
export function goBotDecisionPayload(input: {
  roomId: string;
  engineId: string;
  seat: GoColor;
  ply: number;
  size: GoState['size'];
  record: GoBotMoveRecord;
  played: string | null;
  /** How long the reply was held once the move was found. */
  pace?: ReplyPace;
}): Record<string, unknown> {
  const { record } = input;
  const { info } = record.decision;
  const spec = record.searcher === 'katago' ? goKatagoLevelSpec(record.level) : null;
  const best = formatGoMove(record.decision.move, input.size);
  return {
    ...buildLiveEngineDecisionPayload({
      variant: 'go',
      roomId: input.roomId,
      engineId: input.engineId,
      engineVersion: botEngineVersion(input.engineId) ?? 'unknown',
      seat: input.seat,
      ply: input.ply,
      budgetMs: record.budget.searchMs,
      remainingMs: record.remainingMs,
      incrementMs: record.incrementMs,
      tier: spec ? { nodes: spec.params.maxVisits } : null,
      search: {
        best,
        cp: null,
        mate: null,
        depth: 0,
        pv: info.pv.map((move) => formatGoMove(move, input.size)),
        nodes: info.playouts,
        timeMs: info.elapsedMs,
      },
      thinkTimeMs: record.thinkTimeMs,
      attempts: [],
      move: input.played,
      legalCount: input.size * input.size + 1,
    }),
    level: record.level,
    searcher: record.searcher,
    net: spec?.net ?? null,
    visits: info.playouts,
    configured_visits: spec?.params.maxVisits ?? null,
    win_rate: info.winRate,
    search_reason: info.reason,
    resigned: record.decision.resign,
    limit_ms: record.budget.limitMs,
    ...(input.pace ? replyPacePayload(input.pace) : {}),
  };
}

/** Win rate past which a 9x9 game is decided: the reply waits only the short beat. */
const DECIDED_WIN_RATE = 0.99;

/**
 * How long to hold a found move, on the pacing every other bot shares (#1062).
 * A pass and a decided game get the short beat: there is nothing to think about.
 * The search ends on visits in a fraction of a second at most levels, so without
 * this the bot's stone landed about 0.35 s after the player's.
 */
export function goBotReplyPace(input: {
  room: { id: string; seats: Partial<Record<GoColor, string | null>> };
  state: GoRoomState;
  engineId: string;
  clock: GoBotClock;
  decision: GoBotDecision;
  /** Wall time since the bot came on move. */
  computeMs: number;
  enabled?: boolean;
}): ReplyPace {
  const { room, state, clock, decision } = input;
  const { winRate } = decision.info;
  const decided =
    decision.move.type === 'pass' || winRate >= DECIDED_WIN_RATE || winRate <= 1 - DECIDED_WIN_RATE;
  return replyPace({
    variant: 'go',
    engineId: input.engineId,
    initialMs: clock.initialMs,
    correspondence: clock.correspondence,
    roomId: room.id,
    ply: state.go.moves.length,
    legalCount: getGoLegalPoints(state.go).length,
    cp: decided ? PACING.decisiveCp : null,
    mate: null,
    remainingMs: clock.remainingMs,
    incrementMs: clock.incrementMs,
    computeMs: input.computeMs,
    engineVsEngine: (['black', 'white'] as const).every(
      (seat) => goBotLevelForEngineId(room.seats[seat] ?? undefined) !== null,
    ),
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
  });
}

/** The bot's clock as the move starts: null remaining when untimed. */
export type GoBotClock = {
  remainingMs: number | null;
  incrementMs: number;
  initialMs: number | null;
  correspondence: boolean;
};

export type GoBotMoveBudget = {
  /** The search's own time (KataGo's maxTime is three quarters of it). */
  searchMs: number;
  /** The hard limit for the move, a retry included: under the clock always. */
  limitMs: number;
  /** The least time before the reply goes out, never longer than the search. */
  holdMs: number;
};

/**
 * One bot move's time, from the bot's remaining clock the way the other live
 * bots size theirs (liveBotMoveTime's flat rule: a thirtieth of the bank past a
 * one-second reserve, plus most of the increment, between 50 ms and the
 * level's cap, goBotSearchCapMs). Below 8 visits are the strength knob and time
 * only cuts a search short; level 8 searches until its time is spent. On a
 * healthy clock every level below 8 searches its full visit count, and
 * on a nearly empty one the search shrinks rather than flagging (prod game
 * go_27dd05f1 lost on time at 30+0 with a flat 2 s search). `waitedMs` is spent
 * already this turn (a search that failed), off the clock first; the engine's
 * own load is never charged (#1495).
 */
/**
 * The most one search may take for `level`: BOT_SEARCH_CAP_MS for levels 1 to
 * 7, whose visit counts end their searches first. Level 8 ends on time, so its
 * cap follows the game's length: the old 2 s up to a 10-minute game (base plus
 * 40 increments: 3+2 and 5+3 are unchanged), rising linearly to
 * GO_TOP_SEARCH_CAP_MS at 30 minutes, and the full cap untimed or by
 * correspondence.
 */
/** Level 8 on the 9x9 net: the one level that searches until its time is spent. */
function goTopSearches(level: GoBotLevel | null): boolean {
  return level === 8 && goKatagoLevelSpec(level)?.net === 'kata9x9';
}

export function goBotSearchCapMs(clock: GoBotClock, level: GoBotLevel | null): number {
  if (!goTopSearches(level)) return BOT_SEARCH_CAP_MS;
  if (clock.correspondence || clock.remainingMs === null || clock.initialMs === null)
    return GO_TOP_SEARCH_CAP_MS;
  const gameMs = clock.initialMs + 40 * Math.max(0, clock.incrementMs);
  const share = Math.min(
    1,
    Math.max(0, (gameMs - TOP_CAP_FROM_GAME_MS) / (TOP_CAP_TO_GAME_MS - TOP_CAP_FROM_GAME_MS)),
  );
  return Math.round(BOT_SEARCH_CAP_MS + share * (GO_TOP_SEARCH_CAP_MS - BOT_SEARCH_CAP_MS));
}

export function goBotMoveBudget(
  clock: GoBotClock,
  input: {
    roomId: string;
    ply: number;
    engineId: string;
    waitedMs?: number;
    level?: GoBotLevel | null;
  },
): GoBotMoveBudget {
  const waitedMs = Math.max(0, input.waitedMs ?? 0);
  const remainingMs = clock.remainingMs === null ? null : Math.max(0, clock.remainingMs - waitedMs);
  const searchMs = liveBotMoveTime({
    variant: 'go',
    correspondence: clock.correspondence,
    rule: 'flat',
    engineId: input.engineId,
    roomId: input.roomId,
    ply: input.ply,
    legalCount: 81,
    initialMs: clock.initialMs,
    remainingMs,
    incrementMs: clock.incrementMs,
    ceilingMs: goBotSearchCapMs(clock, input.level ?? null),
    flatReserveMs: BOT_CLOCK_RESERVE_MS,
    floorMs: 50,
    engineVsEngine: false,
    pacingEnabled: false,
  }).movetimeMs;
  const headroom = goTopSearches(input.level ?? null) ? GO_TOP_PASS_HEADROOM_MS : 1_000;
  const roomy = Math.max(2 * searchMs, searchMs + headroom);
  const limitMs =
    remainingMs === null
      ? roomy
      : Math.max(searchMs, Math.min(roomy, remainingMs - BOT_LIMIT_RESERVE_MS));
  return { searchMs, limitMs, holdMs: Math.min(BOT_MIN_REPLY_MS, searchMs) };
}

function goBotClock(room: GoBotRoom, seat: GoColor): GoBotClock {
  const clock = room.projection.clock;
  return {
    remainingMs: clock ? tenantClockRemainingMs(clock, seat, Date.now()) : null,
    incrementMs: clock?.incrementMs ?? 0,
    initialMs: clock?.initialMs ?? null,
    correspondence: room.projection.timeControl?.daysPerMove !== undefined,
  };
}

/**
 * The event that ends a game whose KataGo level could not move: aborted
 * (engine-unavailable) before both sides have moved, as jieqi's
 * engine_unreachable does, else the bot seat forfeits, which the game summary
 * records as an engine failure (engineFailureOutcome): the person wins, no rating.
 */
export function goKatagoFailureEvent(state: GoRoomState, seat: GoColor, at: number): GoEvent {
  return state.moveNumber < 2
    ? { type: 'game-aborted', at, roomId: state.id, reason: 'engine-unavailable' }
    : { type: 'seat-forfeited', at, roomId: state.id, color: seat };
}

async function decide(
  state: GoRoomState,
  seat: GoColor,
  level: GoBotLevel,
  proposal: readonly number[] | null,
  clock: GoBotClock,
  engineId: string,
  deps: GoBotDeps,
  onLoading: () => void,
): Promise<BotChoice> {
  if (state.go.phase === 'scoring') {
    const move = goBotScoringMove(state, seat, proposal);
    return { action: move ? { kind: 'move', move } : null, record: null, loadMs: 0 };
  }
  const startedAt = Date.now();
  // The human passed: a pass back waits on the dead-stone read, so its net
  // starts now, beside this search, rather than inside the read's cap.
  if (state.go.consecutivePasses === 1) warmGoDeadRead();
  // The engine stops when idle and after a restart. Its load is waited out in
  // full, off this move's deadline and off the bot's clock (#1495).
  const provider = deps.provider === undefined ? goKatagoProvider() : deps.provider;
  let loadMs = 0;
  const load = async (): Promise<boolean> => {
    if (provider?.loadState(level) === 'up') return true;
    if (provider) onLoading();
    const from = Date.now();
    const up = await warmGoKatago(level, provider);
    loadMs += Date.now() - from;
    return up;
  };
  let waitedMs = 0;
  let budget: GoBotMoveBudget;
  const search = () => {
    waitedMs = Date.now() - startedAt - loadMs;
    budget = goBotMoveBudget(clock, {
      roomId: state.id,
      ply: state.go.moves.length,
      engineId,
      waitedMs,
      level,
    });
    return searchGoBotMove(
      state.go,
      {
        level,
        seed: searchSeed(state),
        timeMs: budget.searchMs,
        limitMs: budget.limitMs,
      },
      { roomId: state.id, provider },
    );
  };
  const up = await load();
  const decision = await search().catch(async (error: Error) => {
    // The process died under this move and its restart outlasted the deadline:
    // wait for the restart and search once more. Never after a failed start.
    const restarting =
      up && error instanceof GoKatagoUnavailableError && provider?.loadState(level) === 'starting';
    if (!restarting || !(await load())) throw error;
    return search();
  });
  const record: GoBotMoveRecord = {
    decision,
    budget: budget!,
    level,
    searcher: goKatagoPlaysLevel(level) && goKatagoEligible(state.go) ? 'katago' : 'typescript',
    remainingMs: clock.remainingMs === null ? null : Math.max(0, clock.remainingMs - waitedMs),
    incrementMs: clock.incrementMs,
    thinkTimeMs: Date.now() - startedAt,
  };
  if (decision.resign) return { action: { kind: 'resign' }, record, loadMs };
  const move = await goBotMoveForDecision(state, seat, decision);
  return { action: move ? { kind: 'move', move } : null, record, loadMs };
}

/** The clock after `event` with the engine's load taken off the bot's turn, or
 * undefined when the turn was not on a running clock. */
function clockWithoutLoad(room: GoBotRoom, event: GoEvent, loadMs: number) {
  const { clock } = room.projection;
  if (loadMs <= 0 || !clock || clock.activeColor === null || clock.runningSince === null) {
    return undefined;
  }
  const runningSince = Math.min(event.at, clock.runningSince + loadMs);
  return applyTenantEvent(
    goTenant,
    { ...room.projection, clock: { ...clock, runningSince } },
    event,
  ).clock;
}

// Re-scheduling, even for the same state object, invalidates an in-flight job.
const scheduledSearches = new WeakMap<GoBotRoom, object>();

/** Schedule the bot's next action for a room; re-armed by the event writer
 * after every event. A room between people has no bot: once one of them has
 * passed it starts KataGo's read for the pass back instead. `deps` is for tests. */
export function scheduleGoBotMove(
  ctx: GoBotContext,
  room: GoBotRoom,
  deps: GoBotDeps = {},
): Promise<void> | null {
  if (room.engineTimer) clearTimeout(room.engineTimer);
  room.engineTimer = null;
  const ticket = {};
  scheduledSearches.set(room, ticket);
  if (room.stopping || room.projection.paused) return null;
  const state = room.projection.state;
  if (state.status.type !== 'playing') return null;
  const bot = botSeat(room);
  if (!bot) {
    // Between people: after a first pass, read the position a pass back would
    // close, so that pass stamps the engine's dead stones. The promise is
    // returned only so a test can wait on the read; the runtime ignores it.
    if (!room.projection.seats.black || !room.projection.seats.white) return null;
    return prepareGoPassBackRead(room.id, state.go, deps);
  }
  const { seat, level } = bot;
  // The human must be seated: a fresh room accepts no move before both seats fill.
  if (!room.projection.seats.black || !room.projection.seats.white) return null;
  if (!goRoomSeatMayAct(state, seat)) return null;
  if (state.go.phase === 'scoring' && state.scoring?.accepted[seat]) return null;

  const proposal = state.go.phase === 'scoring' ? goStampedProposal(room.events) : null;
  const engineId = room.projection.seats[seat] ?? '';
  const clock = goBotClock(room, seat);
  const onMoveAt = Date.now();
  const { holdMs } = goBotMoveBudget(clock, {
    roomId: room.id,
    ply: state.go.moves.length,
    engineId,
    level,
  });
  const decision = decide(state, seat, level, proposal, clock, engineId, deps, () => {
    room.engineLoadingState = state;
    scheduleTenantLifecycleTimers(goTenant, room, ctx);
  }).then(
    (choice) => ({ ...choice, error: null }),
    (error: Error) => ({ action: null, record: null, loadMs: 0, error }),
  );
  const current = () =>
    scheduledSearches.get(room) === ticket &&
    room.projection.state === state &&
    !room.stopping &&
    botSeat(room)?.seat === seat;
  const moveEvent = (at: number, move: GoRoomMove, loadMs: number): GoEvent => {
    const event: GoEvent = { type: 'move-played', at, roomId: room.id, color: seat, move };
    const charged = clockWithoutLoad(room, event, loadMs);
    return charged ? { ...event, clock: charged } : event;
  };
  room.engineTimer = setTimeout(() => {
    room.engineTimer = null;
    void (async () => {
      const result = await decision;
      if (!current()) return;
      if (result.error instanceof GoKatagoUnavailableError) {
        // Fail closed (decided 2026-12-13): no weaker stand-in for a KataGo level.
        reportEngineTrouble({
          kind: 'go_katago_failed_closed',
          variant: 'go',
          effect: 'game-ended',
          roomId: room.id,
          engineId,
          ply: state.go.moves.length,
          detail: { seat, level },
          error: engineErrorText(result.error),
        });
        const seq = await ctx.appendEvent(room, goKatagoFailureEvent(state, seat, Date.now()));
        const event = room.events[seq];
        if (event) ctx.broadcastEventAppended(room, event, seq);
        return;
      }
      if (result.error) {
        reportEngineTrouble({
          kind: 'go_bot_search_fallback',
          variant: 'go',
          effect: 'weaker-answer',
          roomId: room.id,
          detail: { seat },
          error: engineErrorText(result.error),
        });
      }
      const action: BotAction = result.error
        ? (() => {
            const move = goBotFallbackMove(state, seat);
            return move ? { kind: 'move' as const, move } : null;
          })()
        : result.action;
      if (action === null) return;
      let pace: ReplyPace | undefined;
      if (result.record && action.kind === 'move') {
        pace = goBotReplyPace({
          room: { id: room.id, seats: room.projection.seats },
          state,
          engineId,
          clock,
          decision: result.record.decision,
          computeMs: Date.now() - onMoveAt,
        });
        // The hold sits on the room's engine timer, so whatever stops or
        // replaces the bot's turn (a resign, an abort, cleanup) drops it too.
        const { waitMs } = pace;
        if (waitMs > 0) {
          await new Promise<void>((resolve) => {
            room.engineTimer = setTimeout(resolve, waitMs);
            room.engineTimer.unref();
          });
          room.engineTimer = null;
          if (!current()) return;
        }
      }
      // Queued before the append: a move that ends the game flushes the queue.
      if (result.record) {
        const played =
          action.kind === 'move' && (action.move.type === 'place' || action.move.type === 'pass')
            ? formatGoMove(action.move, state.go.size)
            : null;
        queueEngineDecision(
          room,
          goBotDecisionPayload({
            roomId: room.id,
            engineId,
            seat,
            ply: state.go.moves.length,
            size: state.go.size,
            record: result.record,
            played,
            ...(pace ? { pace } : {}),
          }),
        );
      }
      const at = Date.now();
      const seq =
        action.kind === 'resign'
          ? await ctx.appendEvent(room, { type: 'seat-resigned', at, roomId: room.id, color: seat })
          : await ctx.appendEvent(room, moveEvent(at, action.move, result.loadMs));
      const event = room.events[seq];
      if (event) ctx.broadcastEventAppended(room, event, seq);
    })()
      .catch((err) => {
        reportEngineTrouble({
          kind: 'go_bot_move_failure',
          variant: 'go',
          effect: 'bot-stuck',
          roomId: room.id,
          detail: { seat },
          error: engineErrorText(err),
        });
      })
      .finally(() => {
        // Still the same position: no move came of it, so the clock counts again.
        if (scheduledSearches.get(room) !== ticket || room.engineLoadingState !== state) return;
        room.engineLoadingState = undefined;
        if (room.projection.state === state) scheduleTenantLifecycleTimers(goTenant, room, ctx);
      });
  }, holdMs);
  room.engineTimer.unref();
  return null;
}
