// The final position of a finished game, as the profile games list sends it
// (apps/server/src/profile-game-boards.ts writes, apps/web/src/
// profile-game-board-draw.ts reads). Shared so the two ends cannot drift.
//
// A board is its variant and one placement string in the FEN manner: top rank
// first, '/' between ranks, digits for a run of empty points. Letters name the
// piece, upper case for the side the board is drawn from (Red, White in chess
// and the stone games) and lower case for the other. Four marks name no piece:
//
//   X x  a jieqi piece nobody turned over: its side is public, its role is not
//   ?    a banqi or Flip Jungle tile still face down: neither is public
//   *    the Duck Xiangqi duck
//
// The writer takes cells that have already lost their hidden identities, and
// the format has no way to spell one: a face-down cell carries no role.

import type { XmjMeld, XmjSeat, XmjTile } from '@mistboard/game';
import { hasOwnKey } from '@mistboard/game/js-compat';

type Alphabet = {
  /** [upper case, lower case]. */
  readonly colors: readonly [string, string];
  readonly roles: Readonly<Record<string, string>>;
};

const XIANGQI: Alphabet = {
  colors: ['red', 'black'],
  roles: {
    K: 'general',
    A: 'advisor',
    E: 'elephant',
    H: 'horse',
    R: 'chariot',
    C: 'cannon',
    P: 'soldier',
  },
};
const JUNGLE: Alphabet = {
  colors: ['red', 'black'],
  roles: {
    R: 'rat',
    C: 'cat',
    D: 'dog',
    W: 'wolf',
    P: 'leopard',
    T: 'tiger',
    L: 'lion',
    E: 'elephant',
  },
};
const CHESS: Alphabet = {
  colors: ['white', 'black'],
  roles: { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' },
};

type Shape = { readonly files: number; readonly ranks: number; readonly alphabet: Alphabet };

const XIANGQI_SHAPE: Shape = { files: 9, ranks: 10, alphabet: XIANGQI };
const BANQI_SHAPE: Shape = { files: 8, ranks: 4, alphabet: XIANGQI };

/** Every variant with a placement, and the board it stands on. Chinese checkers
 *  is one rank of its 121 hole ids. */
export const FINAL_BOARD_SHAPES = {
  xiangqi: XIANGQI_SHAPE,
  'atomic-xiangqi': XIANGQI_SHAPE,
  'crazyhouse-xiangqi': XIANGQI_SHAPE,
  'dark-xiangqi': XIANGQI_SHAPE,
  'duck-xiangqi': XIANGQI_SHAPE,
  jieqi: XIANGQI_SHAPE,
  banqi: BANQI_SHAPE,
  // Turned onto banqi's wide board, as every page draws it.
  'ffq-banqi': BANQI_SHAPE,
  'three-kingdoms-banqi': { files: 9, ranks: 5, alphabet: XIANGQI },
  jungle: { files: 7, ranks: 9, alphabet: JUNGLE },
  'jungle-flip': { files: 4, ranks: 4, alphabet: JUNGLE },
  'dark-chess': { files: 8, ranks: 8, alphabet: CHESS },
  gomoku: {
    files: 15,
    ranks: 15,
    alphabet: { colors: ['white', 'black'], roles: { S: 'stone' } },
  },
  go: {
    files: 9,
    ranks: 9,
    alphabet: { colors: ['white', 'black'], roles: { S: 'stone' } },
  },
  'chinese-checkers': {
    files: 121,
    ranks: 1,
    alphabet: { colors: ['red', 'blue'], roles: { S: 'marble' } },
  },
} as const satisfies Record<string, Shape>;

export type FinalBoardPlacementVariant = keyof typeof FINAL_BOARD_SHAPES;

export function isFinalBoardPlacementVariant(value: string): value is FinalBoardPlacementVariant {
  return hasOwnKey(FINAL_BOARD_SHAPES, value);
}

export type FinalBoardPlacement = {
  variant: FinalBoardPlacementVariant;
  rows: string;
  /** Chinese checkers only: how many holes each home holds. */
  piecesPerSide?: 10 | 15;
};

/** A finished Xiangqi Mahjong match: both last hands and the match score, never
 *  the wall. */
export type FinalBoardHands = {
  variant: 'xiangqi-mahjong';
  hands: Record<XmjSeat, XmjTile[]>;
  melds: Record<XmjSeat, Array<Pick<XmjMeld, 'tiles' | 'claimed'>>>;
  scores: Record<XmjSeat, number>;
  winner: XmjSeat | null;
};

export type FinalBoard = FinalBoardPlacement | FinalBoardHands;

/** File from 0 on the left, rank from 1 at the bottom. */
export type FinalBoardCell = { file: number; rank: number } & (
  | { kind: 'piece'; color: string; role: string }
  | { kind: 'face-down'; color: string }
  | { kind: 'hidden' }
  | { kind: 'duck' }
);

function cellLetter(cell: FinalBoardCell, alphabet: Alphabet): string {
  if (cell.kind === 'hidden') return '?';
  if (cell.kind === 'duck') return '*';
  const side = alphabet.colors.indexOf(cell.color);
  const letter =
    cell.kind === 'face-down'
      ? 'X'
      : Object.keys(alphabet.roles).find((key) => alphabet.roles[key] === cell.role);
  if (side < 0 || !letter) throw new Error(`final board: cannot spell a ${cell.kind}`);
  return side === 0 ? letter : letter.toLowerCase();
}

/** The placement string. Throws on a cell off the board or a piece the variant
 *  does not have. */
export function encodeFinalBoardRows(
  variant: FinalBoardPlacementVariant,
  cells: readonly FinalBoardCell[],
): string {
  const { files, ranks, alphabet }: Shape = FINAL_BOARD_SHAPES[variant];
  const grid = Array.from({ length: ranks }, () => new Array<string | null>(files).fill(null));
  for (const cell of cells) {
    const row = grid[ranks - cell.rank];
    if (!row || cell.file < 0 || cell.file >= files) throw new Error('final board: off the board');
    row[cell.file] = cellLetter(cell, alphabet);
  }
  return grid
    .map((row) => {
      let out = '';
      let empty = 0;
      for (const letter of row) {
        if (letter === null) {
          empty += 1;
          continue;
        }
        out += `${empty || ''}${letter}`;
        empty = 0;
      }
      return `${out}${empty || ''}`;
    })
    .join('/');
}

/** The cells of a placement string, or null when it does not fill the variant's
 *  board exactly. */
export function decodeFinalBoardRows(
  variant: FinalBoardPlacementVariant,
  rows: string,
): FinalBoardCell[] | null {
  const { files, ranks, alphabet }: Shape = FINAL_BOARD_SHAPES[variant];
  const lines = rows.split('/');
  if (lines.length !== ranks) return null;
  const cells: FinalBoardCell[] = [];
  for (const [index, line] of lines.entries()) {
    const rank = ranks - index;
    let file = 0;
    for (const token of line.match(/\d+|\D/g) ?? []) {
      if (/\d/.test(token)) {
        file += Number(token);
        continue;
      }
      const at = { file, rank };
      file += 1;
      if (token === '?') cells.push({ ...at, kind: 'hidden' });
      else if (token === '*') cells.push({ ...at, kind: 'duck' });
      else {
        const letter = token.toUpperCase();
        const color = alphabet.colors[token === letter ? 0 : 1];
        if (letter === 'X') cells.push({ ...at, kind: 'face-down', color });
        else {
          const role = alphabet.roles[letter];
          if (!role) return null;
          cells.push({ ...at, kind: 'piece', color, role });
        }
      }
    }
    if (file !== files) return null;
  }
  return cells;
}
