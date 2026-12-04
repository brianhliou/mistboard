// Dealt FEN for Fanfanqi (FFQ banqi): the public snapshot of ffq-banqi-fen.ts
// plus a twelfth `hidden` field, one role char per face-down tile in board order
// (top rank first), UPPER red, lower black, `-` when nothing is face-down. The
// grammar of that field is dealt-fen.ts's, shared with banqi and jungle-flip.
//
// SANDBOX ONLY. This is the analysis board's own position format: the URL of a
// self-made deal carries it so a reload turns up the same flips. It never names
// a live or recorded game's covered tiles, and no server read emits it; a game's
// public snapshot stays the 11-field form, which cannot reconstruct a deal.
//
// An 11-field (public) FEN is accepted too: the covered identities are then
// sampled from the pool, once, and the caller pins the sample by re-spelling the
// position with the hidden field.
//
// Lossy on purpose: the public form does not say who captured each piece or
// whether it was covered when taken, so a parsed position credits every capture
// to the other ink, taken face-up. HP, clocks, chases and the result read the
// same either way.
import { banqiPieceLetter } from './banqi-fen.js';
import {
  type DealtFenParseOptions,
  type FlipFenSpec,
  flipHiddenField,
  isNonNegativeInteger,
  parseFlipFen,
} from './dealt-fen.js';
import { ffqBanqiStateToFen } from './ffq-banqi-fen.js';
import {
  BANQI_PIECE_COUNTS,
  type BanqiColor,
  type BanqiPieceRole,
  oppositeBanqiColor,
} from './variants-banqi.js';
import {
  FFQ_BANQI_DAMAGE,
  FFQ_BANQI_HEIGHT,
  FFQ_BANQI_ROLE_ORDER,
  FFQ_BANQI_START_HP,
  FFQ_BANQI_WIDTH,
  type FFQBanqiState,
  getFFQBanqiResult,
} from './variants-ffq-banqi.js';

const ROLE_CHAR = Object.fromEntries(
  FFQ_BANQI_ROLE_ORDER.map((role) => [role, banqiPieceLetter({ color: 'red', role })]),
) as Record<BanqiPieceRole, string>;

/** Squares are board indices (y*4+x) as strings; rank 1 is y=0. */
const FFQ_FLIP_SPEC: FlipFenSpec<BanqiPieceRole, string> = {
  width: FFQ_BANQI_WIDTH,
  height: FFQ_BANQI_HEIGHT,
  roleChar: ROLE_CHAR,
  pieceCounts: BANQI_PIECE_COUNTS,
  roleOrder: FFQ_BANQI_ROLE_ORDER,
  squareOf: (file, rank) => String((rank - 1) * FFQ_BANQI_WIDTH + file),
};

/** The public snapshot plus the deal under every covered tile. */
export function ffqBanqiStateToDealtFen(state: FFQBanqiState): string {
  const board: Record<string, { color: BanqiColor; role: BanqiPieceRole; faceDown: boolean }> = {};
  state.board.forEach((piece, index) => {
    if (piece) board[String(index)] = piece;
  });
  return `${ffqBanqiStateToFen(state)} ${flipHiddenField(board, FFQ_FLIP_SPEC)}`;
}

export type ParseFFQBanqiFenResult =
  | { ok: true; state: FFQBanqiState; sampled: boolean }
  | { ok: false; error: string };

/** True when the text has the field count of an FFQ position, public or dealt. */
export function looksLikeFFQBanqiFen(fen: string): boolean {
  const n = fen.trim().split(/\s+/).filter(Boolean).length;
  return n === 11 || n === 12;
}

export function parseFFQBanqiFen(
  fen: string,
  options: DealtFenParseOptions = {},
): ParseFFQBanqiFenResult {
  const fields = fen.trim().split(/\s+/).filter(Boolean);
  if (fields.length === 0) return { ok: false, error: 'Empty FEN.' };
  if (fields.length !== 11 && fields.length !== 12) {
    return { ok: false, error: `Expected 11 or 12 FEN fields, got ${fields.length}.` };
  }
  const [placement, turn, redHp, blackHp, clock, redChases, blackChases, fullmove, pool] = fields;
  const hidden = fields[11];
  if (turn !== 'r' && turn !== 'b') {
    return { ok: false, error: `Unknown side to move "${turn}" (expected r or b).` };
  }
  for (const [label, value] of [
    ['red HP', redHp],
    ['black HP', blackHp],
    ['red chase count', redChases],
    ['black chase count', blackChases],
  ] as const) {
    if (!isNonNegativeInteger(value)) {
      return { ok: false, error: `The ${label} must be a non-negative integer.` };
    }
  }
  if (fields[9] !== '0' || fields[10] !== '0') {
    return { ok: false, error: 'Fanfanqi has no private captures: the last two fields are 0 0.' };
  }
  if (!isNonNegativeInteger(fullmove) || Number(fullmove) < 1) {
    return { ok: false, error: 'The move number must be a positive integer.' };
  }
  const parsed = parseFlipFen(
    [placement, turn, pool, clock, fullmove, ...(hidden === undefined ? [] : [hidden])].join(' '),
    FFQ_FLIP_SPEC,
    options.rng ?? Math.random,
  );
  if (!parsed.ok) return parsed;
  const { parse } = parsed;

  const captures = parse.captures.map(({ owner, role }) => ({
    owner,
    role,
    capturedBy: oppositeBanqiColor(owner),
    wasFaceDown: false,
  }));
  const hp = { red: FFQ_BANQI_START_HP, black: FFQ_BANQI_START_HP };
  for (const capture of captures) hp[capture.owner] -= FFQ_BANQI_DAMAGE[capture.role];
  hp.red = Math.max(0, hp.red);
  hp.black = Math.max(0, hp.black);
  if (Number(redHp) !== hp.red || Number(blackHp) !== hp.black) {
    return {
      ok: false,
      error: `HP must follow from the captured pieces: red ${hp.red}, black ${hp.black}.`,
    };
  }

  const board: FFQBanqiState['board'] = Array.from(
    { length: FFQ_BANQI_WIDTH * FFQ_BANQI_HEIGHT },
    (_, index) => {
      const piece = parse.board[String(index)];
      return piece ? { ...piece } : null;
    },
  );
  const ply = 2 * (parse.movenum - 1) + (turn === 'b' ? 1 : 0);
  const state: FFQBanqiState = {
    id: options.gameId ?? 'fen-import',
    board,
    status: { type: 'playing', turn: turn === 'r' ? 'red' : 'black' },
    ply,
    moveNumber: Math.floor(ply / 2) + 1,
    hp,
    noProgressClock: parse.clock,
    chaseCounts: { red: Number(redChases), black: Number(blackChases) },
    captures,
  };
  return {
    ok: true,
    state: { ...state, status: getFFQBanqiResult(state) },
    sampled: parse.sampled,
  };
}
