import { puzzleShortCode } from '@mistboard/game';
import { t } from '../i18n/catalog.js';

// `recovered`: solved after a wrong move or a hint. Client-side history only:
// the server still books that attempt as failed for the rating.
export type PuzzleChipOutcome = 'solved' | 'recovered' | 'skipped' | 'failed';
export type PuzzleChipResult = { id: string; outcome: PuzzleChipOutcome };
// The puzzle in play before it has a result: untouched, a mistake made (it can
// still be solved), or failed for good (the solution was shown).
export type PuzzleChipCurrentState = 'pending' | 'mistake' | 'failed';

const OUTCOME_KEYS = {
  solved: 'puzzle.streakOutcomeSolved',
  recovered: 'puzzle.streakOutcomeRecovered',
  skipped: 'puzzle.streakOutcomeSkipped',
  failed: 'puzzle.streakOutcomeFailed',
} as const;

const CURRENT_KEYS = {
  pending: 'puzzle.sessionCurrent',
  mistake: 'puzzle.sessionCurrentMistake',
  failed: 'puzzle.sessionCurrentFailed',
} as const;

export function puzzleChipOutcomeLabel(outcome: PuzzleChipOutcome): string {
  return t(OUTCOME_KEYS[outcome]);
}

export type PuzzleResultChipsOptions = {
  /** The nav's accessible name. */
  label: string;
  /** What a chip reads: its place in the list (Puzzle Streak) or the
   *  outcome's mark, ✓, ✗ or – (the regular page's session row). */
  text: 'index' | 'mark';
  /** Extra class on the nav, for placement. */
  className?: string;
  /** A click on a past chip. Absent = a plain link to the puzzle's page. */
  onPick?: (id: string) => void;
  /** How the puzzle in play stands while it has no result. Default pending. */
  currentState?: PuzzleChipCurrentState;
  /** The puzzle on the board when it is not `currentId`: a past chip opened
   *  again to practise. It carries the selection ring instead. */
  selectedId?: string | null;
  /** Return from a practised puzzle to the one in play. When set and a past
   *  puzzle is selected, the row leads with a Back to current button and the
   *  current slot becomes a button too. */
  onCurrent?: () => void;
};

const MARKS: Record<PuzzleChipOutcome, string> = {
  solved: '✓',
  recovered: '✓',
  failed: '✗',
  skipped: '–',
};

// One small chip per puzzle played, each a link to that puzzle's own page:
// solved green ✓, solved after a mistake amber ✓, failed red ✗, skipped a muted
// dashed –. `currentId` adds the puzzle in play as an empty last slot with a
// blue inset border (amber after a mistake, red once failed) while it has no
// result. The chip of the puzzle on the board carries an inset ring, drawn
// inside the chip so a scrolling row cannot clip it. Shared by Puzzle Streak's
// run, Storm's results and the regular page's session row, so all read the same.
export function puzzleResultChips(
  results: readonly PuzzleChipResult[],
  currentId: string | null,
  options: PuzzleResultChipsOptions,
): HTMLElement {
  const nav = document.createElement('nav');
  nav.className = options.className
    ? `puzzle-streak-chips ${options.className}`
    : 'puzzle-streak-chips';
  nav.setAttribute('aria-label', options.label);
  const onBoard = options.selectedId ?? currentId;
  const practising = onBoard !== null && onBoard !== currentId;
  const onCurrent = practising ? options.onCurrent : undefined;
  if (onCurrent) {
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'puzzle-session-back';
    back.dataset.puzzleBackToCurrent = 'true';
    back.textContent = t('puzzle.backToCurrent');
    back.title = t('puzzle.practiceAttempt');
    back.addEventListener('click', onCurrent);
    nav.append(back);
  }
  results.forEach((result, index) => {
    const chip = document.createElement('a');
    chip.className = `puzzle-streak-chip puzzle-streak-chip--${result.outcome}`;
    chip.dataset.outcome = result.outcome;
    chip.href = `/puzzles/${encodeURIComponent(result.id)}`;
    const text = options.text === 'index' ? String(index + 1) : MARKS[result.outcome];
    chip.textContent = text;
    const label = t('puzzle.streakResult', {
      code: puzzleShortCode(result.id),
      outcome: puzzleChipOutcomeLabel(result.outcome),
    });
    chip.title = label;
    chip.setAttribute('aria-label', label);
    if (result.id === onBoard) {
      chip.setAttribute('aria-current', 'step');
      chip.classList.add('puzzle-streak-chip--selected');
    }
    const onPick = options.onPick;
    if (onPick) {
      chip.addEventListener('click', (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        onPick(result.id);
      });
    }
    nav.append(chip);
  });
  if (currentId && !results.some((r) => r.id === currentId)) {
    const state = options.currentState ?? 'pending';
    const chip = document.createElement(onCurrent ? 'button' : 'span');
    chip.className = 'puzzle-streak-chip puzzle-streak-chip--current';
    chip.dataset.currentState = state;
    if (chip instanceof HTMLButtonElement) {
      chip.type = 'button';
      chip.addEventListener('click', () => onCurrent?.());
    }
    if (!practising) chip.setAttribute('aria-current', 'step');
    // Empty on every surface: the slot is the inset ring, the name is its label.
    chip.setAttribute('aria-label', t(CURRENT_KEYS[state]));
    chip.title = t(CURRENT_KEYS[state]);
    nav.append(chip);
  }
  return nav;
}
