import { describe, expect, it } from 'vitest';
import { botFailedToMove } from './bot-failure.js';

const base: Parameters<typeof botFailedToMove<'red' | 'black'>>[0] = {
  mode: 'pve',
  status: { winner: 'red', reason: 'abandonment' },
  viewerSeat: 'red',
  seatProfiles: { black: { botId: 'misty' } },
};

describe('botFailedToMove', () => {
  it('reads a bot that lost by abandonment as a bot that failed', () => {
    expect(botFailedToMove(base)).toBe(true);
    // A spectator has only the seat profiles to go by.
    expect(botFailedToMove({ ...base, viewerSeat: 'spectator' })).toBe(true);
    // An engine with no bot profile still failed the person playing it.
    expect(botFailedToMove({ ...base, seatProfiles: {} })).toBe(true);
  });

  it('leaves a person who walked away as the one who abandoned', () => {
    const status = { winner: 'black' as const, reason: 'abandonment' };
    expect(botFailedToMove({ ...base, status })).toBe(false);
    expect(botFailedToMove({ ...base, status, viewerSeat: 'spectator' })).toBe(false);
  });

  it('leaves every other ending alone', () => {
    expect(botFailedToMove({ ...base, mode: 'pvp' })).toBe(false);
    expect(botFailedToMove({ ...base, status: { winner: 'red', reason: 'resignation' } })).toBe(
      false,
    );
    expect(botFailedToMove({ ...base, status: { winner: null, reason: 'abandonment' } })).toBe(
      false,
    );
    // A spectator of a game whose bot is not known is told only what the room says.
    expect(botFailedToMove({ ...base, viewerSeat: 'spectator', seatProfiles: {} })).toBe(false);
  });
});
