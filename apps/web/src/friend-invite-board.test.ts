// #1436: the Join panel on a live friend link draws the start board the friend
// will sit down to, from their own seat. Every public variant with a friend
// link must draw something, and a hidden-information variant draws only what
// that seat sees at move 0: the fog seat view (seat-start-view.ts) or the
// kernel's face-down deal, never a hidden piece face up.

import { GAME_SPECS } from '@mistboard/game';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type FriendInvite,
  friendInviteBoardSide,
  friendInviteJoinerSeat,
  showJoinPanel,
} from './friend-invite-gate.js';
import { resetRoomInvitePreviews } from './room-invite-preview.js';
import { renderStartPositionSvg } from './start-position-board.js';

// Every live spec opens a friend link from POST /api/rooms, except plain
// chess, which is reserved in the gate and never built (npm run variants).
const FRIEND_LINK_SPECS = GAME_SPECS.filter(
  (spec) => spec.runtimeStatus === 'live' && spec.id !== 'chess',
);

// Xiangqi Mahjong deals concealed hands onto a table with no board: the panel
// keeps its labelled tile, as its seek card does.
const NO_BOARD = new Set(['xiangqi-mahjong']);

function invite(gameSpecId: string, creatorColor: string | null): FriendInvite {
  return {
    gameSpecId,
    timeControl: { initialMs: 600_000, incrementMs: 5_000 },
    rated: false,
    creatorName: null,
    creatorRating: null,
    creatorColor,
  };
}

// The Fog Chess renderer numbers its clip-path ids per draw.
const sameDrawing = (html: string | undefined): string =>
  (html ?? '').replace(/dark-chess-live-\d+/g, 'dark-chess-live-N');

function panelBoard(): HTMLElement {
  const board = document.querySelector<HTMLElement>('[data-friend-invite-board]');
  if (!board) throw new Error('no panel board');
  return board;
}

beforeEach(() => {
  document.body.replaceChildren();
  resetRoomInvitePreviews();
});

describe('the Join panel board', () => {
  it('lists the variants it loops', () => {
    expect(FRIEND_LINK_SPECS.map((spec) => spec.id)).toEqual(
      expect.arrayContaining(['xiangqi', 'dark-chess', 'dark-xiangqi', 'jieqi', 'banqi']),
    );
    expect(FRIEND_LINK_SPECS.length).toBeGreaterThanOrEqual(15);
  });

  for (const spec of FRIEND_LINK_SPECS) {
    for (const creatorColor of [null, 'red', 'black', 'white']) {
      it(`draws ${spec.id} for a creator seat of ${creatorColor ?? 'unknown'}`, async () => {
        const inv = invite(spec.id, creatorColor);
        showJoinPanel(inv, () => {});
        const board = panelBoard();
        expect(board.textContent?.trim() || board.querySelector('svg'), spec.id).toBeTruthy();
        if (NO_BOARD.has(spec.id)) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          expect(board.querySelector('svg')).toBeNull();
          expect(board.textContent).toBe('Xiangqi Mahjong');
          return;
        }
        await vi.waitFor(() => expect(board.querySelector('svg'), spec.id).not.toBeNull());
        // Exactly the seat view the friend gets at move 0, nothing more.
        const expected = await renderStartPositionSvg(spec.id, friendInviteBoardSide(inv));
        expect(expected, spec.id).toMatch(/^\s*<svg/);
        const frame = board.querySelector('.room-invite-board-frame');
        const drawn = document.createElement('div');
        drawn.innerHTML = expected ?? '';
        drawn.querySelector('svg')?.setAttribute('preserveAspectRatio', 'xMidYMid meet');
        expect(sameDrawing(frame?.innerHTML), spec.id).toBe(sameDrawing(drawn.innerHTML));
      });
    }
  }

  it("draws a fog variant from the joiner's seat, and from the first mover's when unknown", () => {
    expect(friendInviteBoardSide(invite('dark-chess', null))).toBe('first');
    expect(friendInviteBoardSide(invite('dark-chess', 'white'))).toBe('second');
    expect(friendInviteBoardSide(invite('dark-chess', 'black'))).toBe('first');
    expect(friendInviteBoardSide(invite('dark-xiangqi', null))).toBe('first');
    expect(friendInviteBoardSide(invite('dark-xiangqi', 'red'))).toBe('second');
  });

  it("turns the board to the joiner's side, and keeps the default when it is unknown", () => {
    expect(friendInviteBoardSide(invite('xiangqi', 'red'))).toBe('second');
    expect(friendInviteBoardSide(invite('xiangqi', 'black'))).toBe('first');
    expect(friendInviteBoardSide(invite('xiangqi', null))).toBeUndefined();
    expect(friendInviteBoardSide(invite('jieqi', 'red'))).toBe('second');
    expect(friendInviteBoardSide(invite('chinese-checkers', 'red'))).toBe('second');
    expect(friendInviteBoardSide(invite('go', 'black'))).toBe('second');
    // Flip variants bind ink on the first flip; Xiangqi Mahjong's seats only
    // alternate the deal: no side to turn to.
    expect(friendInviteJoinerSeat(invite('banqi', 'red'))).toBeNull();
    expect(friendInviteBoardSide(invite('banqi', 'red'))).toBeUndefined();
    expect(friendInviteBoardSide(invite('jungle-flip', 'red'))).toBeUndefined();
    expect(friendInviteBoardSide(invite('xiangqi-mahjong', 'east'))).toBeUndefined();
  });

  it('draws Black at the bottom for a friend joining as Black', async () => {
    showJoinPanel(invite('xiangqi', 'red'), () => {});
    await vi.waitFor(() => expect(panelBoard().querySelector('svg')).not.toBeNull());
    const black = await renderStartPositionSvg('xiangqi', 'second');
    const red = await renderStartPositionSvg('xiangqi', 'first');
    expect(black).not.toBe(red);
    const frame = panelBoard().querySelector('.room-invite-board-frame');
    const tmp = document.createElement('div');
    tmp.innerHTML = black ?? '';
    tmp.querySelector('svg')?.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    expect(frame?.innerHTML).toBe(tmp.innerHTML);
  });
});
