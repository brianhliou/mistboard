// A Crazyhouse Xiangqi study chapter (or a bare /embed/line) on the shared
// embed card: the chapter's mainline replayed through the kernel from its root
// (the standard start when the chapter carries no rootFen), the board drawn by
// the live renderer (xiangqiBoardSvg through crazyhouse-xiangqi-view.ts) and
// each hand as the game room's pocket above and below it. The card owns the
// seat rows, the score sheet and the stepper; this owns the board, the hands
// and the ply cursor, like mountFortressXiangqiReplayBoard. The hands' band
// height is EMBED_HAND_BAND_RATIO in embed/embed-card.ts.
//
// Tokens are the FSF UCI the study tree stores (crazyhouse-xiangqi-tree-adapter):
// a board move is `h3e3`, a drop is `P@e5` (B = elephant).
import { type MoveNumbering, moveNumberingFromPly, moveNumberRootPly } from './review/game-tree.js';
import './live-xiangqi.css';
import './drop-reserve.css';
import {
  applyCrazyhouseXiangqiMove,
  type CrazyhouseXiangqiColor,
  type CrazyhouseXiangqiGameState,
  type CrazyhouseXiangqiMove,
  type CrazyhouseXiangqiSquare,
  crazyhouseXiangqiMoveFromUci,
  createInitialCrazyhouseXiangqiState,
  getCrazyhouseXiangqiPlayerView,
  isCrazyhouseXiangqiDropMove,
  isCrazyhouseXiangqiLegalMove,
  oppositeCrazyhouseXiangqiColor,
  parseCrazyhouseXiangqiFen,
} from '@mistboard/game';
import {
  crazyhouseXiangqiBoardMarks,
  crazyhouseXiangqiBoardView,
  crazyhouseXiangqiCheckMark,
  crazyhouseXiangqiMoveLabel,
  fillCrazyhouseXiangqiReserve,
} from './crazyhouse-xiangqi-view.js';
import { moveGlyphTone } from './review/move-glyph.js';
import {
  type ChapterShape,
  type ChapterSideline,
  GLYPH_SUFFIX_CLASS,
} from './study-chapter-annotations.js';
import './variant-tenant/board-annotations.css';
import { xiangqiAppearanceChangedEvent } from './theme.js';
import {
  animateXiangqiBoardMove,
  type XiangqiBoardArrow,
  type XiangqiBoardMarker,
  xiangqiBoardSvg,
} from './xiangqi-board.js';

export type CrazyhouseXiangqiReplayLine = {
  states: CrazyhouseXiangqiGameState[];
  played: CrazyhouseXiangqiMove[];
};

/**
 * Replay a chapter's mainline as far as the kernel accepts it. A token it
 * refuses (unparseable, illegal, or after the game ended) ends the line there
 * rather than drawing a position that never happened. Null when the root FEN
 * itself does not parse.
 */
export function replayCrazyhouseXiangqiLine(
  rootFen: string | undefined,
  tokens: readonly string[],
): CrazyhouseXiangqiReplayLine | null {
  let root: CrazyhouseXiangqiGameState;
  if (rootFen) {
    const parsed = parseCrazyhouseXiangqiFen(rootFen, 'study-embed');
    if (!parsed.ok) return null;
    root = parsed.state;
  } else {
    root = createInitialCrazyhouseXiangqiState('study-embed');
  }
  return replayFrom(root, tokens);
}

/** The same replay from a position already on the line (a sideline's start). */
function replayFrom(
  root: CrazyhouseXiangqiGameState,
  tokens: readonly string[],
): CrazyhouseXiangqiReplayLine {
  const states: CrazyhouseXiangqiGameState[] = [root];
  const played: CrazyhouseXiangqiMove[] = [];
  for (const token of tokens) {
    const move = crazyhouseXiangqiMoveFromUci(token);
    if (!move) break;
    const before = states[states.length - 1]!;
    // applyCrazyhouseXiangqiMove throws on an illegal move, so ask first.
    if (before.status.type !== 'playing' || !isCrazyhouseXiangqiLegalMove(before, move)) break;
    states.push(applyCrazyhouseXiangqiMove(before, move));
    played.push(move);
  }
  return { states, played };
}

/** Each move as the sheet writes it, with + / # off the position it left. */
const lineLabels = ({ states, played }: CrazyhouseXiangqiReplayLine): string[] =>
  played.map(
    (move, i) => `${crazyhouseXiangqiMoveLabel(move)}${crazyhouseXiangqiCheckMark(states[i + 1]!)}`,
  );

/** A study shape as the review board draws it: the same classes, so the brush
 *  colours match. */
function shapeOverlay(shapes: readonly ChapterShape[]): {
  arrows: XiangqiBoardArrow[];
  markers: XiangqiBoardMarker[];
} {
  const arrows: XiangqiBoardArrow[] = [];
  const markers: XiangqiBoardMarker[] = [];
  for (const s of shapes) {
    const className = `xq-shape--${s.brush}`;
    if (s.dest && s.dest !== s.orig) {
      arrows.push({
        from: s.orig as CrazyhouseXiangqiSquare,
        to: s.dest as CrazyhouseXiangqiSquare,
        className: `xq-arrow--draw ${className}`,
      });
    } else {
      markers.push({ square: s.orig as CrazyhouseXiangqiSquare, kind: 'circle', className });
    }
  }
  return { arrows, markers };
}

export function mountCrazyhouseXiangqiReplayBoard(
  host: HTMLElement,
  line: CrazyhouseXiangqiReplayLine,
  options: {
    perspective?: CrazyhouseXiangqiColor;
    /** A study chapter's judgment glyph per 1-based mainline ply, on the board and sheet. */
    glyphs?: Record<number, string>;
    /** A study chapter's comment on a mainline move, by ply, under the move. */
    notes?: Record<number, string>;
    /** A sideline hung off the position mainline move `ply` was played in. */
    lines?: Record<number, ChapterSideline>;
    /** A verdict on a mainline move's own position, by ply (the sheet's eval slot). */
    assessments?: Record<number, string>;
    /** Shapes drawn on the position after `ply` mainline moves (0 = the root). */
    shapes?: Record<number, ChapterShape[]>;
  } = {},
  hooks: { onPlyChange?: (ply: number, maxPly: number) => void } = {},
): {
  destroy: () => void;
  jumpToPly: (ply: number) => void;
  jumpToLine: (atPly: number, cursor: number) => void;
  plyCount: () => number;
  moveEntries: () => Array<{
    ply: number;
    label: string;
    suffix?: string;
    suffixClass?: string;
    note?: string;
    assessment?: string;
    line?: { moves: string[]; verdict?: string; note?: string };
  }>;
  bottomSeat: () => 'first' | 'second';
  /** The start position's side to move and move number, for the sheet (#1307). */
  moveNumbering: () => MoveNumbering;
} {
  const { states, played } = line;
  const total = played.length;
  const labels = lineLabels(line);
  const perspective = options.perspective ?? 'red';
  // Sidelines replayed from the position their move was played in.
  const lines = new Map<number, CrazyhouseXiangqiReplayLine>();
  for (const [key, sideline] of Object.entries(options.lines ?? {})) {
    const ply = Number(key);
    const from = states[ply - 1];
    if (!from || ply > total) continue;
    const replayed = replayFrom(from, sideline.moves);
    if (replayed.played.length) lines.set(ply, replayed);
  }
  let inLine: { atPly: number; cursor: number } | null = null;
  const topColor = oppositeCrazyhouseXiangqiColor(perspective);

  const frame = document.createElement('div');
  frame.className = 'chx-embed-board';
  const hand = (owner: CrazyhouseXiangqiColor): HTMLElement => {
    const band = document.createElement('div');
    band.className = 'chx-embed-hand-band';
    const pocket = document.createElement('div');
    pocket.className = 'chx-embed-hand';
    pocket.dataset.owner = owner;
    band.append(pocket);
    frame.append(band);
    return pocket;
  };
  const topHand = hand(topColor);
  const board = document.createElement('div');
  board.className = 'chx-embed-board-svg';
  frame.append(board);
  const bottomHand = hand(perspective);
  host.replaceChildren(frame);

  let index = 0;
  const paint = (): void => {
    const state = inLine ? lines.get(inLine.atPly)!.states[inLine.cursor]! : states[index]!;
    const view = getCrazyhouseXiangqiPlayerView(state, perspective);
    // The chapter's shapes and glyphs belong to its mainline; a sideline has none.
    const drawn = shapeOverlay(inLine ? [] : (options.shapes?.[index] ?? []));
    const last = played[index - 1];
    const glyph = inLine ? undefined : options.glyphs?.[index];
    const tone = moveGlyphTone(glyph, glyph ? GLYPH_SUFFIX_CLASS[glyph] : undefined);
    board.innerHTML = xiangqiBoardSvg(crazyhouseXiangqiBoardView(view), perspective, {
      interactive: false,
      selectedSquare: null,
      draggingFrom: null,
      ...crazyhouseXiangqiBoardMarks(view),
      // Board moves and drops both carry their destination point in `to`.
      arrows: drawn.arrows,
      markers: [
        ...drawn.markers,
        ...(last && glyph && tone
          ? [
              {
                square: last.to,
                kind: 'glyph' as const,
                text: glyph,
                className: `xq-marker--${tone}`,
              },
            ]
          : []),
      ],
    });
    // The game room's pocket: a slot for every droppable role, the ones held
    // none of faded in place, a count badge from two up.
    fillCrazyhouseXiangqiReserve(topHand, view, topColor, { pocket: true });
    fillCrazyhouseXiangqiReserve(bottomHand, view, perspective, { pocket: true });
  };
  const render = (glide?: { move: CrazyhouseXiangqiMove | undefined; reverse: boolean }): void => {
    paint();
    // A drop has no origin square to glide from; it just appears.
    if (glide?.move && !isCrazyhouseXiangqiDropMove(glide.move)) {
      animateXiangqiBoardMove(board, glide.move, perspective, { reverse: glide.reverse });
    }
    if (!inLine) hooks.onPlyChange?.(index, total);
  };
  // The reader's board theme and piece set, changed in another tab or the
  // settings sheet, repaint the frame as they do the live board.
  const onAppearance = (): void => paint();
  window.addEventListener(xiangqiAppearanceChangedEvent, onAppearance);
  render();

  return {
    destroy: () => {
      window.removeEventListener(xiangqiAppearanceChangedEvent, onAppearance);
      host.replaceChildren();
    },
    jumpToPly: (ply: number) => {
      const wasInLine = inLine !== null;
      const from = index;
      inLine = null;
      index = Math.max(0, Math.min(total, Math.trunc(ply)));
      // One mainline step glides; a jump, or leaving a line, repaints instantly.
      if (wasInLine || Math.abs(index - from) !== 1) return render();
      const forward = index > from;
      render({ move: played[Math.max(index, from) - 1], reverse: !forward });
    },
    jumpToLine: (atPly: number, cursor: number) => {
      const sideline = lines.get(atPly);
      if (!sideline) return;
      const prev = inLine;
      inLine = { atPly, cursor: Math.max(1, Math.min(sideline.played.length, Math.trunc(cursor))) };
      if (prev?.atPly !== atPly || Math.abs(inLine.cursor - prev.cursor) !== 1) return render();
      const forward = inLine.cursor > prev.cursor;
      render({
        move: sideline.played[Math.max(inLine.cursor, prev.cursor) - 1],
        reverse: !forward,
      });
    },
    plyCount: () => total,
    moveEntries: () =>
      labels.map((label, i) => {
        const ply = i + 1;
        const glyph = options.glyphs?.[ply];
        const note = options.notes?.[ply];
        const assessment = options.assessments?.[ply];
        const sideline = lines.get(ply);
        const meta = options.lines?.[ply];
        return {
          ply,
          label,
          ...(glyph ? { suffix: glyph, suffixClass: GLYPH_SUFFIX_CLASS[glyph] } : {}),
          ...(note ? { note } : {}),
          ...(assessment ? { assessment } : {}),
          ...(sideline
            ? {
                line: {
                  moves: lineLabels(sideline),
                  ...(meta?.verdict ? { verdict: meta.verdict } : {}),
                  ...(meta?.note ? { note: meta.note } : {}),
                },
              }
            : {}),
        };
      }),
    bottomSeat: () => (perspective === 'red' ? 'first' : 'second'),
    moveNumbering: () => moveNumberingFromPly(moveNumberRootPly(states[0]!)),
  };
}
