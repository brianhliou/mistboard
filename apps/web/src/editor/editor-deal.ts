// The hidden deal of the dealt variants (banqi, Three Kingdoms banqi, jieqi,
// flip jungle, Fanfanqi) as the board editor holds it (#1308, #1372).
//
// The variants' own FEN grammar (packages/game/src/dealt-fen.ts and
// ffq-banqi-dealt-fen.ts) has two spellings: the public fields, whose deal is
// SAMPLED by the parser, and a last `hidden` field naming the identity under
// every face-down piece in board order (top rank first, files left to right;
// UPPER the first ink, lower the second). The editor always writes the second:
//
// - An identity rides the face-down piece itself (`EditorPiece.identity`), so a
//   piece that is moved keeps it and a piece that is deleted takes it along.
// - Every face-down piece in the editor HAS an identity. A position read from a
//   public FEN is dealt once, when it is read (`settleDeal`), from that FEN's
//   own pool; a cover placed by hand draws one of the missing pieces.
// - The captured pieces are never entered. They are the full set minus what
//   stands on the board, face-up or covered (`settleDeal` again), so the pool
//   the FEN carries is always exactly the covered identities: the one shape
//   every variant parser accepts with a hidden field, jieqi's included.
//
// Two modes work on this one model. Starting deal holds the full set on the
// start squares and only swaps identities (`swapPieces`) or deals again
// (`dealStart`); Free edit places, removes, covers and reveals.

import { shuffleWithRng } from '@mistboard/game';
import {
  capturedKey,
  cloneModel,
  type EditorBoard,
  type EditorColor,
  type EditorModel,
  type EditorPiece,
  type PlacementGrammar,
} from './editor-model.js';

/** The hidden-deal bookkeeping for the dealt variants. The pool is never
 *  placed: it is what is left of the full multiset once the revealed pieces on
 *  the board and the captured pieces are taken out. */
export interface DealtRules {
  /** Roles in pool-field order. */
  roles: readonly string[];
  /** Full multiset per colour (both colours hold the same set). */
  full: Readonly<Record<string, number>>;
  /** role -> the uppercase pool letter (the hidden field uses the same table). */
  poolChar: Readonly<Record<string, string>>;
  /** 'all' writes every (colour, role) pair even at zero (jieqi); 'nonzero'
   *  writes only non-zero pairs and '-' for an empty pool (banqi, jungle-flip). */
  style: 'all' | 'nonzero';
  /** The hidden field may spell an unset piece as `?` (jieqi only). */
  unknownChar?: boolean;
}

/** The slice of an EditorSpec the deal helpers read. */
export interface DealSpec {
  colors: readonly EditorColor[];
  dealt: DealtRules | null;
  grammar: PlacementGrammar;
  /** The full set per colour of a variant with no deal (Chinese checkers: ten
   *  pieces a side), held to the same limits as a dealt set's. */
  full?: Readonly<Record<string, number>>;
  /** Nothing ever leaves the board (Chinese checkers): every position holds
   *  exactly `full`, so the editor only moves pieces (`offFixedSet`). */
  fixedSet?: boolean;
}

/** The most of each role a side may hold: the dealt set, else the variant's
 *  own full set, else no limit. */
function fullSet(spec: DealSpec): Readonly<Record<string, number>> | null {
  return spec.dealt?.full ?? spec.full ?? null;
}

/** What dealing a start needs on top: the untouched position itself. */
export interface DealStartSpec extends DealSpec {
  start(): EditorModel;
  /** Start squares whose dealt piece is turned face-up before the first move
   *  (Fanfanqi). Absent where the start's face-up pieces are fixed (jieqi's
   *  generals) or there are none. */
  startFaceUp?: readonly string[];
}

export interface DealIdentity {
  color: EditorColor;
  role: string;
}

export interface PoolRow {
  color: EditorColor;
  role: string;
  /** Full count minus the revealed pieces on the board. */
  remaining: number;
  captured: number;
  /** remaining minus captured: what is still face-down somewhere. */
  pool: number;
}

export function poolRows(model: EditorModel, spec: DealSpec): PoolRow[] {
  const dealt = spec.dealt;
  if (!dealt) return [];
  const revealed = new Map<string, number>();
  for (const piece of model.board.values()) {
    if (piece.faceDown) continue;
    const key = capturedKey(piece.color, piece.role);
    revealed.set(key, (revealed.get(key) ?? 0) + 1);
  }
  const rows: PoolRow[] = [];
  for (const color of spec.colors) {
    for (const role of dealt.roles) {
      const key = capturedKey(color, role);
      const remaining = Math.max(0, dealt.full[role] - (revealed.get(key) ?? 0));
      const captured = Math.min(remaining, Math.max(0, model.captured.get(key) ?? 0));
      rows.push({ color, role, remaining, captured, pool: remaining - captured });
    }
  }
  return rows;
}

export function faceDownCounts(model: EditorModel): {
  total: number;
  byColor: Partial<Record<EditorColor, number>>;
} {
  let total = 0;
  const byColor: Partial<Record<EditorColor, number>> = {};
  for (const piece of model.board.values()) {
    if (!piece.faceDown) continue;
    total += 1;
    if (piece.color) byColor[piece.color] = (byColor[piece.color] ?? 0) + 1;
  }
  return { total, byColor };
}

/** Face-down squares in FEN board order: top rank first, files left to right. */
export function faceDownOrder(board: EditorBoard, grammar: PlacementGrammar): string[] {
  const out: string[] = [];
  for (let rank = grammar.ranks; rank >= 1; rank -= 1) {
    for (let file = 0; file < grammar.files; file += 1) {
      const square = grammar.square(file, rank);
      if (board.get(square)?.faceDown) out.push(square);
    }
  }
  return out;
}

function withIdentity(piece: EditorPiece, identity: DealIdentity | null): EditorPiece {
  if (!piece.faceDown) return piece;
  // A new object every time: palette entries are shared, and a placed tile is
  // the palette's own object until something replaces it.
  return identity
    ? { faceDown: true, color: piece.color, identity }
    : { faceDown: true, color: piece.color };
}

/** Set (or with null, clear) the identity under the face-down piece on `square`. */
export function setIdentity(
  model: EditorModel,
  square: string,
  identity: DealIdentity | null,
): void {
  const piece = model.board.get(square);
  if (!piece?.faceDown) return;
  model.board.set(square, withIdentity(piece, identity));
}

export function hasIdentity(model: EditorModel): boolean {
  for (const piece of model.board.values()) if (piece.faceDown && piece.identity) return true;
  return false;
}

/** Whether `identity` may stand under this face-down piece at all: a known role
 *  of the variant's pool and, where the tile shows its ink (jieqi), that ink. */
function fits(piece: EditorPiece, identity: DealIdentity, spec: DealSpec): boolean {
  if (!piece.faceDown || !spec.dealt) return false;
  if (!spec.dealt.roles.includes(identity.role)) return false;
  if (!spec.colors.includes(identity.color)) return false;
  return piece.color === null || piece.color === identity.color;
}

/**
 * The model with the deal's two rules made true: every face-down piece has an
 * identity, and the captured counts are what the board is missing from the full
 * set. An identity the set can no longer hold is dropped and drawn again
 * (earlier pieces in board order keep theirs).
 *
 * A piece without one is drawn from the pool the model came with, so a public
 * FEN keeps the captures it states; only when that pool runs out does the draw
 * reach for a piece the FEN calls captured. A position that holds the full set
 * twice over leaves pieces without an identity: `overFullSet` refuses it.
 */
export function settleDeal(model: EditorModel, spec: DealSpec, rng: () => number): EditorModel {
  if (!spec.dealt) return model;
  const out = cloneModel(model);
  const missing = new Map<string, number>();
  const captured = new Map<string, number>();
  for (const row of poolRows(model, spec)) {
    const key = capturedKey(row.color, row.role);
    missing.set(key, row.remaining);
    captured.set(key, row.captured);
  }
  const unset: string[] = [];
  for (const square of faceDownOrder(out.board, spec.grammar)) {
    const piece = out.board.get(square);
    if (!piece?.faceDown) continue;
    const key = piece.identity && capturedKey(piece.identity.color, piece.identity.role);
    const left = (key && missing.get(key)) || 0;
    if (key && piece.identity && left > 0 && fits(piece, piece.identity, spec)) {
      missing.set(key, left - 1);
    } else {
      unset.push(square);
    }
  }
  const bag = (pool: (key: string) => number): DealIdentity[] => {
    const out: DealIdentity[] = [];
    for (const color of spec.colors) {
      for (const role of spec.dealt?.roles ?? []) {
        for (let i = pool(capturedKey(color, role)); i > 0; i -= 1) out.push({ color, role });
      }
    }
    return shuffleWithRng(out, rng);
  };
  const first = bag((key) => Math.max(0, (missing.get(key) ?? 0) - (captured.get(key) ?? 0)));
  const rest = bag((key) => Math.min(missing.get(key) ?? 0, captured.get(key) ?? 0));
  for (const square of unset) {
    const piece = out.board.get(square);
    if (!piece) continue;
    const identity =
      takeFitting(first, (id) => fits(piece, id, spec)) ??
      takeFitting(rest, (id) => fits(piece, id, spec));
    out.board.set(square, withIdentity(piece, identity));
    if (identity) {
      const key = capturedKey(identity.color, identity.role);
      missing.set(key, (missing.get(key) ?? 0) - 1);
    }
  }
  out.captured = new Map([...missing].filter(([, n]) => n > 0));
  return out;
}

function takeFitting(
  bag: DealIdentity[],
  ok: (identity: DealIdentity) => boolean,
): DealIdentity | null {
  const at = bag.findIndex(ok);
  return at < 0 ? null : (bag.splice(at, 1)[0] ?? null);
}

/** A random piece the board is missing that may stand under `tile`, or null
 *  when none is left: what a cover placed on an empty square hides. */
export function drawMissing(
  model: EditorModel,
  spec: DealSpec,
  tile: EditorPiece,
  rng: () => number,
  except: readonly string[] = [],
): DealIdentity | null {
  const bag: DealIdentity[] = [];
  for (const color of spec.colors) {
    for (const role of spec.dealt?.roles ?? []) {
      const identity = { color, role };
      if (!fits(tile, identity, spec)) continue;
      const left = (spec.dealt?.full[role] ?? 0) - setCount(model, identity, except);
      for (let i = 0; i < left; i += 1) bag.push(identity);
    }
  }
  return shuffleWithRng(bag, rng)[0] ?? null;
}

/** The covered piece `tile` becomes when it is put on `square`. A piece already
 *  standing there goes under the cover as itself; otherwise the cover hides one
 *  of the missing pieces. Null when no piece is left to hide. */
export function coveredPiece(
  model: EditorModel,
  spec: DealSpec,
  square: string,
  tile: EditorPiece,
  rng: () => number,
): EditorPiece | null {
  const standing = model.board.get(square);
  const own = standing ? shownPiece(standing) : null;
  const identity =
    own && fits(tile, own, spec) ? own : drawMissing(model, spec, tile, rng, [square]);
  return identity && withIdentity(tile, identity);
}

/** A fresh random deal of the full set on the start squares. */
export function dealStart(spec: DealStartSpec, rng: () => number): EditorModel {
  const start = spec.start();
  const faceUp = spec.startFaceUp ?? [];
  for (const square of faceUp) start.board.set(square, { faceDown: true, color: null });
  for (const square of start.board.keys()) setIdentity(start, square, null);
  const dealt = settleDeal(start, spec, rng);
  for (const square of faceUp) {
    const piece = dealt.board.get(square);
    if (piece?.faceDown && piece.identity) {
      dealt.board.set(square, { faceDown: false, ...piece.identity });
    }
  }
  return dealt;
}

/** The reshuffle the analysis board offers on a dealt start (#1309): the
 *  face-up pieces stay, every covered identity is drawn again. */
export function reshuffled(model: EditorModel, spec: DealSpec, rng: () => number): EditorModel {
  const cleared = cloneModel(model);
  for (const square of cleared.board.keys()) setIdentity(cleared, square, null);
  return settleDeal(cleared, spec, rng);
}

/** Whether the board is the full start: the same squares covered, and the same
 *  pieces (or, on Fanfanqi's dealt squares, any piece) face-up. The side to
 *  move is not part of it, so a start with Black to move still fits. */
export function isDealStart(model: EditorModel, spec: DealStartSpec): boolean {
  if (!spec.dealt || overFullSet(model, spec)) return false;
  const start = spec.start().board;
  if (start.size !== model.board.size) return false;
  for (const [square, want] of start) {
    const piece = model.board.get(square);
    if (!piece || piece.faceDown !== want.faceDown || (piece.faceDown && !piece.identity)) {
      return false;
    }
    if (spec.startFaceUp?.includes(square)) continue;
    if (piece.color !== want.color) return false;
    if (!piece.faceDown && !want.faceDown && piece.role !== want.role) return false;
  }
  return true;
}

/** Whether Starting deal may pick up the piece on `square`: every covered piece,
 *  and a piece the deal itself turned face-up. Jieqi's generals are not dealt. */
export function isDealtSquare(model: EditorModel, spec: DealStartSpec, square: string): boolean {
  return (
    model.board.get(square)?.faceDown === true || (spec.startFaceUp?.includes(square) ?? false)
  );
}

/** Exchange what stands on two dealt squares, each square keeping its own cover:
 *  the set is the same and, between two covered pieces, so is the public
 *  position. Returns null (nothing changed) when either piece cannot stand on
 *  the other's square, which is jieqi's two inks. */
export function swapPieces(
  model: EditorModel,
  spec: DealStartSpec,
  a: string,
  b: string,
): EditorModel | null {
  const from = model.board.get(a);
  const to = model.board.get(b);
  if (!from || !to || a === b) return null;
  if (!isDealtSquare(model, spec, a) || !isDealtSquare(model, spec, b)) return null;
  const idA = shownPiece(from);
  const idB = shownPiece(to);
  if (!idA || !idB) return null;
  const place = (piece: EditorPiece, identity: DealIdentity): EditorPiece | null => {
    if (!piece.faceDown) return { faceDown: false, ...identity };
    return fits(piece, identity, spec) ? withIdentity(piece, identity) : null;
  };
  const nextA = place(from, idB);
  const nextB = place(to, idA);
  if (!nextA || !nextB) return null;
  const out = cloneModel(model);
  out.board.set(a, nextA);
  out.board.set(b, nextB);
  return out;
}

/** What a piece is to the author: itself, or the identity under its cover. */
export function shownPiece(piece: EditorPiece): DealIdentity | null {
  if (piece.faceDown) return piece.identity ?? null;
  return { color: piece.color, role: piece.role };
}

// ── The full set (#1309) ────────────────────────────────────────────────────
// A position holds at most the variant's full set of each piece per side,
// face-up and covered together. A pasted FEN is held to that count
// (overFullSet); an edit is held to the face-up pieces only (fullSetLimit),
// because a covered piece can always be dealt somewhere else.

/** How many of `color:role` the position holds: face-up pieces plus the
 *  identities set under face-down pieces. `except` leaves squares out (the
 *  piece a placement replaces, the piece a picker re-assigns). */
export function setCount(
  model: EditorModel,
  identity: DealIdentity,
  except: readonly string[] = [],
): number {
  let count = 0;
  for (const [square, piece] of model.board) {
    if (except.includes(square)) continue;
    const shown = shownPiece(piece);
    if (shown && shown.color === identity.color && shown.role === identity.role) count += 1;
  }
  return count;
}

export interface FullSetLimit {
  identity: DealIdentity;
  /** Pieces of it already placed (outside the squares left out). */
  count: number;
  /** Pieces of it in the full set. */
  max: number;
}

/**
 * The full-set limit one more `identity` would break, or null when it fits (or
 * the variant has no full set, or the set does not count that role).
 *
 * Only face-up pieces rule it out. A piece that is under a cover is still there
 * to be placed or named elsewhere: the cover that held it takes another piece
 * (settleDeal, nameIdentity), so the set never grows.
 */
export function fullSetLimit(
  model: EditorModel,
  spec: DealSpec,
  identity: DealIdentity,
  except: readonly string[] = [],
): FullSetLimit | null {
  const max = fullSet(spec)?.[identity.role];
  if (max === undefined) return null;
  let count = 0;
  for (const [square, piece] of model.board) {
    if (piece.faceDown || except.includes(square)) continue;
    if (piece.color === identity.color && piece.role === identity.role) count += 1;
  }
  return count >= max ? { identity, count, max } : null;
}

/** Whether the set has a piece for every cover on the board, per ink where the
 *  cover shows it. A face-up piece added to a full set leaves one cover short. */
export function coversFit(model: EditorModel, spec: DealSpec): boolean {
  if (!spec.dealt) return true;
  const rows = poolRows(model, spec);
  const tiles = faceDownCounts(model);
  const left = (of: readonly PoolRow[]) => of.reduce((sum, row) => sum + row.remaining, 0);
  if (spec.grammar.faceDown !== 'coloured') return tiles.total <= left(rows);
  return spec.colors.every(
    (color) => (tiles.byColor[color] ?? 0) <= left(rows.filter((row) => row.color === color)),
  );
}

/** Put `identity` under the covered piece on `square`. When every one of them is
 *  on the board, a covered piece that holds it takes this one's in exchange. */
export function nameIdentity(
  model: EditorModel,
  spec: DealSpec,
  square: string,
  identity: DealIdentity,
): void {
  const piece = model.board.get(square);
  if (!piece?.faceDown) return;
  const full = setCount(model, identity, [square]) >= (spec.dealt?.full[identity.role] ?? 0);
  const holder = full
    ? faceDownOrder(model.board, spec.grammar).find((other) => {
        const under = model.board.get(other);
        return (
          other !== square &&
          under?.faceDown &&
          under.identity?.color === identity.color &&
          under.identity.role === identity.role
        );
      })
    : undefined;
  if (holder) setIdentity(model, holder, piece.identity ?? null);
  setIdentity(model, square, identity);
}

/** The first piece the position holds more of than the full set, in palette
 *  order, or null. The check a pasted or linked FEN must pass. */
export function overFullSet(model: EditorModel, spec: DealSpec): FullSetLimit | null {
  const full = fullSet(spec);
  if (!full) return null;
  for (const color of spec.colors) {
    for (const [role, max] of Object.entries(full)) {
      const identity = { color, role };
      const count = setCount(model, identity);
      if (count > max) return { identity, count, max };
    }
  }
  return null;
}

/** A fixed set's first side and role whose count is not exactly the full set
 *  (over or under), or null when every one is. Null for every other variant:
 *  `overFullSet` is their check. */
export function offFixedSet(model: EditorModel, spec: DealSpec): FullSetLimit | null {
  const full = fullSet(spec);
  if (!spec.fixedSet || !full) return null;
  for (const color of spec.colors) {
    for (const [role, max] of Object.entries(full)) {
      const identity = { color, role };
      const count = setCount(model, identity);
      if (count !== max) return { identity, count, max };
    }
  }
  return null;
}

/** Every identity that may stand under the face-down piece on `square`, in pool
 *  order, with the full-set limit that rules it out (null when the picker may
 *  offer it). */
export function identityOptions(
  model: EditorModel,
  spec: DealSpec,
  square: string,
): { identity: DealIdentity; limit: FullSetLimit | null }[] {
  const piece = model.board.get(square);
  if (!piece?.faceDown || !spec.dealt) return [];
  const out: { identity: DealIdentity; limit: FullSetLimit | null }[] = [];
  for (const color of spec.colors) {
    for (const role of spec.dealt.roles) {
      const identity = { color, role };
      if (!fits(piece, identity, spec)) continue;
      out.push({ identity, limit: fullSetLimit(model, spec, identity, [square]) });
    }
  }
  return out;
}

/** Whether the pool holds exactly as many pieces as the board has face-down
 *  (per ink where the tile shows it): the one shape a sixth field can spell.
 *  A jieqi pool may hold more (pieces captured while dark); then the editor
 *  writes the public five fields and lets the parser sample. */
export function poolCoversFaceDown(model: EditorModel, spec: DealSpec): boolean {
  const rows = poolRows(model, spec);
  const tiles = faceDownCounts(model);
  if (spec.grammar.faceDown !== 'coloured') {
    return rows.reduce((sum, row) => sum + row.pool, 0) === tiles.total;
  }
  return spec.colors.every(
    (color) =>
      rows.filter((row) => row.color === color).reduce((sum, row) => sum + row.pool, 0) ===
      (tiles.byColor[color] ?? 0),
  );
}

/** The sixth FEN field for the model: one char per face-down piece in board
 *  order, `-` when none. An unset piece is `?` where the grammar has it
 *  (jieqi); elsewhere a model with an unset piece has no sixth field (null). */
export function hiddenFieldFor(model: EditorModel, spec: DealSpec): string | null {
  const dealt = spec.dealt;
  if (!dealt || !poolCoversFaceDown(model, spec)) return null;
  let out = '';
  for (const square of faceDownOrder(model.board, spec.grammar)) {
    const piece = model.board.get(square);
    if (!piece?.faceDown) continue;
    if (!piece.identity) {
      if (!dealt.unknownChar) return null;
      out += '?';
      continue;
    }
    const letter = dealt.poolChar[piece.identity.role] ?? '?';
    out += piece.identity.color === spec.colors[1] ? letter.toLowerCase() : letter.toUpperCase();
  }
  return out === '' ? '-' : out;
}

/** The public fields plus the sixth field, when the model sets any identity and
 *  the grammar can spell the result. */
export function withHiddenField(publicFen: string, model: EditorModel, spec: DealSpec): string {
  if (!hasIdentity(model)) return publicFen;
  const hidden = hiddenFieldFor(model, spec);
  return hidden === null ? publicFen : `${publicFen} ${hidden}`;
}

/** Read a sixth field back onto the board's face-down pieces. Lenient, like
 *  readPlacement: a field of the wrong length is ignored (every piece unset),
 *  and a `?` or a char that cannot stand on that piece leaves it unset. The
 *  variant parser stays the authority on whether the whole deal is legal. */
export function readHiddenField(
  board: EditorBoard,
  spec: DealSpec,
  field: string | undefined,
): EditorBoard {
  const dealt = spec.dealt;
  if (!dealt || field === undefined || field === '-') return board;
  const squares = faceDownOrder(board, spec.grammar);
  const chars = [...field];
  if (chars.length !== squares.length) return board;
  const roleByChar = new Map<string, string>();
  for (const role of dealt.roles) roleByChar.set(dealt.poolChar[role] ?? '', role);
  const out: EditorBoard = new Map(board);
  squares.forEach((square, i) => {
    const piece = out.get(square);
    const ch = chars[i] ?? '?';
    const role = roleByChar.get(ch.toUpperCase());
    if (!piece?.faceDown || !role) return;
    const color = ch === ch.toUpperCase() ? spec.colors[0] : spec.colors[1];
    if (!color) return;
    const identity = { color, role };
    if (fits(piece, identity, spec)) out.set(square, withIdentity(piece, identity));
  });
  return out;
}

/** A small seeded generator (mulberry32), for a deal that must come out the same
 *  every time: the start a page is prerendered with, and the tests. */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
