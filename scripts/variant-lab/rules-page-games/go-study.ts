// The Go rules page's study record, from KataGo's read of every position
// (go.ts writes the rows; this turns them into what the site stores). Kept apart
// from the CLI so the record shape and the grades are tested without an engine.
//
// Every number is Black's: KataGo reports with reportAnalysisWinratesAs = BLACK,
// and Black moves first in Go, so Black is the first ('red') seat of the stored
// record (packages/game/src/go-analysis.ts).

import type { MoveJudgment } from '../../../packages/game/src/analysis.ts';
import {
  GO_POINTS_LOST_THRESHOLDS,
  goMoveJudgment,
  goPointsLost,
  goWinrateToCp,
} from '../../../packages/game/src/go-analysis.ts';
import { MOVE_NAG, type MoveGlyph, type StudyNode } from '../../study-annotate.ts';

/** The analysis engine: the b10 net the bot levels 7 and 8 play on. */
export const GO_STUDY_ANALYSIS_ENGINE_ID = 'katago-go9-analysis@kata9x9-b18c384nbt';

/** KataGo's read of one position, Black's point of view. */
export type GoEvalRow = {
  /** Moves played before this position. */
  ply: number;
  turn: 'black' | 'white';
  /** The game's move from this position; null on the final one. */
  played: string | null;
  /** Black's winrate in [0, 1]. */
  winrate: number;
  /** Black's lead in points (negative when White leads). */
  scoreLead: number;
  best: string;
  pv: string[];
  visits: number;
  /** KataGo's ownership of every point (Black positive), read top row first;
   *  kept on the final position only, where it names the dead stones. */
  ownership?: number[];
};

/** Stones KataGo expects the opponent to own: the dead set the scored final
 *  position shows. The kernel's playout estimator is not used here; on the
 *  first placeholder game it marked a living 28-stone group dead. KataGo's
 *  ownership array runs from the top row, the kernel's points from the bottom. */
export function goDeadFromOwnership(
  board: readonly ('black' | 'white' | null)[],
  size: number,
  ownership: readonly number[],
  threshold = 0.5,
): number[] {
  if (ownership.length !== size * size) throw new Error(`ownership has ${ownership.length} points`);
  const dead: number[] = [];
  board.forEach((stone, point) => {
    if (!stone) return;
    const x = point % size;
    const y = size - 1 - Math.floor(point / size);
    const owner = ownership[y * size + x]!;
    if ((stone === 'black' && owner < -threshold) || (stone === 'white' && owner > threshold)) {
      dead.push(point);
    }
  });
  return dead;
}

/** One position of the stored record (StoredPlyEval in the server's
 *  persistence-game-analysis.ts). */
export type GoStoredPly = {
  ply: number;
  cp: number;
  mate: null;
  best: string | null;
  pv: string[];
  scoreLead: number;
};

export type GoGradedMove = {
  /** 1-based ply of the move. */
  ply: number;
  mover: 'black' | 'white';
  played: string;
  best: string;
  /** The mover's lead in points before and after the move. */
  before: number;
  after: number;
  pointsLost: number;
  judgment: MoveJudgment;
};

const GLYPH: Record<Exclude<MoveJudgment, null>, MoveGlyph> = {
  inaccuracy: '?!',
  mistake: '?',
  blunder: '??',
};

const round1 = (x: number): number => Math.round(x * 10) / 10;

/** Rows in ply order, one per position 0..moves.length, each on the game's move. */
export function checkGoRows(rows: readonly GoEvalRow[], moves: readonly string[]): GoEvalRow[] {
  const sorted = [...rows].sort((a, b) => a.ply - b.ply);
  if (sorted.length !== moves.length + 1)
    throw new Error(`${sorted.length} rows for ${moves.length + 1} positions`);
  sorted.forEach((row, i) => {
    if (row.ply !== i) throw new Error(`row ${i} is ply ${row.ply}`);
    if ((row.played ?? null) !== (moves[i] ?? null))
      throw new Error(`row ${i} played ${row.played}, the game ${moves[i] ?? 'nothing'}`);
    if (!Number.isFinite(row.winrate) || !Number.isFinite(row.scoreLead))
      throw new Error(`row ${i} has no winrate or score lead`);
  });
  return sorted;
}

/** The record the study chapter's analysis endpoint serves. */
export function goStoredPlies(rows: readonly GoEvalRow[]): GoStoredPly[] {
  return rows.map((row) => ({
    ply: row.ply,
    cp: goWinrateToCp(row.winrate),
    mate: null,
    best: row.best || null,
    pv: row.pv,
    scoreLead: round1(row.scoreLead),
  }));
}

/** Every move with the points its mover gave up; a move KataGo also preferred
 *  is not graded (as the site's review does it, review/game-analysis.ts). */
export function gradeGoMoves(rows: readonly GoEvalRow[], moves: readonly string[]): GoGradedMove[] {
  const checked = checkGoRows(rows, moves);
  return moves.map((played, i) => {
    const row = checked[i]!;
    const next = checked[i + 1]!;
    const black = row.turn === 'black';
    const lost = goPointsLost(row.scoreLead, next.scoreLead, black);
    const sign = black ? 1 : -1;
    return {
      ply: i + 1,
      mover: row.turn,
      played,
      best: row.best,
      before: round1(sign * row.scoreLead),
      after: round1(sign * next.scoreLead),
      pointsLost: round1(lost),
      judgment: played === row.best ? null : goMoveJudgment(lost),
    };
  });
}

function pointsText(points: number): string {
  return points === 1 ? '1 point' : `${points} points`;
}

/** The note on a graded move: what it cost and what KataGo preferred. */
export function goJudgedComment(move: GoGradedMove): string {
  const preferred =
    move.best === 'pass' ? 'KataGo preferred to pass.' : `KataGo preferred ${move.best}.`;
  return `This gave up ${pointsText(move.pointsLost)}. ${preferred}`;
}

export function goStudyIntro(options: {
  black: string;
  white: string;
  komi: number;
  visits: number;
}): string {
  const t = GO_POINTS_LOST_THRESHOLDS;
  return `${options.black} (Black) against ${options.white} (White) on a 9x9 board, ${options.komi} komi, area scoring. KataGo read every position at ${options.visits} visits. A move is marked ?! when it gave up ${t.inaccuracy} points or more, ? at ${t.mistake} and ?? at ${t.blunder}.`;
}

/** The chapter tree: the game's moves, the graded ones carrying a glyph and a
 *  note. A Go move is one point, so no sidelines or arrows. */
export function goStudyTree(input: {
  rootFen: string;
  moves: readonly string[];
  graded: readonly GoGradedMove[];
  intro: string;
}): { version: 1; rootFen: string; root: StudyNode } {
  const byPly = new Map(input.graded.map((move) => [move.ply, move]));
  const root: StudyNode = { children: [] };
  if (input.intro) root.annotations = { comments: [{ text: input.intro }] };
  let cursor = root;
  input.moves.forEach((uci, i) => {
    const node: StudyNode = { uci, children: [] };
    const graded = byPly.get(i + 1);
    if (graded?.judgment) {
      node.annotations = {
        glyphs: [MOVE_NAG[GLYPH[graded.judgment]]],
        comments: [{ text: goJudgedComment(graded) }],
      };
    }
    cursor.children.push(node);
    cursor = node;
  });
  return { version: 1, rootFen: input.rootFen, root };
}
