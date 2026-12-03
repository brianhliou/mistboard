import {
  BANQI_PIECE_COUNTS,
  initialStartFen,
  JIEQI_PIECE_COUNTS,
  JUNGLE_FLIP_PIECE_COUNTS,
  normalizeStartFen,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import {
  completeDeal,
  faceDownOrder,
  fullSetLimit,
  hasIdentity,
  hiddenFieldFor,
  identityChoices,
  identityOptions,
  overFullSet,
  poolRows,
  repairDeal,
  seededRng,
  setCount,
  setIdentity,
  shuffledDeal,
  unassignedPool,
} from './editor-deal.js';
import { capturedKey, type EditorModel } from './editor-model.js';
import { EDITOR_SPECS, type EditorSpec } from './editor-specs.js';

// The hidden deal in the board editor (#1308): the sixth FEN field is kept on
// read and written back, an edit never leaves an identity the pool cannot hold,
// and the unset pieces get a fill that does not change from render to render.

const DEALT_IDS = ['banqi', 'three-kingdoms-banqi', 'jieqi', 'jungle-flip'] as const;

function dealtStart(id: (typeof DEALT_IDS)[number], seed = 11): string {
  const fen = initialStartFen(id, seededRng(seed));
  if (!fen) throw new Error(`no start for ${id}`);
  return fen;
}

function fields(fen: string): string[] {
  return fen.trim().split(/\s+/);
}

/** No identity exceeds what the pool holds for its colour and role. */
function identitiesWithinPool(model: EditorModel, spec: EditorSpec): boolean {
  const used = new Map<string, number>();
  for (const piece of model.board.values()) {
    if (!piece.faceDown || !piece.identity) continue;
    const key = capturedKey(piece.identity.color, piece.identity.role);
    used.set(key, (used.get(key) ?? 0) + 1);
  }
  return poolRows(model, spec).every(
    (row) => (used.get(capturedKey(row.color, row.role)) ?? 0) <= row.pool,
  );
}

describe('editor deal', () => {
  for (const id of DEALT_IDS) {
    const spec = EDITOR_SPECS[id];

    it(`${id}: a six-field FEN reads into identities and writes back unchanged`, () => {
      const dealt = dealtStart(id);
      expect(fields(dealt)).toHaveLength(6);
      const model = spec.fromFen(dealt)!;
      expect(hasIdentity(model)).toBe(true);
      expect(spec.toFen(model)).toBe(dealt);
    });

    it(`${id}: editor, analysis, editor keeps the deal`, () => {
      const dealt = dealtStart(id, 5);
      const editorFen = spec.toFen(spec.fromFen(dealt)!);
      // The analysis board pins the variant's canonical spelling, and its Board
      // editor link writes the same dealt writer (variant-analysis.ts).
      const pinned = normalizeStartFen(id, editorFen);
      expect(pinned.ok).toBe(true);
      if (!pinned.ok) return;
      expect(pinned.fen).toBe(dealt);
      expect(spec.toFen(spec.fromFen(pinned.fen)!)).toBe(dealt);
    });

    it(`${id}: a moved face-down piece keeps its identity`, () => {
      const model = spec.fromFen(dealtStart(id))!;
      const order = faceDownOrder(model.board, spec.grammar);
      const from = order[0]!;
      const mover = model.board.get(from)!;
      // Capture the piece on a second point of the same ink, then move the
      // first onto it: the pool still matches, and the identity travels.
      const to = order.find(
        (square) => square !== from && model.board.get(square)?.color === mover.color,
      )!;
      const taken = model.board.get(to)!;
      if (!taken.faceDown || !taken.identity) throw new Error('expected an identity');
      model.captured.set(capturedKey(taken.identity.color, taken.identity.role), 1);
      model.board.set(to, mover);
      model.board.delete(from);
      expect(repairDeal(model, spec)).toBe(false);
      expect(model.board.get(to)).toEqual(mover);
      expect(hiddenFieldFor(model, spec)).not.toBeNull();
    });

    it(`${id}: revealing pieces drops the identities the pool can no longer hold`, () => {
      const model = spec.fromFen(dealtStart(id))!;
      // Turn every face-down piece of the first ink's first role into a revealed
      // one elsewhere: the pool for that role empties, so no face-down piece
      // may keep it.
      const role = spec.dealt!.roles[0]!;
      const color = spec.colors[0]!;
      const full = spec.dealt!.full[role]!;
      const squares = faceDownOrder(model.board, spec.grammar).filter((square) => {
        const piece = model.board.get(square);
        return !(
          piece?.faceDown &&
          piece.identity?.role === role &&
          piece.identity.color === color
        );
      });
      for (const square of squares.slice(0, full)) {
        model.board.set(square, { faceDown: false, color, role });
      }
      expect(identitiesWithinPool(model, spec)).toBe(false);
      expect(repairDeal(model, spec)).toBe(true);
      expect(identitiesWithinPool(model, spec)).toBe(true);
      for (const piece of model.board.values()) {
        if (piece.faceDown)
          expect(piece.identity?.role === role && piece.identity.color === color).toBe(false);
      }
    });

    it(`${id}: a captured count raised past the pool drops an identity`, () => {
      const model = spec.fromFen(dealtStart(id))!;
      const [first] = faceDownOrder(model.board, spec.grammar);
      const identity = (
        model.board.get(first!) as { identity?: { color: 'red' | 'black'; role: string } }
      ).identity!;
      model.captured.set(
        capturedKey(identity.color, identity.role),
        spec.dealt!.full[identity.role]!,
      );
      repairDeal(model, spec);
      expect(identitiesWithinPool(model, spec)).toBe(true);
    });

    it(`${id}: the fill of unset pieces is the same for the same seed`, () => {
      const model = spec.start();
      const a = completeDeal(model, spec, seededRng(42));
      const b = completeDeal(model, spec, seededRng(42));
      expect(a).not.toBeNull();
      expect(spec.toFen(a!)).toBe(spec.toFen(b!));
      // The start itself is untouched: the fill is drawn on a copy.
      expect(hasIdentity(model)).toBe(false);
      const parsed = normalizeStartFen(id, spec.toFen(a!));
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(parsed.fen).toBe(spec.toFen(a!));
    });

    it(`${id}: the fill keeps every identity the author set`, () => {
      const model = spec.start();
      const [square] = faceDownOrder(model.board, spec.grammar);
      const choice = identityChoices(model, spec, square!).at(-1)!;
      setIdentity(model, square!, choice);
      for (let seed = 1; seed <= 5; seed += 1) {
        const filled = completeDeal(model, spec, seededRng(seed))!;
        const piece = filled.board.get(square!);
        expect(piece?.faceDown && piece.identity).toEqual(choice);
      }
    });

    it(`${id}: the picker never offers more of an identity than the pool holds`, () => {
      const model = spec.start();
      const role = spec.dealt!.roles[0]!;
      const color = spec.colors[0]!;
      const pool = spec.dealt!.full[role]!;
      const order = faceDownOrder(model.board, spec.grammar).filter((square) => {
        const piece = model.board.get(square);
        return piece?.faceDown && (piece.color === null || piece.color === color);
      });
      for (const square of order.slice(0, pool)) setIdentity(model, square, { color, role });
      expect(unassignedPool(model, spec).get(capturedKey(color, role))).toBe(0);
      const next = order[pool]!;
      expect(
        identityChoices(model, spec, next).some((c) => c.color === color && c.role === role),
      ).toBe(false);
      // A piece that already holds the identity is still offered its own.
      expect(
        identityChoices(model, spec, order[0]!).some((c) => c.color === color && c.role === role),
      ).toBe(true);
    });

    it(`${id}: a hidden field of the wrong length is ignored`, () => {
      const dealt = dealtStart(id);
      const [placement, turn, pool, clock, move, hidden] = fields(dealt);
      const short = `${placement} ${turn} ${pool} ${clock} ${move} ${hidden!.slice(1)}`;
      expect(hasIdentity(spec.fromFen(short)!)).toBe(false);
    });
  }

  it('jieqi: an unset piece is written "?" and reads back unset', () => {
    const spec = EDITOR_SPECS.jieqi;
    const model = spec.start();
    const [square] = faceDownOrder(model.board, spec.grammar);
    const [choice] = identityChoices(model, spec, square!);
    setIdentity(model, square!, choice!);
    const hidden = hiddenFieldFor(model, spec)!;
    expect(hidden.startsWith('?')).toBe(false);
    expect(hidden.slice(1)).toMatch(/^\?+$/);
    const fen = spec.toFen(model);
    expect(fields(fen)[5]).toBe(hidden);
    expect(normalizeStartFen('jieqi', fen).ok).toBe(true);
    const back = spec.fromFen(fen)!;
    expect(spec.toFen(back)).toBe(fen);
  });

  it('jieqi: a pool that holds pieces captured while dark keeps the public form', () => {
    const spec = EDITOR_SPECS.jieqi;
    const model = spec.start();
    const [square] = faceDownOrder(model.board, spec.grammar);
    const [choice] = identityChoices(model, spec, square!);
    setIdentity(model, square!, choice!);
    // Delete a dark piece with nothing captured: the pool now holds one more
    // than the board shows, which only the five-field form can spell.
    const last = faceDownOrder(model.board, spec.grammar).at(-1)!;
    model.board.delete(last);
    expect(hiddenFieldFor(model, spec)).toBeNull();
    expect(fields(spec.toFen(model))).toHaveLength(5);
  });

  it('banqi: a flip variant writes no sixth field while any piece is unset', () => {
    const spec = EDITOR_SPECS.banqi;
    const model = spec.start();
    const [square] = faceDownOrder(model.board, spec.grammar);
    setIdentity(model, square!, { color: 'red', role: 'general' });
    expect(hiddenFieldFor(model, spec)).toBeNull();
    expect(fields(spec.toFen(model))).toHaveLength(5);
  });
});

// The full set (#1309): a position holds at most the variant's set of each
// piece per side, counting face-up pieces and the identities named under
// face-down pieces together.
describe('editor full set', () => {
  const RED_CANNON = { color: 'red', role: 'cannon' } as const;

  it('takes its counts from the kernel, not a second table', () => {
    expect(EDITOR_SPECS.banqi.dealt!.full).toBe(BANQI_PIECE_COUNTS);
    expect(EDITOR_SPECS['three-kingdoms-banqi'].dealt!.full).toBe(BANQI_PIECE_COUNTS);
    expect(EDITOR_SPECS.jieqi.dealt!.full).toBe(JIEQI_PIECE_COUNTS);
    expect(EDITOR_SPECS['jungle-flip'].dealt!.full).toBe(JUNGLE_FLIP_PIECE_COUNTS);
  });

  it('counts a face-up piece and a named identity together', () => {
    const spec = EDITOR_SPECS.banqi;
    const model = spec.start();
    const [first, second, third] = faceDownOrder(model.board, spec.grammar);
    expect(fullSetLimit(model, spec, RED_CANNON)).toBeNull();
    model.board.set(first!, { faceDown: false, ...RED_CANNON });
    expect(setCount(model, RED_CANNON)).toBe(1);
    expect(fullSetLimit(model, spec, RED_CANNON)).toBeNull();
    setIdentity(model, second!, RED_CANNON);
    expect(setCount(model, RED_CANNON)).toBe(2);
    // Planted: both red cannons are on the board, one face-up and one named;
    // a third must be refused.
    expect(fullSetLimit(model, spec, RED_CANNON)).toEqual({
      identity: RED_CANNON,
      count: 2,
      max: 2,
    });
    // Replacing one of them is not an addition.
    expect(fullSetLimit(model, spec, RED_CANNON, [first!])).toBeNull();
    // The picker on another tile shows red cannon, ruled out by the set; on the
    // tile that holds it, it stays a live choice.
    const elsewhere = identityOptions(model, spec, third!).find(
      (option) => option.identity.color === 'red' && option.identity.role === 'cannon',
    );
    expect(elsewhere?.limit).toEqual({ identity: RED_CANNON, count: 2, max: 2 });
    const own = identityOptions(model, spec, second!).find(
      (option) => option.identity.color === 'red' && option.identity.role === 'cannon',
    );
    expect(own?.limit).toBeNull();
    expect(overFullSet(model, spec)).toBeNull();
  });

  it('jieqi caps the face-up general at one, which the pool never holds', () => {
    const spec = EDITOR_SPECS.jieqi;
    const model = spec.start();
    const general = { color: 'red', role: 'general' } as const;
    expect(setCount(model, general)).toBe(1);
    expect(fullSetLimit(model, spec, general)).toEqual({ identity: general, count: 1, max: 1 });
  });

  for (const id of DEALT_IDS) {
    const spec = EDITOR_SPECS[id];

    it(`${id}: every start and every complete deal is within the set`, () => {
      expect(overFullSet(spec.start(), spec)).toBeNull();
      expect(overFullSet(spec.fromFen(dealtStart(id))!, spec)).toBeNull();
    });

    it(`${id}: a position past the set is caught (planted)`, () => {
      const model = spec.start();
      const role = spec.dealt!.roles[0]!;
      const max = spec.dealt!.full[role]!;
      const color = spec.colors[0]!;
      const squares = faceDownOrder(model.board, spec.grammar).slice(0, max + 1);
      for (const square of squares) model.board.set(square, { faceDown: false, color, role });
      const over = overFullSet(model, spec);
      expect(over).toEqual({ identity: { color, role }, count: max + 1, max });
      // The editor's own reader accepts it (it is lenient), so the page must
      // run this check on a pasted or linked FEN.
      const read = spec.fromFen(spec.toFen(model));
      expect(read).not.toBeNull();
      expect(overFullSet(read!, spec)).toEqual(over);
    });

    it(`${id}: shuffledDeal deals every face-down piece again, the position unchanged`, () => {
      const model = spec.start();
      const first = shuffledDeal(model, spec, seededRng(1))!;
      const second = shuffledDeal(first, spec, seededRng(2))!;
      expect(hasIdentity(model)).toBe(false);
      for (const dealt of [first, second]) {
        expect(fields(spec.toFen(dealt)).slice(0, 5)).toEqual(
          fields(spec.toFen(model)).slice(0, 5),
        );
        expect(
          faceDownOrder(dealt.board, spec.grammar).every((sq) => {
            const piece = dealt.board.get(sq);
            return piece?.faceDown === true && piece.identity !== undefined;
          }),
        ).toBe(true);
        expect(overFullSet(dealt, spec)).toBeNull();
        expect(normalizeStartFen(id, spec.toFen(dealt)).ok).toBe(true);
      }
      expect(fields(spec.toFen(second))[5]).not.toBe(fields(spec.toFen(first))[5]);
      // Same seed, same deal: the shuffle reads only the generator it is given.
      expect(spec.toFen(shuffledDeal(second, spec, seededRng(1))!)).toBe(spec.toFen(first));
    });
  }
});
