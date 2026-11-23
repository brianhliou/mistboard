// Go admission for creation, socket connections and live payloads (#1231).
// An admin playtest, the Three Kingdoms banqi shape: admins are admitted with
// the runtime flag off (prod), and MISTBOARD_GO_ENABLED opens Go to everyone
// on a dev pair. Every other account and every guest is refused the same way
// as a disabled variant. Listings never show Go while its spec is hidden
// (isGoGame, persistence-counted-games.ts notHiddenPlaytestGame, watch-channels.ts).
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
