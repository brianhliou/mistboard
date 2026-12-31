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
    skip.setAttribute('aria-label', t('puzzle.skipToNext'));
    const full = document.createElement('span');
    full.className = 'puzzle-assist-next-label';
    full.textContent = t('puzzle.skipToNext');
    const short = document.createElement('span');
    short.className = 'puzzle-assist-next-label-short';
    short.textContent = t('puzzle.skipToNextShort');
    skip.append(full, short);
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
  panel.append(puzzleReportSlot(session));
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
  panel.append(puzzleReportSlot(session));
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
  // After a thumbs down the reasons sit on the next row; the prompt asks for one.
  prompt.textContent =
    session.vote === 'down' && !reportStateFor(session).sent
      ? t('puzzle.reportReasonPrompt')
      : session.vote
        ? t('puzzle.voteThanks')
        : t('puzzle.votePrompt');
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

/** Where a Report entry sits: in the solved panel (desktop, and lent to the
 *  phone menu), or in the phone's session row under the prompt strip. */
export type PuzzleReportPlacement = 'panel' | 'phone';

type ReportState = {
  pending: boolean;
  sent: boolean;
  reason: string;
  note: string;
  dialog?: ReportDialog;
  /** The placement whose link opened the dialog; focus returns there. */
  openedFrom?: PuzzleReportPlacement;
  /** The latest rendered slot of each placement. A re-render replaces it. */
  slots: Map<PuzzleReportPlacement, HTMLElement>;
  closeOnNavigation?: () => void;
};

type ReportDialog = {
  dialog: HTMLDialogElement;
  form: HTMLFormElement;
  status: HTMLElement;
};

const reportStates = new WeakMap<PuzzleSession, ReportState>();

function reportStateFor(session: PuzzleSession): ReportState {
  let state = reportStates.get(session);
  if (!state) {
    state = { pending: false, sent: false, reason: 'wrong-solution', note: '', slots: new Map() };
    reportStates.set(session, state);
  }
  return state;
}

/** One showing of the report reasons, by how the player got there. */
function trackReportOpened(
  session: PuzzleSession,
  source: 'control' | 'thumbs_down' | 'phone_panel',
): void {
  track('puzzle_report_opened', { puzzle_id: session.puzzle.id, source });
}

/**
 * The Report entry. After a thumbs down it offers the four reasons in place,
 * one tap each, on the row the link holds, so the panel keeps its height; once
 * a report is sent it says so and stays disabled.
 */
export function puzzleReportSlot(
  session: PuzzleSession,
  placement: PuzzleReportPlacement = 'panel',
): HTMLElement {
  const state = reportStateFor(session);
  const slot = document.createElement('div');
  slot.className = 'puzzle-report';
  slot.dataset.reportPlacement = placement;
  state.slots.set(placement, slot);
  fillReportSlot(slot, session, state, placement);
  // The dialog is built with the panel's entry and rests under it while it
  // is closed, as it always did.
  if (placement === 'panel' && !state.sent) {
    state.dialog ??= buildReportDialog(session, state);
    if (!state.dialog.dialog.open) slot.append(state.dialog.dialog);
  }
  return slot;
}

function fillReportSlot(
  slot: HTMLElement,
  session: PuzzleSession,
  state: ReportState,
  placement: PuzzleReportPlacement,
): void {
  const keep = state.dialog && slot.contains(state.dialog.dialog) ? state.dialog.dialog : null;
  slot.replaceChildren();
  slot.classList.toggle('puzzle-report--quick', !state.sent && session.vote === 'down');
  if (!state.sent && session.vote === 'down') {
    slot.append(quickReasons(session, state));
  } else {
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'puzzle-report-link';
    link.textContent = state.sent ? t('puzzle.reportSent') : t('puzzle.reportProblem');
    if (state.sent) {
      // An open thank-you closes itself; it never comes back into the trainer.
      link.disabled = true;
      link.setAttribute('role', 'status');
    } else {
      link.addEventListener('click', () => {
        trackReportOpened(session, placement === 'phone' ? 'phone_panel' : 'control');
        openReportDialog(session, state, placement);
      });
    }
    slot.append(link);
  }
  if (keep && !state.sent) slot.append(keep);
}

function quickReasons(session: PuzzleSession, state: ReportState): HTMLElement {
  const group = document.createElement('div');
  group.className = 'puzzle-report-quick';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', t('puzzle.reportReasonPrompt'));
  for (const [value, labelKey, hintKey] of REPORT_REASONS) {
    const reason = document.createElement('button');
    reason.type = 'button';
    reason.className = 'puzzle-report-quick-reason';
    reason.dataset.reportReason = value;
    reason.textContent = t(labelKey);
    reason.title = t(hintKey);
    reason.disabled = state.pending;
    reason.addEventListener('click', async () => {
      if (state.pending || state.sent) return;
      state.reason = value;
      for (const button of group.querySelectorAll('button')) button.disabled = true;
      const ok = await sendPuzzleReport(session, state);
      if (ok) return;
      for (const button of group.querySelectorAll('button')) button.disabled = false;
      // The dialog carries the failure, the chosen reason and a Send to retry.
      openReportDialog(session, state, 'panel', t('puzzle.reportFailed'));
    });
    group.append(reason);
  }
  return group;
}

/** Repaint every live Report entry for this session (after a send). */
function refreshReportSlots(session: PuzzleSession, state: ReportState): void {
  // Each placement's latest render; a re-render has already replaced the rest.
  for (const [placement, slot] of state.slots) {
    // The vote row's prompt asked for a reason; it has one now.
    const prompt = slot.parentElement?.querySelector('.puzzle-vote-prompt');
    if (prompt && session.vote) prompt.textContent = t('puzzle.voteThanks');
    const link = slot.querySelector<HTMLButtonElement>(':scope > .puzzle-report-link');
    if (!link) {
      fillReportSlot(slot, session, state, placement);
      continue;
    }
    // The link that opened the dialog keeps its node, so focus can rest on it.
    link.textContent = t('puzzle.reportSent');
    link.setAttribute('role', 'status');
    link.disabled = true;
  }
}

function reportSlotLink(
  state: ReportState,
  placement: PuzzleReportPlacement | undefined,
): HTMLButtonElement | null {
  const slot = placement ? state.slots.get(placement) : undefined;
  return slot?.isConnected
    ? slot.querySelector<HTMLButtonElement>(':scope > .puzzle-report-link')
    : null;
}

/**
 * The one report request, shared by the dialog's Send and the one-tap
 * reasons. It carries the reason, the device and the moves the player made,
 * plus the note when there is one; nothing else.
 */
async function sendPuzzleReport(session: PuzzleSession, state: ReportState): Promise<boolean> {
  if (state.pending || state.sent) return state.sent;
  state.pending = true;
  // Revealing plays the answer over a rejected move. Preserve that actual
  // try, so the report's position and move still explain a second answer.
  const wrong = session.wrongTries?.slice(-1)[0] ?? session.wrongMove;
  const moves = wrong
    ? [...session.solverMoves.slice(0, Math.floor(wrong.ply / 2)), wrong.move]
    : [...session.solverMoves];
  const noteText = state.note.trim();
  try {
    const response = await fetch(`/api/puzzles/${encodeURIComponent(session.puzzle.id)}/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        reason: state.reason,
        deviceId: deviceIdForBrowser() ?? session.qualitySessionId,
        moves,
        ...(noteText ? { note: noteText } : {}),
      }),
    });
    if (!response.ok) throw new Error('report failed');
    state.sent = true;
    refreshReportSlots(session, state);
    return true;
  } catch {
    return false;
  } finally {
    state.pending = false;
  }
}

function openReportDialog(
  session: PuzzleSession,
  state: ReportState,
  placement: PuzzleReportPlacement,
  error = '',
): void {
  state.dialog ??= buildReportDialog(session, state);
  const handles = state.dialog;
  state.openedFrom = placement;
  for (const input of handles.form.querySelectorAll<HTMLInputElement>('input[type="radio"]')) {
    input.checked = input.value === state.reason;
  }
  handles.status.textContent = error;
  if (handles.dialog.open) return;
  // Solution playback rebuilds the trainer. Keep an open form outside that
  // subtree so its focus, pending send and error feedback survive each ply.
  document.body.append(handles.dialog);
  handles.dialog.showModal();
  window.addEventListener('popstate', state.closeOnNavigation!);
}

function buildReportDialog(session: PuzzleSession, reportState: ReportState): ReportDialog {
  reportState.closeOnNavigation ??= () => reportState.dialog?.dialog.close();
  const closeOnNavigation = reportState.closeOnNavigation;
  const id = `puzzle-report-${++reportDialogCount}`;
  const dialog = document.createElement('dialog');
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
  send.textContent = t('puzzle.reportSend');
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
    const home = reportState.slots.get('panel');
    if (!reportState.sent && home?.isConnected) home.append(dialog);
    else dialog.remove();
    reportSlotLink(reportState, reportState.openedFrom)?.focus({ preventScroll: true });
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (reportState.pending || reportState.sent) return;
    // The checked radio is the source of truth at send time; the change
    // listener only keeps the state in step for a re-render.
    const checked = form.querySelector<HTMLInputElement>('input[type="radio"]:checked');
    if (checked) reportState.reason = checked.value;
    send.disabled = true;
    send.textContent = t('puzzle.reportSending');
    status.textContent = '';
    const ok = await sendPuzzleReport(session, reportState);
    send.disabled = reportState.sent;
    send.textContent = t('puzzle.reportSend');
    if (!ok) {
      status.textContent = t('puzzle.reportFailed');
      return;
    }
    // Say thanks in place, then get out of the way.
    form.hidden = true;
    done.hidden = false;
    if (dialog.open) thanksTimer = setTimeout(() => dialog.close(), REPORT_THANKS_MS);
    else dialog.remove();
  });
  return { dialog, form, status };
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
    // A thumbs down alone is still a vote; it also shows the report reasons.
    if (session.vote === 'down' && !reportStateFor(session).sent) {
      trackReportOpened(session, 'thumbs_down');
    }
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
