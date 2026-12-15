import './friend-invite-gate.css';
import { compactPaceLabel, findTimeControl } from '@mistboard/game/time-controls';
import { variantDisplayLabel } from './game-display.js';
import { t } from './i18n/catalog.js';
import { seatTokenForRoom } from './live-state.js';
import { buildRoomInviteBoard } from './room-invite-preview.js';

// The Join step on a live friend link (#1436). Dialing a room's socket claims an
// open seat, so a friend who only opened the link to look was already seated,
// and the game was waiting on them. Before the room dials, this asks the server
// whether this visit is an invitation (GET /api/rooms/:id/invite, answered only
// for a live friend-link room with one seat taken and one open, to a reader who
// holds none of its seats). If it is, a panel over the page says "Alice invited
// you to Xiangqi, 3 + 2" with the start board and a Join button, and the room
// dials only when Join is pressed. Anything else (a stored seat token, a 404, a
// network error) dials at once, as before. Shared by the Fog Chess shell and
// the tenant rooms.

export type FriendInvite = {
  gameSpecId: string;
  timeControl: { initialMs: number; incrementMs: number } | null;
  creatorName: string | null;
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
  return { gameSpecId: body.gameSpecId, timeControl, creatorName: name === '' ? null : name };
}

/** "Alice invited you to Xiangqi, 3 + 2"; "A guest invited you to ..." for a guest. */
export function friendInviteHeading(invite: FriendInvite): string {
  const name = invite.creatorName ?? t('live.friendInviteGuest');
  const variant = variantDisplayLabel(invite.gameSpecId);
  const tc = invite.timeControl;
  if (!tc) return t('live.friendInvitedYouUntimed', { name, variant });
  const pace =
    findTimeControl(tc.initialMs, tc.incrementMs)?.label ??
    compactPaceLabel(tc.initialMs, tc.incrementMs);
  return t('live.friendInvitedYou', { name, variant, pace });
}

async function fetchFriendInvite(roomId: string): Promise<FriendInvite | null> {
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/invite`);
    if (!res.ok) return null;
    return parseFriendInvite(await res.json());
  } catch {
    return null;
  }
}

function showJoinPanel(invite: FriendInvite, onJoin: () => void): void {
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
  const join = document.createElement('button');
  join.type = 'button';
  join.className = 'button button-primary friend-invite-join';
  join.setAttribute('data-friend-invite-join', '');
  join.textContent = t('live.friendInviteJoin');
  join.addEventListener('click', () => {
    overlay.remove();
    onJoin();
  });
  panel.append(heading, buildRoomInviteBoard(invite.gameSpecId), join);
  overlay.append(panel);
  document.body.append(overlay);
  join.focus();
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
  const invite = await fetchFriendInvite(roomId);
  if (!invite) return;
  // The creator's token can land while the request is out (another tab).
  if (seatTokenForRoom(roomId)) return;
  await new Promise<void>((resolve) => showJoinPanel(invite, resolve));
}
