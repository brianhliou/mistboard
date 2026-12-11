import {
  createInitialJungleFlipState,
  createInitialJungleState,
  jungleFlipStateToDealtFen,
  jungleStateToEngineFen,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountJungleFlipReplayBoard, replayJungleFlipLine } from './jungle-flip-replay-board.js';
import { mountJungleReplayBoard } from './jungle-replay-board.js';
import { setJunglePieceSetPreference } from './theme.js';

// An embedded Jungle study read the piece setting once and kept it while the
// reader changed the gear on the page around it. theme.ts turns that write into
// the appearance event inside the frame; the board has to repaint on it.

const JUNGLE_START = jungleStateToEngineFen(createInitialJungleState('appearance-test'));

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => stored.set(k, v),
    removeItem: (k: string) => stored.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('study replay boards follow the Jungle piece setting', () => {
  it('repaints Jungle in place, at the same ply, until destroyed', () => {
    const host = document.createElement('div');
    const board = mountJungleReplayBoard(host, { rootFen: JUNGLE_START, moves: ['a1a2'] });
    board.jumpToPly(1);
    const animals = host.innerHTML;
    setJunglePieceSetPreference('character');
    const characters = host.innerHTML;
    expect(characters).not.toBe(animals);
    setJunglePieceSetPreference('dobutsu');
    expect(host.innerHTML).toBe(animals);
    board.destroy();
    setJunglePieceSetPreference('character');
    expect(host.innerHTML).toBe('');
  });

  it('repaints Flip Jungle', () => {
    const host = document.createElement('div');
    const fen = jungleFlipStateToDealtFen(createInitialJungleFlipState('appearance-test'));
    const line = replayJungleFlipLine(fen ?? undefined, ['b1b1']);
    expect(line?.played).toHaveLength(1);
    const board = mountJungleFlipReplayBoard(host, line!);
    board.jumpToPly(1);
    const before = host.innerHTML;
    setJunglePieceSetPreference('character');
    expect(host.innerHTML).not.toBe(before);
    board.destroy();
  });
});
