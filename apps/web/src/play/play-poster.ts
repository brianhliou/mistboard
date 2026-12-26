import { fogPatternDefs, type PieceOnBoard, renderBoardSvg } from '@mistboard/board-render';
import type { Square, XmjTile } from '@mistboard/game';
import type { PlayPage } from '@mistboard/game/play-pages';
import { readStoredXiangqiPieceSet } from '../xiangqi-appearance-storage.js';
import {
  XMJ_TILE_DEPTH,
  XMJ_TILE_GAP,
  XMJ_TILE_H,
  XMJ_TILE_W,
  xmjTileBackSvg,
  xmjTileSvg,
} from '../xiangqi-mahjong-tile-svg.js';

// The picture where the board would be, on a page whose game starts from a
// button (PlayPage.start === 'button'): the first thing its player will see.

export function playPosterSvg(page: PlayPage): string {
  switch (page.gameSpecId) {
    case 'dark-chess':
      return fogChessPoster();
    case 'xiangqi-mahjong':
      return mahjongPoster();
    default:
      throw new Error(`No poster for the play page ${page.slug}`);
  }
}

const SIZE = 480;

function frame(body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" aria-hidden="true">${body}</svg>`;
}

/** White's first view: its own half, and fog over the ranks no piece reaches. */
function fogChessPoster(): string {
  const back = ['rook', 'knight', 'bishop', 'queen', 'king', 'bishop', 'knight', 'rook'] as const;
  const pieces: PieceOnBoard[] = back.flatMap((role, file) => [
    { file, rank: 0, color: 'white' as const, role },
    { file, rank: 1, color: 'white' as const, role: 'pawn' as const },
  ]);
  const fog = [...'abcdefgh'].flatMap((file) => [5, 6, 7, 8].map((rank) => `${file}${rank}`));
  return frame(
    fogPatternDefs(SIZE) +
      renderBoardSvg(pieces, fog as Square[], 0, 0, SIZE, 'white', {
        fogStyle: 'striped',
        clipId: 'play-poster-board',
      }),
  );
}

/** The table: four backs across from you, and a finished hand in front of you. */
function mahjongPoster(): string {
  const set = readStoredXiangqiPieceSet();
  const hand: XmjTile[] = ['rK', 'rA', 'rE', 'bP', 'bP'];
  const step = XMJ_TILE_W + XMJ_TILE_GAP;
  const row = (tiles: number, scale: number, y: number, draw: (i: number) => string): string => {
    const width = (tiles * step - XMJ_TILE_GAP) * scale;
    const cells = Array.from({ length: tiles }, (_, i) => draw(i)).join('');
    return `<g transform="translate(${(SIZE - width) / 2} ${y}) scale(${scale})">${cells}</g>`;
  };
  const tall = XMJ_TILE_H + XMJ_TILE_DEPTH;
  return frame(
    [
      `<rect width="${SIZE}" height="${SIZE}" rx="10" fill="#1f5c45"/>`,
      row(4, 1.1, 48, (i) => xmjTileBackSvg(i * step, 0)),
      row(5, 1.62, SIZE - 60 - tall * 1.62, (i) =>
        xmjTileSvg(hand[i]!, i * step, 0, set, { name: false }),
      ),
    ].join(''),
  );
}
