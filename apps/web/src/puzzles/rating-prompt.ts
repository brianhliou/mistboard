import { track } from '../analytics.js';
import { loginHrefForCurrentPage, registerHrefForCurrentPage } from '../auth-redirect.js';
import { t } from '../i18n/catalog.js';
import { isLikelySignedIn } from '../signed-in-state.js';
import { importGuestPuzzles } from './api.js';
import {
  clearGuestPuzzles,
  dismissRatingPrompt,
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
  const solved = loadGuestPuzzles().filter((puzzle) => puzzle.solved);
  if (solved.length < RATING_PROMPT_MIN_SOLVES) return null;
  const hardest = Math.max(...solved.map((puzzle) => puzzle.rating));

  // The slot holds the card's place in the layout; on a phone it has no height,
  // so the card never moves the board.
  const slot = document.createElement('div');
  slot.className = 'puzzle-rating-prompt-slot';
  const card = document.createElement('section');
  card.className = 'puzzle-rating-prompt';
  card.setAttribute('aria-label', t('puzzle.ratingPromptRegister'));

  const tiles = document.createElement('div');
  tiles.className = 'puzzle-rating-prompt-tiles';
  tiles.append(
    tile(String(Math.round(hardest)), t('puzzle.ratingPromptHardest')),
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

  card.append(tiles, register, foot);
  slot.append(card);
  if (!countedAppearances.has(appearance)) {
    countedAppearances.add(appearance);
    track('signin_prompt_shown', { prompt: PROMPT });
  }
  return slot;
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
 * the page always opens. `onLate` runs if puzzles land after the wait ended.
 */
export async function bringGuestPuzzles(onLate: () => void): Promise<void> {
  if (!isLikelySignedIn() || loadGuestPuzzles().length === 0) return;
  let waiting = true;
  const imported = importGuestPuzzles().then((result) => {
    // No answer keeps the list, so the next visit asks again.
    if (!result) return;
    clearGuestPuzzles();
    if (result.solved + result.missed === 0) return;
    track('guest_puzzles_imported', { solved: result.solved, missed: result.missed });
    if (!waiting) onLate();
  });
  await Promise.race([
    imported,
    new Promise<void>((resolve) => window.setTimeout(resolve, IMPORT_WAIT_MS)),
  ]);
  waiting = false;
}
