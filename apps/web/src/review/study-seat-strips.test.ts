// A study chapter shows what each side has taken whether or not it names its
// players (#1380). A chapter saved from a game, and any chapter written before
// names were stored, has none.
import { readFileSync } from 'node:fs';
import {
  applyBanqiMove,
  applyJieqiMove,
  applyJungleFlipMove,
  applyJungleMove,
  applyStandardXiangqiMove,
  type BanqiMove,
  banqiPieceLetter,
  banqiStateToDealtFen,
  createInitialBanqiState,
  createInitialJieqiState,
  createInitialJungleFlipState,
  createInitialJungleState,
  createInitialStandardXiangqiState,
  getBanqiLegalMoves,
  getJieqiLegalMoves,
  getJungleFlipLegalMoves,
  getJungleLegalMoves,
  getStandardXiangqiLegalMoves,
  type JungleFlipMove,
  jieqiStateToDealtFen,
  jungleFlipStateToDealtFen,
  xiangqiMoveToFsfUci,
} from '@mistboard/game';
import { afterEach, describe, expect, it } from 'vitest';
import { mountStudyReview, type StudyReviewConfig } from './study-review.js';
import type { TreeReviewHandle } from './tree-review.js';
import type { SerializedTree } from './tree-serialize.js';

let handle: TreeReviewHandle | null = null;
afterEach(() => {
  handle?.destroy();
  handle = null;
  document.body.replaceChildren();
});

type Seat = 'red' | 'black';

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/** A line that takes whenever it can, so both sides have captures at its end. */
function playLine<State, Move extends { from: string; to: string }>(
  start: State,
  legal: (state: State) => readonly Move[],
  apply: (state: State, move: Move) => State,
  boardOf: (state: State) => Readonly<Partial<Record<string, unknown>>>,
  plies: number,
  opening: readonly Move[] = [],
  token: (move: Move) => string = (move) => `${move.from}${move.to}`,
): { uci: string[]; end: State } {
  const random = seeded(7);
  const uci: string[] = [];
  let state = start;
  for (let ply = 0; ply < plies; ply += 1) {
    const moves = legal(state);
    if (moves.length === 0) break;
    const board = boardOf(state);
    const takes = moves.filter((move) => move.from !== move.to && board[move.to]);
    const pool = takes.length > 0 ? takes : moves;
    const move = opening[ply] ?? pool[Math.floor(random() * pool.length)]!;
    uci.push(token(move));
    state = apply(state, move);
  }
  return { uci, end: state };
}

function chain(uci: readonly string[], rest: Partial<SerializedTree> = {}): SerializedTree {
  let children: SerializedTree['root']['children'] = [];
  for (const token of [...uci].reverse()) children = [{ uci: token, children }];
  return { version: 1, ...rest, root: { children } };
}

async function mount(
  variant: Parameters<typeof mountStudyReview>[0],
  tree: SerializedTree,
  config: Partial<StudyReviewConfig> = {},
): Promise<HTMLElement> {
  const root = document.createElement('div');
  document.body.append(root);
  handle = await mountStudyReview(variant, root, {
    title: 'Study',
    summary: '',
    ariaLabel: 'Study board',
    reviewSurface: 'study',
    initialTree: tree,
    initialPosition: 'end',
    rootFen: tree.rootFen,
    captureStrips: true,
    ...config,
  } as StudyReviewConfig);
  return root;
}

const row = (root: HTMLElement, at: 'top' | 'bottom') =>
  root.querySelector<HTMLElement>(`.review-seat--${at}`);
const name = (root: HTMLElement, at: 'top' | 'bottom') =>
  row(root, at)?.querySelector('.review-seat__name')?.textContent?.trim();
/** Pieces listed on a strip, a stack counted by its badge. */
const taken = (root: HTMLElement, at: 'top' | 'bottom') =>
  [...(row(root, at)?.querySelectorAll('.review-capture-piece') ?? [])].reduce((sum, piece) => {
    const count = piece.querySelector('.captures-count-badge')?.textContent ?? '';
    return sum + (Number(count) || 1);
  }, 0);

function key(value: string): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }));
}

function flip(root: HTMLElement): void {
  root.querySelector<HTMLButtonElement>('[data-move-nav-menu]')?.click();
  const button = [...root.querySelectorAll<HTMLButtonElement>('button')].find((el) =>
    el.textContent?.includes('Flip board'),
  );
  expect(button).toBeDefined();
  button?.click();
}

const banqiStart = createInitialBanqiState('t');
const flipStart = createInitialJungleFlipState('t');
const blackTile = (board: Readonly<Partial<Record<string, { color: string } | null>>>) =>
  Object.entries(board).find(([, piece]) => piece?.color === 'black')![0];
const banqiLine = playLine(banqiStart, getBanqiLegalMoves, applyBanqiMove, (s) => s.board, 60, [
  { from: blackTile(banqiStart.board), to: blackTile(banqiStart.board) } as BanqiMove,
]);
const jungleFlipLine = playLine(
  flipStart,
  getJungleFlipLegalMoves,
  applyJungleFlipMove,
  (s) => s.board,
  24,
  [{ from: blackTile(flipStart.board), to: blackTile(flipStart.board) } as JungleFlipMove],
);
const tkFixture = JSON.parse(
  readFileSync('../../packages/game/fixtures/three-kingdoms-banqi-78.json', 'utf8'),
);

const jieqiStart = createInitialJieqiState('t');
const xiangqiStart = createInitialStandardXiangqiState('t');
const jungleStart = createInitialJungleState('t');
const count = (board: object, color: Seat) =>
  Object.values(board).filter((piece) => piece?.color === color).length;

/** One finished-looking line per variant that lists captures: the ink the first
 * mover plays, and how many pieces each ink has lost by the last move. */
const CASES: {
  variant: Parameters<typeof mountStudyReview>[0];
  tree: SerializedTree;
  firstInk: Seat;
  lost?: Record<Seat, number>;
  blackWord?: string;
  binds?: boolean;
}[] = [
  {
    variant: 'banqi',
    tree: chain(banqiLine.uci, { rootFen: banqiStateToDealtFen(banqiStart) }),
    firstInk: 'black',
    lost: {
      red: 16 - count(banqiLine.end.board, 'red'),
      black: 16 - count(banqiLine.end.board, 'black'),
    },
    binds: true,
  },
  {
    variant: 'jungle-flip',
    tree: chain(jungleFlipLine.uci, { rootFen: jungleFlipStateToDealtFen(flipStart) }),
    firstInk: 'black',
    lost: {
      red: 8 - count(jungleFlipLine.end.board, 'red'),
      black: 8 - count(jungleFlipLine.end.board, 'black'),
    },
    blackWord: 'Blue',
    binds: true,
  },
  {
    variant: 'three-kingdoms-banqi',
    tree: chain(
      tkFixture.plies.map(
        (ply: { uci: string; revealed?: Parameters<typeof banqiPieceLetter>[0] }) =>
          ply.revealed ? `${ply.uci}:${banqiPieceLetter(ply.revealed)}` : ply.uci,
      ),
      { replay: 'three-kingdoms-banqi-public-v1' },
    ),
    firstInk: tkFixture.plies[0].revealed.color,
    binds: true,
  },
  (() => {
    const line = playLine(jieqiStart, getJieqiLegalMoves, applyJieqiMove, (s) => s.board, 60);
    return {
      variant: 'jieqi' as const,
      tree: chain(line.uci, { rootFen: jieqiStateToDealtFen(jieqiStart) }),
      firstInk: 'red' as const,
      lost: { red: 16 - count(line.end.board, 'red'), black: 16 - count(line.end.board, 'black') },
    };
  })(),
  (() => {
    const line = playLine(
      xiangqiStart,
      getStandardXiangqiLegalMoves,
      applyStandardXiangqiMove,
      (s) => s.board,
      60,
      [],
      xiangqiMoveToFsfUci,
    );
    return {
      variant: 'xiangqi' as const,
      tree: chain(line.uci),
      firstInk: 'red' as const,
      lost: { red: 16 - count(line.end.board, 'red'), black: 16 - count(line.end.board, 'black') },
    };
  })(),
  (() => {
    const line = playLine(jungleStart, getJungleLegalMoves, applyJungleMove, (s) => s.board, 90);
    return {
      variant: 'jungle' as const,
      tree: chain(line.uci),
      firstInk: 'red' as const,
      lost: { red: 8 - count(line.end.board, 'red'), black: 8 - count(line.end.board, 'black') },
      blackWord: 'Blue',
    };
  })(),
  {
    variant: 'ffq-banqi',
    tree: chain(['c1a1x:G', '@a0:c'], {
      replay: 'ffq-banqi-public-v1',
      initialRevealed: [
        { color: 'red', role: 'cannon' },
        { color: 'black', role: 'horse' },
        { color: 'red', role: 'soldier' },
        { color: 'black', role: 'advisor' },
      ],
    }),
    firstInk: 'red',
  },
];

describe('study seat strips without player names (#1380)', () => {
  it.each(CASES)('$variant: lists captures beside the side that made them', async (c) => {
    const root = await mount(c.variant, c.tree);
    const second: Seat = c.firstInk === 'red' ? 'black' : 'red';
    const word = (ink: Seat) => (ink === 'red' ? 'Red' : (c.blackWord ?? 'Black'));
    expect(name(root, 'bottom')).toBe(word(c.firstInk));
    expect(name(root, 'top')).toBe(word(second));
    const bottom = taken(root, 'bottom');
    const top = taken(root, 'top');
    expect(bottom + top).toBeGreaterThan(0);
    if (c.lost) {
      // Each strip holds what its side took, which is what the other ink lost.
      expect({ bottom, top }).toEqual({ bottom: c.lost[second], top: c.lost[c.firstInk] });
      expect(Math.min(bottom, top)).toBeGreaterThan(0);
    }
    // Every piece on a strip is the other side's ink, except in FFQ banqi, where a
    // covered capture can be the capturer's own.
    if (c.variant !== 'ffq-banqi')
      for (const [at, ink] of [
        ['bottom', second],
        ['top', c.firstInk],
      ] as const)
        for (const piece of row(root, at)!.querySelectorAll('.review-capture-piece'))
          expect(piece.getAttribute('aria-label')).toMatch(new RegExp(`^${ink} `));
    flip(root);
    expect(name(root, 'top')).toBe(word(c.firstInk));
    expect({ bottom: taken(root, 'bottom'), top: taken(root, 'top') }).toEqual({
      bottom: top,
      top: bottom,
    });
    key('Home');
    expect(taken(root, 'bottom') + taken(root, 'top')).toBe(0);
    // Nobody owns a colour before the opening flip.
    if (c.binds) expect([name(root, 'top'), name(root, 'bottom')]).toEqual(['First', 'Second']);
  });

  it('puts a named first mover who flipped Black on the Black side', async () => {
    const c = CASES[0]!;
    const root = await mount(c.variant, c.tree, {
      seatLabels: true,
      players: { red: 'Opener', black: 'Replier' },
    });
    expect(row(root, 'bottom')?.textContent).toContain('Opener');
    expect(taken(root, 'bottom')).toBe(c.lost!.red);
    expect(taken(root, 'top')).toBe(c.lost!.black);
  });

  it('leaves a set-up xiangqi or jungle position without names as it was', async () => {
    const endgame = await mount(
      'xiangqi',
      chain([], { rootFen: '3k5/9/9/9/9/9/9/9/4R4/4K4 w - - 0 1' }),
    );
    expect(row(endgame, 'bottom')).toBeNull();
    handle?.destroy();
    const jungle = await mount('jungle', chain([], { rootFen: 'l5t/7/7/7/7/7/7/7/T5L w - 0 1' }));
    expect(row(jungle, 'bottom')).toBeNull();
  });

  it('draws no strips when the page does not ask for them', async () => {
    for (const c of CASES) {
      const root = await mount(c.variant, c.tree, { captureStrips: false });
      expect(row(root, 'bottom')).toBeNull();
      handle?.destroy();
      handle = null;
    }
  });
});
