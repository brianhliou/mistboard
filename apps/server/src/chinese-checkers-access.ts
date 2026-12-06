import { CHINESE_CHECKERS_SPEC_ID } from '@mistboard/game';

// The tenant's room id namespace (#1232). Kept here, beside the listing test,
// so the hidden-playtest filters can name a Chinese checkers game without
// importing the tenant runtime.
export const CHINESE_CHECKERS_ROOM_ID_PREFIX = 'ccp_';

// The prefix catches rows with no variant metadata; the spec id catches the rest.
export function isChineseCheckersGame(game: {
  roomId: string;
  variant?: string;
  gameSpecId?: string;
}): boolean {
  return (
    game.roomId.startsWith(CHINESE_CHECKERS_ROOM_ID_PREFIX) ||
    game.variant === CHINESE_CHECKERS_SPEC_ID ||
    game.gameSpecId === CHINESE_CHECKERS_SPEC_ID
  );
}
