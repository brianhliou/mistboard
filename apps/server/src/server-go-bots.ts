/**
 * The bot seat at a Go table (#1231), and the dead-stone read at a table
 * between two people.
 *
 * The bot is chooseGoMove in @mistboard/game, run on a worker thread
 * (go-bot-search-worker.ts) so the event loop never waits on a search; levels
 * 4 to 8 ask KataGo instead where its env paths are set (go-katago-engine.ts). This
 * module owns when the bot acts and what it does in scoring: it accepts a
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
  type GoBotDecision,
  type GoBotLevel,
  type GoColor,
  type GoRoomMove,
  type GoRoomState,
  type GoScore,
  goBotLevelForEngineId,
  goBotSeed,
  goRoomSeatMayAct,
  goRoomSeed,
  proposeGoDeadStones,
  scoreGo,
} from '@mistboard/game';
import { engineErrorText, reportEngineTrouble } from './engine-trouble-alert.js';
import { prepareGoDeadRead, prepareGoPassBackRead, takeGoDeadRead } from './go-dead-stones.js';
import {
  type GoKatagoProvider,
  searchGoBotMove,
  warmGoDeadRead,
  warmGoKatago,
} from './go-katago-engine.js';
import type { GoEvent, GoRuntimeRoom } from './go-tenant.js';
import type { TenantLifecycleContext } from './variant-tenant/lifecycle.js';

/** A reply never lands sooner than this, so a human sees their stone land first. */
const BOT_MIN_REPLY_MS = 350;
/** Wall-clock cap on one search. Level 8 (400 visits) answers in a median of
 * about 0.55 s on 9x9 on an M-series Mac; its slowest moves reach this cap,
 * which then cuts the search short instead of the visit count. */
const BOT_SEARCH_CAP_MS = 2_000;
/** The fallback when the worker fails: a short search on the event loop. */
const FALLBACK_CAP_MS = 250;
const FALLBACK_PLAYOUTS = 200;

type GoBotRoom = GoRuntimeRoom & { stopping?: boolean };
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

async function decide(
  state: GoRoomState,
  seat: GoColor,
  level: GoBotLevel,
  proposal: readonly number[] | null,
): Promise<BotAction> {
  if (state.go.phase === 'scoring') {
    const move = goBotScoringMove(state, seat, proposal);
    return move ? { kind: 'move', move } : null;
  }
  // The human passed: a pass back waits on the dead-stone read, so its net
  // starts now, beside this search, rather than inside the read's cap.
  if (state.go.consecutivePasses === 1) warmGoDeadRead();
  // The engine stops when idle; its load must not eat this move's search time.
  await warmGoKatago(level);
  const decision = await searchGoBotMove(
    state.go,
    {
      level,
      seed: searchSeed(state),
      timeMs: BOT_SEARCH_CAP_MS,
    },
    { roomId: state.id },
  );
  if (decision.resign) return { kind: 'resign' };
  const move = await goBotMoveForDecision(state, seat, decision);
  return move ? { kind: 'move', move } : null;
}

// Re-scheduling, even for the same state object, invalidates an in-flight job.
const scheduledSearches = new WeakMap<GoBotRoom, object>();

/** Schedule the bot's next action for a room; re-armed by the event writer
 * after every event. A room between people has no bot: once one of them has
 * passed it starts KataGo's read for the pass back instead. `deps` is for tests. */
export function scheduleGoBotMove(
  ctx: GoBotContext,
  room: GoBotRoom,
  deps: { provider?: GoKatagoProvider | null } = {},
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
  const decision = decide(state, seat, level, proposal).then(
    (action) => ({ action, error: null }),
    (error: Error) => ({ action: null, error }),
  );
  room.engineTimer = setTimeout(() => {
    room.engineTimer = null;
    void (async () => {
      const result = await decision;
      if (scheduledSearches.get(room) !== ticket || room.projection.state !== state) return;
      if (room.stopping || botSeat(room)?.seat !== seat) return;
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
      const at = Date.now();
      const seq =
        action.kind === 'resign'
          ? await ctx.appendEvent(room, { type: 'seat-resigned', at, roomId: room.id, color: seat })
          : await ctx.appendEvent(room, {
              type: 'move-played',
              at,
              roomId: room.id,
              color: seat,
              move: action.move,
            });
      const event = room.events[seq];
      if (event) ctx.broadcastEventAppended(room, event, seq);
    })().catch((err) => {
      reportEngineTrouble({
        kind: 'go_bot_move_failure',
        variant: 'go',
        effect: 'bot-stuck',
        roomId: room.id,
        detail: { seat },
        error: engineErrorText(err),
      });
    });
  }, BOT_MIN_REPLY_MS);
  room.engineTimer.unref();
  return null;
}
