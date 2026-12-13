/**
 * The trainer's feedback panels: the neutral/correct/try-again feedback card
 * with its assist row (hint / view solution / skip), and the terminal Success
 * and Solution panels with the next-puzzle CTA + thumb vote.
 */

import {
  getStandardXiangqiLegalMoves,
  standardXiangqiEngineFen,
  XIANGQI_SPEC_ID,
  type XiangqiGameState,
} from '@mistboard/game';
import { track } from '../analytics.js';
import { t } from '../i18n/catalog.js';
import { deviceIdForBrowser } from '../live-state.js';
import { practicePositionHref } from '../practice-position-params.js';
import { buildUiIcon } from '../ui-icon.js';
import {
  colorLabel,
  isPuzzleComplete,
  isSessionSolved,
  type PuzzleNavigation,
  type PuzzleSession,
  type PuzzleState,
  puzzleGoalLabel,
  puzzleSolvePrompt,
} from './adapter.js';
import { puzzleBoardAdapter } from './registry.js';

// The hint / view-solution actions live in the core (they drive the session
// state machine + server round-trips); the panel gets them as callbacks.
export type PuzzleAssistHooks = {
  onHint: () => void;
  onReveal: () => void;
  onVote: (vote: 'up' | 'down' | null) => void;
};

export function feedbackPanel(
  session: PuzzleSession,
  navigation: PuzzleNavigation,
  renderSession: () => void,
  assist: PuzzleAssistHooks,
  _displayState: PuzzleState,
): HTMLElement {
  // Revealed first: a played-out mate line finishes the board, which would
  // otherwise read as solved and show "Success!" for a give-up.
  if (session.revealed) return revealedPanel(session, navigation, renderSession, assist);
  if (isSessionSolved(session)) return solvedPanel(session, navigation, renderSession, assist);

  const panel = document.createElement('div');
  panel.className = `puzzle-feedback puzzle-feedback--${session.feedback.kind}`;
  const icon = document.createElement('span');
  icon.className = 'puzzle-feedback-icon';
  // The general (xiangqi "king") of the side to move, rendered in the user's
  // chosen piece set — the icon matches the board's variant + skin.
  icon.innerHTML = puzzleBoardAdapter(session.puzzle.variant).sideIconSvg(session.puzzle);
  icon.setAttribute('aria-hidden', 'true');
  const copy = document.createElement('div');
  copy.className = 'puzzle-feedback-copy';
  const title = document.createElement('h2');
  title.className = 'puzzle-feedback-title';
  title.textContent = feedbackTitle(session);
  const body = document.createElement('span');
  body.className = 'puzzle-feedback-body';
  body.textContent =
    session.feedback.kind === 'neutral' &&
    session.puzzle.goal.type === 'checkmate' &&
    session.selectedSquare === null
      ? t('puzzle.toMove', { color: colorLabel(session.puzzle.sideToMove) })
      : session.feedback.text;
  copy.append(title, body, assistRow(session, navigation, assist));
  panel.append(icon, copy);
  return panel;
}

// Persistent escape hatches while a puzzle is unsolved. Hint + view-solution are
// always available (they double as give-up; using either books a failed attempt
// server-side). The advance-to-next CTA appears only once the puzzle is failed,
// and — because it keys on session.failed, not the transient feedback kind — it
// survives the piece-select feedback reset (so a retry can't hide the way out).
function assistRow(
  session: PuzzleSession,
  navigation: PuzzleNavigation,
  assist: PuzzleAssistHooks,
): HTMLElement {
  const row = document.createElement('div');
  row.className = 'puzzle-assist-row';

  const hint = document.createElement('button');
  hint.type = 'button';
  hint.className = 'puzzle-feedback-skip puzzle-assist-hint';
  hint.dataset.puzzleHint = 'true';
  hint.textContent = t('puzzle.getHint');
  hint.disabled = session.submitting;
  hint.addEventListener('click', assist.onHint);

  const solution = document.createElement('button');
  solution.type = 'button';
  solution.className = 'puzzle-feedback-skip puzzle-assist-solution';
  solution.dataset.puzzleReveal = 'true';
  solution.textContent = t('puzzle.viewSolution');
  solution.disabled = session.submitting;
  solution.addEventListener('click', assist.onReveal);

  row.append(hint, solution);

  if (session.failed && navigation.hasNext) {
    const skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'puzzle-feedback-skip puzzle-assist-next';
    skip.dataset.puzzleSkip = 'true';
    skip.textContent = t('puzzle.skipToNext');
    skip.addEventListener('click', navigation.goNext);
    row.append(skip);
  }
  return row;
}

// Shown after "View solution": the answer has been played out and the board is a
// locked replay to scrub. Distinct from the solved panel (no "Success!") — a
// reveal counts as a give-up, not a win.
function revealedPanel(
  session: PuzzleSession,
  navigation: PuzzleNavigation,
  renderSession: () => void,
  assist: PuzzleAssistHooks,
): HTMLElement {
  const panel = document.createElement('div');
  panel.className = 'puzzle-solved-panel puzzle-revealed-panel';

  const title = document.createElement('h2');
  title.textContent = t('puzzle.solution');

  const cont = document.createElement('button');
  cont.type = 'button';
  cont.className = 'puzzle-continue-button';
  cont.dataset.puzzleNext = 'true';
  cont.innerHTML = `${ICON_PLAY}<span></span>`;
  (cont.lastElementChild as HTMLElement).textContent = t('puzzle.nextPuzzle');
  cont.setAttribute('aria-label', t('puzzle.nextPuzzle'));
  cont.disabled = !navigation.hasNext;
  cont.addEventListener('click', navigation.goNext);

  panel.append(title, cont);
  panel.append(solvedFeedback(session, renderSession, assist));
  panel.append(puzzleReportControl(session));
  return panel;
}

function solvedPanel(
  session: PuzzleSession,
  navigation: PuzzleNavigation,
  renderSession: () => void,
  assist: PuzzleAssistHooks,
): HTMLElement {
  const panel = document.createElement('div');
  panel.className = 'puzzle-solved-panel';

  const title = document.createElement('h2');
  title.textContent = t('puzzle.success');

  // Prominent primary CTA (lichess-style bar), in Mistboard's own accent. It
  // advances along the visit's rotated queue and is focused on solve (see
  // renderPuzzleDetail) so Enter or Space moves on immediately.
  const cont = document.createElement('button');
  cont.type = 'button';
  cont.className = 'puzzle-continue-button';
  cont.dataset.puzzleNext = 'true';
  cont.innerHTML = `${ICON_PLAY}<span></span>`;
  (cont.lastElementChild as HTMLElement).textContent = t('puzzle.nextPuzzle');
  cont.setAttribute('aria-label', t('puzzle.nextPuzzle'));
  cont.disabled = !navigation.hasNext;
  cont.addEventListener('click', navigation.goNext);

  panel.append(title, cont);
  panel.append(solvedFeedback(session, renderSession, assist));
  panel.append(puzzleReportControl(session));
  return panel;
}

function solvedFeedback(
  session: PuzzleSession,
  renderSession: () => void,
  assist: PuzzleAssistHooks,
): HTMLElement {
  const feedbackRow = document.createElement('div');
  feedbackRow.className = 'puzzle-solved-feedback';
  // Standard xiangqi now gets an inline local-engine analysis panel below (see
  // renderPuzzleDetail), so the old disabled "analysis board" stub is gone.
  const prompt = document.createElement('span');
  prompt.className = 'puzzle-vote-prompt';
  prompt.textContent = session.vote ? t('puzzle.voteThanks') : t('puzzle.votePrompt');
  const votes = document.createElement('div');
  votes.className = 'puzzle-vote-actions';
  votes.append(
    puzzleVoteButton('up', session, renderSession, assist),
    puzzleVoteButton('down', session, renderSession, assist),
  );
  feedbackRow.append(prompt, votes);
  return feedbackRow;
}

export function puzzlePlayPosition(
  session: PuzzleSession,
  displayState: PuzzleState,
): HTMLAnchorElement | null {
  if (!isPuzzleComplete(session)) return null;
  // Use the board's replay-aware state, including steps before a final mate.
  // This practice route only understands standard xiangqi.
  if (session.puzzle.variant !== XIANGQI_SPEC_ID || !session.puzzle.sideToMove) return null;
  const state = displayState as XiangqiGameState;
  if (state.status.type !== 'playing' || getStandardXiangqiLegalMoves(state).length === 0)
    return null;

  const link = document.createElement('a');
  link.className = 'puzzle-play-position';
  link.dataset.puzzlePlayPosition = 'true';
  // A quiet text link under Next puzzle, kept out of the vote row so it does
  // not read as a third rating button.
  link.title = t('lobby.panelTabComputer');
  // The words hide in the phone strip; the label keeps the icon named.
  link.setAttribute('aria-label', link.title);
  const label = document.createElement('span');
  label.textContent = link.title;
  link.append(buildUiIcon('play-engine'), label);
  link.target = '_blank';
  link.rel = 'noopener';
  link.href = practicePositionHref(
    standardXiangqiEngineFen(state),
    'mate',
    session.puzzle.sideToMove,
  );
  const ply = session.viewPly;
  link.addEventListener('click', () => {
    track('puzzle_play_position', {
      puzzle_id: session.puzzle.id,
      outcome: session.revealed ? 'revealed' : session.failed ? 'failed' : 'solved',
      ply,
    });
  });
  return link;
}

// The four reasons the server accepts, each with a one-line hint so the
// choice explains itself without a dropdown.
const REPORT_REASONS = [
  ['wrong-solution', 'puzzle.reportWrongSolution', 'puzzle.reportWrongSolutionHint'],
  ['second-winning-move', 'puzzle.reportSecondMove', 'puzzle.reportSecondMoveHint'],
  ['wrong-theme', 'puzzle.reportWrongTheme', 'puzzle.reportWrongThemeHint'],
  ['other', 'puzzle.reportOther', 'puzzle.reportOtherHint'],
] as const;
/** Same cap as the server's PUZZLE_REPORT_NOTE_MAX. */
const REPORT_NOTE_MAX = 500;
/** How long the dialog's thank-you stays up before it closes itself. */
export const REPORT_THANKS_MS = 1800;
let reportDialogCount = 0;

const reportStates = new WeakMap<
  PuzzleSession,
  {
    pending: boolean;
    sent: boolean;
    reason: string;
    note: string;
    dialog?: HTMLDialogElement;
    trigger?: HTMLButtonElement;
    home?: HTMLElement;
    closeOnNavigation?: () => void;
  }
>();

function puzzleReportControl(session: PuzzleSession): HTMLElement {
  let state = reportStates.get(session);
  if (!state) {
    state = { pending: false, sent: false, reason: 'wrong-solution', note: '' };
    reportStates.set(session, state);
  }
  const reportState = state;
  const details = document.createElement('div');
  details.className = 'puzzle-report';
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'puzzle-report-link';
  link.textContent = reportState.sent ? t('puzzle.reportSent') : t('puzzle.reportProblem');
  details.append(link);
  reportState.trigger = link;
  reportState.home = details;
  if (reportState.sent) {
    // An open thank-you closes itself; it never comes back into the trainer.
    link.disabled = true;
    return details;
  }
  const open = (): void => {
    const dialog = reportState.dialog!;
    // Solution playback rebuilds the trainer. Keep an open form outside that
    // subtree so its focus, pending send and error feedback survive each ply.
    document.body.append(dialog);
    dialog.showModal();
    window.addEventListener('popstate', closeOnNavigation);
  };
  reportState.closeOnNavigation ??= () => reportState.dialog?.close();
  const closeOnNavigation = reportState.closeOnNavigation;
  link.addEventListener('click', open);
  if (reportState.dialog) {
    if (!reportState.dialog.open) details.append(reportState.dialog);
    return details;
  }

  const id = `puzzle-report-${++reportDialogCount}`;
  const dialog = document.createElement('dialog');
  reportState.dialog = dialog;
  dialog.className = 'puzzle-report-dialog';
  dialog.setAttribute('aria-labelledby', `${id}-title`);
  // The sheet carries the padding, so a click that lands on the dialog
  // element itself is a click on the backdrop.
  const sheet = document.createElement('div');
  sheet.className = 'puzzle-report-sheet';
  const heading = document.createElement('h2');
  heading.id = `${id}-title`;
  heading.className = 'puzzle-report-title';
  heading.textContent = t('puzzle.reportProblem');

  const form = document.createElement('form');
  form.className = 'puzzle-report-form';
  const reasons = document.createElement('fieldset');
  reasons.className = 'puzzle-report-reasons';
  const legend = document.createElement('legend');
  legend.className = 'puzzle-report-legend';
  legend.textContent = t('puzzle.reportReasonPrompt');
  reasons.append(legend);
  for (const [value, labelKey, hintKey] of REPORT_REASONS) {
    const choice = document.createElement('label');
    choice.className = 'puzzle-report-choice';
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = `${id}-reason`;
    input.value = value;
    input.checked = reportState.reason === value;
    input.addEventListener('change', () => {
      if (input.checked) reportState.reason = value;
    });
    const text = document.createElement('span');
    text.className = 'puzzle-report-choice-text';
    const name = document.createElement('span');
    name.className = 'puzzle-report-choice-label';
    name.textContent = t(labelKey);
    const hint = document.createElement('span');
    hint.className = 'puzzle-report-choice-hint';
    hint.textContent = t(hintKey);
    text.append(name, hint);
    choice.append(input, text);
    reasons.append(choice);
  }

  const noteField = document.createElement('label');
  noteField.className = 'puzzle-report-note';
  const noteLabel = document.createElement('span');
  noteLabel.className = 'puzzle-report-note-label';
  noteLabel.textContent = t('puzzle.reportNoteLabel');
  const note = document.createElement('textarea');
  note.rows = 2;
  note.maxLength = REPORT_NOTE_MAX;
  note.placeholder = t('puzzle.reportNotePlaceholder');
  note.value = reportState.note;
  note.addEventListener('input', () => {
    reportState.note = note.value;
  });
  noteField.append(noteLabel, note);

  const status = document.createElement('p');
  status.className = 'puzzle-report-error';
  status.setAttribute('role', 'status');

  const actions = document.createElement('div');
  actions.className = 'puzzle-report-actions';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'puzzle-report-cancel';
  close.textContent = t('setup.cancel');
  close.addEventListener('click', () => dialog.close());
  const send = document.createElement('button');
  send.type = 'submit';
  send.className = 'puzzle-report-send';
  send.textContent = reportState.pending ? t('puzzle.reportSending') : t('puzzle.reportSend');
  send.disabled = reportState.pending;
  actions.append(close, send);
  form.append(reasons, noteField, status, actions);

  const done = document.createElement('div');
  done.className = 'puzzle-report-done';
  done.setAttribute('role', 'status');
  done.hidden = true;
  done.innerHTML = ICON_CHECK;
  const thanks = document.createElement('p');
  thanks.textContent = t('puzzle.reportThanks');
  done.append(thanks);

  sheet.append(heading, form, done);
  dialog.append(sheet);

  let thanksTimer: ReturnType<typeof setTimeout> | undefined;
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    clearTimeout(thanksTimer);
    window.removeEventListener('popstate', closeOnNavigation);
    if (!reportState.sent && reportState.home?.isConnected) reportState.home.append(dialog);
    else dialog.remove();
    reportState.trigger?.focus({ preventScroll: true });
  });
  details.append(dialog);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (reportState.pending || reportState.sent) return;
    // The checked radio is the source of truth at send time; the change
    // listener only keeps the state in step for a re-render.
    const checked = form.querySelector<HTMLInputElement>('input[type="radio"]:checked');
    if (checked) reportState.reason = checked.value;
    reportState.pending = true;
    send.disabled = true;
    send.textContent = t('puzzle.reportSending');
    status.textContent = '';
    // Revealing plays the answer over a rejected move. Preserve that actual
    // try, so the report's position and move still explain a second answer.
    const wrong = session.wrongTries?.slice(-1)[0] ?? session.wrongMove;
    const moves = wrong
      ? [...session.solverMoves.slice(0, Math.floor(wrong.ply / 2)), wrong.move]
      : [...session.solverMoves];
    const noteText = reportState.note.trim();
    try {
      const response = await fetch(`/api/puzzles/${encodeURIComponent(session.puzzle.id)}/report`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          reason: reportState.reason,
          deviceId: deviceIdForBrowser() ?? session.qualitySessionId,
          moves,
          ...(noteText ? { note: noteText } : {}),
        }),
      });
      if (!response.ok) throw new Error('report failed');
      reportState.sent = true;
      reportState.trigger!.textContent = t('puzzle.reportSent');
      reportState.trigger!.setAttribute('role', 'status');
      reportState.trigger!.disabled = true;
      // Say thanks in place, then get out of the way.
      form.hidden = true;
      done.hidden = false;
      if (dialog.open) thanksTimer = setTimeout(() => dialog.close(), REPORT_THANKS_MS);
      else dialog.remove();
    } catch {
      status.textContent = t('puzzle.reportFailed');
    } finally {
      reportState.pending = false;
      send.disabled = reportState.sent;
      send.textContent = t('puzzle.reportSend');
    }
  });
  return details;
}

// The thumb vote records a like/dislike and shows in-place feedback (the chosen
// button reads as selected). It deliberately does NOT advance to the next
// puzzle — advancing is the "Next puzzle" CTA's job.
function puzzleVoteButton(
  kind: 'up' | 'down',
  session: PuzzleSession,
  renderSession: () => void,
  assist: PuzzleAssistHooks,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  const selected = session.vote === kind;
  button.className = `puzzle-vote-button puzzle-vote-button--${kind}${
    selected ? ' puzzle-vote-button--selected' : ''
  }`;
  button.setAttribute('aria-label', kind === 'up' ? t('puzzle.voteUp') : t('puzzle.voteDown'));
  button.setAttribute('aria-pressed', selected ? 'true' : 'false');
  button.innerHTML = kind === 'up' ? THUMB_UP_SVG : THUMB_DOWN_SVG;
  button.addEventListener('click', () => {
    // Toggle off if re-clicking the current vote, else set it. Re-render so both
    // buttons reflect the new state (and the prompt updates).
    session.vote = session.vote === kind ? null : kind;
    assist.onVote(session.vote);
    renderSession();
  });
  return button;
}

function feedbackTitle(session: PuzzleSession): string {
  switch (session.feedback.kind) {
    case 'good':
      return isSessionSolved(session) ? t('puzzle.statusSolved') : t('puzzle.statusCorrect');
    case 'bad':
      return t('puzzle.statusTryAgain');
    case 'pending':
      return t('puzzle.statusChecking');
    case 'neutral':
      return session.puzzle.goal.type === 'checkmate'
        ? puzzleGoalLabel(session.puzzle)
        : puzzleSolvePrompt(session.puzzle);
  }
}

const ICON_CHECK =
  '<svg class="puzzle-report-done-icon" viewBox="0 0 24 24" width="40" height="40" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="currentColor"/><path d="m7 12.5 3.2 3.2L17 9" fill="none" stroke="var(--site-on-accent, #fff)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_PLAY =
  '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M5 3.2v9.6L12.5 8z" fill="currentColor"/></svg>';
const THUMB_UP_SVG =
  '<svg viewBox="0 0 64 64" width="76" height="76" aria-hidden="true"><path d="M23 54h-8a4 4 0 0 1-4-4V30a4 4 0 0 1 4-4h8v28Z" fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/><path d="M23 29c7-5 9-15 12-18 2-2 6-1 7 3 1 5-3 10-3 12h10c6 0 9 5 7 10l-5 13c-1 4-5 6-9 6H23V29Z" fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/></svg>';
const THUMB_DOWN_SVG =
  '<svg viewBox="0 0 64 64" width="76" height="76" aria-hidden="true"><path d="M41 10h8a4 4 0 0 1 4 4v20a4 4 0 0 1-4 4h-8V10Z" fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/><path d="M41 35c-7 5-9 15-12 18-2 2-6 1-7-3-1-5 3-10 3-12H15c-6 0-9-5-7-10l5-13c1-4 5-6 9-6h19v26Z" fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/></svg>';
