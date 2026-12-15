// Pregame-abort and disconnect-forfeit windows, shared by both live-room
// stacks: the legacy chess `room-manager` and the generic `variant-tenant`
// runtime. Kept in a neutral leaf so the reusable tenant layer does not have to
// import a game-lifecycle constant from the legacy chess stack (the only edge
// that coupled the two) — and so the eventual room-manager removal can't take
// the constant with it.

// How long the side to move has to play their first move before the game is
// auto-aborted. One window for white's move 1, then a fresh one for black's.
export const ABORT_WINDOW_MS = 30_000;

// The same first-move window in a game against a bot (PvE), while the HUMAN
// owes the move. Nobody is waiting on the other side, so the short window only
// cancelled games: stored games showed it cancelling 43% of xiangqi bot games,
// and 59 of 74 new players' never-moved first xiangqi games (#668). Running
// out still aborts (`pregame-timeout`), never a loss. The bot's own first move
// keeps ABORT_WINDOW_MS, so a dead engine still ends the wait as fast as it
// did. Applies only while the game clock is not running, so the window can
// never outlast a clock and turn a cancel into a flag.
export const PVE_ABORT_WINDOW_MS = 5 * 60_000;

// How long a room whose seats are not all filled stays open before it is
// auto-aborted. This is the "shared an invite link, nobody came" window, and it
// is deliberately much longer than ABORT_WINDOW_MS: waiting for a friend to
// click a link is normal, waiting 30 seconds for them is not a game. Matches
// the durable guest-prestart policy default so the two agree.
export const JOIN_WINDOW_MS = 15 * 60_000;

// The join window for a room the LOBBY made, anchored to the room's creation.
// Both players were already waiting when the lobby paired them and each tab is
// redirected the moment it learns of the match, so an opponent who has not
// connected within this window is not coming (their tab closed or their phone
// slept while they sought). Unlike an invite room, a lobby room aborts on this
// window even while the other player sits in it: there is nobody to invite.
// Prod, 2026-10-02: a jieqi joiner waited alone under "copy the invite link".
export const LOBBY_NO_SHOW_ABORT_MS = 30_000;

// The first-move window in a friend-link room (#1436): two friends who just
// sat down are not a no-show, and a 30 second countdown read as the game
// ending under them. Both first moves get this longer window instead, and it is
// silent: the room carries no visible abortDeadline, so neither player sees an
// "aborting in" line. Five minutes, the same as a bot game's first move
// (PVE_ABORT_WINDOW_MS): long enough for two friends to settle in, short enough
// that a seated game nobody plays does not hold both players for a quarter
// hour. It is its own value, not JOIN_WINDOW_MS, which still gives an unjoined
// link 15 minutes. Running out still aborts (`pregame-timeout`), never a loss.
// Only while the game clock is not running, like PVE_ABORT_WINDOW_MS.
export const FRIEND_FIRST_MOVE_SILENT_WINDOW_MS = 5 * 60_000;

/** Does this first-move phase of a room get the silent friend-link window? */
export function friendLinkSilentFirstMove(
  pairing: string | undefined,
  phase: string | null,
  clock: { activeColor: unknown } | null | undefined,
): boolean {
  if (pairing !== 'friend-link') return false;
  if (phase === null || phase === 'unjoined') return false;
  return !clock || clock.activeColor === null;
}

// How long a disconnected player has to return before forfeiting an
// in-progress game (post-move-1). Reconnecting within the window cancels it.
// Only reachable while PVP_DISCONNECT_FORFEIT_ENABLED is true; PvE never
// forfeits a disconnect at all (see tenantForfeitingSeat / forfeitingSeat).
export const FORFEIT_WINDOW_MS = 30_000;

// The human-opponent half of the same question, OFF since 2026-09-22 (#436).
// Brian, that day: "maybe against players we'll implement abandonment, but keep
// it off for players too for now. we might turn it back on if there's
// measurement justifying it."
//
// The PvE case is settled on its own merits above. This is the weaker one: a
// waiting opponent is a real person, so a leaver does owe them an ending. But
// the ending we were giving them was reached by a socket close, and the server
// has no ws heartbeat, so on mobile that fires when the tab suspends, not when
// the player leaves. A clocked game already ends itself while someone is away:
// the clock runs through the disconnect and the absent seat flags, which is
// what happens at a physical board too.
//
// What would justify turning it back on: a waiting player saying the wait is
// the problem, or a measured rate of PvP games left unfinished. Neither exists
// -- clocked PvP is 8 completed games since launch. Until then, nobody loses a
// game because a connection dropped.
//
// Cost, accepted: an UNTIMED PvP game whose players both leave has no in-memory
// reaper left (11 completed untimed PvP games since launch, 6 of which ended by
// this forfeit). It is bounded -- the create route defaults a time control
// rather than yielding a clockless room (variant-tenant/rooms-route.ts), and an
// old clockless room hydrating after a restart lands in `paused` for the 24 h
// stale-paused sweep. See the reaper-coverage matrix.
export const PVP_DISCONNECT_FORFEIT_ENABLED = false;
