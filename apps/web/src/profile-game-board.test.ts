import {
  encodeFinalBoardRows,
  FINAL_BOARD_SHAPES,
  type FinalBoard,
  type FinalBoardCell,
  type FinalBoardPlacementVariant,
} from '@mistboard/board-render';
import { GAME_SPECS } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeaturedGame } from './game-display.js';
import { buildProfileGameBoard } from './profile-game-board.js';
import { buildProfileGameRow } from './profile-ui.js';
import { setXiangqiPieceSetPreference } from './theme.js';
import { readStoredXiangqiPieceSet } from './xiangqi-appearance-storage.js';

const at = (file: number, rank: number) => ({ file, rank });
const piece = (file: number, rank: number, color: string, role: string): FinalBoardCell => ({
  ...at(file, rank),
  kind: 'piece',
  color,
  role,
});

const GENERALS = [piece(4, 1, 'red', 'general'), piece(3, 10, 'black', 'general')];

/** A small ending per variant. */
const ENDINGS: Record<FinalBoardPlacementVariant, FinalBoardCell[]> = {
  xiangqi: GENERALS,
  'atomic-xiangqi': GENERALS,
  'crazyhouse-xiangqi': GENERALS,
  'dark-xiangqi': GENERALS,
  'duck-xiangqi': [...GENERALS, { ...at(0, 5), kind: 'duck' }],
  jieqi: [...GENERALS, { ...at(0, 4), kind: 'face-down', color: 'red' }],
  banqi: [piece(0, 1, 'red', 'general'), { ...at(7, 4), kind: 'hidden' }],
  'ffq-banqi': [piece(0, 1, 'black', 'cannon'), { ...at(7, 4), kind: 'hidden' }],
  'three-kingdoms-banqi': [piece(0, 1, 'red', 'general'), { ...at(8, 5), kind: 'hidden' }],
  jungle: [piece(0, 1, 'red', 'tiger'), piece(6, 9, 'black', 'lion')],
  'jungle-flip': [piece(0, 1, 'red', 'rat'), { ...at(3, 4), kind: 'hidden' }],
  'dark-chess': [piece(4, 1, 'white', 'king'), piece(4, 8, 'black', 'king')],
  gomoku: [piece(0, 1, 'black', 'stone'), piece(14, 15, 'white', 'stone')],
  go: [piece(0, 1, 'black', 'stone'), piece(8, 9, 'white', 'stone')],
  'chinese-checkers': [piece(0, 1, 'red', 'marble'), piece(120, 1, 'blue', 'marble')],
};

function ending(variant: FinalBoardPlacementVariant, cells = ENDINGS[variant]): FinalBoard {
  return { variant, rows: encodeFinalBoardRows(variant, cells) };
}

const HANDS: FinalBoard = {
  variant: 'xiangqi-mahjong',
  hands: { east: ['rK', 'rA'], west: ['bK'] },
  melds: { east: [], west: [] },
  scores: { east: 12, west: 3 },
  winner: 'east',
};

const PLACEMENTS = Object.keys(FINAL_BOARD_SHAPES) as FinalBoardPlacementVariant[];

async function drawnBoard(board: FinalBoard) {
  const cell = buildProfileGameBoard(board);
  const reserved = Number(cell.style.aspectRatio.split('/')[0]);
  await vi.waitFor(() => expect(cell.firstElementChild).not.toBeNull(), { timeout: 20_000 });
  return { cell, reserved, svg: cell.querySelector('svg')! };
}

function game(overrides: Partial<FeaturedGame> = {}): FeaturedGame {
  return {
    roomId: 'xq_1',
    variant: 'xiangqi',
    mode: 'pvp',
    rated: false,
    result: 'red-wins',
    termination: 'resignation',
    plyCount: 40,
    whiteName: 'Alice',
    blackName: 'Bob',
    corpusId: null,
    endedAt: '2026-10-20T12:00:00.000Z',
    playerColor: 'red',
    ...overrides,
  };
}

beforeEach(() => {
  const stored = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    },
  });
});

afterEach(() => document.body.replaceChildren());

describe('profile game board', () => {
  it('has a drawing for every launched game', () => {
    const boards = new Set<string>([...PLACEMENTS, 'xiangqi-mahjong']);
    const missing = GAME_SPECS.filter(
      (spec) => spec.runtimeStatus === 'live' && spec.id !== 'chess' && !boards.has(spec.id),
    ).map((spec) => spec.id);
    expect(missing).toEqual([]);
  });

  it.each(PLACEMENTS)(
    'draws %s with its pieces, in the shape it reserved',
    async (variant) => {
      const { reserved, svg } = await drawnBoard(ending(variant));
      const [, , width, height] = svg.getAttribute('viewBox')!.split(/\s+/).map(Number);
      expect(reserved).toBeCloseTo(width! / height!, 2);
      // Each piece adds to the drawing: an empty board is a shorter one.
      const bare = await drawnBoard(ending(variant, []));
      expect(svg.outerHTML.length).toBeGreaterThan(bare.svg.outerHTML.length);
    },
    30_000,
  );

  it('draws both Xiangqi Mahjong hands and the score', async () => {
    const { svg } = await drawnBoard(HANDS);
    expect(svg.querySelectorAll('.xmj-card-hand')).toHaveLength(2);
    expect([...svg.querySelectorAll('.xmj-card-score')].map((el) => el.textContent)).toEqual([
      '3',
      '12',
    ]);
  }, 30_000);

  // Every game played with xiangqi pieces, so one whose renderer ignores the
  // reader's piece set fails here.
  const XIANGQI_PIECED: FinalBoard[] = [
    ...PLACEMENTS.filter((variant) => /xiangqi|jieqi|banqi/.test(variant)).map((v) => ending(v)),
    HANDS,
  ];
  it.each(XIANGQI_PIECED.map((board) => [board.variant, board] as const))(
    'follows a change of piece set on a %s board already on the page',
    async (_variant, board) => {
      const { cell } = await drawnBoard(board);
      document.body.append(cell);
      const before = cell.innerHTML;
      setXiangqiPieceSetPreference(
        readStoredXiangqiPieceSet() === 'international' ? 'traditional' : 'international',
      );
      await vi.waitFor(() => expect(cell.innerHTML).not.toBe(before));
    },
    30_000,
  );

  it('gives two boards of one variant their own element ids', async () => {
    const [first, second] = await Promise.all([
      drawnBoard(ending('jungle')),
      drawnBoard(ending('jungle')),
    ]);
    const ids = (svg: SVGSVGElement) => [...svg.querySelectorAll('[id]')].map((el) => el.id);
    const taken = new Set(ids(first.svg));
    expect(ids(second.svg).filter((id) => taken.has(id))).toEqual([]);
  }, 30_000);

  it('leaves the cell empty for a board it cannot draw', async () => {
    const unknown = buildProfileGameBoard({ variant: 'next-year', rows: '8' } as never);
    expect(unknown.classList.contains('profile-game-board-empty')).toBe(true);
    const broken = buildProfileGameBoard({ variant: 'xiangqi', rows: '9/9' });
    await vi.waitFor(
      () => expect(broken.classList.contains('profile-game-board-empty')).toBe(true),
      { timeout: 20_000 },
    );
    expect(broken.childElementCount).toBe(0);
    expect(broken.style.aspectRatio).toBe('');
  }, 30_000);
});

describe('profile game row with boards', () => {
  it('puts the final position between the result and the body', () => {
    const row = buildProfileGameRow(game({ finalBoard: ending('xiangqi') }), { boards: true });
    const grid = row.querySelector('.profile-game-row');
    expect(grid?.classList.contains('profile-game-row-board')).toBe(true);
    const cells = [...(grid?.children ?? [])].map((el) => el.className.split(' ')[0]);
    expect(cells).toEqual([
      'profile-game-row-open',
      'profile-game-outcome',
      'profile-game-board',
      'profile-game-body',
      'profile-game-date',
    ]);
  });

  it('keeps an empty cell for a game with no board, so the columns line up', () => {
    const row = buildProfileGameRow(game({ finalBoard: null }), { boards: true });
    const cell = row.querySelector('.profile-game-board');
    expect(cell?.classList.contains('profile-game-board-empty')).toBe(true);
    expect(cell?.childElementCount).toBe(0);
  });

  it('leaves the plain list as it was', () => {
    const row = buildProfileGameRow(game({ finalBoard: ending('xiangqi') }));
    expect(row.querySelector('.profile-game-board')).toBeNull();
    expect(row.querySelector('.profile-game-row-board')).toBeNull();
  });
});
