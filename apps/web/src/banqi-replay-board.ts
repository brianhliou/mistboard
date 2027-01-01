// A banqi study chapter on the shared embed card: the chapter's dealt root
// (rootFen, the deal included) replayed through the kernel, drawn by the same
// renderer the room, watch and review pages use. The card owns the seat rows,
// the score sheet and the stepper; this owns the board and the ply cursor,
// like mountAtomicXiangqiReplayBoard.

import {
  applyBanqiMove,
  BANQI_STUDY_MOVE_OPTIONS,
  type BanqiGameState,
  type BanqiMove,
  type BanqiSquare,
  banqiMoveLabelOnBoard,
  getBanqiPlayerView,
  parseBanqiFen,
} from '@mistboard/game';
import {
  animateBanqiBoardMove,
  animateBanqiReveal,
  type BanqiBoardArrow,
  type BanqiBoardMarker,
  banqiArrowSvg,
  installBanqiBoardStyles,
  renderBanqiBoardSvg,
} from './live-banqi-render.js';
import { analysisMarks, type DecisionOverlay } from './review/analysis-marks.js';
import { banqiLuckDetail, banqiLuckPieceSvg } from './review/flip-luck.js';
import { type MoveNumbering, moveNumberingFromPly } from './review/game-tree.js';
import { attachLuckBadgeCard, attachLuckMarkCard } from './review/luck-mark-card.js';
import { formatFlipVariantBestMove } from './review/move-advice-text.js';
import {
  type ChapterShape,
  type ChapterSideline,
  GLYPH_SUFFIX_CLASS,
} from './study-chapter-annotations.js';
import './variant-tenant/board-annotations.css';

export type BanqiReplayBoardSpec = {
  /** The chapter's dealt FEN (six fields); the deal is what makes the moves replayable. */
  rootFen: string;
  /** Mainline tokens, `from+to`, a flip spelled as `b2b2`. */
  moves: readonly string[];
  perspective?: 'red' | 'black';
  /** Sidelines by the 1-based mainline ply whose move they replace, played from
   *  the position before that move: the chapter's stored better lines, and the
   *  moves a reader plays from the endgame table. The sheet lists each as a
   *  branch under its move, and the board steps through it (jumpToLine). */
  lines?: ReadonlyMap<number, ChapterSideline>;
  /** A verdict on a mainline move's own position, by ply (the sheet's eval slot). */
  assessments?: Readonly<Record<number, string>>;
  /** Study annotations by 1-based mainline ply: a move glyph (?!, ??) and a
   *  comment, listed under the move the way the jieqi board lists them. */
  glyphs?: Readonly<Record<number, string>>;
  notes?: Readonly<Record<number, string>>;
  /** Shapes drawn on the position after `ply` mainline moves (0 = the root). */
  shapes?: Readonly<Record<number, readonly ChapterShape[]>>;
  decisions?: DecisionOverlay | null;
};

/** A study shape as the review board draws it (banqi-review.ts shapeToArrow /
 *  shapeToMarker): the same classes, so the brush colours match (#1446). */
export function banqiShapeOverlay(shapes: readonly ChapterShape[]): {
  arrows: BanqiBoardArrow[];
  markers: BanqiBoardMarker[];
} {
  const arrows: BanqiBoardArrow[] = [];
  const markers: BanqiBoardMarker[] = [];
  for (const s of shapes) {
    if (!TOKEN_SQUARE.test(s.orig)) continue;
    if (s.dest && s.dest !== s.orig && TOKEN_SQUARE.test(s.dest)) {
      arrows.push({
        from: s.orig as BanqiSquare,
        to: s.dest as BanqiSquare,
        className: `xq-arrow--draw xq-shape--${s.brush}`,
      });
    } else {
      markers.push({
        square: s.orig as BanqiSquare,
        kind: 'circle',
        className: `xq-shape--${s.brush}`,
      });
    }
  }
  return { arrows, markers };
}

const TOKEN = /^([a-h][1-4])([a-h][1-4])$/;
const TOKEN_SQUARE = /^[a-h][1-4]$/;

function tokenToMove(token: string): BanqiMove | null {
  const m = TOKEN.exec(token);
  return m ? { from: m[1] as BanqiSquare, to: m[2] as BanqiSquare } : null;
}

/** The chapter's line through the kernel, as far as the kernel accepts; a
 *  token it refuses ends the line there rather than drawing a position that
 *  never happened. A study chapter plays on past the no-progress clock, like the
 *  study board it embeds. */
export function replayBanqiLine(spec: Pick<BanqiReplayBoardSpec, 'rootFen' | 'moves'>): {
  states: BanqiGameState[];
  played: BanqiMove[];
  labels: string[];
} {
  const parsed = parseBanqiFen(spec.rootFen);
  if (!parsed.ok) throw new Error(`banqi replay: ${parsed.error}`);
  return replayBanqiLineFrom(parsed.state, spec.moves);
}

/** `replayBanqiLine` from a position already parsed (a sideline's start). */
export function replayBanqiLineFrom(
  root: BanqiGameState,
  moves: readonly string[],
): ReturnType<typeof replayBanqiLine> {
  const states: BanqiGameState[] = [root];
  const labels: string[] = [];
  const played: BanqiMove[] = [];
  for (const token of moves) {
    const move = tokenToMove(token);
    if (!move) break;
    const before = states[states.length - 1];
    const next = applyBanqiMove(before, move, BANQI_STUDY_MOVE_OPTIONS);
    if (next === before) break;
    states.push(next);
    played.push(move);
    labels.push(banqiMoveLabelOnBoard(move, next.board));
  }
  return { states, played, labels };
}

export function mountBanqiReplayBoard(
  host: HTMLElement,
  spec: BanqiReplayBoardSpec,
  hooks: {
    onPlyChange?: (ply: number, maxPly: number) => void;
    /** The board now shows `cursor` moves into the sideline at `atPly`. */
    onLineChange?: (atPly: number, cursor: number) => void;
  } = {},
): {
  destroy: () => void;
  jumpToPly: (ply: number) => void;
  jumpToLine: (atPly: number, cursor: number) => void;
  plyCount: () => number;
  moveEntries: () => Array<{
    ply: number;
    label: string;
    assessment?: string;
    line?: { moves: string[]; verdict?: string; note?: string };
  }>;
  bottomSeat: () => 'first' | 'second';
  /** The start position's side to move and move number, for the sheet (#1307). */
  moveNumbering: () => MoveNumbering;
  /** One arrow over the position shown (a hovered tablebase row), or none.
   *  Any step repaints the board and drops it. */
  previewArrow: (arrow: BanqiBoardArrow | null) => void;
} {
  installBanqiBoardStyles();
  const { states, played, labels } = replayBanqiLine(spec);
  const total = labels.length;
  const marks = analysisMarks({
    analysis: { moves: [], evals: [] },
    decisions: spec.decisions,
    quoteEvalBestMove: false,
    formatBestMove: formatFlipVariantBestMove,
  });
  const perspective = spec.perspective ?? 'red';
  // Each sideline replayed from the position its move was played in.
  const lines = new Map<number, ReturnType<typeof replayBanqiLine>>();
  for (const [ply, { moves }] of spec.lines ?? []) {
    if (ply < 1 || ply > total) continue;
    const replayed = replayBanqiLineFrom(states[ply - 1]!, moves);
    if (replayed.played.length) lines.set(ply, replayed);
  }
  let inLine: { atPly: number; cursor: number } | null = null;

  const frame = document.createElement('div');
  frame.className = 'banqi-replay-board';
  host.replaceChildren(frame);

  let index = 0;
  const luckDetail = (ply: number) => {
    const luck = spec.decisions?.byPly.get(ply)?.luck;
    const move = played[ply - 1];
    const before = states[ply - 1];
    return luck !== undefined && move && before ? banqiLuckDetail(move, { luck, before }) : null;
  };
  const detachMark = spec.decisions?.byPly.size
    ? attachLuckMarkCard(frame, () => (inLine ? null : luckDetail(index)), banqiLuckPieceSvg)
    : undefined;
  const detachBadge = spec.decisions?.byPly.size
    ? attachLuckBadgeCard(
        host.closest<HTMLElement>('.embed-card') ?? host,
        (badge) => luckDetail(Number(badge.dataset.luckPath)),
        banqiLuckPieceSvg,
      )
    : undefined;
  // The player view, not the truth view: a tile nobody has flipped yet is a
  // face-down disc in a replay too, the way it was to the players. The truth
  // view (every identity revealed) is the postgame's, for reading a finished
  // game with the deal known.
  const shownState = (): BanqiGameState =>
    inLine ? lines.get(inLine.atPly)!.states[inLine.cursor]! : states[index]!;
  const paint = (): void => {
    const luck = inLine ? null : luckDetail(index);
    // The chapter's own shapes on a mainline position, as the study page's board
    // draws them; a sideline carries none.
    const drawn = banqiShapeOverlay(inLine ? [] : (spec.shapes?.[index] ?? []));
    frame.innerHTML = renderBanqiBoardSvg(
      getBanqiPlayerView(shownState(), perspective),
      perspective,
      {
        arrows: drawn.arrows,
        markers: [
          ...drawn.markers,
          ...(luck
            ? [
                {
                  square: luck.square as BanqiSquare,
                  kind: 'luck' as const,
                  luck: { luck: luck.luck },
                },
              ]
            : []),
        ],
      },
    );
  };
  const render = (glide?: { move: BanqiMove | undefined; reverse: boolean }): void => {
    paint();
    // A step onto a flip turns the tile over; a step back over one just
    // shows the back again.
    const move = glide?.move;
    if (move && move.from === move.to) {
      if (!glide.reverse) animateBanqiReveal(frame, move.to);
    } else if (move) {
      animateBanqiBoardMove(frame, move, { reverse: glide.reverse });
    }
    if (inLine) hooks.onLineChange?.(inLine.atPly, inLine.cursor);
    else hooks.onPlyChange?.(index, total);
  };
  render();

  return {
    destroy: () => {
      detachMark?.();
      detachBadge?.();
      host.replaceChildren();
    },
    jumpToPly: (ply: number) => {
      const left = inLine;
      const from = index;
      inLine = null;
      index = Math.max(0, Math.min(total, Math.trunc(ply)));
      // One step glides: along the mainline, or back off a line's first move to
      // the position it left. A jump repaints instantly.
      if (left) {
        const first = lines.get(left.atPly)?.played[0];
        if (left.cursor === 1 && index === left.atPly - 1 && first) {
          return render({ move: first, reverse: true });
        }
        return render();
      }
      if (Math.abs(index - from) !== 1) return render();
      const forward = index > from;
      render({ move: forward ? played[index - 1] : played[from - 1], reverse: !forward });
    },
    jumpToLine: (atPly: number, cursor: number) => {
      const line = lines.get(atPly);
      if (!line) return;
      const prev = inLine;
      inLine = { atPly, cursor: Math.max(1, Math.min(line.played.length, Math.trunc(cursor))) };
      // Onto a line's first move from the position it leaves is one step too.
      if (!prev && index === atPly - 1 && inLine.cursor === 1) {
        return render({ move: line.played[0], reverse: false });
      }
      if (!prev || prev.atPly !== atPly || Math.abs(inLine.cursor - prev.cursor) !== 1) {
        return render();
      }
      const forward = inLine.cursor > prev.cursor;
      render({ move: line.played[Math.max(inLine.cursor, prev.cursor) - 1], reverse: !forward });
    },
    plyCount: () => total,
    moveEntries: () =>
      labels.map((label, i) => {
        const line = lines.get(i + 1);
        const meta = spec.lines?.get(i + 1);
        const assessment = spec.assessments?.[i + 1];
        const mark = marks.get(i + 1);
        const glyph = spec.glyphs?.[i + 1] ?? mark?.suffix;
        const note = [spec.notes?.[i + 1], mark?.comment].filter(Boolean).join(' ');
        const luck = luckDetail(i + 1);
        return {
          ply: i + 1,
          label,
          ...(glyph ? { suffix: glyph, suffixClass: GLYPH_SUFFIX_CLASS[glyph] } : {}),
          ...(note ? { note } : {}),
          ...(luck ? { luck: Math.round(luck.luck) } : {}),
          ...(assessment ? { assessment } : {}),
          ...(line
            ? {
                line: {
                  moves: line.labels,
                  ...(meta?.verdict ? { verdict: meta.verdict } : {}),
                  ...(meta?.note ? { note: meta.note } : {}),
                },
              }
            : {}),
        };
      }),
    bottomSeat: () => (perspective === 'red' ? 'first' : 'second'),
    moveNumbering: () => moveNumberingFromPly(states[0]!.ply),
    previewArrow: (arrow) => {
      const layer = frame.querySelector('.banqi-board-arrows');
      if (layer) layer.innerHTML = arrow ? banqiArrowSvg(arrow) : '';
    },
  };
}
