// A room this tab is about to open by its own action (#1436): a setup dialog's
// new game, a lobby match, a bot game, Play again or a rematch. The room page's
// friend-invite gate asks the server whether a visit is an invitation; for these
// rooms the answer is already known (the player made or was matched into the
// room), so the page skips the request.
//
// Only the path of the room about to open is kept, in this tab's
// sessionStorage, and the room page takes it once. A link opened cold (pasted,
// clicked in a message, a new browser) carries no mark, so it still gets the
// Join step; a missing or stale mark only costs the request, never a seat.
// Kept apart from friend-invite-gate.ts so the home page does not load the
// gate's board and styles.

const ROOM_ENTRY_KEY = 'mistboard.roomEntry';

function pathOf(url: string): string | null {
  try {
    return new URL(url, window.location.href).pathname;
  } catch {
    return null;
  }
}

/** Mark `url` as opened by this tab's own action; call just before navigating. */
export function noteInAppRoomEntry(url: string): void {
  const path = pathOf(url);
  if (!path) return;
  try {
    window.sessionStorage.setItem(ROOM_ENTRY_KEY, path);
  } catch {
    // No storage: the room page asks the server, as for any visit.
  }
}

/** True once when this page is the room the tab just opened by its own action. */
export function takeInAppRoomEntry(pathname: string = window.location.pathname): boolean {
  try {
    const marked = window.sessionStorage.getItem(ROOM_ENTRY_KEY);
    if (marked === null) return false;
    window.sessionStorage.removeItem(ROOM_ENTRY_KEY);
    return marked === pathname;
  } catch {
    return false;
  }
}
