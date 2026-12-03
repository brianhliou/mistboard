// The hidden deal of the dealt variants (banqi, Three Kingdoms banqi, jieqi,
// flip jungle) as the board editor holds it (#1308).
//
// The variants' own FEN grammar (packages/game/src/dealt-fen.ts) has two
// spellings: five public fields, whose deal is SAMPLED by the parser, and a
// sixth `hidden` field naming the identity under every face-down piece in board
// order (top rank first, files left to right; UPPER the first ink, lower the
// second). The editor keeps that sixth field instead of dropping it:
//
// - An identity rides the face-down piece itself (`EditorPiece.identity`), so a
//   piece that is moved keeps it and a piece that is deleted takes it along.
// - A piece with no identity is UNSET: it is drawn from what the pool has left
//   once the set identities are taken out. The draw uses a generator seeded
//   once per editor page, so the same position always gets the same fill and a
//   re-render never re-deals (the bug before #1308: every render re-sampled the
//   analysis link through normalizeStartFen).
// - After any edit, `repairDeal` drops identities the pool can no longer hold
//   (a revealed piece placed, a captured count raised), latest in board order
//   first, so the editor never writes a sixth field the parser rejects.
//
// Jieqi alone can spell an unset piece in the FEN (`?`, "unknown, sampled"), so
// its FEN keeps unset pieces unset; the symmetric flip variants have no such
// character, and their editor FEN writes the stable fill once any identity is
// set.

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

/** Pool counts per `color:role` (what is still face-down somewhere). */
function poolBudget(model: EditorModel, spec: DealSpec): Map<string, number> {
  const budget = new Map<string, number>();
  for (const row of poolRows(model, spec)) budget.set(capturedKey(row.color, row.role), row.pool);
  return budget;
}

/** Drop identities the pool can no longer hold, so no identity exceeds its
 *  pool count. Earlier pieces in board order keep theirs. Returns true when an
 *  identity was dropped. */
export function repairDeal(model: EditorModel, spec: DealSpec): boolean {
  if (!spec.dealt) return false;
  const budget = poolBudget(model, spec);
  let changed = false;
  for (const square of faceDownOrder(model.board, spec.grammar)) {
    const piece = model.board.get(square);
    if (!piece?.faceDown || !piece.identity) continue;
    const key = capturedKey(piece.identity.color, piece.identity.role);
    const left = budget.get(key) ?? 0;
    if (fits(piece, piece.identity, spec) && left > 0) {
      budget.set(key, left - 1);
      continue;
    }
    model.board.set(square, withIdentity(piece, null));
    changed = true;
  }
  return changed;
}

/** What the pool still has for an unset piece: the pool minus every set
 *  identity, per `color:role`. Never negative. */
export function unassignedPool(model: EditorModel, spec: DealSpec): Map<string, number> {
  const budget = poolBudget(model, spec);
  for (const piece of model.board.values()) {
    if (!piece.faceDown || !piece.identity) continue;
    const key = capturedKey(piece.identity.color, piece.identity.role);
    budget.set(key, Math.max(0, (budget.get(key) ?? 0) - 1));
  }
  return budget;
}

/** The identities a picker may offer for the face-down piece on `square`: the
 *  ones left in the pool, plus the piece's own (it frees its slot when it
 *  changes). In pool order, first ink first. */
export function identityChoices(
  model: EditorModel,
  spec: DealSpec,
  square: string,
): DealIdentity[] {
  const piece = model.board.get(square);
  const dealt = spec.dealt;
  if (!piece?.faceDown || !dealt) return [];
  const left = unassignedPool(model, spec);
  if (piece.identity) {
    const key = capturedKey(piece.identity.color, piece.identity.role);
    left.set(key, (left.get(key) ?? 0) + 1);
  }
  const out: DealIdentity[] = [];
  for (const color of spec.colors) {
    for (const role of dealt.roles) {
      const identity = { color, role };
      if ((left.get(capturedKey(color, role)) ?? 0) > 0 && fits(piece, identity, spec)) {
        out.push(identity);
      }
    }
  }
  return out;
}

// ── The full set (#1309) ────────────────────────────────────────────────────
// A position holds at most the variant's full set of each piece per side, and
// the editor counts a piece the same whether the author shows it face-up or
// names it under a face-down piece: both are on the board.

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
    const shown = piece.faceDown ? piece.identity : piece;
    if (shown && shown.color === identity.color && shown.role === identity.role) count += 1;
  }
  return count;
}

export interface FullSetLimit {
  identity: DealIdentity;
  /** Pieces of it the position already holds (outside the squares left out). */
  count: number;
  /** Pieces of it in the full set. */
  max: number;
}

/** The full-set limit one more `identity` would break, or null when it fits
 *  (or the variant has no dealt set, or the set does not count that role). */
export function fullSetLimit(
  model: EditorModel,
  spec: DealSpec,
  identity: DealIdentity,
  except: readonly string[] = [],
): FullSetLimit | null {
  const max = spec.dealt?.full[identity.role];
  if (max === undefined) return null;
  const count = setCount(model, identity, except);
  return count >= max ? { identity, count, max } : null;
}

/** The first piece the position holds more of than the full set, in palette
 *  order, or null. The check a pasted or linked FEN must pass. */
export function overFullSet(model: EditorModel, spec: DealSpec): FullSetLimit | null {
  const dealt = spec.dealt;
  if (!dealt) return null;
  for (const color of spec.colors) {
    for (const [role, max] of Object.entries(dealt.full)) {
      const identity = { color, role };
      const count = setCount(model, identity);
      if (count > max) return { identity, count, max };
    }
  }
  return null;
}

/** Every identity that may stand under the face-down piece on `square`, in
 *  pool order, with the full-set limit that rules it out (null when the picker
 *  may offer it). An identity the pool has run out of for another reason (the
 *  rest are captured) is left out, as before #1309. */
export function identityOptions(
  model: EditorModel,
  spec: DealSpec,
  square: string,
): { identity: DealIdentity; limit: FullSetLimit | null }[] {
  const piece = model.board.get(square);
  const dealt = spec.dealt;
  if (!piece?.faceDown || !dealt) return [];
  const offered = identityChoices(model, spec, square);
  const out: { identity: DealIdentity; limit: FullSetLimit | null }[] = [];
  for (const color of spec.colors) {
    for (const role of dealt.roles) {
      const identity = { color, role };
      if (!fits(piece, identity, spec)) continue;
      if (offered.some((choice) => choice.color === color && choice.role === role)) {
        out.push({ identity, limit: null });
        continue;
      }
      const limit = fullSetLimit(model, spec, identity, [square]);
      if (limit) out.push({ identity, limit });
    }
  }
  return out;
}

/** Shuffle (#1309): the same board with every identity cleared and a fresh
 *  deal drawn from `rng` onto every face-down piece. Null when the variant has
 *  no deal or the pool cannot cover the face-down pieces. The input model is
 *  left as it was. */
export function shuffledDeal(
  model: EditorModel,
  spec: DealSpec,
  rng: () => number,
): EditorModel | null {
  const cleared = cloneModel(model);
  for (const square of cleared.board.keys()) setIdentity(cleared, square, null);
  return completeDeal(cleared, spec, rng);
}

/** Every face-down piece given an identity: the set ones kept, the unset ones
 *  drawn from what the pool has left with `rng`. Null when the pool cannot
 *  cover the face-down pieces (the editor reports that mismatch itself). The
 *  draw is a pure function of the position and the generator, so a generator
 *  seeded the same way gives the same fill on every render. */
export function completeDeal(
  model: EditorModel,
  spec: DealSpec,
  rng: () => number,
): EditorModel | null {
  const dealt = spec.dealt;
  if (!dealt) return null;
  const left = unassignedPool(model, spec);
  const unset = faceDownOrder(model.board, spec.grammar).filter((square) => {
    const piece = model.board.get(square);
    return piece?.faceDown === true && !piece.identity;
  });
  // One bag per tile ink: jieqi deals each side from its own pool; the
  // colourless tiles share one bag.
  const bagKey = (color: EditorColor | null): string => color ?? '*';
  const bags = new Map<string, DealIdentity[]>();
  const coloured = spec.grammar.faceDown === 'coloured';
  for (const color of spec.colors) {
    for (const role of dealt.roles) {
      const n = left.get(capturedKey(color, role)) ?? 0;
      const key = bagKey(coloured ? color : null);
      const bag = bags.get(key) ?? [];
      for (let i = 0; i < n; i += 1) bag.push({ color, role });
      bags.set(key, bag);
    }
  }
  const wanted = new Map<string, number>();
  for (const square of unset) {
    const piece = model.board.get(square);
    const key = bagKey(piece?.faceDown && coloured ? piece.color : null);
    wanted.set(key, (wanted.get(key) ?? 0) + 1);
  }
  for (const [key, bag] of bags) {
    if (bag.length !== (wanted.get(key) ?? 0)) return null;
    bags.set(key, shuffleWithRng(bag, rng));
  }
  for (const key of wanted.keys()) if (!bags.has(key)) return null;
  const board: EditorBoard = new Map(model.board);
  for (const square of unset) {
    const piece = board.get(square);
    if (!piece?.faceDown) continue;
    const identity = bags.get(bagKey(coloured ? piece.color : null))?.shift();
    if (!identity) return null;
    board.set(square, withIdentity(piece, identity));
  }
  return { ...model, board, captured: new Map(model.captured) };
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

/** A small seeded generator (mulberry32): the editor draws one seed per page
 *  and re-creates the generator from it on every render, so the fill of the
 *  unset pieces is the same for the same position. */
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
