import { track } from '../analytics.js';
import { loginHrefForCurrentPage, registerHrefForCurrentPage } from '../auth-redirect.js';
import { t } from '../i18n/catalog.js';
import { isLikelySignedIn } from '../signed-in-state.js';
import { importGuestPuzzles, type UserPuzzleRating } from './api.js';
import {
  clearGuestPuzzles,
  dismissRatingPrompt,
  type GuestPuzzle,
  isRatingPromptDismissed,
  loadGuestPuzzles,
} from './storage.js';

// Solves in the last day before the card appears.
export const RATING_PROMPT_MIN_SOLVES = 5;
const PROMPT = 'puzzle-rating';
// How long the page waits for the import before opening without it.
const IMPORT_WAIT_MS = 4000;

// The appearances already counted: the page rebuilds its panels on every
// render, so one solved puzzle draws the card many times.
const countedAppearances = new Set<string>();

/**
 * The invitation a signed-out player gets once they have solved a few: their
 * hardest solve beside the rating they do not have yet. Null when it is not
 * due. `appearance` names the solved puzzle it is drawn under, so
 * `signin_prompt_shown` fires once for it.
 */
export function guestRatingPrompt(appearance: string): HTMLElement | null {
  if (isLikelySignedIn() || isRatingPromptDismissed()) return null;
  const guestPuzzles = loadGuestPuzzles();
  const solves = guestPuzzles.filter((puzzle) => puzzle.solved).length;
  if (solves < RATING_PROMPT_MIN_SOLVES) return null;
  const { slot, card } = ratingCard(
    t('puzzle.ratingPromptRegister'),
    hardestSolve(guestPuzzles),
    tile('?', t('puzzle.ratingPromptYours'), 'puzzle-rating-prompt-tile--yours'),
  );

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
 * The same card once the account exists, with the rating where the "?" was.
 * Phones show a rating nowhere else on this page, so without it a player who
 * registered for one lands back and sees nothing.
 */
export function newRatingCard(rating: UserPuzzleRating, hardest: number | null): HTMLElement {
  const { slot, card } = ratingCard(
    t('puzzle.ratingPromptYours'),
    hardest,
    tile(
      `${rating.rating}${rating.provisional ? '?' : ''}`,
      t('puzzle.ratingPromptYours'),
      'puzzle-rating-prompt-tile--known',
    ),
  );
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
  hardest: number | null,
  yours: HTMLElement,
): { slot: HTMLElement; card: HTMLElement } {
  const slot = document.createElement('div');
  slot.className = 'puzzle-rating-prompt-slot';
  const card = document.createElement('section');
  card.className = 'puzzle-rating-prompt';
  card.setAttribute('aria-label', label);
  const tiles = document.createElement('div');
  tiles.className = 'puzzle-rating-prompt-tiles';
  if (hardest !== null) {
    tiles.append(tile(String(Math.round(hardest)), t('puzzle.ratingPromptHardest')));
  }
  tiles.append(yours);
  card.append(tiles);
  slot.append(card);
  return { slot, card };
}

function tile(value: string, label: string, modifier = ''): HTMLElement {
  const box = document.createElement('div');
  box.className = `puzzle-rating-prompt-tile ${modifier}`.trim();
  const number = document.createElement('strong');
  number.textContent = value;
  const caption = document.createElement('span');
  caption.textContent = label;
  box.append(number, caption);
  return box;
}

/**
 * Signed in, with puzzles this browser finished as a guest in the last day:
 * have the server count them toward the account. Resolves once that is done,
 * failed, or has taken too long, so a caller can read the rating after it and
 * the page always opens. `onImported` runs when puzzles were counted, with the
 * hardest one solved; `late` says the wait had already ended.
 */
export async function bringGuestPuzzles(
  onImported: (hardest: number | null, late: boolean) => void,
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
    onImported(hardestSolve(guestPuzzles), !waiting);
  });
  await Promise.race([
    imported,
    new Promise<void>((resolve) => window.setTimeout(resolve, IMPORT_WAIT_MS)),
  ]);
  waiting = false;
}
