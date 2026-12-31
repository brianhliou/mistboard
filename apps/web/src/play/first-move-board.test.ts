import { GAME_SPECS, type GameSpecId } from '@mistboard/game/game-specs';
import { playPageForGameSpec } from '@mistboard/game/play-pages';
import { describe, expect, it, vi } from 'vitest';
import { correspondenceSpecIdsFor } from '../correspondence-model.js';
import {
  type FirstMove,
  firstMoveBoardOffered,
  mountFirstMoveBoard,
  viewAfterFirstMove,
} from './first-move-board.js';
import type { PlayOpening } from './opening-frame.js';
import { loadPlayOpening } from './play-assets.js';

const OFFERED = GAME_SPECS.map((spec) => spec.id).filter(firstMoveBoardOffered);

async function opening(gameSpecId: string): Promise<PlayOpening> {
  return loadPlayOpening(playPageForGameSpec(gameSpecId)!);
}

/** A legal first move, as each opening lists them, in the room's own words. */
const MOVES: Partial<Record<GameSpecId, FirstMove>> = {
  xiangqi: { type: 'move', from: 'h3', to: 'e3' },
  jieqi: { type: 'move', from: 'h3', to: 'e3' },
  'dark-xiangqi': { type: 'move', from: 'h3', to: 'e3' },
  'duck-xiangqi': { type: 'move', from: 'h3', to: 'e3', duckTo: 'e5' },
  'crazyhouse-xiangqi': { type: 'move', from: 'h3', to: 'e3' },
  go: { type: 'move', to: 'E5' },
};

describe('the first-move board', () => {
  // Every correspondence game that opens on a fixed position can take a first
  // move here; one that deals its opening is left to the server.
  it('covers every host game that opens on a board', () => {
    const wanted = correspondenceSpecIdsFor(() => true).filter(
      (id) => playPageForGameSpec(id)?.start === 'board',
    );
    expect(wanted.length).toBeGreaterThan(8);
    expect([...OFFERED].sort()).toEqual(expect.arrayContaining([...wanted].sort()));
    for (const dealt of ['gomoku', 'ffq-banqi', 'dark-chess', 'xiangqi-mahjong', 'nonsense']) {
      expect(firstMoveBoardOffered(dealt)).toBe(false);
    }
  });

  it.each(OFFERED)('draws %s for the side that moves first, and gives it back', async (id) => {
    const host = document.createElement('div');
    document.body.append(host);
    const onMove = vi.fn();
    const board = await mountFirstMoveBoard({ host, gameSpecId: id, onMove });
    expect(board).not.toBeNull();
    expect(host.querySelector('svg')).not.toBeNull();
    expect((await opening(id)).state.status).toMatchObject({
      type: 'playing',
      turn: (await opening(id)).seat,
    });
    board!.dispose();
    expect(host.childElementCount).toBe(0);
    host.remove();
  });

  it.each(Object.entries(MOVES))('redraws %s with the move on it', async (id, move) => {
    const host = document.createElement('div');
    document.body.append(host);
    const board = await mountFirstMoveBoard({
      host,
      gameSpecId: id,
      onMove: () => {},
      played: move,
    });
    const after = host.innerHTML;
    board!.reset();
    expect(host.innerHTML).not.toBe(after);
    board!.dispose();
    host.remove();
  });

  it('returns null for a game whose opening is dealt', async () => {
    const host = document.createElement('div');
    expect(await mountFirstMoveBoard({ host, gameSpecId: 'gomoku', onMove: () => {} })).toBeNull();
  });

  // The page never learns what is under a face-down piece: the only source is
  // the published opening, and the drawn move adds nothing to it. The whole
  // payload is serialized, so a field added anywhere in it is caught.
  describe('hidden pieces stay unknown', () => {
    const ROLE =
      /general|advisor|elephant|horse|chariot|cannon|soldier|lion|tiger|leopard|wolf|dog|cat|rat/;
    const facedown = (state: unknown): Record<string, unknown>[] => {
      const board = (state as { board: Record<string, unknown> | unknown[] }).board;
      return (Array.isArray(board) ? board : Object.values(board)).filter(
        (piece): piece is Record<string, unknown> => !!piece && typeof piece === 'object',
      );
    };

    it.each(['banqi', 'three-kingdoms-banqi', 'jungle-flip'])(
      '%s: a flip names nothing',
      async (id) => {
        const { state } = await opening(id);
        expect(JSON.stringify(state)).not.toMatch(ROLE);
        const first = Object.keys(state.board as Record<string, unknown>)[0]!;
        const after = viewAfterFirstMove(state, { type: 'move', from: first, to: first });
        expect(JSON.stringify(after)).not.toMatch(ROLE);
        expect(after.board).toEqual(state.board);
        expect(after.lastMove).toEqual({ from: first, to: first });
      },
    );

    it('jieqi: the moved piece is still face down', async () => {
      const { state } = await opening('jieqi');
      const after = viewAfterFirstMove(state, { type: 'move', from: 'h3', to: 'e3' });
      const board = after.board as Record<string, unknown>;
      expect(board.e3).toEqual((state.board as Record<string, unknown>).h3);
      expect(board.h3).toBeUndefined();
      // Two kings are face up; every other piece carries no role.
      const named = facedown(after).filter((piece) => ROLE.test(JSON.stringify(piece)));
      expect(named).toHaveLength(2);
      expect(facedown(after)).toHaveLength(32);
      expect(after.legalMoves).toEqual([]);
    });
  });
});
