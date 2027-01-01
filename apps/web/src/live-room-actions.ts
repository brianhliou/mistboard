import type { Color, PlayerView } from '@mistboard/game';
import { isAllowedEngineTimeControl } from '@mistboard/game/time-controls';
import {
  createFriendInviteCard,
  type FriendInviteCard,
  friendInviteLink,
} from './friend-link-block.js';
import { showBotGameInProgressIfRefused } from './game-in-progress.js';
import { t } from './i18n/catalog.js';
import type { LiveRefs } from './live-state.js';
import { liveState } from './live-state.js';
import { correspondenceAwaitingOpponent, liveBotFailedToMove } from './live-status.js';
import { currentView } from './live-view.js';
import { createPostGameBotLadderController } from './postgame-bot-ladder.js';
import { clearPostGameSheet, renderPostGameActions } from './postgame-panel.js';
import { rememberBotRoomRequest } from './pve-memory.js';
import { rematchControls } from './rematch-controls.js';
import { postThroughRestart } from './room-create-retry.js';
import { noteInAppRoomEntry } from './room-entry.js';
import { nextRoomHref } from './room-url.js';
import { tagShareUrl } from './share-link-tags.js';
import { isColor, oppositeColor } from './web-utils.js';

type RoomActionRefs = Pick<LiveRefs, 'roomActions'>;
type SendSocket = (payload: unknown) => boolean;

type RoomActionDeps = {
  sendSocket: SendSocket;
};

let playAgainStatus: 'idle' | 'creating' | 'failed' = 'idle';
// The rematch room already made (#825): Back from it must not find a stuck
// "Creating", and a second click goes there instead of making another room.
let playAgainUrl: { room: string; url: string } | null = null;
const botLadder = createPostGameBotLadderController();

export type PlayAgainRoomRequestBody = {
  mode: 'pvp' | 'pve';
  variant: string;
  engineId?: string;
  preferredColor?: Color;
  timeControl?: { initialMs: number; incrementMs: number };
};

export function renderRoomActions(refs: RoomActionRefs, deps: RoomActionDeps): void {
  const view = currentView();
  syncFriendInviteCard(refs, view);
  // No standing Back-home action (lichess parity): the site nav is the way out.
  const actions: HTMLElement[] = [];
  if (shouldShowPostGameRoomActions(view)) {
    // Rematch / New opponent / Review game (postgame-panel.ts), the first two
    // for a seated player only.
    const seat = liveState.seat;
    const seated = isColor(seat);
    const variant = postGameVariant();
    const status = view?.status.type === 'finished' ? view.status : liveState.state?.status;
    const playerWon =
      seated && status?.type === 'finished' && status.winner !== null && status.winner === seat;
    const rematch = !seated
      ? null
      : liveState.roomMode === 'pvp'
        ? rematchControls(seat, oppositeColor(seat), deps.sendSocket)
        : liveState.roomMode === 'pve'
          ? playAgainButton(refs, deps)
          : null;
    const ladder = botLadder.build({
      roomId: liveState.room,
      variant,
      mode: liveState.roomMode,
      seated,
      // A win because the bot failed to move earns no level.
      playerWon: playerWon && !liveBotFailedToMove(status),
      engineId: liveState.pveEngineId,
      buildChallengeBody: (nextEngineId) => {
        const base = buildPlayAgainRoomRequestBody();
        return base ? { ...base, mode: 'pve', engineId: nextEngineId } : null;
      },
      postRoom: (body) =>
        postThroughRestart('/api/rooms', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      onChange: () => renderRoomActions(refs, deps),
    });
    renderPostGameActions(refs.roomActions, {
      variant,
      mode: liveState.roomMode,
      seated,
      rematch,
      reviewHref: `/game/${encodeURIComponent(liveState.room)}`,
      botLadderBanner: ladder.banner,
      nextBotChallenge: ladder.nextBotButton,
      guestSignInNote: ladder.guestSignInNote,
    });
    return;
  }
  clearPostGameSheet(refs.roomActions);
  // Rooms are 'playing' from creation, so the invite window is "second seat
  // unclaimed" (the correspondence rule). A live friend room gets the invite
  // card over the board (#1436, #1462) until the friend arrives, and nothing
  // in the column.
  const inviteOpen = view?.status.type === 'playing' && correspondenceAwaitingOpponent();
  if (inviteOpen && isColor(liveState.seat)) {
    actions.unshift(copyLinkButton());
  }
  if (liveState.engineRequested)
    actions.push(roomAction(t('live.newDebugRoom'), 'dark-chess', 'engine'));
  refs.roomActions.replaceChildren(...actions);
}

// A live friend-link room whose friend has not arrived (#1436): the creator gets
// the invite card over the board. This shell's payload carries no seat map (a
// guest seat has no display name), so "not arrived" reads as "nobody named
// holds the other seat, it is not connected, and nobody has moved"; a guest
// friend whose tab drops before the first move brings "Show invite" back.
export function liveFriendInviteOpen(view: PlayerView | null): boolean {
  if (view?.status.type !== 'playing' || view.lastMove) return false;
  if (liveState.roomMode !== 'pvp' || liveState.pairing !== 'friend-link') return false;
  const seat = liveState.seat;
  if (!isColor(seat)) return false;
  const theirs = oppositeColor(seat);
  if (liveState.seatDisplayNames[theirs]) return false;
  return liveState.connectedSeats[theirs] !== true;
}

// One card per page, kept across renders so a presence frame does not reset
// "Link copied" or reopen a card the player closed.
const friendInviteCard = createFriendInviteCard();

// The room's waiting notice (live-render.ts) carries the card's "Show invite".
export function liveFriendInviteCard(): FriendInviteCard {
  return friendInviteCard;
}

function syncFriendInviteCard(refs: RoomActionRefs, view: PlayerView | null): void {
  const open = liveFriendInviteOpen(view);
  const host = open
    ? (refs.roomActions.ownerDocument
        .querySelector('[data-board]')
        ?.closest<HTMLElement>('.board-stage') ?? null)
    : null;
  friendInviteCard.sync({
    open,
    room: liveState.room,
    host,
    ...(open ? { url: friendInviteLink() } : {}),
  });
}

export function shouldShowPostGameRoomActions(view: PlayerView | null): boolean {
  return view?.status.type === 'finished' || liveState.state?.status.type === 'finished';
}

// Exported for the share-link tag test (#1223).
export function copyLinkButton(): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'primary';
  btn.textContent = t('live.copyInviteLink');
  btn.addEventListener('click', () => {
    navigator.clipboard
      .writeText(tagShareUrl(window.location.href, 'invite'))
      .then(() => {
        btn.textContent = t('live.linkCopied');
        setTimeout(() => {
          btn.textContent = t('live.copyInviteLink');
        }, 2000);
      })
      .catch(() => {});
  });
  return btn;
}

function roomAction(
  label: string,
  href: string,
  toneOrDev?: 'primary' | 'engine',
): HTMLAnchorElement {
  const link = document.createElement('a');
  link.href = toneOrDev === 'engine' ? roomUrl('dark-chess', 'engine') : href;
  if (toneOrDev === 'primary') link.className = 'primary';
  link.textContent = label;
  return link;
}

function playAgainButton(refs: RoomActionRefs, deps: RoomActionDeps): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = playAgainStatus === 'failed' ? 'danger' : '';
  button.disabled = playAgainStatus === 'creating';
  button.textContent =
    playAgainStatus === 'creating'
      ? t('setup.creating')
      : playAgainStatus === 'failed'
        ? t('live.tryPlayAgain')
        : t('live.rematch');
  button.addEventListener('click', () => {
    void createPlayAgainRoom(refs, deps);
  });
  return button;
}

async function createPlayAgainRoom(refs: RoomActionRefs, deps: RoomActionDeps): Promise<void> {
  if (playAgainStatus === 'creating') return;
  if (playAgainUrl?.room === liveState.room) {
    noteInAppRoomEntry(playAgainUrl.url);
    window.location.assign(nextRoomHref(playAgainUrl.url));
    return;
  }
  const body = buildPlayAgainRoomRequestBody();
  if (!body) return;
  playAgainStatus = 'creating';
  renderRoomActions(refs, deps);
  try {
    const response = await postThroughRestart('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    // One bot game at a time (#1459): the ask links the game in progress.
    if (!response.ok && (await showBotGameInProgressIfRefused(response))) {
      playAgainStatus = 'idle';
      renderRoomActions(refs, deps);
      return;
    }
    if (!response.ok) throw new Error(`room creation failed: ${response.status}`);
    const data = (await response.json()) as { url?: string };
    if (!data.url) throw new Error('room creation response missing url');
    rememberBotRoomRequest(body);
    playAgainUrl = { room: liveState.room, url: data.url };
    playAgainStatus = 'idle';
    renderRoomActions(refs, deps);
    noteInAppRoomEntry(data.url);
    window.location.assign(nextRoomHref(data.url));
  } catch (err) {
    console.warn(err);
    playAgainStatus = 'failed';
    renderRoomActions(refs, deps);
  }
}

export function buildPlayAgainRoomRequestBody(): PlayAgainRoomRequestBody | null {
  if (liveState.roomMode !== 'pvp' && liveState.roomMode !== 'pve') return null;
  const preferredColor =
    liveState.roomMode === 'pve' && isColor(liveState.seat)
      ? oppositeColor(liveState.seat)
      : undefined;
  const variant =
    currentView()?.variant ??
    liveState.state?.variant ??
    liveState.variantRequested ??
    'dark-chess';
  // A bot rematch carries the pace only when the bot still plays it: a Fog bot
  // game from before #1431 (a custom or 30+20 clock) would be refused, so it
  // falls back to the server's bot default (10+5).
  const timeControl =
    liveState.timeControl &&
    (liveState.roomMode !== 'pve' ||
      isAllowedEngineTimeControl(variant, liveState.timeControl, liveState.pveEngineId))
      ? liveState.timeControl
      : null;
  return {
    mode: liveState.roomMode,
    variant,
    ...(liveState.roomMode === 'pve' && liveState.pveEngineId
      ? { engineId: liveState.pveEngineId }
      : {}),
    ...(preferredColor ? { preferredColor } : {}),
    // Carry the current game's time control into the rematch. Without this the
    // server falls back to its default clock (3+2), so "play again" on a 1+1
    // game silently started a 3+2 game (room 7bf718fa → b52b5221).
    ...(timeControl ? { timeControl } : {}),
  };
}

function postGameVariant(): string | undefined {
  return (
    currentView()?.variant ?? liveState.state?.variant ?? liveState.variantRequested ?? undefined
  );
}

function roomUrl(variant: PlayerView['variant'], dev?: 'engine'): string {
  const params = new URLSearchParams({
    reset: '1',
    room: crypto.randomUUID(),
  });
  params.set('variant', variant);
  if (dev) params.set('dev', dev);
  return `/?${params}`;
}
