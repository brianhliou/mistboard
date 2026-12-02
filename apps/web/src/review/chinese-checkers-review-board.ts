import { chineseCheckersFlipFor, renderChineseCheckersBoardSvg } from '@mistboard/board-render';
import type {
  ChineseCheckersMove,
  ChineseCheckersPlayerView,
  ChineseCheckersSide,
} from '@mistboard/game';
import {
  currentChineseCheckersBoardLook,
  currentChineseCheckersMarbleStyle,
} from '../chinese-checkers-board-look.js';
import { t } from '../i18n/catalog.js';
import type { NodeShape } from './game-tree.js';
import type { TreeBoardFactoryOptions, TreeBoardHandle } from './tree-review.js';

/** A read-only board for the finished-game review (#1232): the position at the
 *  current ply with the last move's path traced, turned for the chosen side.
 *  It takes no input, so stepping through the record is the whole interaction;
 *  arrows and markers have nothing to draw on this board yet. */
export function createChineseCheckersReviewBoard(
  opts: TreeBoardFactoryOptions<
    ChineseCheckersMove,
    ChineseCheckersPlayerView,
    ChineseCheckersSide
  >,
): TreeBoardHandle<ChineseCheckersPlayerView, ChineseCheckersSide, NodeShape, NodeShape> {
  return {
    render(view, perspective) {
      opts.board.innerHTML = view
        ? renderChineseCheckersBoardSvg({
            board: view.board,
            piecesPerSide: view.rules.piecesPerSide,
            flip: chineseCheckersFlipFor(perspective),
            lastMovePath: view.lastMove?.path ?? null,
            interactive: false,
            title: t('live.chineseCheckersBoard'),
            // The game page's ?ccboard= / ?ccmarbles= comparison looks, so a
            // look being judged reads the same on the review.
            look: currentChineseCheckersBoardLook(),
            marbles: currentChineseCheckersMarbleStyle(),
          })
        : '';
    },
    setArrows() {},
    setMarkers() {},
  };
}
