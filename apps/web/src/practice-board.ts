// A practice position drawn small beside text that names it: the cards on
// /practice and the row that leads there from the puzzle themes.
import {
  getStandardXiangqiPlayerView,
  parseStandardXiangqiFen,
  type XiangqiColor,
} from '@mistboard/game';
import { renderXiangqiBoardSvg } from './xiangqi-board.js';
import './live-xiangqi.css';

export function practiceBoard(
  fen: string,
  orientation: XiangqiColor,
  className: string,
): HTMLElement {
  const box = document.createElement('div');
  box.className = className;
  // Decoration: the text names the position, and the SVG has no useful reading.
  box.setAttribute('aria-hidden', 'true');
  const parsed = parseStandardXiangqiFen(fen);
  if (!parsed.ok) return box;
  const view = getStandardXiangqiPlayerView(parsed.state, orientation);
  box.innerHTML = renderXiangqiBoardSvg({ ...view, legalMoves: [] }, orientation, {
    coordinates: false,
  });
  return box;
}
