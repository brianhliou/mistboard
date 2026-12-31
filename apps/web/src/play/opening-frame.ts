import type { GameSpecId } from '@mistboard/game/game-specs';
import type { LandingBotRung } from '../landing-bot-policy.js';
import { OPENING_VIEW_ID } from '../variant-tenant/deferred-room.js';
import type { TenantSocketFrame } from '../variant-tenant/socket-client.js';

// The opening position of a play page, as the hello a fresh room would send.
// openings/<gameSpecId>.json holds what the first seat sees before the first
// move, captured from a real room; apps/server's play-openings.test.ts holds
// each one to a room dealt today, so a rules change cannot leave a stale board.

export type PlayOpening = {
  /** The seat the visitor takes: the one that moves first. */
  seat: string;
  /** Both seats. */
  colors: string[];
  /** Fields of the hello only some games send (Banqi's move list so far). */
  extras: Record<string, unknown>;
  /** The view, under the id a page carries until a room replaces it. */
  state: Record<string, unknown> & { id: string };
};

export type Pace = { initialMs: number; incrementMs: number };

export function otherSeat(opening: PlayOpening): string {
  return opening.colors.find((color) => color !== opening.seat)!;
}

export function openingFrame(
  gameSpecId: GameSpecId,
  opening: PlayOpening,
  bot: LandingBotRung,
  pace: Pace,
  viewer: { name: string; handle: string } | null = null,
): TenantSocketFrame {
  const at = Date.now();
  const botSeat = otherSeat(opening);
  const frame = {
    type: 'hello' as const,
    roomId: OPENING_VIEW_ID,
    gameSpecId,
    serverAt: at,
    clients: 1,
    seat: opening.seat,
    solo: false,
    abortDeadline: null,
    clock: {
      activeColor: null,
      initialMs: pace.initialMs,
      incrementMs: pace.incrementMs,
      remainingMs: Object.fromEntries(opening.colors.map((color) => [color, pace.initialMs])),
      runningSince: null,
    },
    connectedSeats: Object.fromEntries(opening.colors.map((color) => [color, true])),
    events: [],
    // Both seats taken: an empty one reads as a friend still to be invited.
    seats: { [opening.seat]: OPENING_VIEW_ID, [botSeat]: bot.engineId ?? bot.botId ?? bot.name },
    // A signed-in visitor sits down under the name the room will give them.
    seatDisplayNames: { [botSeat]: bot.name, ...(viewer && { [opening.seat]: viewer.name }) },
    seatProfiles: {
      ...(bot.botId && { [botSeat]: { botId: bot.botId } }),
      ...(viewer && { [opening.seat]: { handle: viewer.handle } }),
    },
    timeControl: pace,
    roomMode: 'pve',
    pveEngineId: bot.engineId ?? null,
    ...opening.extras,
    state: opening.state,
  };
  return frame as unknown as TenantSocketFrame;
}
