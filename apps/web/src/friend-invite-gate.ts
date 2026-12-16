import './friend-invite-gate.css';
import type { GameSpecId } from '@mistboard/game';
import { maybeGameSpecForId } from '@mistboard/game/game-specs';
import { compactPaceLabel, findTimeControl } from '@mistboard/game/time-controls';
import { isFlipSeatVariant } from './flip-seat-ink.js';
import { firstMoverColorName, secondMoverColorName, variantDisplayLabel } from './game-display.js';
import { t } from './i18n/catalog.js';
import { seatTokenForRoom } from './live-state.js';
import { takeInAppRoomEntry } from './room-entry.js';
import { buildRoomInviteBoard } from './room-invite-preview.js';
import type { SeatSide } from './seat-start-view.js';
import { renderVariantMarker } from './variant-markers.js';
import { seatsNamePlayers } from './variant-seat-label.js';
import { variantMiniIdForGameSpec } from './variants.js';

// The Join step on a live friend link (#1436). Dialing a room's socket claims an
// open seat, so a friend who only opened the link to look was already seated,
// and the game was waiting on them. Before the room dials, this asks the server
// whether this visit is an invitation (GET /api/rooms/:id/invite: `invite` is
// set only for a live friend-link room with one seat taken and one open, to a
// reader who holds none of its seats, and null for every other room). If it is,
// a panel over the page says "Alice invited you to Xiangqi, 3 + 2" with the
// start board and a Join button, and the room dials only when Join is pressed.
// Anything else (`invite: null`, an error, a network failure) dials at once, as
// before. The request is skipped where the answer is already known: a browser
// holding the room's seat token, and a room this tab just opened by its own
// action (room-entry.ts). Shared by the Fog Chess shell and the tenant rooms.
//
// The panel covers the page with the site background rather than dimming it:
// nothing has dialed yet, so the room behind is an empty frame, and the panel
// carries the start board itself. Under it: the variant marker, the creator's
// rating when their profile shows one, Casual or Rated, and the side the friend
// will play when the seat fixes it; "Not now" goes home without taking the seat.

export type FriendInvite = {
  gameSpecId: string;
  timeControl: { initialMs: number; incrementMs: number } | null;
  rated: boolean;
  creatorName: string | null;
  creatorRating: { rating: number; provisional: boolean } | null;
  creatorColor: string | null;
};

export function parseFriendInvite(value: unknown): FriendInvite | null {
  if (!value || typeof value !== 'object') return null;
  const body = value as Record<string, unknown>;
  if (typeof body.gameSpecId !== 'string' || body.gameSpecId === '') return null;
  let timeControl: FriendInvite['timeControl'] = null;
  const tc = body.timeControl as Record<string, unknown> | null | undefined;
  if (tc && typeof tc === 'object' && typeof tc.initialMs === 'number') {
    timeControl = {
      initialMs: tc.initialMs,
      incrementMs: typeof tc.incrementMs === 'number' ? tc.incrementMs : 0,
    };
  }
  const name = typeof body.creatorName === 'string' ? body.creatorName.trim() : '';
  const creatorName = name === '' ? null : name;
  const r = body.creatorRating as Record<string, unknown> | null | undefined;
  // A rating belongs to a named account; a guest never shows one.
  const creatorRating =
    creatorName && r && typeof r === 'object' && Number.isFinite(r.rating)
      ? { rating: Math.round(r.rating as number), provisional: r.provisional === true }
      : null;
  const color = typeof body.creatorColor === 'string' ? body.creatorColor : '';
  return {
    gameSpecId: body.gameSpecId,
    timeControl,
    rated: body.rated === true,
    creatorName,
    creatorRating,
    creatorColor: color === '' ? null : color,
  };
}

// A two-seat variant's seat ids in move order, as the server names them.
function seatPair(gameSpecId: string): readonly [string, string] {
  const family = maybeGameSpecForId(gameSpecId)?.family;
  if (family === 'go' || family === 'gomoku') return ['black', 'white'];
  if (family === 'mahjong') return ['east', 'west'];
  if (family === 'chinese-checkers') return ['red', 'blue'];
  if (gameSpecId === 'chess' || gameSpecId === 'dark-chess') return ['white', 'black'];
  return ['red', 'black'];
}

/**
 * The seat the friend will take, in move order ('second' when the creator holds
 * the first mover's seat), or null when the seat does not fix a side: a flip
 * variant binds ink on the first flip, Xiangqi Mahjong's seats only alternate
 * the deal, and an unknown seat names nothing.
 */
export function friendInviteJoinerSeat(invite: FriendInvite): SeatSide | null {
  const id = invite.gameSpecId;
  if (!invite.creatorColor || !maybeGameSpecForId(id)) return null;
  if (isFlipSeatVariant(id) || seatsNamePlayers(id)) return null;
  const [first, second] = seatPair(id);
  if (invite.creatorColor === first) return 'second';
  if (invite.creatorColor === second) return 'first';
  return null;
}

/** The side the friend will play, named as the room names it ("Black"), or null. */
export function friendInviteJoinerSide(invite: FriendInvite): string | null {
  const seat = friendInviteJoinerSeat(invite);
  if (!seat) return null;
  const id = invite.gameSpecId;
  return seat === 'second' ? secondMoverColorName(id) : firstMoverColorName(id);
}

/**
 * The seat the panel's start board is drawn for: the friend's own, so their
 * pieces sit at the bottom. Unknown, an open variant keeps its default board
 * and a fog variant draws the first mover's start view (White's in Fog Chess):
 * at move 0 either seat's view is public, and a fog board with no seat draws
 * nothing.
 */
export function friendInviteBoardSide(invite: FriendInvite): SeatSide | undefined {
  const seat = friendInviteJoinerSeat(invite);
  if (seat) return seat;
  return maybeGameSpecForId(invite.gameSpecId)?.visibility === 'dark' ? 'first' : undefined;
}

/** "Alice (1650)", "Alice (1500?)" while provisional, or the bare name. */
function creatorLabel(name: string, invite: FriendInvite): string {
  const r = invite.creatorRating;
  if (!r) return name;
  return `${name} (${r.rating}${r.provisional ? '?' : ''})`;
}

/** "Casual · You play Black": the line under the heading. */
export function friendInviteFacts(invite: FriendInvite): string {
  const parts = [invite.rated ? t('live.modeRated') : t('live.modeCasual')];
  const side = friendInviteJoinerSide(invite);
  if (side) parts.push(t('live.friendInviteYouPlay', { side }));
  return parts.join(' \u00b7 ');
}

/**
 * "Alice invited you to Xiangqi, 3 + 2"; "A guest invited you to ..." for a
 * guest. The guest line is its own string: Chinese sets a space only beside a
 * latin account name ("Alice 邀请你下象棋"), never after "一位访客".
 */
export function friendInviteHeading(invite: FriendInvite): string {
  const variant = variantDisplayLabel(invite.gameSpecId);
  const tc = invite.timeControl;
  const name = invite.creatorName ? creatorLabel(invite.creatorName, invite) : null;
  if (!tc) {
    return name
      ? t('live.friendInvitedYouUntimed', { name, variant })
      : t('live.friendGuestInvitedYouUntimed', { variant });
  }
  const label =
    findTimeControl(tc.initialMs, tc.incrementMs)?.label ??
    compactPaceLabel(tc.initialMs, tc.incrementMs);
  // Non-breaking spaces keep "3 + 2" on one line when the heading wraps.
  const pace = label.replace(/ /g, '\u00a0');
  return name
    ? t('live.friendInvitedYou', { name, variant, pace })
    : t('live.friendGuestInvitedYou', { variant, pace });
}

/**
 * Keyboard focus lands on Join so Enter takes the seat, but the ring shows only
 * once the visitor uses the keyboard: `focusVisible: false` where the browser
 * takes it, and the stylesheet drops the ring for :focus:not(:focus-visible)
 * (friend-invite-gate.css).
 */
export function focusWithoutRing(el: HTMLElement): void {
  // Not in TypeScript's DOM types yet.
  const options: FocusOptions & { focusVisible?: boolean } = { focusVisible: false };
  el.focus(options);
}

async function fetchFriendInvite(roomId: string): Promise<FriendInvite | null> {
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/invite`);
    if (!res.ok) return null;
    const body = (await res.json()) as { invite?: unknown } | null;
    return parseFriendInvite(body?.invite);
  } catch {
    return null;
  }
}

export function showJoinPanel(invite: FriendInvite, onJoin: () => void): void {
  const overlay = document.createElement('div');
  overlay.className = 'friend-invite-overlay';
  overlay.setAttribute('data-friend-invite', '');
  const panel = document.createElement('div');
  panel.className = 'friend-invite-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  const heading = document.createElement('h2');
  heading.className = 'friend-invite-heading';
  heading.id = 'friend-invite-heading';
  heading.textContent = friendInviteHeading(invite);
  panel.setAttribute('aria-labelledby', heading.id);
  const miniId = variantMiniIdForGameSpec(invite.gameSpecId as GameSpecId);
  if (miniId) {
    const marker = document.createElement('span');
    marker.className = 'friend-invite-marker';
    marker.setAttribute('aria-hidden', 'true');
    marker.innerHTML = renderVariantMarker(miniId, { size: 48, label: '' });
    panel.append(marker);
  }
  const facts = document.createElement('p');
  facts.className = 'friend-invite-facts';
  facts.setAttribute('data-friend-invite-facts', '');
  facts.textContent = friendInviteFacts(invite);
  const join = document.createElement('button');
  join.type = 'button';
  join.className = 'friend-invite-join';
  join.setAttribute('data-friend-invite-join', '');
  join.textContent = t('live.friendInviteJoin');
  join.addEventListener('click', () => {
    overlay.remove();
    document.body.classList.remove('friend-invite-open');
    onJoin();
  });
  // A plain link: leaving dials nothing, so the seat stays open for the friend
  // the creator meant it for.
  const notNow = document.createElement('a');
  notNow.className = 'friend-invite-not-now';
  notNow.setAttribute('data-friend-invite-not-now', '');
  notNow.href = '/';
  notNow.textContent = t('live.friendInviteNotNow');
  const board = buildRoomInviteBoard(invite.gameSpecId, friendInviteBoardSide(invite));
  board.setAttribute('data-friend-invite-board', '');
  panel.append(heading, facts, board, join, notNow);
  overlay.append(panel);
  document.body.append(overlay);
  // Hides the board's Connecting cover while the panel is up (friend-invite-gate.css).
  document.body.classList.add('friend-invite-open');
  focusWithoutRing(join);
}

/**
 * Resolves when the room may dial its socket: at once unless this visit is a
 * friend-link invitation, else when the visitor presses Join.
 */
export async function awaitFriendInviteJoin(roomId: string): Promise<void> {
  if (!roomId) return;
  // A browser holding this room's seat token is a player coming back (the
  // creator reopening the link): never invited to its own game.
  if (seatTokenForRoom(roomId)) return;
  // A room this tab just made, matched into or set up against a bot: the
  // player is no invited friend, so there is nothing to ask.
  if (takeInAppRoomEntry()) return;
  const invite = await fetchFriendInvite(roomId);
  if (!invite) return;
  // The creator's token can land while the request is out (another tab).
  if (seatTokenForRoom(roomId)) return;
  await new Promise<void>((resolve) => showJoinPanel(invite, resolve));
}
