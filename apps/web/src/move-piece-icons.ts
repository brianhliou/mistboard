// Symbols or letters in move lists (#1425), lichess's "Piece notation" switch.
//
// With Symbols on, the piece letter at the head of a move label draws as a
// small icon of that piece: the reader's active xiangqi piece set for the
// xiangqi family and banqi, the cburnett figurine for chess (the one chess set
// the site draws). Labels stay strings everywhere; only the cell's DOM changes,
// so copy, PGN and export keep their letters, and the letter stays in the cell
// as visually hidden text so a selection copies "Che3", not an image.
//
// Chinese notation draws its piece character as the disc: 炮二平五 reads
// [disc]二平五, 前马进七 reads 前[disc]进七. Only the character is replaced;
// prefixes and numerals stay text, and a label the grammar below does not
// read with confidence (an ink that contradicts the mover, a stray form) stays
// text whole. The character stays in the cell, clipped, so a copy keeps it.
//
// Hidden information: the icon only ever stands in for a letter the label
// already prints. A label with no letter (a banqi flip whose piece is unknown,
// `f2(?)`, a WXF soldier ordinal `25.4`) is left as it is, so Symbols can
// never show a reader a piece identity Letters would not.

import { PIECE_SVGS } from '@mistboard/board-render';
import type { XiangqiColor, XiangqiPieceRole } from '@mistboard/game';
import { type I18nKey, t } from './i18n/catalog.js';
import { type MovePieceFamily, movePieceSymbolsOn } from './move-piece-notation.js';
import { renderXiangqiPiece } from './xiangqi-pieces.js';

export type { MovePieceFamily } from './move-piece-notation.js';

/** The mover's colour by seat order: 0 moves first (red, white), 1 second. */
export type MovePieceSide = 0 | 1;

type ChessRole = 'king' | 'queen' | 'rook' | 'bishop' | 'knight' | 'pawn';

export type MovePieceSplit = {
  /** Text before the letter (a WXF tandem `+`/`-`), kept as text. */
  before: string;
  letter: string;
  role: XiangqiPieceRole | ChessRole;
  /** Ink: xiangqi and banqi 'red' | 'black', chess 'white' | 'black'. */
  color: XiangqiColor | 'white';
  /** Text after the letter, kept as text. */
  after: string;
};

const XIANGQI_LETTER_ROLE: Record<string, XiangqiPieceRole> = {
  K: 'general',
  A: 'advisor',
  E: 'elephant',
  B: 'elephant',
  H: 'horse',
  N: 'horse',
  R: 'chariot',
  C: 'cannon',
  P: 'soldier',
};

const BANQI_LETTER_ROLE: Record<string, XiangqiPieceRole> = {
  G: 'general',
  A: 'advisor',
  E: 'elephant',
  R: 'chariot',
  H: 'horse',
  C: 'cannon',
  S: 'soldier',
};

const CHESS_LETTER_ROLE: Record<string, ChessRole> = {
  K: 'king',
  Q: 'queen',
  R: 'rook',
  B: 'bishop',
  N: 'knight',
};

// Algebraic `Che3`, `Hxe7+`, `Ch3-e3`, a drop `P@e5`; WXF `C2.5`, `+C.5`. The
// character after the letter has to be one the grammar allows there, so a
// lowercase ICCS or coordinate label (`h2e2`) and any hanzi never match.
const XIANGQI_HEAD = /^([+-]?)([KAEBHNRCP])(?=[a-i1-9x@+\-.=])/;
// A banqi flip names its piece in brackets: `f2(C)` red, `f2(c)` black.
const BANQI_FLIP = /^([a-h][1-8]\()([GAERHCSgaerhcs])(\).*)$/;
// SAN: `Nf3`, `Qxe7+`, `Rae1`, a crazyhouse drop `N@f3`, and the promotion
// piece in `e8=Q` (drawn in the mover's colour, as lichess does).
const CHESS_HEAD = /^([KQRBN])(?=[a-h1-8x@])/;

// Chinese: 炮二平五 (piece, file, move, number) or a positional prefix before
// the piece and no file, 前马进七 / 後車退1 / 中兵进一 / 二兵平四. Red writes
// hanzi numerals, black Arabic (full-width too); simplified and traditional.
const CN_PIECE_CHARS = '车車马馬相象仕士帅帥将將炮砲包兵卒';
const CN_NUMERAL = '[一二三四五六七八九1-9１-９]';
const CN_OP = '[进進退平]';
const CN_FILE_HEAD = new RegExp(`^([${CN_PIECE_CHARS}])(?=${CN_NUMERAL}${CN_OP}${CN_NUMERAL})`);
const CN_PREFIX_HEAD = new RegExp(
  `^([前后後中一二三四五1-5１-５])([${CN_PIECE_CHARS}])(?=${CN_OP}${CN_NUMERAL})`,
);
// Role, and the ink when the character names one (帅 is red's, 将 black's).
const CN_PIECE: Record<string, { role: XiangqiPieceRole; ink?: XiangqiColor }> = {
  车: { role: 'chariot' },
  車: { role: 'chariot' },
  马: { role: 'horse' },
  馬: { role: 'horse' },
  炮: { role: 'cannon' },
  砲: { role: 'cannon' },
  包: { role: 'cannon', ink: 'black' },
  相: { role: 'elephant', ink: 'red' },
  象: { role: 'elephant', ink: 'black' },
  仕: { role: 'advisor', ink: 'red' },
  士: { role: 'advisor', ink: 'black' },
  帅: { role: 'general', ink: 'red' },
  帥: { role: 'general', ink: 'red' },
  将: { role: 'general', ink: 'black' },
  將: { role: 'general', ink: 'black' },
  兵: { role: 'soldier', ink: 'red' },
  卒: { role: 'soldier', ink: 'black' },
};

function splitChineseLabel(label: string, color: XiangqiColor): MovePieceSplit | null {
  const prefixed = CN_PREFIX_HEAD.exec(label);
  const file = prefixed ? null : CN_FILE_HEAD.exec(label);
  const before = prefixed ? prefixed[1] : '';
  const letter = prefixed ? prefixed[2] : file?.[1];
  if (!letter) return null;
  const piece = CN_PIECE[letter];
  if (!piece || (piece.ink && piece.ink !== color)) return null;
  return {
    before,
    letter,
    role: piece.role,
    color,
    after: label.slice(before.length + letter.length),
  };
}
const CHESS_PROMOTION = /^(.*=)([QRBN])(.*)$/;

/**
 * The piece letter in a move label and its identity, or null when the label
 * has no letter to replace. Pure: no preference or DOM reads.
 */
export function splitMovePieceLabel(
  label: string,
  family: MovePieceFamily,
  side: MovePieceSide = 0,
): MovePieceSplit | null {
  if (family === 'banqi') {
    const match = BANQI_FLIP.exec(label);
    if (!match) return null;
    const letter = match[2];
    const role = BANQI_LETTER_ROLE[letter.toUpperCase()];
    if (!role) return null;
    const color = letter === letter.toUpperCase() ? 'red' : 'black';
    return { before: match[1], letter, role, color, after: match[3] };
  }
  if (family === 'xiangqi') {
    const match = XIANGQI_HEAD.exec(label);
    if (!match) return splitChineseLabel(label, side === 0 ? 'red' : 'black');
    const role = XIANGQI_LETTER_ROLE[match[2]];
    return {
      before: match[1],
      letter: match[2],
      role,
      color: side === 0 ? 'red' : 'black',
      after: label.slice(match[0].length),
    };
  }
  const color = side === 0 ? 'white' : 'black';
  const head = CHESS_HEAD.exec(label);
  if (head) {
    return {
      before: '',
      letter: head[1],
      role: CHESS_LETTER_ROLE[head[1]],
      color,
      after: label.slice(1),
    };
  }
  const promotion = CHESS_PROMOTION.exec(label);
  if (promotion) {
    return {
      before: promotion[1],
      letter: promotion[2],
      role: CHESS_LETTER_ROLE[promotion[2]],
      color,
      after: promotion[3],
    };
  }
  return null;
}

const ROLE_NAME_KEY: Record<XiangqiPieceRole | ChessRole, I18nKey> = {
  general: 'editor.role.general',
  advisor: 'editor.role.advisor',
  elephant: 'editor.role.elephant',
  horse: 'editor.role.horse',
  chariot: 'editor.role.chariot',
  cannon: 'editor.role.cannon',
  soldier: 'editor.role.soldier',
  king: 'editor.role.king',
  queen: 'editor.role.queen',
  rook: 'editor.role.rook',
  bishop: 'editor.role.bishop',
  knight: 'editor.role.knight',
  pawn: 'editor.role.pawn',
};

function iconSvg(split: MovePieceSplit, family: MovePieceFamily): string {
  if (family === 'chess') {
    const raw = PIECE_SVGS[`${split.color}:${split.role}`];
    if (!raw) return '';
    return raw.replace(
      /^<svg[^>]*>/,
      '<svg viewBox="0 0 45 45" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">',
    );
  }
  const markup = renderXiangqiPiece(
    { color: split.color as XiangqiColor, role: split.role as XiangqiPieceRole },
    { shadow: false, ariaLabel: '' },
  );
  return markup.replace(
    /^<svg([^>]*?) aria-label="[^"]*"/,
    '<svg$1 aria-hidden="true" focusable="false"',
  );
}

/**
 * Opt a move list into the Symbols sizes (#1425): the list element whose
 * cells this module fills gets `data-move-icons="on"` when its family draws
 * icons, and theme.css applies the Symbols token set only under that marker
 * (with `data-piece-notation="symbols"` on <html>). A list with no family
 * (Go, jieqi, the TV list) keeps its Letters sizes in both modes. Call it on
 * the list's outermost element, the one a surface's own --move-text-size
 * targets, every time the list is built.
 */
export function markMoveIconList(
  list: HTMLElement,
  family: MovePieceFamily | null | undefined,
): void {
  if (family) list.setAttribute('data-move-icons', 'on');
  else list.removeAttribute('data-move-icons');
}

/**
 * Fill a move cell with its label: plain text, or with Symbols on the label
 * with its piece letter drawn as an icon. The cell's textContent is the label
 * either way.
 */
export function fillMoveLabel(
  el: HTMLElement,
  label: string,
  family: MovePieceFamily | null | undefined,
  side: MovePieceSide = 0,
): void {
  if (family && movePieceSymbolsOn(family)) fillMoveLabelWithSymbol(el, label, family, side);
  else el.textContent = label;
}

/** fillMoveLabel with Symbols on, whatever the switch says (the gear's preview). */
export function fillMoveLabelWithSymbol(
  el: HTMLElement,
  label: string,
  family: MovePieceFamily,
  side: MovePieceSide = 0,
): void {
  const split = splitMovePieceLabel(label, family, side);
  const svg = split ? iconSvg(split, family) : '';
  if (!split || !svg) {
    el.textContent = label;
    return;
  }
  const icon = document.createElement('span');
  icon.className = `move-piece-icon move-piece-icon-${family}`;
  icon.setAttribute('role', 'img');
  icon.setAttribute('aria-label', t(ROLE_NAME_KEY[split.role]));
  icon.innerHTML = svg;
  const letter = document.createElement('span');
  letter.className = 'move-piece-letter';
  letter.textContent = split.letter;
  icon.append(letter);
  // One flex line centres the disc on the text (#1425); the rest of the label
  // sits in its own span so a tight cell still ends it with an ellipsis.
  const line = document.createElement('span');
  line.className = 'move-label-symbol';
  const after = document.createElement('span');
  after.className = 'move-label-symbol__after';
  after.textContent = split.after;
  line.append(...(split.before ? [document.createTextNode(split.before)] : []), icon, after);
  el.replaceChildren(line);
}
