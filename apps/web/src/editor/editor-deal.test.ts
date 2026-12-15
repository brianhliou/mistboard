import {
  BANQI_PIECE_COUNTS,
  initialStartFen,
  JIEQI_PIECE_COUNTS,
  JUNGLE_FLIP_PIECE_COUNTS,
  normalizeStartFen,
  parseFFQBanqiFen,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import {
  coveredPiece,
  coversFit,
  type DealIdentity,
  dealStart,
  faceDownOrder,
  fullSetLimit,
  identityOptions,
  isDealStart,
  nameIdentity,
  offFixedSet,
  overFullSet,
  reshuffled,
  seededRng,
  setCount,
  setIdentity,
  settleDeal,
  shownPiece,
  swapPieces,
} from './editor-deal.js';
import { capturedKey, cloneModel, type EditorModel } from './editor-model.js';
import { EDITOR_SPECS, type EditorSpec } from './editor-specs.js';

// The hidden deal in the board editor (#1308, #1372). Two things hold after
// every edit, in both modes: each covered piece has an identity, and the
// captured pieces are the full set minus the board. Together they make the FEN
// one the variant's own parser accepts with its hidden field.

const DEALT_IDS = ['banqi', 'three-kingdoms-banqi', 'jieqi', 'jungle-flip', 'ffq-banqi'] as const;
type DealtId = (typeof DEALT_IDS)[number];

// Fanfanqi's FEN has eleven public fields (HP and chase counts); the others five.
const publicFieldCount = (id: DealtId) => (id === 'ffq-banqi' ? 11 : 5);

function dealt(id: DealtId, seed = 11): EditorModel {
  return dealStart(EDITOR_SPECS[id], seededRng(seed));
}

/** The FEN the analysis board would pin for `fen`. */
function canonical(id: DealtId, fen: string): string {
  const result = (EDITOR_SPECS[id].normalize ?? ((text: string) => normalizeStartFen(id, text)))(
    fen,
  );
  if (!result.ok) throw new Error(`${id}: ${result.error} (${fen})`);
  return result.fen;
}

const fields = (fen: string): string[] => fen.trim().split(/\s+/);
const publicFields = (id: DealtId, fen: string) => fields(fen).slice(0, publicFieldCount(id));
const key = (piece: DealIdentity) => capturedKey(piece.color, piece.role);

/** Every piece on the board, named, sorted: what a swap must not change. */
function pieces(model: EditorModel): string[] {
  return [...model.board.values()].map((piece) => key(shownPiece(piece)!)).sort();
}

/** The two rules above, and the kernel's agreement with them. */
function expectSettled(id: DealtId, model: EditorModel): void {
  const spec = EDITOR_SPECS[id];
  for (const piece of model.board.values()) expect(shownPiece(piece)).not.toBeNull();
  for (const color of spec.colors) {
    for (const role of spec.dealt!.roles) {
      const identity = { color, role };
      expect(model.captured.get(key(identity)) ?? 0, key(identity)).toBe(
        spec.dealt!.full[role]! - setCount(model, identity),
      );
    }
  }
  const fen = spec.toFen(model);
  expect(fields(fen)).toHaveLength(publicFieldCount(id) + 1);
  expect(canonical(id, fen)).toBe(fen);
}

describe('editor deal', () => {
  for (const id of DEALT_IDS) {
    const spec: EditorSpec = EDITOR_SPECS[id];

    it(`${id}: a random start holds the full set, every piece named`, () => {
      for (let seed = 1; seed <= 20; seed += 1) {
        const model = dealt(id, seed);
        expect(model.captured.size).toBe(0);
        expect(isDealStart(model, spec)).toBe(true);
        expect(overFullSet(model, spec)).toBeNull();
        expectSettled(id, model);
      }
      expect(spec.toFen(dealt(id, 1))).not.toBe(spec.toFen(dealt(id, 2)));
      expect(spec.toFen(dealt(id, 3))).toBe(spec.toFen(dealt(id, 3)));
    });

    it(`${id}: editor, analysis, editor keeps the deal`, () => {
      const fen = spec.toFen(dealt(id, 5));
      const pinned = canonical(id, fen);
      expect(pinned).toBe(fen);
      expect(spec.toFen(spec.fromFen(pinned)!)).toBe(fen);
    });

    it(`${id}: a swap keeps the set and the public position`, () => {
      const model = dealt(id);
      const order = faceDownOrder(model.board, spec.grammar);
      const a = order[0]!;
      const held = shownPiece(model.board.get(a)!)!;
      const b = order.find((square) => {
        const other = shownPiece(model.board.get(square)!)!;
        return other.color === held.color && other.role !== held.role;
      })!;
      const before = spec.toFen(model);
      const other = shownPiece(model.board.get(b)!)!;
      const after = swapPieces(model, spec, a, b)!;
      expect(shownPiece(after.board.get(a)!)).toEqual(other);
      expect(shownPiece(after.board.get(b)!)).toEqual(held);
      expect(pieces(after)).toEqual(pieces(model));
      expect(publicFields(id, spec.toFen(after))).toEqual(publicFields(id, before));
      expect(spec.toFen(after)).not.toBe(before);
      expect(isDealStart(after, spec)).toBe(true);
      expectSettled(id, after);
      // The model handed in is the undo entry: it must not have changed.
      expect(spec.toFen(model)).toBe(before);
      // A square off the board's pieces, or the same one, swaps nothing.
      expect(swapPieces(model, spec, a, a)).toBeNull();
      expect(swapPieces(model, spec, a, 'z9')).toBeNull();
    });

    it(`${id}: the captured pieces are what the board is missing`, () => {
      const model = dealt(id);
      const gone = faceDownOrder(model.board, spec.grammar).slice(0, 3);
      const names = gone.map((square) => key(shownPiece(model.board.get(square)!)!));
      for (const square of gone) model.board.delete(square);
      if (model.turn === '-') model.turn = spec.colors[0];
      const settled = settleDeal(model, spec, seededRng(1));
      for (const name of names) expect(settled.captured.get(name)).toBeGreaterThan(0);
      expect([...settled.captured.values()].reduce((sum, n) => sum + n, 0)).toBe(3);
      expect(isDealStart(settled, spec)).toBe(false);
      expectSettled(id, settled);
      // Putting one back under a cover takes it off the captured list again.
      const tile = { faceDown: true as const, color: dealt(id).board.get(gone[0]!)!.color };
      const back = cloneModel(settled);
      back.board.set(gone[0]!, coveredPiece(back, spec, gone[0]!, tile, seededRng(4))!);
      const again = settleDeal(back, spec, seededRng(1));
      expect([...again.captured.values()].reduce((sum, n) => sum + n, 0)).toBe(2);
      expectSettled(id, again);
    });

    it(`${id}: revealing and covering a piece keep it the same piece`, () => {
      const model = dealt(id);
      const square = faceDownOrder(model.board, spec.grammar)[0]!;
      const cover = model.board.get(square)!;
      const own = shownPiece(cover)!;
      model.board.set(square, { faceDown: false, ...own });
      if (model.turn === '-') model.turn = spec.colors[0];
      const shown = settleDeal(model, spec, seededRng(1));
      expect(shown.captured.size).toBe(0);
      expectSettled(id, shown);
      expect(shownPiece(coveredPiece(shown, spec, square, cover, seededRng(1))!)).toEqual(own);
    });

    it(`${id}: a public FEN is dealt once, keeping the captures it states`, () => {
      const model = dealt(id);
      const gone = faceDownOrder(model.board, spec.grammar)[2]!;
      model.board.delete(gone);
      if (model.turn === '-') model.turn = spec.colors[0];
      const source = settleDeal(model, spec, seededRng(1));
      const open = publicFields(id, spec.toFen(source)).join(' ');
      const read = settleDeal(spec.fromFen(open)!, spec, seededRng(8));
      expect([...read.captured]).toEqual([...source.captured]);
      expect(publicFields(id, spec.toFen(read)).join(' ')).toBe(open);
      expectSettled(id, read);
    });

    it(`${id}: a hidden field of the wrong length is dealt again, not trusted`, () => {
      const fen = spec.toFen(dealt(id));
      const read = settleDeal(spec.fromFen(fen.slice(0, -1))!, spec, seededRng(8));
      expect(publicFields(id, spec.toFen(read))).toEqual(publicFields(id, fen));
      expectSettled(id, read);
    });

    it(`${id}: Reshuffle keeps the public position and deals the covered pieces again`, () => {
      const model = dealt(id);
      const next = reshuffled(model, spec, seededRng(2));
      expect(publicFields(id, spec.toFen(next))).toEqual(publicFields(id, spec.toFen(model)));
      expect(spec.toFen(next)).not.toBe(spec.toFen(model));
      expect(pieces(next)).toEqual(pieces(model));
      expectSettled(id, next);
    });

    it(`${id}: naming a piece that is under another cover exchanges the two`, () => {
      const model = dealt(id);
      const order = faceDownOrder(model.board, spec.grammar);
      const a = order[0]!;
      const held = shownPiece(model.board.get(a)!)!;
      const want = order
        .map((square) => shownPiece(model.board.get(square)!)!)
        .find((one) => one.color === held.color && one.role !== held.role)!;
      const next = cloneModel(model);
      nameIdentity(next, spec, a, want);
      expect(shownPiece(next.board.get(a)!)).toEqual(want);
      expect(pieces(next)).toEqual(pieces(model));
      expectSettled(id, settleDeal(next, spec, seededRng(1)));
    });

    it(`${id}: a position past the set is caught (planted)`, () => {
      const model = dealt(id);
      const role = spec.dealt!.roles[0]!;
      const max = spec.dealt!.full[role]!;
      const color = spec.colors[0]!;
      for (const square of [...model.board.keys()]) model.board.delete(square);
      const squares = [...dealt(id).board.keys()].slice(0, max + 1);
      for (const square of squares) model.board.set(square, { faceDown: false, color, role });
      const over = overFullSet(model, spec);
      expect(over).toEqual({ identity: { color, role }, count: max + 1, max });
      // The editor's own reader accepts it (it is lenient), so the page must
      // run this check on a pasted or linked FEN.
      const read = spec.fromFen(spec.toFen(model));
      expect(read).not.toBeNull();
      expect(overFullSet(read!, spec)).toEqual(over);
    });
  }

  it('matches the kernel deal: its own dealt start reads and writes back unchanged', () => {
    for (const id of ['banqi', 'three-kingdoms-banqi', 'jieqi', 'jungle-flip'] as const) {
      const spec = EDITOR_SPECS[id];
      const fen = initialStartFen(id, seededRng(3))!;
      const model = spec.fromFen(fen)!;
      expect(spec.toFen(model), id).toBe(fen);
      expect(isDealStart(model, spec), id).toBe(true);
    }
  });

  it('jieqi: red and black covers never swap, and the generals are not dealt', () => {
    const spec = EDITOR_SPECS.jieqi;
    const model = dealt('jieqi');
    expect(swapPieces(model, spec, 'a1', 'a10')).toBeNull();
    expect(swapPieces(model, spec, 'a1', 'e1')).toBeNull();
    expect(swapPieces(model, spec, 'a1', 'b1')).not.toBeNull();
  });

  it('banqi: a red and a black piece do swap, since the covers look the same', () => {
    const spec = EDITOR_SPECS.banqi;
    const model = dealt('banqi');
    const order = faceDownOrder(model.board, spec.grammar);
    const of = (color: string) =>
      order.find((square) => shownPiece(model.board.get(square)!)!.color === color)!;
    expect(swapPieces(model, spec, of('red'), of('black'))).not.toBeNull();
  });

  it('Fanfanqi: a covered piece swaps with one of the four face-up, HP and set intact', () => {
    const spec = EDITOR_SPECS['ffq-banqi'];
    const model = dealt('ffq-banqi');
    const faceUp = spec.startFaceUp![0]!;
    const covered = faceDownOrder(model.board, spec.grammar)[0]!;
    const own = shownPiece(model.board.get(covered)!)!;
    const after = swapPieces(model, spec, covered, faceUp)!;
    expect(after.board.get(faceUp)).toEqual({ faceDown: false, ...own });
    expect(pieces(after)).toEqual(pieces(model));
    expect(isDealStart(after, spec)).toBe(true);
    expectSettled('ffq-banqi', after);
    // HP counts the pieces each side still has, so a swap never moves it.
    const hp = (one: EditorModel) => fields(spec.toFen(one)).slice(2, 4);
    expect(hp(after)).toEqual(hp(model));
  });

  it('Fanfanqi: the pieces missing from the board come off the HP its parser checks', () => {
    const spec = EDITOR_SPECS['ffq-banqi'];
    const model = dealt('ffq-banqi');
    const square = faceDownOrder(model.board, spec.grammar)[0]!;
    const own = shownPiece(model.board.get(square)!)!;
    model.board.delete(square);
    const settled = settleDeal(model, spec, seededRng(1));
    const parsed = parseFFQBanqiFen(spec.toFen(settled));
    if (!parsed.ok) throw new Error(parsed.error);
    const full = Number(fields(spec.toFen(dealt('ffq-banqi')))[2]);
    const at = own.color === 'red' ? 2 : 3;
    expect(Number(fields(spec.toFen(settled))[at])).toBeLessThan(full);
    expect(Number(fields(spec.toFen(settled))[5 - at])).toBe(full);
  });
});

// The full set (#1309): a position holds at most the variant's set of each
// piece per side.
describe('editor full set', () => {
  const RED_CANNON = { color: 'red', role: 'cannon' } as const;

  it('takes its counts from the kernel, not a second table', () => {
    expect(EDITOR_SPECS.banqi.dealt!.full).toBe(BANQI_PIECE_COUNTS);
    expect(EDITOR_SPECS['three-kingdoms-banqi'].dealt!.full).toBe(BANQI_PIECE_COUNTS);
    expect(EDITOR_SPECS.jieqi.dealt!.full).toBe(JIEQI_PIECE_COUNTS);
    expect(EDITOR_SPECS['jungle-flip'].dealt!.full).toBe(JUNGLE_FLIP_PIECE_COUNTS);
  });

  it('a piece under a cover can still be placed; the cover takes another', () => {
    const spec = EDITOR_SPECS.banqi;
    const model = dealt('banqi');
    const order = faceDownOrder(model.board, spec.grammar).filter(
      (square) => key(shownPiece(model.board.get(square)!)!) !== key(RED_CANNON),
    );
    const [first, second, third] = order as [string, string, string];
    const limit = { identity: RED_CANNON, count: 2, max: 2 };
    expect(setCount(model, RED_CANNON)).toBe(2);
    expect(fullSetLimit(model, spec, RED_CANNON)).toBeNull();
    model.turn = 'red';
    for (const square of [first, second]) {
      model.board.set(square, { faceDown: false, ...RED_CANNON });
    }
    const settled = settleDeal(model, spec, seededRng(1));
    expect(setCount(settled, RED_CANNON)).toBe(2);
    expect(settled.captured.size).toBe(0);
    expectSettled('banqi', settled);
    // Planted: both red cannons are face-up now, so a third is refused, on the
    // palette and in the choices for a covered piece.
    expect(fullSetLimit(settled, spec, RED_CANNON)).toEqual(limit);
    expect(
      identityOptions(settled, spec, third).find((o) => key(o.identity) === key(RED_CANNON))?.limit,
    ).toEqual(limit);
    // Replacing one of them is not an addition.
    expect(fullSetLimit(settled, spec, RED_CANNON, [first])).toBeNull();
  });

  it('jieqi caps the face-up general at one, which no cover ever hides', () => {
    const spec = EDITOR_SPECS.jieqi;
    const general = { color: 'red', role: 'general' } as const;
    expect(fullSetLimit(dealt('jieqi'), spec, general)).toEqual({
      identity: general,
      count: 1,
      max: 1,
    });
  });

  it('a face-up piece added to a full board leaves a cover with nothing under it', () => {
    const spec = EDITOR_SPECS.jieqi;
    const model = dealt('jieqi');
    expect(coversFit(model, spec)).toBe(true);
    // Planted: 15 red covers and one red soldier in the open is 16 of 15.
    model.board.set('e5', { faceDown: false, color: 'red', role: 'soldier' });
    expect(coversFit(model, spec)).toBe(false);
    // Taking a red cover off makes room; a black one does not.
    const black = cloneModel(model);
    black.board.delete('a10');
    expect(coversFit(black, spec)).toBe(false);
    model.board.delete('a1');
    expect(coversFit(model, spec)).toBe(true);
    expectSettled('jieqi', settleDeal(model, spec, seededRng(1)));
  });

  it('a cover put on an empty square of a full board hides nothing, so it is refused', () => {
    const spec = EDITOR_SPECS.jieqi;
    const tile = { faceDown: true, color: 'red' } as const;
    expect(coveredPiece(dealt('jieqi'), spec, 'a2', tile, seededRng(1))).toBeNull();
  });

  it('setIdentity clears and sets only under a cover', () => {
    const model = dealt('jieqi');
    setIdentity(model, 'e1', RED_CANNON);
    expect(model.board.get('e1')).toMatchObject({ faceDown: false, role: 'general' });
  });

  it('offFixedSet holds only a fixed set to its exact count, over or under', () => {
    const cc = EDITOR_SPECS['chinese-checkers'];
    expect(offFixedSet(cc.start(), cc)).toBeNull();
    const short = cc.start();
    short.board.delete('g1');
    expect(offFixedSet(short, cc)).toEqual({
      identity: { color: 'red', role: 'piece' },
      count: 9,
      max: 10,
    });
    const over = cc.start();
    over.board.set('d7', { faceDown: false, color: 'blue', role: 'piece' });
    expect(offFixedSet(over, cc)?.count).toBe(11);
    // Every other variant is free to hold less than its set.
    const go = EDITOR_SPECS.go;
    expect(offFixedSet({ ...go.start(), board: new Map() }, go)).toBeNull();
    const xiangqi = EDITOR_SPECS.xiangqi;
    expect(offFixedSet({ ...xiangqi.start(), board: new Map() }, xiangqi)).toBeNull();
  });
});
