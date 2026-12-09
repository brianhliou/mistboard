import { chineseCheckersFlipFor, renderChineseCheckersBoardSvg } from '@mistboard/board-render';
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersMove,
  type ChineseCheckersSide,
  type ChineseCheckersState,
  chineseCheckersMovePath,
  createChineseCheckersGame,
  formatChineseCheckersMove,
  parseChineseCheckersMove,
  parseChineseCheckersPosition,
} from '@mistboard/game';
import { animateChineseCheckersMove } from './chinese-checkers-anim.js';
import type { EmbedBoardHandle } from './embed/embed-card.js';
import { t } from './i18n/catalog.js';
import { chineseCheckersArrowSvg } from './review/chinese-checkers-review-board.js';
import {
  type ChapterShape,
  type ChapterSideline,
  GLYPH_SUFFIX_CLASS,
} from './study-chapter-annotations.js';
import './live-chinese-checkers.css';

/** A chapter's annotations as the study page shows them (gomoku-replay-board.ts
 *  has the same shape): glyphs and verdicts on the sheet, comments under their
 *  moves, the first sideline per move (steppable on the board) and the drawn
 *  arrows. The review board pins no glyph badge on this board, so neither does
 *  the embed. */
export type ChineseCheckersReplayAnnotations = {
  glyphs?: Record<number, string>;
  notes?: Record<number, string>;
  lines?: Record<number, ChapterSideline>;
  assessments?: Record<number, string>;
  /** Shapes drawn on the position after `ply` mainline moves (0 = the root). */
  shapes?: Record<number, ChapterShape[]>;
};

export type ChineseCheckersReplayLine = {
  states: ChineseCheckersState[];
  played: ChineseCheckersMove[];
  /** The hole path each played move took, for the last-move trace. */
  paths: number[][];
};

/** Root-relative replay through the kernel. An unparseable or illegal token
 *  stops the line at the last accepted position. */
export function replayChineseCheckersLine(
  root: ChineseCheckersState,
  tokens: readonly string[],
): ChineseCheckersReplayLine {
  const states = [root];
  const played: ChineseCheckersMove[] = [];
  const paths: number[][] = [];
  for (const token of tokens) {
    const before = states.at(-1)!;
    const move = parseChineseCheckersMove(token, before.rules);
    if (!move) break;
    const path = chineseCheckersMovePath(before, move);
    const after = applyChineseCheckersMove(before, move);
    if (!path || !after.ok) break;
    states.push(after.state);
    played.push(move);
    paths.push(path);
  }
  return { states, played, paths };
}

const label = (move: ChineseCheckersMove, state: ChineseCheckersState): string =>
  formatChineseCheckersMove(move, state.rules);

/** A drawn arrow as the review board draws it: a legal move on the shown
 *  position, hop chains traced; anything else draws nothing. */
function shapeArrows(
  shapes: readonly ChapterShape[] | undefined,
  state: ChineseCheckersState,
  flip: boolean,
): string {
  return (shapes ?? [])
    .filter((shape) => shape.dest && shape.dest !== shape.orig)
    .map((shape) =>
      chineseCheckersArrowSvg(
        {
          from: shape.orig,
          to: shape.dest!,
          className: `xq-arrow--draw xq-shape--${shape.brush}`,
        },
        state,
        flip,
      ),
    )
    .join('');
}

/** A chapter's start: its own position string when it has one, else the
 *  opening setup, under today's rules as the study page mounts it
 *  (study-review.ts). Null when the position string does not parse. */
export function chineseCheckersStudyRoot(rootFen: string | undefined): ChineseCheckersState | null {
  if (rootFen === undefined) return createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
  const parsed = parseChineseCheckersPosition(rootFen, CHINESE_CHECKERS_DEFAULT_RULES);
  return parsed.ok ? parsed.state : null;
}

export function mountChineseCheckersReplayBoard(
  host: HTMLElement,
  line: ChineseCheckersReplayLine,
  hooks: {
    onPlyChange: (ply: number, maxPly: number) => void;
    flipped?: boolean;
    /** The chapter's orientation, before the card's flip. */
    orientation?: ChineseCheckersSide;
  },
  notes: ChineseCheckersReplayAnnotations = {},
): EmbedBoardHandle &
  Required<Pick<EmbedBoardHandle, 'jumpToPly' | 'moveEntries'>> & {
    jumpToLine: (atPly: number, cursor: number) => void;
  } {
  const frame = document.createElement('div');
  frame.className = 'cc-live-board';
  host.replaceChildren(frame);
  const total = line.played.length;
  const base = hooks.orientation ?? 'red';
  const perspective: ChineseCheckersSide = hooks.flipped ? (base === 'red' ? 'blue' : 'red') : base;
  const flip = chineseCheckersFlipFor(perspective);
  // Sidelines replayed from the position their move was played in.
  const sidelines = new Map<number, ChineseCheckersReplayLine>();
  for (const [key, side] of Object.entries(notes.lines ?? {})) {
    const at = Number(key);
    const from = line.states[at - 1];
    if (!from || at > total) continue;
    const replayed = replayChineseCheckersLine(from, side.moves);
    if (replayed.played.length) sidelines.set(at, replayed);
  }
  let ply = 0;
  let inLine: { atPly: number; cursor: number } | null = null;
  const draw = (state: ChineseCheckersState, path: number[] | null, arrows: string): void => {
    const svg = renderChineseCheckersBoardSvg({
      board: state.board,
      piecesPerSide: state.rules.piecesPerSide,
      flip,
      lastMovePath: path,
      title: t('live.chineseCheckersBoard'),
    });
    // The arrow layer over the marbles and under the hole targets, as on the
    // review board.
    frame.innerHTML = arrows
      ? svg.replace(
          '<g class="cc-hits">',
          () =>
            `<g class="cc-arrows" pointer-events="none" aria-hidden="true">${arrows}</g><g class="cc-hits">`,
        )
      : svg;
  };
  const render = (animPath?: readonly number[] | null): void => {
    if (inLine) {
      const side = sidelines.get(inLine.atPly)!;
      draw(side.states[inLine.cursor]!, side.paths[inLine.cursor - 1] ?? null, '');
      if (animPath && animPath.length >= 2) animateChineseCheckersMove(frame, animPath, flip);
      return;
    }
    const state = line.states[ply]!;
    draw(
      state,
      ply > 0 ? (line.paths[ply - 1] ?? null) : null,
      shapeArrows(notes.shapes?.[ply], state, flip),
    );
    if (animPath && animPath.length >= 2) animateChineseCheckersMove(frame, animPath, flip);
    hooks.onPlyChange(ply, total);
  };
  render();
  return {
    destroy: () => host.replaceChildren(),
    jumpToPly: (next) => {
      if (!Number.isFinite(next)) return;
      const prevPly = ply;
      const prevInLine = inLine;
      const target = Math.max(0, Math.min(total, Math.trunc(next)));
      let animPath: number[] | null = null;
      if (!prevInLine && target === prevPly + 1) {
        animPath = line.paths[target - 1] ?? null;
      } else if (!prevInLine && target === prevPly - 1) {
        const path = line.paths[prevPly - 1];
        animPath = path ? [...path].reverse() : null;
      } else if (prevInLine && prevInLine.cursor === 1 && target === prevInLine.atPly - 1) {
        const path = sidelines.get(prevInLine.atPly)?.paths[0];
        animPath = path ? [...path].reverse() : null;
      }
      inLine = null;
      ply = target;
      render(animPath);
    },
    jumpToLine: (atPly, cursor) => {
      const side = sidelines.get(atPly);
      if (!side) return;
      const prevPly = ply;
      const prevInLine = inLine;
      const targetCursor = Math.max(1, Math.min(side.played.length, Math.trunc(cursor)));
      let animPath: number[] | null = null;
      if (!prevInLine && prevPly === atPly - 1 && targetCursor === 1) {
        animPath = side.paths[0] ?? null;
      } else if (
        prevInLine &&
        prevInLine.atPly === atPly &&
        targetCursor === prevInLine.cursor + 1
      ) {
        animPath = side.paths[targetCursor - 1] ?? null;
      } else if (
        prevInLine &&
        prevInLine.atPly === atPly &&
        targetCursor === prevInLine.cursor - 1
      ) {
        const path = side.paths[prevInLine.cursor - 1];
        animPath = path ? [...path].reverse() : null;
      }
      inLine = { atPly, cursor: targetCursor };
      render(animPath);
    },
    plyCount: () => total,
    moveEntries: () =>
      line.played.map((move, i) => {
        const at = i + 1;
        const glyph = notes.glyphs?.[at];
        const note = notes.notes?.[at];
        const assessment = notes.assessments?.[at];
        const side = sidelines.get(at);
        const meta = notes.lines?.[at];
        return {
          ply: at,
          label: label(move, line.states[i]!),
          ...(glyph ? { suffix: glyph, suffixClass: GLYPH_SUFFIX_CLASS[glyph] } : {}),
          ...(note ? { note } : {}),
          ...(assessment ? { assessment } : {}),
          ...(side
            ? {
                line: {
                  moves: side.played.map((m, j) => label(m, side.states[j]!)),
                  ...(meta?.verdict ? { verdict: meta.verdict } : {}),
                  ...(meta?.note ? { note: meta.note } : {}),
                },
              }
            : {}),
        };
      }),
    moveNumbering: () => ({
      firstMover: line.states[0]!.turn === 'blue' ? 'b' : 'a',
      firstNumber: 1,
    }),
    bottomSeat: () => (perspective === 'red' ? 'first' : 'second'),
  };
}
