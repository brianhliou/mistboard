// The "still face-down" panel under a study's board (#1380). A chapter carries
// its whole deal, so the panel is held to the masked position: it counts down
// with the moves, and two deals that look alike on the board read alike here.
import { readFileSync } from 'node:fs';
import {
  applyBanqiMove,
  type BanqiMove,
  type BanqiPiece,
  banqiStateToDealtFen,
  createInitialBanqiState,
  createInitialJieqiState,
  createInitialJungleFlipState,
  getBanqiLegalMoves,
  jieqiStateToDealtFen,
  jungleFlipStateToDealtFen,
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

const panel = (root: HTMLElement) => root.querySelector<HTMLElement>('.review-hidden-pool');

/** Pieces the panel lists, per side, a stack counted by its badge. */
function listed(root: HTMLElement): Record<string, number> {
  const rows = panel(root)?.querySelectorAll<HTMLElement>('.hidden-pool__row') ?? [];
  return Object.fromEntries(
    [...rows].map((row) => [
      row.querySelector('.hidden-pool__label')!.textContent,
      [...row.querySelectorAll('.review-capture-piece')].reduce(
        (sum, piece) =>
          sum + (Number(piece.querySelector('.captures-count-badge')?.textContent) || 1),
        0,
      ),
    ]),
  );
}

function key(value: string): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }));
}

const start = createInitialBanqiState('t');
const squares = Object.keys(start.board) as (keyof typeof start.board)[];
/** A position past its opening flip, which a face-up tile needs. */
const OPENED = { firstColor: 'red', ply: 2, moveNumber: 2 } as const;
const flipOf = (square: string): BanqiMove => ({ from: square, to: square }) as BanqiMove;

/** Tiles of each colour still face-down, read from the truth to check against. */
const down = (board: Readonly<Partial<Record<string, BanqiPiece | null>>>) => ({
  Red: Object.values(board).filter((p) => p?.faceDown && p.color === 'red').length,
  Black: Object.values(board).filter((p) => p?.faceDown && p.color === 'black').length,
});

describe('study "still face-down" panel (#1380)', () => {
  it('banqi: counts what is left at the move on the board', async () => {
    // Flips with captures between them, so both ways a piece leaves the pool run.
    const uci: string[] = [];
    let state = start;
    const counts = [down(state.board)];
    for (let ply = 0; ply < 30; ply += 1) {
      const moves = getBanqiLegalMoves(state);
      const move =
        moves.find((m) => m.from !== m.to && state.board[m.to]) ??
        moves.find((m) => m.from === m.to) ??
        moves[0]!;
      uci.push(`${move.from}${move.to}`);
      state = applyBanqiMove(state, move);
      counts.push(down(state.board));
    }
    expect(state.captures.length).toBeGreaterThan(0);
    const root = await mount('banqi', chain(uci, { rootFen: banqiStateToDealtFen(start) }));
    for (let ply = uci.length; ply >= 0; ply -= 1) {
      expect(listed(root), `ply ${ply}`).toEqual(counts[ply]);
      key('ArrowLeft');
    }
    expect(counts[0]).toEqual({ Red: 16, Black: 16 });
    expect(panel(root)?.querySelector('.hidden-pool__caption')?.textContent).toBe(
      'Still face-down',
    );
  });

  it('never depends on which tile hides which piece', async () => {
    // The same two tiles turn up in both games; every other tile swaps identities.
    const opened = squares.slice(0, 2);
    const rest = squares.slice(2);
    const other = {
      ...start,
      board: {
        ...start.board,
        ...Object.fromEntries(rest.map((sq, i) => [sq, start.board[rest.at(-1 - i)!]])),
      },
    };
    expect(banqiStateToDealtFen(other)).not.toBe(banqiStateToDealtFen(start));
    const uci = opened.map((sq) => `${flipOf(sq).from}${flipOf(sq).to}`);
    const html: string[] = [];
    for (const deal of [start, other]) {
      const root = await mount('banqi', chain(uci, { rootFen: banqiStateToDealtFen(deal) }));
      html.push(panel(root)!.innerHTML);
      handle?.destroy();
      handle = null;
    }
    expect(html[0]).not.toBe('');
    expect(html[1]).toBe(html[0]);
    // Nor does it name a point on the board.
    for (const sq of squares) expect(html[0]).not.toContain(`"${sq}"`);
  });

  it('flip jungle: lists the animals left, the second side as Blue', async () => {
    const deal = createInitialJungleFlipState('t');
    const square = Object.keys(deal.board)[0]!;
    const color = Object.values(deal.board)[0]!.color;
    const root = await mount(
      'jungle-flip',
      chain([`${square}${square}`], { rootFen: jungleFlipStateToDealtFen(deal) }),
    );
    expect(listed(root)).toEqual({ Red: color === 'red' ? 7 : 8, Blue: color === 'red' ? 8 : 7 });
  });

  it('three kingdoms and fanfanqi: lists what a public replay leaves', async () => {
    const tk = JSON.parse(
      readFileSync('../../packages/game/fixtures/three-kingdoms-banqi-78.json', 'utf8'),
    );
    const { banqiPieceLetter } = await import('@mistboard/game');
    const tokens = tk.plies.map((ply: { uci: string; revealed?: BanqiPiece }) =>
      ply.revealed ? `${ply.uci}:${banqiPieceLetter(ply.revealed)}` : ply.uci,
    );
    const flips = tk.plies.filter((ply: { revealed?: BanqiPiece }) => ply.revealed).length;
    const tkRoot = await mount(
      'three-kingdoms-banqi',
      chain(tokens, { replay: 'three-kingdoms-banqi-public-v1' }),
    );
    const left = listed(tkRoot);
    expect(left.Red! + left.Black!).toBe(32 - flips);
    key('Home');
    expect(listed(tkRoot)).toEqual({ Red: 16, Black: 16 });
    handle?.destroy();
    // Four tiles open at the start, then a covered capture and a flip.
    const ffq = await mount(
      'ffq-banqi',
      chain(['c1a1x:G', '@a0:c'], {
        replay: 'ffq-banqi-public-v1',
        initialRevealed: [
          { color: 'red', role: 'cannon' },
          { color: 'black', role: 'horse' },
          { color: 'red', role: 'soldier' },
          { color: 'black', role: 'advisor' },
        ],
      }),
    );
    const end = listed(ffq);
    expect(end.Red! + end.Black!).toBe(26);
    key('Home');
    expect(listed(ffq)).toEqual({ Red: 14, Black: 14 });
  });

  it('keeps both lines when a side runs out', async () => {
    const faceUp = { ...start, ...OPENED, board: { ...start.board } };
    for (const sq of squares.slice(1)) {
      faceUp.board[sq] = { ...faceUp.board[sq]!, faceDown: false };
    }
    const root = await mount(
      'banqi',
      chain([`${squares[0]}${squares[0]}`], { rootFen: banqiStateToDealtFen(faceUp) }),
    );
    expect(listed(root)).toEqual({ Red: 0, Black: 0 });
    expect(panel(root)?.textContent).toContain('all revealed');
  });

  it('stays empty when the chapter has no pool to count', async () => {
    const open = { ...start, ...OPENED, board: { ...start.board } };
    for (const sq of squares) open.board[sq] = { ...open.board[sq]!, faceDown: false };
    const root = await mount('banqi', chain([], { rootFen: banqiStateToDealtFen(open) }));
    expect(panel(root)?.childElementCount).toBe(0);
  });

  it('sits between the board and the tabs, and only where the page asks', async () => {
    const tree = chain([], { rootFen: banqiStateToDealtFen(start) });
    const root = await mount('banqi', tree);
    const note = panel(root)!;
    expect(note.previousElementSibling?.classList.contains('review-stage')).toBe(true);
    expect(note.dataset.col1Area).toBe('note');
    handle?.destroy();
    // The finished-game review and a drill mount without the flag.
    expect(panel(await mount('banqi', tree, { captureStrips: false }))).toBeNull();
    handle?.destroy();
    // In jieqi the count belongs to one player: each sees their own losses.
    const jieqi = chain([], { rootFen: jieqiStateToDealtFen(createInitialJieqiState('t')) });
    expect(panel(await mount('jieqi', jieqi))).toBeNull();
  });
});
