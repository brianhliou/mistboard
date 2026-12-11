// Go admission for creation, socket connections and live payloads (#1231).
// The spec is public and MISTBOARD_GO_ENABLED, on in prod, opens Go to everyone.
// The flag is the kill switch: off, only admins are admitted, and every other
// account and guest is refused the same way as a disabled variant. Listings
// follow the spec's public surface, not the flag (watch-channels.ts).
import { GO_SPEC_ID } from '@mistboard/game';
import { goEnabled } from './feature-flags.js';
import type { UserAccount } from './persistence.js';

// Reserved even when no room exists, like FFQ's ffq_.
export const GO_ROOM_ID_PREFIX = 'go_';

export function goAdmits(accountUser: Pick<UserAccount, 'accountRole'> | null): boolean {
  return goEnabled() || accountUser?.accountRole === 'admin';
}

export function isGoGame(game: { roomId: string; variant?: string; gameSpecId?: string }): boolean {
  return (
    game.roomId.startsWith(GO_ROOM_ID_PREFIX) ||
    game.variant === GO_SPEC_ID ||
    game.gameSpecId === GO_SPEC_ID
  );
}
