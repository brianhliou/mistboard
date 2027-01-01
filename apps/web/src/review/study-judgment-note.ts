// The note a study prints under a move.
//
// Two kinds of text share a node's comment field: an author's own prose, and the
// sentence our analysis writes on a judged move ("inaccuracy: 6.0 win% given up,
// eval +4.01 after. The engine wanted the line in the sibling branch."). The
// second is a record, not something to read twenty times in one game, so it is
// shown the way a game review shows the same fact: the grade, the better move,
// and the grade's colour over the line that follows it.
import { type MoveJudgment, parseJudgmentComment } from '@mistboard/game';
import { displayComment } from '../study-i18n.js';
import { adviceJudgment, bestMoveQuote } from './move-advice-text.js';

type StudyComment = { text?: string; i18n?: Record<string, string> };

/** The part of a tree node this reads. */
export interface StudyNoteNode {
  readonly label: string;
  readonly parent: { readonly children: readonly StudyNoteNode[] } | null;
  readonly annotations?: { comments?: readonly StudyComment[] } | null;
}

export interface StudyMoveNote {
  text: string;
  /** Set for a machine-written grade, absent for an author's prose. */
  judgment?: Exclude<MoveJudgment, null>;
}

export function studyMoveNote(node: StudyNoteNode): StudyMoveNote | null {
  const comment = node.annotations?.comments?.[0];
  const text = displayComment(comment)?.trim();
  if (!text) return null;
  // Parsed from the stored English, never the reader's translation: the sentence
  // is recognised by its exact shape.
  const machine = comment?.text ? parseJudgmentComment(comment.text) : null;
  if (!machine) return { text };
  const judgment = machine.judgment as Exclude<MoveJudgment, null>;
  // The engine's line is the first other move from the same position. Only a
  // sentence that says a line exists may name one: a reader's own try is not it.
  const siblings = node.parent?.children ?? [];
  const best =
    machine.hasLine && siblings[0] === node
      ? siblings.find((sibling) => sibling !== node)?.label
      : undefined;
  return { text: `${adviceJudgment(judgment)}${best ? bestMoveQuote(best) : ''}`, judgment };
}
