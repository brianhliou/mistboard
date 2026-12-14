// The Symbols / Letters switch for move lists (#1425): the stored value, its
// change event and whether a list of a family draws icons now. Kept apart from
// move-piece-icons.ts (the renderer) so the gear and the account sync can read
// and write it without loading the piece art.

import { readDisplayPreferences, writeDisplayPreference } from './display-preferences.js';
import { xiangqiNotationChangedEvent, xiangqiNotationPinned } from './xiangqi-notation.js';

export type MovePieceNotation = 'letters' | 'symbols';

/** Which letter grammar a move list speaks. */
export type MovePieceFamily = 'xiangqi' | 'banqi' | 'chess';

/** Fired on window after the switch changes; move lists relabel on it. */
export const movePieceNotationChangedEvent = 'mistboard:move-piece-notation-changed';

export function isMovePieceNotation(value: unknown): value is MovePieceNotation {
  return value === 'letters' || value === 'symbols';
}

/** The stored switch (display preferences; synced to the account when signed in). */
export function readMovePieceNotation(): MovePieceNotation {
  try {
    return readDisplayPreferences().pieceNotation;
  } catch {
    return 'letters';
  }
}

/** Write the switch and tell open move lists to relabel. */
export function writeMovePieceNotation(value: MovePieceNotation): void {
  writeDisplayPreference('pieceNotation', value);
  applyMovePieceNotationAttribute();
  window.dispatchEvent(new Event(movePieceNotationChangedEvent));
  // Every xiangqi-family list already relabels on the notation event.
  window.dispatchEvent(new Event(xiangqiNotationChangedEvent));
}

/**
 * Whether a list of this family draws icons now. Xiangqi draws them in every
 * notation: the letter of algebraic and WXF, the piece character of Chinese
 * (a label it cannot read confidently stays text). No family draws them under
 * an embed's `?notation=` pin, which asks for a text notation by name.
 */
export function movePieceSymbolsOn(_family: MovePieceFamily): boolean {
  if (readMovePieceNotation() !== 'symbols') return false;
  return !xiangqiNotationPinned();
}

/**
 * The one hook move-list stylesheets read (#1425): `data-piece-notation` on
 * `<html>` switches the move-size tokens in theme.css between Letters and
 * Symbols. Set at boot, after an embed pin, and on every switch change.
 */
export function applyMovePieceNotationAttribute(
  root: HTMLElement | null = typeof document === 'undefined' ? null : document.documentElement,
): void {
  if (!root) return;
  root.dataset.pieceNotation =
    readMovePieceNotation() === 'symbols' && !xiangqiNotationPinned() ? 'symbols' : 'letters';
}

/** The move-list family a game spec may draw as pieces; undefined keeps its
 *  letters. Hidden-information games (fog, dark, jieqi, Fanfanqi, flip
 *  jungle) and games without lettered pieces are left out on purpose. */
export function movePieceFamilyForSpec(
  specId: string | null | undefined,
): MovePieceFamily | undefined {
  switch (specId) {
    case 'xiangqi':
    case 'atomic-xiangqi':
    case 'crazyhouse-xiangqi':
    case 'duck-xiangqi':
    case 'fortress-xiangqi':
      return 'xiangqi';
    case 'banqi':
      return 'banqi';
    case 'chess':
      return 'chess';
    default:
      return undefined;
  }
}

/** Re-run `relabel` whenever the switch changes. Returns the unsubscribe. */
export function onMovePieceNotationChange(relabel: () => void): () => void {
  window.addEventListener(movePieceNotationChangedEvent, relabel);
  return () => window.removeEventListener(movePieceNotationChangedEvent, relabel);
}

/**
 * A signed-in reader's saved choice wins over this browser's, as it does on
 * lichess: applied once the account loads, relabelling any open list.
 */
export function adoptAccountMovePieceNotation(value: unknown): void {
  if (!isMovePieceNotation(value) || value === readMovePieceNotation()) return;
  writeMovePieceNotation(value);
}
