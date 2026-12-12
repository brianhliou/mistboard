// KataGo's dead stones for the pass that ends a Go game (#1231).
//
// The pass that ends play carries the dead-stone proposal, and the move log
// keeps it, so a replay applies the logged list and never reads again. Where
// this server has KataGo (go-katago-engine.ts), the proposal is KataGo's read
// at every bot level, the TypeScript levels 1 to 3 included; the playout
// estimate (proposeGoDeadStones) stays the fallback for anything else: no
// engine, a timeout, a crash, a reply naming a point off the board or with no
// stone, a restart, a pass back that lands before the read does.
//
// Against the bot, the read is taken while the bot is about to pass, before
// its pass goes out, and held here for the position play then ends in:
//   - the bot's pass ends play: the read is taken and stamped on that pass;
//   - the bot passes first: the read is taken for the position after the
//     human passes back, and held. The human's pass looks it up synchronously
//     (go-tenant.ts canonicalMove) and never waits on the engine; any other
//     reply leaves a key that no longer matches.
// Between two people, the read starts as soon as one side passes (the event
// writer re-arms server-go-bots.ts after every event) and is held for the
// other side's pass back, which looks it up the same way and never waits.
// A resume keeps the moves, so a later ending is a new key and a new read.

import { formatGoMove, type GoState, goKatagoPositionEligible, playGoMove } from '@mistboard/game';
import { engineErrorText, reportEngineTrouble } from './engine-trouble-alert.js';
import { type GoKatagoProvider, goKatagoProvider } from './go-katago-engine.js';
import { logger } from './obs.js';

/** Hard cap on one read: the queue behind other rooms' moves, a cold start
 * and both reads. Warm, the two reads take about 0.7 s on the b10 net and
 * 0.22 s on b6 (M-series Mac); a cold b10 start took about 1.3 s on prod
 * (2026-12-12), so the read runs on a process already up and cold-starts
 * only b6 (GoKatagoProvider.deadReadNet). */
export const GO_DEAD_READ_CAP_MS = 1_500;
/** Rooms with a held read at once; the oldest goes first. */
const MAX_HELD_READS = 256;

type HeldRead = { readonly key: string; readonly dead: readonly number[] };
const held = new Map<string, HeldRead>();
/** The read in flight for each room. Only the latest one asked may hold its
 *  answer, so a slow read for an older position never replaces a newer one. */
const asked = new Map<string, { readonly key: string; readonly ticket: object }>();

function positionKey(go: GoState): string {
  const moves = go.moves.map((move) => `${move.color[0]}${formatGoMove(move, go.size)}`);
  return `${go.size}|${go.rules.komi}|${go.root}|${moves.join(',')}`;
}

/** The position play ends in when the side to move passes now and, if that
 * does not end play, the other side passes back. Null when neither does. */
export function goPositionClosedByPasses(go: GoState): GoState | null {
  let state = go;
  for (let i = 0; i < 2; i += 1) {
    if (state.phase !== 'play') return null;
    const played = playGoMove(state, { type: 'pass' });
    if (!played.ok) return null;
    state = played.state;
    if (state.phase === 'scoring') return state;
  }
  return null;
}

/** KataGo's dead stones for `ended`, or null whenever the estimate should
 * stand instead. Never rejects. */
export async function readGoDeadStones(
  ended: GoState,
  deps: { provider?: GoKatagoProvider | null; capMs?: number; roomId?: string } = {},
): Promise<number[] | null> {
  if (ended.phase !== 'scoring' || !goKatagoPositionEligible(ended)) return null;
  const provider = deps.provider === undefined ? goKatagoProvider() : deps.provider;
  if (!provider) return null;
  const started = Date.now();
  try {
    const dead = await provider.deadStones(ended, deps.capMs ?? GO_DEAD_READ_CAP_MS);
    // Logged on success too: without it a server with no engine and a server
    // whose every read lands look the same, and the cap cannot be measured.
    logger.info({
      kind: 'go_katago_dead_read',
      ply: ended.moves.length,
      elapsed_ms: Date.now() - started,
      dead: dead.length,
      at: Date.now(),
    });
    return dead;
  } catch (error) {
    reportEngineTrouble({
      kind: 'go_katago_dead_fallback',
      variant: 'go',
      effect: 'weaker-answer',
      roomId: deps.roomId,
      ply: ended.moves.length,
      error: engineErrorText(error),
      detail: { elapsed_ms: Date.now() - started },
    });
    return null;
  }
}

/** Hold a read for `roomId` until a pass ends play in `ended`. */
export function holdGoDeadRead(roomId: string, ended: GoState, dead: readonly number[]): void {
  held.delete(roomId);
  held.set(roomId, { key: positionKey(ended), dead: [...dead] });
  while (held.size > MAX_HELD_READS) {
    const oldest = held.keys().next().value;
    if (oldest === undefined) break;
    held.delete(oldest);
  }
}

/** The read held for this exact ended position, consumed; null otherwise. A
 * held read for any other position is dropped. Synchronous. */
export function takeGoDeadRead(roomId: string, ended: GoState): readonly number[] | null {
  const read = held.get(roomId);
  if (!read) return null;
  held.delete(roomId);
  return read.key === positionKey(ended) ? read.dead : null;
}

export function forgetGoDeadRead(roomId: string): void {
  held.delete(roomId);
  asked.delete(roomId);
}

/**
 * Before the bot's pass in `go` goes out: read the position play will end in
 * (now, or after the human passes back) and hold it for that pass. Without a
 * read nothing is held and the estimate is stamped.
 */
export async function prepareGoDeadRead(
  roomId: string,
  go: GoState,
  deps: { provider?: GoKatagoProvider | null; capMs?: number } = {},
): Promise<void> {
  forgetGoDeadRead(roomId);
  const ended = goPositionClosedByPasses(go);
  if (!ended) return;
  const ticket = {};
  asked.set(roomId, { key: positionKey(ended), ticket });
  const dead = await readGoDeadStones(ended, { ...deps, roomId });
  if (asked.get(roomId)?.ticket !== ticket) return;
  asked.delete(roomId);
  if (dead) holdGoDeadRead(roomId, ended, dead);
}

/**
 * Between two people, after one side's pass: read the position the other
 * side's pass back would end play in, and hold it for that pass. Null when
 * there is nothing to read (no pass on the table, or the read for this exact
 * position is already in flight or held, as when a reconnect re-arms the
 * scheduler), else the read, which never rejects.
 */
export function prepareGoPassBackRead(
  roomId: string,
  go: GoState,
  deps: { provider?: GoKatagoProvider | null; capMs?: number } = {},
): Promise<void> | null {
  if (go.phase !== 'play' || go.consecutivePasses !== 1) return null;
  const ended = goPositionClosedByPasses(go);
  if (!ended) return null;
  const key = positionKey(ended);
  if (asked.get(roomId)?.key === key || held.get(roomId)?.key === key) return null;
  return prepareGoDeadRead(roomId, go, deps);
}
