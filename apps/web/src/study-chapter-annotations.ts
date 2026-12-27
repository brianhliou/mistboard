// What a study chapter argues, read off its tree for the read-only boards the
// embed draws: the FIRST child at every node is the mainline; later children
// are sidelines hung off the same position, kept with their verdict and
// comment. Shared by the chess and jungle study embeds (the xiangqi embed reads
// the same shape through studyChapterToReplaySpec). Imports nothing heavy: the
// embed bundle loads it.

import { ASSESSMENT_GLYPH } from './assessment-glyphs.js';
import type { PlayedPoorJudgment } from './review/engine/engine-arrows.js';
import type { StudyChapterPayload, StudyTreeNode } from './study-chapter-spec.js';

/** NAG codes as the study stores them, to the glyph the board and sheet show. */
export const NAG_GLYPH: Record<number, string> = { 1: '!', 2: '?', 3: '!!', 4: '??', 6: '?!' };

/** The score sheet's colour class for a move glyph (the review's judgment palette). */
export const GLYPH_SUFFIX_CLASS: Record<string, string> = {
  '??': 'blunder',
  '?': 'mistake',
  '?!': 'inaccuracy',
  '!!': 'brilliant',
  '!': 'great',
};

export type ChapterSideline = {
  moves: string[];
  verdict?: string;
  note?: string;
  replies?: Record<number, ChapterSideline[]>;
};

/** Mainline → sideline → reply; deeper variations are deliberately omitted. */
export function chapterSideline(sibling: StudyTreeNode, depth = 1): ChapterSideline {
  const moves: string[] = [];
  const replies: Record<number, ChapterSideline[]> = {};
  let verdict: string | undefined;
  let node: StudyTreeNode | undefined = sibling;
  while (node?.uci) {
    moves.push(node.uci);
    const assessed = (node.annotations?.glyphs ?? []).find(
      (code) => ASSESSMENT_GLYPH[code] !== undefined,
    );
    verdict = assessed === undefined ? undefined : ASSESSMENT_GLYPH[assessed];
    const alternatives = node.children?.slice(1).filter((child) => child.uci) ?? [];
    if (depth < 2 && alternatives.length) {
      replies[moves.length + 1] = alternatives.map((child) => chapterSideline(child, depth + 1));
    }
    node = node.children?.[0];
  }
  const note = sibling.annotations?.comments?.[0]?.text;
  return {
    moves,
    ...(verdict ? { verdict } : {}),
    ...(note ? { note } : {}),
    ...(Object.keys(replies).length ? { replies } : {}),
  };
}

/** A drawn shape on a position: an arrow (orig → dest) or a ringed square. */
export type ChapterShape = { orig: string; dest?: string; brush: string };

export type ChapterAnnotations = {
  /** Mainline moves, in the chapter's own token spelling. */
  moves: string[];
  /** Judgment glyph per 1-based mainline ply, from the chapter's NAGs. */
  glyphs: Record<number, string>;
  /** The chapter's comment on a mainline move, by ply. */
  notes: Record<number, string>;
  /** A verdict NAG on a mainline move's own position, by ply. */
  assessments: Record<number, string>;
  /** The first sideline hung off the position a mainline move was played in,
   *  by that move's ply: its tokens, its verdict (the assessment NAG on its
   *  last node) and its own comment (on its first move). */
  lines: Record<number, ChapterSideline>;
  /** Present only when the legacy single line cannot express the tree. */
  branches?: Record<number, ChapterSideline[]>;
  /** The shapes drawn on the position after `ply` mainline moves (0 = the root). */
  shapes: Record<number, ChapterShape[]>;
};

type NodeShape = { orig?: string; dest?: string; brush?: string };
function shapesOf(node: StudyTreeNode | undefined): ChapterShape[] {
  const raw = (node?.annotations as { shapes?: NodeShape[] } | undefined)?.shapes ?? [];
  return raw
    .filter((s): s is NodeShape & { orig: string } => typeof s.orig === 'string')
    .map((s) => ({ orig: s.orig, ...(s.dest ? { dest: s.dest } : {}), brush: s.brush ?? 'green' }));
}

/** The brush of a faulted move's own arrow (board-annotations.css). */
const PLAYED_BRUSH: Record<string, string> = {
  '?!': 'played-inaccuracy',
  '?': 'played-mistake',
  '??': 'played-blunder',
};

/** The verdict in that brush, for a point board, which draws the move as a ring. */
export function playedBrushJudgment(brush: string): PlayedPoorJudgment | null {
  const verdict = /^played-(inaccuracy|mistake|blunder)$/.exec(brush)?.[1];
  return (verdict as PlayedPoorJudgment | undefined) ?? null;
}

const glyphOf = (node: StudyTreeNode): string | undefined =>
  (node.annotations?.glyphs ?? []).map((code) => NAG_GLYPH[code]).find(Boolean);
const faulted = (node: StudyTreeNode): boolean => PLAYED_BRUSH[glyphOf(node) ?? ''] !== undefined;

/** Boards whose moves are points, not travels: the better move is a ring there. */
const POINT_VARIANTS: ReadonlySet<string> = new Set(['go', 'gomoku']);

/** A move as a shape to draw: its two squares (Chinese checkers writes a hyphen
 *  between them), or its point on a point board. Null for what neither can
 *  show: a flip, a drop, a pass. */
function moveEnds(
  uci: string | undefined,
  points: boolean,
): { orig: string; dest?: string } | null {
  if (points) return uci && /^[a-z]\d{1,2}$/i.test(uci) ? { orig: uci } : null;
  const [, orig, dest] = /^([a-z]\d{1,2})-?([a-z]\d{1,2})(?!\d)/.exec(uci ?? '') ?? [];
  return orig && dest && orig !== dest ? { orig, dest } : null;
}

/**
 * The move a chapter faults, drawn faded under the better move, as game review
 * draws it (playedPoorMoveArrow): the two moves side by side on the position
 * they were chosen from. The better move is the arrow the chapter draws there,
 * else the first move of its sideline from there. With neither, nothing: a lone
 * played move would read as the recommendation. Added here, not in a board, so
 * every variant's study embed gets it.
 */
function withPlayedMoves(
  shapes: Record<number, ChapterShape[]>,
  moves: readonly string[],
  glyphs: Readonly<Record<number, string>>,
  better: Readonly<Record<number, string>>,
  points: boolean,
): void {
  for (const [key, glyph] of Object.entries(glyphs)) {
    const ply = Number(key);
    const brush = PLAYED_BRUSH[glyph];
    if (!brush) continue;
    const played = moveEnds(moves[ply - 1], points);
    let drawn = shapes[ply - 1] ?? [];
    const has = (move: { orig: string; dest?: string }) =>
      drawn.some((s) => s.orig === move.orig && s.dest === move.dest);
    if (!drawn.some((s) => s.dest && s.dest !== s.orig)) {
      const best = moveEnds(better[ply], points);
      if (!best || (played?.orig === best.orig && played.dest === best.dest)) continue;
      if (!has(best)) drawn = [...drawn, { ...best, brush: 'green' }];
    }
    // First, so the better move paints over it.
    if (played && !has(played)) drawn = [{ ...played, brush }, ...drawn];
    if (drawn.length) shapes[ply - 1] = drawn;
  }
}

export function chapterAnnotations(chapter: StudyChapterPayload): ChapterAnnotations {
  const moves: string[] = [];
  const glyphs: Record<number, string> = {};
  const notes: Record<number, string> = {};
  const assessments: Record<number, string> = {};
  const lines: Record<number, ChapterSideline> = {};
  const shapes: Record<number, ChapterShape[]> = {};
  const branches: Record<number, ChapterSideline[]> = {};
  const better: Record<number, string> = {};
  let node: StudyTreeNode | undefined = chapter.root?.root;
  const rootShapes = shapesOf(node);
  if (rootShapes.length) shapes[0] = rootShapes;
  while (node?.children?.length) {
    const played = node.children[0];
    if (!played?.uci) break;
    moves.push(played.uci);
    const ply = moves.length;
    const glyph = glyphOf(played);
    if (glyph) glyphs[ply] = glyph;
    const note = played.annotations?.comments?.[0]?.text;
    if (note) notes[ply] = note;
    const assessedCode = (played.annotations?.glyphs ?? []).find(
      (code) => ASSESSMENT_GLYPH[code] !== undefined,
    );
    if (assessedCode !== undefined) assessments[ply] = ASSESSMENT_GLYPH[assessedCode];
    const drawn = shapesOf(played);
    if (drawn.length) shapes[ply] = drawn;
    const alternatives = node.children.slice(1).filter((child) => child.uci);
    const first = alternatives[0];
    // A sideline the chapter faults as well is no better move.
    if (first?.uci && !faulted(first)) better[ply] = first.uci;
    const siblings = alternatives.map((child) => chapterSideline(child));
    if (siblings[0]) lines[ply] = siblings[0];
    if (siblings.length > 1 || siblings[0]?.replies) branches[ply] = siblings;
    node = played;
  }
  // The duck board draws its sideline's move itself, with the duck's square.
  withPlayedMoves(
    shapes,
    moves,
    glyphs,
    chapter.variant === 'duck-xiangqi' ? {} : better,
    POINT_VARIANTS.has(chapter.variant ?? ''),
  );
  return {
    moves,
    glyphs,
    notes,
    assessments,
    lines,
    shapes,
    ...(Object.keys(branches).length ? { branches } : {}),
  };
}
