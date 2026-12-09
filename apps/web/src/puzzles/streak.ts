import { puzzleAttemptedProps, track } from '../analytics.js';
import { loginHrefForCurrentPage } from '../auth-redirect.js';
import { t } from '../i18n/catalog.js';
import type { PuzzleSolverHandle, PuzzleSolverOptions } from '../puzzles.js';
import {
  type PuzzleDetail,
  type PuzzleMove,
  type PuzzleSession,
  puzzleSolvePrompt,
} from './adapter.js';
import {
  fetchPuzzleDetail,
  type PuzzleAttempt,
  PuzzlePlayDisabledError,
  sendPuzzleQualityEvent,
} from './api.js';
import { puzzleInfoCard } from './queue-panel.js';
import { puzzleBoardAdapter } from './registry.js';
import { puzzleResultChips } from './result-chips.js';
import { signInCta } from './sign-in-cta.js';

type Outcome = 'solved' | 'skipped' | 'failed';
type Run = {
  runId: string;
  score: number;
  best: number | null;
  skipUsed: boolean;
  finished: boolean;
  results: { id: string; outcome: Outcome }[];
  puzzle: PuzzleDetail | null;
  attempt?: PuzzleAttempt;
  // Sent only with the move that ends the run, so the board can play the
  // answer out without a /reveal (which would book a rated reveal).
  solution?: PuzzleMove[];
};

// Lichess /streak shape: opening the page starts a run, with no start screen.
// The left card says what the mode is; the side panel is the streak count; a
// miss keeps the board on the failed puzzle, plays its answer, and turns the
// panel into Game over with the run's puzzles as chips and one New streak
// button. The open run's id is kept for the tab (sessionStorage), so a reload
// or a back/forward that rebuilds the page resumes it instead of starting a
// second one; a run is only created once the page is actually shown, never
// while it is prerendered or sitting in a background tab.
export async function mountPuzzleStreak(
  frame: {
    shell: HTMLElement;
    detail: HTMLElement;
    controls: HTMLElement;
  },
  mountSolver: (
    puzzle: PuzzleDetail,
    opts: Pick<
      PuzzleSolverOptions,
      | 'submitAttempt'
      | 'feedback'
      | 'onAttempt'
      | 'initialAttempt'
      | 'practice'
      | 'quietVisit'
      | 'fast'
    > & { afterRender: (host: HTMLElement) => void },
  ) => PuzzleSolverHandle,
): Promise<void> {
  const { shell, detail, controls } = frame;
  const layout = detail.parentElement!;
  shell.classList.add('puzzle-streak-shell');
  let run: Run | null = null;
  let solver: PuzzleSolverHandle | null = null;
  let current: PuzzleDetail | null = null;
  let terminalSent = false;
  let busy = false;
  // The best before this run, so Game over can say "New best!": the server's
  // best already counts the run in progress.
  let bestAtStart: number | null = null;
  let overFocused = false;
  // The puzzle in play's accepted moves so far, so a board shown again after
  // a review of a past chip picks up where the player left it.
  let progress: { id: string; attempt: Extract<PuzzleAttempt, { ok: true }> } | null = null;
  let reviewToken = 0;

  const request = async (body: Record<string, unknown>): Promise<Run> => {
    const response = await fetch('/api/puzzles/streak', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (response.status === 403) throw new PuzzlePlayDisabledError('play disabled');
    if (!response.ok) throw new Error('Could not continue the run. Try again or start a new run.');
    const next = (await response.json()) as Run;
    rememberSeen(next.results.map((result) => result.id));
    return next;
  };
  const attempted = (outcome: 'failed' | 'skipped' | 'abandoned'): void => {
    if (!current) return;
    track(
      'puzzle_attempted',
      puzzleAttemptedProps({
        puzzleId: current.id,
        variant: current.variant,
        themes: current.themes,
        rated: false,
        mode: 'streak',
        outcome,
        clean: false,
      }),
    );
  };
  const finished = (reason: 'failed' | 'completed' | 'abandoned'): void => {
    if (!run || terminalSent) return;
    terminalSent = true;
    // An ended run is not resumed; an abandoned one (pagehide) still may be.
    if (reason !== 'abandoned') rememberRun(null);
    track('puzzle_mode_finished', {
      mode: 'streak',
      variant: 'xiangqi',
      run_length: run.score,
      skip_used: run.skipUsed,
      reason,
    });
  };

  const gameOver = (): HTMLElement => {
    const panel = document.createElement('section');
    panel.className = 'puzzle-streak-over';
    const title = document.createElement('h2');
    title.className = 'puzzle-streak-over-title';
    title.textContent = t('puzzle.streakFinished');
    const newBest = run!.best !== null && run!.score > 0 && run!.score > (bestAtStart ?? 0);
    const score = streakCount(run!.score, t('puzzle.streakFinal'));
    score.dataset.streakScore = 'true';
    const meta = bestLine(run!, newBest);
    const cta = button(t('puzzle.streakNewRun'), start);
    cta.dataset.puzzleNext = 'true';
    panel.append(title, score, meta, chips(run!.results, null, review), cta);
    return panel;
  };

  const showSummary = (): void => {
    solver?.dispose();
    solver = null;
    const card = document.createElement('div');
    card.className = 'puzzle-streak-card puzzle-left-card';
    card.append(gameOver());
    shell.replaceChildren(card);
    card.querySelector<HTMLElement>('[data-puzzle-next="true"]')?.focus({ preventScroll: true });
  };

  // The left card, in the regular page's card type (Brian, 2026-10-29: "align
  // it with the regular mode left column"): what the mode is in two short
  // lines and a sign-in line for a guest (known once the run answers).
  // The run so far sits under the board, where the trainer keeps
  // this visit's chips. Desktop only: the phone stack hides this column, and
  // the prompt row and Game over carry the count and sign-in there.
  const sideCard = (): { card: HTMLElement; signIn: HTMLElement | null } => {
    const card = document.createElement('section');
    card.className = 'puzzle-left-card puzzle-streak-side';
    const title = document.createElement('h1');
    title.textContent = t('puzzle.streakTitle');
    const rules = document.createElement('p');
    rules.textContent = t('puzzle.streakRules');
    const facts = document.createElement('p');
    facts.className = 'puzzle-streak-meta';
    facts.textContent = t('puzzle.streakFacts');
    card.append(title, rules, facts);
    const signIn = run && run.best === null ? bestLine(run, false) : null;
    if (signIn) card.append(signIn);
    return { card, signIn };
  };

  // A past chip, during the run or after it, opens an unrated review here
  // instead of leaving the run (Storm's results do the same). The back button
  // returns to the puzzle in play, or to Game over once the run has ended.
  const review = async (id: string): Promise<void> => {
    if (!run || busy) return;
    const token = ++reviewToken;
    const ended = run.finished;
    solver?.dispose();
    solver = null;
    shell.replaceChildren(layout);
    controls.replaceChildren(sideCard().card);
    const header = document.createElement('div');
    header.className = 'puzzle-storm-review puzzle-streak-review';
    const title = document.createElement('h2');
    title.textContent = t('puzzle.stormReview');
    const back = button(t(ended ? 'puzzle.stormBack' : 'puzzle.streakBackToRun'), () => {
      ++reviewToken;
      if (ended) showSummary();
      else showBoard(true);
    });
    back.dataset.streakBack = 'true';
    header.append(title, back);
    detail.replaceChildren(header);
    const puzzle = await fetchPuzzleDetail(id).catch(() => null);
    if (token !== reviewToken || !shell.isConnected) return;
    if (!puzzle) {
      const message = document.createElement('p');
      message.className = 'puzzles-status';
      message.textContent = t('puzzle.notFound');
      header.append(message);
      return;
    }
    // A practice board: attempts, hints and reveals go out unrated and without
    // a quality id, and its view is not counted.
    solver = mountSolver(puzzle, {
      practice: true,
      fast: true,
      afterRender: (host) => {
        host.querySelector('.puzzle-trainer-panel')?.prepend(header);
        const panel = host.querySelector('.puzzle-board-panel');
        panel?.querySelector('.puzzle-streak-run-chips')?.remove();
        const row = chips(run!.results, ended ? null : (run!.puzzle?.id ?? null), review, id);
        row.classList.add('puzzle-session-chips', 'puzzle-streak-run-chips');
        panel?.append(row);
      },
    });
  };

  // `resume`: the puzzle in play shown again after a review, with its moves so
  // far and no second view counted.
  const showBoard = (resume = false): void => {
    solver?.dispose();
    if (!run?.puzzle) {
      showSummary();
      return;
    }
    if (!resume || progress?.id !== run.puzzle.id) progress = null;
    // Back from a review onto the same puzzle: its view was already counted.
    const seen = resume && current?.id === run.puzzle.id;
    current = run.puzzle;
    overFocused = false;
    shell.replaceChildren(layout);
    const { card, signIn } = sideCard();
    // The regular page's puzzle info card on top, as on Lichess's streak: the
    // rating stays hidden until the run is over.
    let info = streakInfoCard(current, false);
    controls.replaceChildren(info, card);
    const paintProgress = (): void => {
      // Game over carries its own sign-in line and chips.
      if (run!.finished) detail.querySelector('.puzzle-streak-run-chips')?.remove();
      if (signIn) signIn.hidden = run!.finished;
      if (run!.finished && info.dataset.revealed !== 'true') {
        const revealed = streakInfoCard(current!, true);
        info.replaceWith(revealed);
        info = revealed;
      }
    };
    paintProgress();
    solver = mountSolver(current, {
      ...(seen ? { quietVisit: true } : {}),
      ...(seen && progress ? { initialAttempt: progress.attempt } : {}),
      submitAttempt: async (id, moves, qualitySessionId) => {
        run = await request({
          action: 'move',
          runId: run!.runId,
          puzzleId: id,
          move: moves.at(-1),
          qualitySessionId,
        });
        if (!run.attempt) throw new Error('Missing attempt');
        progress = run.attempt.ok && !run.attempt.complete ? { id, attempt: run.attempt } : null;
        return {
          attempt: run.attempt,
          rating: null,
          ...(run.solution ? { solution: run.solution } : {}),
        };
      },
      feedback: (session) => {
        paintProgress();
        if (run!.finished) {
          // Hand focus to New streak once, not to the heading.
          if (!overFocused) {
            overFocused = true;
            session.focusNext = true;
          }
          return gameOver();
        }
        // The regular page's prompt (the side's general, "Black to move" over
        // "Find the best move."), with the run's count, the guest's sign-in
        // line and Skip beside it instead of a big count block on its own.
        const kind = session.solved ? 'good' : session.feedback.kind;
        const panel = document.createElement('div');
        panel.className = `puzzle-feedback puzzle-feedback--${kind} puzzle-streak-feedback`;
        panel.setAttribute('aria-busy', String(session.submitting));
        const icon = document.createElement('span');
        icon.className = 'puzzle-feedback-icon';
        icon.innerHTML = puzzleBoardAdapter(current!.variant).sideIconSvg(current!);
        icon.setAttribute('aria-hidden', 'true');
        const copy = document.createElement('div');
        copy.className = 'puzzle-feedback-copy';
        const title = document.createElement('h2');
        title.className = 'puzzle-feedback-title';
        title.textContent = streakPromptTitle(session, current!);
        const prompt = document.createElement('span');
        prompt.className = 'puzzle-feedback-body';
        prompt.textContent = session.feedback.text;
        const tally = document.createElement('div');
        tally.className = 'puzzle-streak-tally';
        tally.append(streakCount(run!.score, t('puzzle.streakCount')), bestLine(run!, false, true));
        const actions = document.createElement('div');
        actions.className = 'puzzle-assist-row';
        if (session.solved) {
          const next = button(t('puzzle.nextPuzzle'), () => showBoard());
          next.dataset.puzzleNext = 'true';
          actions.append(next);
        } else {
          const skip = quietButton(
            t(run!.skipUsed ? 'puzzle.streakSkipUsed' : 'puzzle.streakSkip'),
            async () => {
              if (busy || session.submitting || run!.skipUsed) return;
              busy = true;
              skip.disabled = true;
              try {
                run = await request({ action: 'skip', runId: run!.runId, puzzleId: current!.id });
                attempted('skipped');
                void sendPuzzleQualityEvent(current!.id, session.qualitySessionId, 'abandon').catch(
                  () => {},
                );
                if (run.finished) {
                  finished('completed');
                  solver?.end();
                } else showBoard();
              } catch (error) {
                prompt.textContent = errorText(error);
                skip.disabled = false;
                actions.append(button(t('puzzle.streakNewRun'), start));
              } finally {
                busy = false;
              }
            },
          );
          skip.className = 'puzzle-streak-skip';
          skip.dataset.streakSkip = 'true';
          skip.disabled = session.submitting || run!.skipUsed;
          actions.append(skip);
          // A check that failed in transit leaves the run open: offer a fresh
          // one beside the retry.
          if (session.feedback.kind === 'bad') {
            actions.append(quietButton(t('puzzle.streakNewRun'), start));
          }
        }
        copy.append(title, prompt, tally, actions);
        panel.append(icon, copy);
        return panel;
      },
      // The run so far, with the puzzle in play as the last chip, in the
      // trainer's chip row under the board (the phone's last row).
      afterRender: (host) => {
        const panel = host.querySelector('.puzzle-board-panel');
        if (!panel || run!.finished) return;
        panel.querySelector('.puzzle-streak-run-chips')?.remove();
        const row = chips(run!.results, current!.id, review);
        row.classList.add('puzzle-session-chips', 'puzzle-streak-run-chips');
        panel.append(row);
      },
      onAttempt: (attempt) => {
        if (!attempt.ok) attempted('failed');
        if (run!.finished) finished(attempt.ok ? 'completed' : 'failed');
      },
    });
  };

  async function start(event?: Event): Promise<void> {
    if (busy) return;
    busy = true;
    const control = event?.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null;
    if (control) control.disabled = true;
    try {
      const recent = seenPuzzleIds();
      const nextRun = await request({ action: 'start', ...(recent.length ? { recent } : {}) });
      if (run && !run.finished) finished('abandoned');
      run = nextRun;
      bestAtStart = run.best;
      terminalSent = false;
      rememberRun(run.finished ? null : { runId: run.runId, bestAtStart });
      track('puzzle_mode_started', { mode: 'streak', variant: 'xiangqi' });
      if (run.finished) {
        finished('completed');
        showSummary();
      } else showBoard();
    } catch (error) {
      showStartError(errorText(error));
      if (control) control.disabled = false;
    } finally {
      busy = false;
    }
  }

  // A start that failed: before the first run the message and a retry sit in
  // the waiting board's side panel (shown on the phone too); after a run, by
  // the New streak button that was pressed.
  const showStartError = (text: string): void => {
    shell.querySelector('[data-streak-alert]')?.remove();
    const message = document.createElement('p');
    message.setAttribute('role', 'alert');
    message.dataset.streakAlert = 'true';
    message.className = 'puzzles-status';
    message.textContent = text;
    const pending = detail.querySelector<HTMLElement>(
      '.puzzle-board-panel--pending .puzzle-side-panel',
    );
    if (pending) {
      const retry = button(t('puzzle.streakNewRun'), start);
      pending.replaceChildren(message, retry);
      return;
    }
    const over = shell.querySelector('.puzzle-streak-over');
    (over ?? controls.querySelector('.puzzle-streak-side') ?? shell).append(message);
  };

  // Resume the tab's open run if the server still has it open for this
  // player; otherwise start one.
  const begin = async (): Promise<void> => {
    const saved = rememberedRun();
    if (saved) {
      busy = true;
      try {
        const resumed = await request({ action: 'resume', runId: saved.runId });
        if (!resumed.finished && resumed.puzzle) {
          run = resumed;
          bestAtStart = saved.bestAtStart;
          terminalSent = false;
          showBoard();
          return;
        }
      } catch {
        // Gone, ended, or another account's: start fresh.
      } finally {
        busy = false;
      }
      rememberRun(null);
    }
    await start();
  };

  // The run layout from the first paint: the left card over the waiting board.
  shell.replaceChildren(layout);
  controls.replaceChildren(sideCard().card);
  window.addEventListener('pagehide', (event) => {
    // A page kept in the back/forward cache comes back with the run in play.
    if (event.persisted || !run || run.finished || terminalSent) return;
    if (current && !run.results.some((r) => r.id === current!.id)) attempted('abandoned');
    finished('abandoned');
  });
  void whenShown().then(begin);
}

const RUN_STORAGE_KEY = 'mistboard:puzzles:streak-run';
// The puzzles met in recent runs, oldest first, sent with a start so a new
// run draws others. The server reads an account's own runs; this covers guests.
const SEEN_STORAGE_KEY = 'mistboard:puzzles:streak-seen';
const SEEN_LIMIT = 120;

function seenPuzzleIds(): string[] {
  try {
    const value = JSON.parse(window.localStorage?.getItem(SEEN_STORAGE_KEY) ?? '[]') as unknown;
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function rememberSeen(ids: readonly string[]): void {
  if (!ids.length) return;
  const seen = seenPuzzleIds();
  const fresh = ids.filter((id) => !seen.includes(id));
  if (!fresh.length) return;
  try {
    window.localStorage?.setItem(
      SEEN_STORAGE_KEY,
      JSON.stringify([...seen, ...fresh].slice(-SEEN_LIMIT)),
    );
  } catch {
    // Storage blocked: the server still shuffles each run.
  }
}
type RememberedRun = { runId: string; bestAtStart: number | null };

function rememberedRun(): RememberedRun | null {
  try {
    const raw = window.sessionStorage?.getItem(RUN_STORAGE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<RememberedRun>;
    if (typeof value.runId !== 'string') return null;
    return {
      runId: value.runId,
      bestAtStart: typeof value.bestAtStart === 'number' ? value.bestAtStart : null,
    };
  } catch {
    return null;
  }
}

function rememberRun(value: RememberedRun | null): void {
  try {
    if (value) window.sessionStorage?.setItem(RUN_STORAGE_KEY, JSON.stringify(value));
    else window.sessionStorage?.removeItem(RUN_STORAGE_KEY);
  } catch {
    // Storage blocked: a reload then starts a new run, as before.
  }
}

// Resolves once the page is in front of someone: not while it is prerendered
// (a speculative load that may never show) or opened in a background tab.
function whenShown(): Promise<void> {
  const shown = (): boolean =>
    !(document as Document & { prerendering?: boolean }).prerendering &&
    document.visibilityState !== 'hidden';
  if (shown()) return Promise.resolve();
  return new Promise((resolve) => {
    const check = (): void => {
      if (!shown()) return;
      document.removeEventListener('prerenderingchange', check);
      document.removeEventListener('visibilitychange', check);
      resolve();
    };
    document.addEventListener('prerenderingchange', check);
    document.addEventListener('visibilitychange', check);
  });
}

function streakInfoCard(puzzle: PuzzleDetail, over: boolean): HTMLElement {
  const card = puzzleInfoCard(puzzle, {
    rating: over ? puzzle.rating : null,
    status: null,
    goalRevealed: over,
  });
  if (over) card.dataset.revealed = 'true';
  return card;
}

// The prompt's title: a solve reads Correct!, an unsolved puzzle names the side
// to move, as on the regular page (detail-panels feedbackTitle).
function streakPromptTitle(session: PuzzleSession, puzzle: PuzzleDetail): string {
  if (session.solved) return t('puzzle.streakCorrect');
  switch (session.feedback.kind) {
    case 'good':
      return t('puzzle.statusCorrect');
    case 'bad':
      return t('puzzle.statusTryAgain');
    case 'pending':
      return t('puzzle.statusChecking');
    case 'neutral':
      return puzzleSolvePrompt(puzzle);
  }
}

// The streak as a big number over its label.
function streakCount(score: number, label: string): HTMLElement {
  const block = document.createElement('div');
  block.className = 'puzzle-streak-count';
  const value = document.createElement('strong');
  value.textContent = String(score);
  const caption = document.createElement('span');
  caption.textContent = label;
  block.append(value, caption);
  return block;
}

// Best for a signed-in player ("New best!" when this run beat it); a quiet
// sign-in line for a guest, whose best is not kept.
function bestLine(run: Run, newBest: boolean, short = false): HTMLElement {
  if (run.best === null && !short) {
    return signInCta(t('puzzle.streakSignInBest'), 'puzzle-streak-signin');
  }
  if (run.best === null) {
    const link = document.createElement('a');
    link.className = 'puzzle-streak-meta puzzle-streak-signin';
    link.href = loginHrefForCurrentPage();
    link.textContent = t(short ? 'puzzle.streakSignInShort' : 'puzzle.streakSignInBest');
    if (short) link.title = t('puzzle.streakSignInBest');
    return link;
  }
  const line = document.createElement('p');
  line.className = newBest ? 'puzzle-streak-meta puzzle-streak-new-best' : 'puzzle-streak-meta';
  line.textContent = newBest
    ? t('puzzle.streakNewBest')
    : t('puzzle.streakBest', { best: run.best });
  return line;
}

// One small numbered chip per puzzle in the run; `currentId` adds the puzzle in
// play as an empty last slot. A chip opens its review on this page (`onPick`);
// its href stays the puzzle's own page for a new tab. `selectedId`: the
// puzzle under review, ringed.
function chips(
  results: Run['results'],
  currentId: string | null,
  onPick: (id: string) => void,
  selectedId: string | null = null,
): HTMLElement {
  return puzzleResultChips(results, currentId, {
    label: t('puzzle.streakReview'),
    text: 'index',
    onPick,
    selectedId,
  });
}

function errorText(error: unknown): string {
  return error instanceof PuzzlePlayDisabledError
    ? t('puzzle.streakPlayDisabled')
    : t('puzzle.streakContinueFailed');
}
function button(label: string, action: (event: Event) => void | Promise<void>): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'puzzle-continue-button';
  el.textContent = label;
  el.addEventListener('click', (event) => {
    void action(event);
  });
  return el;
}
function quietButton(label: string, action: () => void | Promise<void>): HTMLButtonElement {
  const el = button(label, action);
  el.className = 'puzzle-feedback-skip';
  return el;
}
