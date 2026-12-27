import { formatGoMove, type GoMove, type GoState, parseGoMove, playGoMove } from '@mistboard/game';
import {
  boardCoordinatesEnabled,
  DISPLAY_PREFERENCES_CHANGE_EVENT,
} from './display-preferences.js';
import type { EmbedBoardHandle } from './embed/embed-card.js';
import {
  type GoBoardMarker,
  goBoardSvgWithMarkers,
  installGoBoardCss,
} from './go-board-markers.js';
import { t } from './i18n/catalog.js';
import { isPlayedPoorJudgment, mergePlayedPoorMoveMarkers } from './review/engine/engine-arrows.js';
import { advantageSymbol } from './review/engine/eval-format.js';
import type { GameAnalysis } from './review/game-analysis.js';
import { goScoringView } from './review/go-tree-adapter.js';
import { moveGlyphTone } from './review/move-glyph.js';
import {
  type ChapterShape,
  type ChapterSideline,
  GLYPH_SUFFIX_CLASS,
  playedBrushJudgment,
} from './study-chapter-annotations.js';

/** A chapter's annotations as the embed card shows them (gomoku-replay-board.ts
 *  has the same shape): glyphs on the sheet and as a badge on the stone,
 *  comments under their moves, verdicts in the sheet's eval slot, the first
 *  sideline per move (steppable on the board), the drawn rings, and the stored
 *  analysis's better point ringed before a judged move, the point played there
 *  in a faded ring under it. */
export type GoReplayAnnotations = {
  glyphs?: Record<number, string>;
  notes?: Record<number, string>;
  assessments?: Record<number, string>;
  /** A sideline hung off the position mainline move `ply` was played in. */
  lines?: Record<number, ChapterSideline>;
  /** Shapes drawn on the position after `ply` mainline moves (0 = the root). */
  shapes?: Record<number, ChapterShape[]>;
  /** The engine's better point on the position after `ply` mainline moves. */
  bestPoints?: Record<number, number>;
  /** The judged point played instead, keyed as bestPoints. */
  playedPoints?: Record<number, PlayedPoint>;
};

type PlayedPoint = Extract<GoBoardMarker, { kind: 'played' }>;

/** The longest engine line the embed hangs off a judged move. */
const MAX_ENGINE_LINE_MOVES = 12;

export type GoReplayLine = {
  /** states[0] is the root; states[n] the position after n moves. */
  readonly states: readonly GoState[];
  readonly played: readonly GoMove[];
  /** Stones removed by each move, by 1-based ply (index 0 is the root, empty). */
  readonly captured: readonly (readonly number[])[];
};

/** Root-relative replay. An unreadable or illegal token stops the line at the
 *  last position the kernel accepted. */
export function replayGoLine(root: GoState, tokens: readonly string[]): GoReplayLine {
  const states: GoState[] = [root];
  const played: GoMove[] = [];
  const captured: (readonly number[])[] = [[]];
  for (const token of tokens) {
    const move = parseGoMove(token, root.size);
    if (!move) break;
    const result = playGoMove(states.at(-1)!, move);
    if (!result.ok) break;
    states.push(result.state);
    played.push(move);
    captured.push(result.captured);
  }
  return { states, played, captured };
}

/** What the board shows at a ply: the stones, the point just played, and on a
 *  position both players passed in, the area score with the recorded dead set. */
export function goReplayFrame(line: GoReplayLine, ply: number, dead: readonly number[]) {
  const state = line.states[ply]!;
  const move = ply > 0 ? line.played[ply - 1] : undefined;
  return {
    size: state.size,
    board: state.board,
    lastMove: move?.type === 'place' ? move.point : null,
    scoring: goScoringView(state, dead),
  };
}

/** What the study page draws from a chapter's stored analysis (tree-review.ts
 *  injectBestLines and the stored-best ring), for the embed: at every judged
 *  move, the engine's line from the position it was played in, as that move's
 *  sideline, closed by the verdict the line reaches; and the line's first point
 *  ringed on that position, with the point played. A line that opens with the move played is no
 *  alternative, and a pass has no point to ring. */
export function goStoredEngineLines(
  analysis: Pick<GameAnalysis, 'moves' | 'evals'>,
  line: GoReplayLine,
  glyphs: Readonly<Record<number, string>> = {},
): Required<Pick<GoReplayAnnotations, 'lines' | 'bestPoints' | 'playedPoints'>> {
  const size = line.states[0]!.size;
  const evalByPly = new Map(analysis.evals.map((entry) => [entry.ply, entry]));
  const lines: Record<number, ChapterSideline> = {};
  const bestPoints: Record<number, number> = {};
  const playedPoints: Record<number, PlayedPoint> = {};
  for (const move of analysis.moves) {
    if (!move.judgment) continue;
    const played = line.played[move.ply - 1];
    const before = evalByPly.get(move.ply - 1);
    if (!played || !before) continue;
    const pv = before.pv?.length ? before.pv : before.best ? [before.best] : [];
    const first = pv[0] ? parseGoMove(pv[0], size) : null;
    if (!first || formatGoMove(first, size) === formatGoMove(played, size)) continue;
    if (first.type === 'place') {
      bestPoints[move.ply - 1] = first.point;
      if (played.type === 'place') {
        // The colour of the mark the sheet shows: the author's, when there is one.
        const shown = GLYPH_SUFFIX_CLASS[glyphs[move.ply] ?? ''];
        playedPoints[move.ply - 1] = {
          kind: 'played',
          point: played.point,
          judgment: isPlayedPoorJudgment(shown) ? shown : move.judgment,
        };
      }
    }
    const verdict = advantageSymbol(before.cp, before.mate);
    lines[move.ply] = {
      moves: pv.slice(0, MAX_ENGINE_LINE_MOVES),
      ...(verdict ? { verdict } : {}),
    };
  }
  return { lines, bestPoints, playedPoints };
}

/** A drawn shape is a ring on its first point, as the review board draws it
 *  (go-review.ts shapeToMarker); an unreadable point draws nothing. */
function shapeMarkers(
  shapes: readonly ChapterShape[] | undefined,
  size: GoState['size'],
): GoBoardMarker[] {
  return (shapes ?? []).flatMap((shape) => {
    const move = parseGoMove(shape.orig, size);
    if (move?.type !== 'place') return [];
    const judgment = playedBrushJudgment(shape.brush);
    return [
      judgment
        ? { kind: 'played', point: move.point, judgment }
        : { kind: 'circle', point: move.point },
    ];
  });
}

function glyphMarker(move: GoMove | undefined, glyph: string | undefined): GoBoardMarker[] {
  if (move?.type !== 'place' || !glyph) return [];
  const tone = moveGlyphTone(glyph, GLYPH_SUFFIX_CLASS[glyph]);
  return tone ? [{ kind: 'glyph', point: move.point, text: glyph, tone }] : [];
}

export function mountGoReplayBoard(
  host: HTMLElement,
  line: GoReplayLine,
  hooks: { onPlyChange: (ply: number, maxPly: number) => void },
  notes: GoReplayAnnotations = {},
  dead: readonly number[] = [],
): EmbedBoardHandle &
  Required<Pick<EmbedBoardHandle, 'jumpToPly' | 'moveEntries'>> & {
    jumpToLine: (atPly: number, cursor: number) => void;
  } {
  installGoBoardCss(host.ownerDocument);
  const frame = document.createElement('div');
  frame.className = 'go-replay-board';
  host.replaceChildren(frame);
  const total = line.played.length;
  const size = line.states[0]!.size;
  // Sidelines replayed from the position their move was played in; an
  // illegal token ends one where the kernel stopped.
  const sidelines = new Map<number, GoReplayLine>();
  for (const [key, side] of Object.entries(notes.lines ?? {})) {
    const at = Number(key);
    const from = line.states[at - 1];
    if (!from || at < 1 || at > total) continue;
    const replayed = replayGoLine(from, side.moves);
    if (replayed.played.length) sidelines.set(at, replayed);
  }
  let ply = 0;
  let inLine: { atPly: number; cursor: number } | null = null;
  const options = () => ({
    coordinates: boardCoordinatesEnabled(),
    includeStyle: false,
    label: t('live.goBoard'),
  });
  const paint = () => {
    if (inLine) {
      // A sideline position counts with no dead stones: the chapter's dead tag
      // describes the mainline's end.
      frame.innerHTML = goBoardSvgWithMarkers(
        goReplayFrame(sidelines.get(inLine.atPly)!, inLine.cursor, []),
        options(),
        [],
      );
      frame.dataset.ply = String(ply);
      return;
    }
    const best = notes.bestPoints?.[ply];
    const poor = notes.playedPoints?.[ply];
    frame.innerHTML = goBoardSvgWithMarkers(goReplayFrame(line, ply, dead), options(), [
      ...mergePlayedPoorMoveMarkers<GoBoardMarker>(poor ? [poor] : [], [
        ...shapeMarkers(notes.shapes?.[ply], size),
        ...(best === undefined ? [] : [{ kind: 'best' as const, point: best }]),
      ]),
      ...glyphMarker(ply > 0 ? line.played[ply - 1] : undefined, notes.glyphs?.[ply]),
    ]);
    frame.dataset.ply = String(ply);
  };
  const render = () => {
    paint();
    if (!inLine) hooks.onPlyChange(ply, total);
  };
  render();
  // Coordinates follow the site setting, repainted the moment it changes.
  const listeners = new AbortController();
  window.addEventListener(DISPLAY_PREFERENCES_CHANGE_EVENT, paint, { signal: listeners.signal });
  return {
    destroy: () => {
      listeners.abort();
      host.replaceChildren();
    },
    jumpToPly: (next) => {
      if (!Number.isFinite(next)) return;
      inLine = null;
      ply = Math.max(0, Math.min(total, Math.trunc(next)));
      render();
    },
    jumpToLine: (atPly, cursor) => {
      const side = sidelines.get(atPly);
      if (!side) return;
      inLine = { atPly, cursor: Math.max(1, Math.min(side.played.length, Math.trunc(cursor))) };
      render();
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
          label: formatGoMove(move, size),
          ...(glyph ? { suffix: glyph, suffixClass: GLYPH_SUFFIX_CLASS[glyph] } : {}),
          ...(note ? { note } : {}),
          ...(assessment ? { assessment } : {}),
          ...(side
            ? {
                line: {
                  moves: side.played.map((m) => formatGoMove(m, size)),
                  ...(meta?.verdict ? { verdict: meta.verdict } : {}),
                  ...(meta?.note ? { note: meta.note } : {}),
                },
              }
            : {}),
        };
      }),
    playedMoves: () => line.played.map((move, i) => ({ ply: i + 1, to: formatGoMove(move, size) })),
    moveNumbering: () => ({
      firstMover: line.states[0]!.turn === 'white' ? 'b' : 'a',
      firstNumber: 1,
    }),
    bottomSeat: () => 'first',
  };
}
