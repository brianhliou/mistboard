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
import { goScoringView } from './review/go-tree-adapter.js';
import { moveGlyphTone } from './review/move-glyph.js';
import { GLYPH_SUFFIX_CLASS } from './study-chapter-annotations.js';

/** A chapter's annotations as the embed card shows them (gomoku-replay-board.ts
 *  has the same shape, less the sidelines and drawn shapes a Go chapter does not
 *  carry yet): glyphs on the sheet and as a badge on the stone, comments under
 *  their moves, verdicts in the sheet's eval slot. */
export type GoReplayAnnotations = {
  glyphs?: Record<number, string>;
  notes?: Record<number, string>;
  assessments?: Record<number, string>;
};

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
): EmbedBoardHandle & Required<Pick<EmbedBoardHandle, 'jumpToPly' | 'moveEntries'>> {
  installGoBoardCss(host.ownerDocument);
  const frame = document.createElement('div');
  frame.className = 'go-replay-board';
  host.replaceChildren(frame);
  const total = line.played.length;
  const size = line.states[0]!.size;
  let ply = 0;
  const paint = () => {
    frame.innerHTML = goBoardSvgWithMarkers(
      goReplayFrame(line, ply, dead),
      { coordinates: boardCoordinatesEnabled(), includeStyle: false, label: t('live.goBoard') },
      glyphMarker(ply > 0 ? line.played[ply - 1] : undefined, notes.glyphs?.[ply]),
    );
    frame.dataset.ply = String(ply);
  };
  const render = () => {
    paint();
    hooks.onPlyChange(ply, total);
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
      ply = Math.max(0, Math.min(total, Math.trunc(next)));
      render();
    },
    plyCount: () => total,
    moveEntries: () =>
      line.played.map((move, i) => {
        const at = i + 1;
        const glyph = notes.glyphs?.[at];
        const note = notes.notes?.[at];
        const assessment = notes.assessments?.[at];
        return {
          ply: at,
          label: formatGoMove(move, size),
          ...(glyph ? { suffix: glyph, suffixClass: GLYPH_SUFFIX_CLASS[glyph] } : {}),
          ...(note ? { note } : {}),
          ...(assessment ? { assessment } : {}),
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
