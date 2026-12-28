import { readCachedUser } from '../account-nav.js';
import { track } from '../analytics.js';
import { loginHrefForCurrentPage, registerHrefForCurrentPage } from '../auth-redirect.js';
import { t } from '../i18n/catalog.js';
import { isLikelySignedIn } from '../signed-in-state.js';
import { weeklyEmailOffer } from '../weekly-email.js';
import { importGuestPuzzles, type UserPuzzleRating } from './api.js';
import { puzzleRatingText } from './rating-text.js';
import {
  clearGuestPuzzles,
  dismissRatingPrompt,
  type GuestPuzzle,
  isRatingPromptDismissed,
  loadGuestPuzzles,
  loadWeeklyOfferCount,
  saveWeeklyOfferCount,
} from './storage.js';

// Solves in the last day before the card appears.
export const RATING_PROMPT_MIN_SOLVES = 5;
const PROMPT = 'puzzle-rating';
// The puzzles the card draws, newest on the right.
const CHART_PUZZLES = 5;
// The chart's height never stands for less than this many rating points, so
// near-equal puzzles look near-equal.
const CHART_MIN_SPAN = 200;
const ICON_SOLVED =
  '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 10.5l3 3 6-7"/></svg>';
const ICON_MISSED =
  '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 6l8 8M14 6l-8 8"/></svg>';
// The weekly email line comes after this many solves in one day, once a day, on
// this many days at most.
export const WEEKLY_OFFER_MIN_SOLVES = 3;
export const WEEKLY_OFFER_MAX_DAYS = 3;
// How long the page waits for the import before opening without it.
const IMPORT_WAIT_MS = 4000;

// The appearances already counted: the page rebuilds its panels on every
// render, so one solved puzzle draws the card many times.
const countedAppearances = new Set<string>();

/**
 * The invitation a signed-out player gets once they have solved a few: their
 * last puzzles, higher for harder, leading to the rating they do not have yet. Null when it is not
 * due. `appearance` names the solved puzzle it is drawn under, so
 * `signin_prompt_shown` fires once for it.
 */
export function guestRatingPrompt(appearance: string): HTMLElement | null {
  if (isLikelySignedIn() || isRatingPromptDismissed()) return null;
  const guestPuzzles = loadGuestPuzzles();
  const solves = guestPuzzles.filter((puzzle) => puzzle.solved).length;
  if (solves < RATING_PROMPT_MIN_SOLVES) return null;
  const { slot, card } = ratingCard(t('puzzle.ratingPromptRegister'), guestPuzzles, null);

  const register = document.createElement('a');
  register.className = 'puzzle-rating-prompt-register';
  register.href = registerHrefForCurrentPage(undefined, PROMPT);
  register.textContent = t('puzzle.ratingPromptRegister');
  register.addEventListener('click', () =>
    track('signin_prompt_clicked', { prompt: PROMPT, action: 'register' }),
  );

  const foot = document.createElement('div');
  foot.className = 'puzzle-rating-prompt-foot';
  const have = document.createElement('span');
  const signIn = document.createElement('a');
  signIn.className = 'puzzle-rating-prompt-signin';
  signIn.href = loginHrefForCurrentPage(undefined, PROMPT);
  signIn.textContent = t('nav.signIn');
  signIn.addEventListener('click', () =>
    track('signin_prompt_clicked', { prompt: PROMPT, action: 'signin' }),
  );
  have.append(`${t('puzzle.ratingPromptHaveAccount')} `, signIn);
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'puzzle-rating-prompt-dismiss';
  dismiss.textContent = t('puzzle.ratingPromptDismiss');
  dismiss.addEventListener('click', () => {
    dismissRatingPrompt();
    track('signin_prompt_dismissed', { prompt: PROMPT });
    slot.remove();
  });
  foot.append(have, dismiss);

  card.append(register, foot);
  if (!countedAppearances.has(appearance)) {
    countedAppearances.add(appearance);
    track('signin_prompt_shown', { prompt: PROMPT });
  }
  return slot;
}

/**
 * The signed-in player's line in the same place: the weekly email, for those
 * with a verified address who do not get it and have not turned it away. Kept
 * rare: see WEEKLY_OFFER_MIN_SOLVES. `appearance` names the solved puzzle.
 */
export function weeklyEmailCard(appearance: string): HTMLElement | null {
  const user = isLikelySignedIn() ? readCachedUser() : null;
  if (!user || !weeklyOfferDue(appearance)) return null;
  const offer = weeklyEmailOffer(user, `puzzle:${appearance}`);
  if (!offer) return null;
  if (!countedAppearances.has(appearance)) {
    countedAppearances.add(appearance);
    track('weekly_email_offer', { action: 'shown' });
  }
  const slot = document.createElement('div');
  slot.className = 'puzzle-rating-prompt-slot';
  const card = document.createElement('div');
  card.className = 'puzzle-rating-prompt puzzle-rating-prompt--offer';
  card.append(offer);
  slot.append(card);
  slot.addEventListener('weekly-email-offer-closed', () => slot.remove());
  return slot;
}

// The puzzle the line was drawn under, so a rebuild of the panels keeps it.
let weeklyOfferAppearance: string | null = null;
let lastCountedSolve: string | null = null;

function weeklyOfferDue(appearance: string): boolean {
  if (appearance === weeklyOfferAppearance) return true;
  if (appearance === lastCountedSolve) return false;
  lastCountedSolve = appearance;
  const count = loadWeeklyOfferCount();
  count.solves += 1;
  const due =
    count.solves >= WEEKLY_OFFER_MIN_SOLVES &&
    !count.shownToday &&
    count.shownDays < WEEKLY_OFFER_MAX_DAYS;
  if (due) {
    count.shownToday = true;
    count.shownDays += 1;
    weeklyOfferAppearance = appearance;
  }
  // Without storage it cannot be kept rare, so it is not shown.
  return saveWeeklyOfferCount(count) && due;
}

/**
 * The same card once the account exists, with the rating where the "?" was, at
 * its own height among the puzzles it came from. Before a solve a phone shows
 * the rating nowhere else on this page, so without it a player who registered
 * for one lands back and sees nothing.
 */
export function newRatingCard(
  rating: UserPuzzleRating,
  puzzles: readonly GuestPuzzle[],
): HTMLElement {
  const { slot, card } = ratingCard(t('puzzle.ratingPromptYours'), puzzles, rating);
  card.classList.add('puzzle-rating-prompt--known');
  return slot;
}

function hardestSolve(puzzles: readonly GuestPuzzle[]): number | null {
  const ratings = puzzles.filter((puzzle) => puzzle.solved).map((puzzle) => puzzle.rating);
  return ratings.length > 0 ? Math.max(...ratings) : null;
}

// The slot holds the card's place in the layout; on a phone it has no height,
// so the card never moves the board.
function ratingCard(
  label: string,
  puzzles: readonly GuestPuzzle[],
  rating: UserPuzzleRating | null,
): { slot: HTMLElement; card: HTMLElement } {
  const slot = document.createElement('div');
  slot.className = 'puzzle-rating-prompt-slot';
  const card = document.createElement('section');
  card.className = 'puzzle-rating-prompt';
  card.setAttribute('aria-label', label);
  card.append(ratingChart(puzzles.slice(-CHART_PUZZLES), rating));
  slot.append(card);
  return { slot, card };
}

// Each puzzle is a tick at the height of its rating. The rating is a "?" box
// until there is one, then a badge at the end of a dashed line on that scale.
function ratingChart(
  puzzles: readonly GuestPuzzle[],
  rating: UserPuzzleRating | null,
): HTMLElement {
  const values = puzzles.map((puzzle) => puzzle.rating);
  if (rating) values.push(rating.rating);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = Math.max(high - low, CHART_MIN_SPAN);
  const floor = (low + high - span) / 2;
  const place = (element: HTMLElement, value: number) =>
    element.style.setProperty('--at', ((value - floor) / span).toFixed(3));

  const chart = document.createElement('div');
  chart.className = 'puzzle-rating-chart';
  const plot = document.createElement('div');
  plot.className = 'puzzle-rating-chart-plot';
  const hardest = hardestSolve(puzzles);
  for (const puzzle of puzzles) {
    const column = document.createElement('div');
    column.className = `puzzle-rating-chart-puzzle puzzle-rating-chart-puzzle--${puzzle.solved ? 'solved' : 'missed'}`;
    if (puzzle.solved && puzzle.rating === hardest) {
      column.classList.add('puzzle-rating-chart-puzzle--hardest');
    }
    place(column, puzzle.rating);
    const value = document.createElement('span');
    value.className = 'puzzle-rating-chart-value';
    value.textContent = String(Math.round(puzzle.rating));
    const mark = document.createElement('span');
    mark.className = 'puzzle-rating-chart-mark';
    mark.setAttribute('role', 'img');
    mark.setAttribute(
      'aria-label',
      t(puzzle.solved ? 'puzzle.streakOutcomeSolved' : 'puzzle.streakOutcomeFailed'),
    );
    mark.innerHTML = puzzle.solved ? ICON_SOLVED : ICON_MISSED;
    column.append(value, mark);
    plot.append(column);
  }

  const caption = document.createElement('span');
  caption.className = 'puzzle-rating-chart-caption';
  caption.textContent =
    puzzles.length === 1
      ? t('puzzle.ratingPromptLastOne')
      : t('puzzle.ratingPromptLast', { n: puzzles.length });

  const yours = document.createElement('div');
  yours.className = 'puzzle-rating-chart-yours';
  const number = document.createElement('strong');
  number.textContent = rating ? puzzleRatingText(rating) : '?';
  const label = document.createElement('span');
  label.className = 'puzzle-rating-chart-caption';
  label.textContent = t('puzzle.ratingPromptYours');
  yours.append(number, label);
  if (rating) {
    chart.classList.add('puzzle-rating-chart--known');
    place(chart, rating.rating);
  }
  chart.append(plot, caption, yours);
  return chart;
}

/**
 * Signed in, with puzzles this browser finished as a guest in the last day:
 * have the server count them toward the account. Resolves once that is done,
 * failed, or has taken too long, so a caller can read the rating after it and
 * the page always opens. `onImported` runs when puzzles were counted, with this
 * browser's list of them; `late` says the wait had already ended.
 */
export async function bringGuestPuzzles(
  onImported: (puzzles: readonly GuestPuzzle[], late: boolean) => void,
): Promise<void> {
  const guestPuzzles = loadGuestPuzzles();
  if (!isLikelySignedIn() || guestPuzzles.length === 0) return;
  let waiting = true;
  const imported = importGuestPuzzles().then((result) => {
    // No answer keeps the list, so the next visit asks again.
    if (!result) return;
    clearGuestPuzzles();
    if (result.solved + result.missed === 0) return;
    track('guest_puzzles_imported', { solved: result.solved, missed: result.missed });
    onImported(guestPuzzles, !waiting);
  });
  await Promise.race([
    imported,
    new Promise<void>((resolve) => window.setTimeout(resolve, IMPORT_WAIT_MS)),
  ]);
  waiting = false;
}
